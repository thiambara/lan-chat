// Messages : historique, fils, envoi (chiffré), modification, suppression, réactions, épingles,
// activité, « Plus tard » (enregistrés + rappels), envois programmés et messages éphémères.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const M = require('../model');
const rt = require('../realtime');
const push = require('../push');
const { route, fail, validEnc, cleanEnc, str, date, strings } = require('../http');
const { PAGE_SIZE, UPLOAD_DIR, MAX_FILES, EMOJI_NAME_RE } = require('../config');

const msgOr404 = (me, id) => {
  const m = M.byId.get(Number(id));
  if (!m || !M.canSee(me, m.channel)) fail(404, 'Message introuvable');
  return m;
};
// Valide le parent d'une réponse : il doit exister, être un message racine et appartenir au même canal.
const validParent = (parentId, channel) => {
  if (!parentId) return true;
  const p = M.byId.get(Number(parentId));
  return !!p && !p.parent && p.channel === channel;
};
// Écrire dans une conversation ; dans un canal public, écrire le fait rejoindre.
async function checkPost(me, channel) {
  if (!M.validConvo(channel) || !M.canSee(me, channel)) fail(400, 'Conversation inconnue');
  if (M.isDm(channel)) {
    const other = M.dmMembers(channel).find(n => n !== me) || me;
    if (!M.active(other)) fail(400, 'Ce compte a été désactivé');
    return;
  }
  const c = M.channel(channel);
  if (c.archived) fail(400, 'Ce canal est archivé : il est en lecture seule');
  if (!M.members.get(channel).has(me)) {
    M.members.get(channel).add(me);
    await M.db.write(M.db.S.addMember(channel, me));
    rt.broadcast('channel', M.channelView(c), channel);
  }
}

// Publie un nouveau message (et la mise à jour du résumé de fil de son parent).
// `also` : écritures à faire dans la même transaction (ex. retirer l'envoi programmé d'où vient ce message).
async function publish(msg, { cid, also = [], auto = false } = {}) {
  // Le dernier identifiant attribué est mémorisé : un message supprimé ne voit jamais son id réutilisé.
  await M.db.batch([M.db.S.insertMessage(msg), M.db.S.setConfig('lastId', msg.id), ...also]);
  M.addToIndex(msg);
  // Écrire dans une conversation la marque comme lue pour son auteur (sauf si le message est parti tout seul)
  if (!auto) {
    M.setRead(msg.user, msg.parent ? 't:' + msg.parent : msg.channel, msg.id).catch(() => {});
    if (msg.parent && msg.broadcast) M.setRead(msg.user, msg.channel, msg.id).catch(() => {});
  }
  const participants = msg.parent ? M.participants(msg.parent) : null;
  // `cid` : identifiant choisi par le navigateur, pour qu'il reconnaisse le message qu'il affiche déjà
  rt.broadcast('message', { ...msg, ...(participants ? { participants } : {}), ...(cid ? { cid } : {}), ...(auto ? { auto } : {}) }, msg.channel);
  if (msg.parent && M.byId.has(msg.parent)) rt.broadcast('update', M.out(M.byId.get(msg.parent)), msg.channel);
  pushMessage(msg, participants);
}
// Notifications push pour ceux qui ne sont devant aucun écran. Mêmes règles que dans l'application (ui/notify.js) :
// ce qui les concerne directement, ou tout selon leur réglage ; rien pendant une pause ou des heures calmes.
function pushMessage(msg, participants) {
  const c = M.channel(msg.channel);
  for (const user of M.audience(msg.channel)) {
    if (user === msg.user || rt.isActive(user) || !push.canPush(user)) continue;
    const inThread = !!participants?.includes(user);
    if (msg.parent && !msg.broadcast && !inThread && !(msg.mentions || []).includes(user)) continue;
    const direct = M.mentions(msg, user) || inThread;
    const level = M.users[user].profile?.notify?.level || 'mentions';
    if (level === 'none' || (level === 'mentions' && !direct) || (M.prefOf(user, msg.channel).muted && !(msg.mentions || []).includes(user)) || M.isQuiet(user)) continue;
    const data = {
      t: 'message', id: msg.id, ch: msg.channel, parent: msg.parent && !msg.broadcast ? msg.parent : null, from: msg.user,
      name: M.users[msg.user].profile?.displayName || msg.user, kind: M.isDm(msg.channel) ? 'dm' : c.kind, title: c?.title || '',
      preview: M.users[user].profile?.notify?.preview !== false,
    };
    // De quoi déchiffrer l'aperçu sur l'appareil, si ça tient dans un paquet push (4 Ko)
    const rich = { ...data, enc: msg.enc, ...(c ? { key: M.chanKeys[c.name]?.[user] } : { pub: M.users[msg.user].pub }) };
    push.notify(user, data.preview && JSON.stringify(rich).length < 3800 ? rich : data, { urgency: direct ? 'high' : 'normal' });
  }
}
function newMessage(me, b) {
  const msg = { id: M.nextId++, channel: b.channel, user: me, enc: cleanEnc(b.enc), ts: Date.now() };
  const mentions = M.cleanMentions(b.mentions);
  if (mentions.length) msg.mentions = mentions;
  if (b.parent) { msg.parent = Number(b.parent); if (b.broadcast) msg.broadcast = true; }
  return msg;
}
// Retire des messages partout (base, mémoire, fichiers, « Plus tard »)
async function removeMessages(list) {
  await M.db.batch(list.flatMap(m => [M.db.S.deleteMessage(m.id), M.db.S.deleteSavedFor(m.id)]));
  for (const m of list) {
    M.removeFromIndex(m);
    for (const s of Object.values(M.saved)) s.delete(m.id);
    for (const f of M.filesOf(m)) fs.rm(path.join(UPLOAD_DIR, f.id), { force: true }, () => {});
  }
}

// ---------- Lecture ----------
// Historique d'un canal, paginé (?before=id) ou centré sur un message (?around=id, pour les liens et la recherche)
route('GET', '/api/messages', ({ me, url }) => {
  const channel = url.searchParams.get('channel') || '';
  if (!M.canSee(me, channel)) fail(403, 'Accès refusé');
  const { list } = M.convo(channel);
  const around = Number(url.searchParams.get('around'));
  if (around) {
    const i = Math.min(M.lowerBound(list, around), list.length - 1);
    const start = Math.max(0, i - PAGE_SIZE / 2), end = Math.min(list.length, i + PAGE_SIZE / 2);
    return { messages: list.slice(start, end).map(M.out), hasMore: start > 0, hasNewer: end < list.length };
  }
  // Aller à une date (?at=horodatage) : les messages sont rangés dans l'ordre, une recherche par moitiés suffit
  const at = Number(url.searchParams.get('at'));
  if (at) {
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (list[mid].ts < at) lo = mid + 1; else hi = mid; }
    const start = Math.max(0, lo - 10), end = Math.min(list.length, start + PAGE_SIZE);
    return { messages: list.slice(start, end).map(M.out), hasMore: start > 0, hasNewer: end < list.length, first: list[Math.min(lo, list.length - 1)]?.id || null };
  }
  // Suite de l'historique vers le présent (?after=id), quand on remonte d'un lien ou d'une date
  const after = Number(url.searchParams.get('after'));
  if (after) {
    const start = M.lowerBound(list, after + 1), end = Math.min(list.length, start + PAGE_SIZE);
    return { messages: list.slice(start, end).map(M.out), hasMore: start > 0, hasNewer: end < list.length };
  }
  const before = Number(url.searchParams.get('before')) || Infinity;
  const end = before === Infinity ? list.length : M.lowerBound(list, before);
  const start = Math.max(0, end - PAGE_SIZE);
  return { messages: list.slice(start, end).map(M.out), hasMore: start > 0, hasNewer: false };
});

// Parcourt l'historique visible par un compte, du plus récent au plus ancien ; `fn` renvoie false pour arrêter
function walkBack(me, before, fn) {
  const sees = new Map();
  const canSee = ch => { let v = sees.get(ch); if (v === undefined) sees.set(ch, v = M.canSee(me, ch)); return v; };
  let i = before ? M.lowerBound(M.messages, before) : M.messages.length;
  while (--i >= 0) if (canSee(M.messages[i].channel) && fn(M.messages[i]) === false) return true;
  return false;
}
// Tous les messages visibles, par tranches (?before=id&limit=n) : la recherche se fait dans le navigateur, après déchiffrement
route('GET', '/api/all', ({ me, url }) => {
  const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get('limit')) || 5000));
  const out = [];
  const hasMore = walkBack(me, Number(url.searchParams.get('before')) || 0, m => { if (out.length >= limit) return false; out.push(M.out(m)); });
  return { messages: out.reverse(), hasMore };
});

// Ce qui concerne la personne : mentions, réponses dans ses fils, réactions à ses messages. Le serveur sait le trouver
// sans lire les messages (auteurs, mentions et réactions ne sont pas chiffrés) : rien d'inutile n'est téléchargé.
route('GET', '/api/activity', ({ me }) => {
  const items = [];
  let seen = 0;
  walkBack(me, 0, m => {
    if (items.length >= 120 || ++seen > 30000) return false;
    if (m.user === me) { if (Object.values(m.reactions || {}).some(u => u.some(x => x !== me))) items.push({ kind: 'reaction', message: M.out(m) }); return; }
    if (!M.isMember(me, m.channel)) return;
    if (!M.isDm(m.channel) && ((m.mentions || []).includes(me) || (m.mentions || []).includes('here'))) items.push({ kind: 'mention', message: M.out(m) });
    else if (m.parent && M.byId.has(m.parent) && (M.byId.get(m.parent).user === me || (M.replies.get(m.parent) || []).some(x => x.user === me && x.id < m.id))) items.push({ kind: 'reply', message: M.out(m) });
  });
  return { items };
});

// Non-lus, conversation par conversation (les 30 plus récents de chacune)
route('GET', '/api/unreads', ({ me }) => {
  const { unread } = M.unreadFor(me);
  const convos = Object.entries(unread).map(([channel, u]) => {
    const { list } = M.convo(channel);
    const news = list.slice(M.lowerBound(list, M.readOf(me, channel) + 1)).filter(m => m.user !== me);
    return { channel, ...u, messages: news.slice(-30).map(M.out), last: news.at(-1)?.id || 0 };
  });
  return { convos: convos.sort((a, b) => b.last - a.last) };
});

route('GET', '/api/thread/:id', ({ me, params }) => {
  const parent = msgOr404(me, params.id);
  if (parent.parent) fail(404, 'Fil introuvable');
  return { parent: M.out(parent), replies: M.replies.get(parent.id) || [] };
});

// Fils auxquels on participe, du plus récent au plus ancien
route('GET', '/api/threads', ({ me }) => {
  const list = M.threadsFor(me).sort((a, b) => b.list.at(-1).id - a.list.at(-1).id).slice(0, 40);
  return { threads: list.map(({ parent, list: replies }) => ({ parent: M.out(parent), latest: replies.slice(-3) })) };
});

route('GET', '/api/pins', ({ me, url }) => {
  const channel = url.searchParams.get('channel') || '';
  if (!M.canSee(me, channel)) fail(403, 'Accès refusé');
  return { messages: [...M.convo(channel).pins].sort((a, b) => b - a).map(id => M.out(M.byId.get(id))) };
});
route('GET', '/api/files', ({ me, url }) => {
  const channel = url.searchParams.get('channel') || '';
  if (!M.canSee(me, channel)) fail(403, 'Accès refusé');
  return { messages: M.convo(channel).files.slice(-300).reverse() };
});

// ---------- Écriture ----------
// Nouveau message chiffré (ou réponse dans un fil avec `parent`), avec ses fichiers éventuels (`fileId`, ou `fileIds`).
// `cid` rend l'envoi répétable sans risque : après une coupure, renvoyer le même message ne le publie pas deux fois.
const recent = new Map(); // "pseudo|cid" -> message (ou promesse en cours)
route('POST', '/api/messages', async ({ me, body, ctx }) => {
  const b = await body();
  const cid = /^[\w-]{8,40}$/.test(b.cid || '') ? b.cid : null;
  const key = cid && `${me}|${cid}`;
  if (key && recent.has(key)) return recent.get(key);
  const twin = cid && alreadySent(me, b);
  if (twin) return twin;
  const sending = createMessage(me, b, cid);
  if (key) {
    recent.set(key, sending);
    sending.catch(() => recent.delete(key));
    setTimeout(() => recent.delete(key), 600e3).unref();
  }
  const msg = await sending;
  ctx.status = 201;
  return msg;
});
// Le serveur a redémarré entre l'envoi et son renvoi (mise à jour) : le même chiffré est déjà dans la conversation
function alreadySent(me, b) {
  if (!validEnc(b.enc)) return null;
  const list = (b.parent ? M.replies.get(Number(b.parent)) : M.convo(String(b.channel)).list) || [];
  for (let i = list.length - 1, n = 0; i >= 0 && n < 1000; i--, n++) if (list[i].user === me && list[i].enc?.iv === b.enc.iv) return list[i];
  return null;
}
// Fichier déposé, pas encore rattaché. Après un redémarrage on ne sait plus qui l'a envoyé, mais son identifiant
// (96 bits au hasard, donné à son seul auteur) suffit : c'est lui.
async function pendingFile(me, id) {
  let f = M.pendingFiles.get(id);
  if (!f && /^[0-9a-f]{24}$/.test(id) && !M.fileOwner.has(id)) {
    const stat = await fs.promises.stat(path.join(UPLOAD_DIR, id)).catch(() => null);
    if (stat?.size && !M.pendingFiles.has(id) && !M.fileOwner.has(id)) M.pendingFiles.set(id, { user: me, size: stat.size, ts: Date.now() });
    f = M.pendingFiles.get(id);
  }
  if (!f || f.user !== me || !f.size || f.claimed) fail(410, 'Fichier introuvable');
  return { id, size: f.size };
}
async function createMessage(me, b, cid) {
  b.channel = str(b.channel, 80);
  if (!validEnc(b.enc)) fail(400, 'Message non chiffré refusé');
  await checkPost(me, b.channel);
  if (!validParent(b.parent, b.channel)) fail(400, 'Fil introuvable');
  const ids = [...new Set(b.fileId ? [String(b.fileId)] : strings(b.fileIds))];
  if (ids.length > MAX_FILES) fail(400, `${MAX_FILES} fichiers au maximum par message`);
  const files = await Promise.all(ids.map(id => pendingFile(me, id)));
  if (ids.some(id => !M.pendingFiles.has(id) || M.pendingFiles.get(id).claimed)) fail(410, 'Fichier introuvable');
  const msg = newMessage(me, b);
  if (files.length) msg.file = files[0];
  if (files.length > 1) msg.files = files.slice(1);
  // Réservés le temps de l'écriture, rendus si elle échoue : on peut réessayer sans renvoyer les fichiers
  ids.forEach(id => { M.pendingFiles.get(id).claimed = true; });
  try { await publish(msg, { cid }); }
  catch (err) { ids.forEach(id => { const f = M.pendingFiles.get(id); if (f) f.claimed = false; }); throw err; }
  ids.forEach(id => M.pendingFiles.delete(id));
  return msg;
}

route('PATCH', '/api/messages/:id', async ({ me, params, body }) => {
  const msg = msgOr404(me, params.id);
  const b = await body();
  if (msg.user !== me) fail(403, 'Ce n\'est pas ton message');
  if (!validEnc(b.enc)) fail(400, 'Message non chiffré refusé');
  if (M.channel(msg.channel)?.archived) fail(400, 'Ce canal est archivé : il est en lecture seule');
  msg.enc = cleanEnc(b.enc);
  delete msg.text; // un ancien message en clair devient chiffré une fois modifié
  if ('mentions' in b) { const list = M.cleanMentions(b.mentions); if (list.length) msg.mentions = list; else delete msg.mentions; }
  msg.edited = Date.now();
  await M.db.write(M.db.S.updateMessage(msg));
  rt.broadcast('update', M.out(msg), msg.channel);
  return M.out(msg);
});

// Supprimer son message (ou n'importe lequel pour un admin) ; supprimer un message racine supprime son fil
route('DELETE', '/api/messages/:id', async ({ me, params }) => {
  const msg = msgOr404(me, params.id);
  if (msg.user !== me && !M.isAdmin(me)) fail(403, 'Ce n\'est pas ton message');
  const doomed = [...(M.replies.get(msg.id) || []), msg];
  await removeMessages(doomed);
  for (const m of doomed) rt.broadcast('delete', { id: m.id, channel: m.channel, parent: m.parent || null }, m.channel);
  if (msg.parent && M.byId.has(msg.parent)) rt.broadcast('update', M.out(M.byId.get(msg.parent)), msg.channel);
  return { ok: true };
});

// Réaction : un emoji, ou un emoji de l'équipe (« :nom: »)
const validEmoji = e => (/^:.+:$/.test(e) ? EMOJI_NAME_RE.test(e.slice(1, -1)) && M.emojis.has(e.slice(1, -1))
  : e.length <= 32 && /^[\p{Extended_Pictographic}\p{Emoji_Component}\u200d\ufe0f\u20e3]+$/u.test(e) && !/^[\d#*]+$/.test(e));
route('POST', '/api/messages/:id/react', async ({ me, params, body }) => {
  const msg = msgOr404(me, params.id);
  const b = await body();
  const emoji = typeof b.emoji === 'string' ? b.emoji : '';
  const has = e => !!msg.reactions && Object.hasOwn(msg.reactions, e);
  const mine = has(emoji) && msg.reactions[emoji].includes(me);
  if (!mine && !validEmoji(emoji)) fail(400, 'Réaction invalide');
  if (!mine && !has(emoji) && Object.keys(msg.reactions || {}).length >= 40) fail(400, 'Trop de réactions différentes sur ce message');
  // `only` : retire mes autres votes parmi ces choix (sondage à réponse unique)
  for (const other of strings(b.only)) if (other !== emoji && has(other) && msg.reactions[other].includes(me)) M.toggleReaction(msg, other, me, false);
  M.toggleReaction(msg, emoji, me, typeof b.on === 'boolean' ? b.on : undefined);
  await M.db.write(M.db.S.updateMessage(msg));
  rt.broadcast('update', M.out(msg), msg.channel);
  return M.out(msg);
});

route('POST', '/api/messages/:id/pin', async ({ me, params, body }) => {
  const msg = msgOr404(me, params.id);
  const on = !!(await body()).on;
  if (!M.isMember(me, msg.channel)) fail(403, 'Rejoins le canal pour épingler');
  M.setPinned(msg, on ? me : null);
  await M.db.write(M.db.S.updateMessage(msg));
  rt.broadcast('update', M.out(msg), msg.channel);
  return M.out(msg);
});

// ---------- « Plus tard » : messages enregistrés, avec rappel facultatif ----------
const savedView = (id, s) => ({ id, ts: s.ts, remindAt: s.remindAt, done: s.done, message: M.out(M.byId.get(id)) });
route('POST', '/api/messages/:id/save', async ({ me, params, body }) => {
  const msg = msgOr404(me, params.id);
  const b = await body();
  const mine = M.savedOf(me);
  if (b.on === false) {
    mine.delete(msg.id);
    await M.db.write(M.db.S.deleteSaved(me, msg.id));
    rt.toUser(me, 'saved', { id: msg.id, removed: true });
    return { ok: true };
  }
  const s = { ts: mine.get(msg.id)?.ts || Date.now(), remindAt: date(b.remindAt), reminded: false, done: !!b.done };
  mine.set(msg.id, s);
  await M.db.write(M.db.S.saveSaved(me, msg.id, s));
  rt.toUser(me, 'saved', savedView(msg.id, s));
  return savedView(msg.id, s);
});
route('GET', '/api/saved', ({ me }) => ({
  items: [...M.savedOf(me)].filter(([id]) => M.byId.has(id) && M.canSee(me, M.byId.get(id).channel))
    .map(([id, s]) => savedView(id, s)).sort((a, b) => b.ts - a.ts),
}));

// ---------- Envois programmés ----------
// Le message est chiffré dès maintenant par le navigateur ; le serveur le garde et le publie à l'heure dite.
const scheduledView = s => ({ id: s.id, channel: s.channel, parent: s.parent, enc: s.enc, at: s.at, created: s.created, error: s.error || null });
const scheduledCount = user => [...M.scheduled.values()].filter(x => x.user === user).length;
const scheduledOr404 = (me, id) => {
  const s = M.scheduled.get(id);
  if (!s || s.user !== me) fail(404, 'Envoi programmé introuvable');
  return s;
};
const validAt = at => { if (!(at > Date.now() + 5000 && at < Date.now() + 366 * 864e5)) fail(400, 'Date d\'envoi invalide'); };
route('GET', '/api/scheduled', ({ me }) => ({
  items: [...M.scheduled.values()].filter(s => s.user === me).sort((a, b) => a.at - b.at).map(scheduledView),
}));
route('POST', '/api/scheduled', async ({ me, body, ctx }) => {
  const b = await body();
  const channel = str(b.channel, 80);
  if (!validEnc(b.enc)) fail(400, 'Message non chiffré refusé');
  if (!M.validConvo(channel) || !M.canSee(me, channel)) fail(400, 'Conversation inconnue');
  if (scheduledCount(me) >= 200) fail(400, '200 envois programmés au maximum');
  if (!validParent(b.parent, channel)) fail(400, 'Fil introuvable');
  validAt(Number(b.at));
  const s = { id: crypto.randomUUID(), user: me, channel, parent: b.parent ? Number(b.parent) : null, enc: cleanEnc(b.enc), mentions: M.cleanMentions(b.mentions), at: Math.round(b.at), created: Date.now() };
  M.scheduled.set(s.id, s);
  await M.db.write(M.db.S.saveScheduled(s));
  rt.toUser(me, 'scheduled', { count: scheduledCount(me) });
  ctx.status = 201;
  return scheduledView(s);
});
route('PATCH', '/api/scheduled/:id', async ({ me, params, body }) => {
  const s = scheduledOr404(me, params.id);
  const b = await body();
  if ('enc' in b) { if (!validEnc(b.enc)) fail(400, 'Message non chiffré refusé'); s.enc = cleanEnc(b.enc); }
  if ('mentions' in b) s.mentions = M.cleanMentions(b.mentions);
  if ('at' in b) { validAt(Number(b.at)); s.at = Math.round(b.at); s.error = null; }
  await M.db.write(M.db.S.saveScheduled(s));
  return scheduledView(s);
});
route('DELETE', '/api/scheduled/:id', async ({ me, params }) => {
  scheduledOr404(me, params.id);
  M.scheduled.delete(params.id);
  await M.db.write(M.db.S.deleteScheduled(params.id));
  rt.toUser(me, 'scheduled', { count: scheduledCount(me) });
  return { ok: true };
});
route('POST', '/api/scheduled/:id/send', async ({ me, params }) => {
  const s = scheduledOr404(me, params.id);
  await sendScheduled(s);
  return { ok: true };
});
// Le message n'est retiré de la liste qu'une fois publié (même transaction) : une panne au mauvais moment ne le perd pas.
// S'il ne peut plus partir (canal archivé, compte désactivé…), il reste dans la liste avec la raison.
async function sendScheduled(s) {
  if (s.sending) return;
  s.sending = true;
  try {
    if (!M.active(s.user)) fail(403, 'Ce compte a été désactivé');
    await checkPost(s.user, s.channel);
    if (!validParent(s.parent, s.channel)) fail(400, 'Le fil a été supprimé');
    await publish(newMessage(s.user, s), { also: [M.db.S.deleteScheduled(s.id)], auto: true });
    M.scheduled.delete(s.id);
    rt.toUser(s.user, 'scheduled', { count: scheduledCount(s.user), sent: s.id });
  } catch (err) {
    if (!err.status) console.error('Envoi programmé reporté :', err.message); // panne passagère : nouvel essai au prochain passage
    else if (s.error !== err.message) { s.error = err.message; rt.toUser(s.user, 'scheduled', { count: scheduledCount(s.user), failed: s.id, error: err.message }); }
    throw err;
  } finally { s.sending = false; }
}

// ---------- Tâches de fond ----------
// Envois programmés arrivés à échéance, rappels « Plus tard »
function tick() {
  const now = Date.now();
  for (const s of [...M.scheduled.values()]) if (s.at <= now && !s.error) sendScheduled(s).catch(() => {});
  for (const [user, items] of Object.entries(M.saved)) {
    const online = rt.isOnline(user);
    if (!online && !push.canPush(user)) continue; // le rappel attend que la personne soit joignable
    for (const [id, s] of items) {
      if (!s.remindAt || s.reminded || s.done || s.remindAt > now) continue;
      const m = M.byId.get(id);
      if (!m || !M.canSee(user, m.channel)) continue;
      s.reminded = true;
      M.db.write(M.db.S.saveSaved(user, id, s)).catch(() => {});
      if (online) rt.toUser(user, 'reminder', savedView(id, s));
      if (!rt.isActive(user)) push.notify(user, { t: 'reminder', id, ch: m.channel, parent: m.parent && !m.broadcast ? m.parent : null, name: M.users[m.user]?.profile?.displayName || m.user }, { urgency: 'high' });
    }
  }
}
// Messages éphémères : supprime ce qui a dépassé la durée choisie. Un fil disparaît quand sa dernière réponse a expiré ;
// les messages épinglés sont gardés, comme ceux d'avant le réglage (`at`) : sous l'un d'eux, chaque réponse expire seule.
async function sweep() {
  for (const [ch, { ms, at }] of M.retention) {
    const limit = Date.now() - ms, doomed = [], parents = new Set();
    for (const m of M.messages) {
      if (m.ts >= limit) break;
      if (m.channel !== ch || m.pinned || m.ts < at) continue;
      const parent = m.parent && M.byId.get(m.parent);
      if (parent && parent.ts >= at) continue; // part avec son fil
      if (parent) parents.add(parent);
      const replies = M.replies.get(m.id) || [];
      if (replies.length && (replies.at(-1).ts >= limit || replies.some(r => r.pinned))) continue;
      doomed.push(...replies, m);
      if (doomed.length >= 2000) break; // le reste au prochain passage
    }
    if (!doomed.length) continue;
    await removeMessages(doomed);
    rt.broadcast('purge', { channel: ch, ids: doomed.map(m => m.id) }, ch);
    for (const p of parents) rt.broadcast('update', M.out(p), ch); // nombre de réponses
  }
}
const timers = [setInterval(tick, 5000), setInterval(() => sweep().catch(err => console.error('Messages éphémères :', err.message)), 60e3)];
timers.forEach(t => t.unref());
const stop = () => timers.forEach(clearInterval);

module.exports = { publish, sweep, stop };
