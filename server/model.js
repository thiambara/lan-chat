// État du serveur, gardé en mémoire pour la rapidité ; chaque changement est écrit aussitôt dans la base (db.js).
//
// Conversations :
//   - canal          "general", "projet-x"…  (public : tout le monde peut le lire et le rejoindre ; privé : membres seulement)
//   - groupe         "g-…"                    (canal privé de type « group » : conversation à plusieurs, sans nom imposé)
//   - message direct "@alice|bob"            (noms triés ; "@alice|alice" = notes personnelles)
// Message : { id, channel, user, enc: { iv, ct }, ts, parent?, broadcast?, edited?, reactions?, mentions?, pinned?,
//             file?: { id, size }, files?: [{ id, size }] }   (files : les pièces jointes après la première)
// (les anciens messages d'avant le chiffrement ont un champ `text` en clair)
//
// Les messages sont rangés par conversation, triés par id : lire une page, compter les non-lus ou retrouver
// un fichier ne parcourt jamais tout l'historique.
const dict = () => Object.create(null);

const M = {
  db: null,
  users: dict(),    // nom -> { authSalt, authHash, kdfSalt, pub, encPriv, created, role, deactivated, profile, avatar, recovery, lastSeen }
  sessions: dict(), // sha256(jeton) -> { id, user, created, lastSeen, label }
  chanKeys: dict(), // canal -> { destinataire -> { from, fromPub, wrapped } }
  channels: new Map(), // nom -> { name, kind, title, created, topic, description, private, archived, createdBy }
  members: new Map(),  // canal -> Set(noms)
  prefs: dict(),    // nom -> { conversation -> { starred, muted, hidden, section } }
  reads: dict(),    // nom -> { conversation | "t:<id du fil>" -> dernier id lu }
  saved: dict(),    // nom -> Map(id du message -> { ts, remindAt, reminded, done })
  scheduled: new Map(), // id -> { id, user, channel, parent, enc, mentions, at, created }
  notes: new Map(),     // id -> { id, channel, enc, version, created, createdBy, updated, updatedBy }
  retention: new Map(), // conversation -> { ms, by, at } (messages éphémères)
  push: new Map(),      // adresse d'abonnement -> { endpoint, user, session, p256dh, auth, created }
  emojis: new Map(),    // nom -> { name, image, key, by, created }
  messages: [],         // tous, triés par id
  byId: new Map(),
  convos: new Map(),    // conversation -> { list, files, pins } (list : messages visibles dans la conversation, triés)
  fileOwner: new Map(), // id de fichier -> message
  replies: new Map(),   // id du parent -> [réponses]
  threadsOf: new Map(), // nom -> Set(ids des fils auxquels il participe)
  dmsOf: new Map(),     // nom -> Set(messages directs)
  nextId: 1,
  pendingFiles: new Map(), // fichiers envoyés mais pas encore rattachés à un message : id -> { user, size, ts }
  accessCode: '',
  workspace: { name: 'LAN Chat' },
};

M.init = (db, loaded) => {
  M.db = db;
  for (const k of ['users', 'sessions', 'chanKeys', 'prefs', 'reads', 'saved']) M[k] = loaded[k];
  M.channels = new Map(loaded.channels.map(c => [c.name, c]));
  M.members = new Map(loaded.channels.map(c => [c.name, loaded.members[c.name] || new Set()]));
  M.scheduled = new Map(loaded.scheduled.map(s => [s.id, s]));
  M.notes = new Map(loaded.notes.map(n => [n.id, n]));
  M.retention = new Map(loaded.retention);
  M.push = new Map(loaded.push.map(p => [p.endpoint, p]));
  M.emojis = new Map(loaded.emojis.map(e => [e.name, e]));
  loaded.messages.forEach(M.addToIndex);
};

// ---------- Comptes ----------
M.active = name => !!M.users[name] && !M.users[name].deactivated;
M.isAdmin = name => ['owner', 'admin'].includes(M.users[name]?.role);
// Ce que tout le monde peut savoir d'un compte (l'annuaire)
M.userView = name => {
  const u = M.users[name];
  const p = u.profile || {};
  const status = p.status && (!p.status.until || p.status.until > Date.now()) ? p.status : null;
  return {
    name, pub: u.pub, role: u.role, deactivated: !!u.deactivated, created: u.created,
    displayName: p.displayName || '', title: p.title || '', status,
    dndUntil: p.dndUntil && p.dndUntil > Date.now() ? p.dndUntil : null,
    away: !!p.away, avatar: u.avatar ? p.avatarKey || '' : '',
  };
};
// Réglages personnels, envoyés à leur propriétaire seulement
M.settingsOf = name => {
  const p = M.users[name].profile || {};
  return { notify: p.notify || null, quiet: p.quiet || null, receipts: p.receipts !== false, recovery: M.users[name].recovery?.created || null };
};
M.saveUser = name => M.db.write(M.db.S.saveUser(name, M.users[name]));
// Heures calmes : { on, from: minutes, to: minutes, weekend, tz: fuseau IANA }
M.inQuiet = (q, now = Date.now()) => {
  if (!q?.on) return false;
  let parts;
  try { parts = new Intl.DateTimeFormat('en-GB', { timeZone: q.tz || 'UTC', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now); }
  catch { return false; }
  const get = t => parts.find(p => p.type === t)?.value;
  if (q.weekend && ['Sat', 'Sun'].includes(get('weekday'))) return true;
  const min = (Number(get('hour')) % 24) * 60 + Number(get('minute'));
  return q.from === q.to ? false : q.from < q.to ? min >= q.from && min < q.to : min >= q.from || min < q.to;
};
M.isQuiet = name => {
  const p = M.users[name]?.profile || {};
  return (p.dndUntil || 0) > Date.now() || M.inQuiet(p.quiet);
};

// ---------- Conversations ----------
M.isDm = ch => ch.startsWith('@');
M.dmMembers = ch => ch.slice(1).split('|');
M.dmId = (a, b) => '@' + [a, b].sort().join('|');
M.channel = ch => M.channels.get(ch) || null;
M.isMember = (user, ch) => M.isDm(ch) ? M.dmMembers(ch).includes(user) : !!M.members.get(ch)?.has(user);
// Lire une conversation
M.canSee = (user, ch) => {
  if (M.isDm(ch)) return M.dmMembers(ch).includes(user);
  const c = M.channels.get(ch);
  return !!c && (!c.private || M.members.get(ch).has(user));
};
M.validDm = ch => {
  const names = M.dmMembers(ch);
  return M.isDm(ch) && names.length === 2 && names.every(n => M.users[n]) && M.dmId(names[0], names[1]) === ch;
};
M.validConvo = ch => M.channels.has(ch) || M.validDm(ch);
M.keyHolders = ch => Object.keys(M.chanKeys[ch] || {});
M.channelView = c => ({ ...c, members: [...(M.members.get(c.name) || [])], retention: M.retention.get(c.name)?.ms || 0 });
// Canaux visibles : publics + privés dont on est membre
M.visibleChannels = user => [...M.channels.values()].filter(c => M.canSee(user, c.name));
// Petites conversations où l'on montre qui a lu (messages directs et groupes)
M.hasReceipts = ch => M.isDm(ch) || M.channels.get(ch)?.kind === 'group';
M.audience = ch => M.isDm(ch) ? [...new Set(M.dmMembers(ch))] : [...(M.members.get(ch) || [])];

// ---------- Messages ----------
const inList = m => !m.parent || !!m.broadcast; // visible dans la conversation (racine, ou réponse « aussi envoyée dans le canal »)
M.inList = inList;
// Première position dont l'id est >= id, dans une liste triée
M.lowerBound = (list, id) => {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (list[mid].id < id) lo = mid + 1; else hi = mid; }
  return lo;
};
const removeSorted = (list, m) => { const i = M.lowerBound(list, m.id); if (list[i] === m) list.splice(i, 1); };
const EMPTY = { list: [], files: [], pins: new Set(), last: 0 };
M.convo = ch => M.convos.get(ch) || EMPTY;
const convoFor = ch => { let c = M.convos.get(ch); if (!c) M.convos.set(ch, c = { list: [], files: [], pins: new Set(), last: 0 }); return c; };
const setOf = (map, k) => { let s = map.get(k); if (!s) map.set(k, s = new Set()); return s; };
M.filesOf = m => (m.file ? [m.file, ...(m.files || [])] : []);

M.addToIndex = m => {
  M.messages.push(m);
  M.byId.set(m.id, m);
  const c = convoFor(m.channel);
  c.last = m.id;
  if (inList(m)) c.list.push(m);
  if (m.file) { c.files.push(m); for (const f of M.filesOf(m)) M.fileOwner.set(f.id, m); }
  if (m.pinned) c.pins.add(m.id);
  if (M.isDm(m.channel)) for (const u of M.dmMembers(m.channel)) setOf(M.dmsOf, u).add(m.channel);
  if (m.parent) {
    if (!M.replies.has(m.parent)) M.replies.set(m.parent, []);
    M.replies.get(m.parent).push(m);
    setOf(M.threadsOf, m.user).add(m.parent);
    const p = M.byId.get(m.parent);
    if (p) setOf(M.threadsOf, p.user).add(m.parent);
  }
};
M.removeFromIndex = m => {
  removeSorted(M.messages, m);
  M.byId.delete(m.id);
  const c = convoFor(m.channel);
  if (inList(m)) removeSorted(c.list, m);
  if (m.file) { removeSorted(c.files, m); for (const f of M.filesOf(m)) M.fileOwner.delete(f.id); }
  c.pins.delete(m.id);
  if (m.parent && M.replies.has(m.parent)) {
    const list = M.replies.get(m.parent).filter(r => r !== m);
    if (list.length) M.replies.set(m.parent, list); else M.replies.delete(m.parent);
  }
};
// Oublie une conversation entière (canal supprimé)
M.dropConvo = ch => {
  for (const m of M.messages) if (m.channel === ch) { M.byId.delete(m.id); M.replies.delete(m.id); for (const f of M.filesOf(m)) M.fileOwner.delete(f.id); }
  M.messages = M.messages.filter(m => m.channel !== ch);
  for (const map of [M.channels, M.members, M.convos, M.retention]) map.delete(ch);
  for (const [id, n] of M.notes) if (n.channel === ch) M.notes.delete(id);
  for (const [id, s] of M.scheduled) if (s.channel === ch) M.scheduled.delete(id);
  delete M.chanKeys[ch];
  for (const u of Object.keys(M.users)) { delete M.prefs[u]?.[ch]; delete M.reads[u]?.[ch]; }
};
M.setPinned = (m, by) => {
  if (by) { m.pinned = { by, ts: Date.now() }; convoFor(m.channel).pins.add(m.id); }
  else { delete m.pinned; convoFor(m.channel).pins.delete(m.id); }
};
M.toggleReaction = (m, emoji, user, on) => {
  const r = Object.assign(dict(), m.reactions);
  const list = r[emoji] || [];
  const has = list.includes(user);
  if (on === undefined ? has : !on) r[emoji] = list.filter(u => u !== user); else if (!has) r[emoji] = [...list, user];
  if (r[emoji] && !r[emoji].length) delete r[emoji];
  if (Object.keys(r).length) m.reactions = r; else delete m.reactions;
};
// Ajoute le résumé du fil (nombre de réponses, participants, dernière réponse) à un message.
M.out = m => {
  const r = M.replies.get(m.id);
  if (!r || !r.length) return m;
  const names = [...new Set(r.map(x => x.user))];
  return { ...m, thread: { count: r.length, users: names.slice(-5), lastTs: r[r.length - 1].ts, lastId: r[r.length - 1].id } };
};
M.participants = parentId => {
  const p = M.byId.get(parentId);
  return [...new Set([p && p.user, ...(M.replies.get(parentId) || []).map(r => r.user)].filter(Boolean))];
};
// Fils auxquels un compte participe (et qu'il peut encore lire)
M.threadsFor = user => {
  const out = [];
  for (const pid of M.threadsOf.get(user) || []) {
    const parent = M.byId.get(pid), list = M.replies.get(pid);
    if (!parent || !list) { M.threadsOf.get(user).delete(pid); continue; }
    if (M.canSee(user, parent.channel)) out.push({ parent, list });
  }
  return out;
};
// Mentions : liste de pseudos, plus "here" pour @tous / @here / @channel
M.cleanMentions = list => Array.isArray(list)
  ? [...new Set(list.map(String).filter(n => n === 'here' || M.users[n]))].slice(0, 50)
  : [];
M.mentions = (m, user) => M.isDm(m.channel) || M.channels.get(m.channel)?.kind === 'group'
  || (m.mentions || []).includes(user) || (m.mentions || []).includes('here');

// ---------- Préférences, lus, « Plus tard » ----------
M.prefOf = (user, ch) => M.prefs[user]?.[ch] || { starred: false, muted: false, hidden: false, section: '' };
M.setPref = (user, ch, patch) => {
  const p = { ...M.prefOf(user, ch), ...patch };
  (M.prefs[user] = M.prefs[user] || dict())[ch] = p;
  return M.db.write(M.db.S.savePref(user, ch, p)).then(() => p);
};
M.readOf = (user, key) => M.reads[user]?.[key] || 0;
M.setRead = (user, key, id) => {
  (M.reads[user] = M.reads[user] || dict())[key] = id;
  return M.db.write(M.db.S.saveRead(user, key, id));
};
M.savedOf = user => M.saved[user] || (M.saved[user] = new Map());

// Non-lus d'une liste triée, à partir du dernier lu. Au-delà de 2000 on arrête de compter (affiché « 99+ »).
function countUnread(list, last, user) {
  const u = { count: 0, mentions: 0 };
  for (let i = Math.max(M.lowerBound(list, last + 1), list.length - 2000); i < list.length; i++) {
    const m = list[i];
    if (m.user === user) continue;
    u.count++;
    if (M.mentions(m, user)) u.mentions++;
  }
  return u;
}
// Non-lus de toutes les conversations d'un compte
M.unreadFor = user => {
  const unread = {};
  const add = ch => { const u = countUnread(M.convo(ch).list, M.readOf(user, ch), user); if (u.count) unread[ch] = u; };
  for (const [ch, set] of M.members) if (set.has(user)) add(ch);
  for (const ch of M.dmsOf.get(user) || []) add(ch);
  const threads = M.threadsFor(user)
    .filter(({ parent, list }) => list.at(-1).user !== user && list.at(-1).id > M.readOf(user, 't:' + parent.id))
    .map(({ parent }) => parent.id);
  return { unread, threads };
};
// Non-lus d'une seule conversation (ou d'un fil, clé "t:<id>"), après un changement de « lu »
M.unreadOne = (user, key) => {
  const thread = /^t:(\d+)$/.exec(key);
  return countUnread(thread ? M.replies.get(Number(thread[1])) || [] : M.convo(key).list, M.readOf(user, key), user);
};

module.exports = M;
