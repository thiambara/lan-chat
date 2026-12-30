// Canaux : création (publique ou privée), sujet et description, rejoindre / quitter, membres, archivage, suppression,
// conversations de groupe, messages éphémères, et distribution des clés de chiffrement de canal.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const M = require('../model');
const rt = require('../realtime');
const { route, fail, validEnc, cleanEnc, str, strings } = require('../http');
const calls = require('./calls');
const { CHANNEL_RE, RESERVED, GROUP_MAX, UPLOAD_DIR } = require('../config');

const slug = s => String(s || '').toLowerCase().trim()
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9\-_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

// Annonce l'état d'un canal à ceux qui le voient, et sa disparition à ceux qui viennent de perdre l'accès
function announce(c, removed = []) {
  rt.broadcast('channel', M.channelView(c), c.name);
  for (const u of removed) rt.toUser(u, 'channel-gone', { name: c.name });
}
const channelOr404 = (me, name) => {
  const c = M.channel(name);
  if (!c || !M.canSee(me, name)) fail(404, 'Canal introuvable');
  return c;
};
const canManage = (me, c) => M.isAdmin(me) || c.createdBy === me;

// Le nom est pris tout de suite (deux créations simultanées), et rendu si l'écriture échoue
async function create(c, members) {
  M.channels.set(c.name, c);
  M.members.set(c.name, members);
  try { await M.db.batch([M.db.S.saveChannel(c), ...[...members].map(u => M.db.S.addMember(c.name, u))]); }
  catch (err) { M.channels.delete(c.name); M.members.delete(c.name); throw err; }
}

route('POST', '/api/channels', async ({ me, body, ctx }) => {
  const b = await body();
  const name = slug(b.name);
  if (!CHANNEL_RE.test(name)) fail(400, 'Nom invalide : lettres minuscules, chiffres et tirets');
  if (RESERVED.has(name)) fail(400, 'Ce nom est réservé, choisis-en un autre');
  if (M.channels.has(name)) fail(409, `#${name} existe déjà`);
  const c = {
    name, kind: 'channel', title: '', created: Date.now(), createdBy: me, private: !!b.private, archived: false,
    topic: str(b.topic, 250), description: str(b.description, 1000),
  };
  // Canal public : tout le monde le rejoint (petite équipe). Privé : le créateur et les personnes invitées.
  const invited = b.private
    ? [me, ...strings(b.members).filter(M.active)]
    : Object.keys(M.users).filter(M.active);
  const members = new Set(invited);
  await create(c, members);
  announce(c);
  ctx.status = 201;
  return M.channelView(c);
});

route('PATCH', '/api/channels/:name', async ({ me, params, body }) => {
  const c = channelOr404(me, params.name);
  const b = await body();
  if (!M.isMember(me, c.name)) fail(403, 'Rejoins le canal pour le modifier');
  const next = {}; // appliqué une fois enregistré
  if ('title' in b) { if (c.kind !== 'group') fail(400, 'Seul un groupe peut être renommé'); next.title = str(b.title, 60); }
  if ('topic' in b) next.topic = str(b.topic, 250);
  if ('description' in b) next.description = str(b.description, 1000);
  if ('archived' in b) {
    if (!canManage(me, c)) fail(403, 'Seuls la personne qui a créé le canal et les admins peuvent l\'archiver');
    if (c.name === 'general') fail(400, '#general ne peut pas être archivé');
    next.archived = !!b.archived;
  }
  await M.db.write(M.db.S.saveChannel({ ...c, ...next }));
  Object.assign(c, next);
  if (next.archived) calls.evict(c.name);
  announce(c);
  return M.channelView(c);
});

route('POST', '/api/channels/:name/join', async ({ me, params }) => {
  const c = channelOr404(me, params.name);
  if (c.archived) fail(400, 'Ce canal est archivé');
  if (!M.members.get(c.name).has(me)) {
    M.members.get(c.name).add(me);
    await M.db.write(M.db.S.addMember(c.name, me));
    announce(c);
  }
  return M.channelView(c);
});

route('POST', '/api/channels/:name/leave', async ({ me, params }) => {
  const c = channelOr404(me, params.name);
  if (c.name === 'general') fail(400, 'Tout le monde reste dans #general');
  if (M.members.get(c.name).delete(me)) {
    await M.db.write(M.db.S.removeMember(c.name, me));
    calls.evict(c.name, [me]);
    announce(c, c.private ? [me] : []);
    if (!c.private) rt.toUser(me, 'channel', M.channelView(c));
  }
  return { ok: true };
});

// Membres d'un canal privé : tout membre peut inviter ; retirer est réservé au créateur et aux admins.
// (Pas de rotation de clé au départ de quelqu'un : il ne reçoit plus rien, mais garde la clé déjà reçue.)
route('POST', '/api/channels/:name/members', async ({ me, params, body }) => {
  const c = channelOr404(me, params.name);
  const b = await body();
  if (!M.isMember(me, c.name)) fail(403, 'Tu n\'es pas membre de ce canal');
  const set = M.members.get(c.name);
  const add = [...new Set(strings(b.add))].filter(u => M.active(u) && !set.has(u));
  const remove = [...new Set(strings(b.remove))].filter(u => set.has(u) && u !== me);
  if (c.kind === 'group' && set.size + add.length > GROUP_MAX) fail(400, `${GROUP_MAX} personnes au maximum dans un groupe : crée plutôt un canal`);
  if (remove.length && c.name === 'general') fail(400, 'Tout le monde reste dans #general');
  if (remove.length && !canManage(me, c)) fail(403, 'Seuls la personne qui a créé le canal et les admins peuvent retirer quelqu\'un');
  add.forEach(u => set.add(u));
  remove.forEach(u => set.delete(u));
  await M.db.batch([...add.map(u => M.db.S.addMember(c.name, u)), ...remove.map(u => M.db.S.removeMember(c.name, u))]);
  calls.evict(c.name, remove);
  announce(c, c.private ? remove : []);
  if (!c.private) remove.forEach(u => rt.toUser(u, 'channel', M.channelView(c)));
  return M.channelView(c);
});

// Suppression définitive (canal archivé d'abord : on ne supprime pas par erreur) : messages, fichiers, notes et clés
route('DELETE', '/api/channels/:name', async ({ me, params }) => {
  const c = channelOr404(me, params.name);
  if (!canManage(me, c)) fail(403, 'Seuls la personne qui a créé le canal et les admins peuvent le supprimer');
  if (c.name === 'general') fail(400, '#general ne peut pas être supprimé');
  if (!c.archived) fail(400, 'Archive d\'abord ce canal');
  const viewers = Object.keys(M.users).filter(u => M.canSee(u, c.name));
  const doomed = M.messages.filter(m => m.channel === c.name);
  await M.db.batch([...M.db.S.wipeChannel(c.name), ...doomed.map(m => M.db.S.deleteSavedFor(m.id))]);
  for (const m of doomed) {
    for (const s of Object.values(M.saved)) s.delete(m.id);
    for (const f of M.filesOf(m)) fs.rm(path.join(UPLOAD_DIR, f.id), { force: true }, () => {});
  }
  calls.evict(c.name);
  M.dropConvo(c.name);
  for (const u of viewers) rt.toUser(u, 'channel-gone', { name: c.name });
  return { ok: true };
});

// ---------- Conversations de groupe ----------
// Un groupe est un canal privé sans nom imposé : même chiffrement, mêmes règles, mais affiché avec les messages directs.
route('POST', '/api/groups', async ({ me, body, ctx }) => {
  const b = await body();
  const names = [...new Set([me, ...strings(b.members).filter(M.active)])].sort();
  if (names.length < 3) fail(400, 'Choisis au moins deux autres personnes');
  if (names.length > GROUP_MAX) fail(400, `${GROUP_MAX} personnes au maximum dans un groupe : crée plutôt un canal`);
  const title = str(b.title, 60);
  // Mêmes personnes, pas de titre demandé : on rouvre le groupe existant
  const same = !title && [...M.channels.values()].find(c => c.kind === 'group' && !c.title && !c.archived
    && M.members.get(c.name).size === names.length && names.every(n => M.members.get(c.name).has(n)));
  if (same) return M.channelView(same);
  const c = { name: 'g-' + crypto.randomBytes(6).toString('hex'), kind: 'group', title, created: Date.now(), createdBy: me, private: true, archived: false, topic: '', description: '' };
  await create(c, new Set(names));
  announce(c);
  ctx.status = 201;
  return M.channelView(c);
});

// ---------- Messages éphémères ----------
// Durée de vie des messages d'une conversation (0 = illimitée). Les messages épinglés sont conservés.
// `at` : début du réglage. Seuls les messages envoyés depuis sont concernés, pour que personne ne puisse effacer
// l'historique des autres. Changer la durée d'un réglage déjà actif garde son début ; le couper puis le remettre en donne un nouveau.
route('PATCH', '/api/convo', async ({ me, body }) => {
  const b = await body();
  const ch = str(b.channel, 80);
  if (!M.validConvo(ch) || !M.isMember(me, ch)) fail(400, 'Conversation inconnue');
  const c = M.channel(ch);
  if (c && c.kind !== 'group' && !canManage(me, c)) fail(403, 'Seuls la personne qui a créé le canal et les admins peuvent changer ce réglage');
  const ms = Math.round(Number(b.retention)) || 0;
  if (ms && !(ms >= 3600e3 && ms <= 3660 * 864e5)) fail(400, 'Durée invalide (1 heure au minimum)');
  const r = { ms, by: me, at: M.retention.get(ch)?.at || Date.now() };
  if (ms) M.retention.set(ch, r); else M.retention.delete(ch);
  await M.db.write(M.db.S.saveRetention(ch, r));
  if (c) announce(c); else rt.broadcast('convo', { channel: ch, retention: ms }, ch);
  return { channel: ch, retention: ms };
});

// ---------- Clés de canal ----------
// Chaque personne autorisée reçoit la clé du canal chiffrée pour elle (ECDH avec la clé publique de l'expéditeur).
// Canal public : tous les comptes. Canal privé : ses membres seulement.
route('POST', '/api/keys', async ({ me, body }) => {
  const b = await body();
  const ch = str(b.channel, 80);
  const c = channelOr404(me, ch);
  const keys = b.keys && typeof b.keys === 'object' ? b.keys : {};
  const existing = M.keyHolders(ch);
  // Seul un détenteur de la clé peut la partager ; le premier à créer la clé doit se l'inclure.
  if (existing.length && !existing.includes(me)) fail(409, 'La clé de ce canal existe déjà', { holders: existing });
  // Quelqu'un qui a déjà la clé n'en crée pas une autre (deux onglets, page rechargée) : il doit reprendre la sienne
  if (existing.includes(me) && keys[me]) fail(409, 'Tu as déjà la clé de ce canal', { holders: existing });
  if (!existing.length && !validEnc(keys[me])) fail(400, 'La clé doit inclure son créateur');
  const allowed = to => M.users[to] && (!c.private || M.members.get(ch).has(to));
  const added = Object.entries(keys)
    .filter(([to, wrapped]) => allowed(to) && !M.chanKeys[ch]?.[to] && validEnc(wrapped)) // jamais d'écrasement
    .map(([to, wrapped]) => [to, { from: me, fromPub: M.users[me].pub, wrapped: cleanEnc(wrapped) }]);
  // La clé est retenue AVANT d'attendre la base : deux personnes qui créent la clé au même instant ne peuvent pas
  // toutes deux réussir (sinon une partie des messages deviendrait illisible après un redémarrage).
  const held = M.chanKeys[ch] = M.chanKeys[ch] || Object.create(null);
  for (const [to, e] of added) held[to] = e;
  try { await M.db.batch(added.map(([to, e]) => M.db.S.saveKey(ch, to, e))); }
  catch (err) { for (const [to, e] of added) if (held[to] === e) delete held[to]; throw err; }
  if (added.length) rt.broadcast('keys', { channel: ch, holders: M.keyHolders(ch) }, ch);
  return { holders: M.keyHolders(ch) };
});
route('GET', '/api/keys', ({ me }) => {
  const mine = {}, holders = {};
  for (const c of M.visibleChannels(me)) {
    holders[c.name] = M.keyHolders(c.name);
    if (M.chanKeys[c.name]?.[me]) mine[c.name] = M.chanKeys[c.name][me];
  }
  return { mine, holders };
});
