// Espace de travail : flux temps réel, annuaire et profils, préférences, lus et accusés de lecture, notifications push,
// emoji de l'équipe, administration.
const crypto = require('crypto');
const fsp = require('fs/promises');
const os = require('os');
const M = require('../model');
const rt = require('../realtime');
const huddles = require('./calls');
const { dropSessions } = require('./auth');
const push = require('../push');
const { route, fail, str, date, buildId } = require('../http');
const { MAX_AVATAR, MAX_EMOJI, EMOJI_NAME_RE, UPLOAD_DIR, VERSION } = require('../config');

// ---------- Flux temps réel ----------
// À la connexion, l'onglet reçoit d'un coup tout ce qu'il faut pour s'afficher (« hello »).
function hello(me, session) {
  const { unread, threads } = M.unreadFor(me);
  const mine = {}, holders = {};
  for (const c of M.visibleChannels(me)) {
    holders[c.name] = M.keyHolders(c.name);
    if (M.chanKeys[c.name]?.[me]) mine[c.name] = M.chanKeys[c.name][me];
  }
  return {
    me, version: VERSION, build: buildId(), session: session.id,
    settings: M.settingsOf(me),
    push: push.publicKey(),
    emojis: [...M.emojis.values()].map(emojiView),
    retention: Object.fromEntries([...M.retention].filter(([ch]) => M.isDm(ch) && M.canSee(me, ch)).map(([ch, r]) => [ch, r.ms])),
    workspace: M.workspace,
    users: Object.keys(M.users).map(M.userView),
    channels: M.visibleChannels(me).map(M.channelView),
    dms: [...(M.dmsOf.get(me) || [])],
    last: Object.fromEntries([...(M.dmsOf.get(me) || []), ...M.visibleChannels(me).map(c => c.name)].map(ch => [ch, M.convo(ch).last])),
    ...rt.presence(),
    rooms: huddles.roomsFor(me),
    prefs: M.prefs[me] || {},
    reads: M.reads[me] || {},
    unread, threads,
    keys: { mine, holders },
    saved: [...M.savedOf(me)].filter(([, s]) => !s.done).map(([id]) => id),
    scheduled: [...M.scheduled.values()].filter(s => s.user === me).length,
  };
}

route('GET', '/api/events', ({ req, res, url, me, session }) => {
  // X-Accel-Buffering : empêche un éventuel proxy de retenir le flux temps réel
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 2000\n\n');
  const client = { res, user: me, session: session.id, deviceId: String(url.searchParams.get('device') || '').slice(0, 64), active: url.searchParams.get('idle') !== '1' };
  rt.add(client);
  huddles.deviceBack(me, client.deviceId);
  rt.send(client, 'hello', hello(me, session));
  for (const signal of huddles.ringingFor(me)) rt.send(client, 'call', signal);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  res.on('close', () => {
    clearInterval(ping);
    rt.remove(client);
    huddles.dropDevice(me, client.deviceId);
  });
  return false; // réponse gérée ici (flux ouvert)
});
// L'onglet est au premier plan et la personne devant l'écran (ou non) : sert à la pastille « absent » et aux push
route('POST', '/api/active', async ({ me, body }) => {
  const b = await body();
  for (const c of rt.clients) if (c.user === me && c.deviceId === b.deviceId) c.active = !!b.active;
  rt.presenceChanged();
  return { ok: true };
});

// ---------- Annuaire et profil ----------
route('GET', '/api/users', () => ({ users: Object.keys(M.users).map(M.userView) }));

const minutes = v => Math.min(1439, Math.max(0, Math.round(Number(v) || 0)));
const cleanQuiet = q => (q && q.on ? { on: true, from: minutes(q.from), to: minutes(q.to), weekend: !!q.weekend, tz: str(q.tz, 60) || 'UTC' } : null);
// Profil : nom complet, fonction, statut (emoji + texte + échéance), pause des notifications, absent,
// et réglages personnels (notifications, heures calmes, accusés de lecture)
route('PATCH', '/api/me', async ({ me, body }) => {
  const b = await body();
  const p = { ...M.users[me].profile };
  if ('displayName' in b) p.displayName = str(b.displayName, 60);
  if ('title' in b) p.title = str(b.title, 80);
  if ('status' in b) {
    p.status = b.status && (b.status.text || b.status.emoji)
      ? { emoji: str(b.status.emoji, 34), text: str(b.status.text, 100), until: date(b.status.until) }
      : null;
  }
  if ('dndUntil' in b) p.dndUntil = date(b.dndUntil);
  if ('away' in b) p.away = !!b.away;
  if (b.notify) p.notify = { level: ['all', 'mentions', 'none'].includes(b.notify.level) ? b.notify.level : 'mentions', preview: b.notify.preview !== false };
  if ('quiet' in b) p.quiet = cleanQuiet(b.quiet);
  if ('receipts' in b) p.receipts = !!b.receipts;
  await M.db.write(M.db.S.saveUser(me, { ...M.users[me], profile: p })); // retenu une fois enregistré
  M.users[me].profile = p;
  if (['displayName', 'title', 'status', 'dndUntil', 'away'].some(k => k in b)) rt.broadcast('user', M.userView(me));
  if (['notify', 'quiet', 'receipts'].some(k => k in b)) rt.toUser(me, 'settings', M.settingsOf(me));
  return M.userView(me);
});

// Photo de profil : réduite et convertie par le navigateur (data: URL d'image), servie ensuite comme une image.
route('PUT', '/api/me/avatar', async ({ me, body }) => {
  const { image } = await body();
  if (image === null) M.users[me].avatar = null;
  else {
    const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(image || ''));
    if (!m || m[2].length > MAX_AVATAR * 1.37) fail(400, 'Image invalide ou trop lourde');
    M.users[me].avatar = image;
  }
  // Clé aléatoire dans l'adresse de l'image : seuls les comptes connectés (qui lisent l'annuaire) la connaissent
  M.users[me].profile = { ...M.users[me].profile, avatarKey: crypto.randomBytes(9).toString('hex') };
  await M.saveUser(me);
  rt.broadcast('user', M.userView(me));
  return M.userView(me);
});
route('GET', '/api/avatar/:name/:key', ({ req, res, params }) => {
  const u = M.users[params.name];
  if (!u?.avatar || u.profile?.avatarKey !== params.key) fail(404, 'Pas de photo');
  return serveImage(req, res, u.avatar, params.key);
}, { public: true });
// Image gardée en base sous forme de « data: URL », servie comme une image ordinaire
function serveImage(req, res, data, key) {
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/.exec(data);
  if (!m) fail(404, 'Image introuvable');
  const etag = `"${key}"`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return false; }
  const buf = Buffer.from(m[2], 'base64');
  res.writeHead(200, { 'Content-Type': m[1], 'Content-Length': buf.length, ETag: etag, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
  res.end(buf);
  return false;
}

// ---------- Emoji de l'équipe ----------
const emojiView = e => ({ name: e.name, by: e.by, url: `/api/emoji/${e.name}/${e.key}` });
const emojiChanged = () => rt.broadcast('emojis', { emojis: [...M.emojis.values()].map(emojiView) });
route('POST', '/api/emoji', async ({ me, body, ctx }) => {
  const b = await body();
  const name = str(b.name, 32).toLowerCase();
  if (!EMOJI_NAME_RE.test(name)) fail(400, 'Nom invalide (2 à 32 : lettres sans accent, chiffres, - _ +)');
  if (M.emojis.has(name)) fail(409, 'Ce nom d\'emoji est déjà pris');
  if (M.emojis.size >= 300) fail(400, '300 emoji au maximum : supprimes-en avant d\'en ajouter');
  const m = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image || ''));
  if (!m || m[2].length > MAX_EMOJI * 1.37) fail(400, 'Image invalide ou trop lourde (64 Ko max)');
  const e = { name, image: b.image, key: crypto.randomBytes(9).toString('hex'), by: me, created: Date.now() };
  M.emojis.set(name, e);
  await M.db.write(M.db.S.saveEmoji(e));
  emojiChanged();
  ctx.status = 201;
  return emojiView(e);
});
route('DELETE', '/api/emoji/:name', async ({ me, params }) => {
  const e = M.emojis.get(params.name);
  if (!e) fail(404, 'Emoji introuvable');
  if (e.by !== me && !M.isAdmin(me)) fail(403, 'Seule la personne qui l\'a ajouté et les admins peuvent le supprimer');
  M.emojis.delete(e.name);
  await M.db.write(M.db.S.deleteEmoji(e.name));
  emojiChanged();
  return { ok: true };
});
route('GET', '/api/emoji/:name/:key', ({ req, res, params }) => {
  const e = M.emojis.get(params.name);
  if (!e || e.key !== params.key) fail(404, 'Emoji introuvable');
  return serveImage(req, res, e.image, e.key);
}, { public: true });

// ---------- Notifications push ----------
route('POST', '/api/push', async ({ me, session, body }) => {
  const b = await body();
  if (!push.publicKey()) fail(400, 'Les notifications push sont désactivées sur ce serveur');
  const { endpoint, keys } = b.subscription || {};
  const ok = (v, n) => typeof v === 'string' && /^[\w-]+=*$/.test(v) && Buffer.from(v, 'base64url').length === n;
  if (typeof endpoint !== 'string' || endpoint.length > 1000 || !push.validEndpoint(endpoint)) fail(400, 'Service de notification non pris en charge');
  if (!ok(keys?.p256dh, 65) || !ok(keys?.auth, 16)) fail(400, 'Abonnement invalide');
  const p = { endpoint, user: me, session: session.id, p256dh: keys.p256dh, auth: keys.auth, created: Date.now() };
  M.push.set(endpoint, p);
  await M.db.write(M.db.S.savePush(p));
  return { ok: true };
});
route('DELETE', '/api/push', async ({ me, session, body }) => {
  const { endpoint } = await body();
  const mine = [...M.push.values()].filter(p => p.user === me && (endpoint ? p.endpoint === endpoint : p.session === session.id));
  mine.forEach(p => M.push.delete(p.endpoint));
  await M.db.batch(mine.map(p => M.db.S.deletePush(p.endpoint)));
  return { ok: true };
});
route('POST', '/api/push/test', ({ me }) => ({ sent: push.notify(me, { t: 'test' }, { urgency: 'high', ttl: 60 }) }));

// ---------- Préférences par conversation : favori, sourdine, masquée, section de la barre latérale ----------
route('POST', '/api/prefs', async ({ me, body }) => {
  const b = await body();
  const ch = str(b.channel, 80);
  if (!M.validConvo(ch) || !M.canSee(me, ch)) fail(400, 'Conversation inconnue');
  const patch = {};
  for (const k of ['starred', 'muted', 'hidden']) if (k in b) patch[k] = !!b[k];
  if ('section' in b) patch.section = str(b.section, 40);
  const pref = await M.setPref(me, ch, patch);
  rt.toUser(me, 'prefs', { channel: ch, pref });
  return pref;
});

// ---------- Lus (synchronisés entre appareils) ----------
// key : une conversation, ou "t:<id>" pour un fil. `force` permet de reculer (« Marquer comme non lu »).
route('POST', '/api/read', async ({ me, body }) => {
  const b = await body();
  const key = str(b.key, 80);
  let id = Math.min(M.nextId - 1, Math.max(0, Math.floor(Number(b.id)) || 0)); // jamais au-delà du dernier message
  const thread = /^t:(\d+)$/.exec(key);
  if (thread) { const p = M.byId.get(Number(thread[1])); if (!p || !M.canSee(me, p.channel)) fail(400, 'Fil inconnu'); }
  else if (!M.validConvo(key) || !M.canSee(me, key)) fail(400, 'Conversation inconnue');
  // « Tout marquer comme lu » sans connaître le dernier message
  if (b.latest) id = thread ? (M.replies.get(Number(thread[1])) || []).at(-1)?.id || 0 : M.convo(key).last;
  if (id > M.readOf(me, key) || b.force) {
    await M.setRead(me, key, id);
    rt.toUser(me, 'read', { key, id, unread: M.unreadOne(me, key) });
    // Accusés de lecture : messages directs et groupes seulement, et seulement si la personne les partage
    if (!thread && M.hasReceipts(key) && sharesReceipts(me)) {
      for (const u of M.audience(key)) if (u !== me && sharesReceipts(u)) rt.toUser(u, 'receipt', { channel: key, user: me, id });
    }
  }
  return { key, id: M.readOf(me, key) };
});

// Qui a lu jusqu'où (réciproque : qui ne partage pas ses accusés ne voit pas ceux des autres)
const sharesReceipts = u => M.users[u].profile?.receipts !== false;
route('GET', '/api/receipts', ({ me, url }) => {
  const ch = url.searchParams.get('channel') || '';
  if (!M.canSee(me, ch)) fail(403, 'Accès refusé');
  if (!M.hasReceipts(ch) || !sharesReceipts(me)) return { reads: {} };
  return { reads: Object.fromEntries(M.audience(ch).filter(u => u !== me && M.users[u] && sharesReceipts(u)).map(u => [u, M.readOf(u, ch)])) };
});

// ---------- « est en train d'écrire » ----------
route('POST', '/api/typing', async ({ me, body }) => {
  const b = await body();
  const channel = str(b.channel, 80);
  if (M.validConvo(channel) && M.isMember(me, channel)) {
    rt.broadcast('typing', { user: me, channel, parent: Number(b.parent) || null }, channel);
  }
  return { ok: true };
});

// ---------- Administration (propriétaire et admins) ----------
const needAdmin = me => { if (!M.isAdmin(me)) fail(403, 'Réservé aux administrateurs'); };
const newCode = () => {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const part = () => Array.from(crypto.randomBytes(4), b => alphabet[b % alphabet.length]).join('');
  return `${part()}-${part()}`;
};

route('GET', '/api/admin', ({ me }) => {
  needAdmin(me);
  return { workspace: M.workspace, accessCode: M.accessCode, codeFromEnv: !!process.env.LANCHAT_CODE };
});
route('PATCH', '/api/admin', async ({ me, body }) => {
  needAdmin(me);
  const b = await body();
  if ('name' in b) {
    M.workspace.name = str(b.name, 40) || 'LAN Chat';
    await M.db.setConfig('workspaceName', M.workspace.name);
    rt.broadcast('workspace', M.workspace);
  }
  if (b.regenerateCode) {
    if (process.env.LANCHAT_CODE) fail(409, 'Le code est fixé par la variable LANCHAT_CODE du serveur');
    M.accessCode = newCode();
    await M.db.setConfig('accessCode', M.accessCode);
  }
  return { workspace: M.workspace, accessCode: M.accessCode, codeFromEnv: !!process.env.LANCHAT_CODE };
});
// Tableau de bord : qui, combien, quelle place (aucun contenu : le serveur ne peut pas le lire)
let uploadsSize = { at: 0, bytes: 0, count: 0 };
async function measureUploads() {
  if (Date.now() - uploadsSize.at < 60e3) return uploadsSize;
  let bytes = 0, count = 0;
  for (const f of await fsp.readdir(UPLOAD_DIR)) { bytes += (await fsp.stat(`${UPLOAD_DIR}/${f}`).catch(() => ({ size: 0 }))).size; count++; }
  return uploadsSize = { at: Date.now(), bytes, count };
}
route('GET', '/api/admin/stats', async ({ me }) => {
  needAdmin(me);
  const days = 30, start = new Date();
  start.setHours(0, 0, 0, 0);
  const first = start.getTime() - (days - 1) * 864e5;
  const daily = Array.from({ length: days }, (_, i) => ({ day: first + i * 864e5, messages: 0, users: new Set() }));
  const channels = new Map();
  for (let i = M.messages.length - 1; i >= 0 && M.messages[i].ts >= first; i--) {
    const m = M.messages[i], d = daily[Math.min(days - 1, Math.floor((m.ts - first) / 864e5))];
    d.messages++; d.users.add(m.user);
    if (!M.isDm(m.channel) && M.canSee(me, m.channel)) channels.set(m.channel, (channels.get(m.channel) || 0) + 1);
  }
  const users = Object.keys(M.users);
  const disk = await fsp.statfs(UPLOAD_DIR).catch(() => null);
  const files = await measureUploads();
  return {
    version: VERSION, node: process.version, database: M.db.label.split(' ')[0], uptime: Math.round(process.uptime()),
    memory: process.memoryUsage().rss, load: os.loadavg()[0],
    messages: M.messages.length, channels: [...M.channels.values()].filter(c => c.kind === 'channel').length,
    users: users.filter(M.active).length, deactivated: users.filter(u => !M.active(u)).length, online: rt.presence().online.length,
    files: { count: files.count, bytes: files.bytes }, disk: disk ? { free: disk.bavail * disk.bsize, total: disk.blocks * disk.bsize } : null,
    daily: daily.map(d => ({ day: d.day, messages: d.messages, users: d.users.size })),
    top: [...channels].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, count]) => ({ name, count, title: M.channels.get(name)?.title || '' })),
    lastSeen: Object.fromEntries(users.map(u => [u, M.users[u].lastSeen || null])),
    recovery: users.filter(u => M.users[u].recovery).length,
  };
});
// Rôle (admin/membre) et désactivation d'un compte
route('POST', '/api/admin/users/:name', async ({ me, params, body }) => {
  needAdmin(me);
  const b = await body();
  const u = M.users[params.name];
  if (!u) fail(404, 'Compte introuvable');
  if (u.role === 'owner') fail(403, 'Le compte propriétaire ne peut pas être modifié');
  if (params.name === me) fail(400, 'Tu ne peux pas modifier ton propre compte ici');
  if ('role' in b) u.role = b.role === 'admin' ? 'admin' : 'member';
  if ('deactivated' in b) u.deactivated = !!b.deactivated;
  await M.saveUser(params.name);
  if (u.deactivated) { rt.kick(params.name, 'Ton compte a été désactivé.'); await dropSessions(params.name); }
  rt.broadcast('user', M.userView(params.name));
  return M.userView(params.name);
});

module.exports = { newCode };
