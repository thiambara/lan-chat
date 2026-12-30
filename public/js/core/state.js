// État de l'application (une seule source de vérité) et petites fonctions pour le lire.
// Les modules s'abonnent aux changements via `bus` : bus.on('channels', render) / bus.emit('channels').
export const state = {
  me: '', token: '', priv: null, pub: '',
  session: '', version: '', build: '',
  ready: false, connected: false, stale: false, // premier état reçu ; flux ouvert ; affiché depuis la copie locale
  workspace: { name: 'LAN Chat' },
  settings: { notify: null, quiet: null, receipts: true, recovery: null }, // réglages du compte, communs à tous ses appareils
  pushKey: null,          // clé publique du serveur pour les notifications push (null : désactivées)
  users: new Map(),       // pseudo -> { name, pub, role, displayName, title, status, dndUntil, away, avatar, deactivated }
  channels: new Map(),    // nom -> { name, kind, title, topic, description, private, archived, createdBy, created, members, retention }
  dms: new Set(),         // conversations privées existantes ("@a|b")
  last: {},               // conversation -> id du dernier message (pour trier les messages directs)
  online: new Set(),
  idle: new Set(),        // connectés, mais devant aucun écran
  prefs: {},              // conversation -> { starred, muted, hidden, section }
  reads: {},              // conversation | "t:<id>" -> dernier id lu
  unread: {},             // conversation -> { count, mentions }
  threadUnread: new Set(),
  receipts: {},           // conversation -> { pseudo -> dernier id lu } (messages directs et groupes)
  retention: {},          // message direct -> durée de vie des messages (ms)
  emojis: new Map(),      // emoji de l'équipe : nom -> { name, url, by }
  saved: new Set(),       // ids des messages enregistrés (« Plus tard »)
  scheduledCount: 0,
  chKeys: new Map(),      // canal -> { raw, key, ct } (clé AES du canal, en mémoire seulement ; ct : la version chiffrée dont elle vient)
  holders: {},            // canal -> comptes qui ont reçu la clé
  rooms: {},              // canal -> appel de groupe en cours
  route: { view: 'channel', ch: 'general', msg: null },
  cache: {},              // conversation -> { messages, hasMore, hasNewer, stale }
  thread: null,           // { id, channel, parent, replies }
  typers: new Map(),      // "conversation|parent" -> Map(pseudo -> expiration)
  reading: () => false,   // ce message arrive-t-il sous les yeux de la personne ? (fourni par main.js)
};

// ---------- Bus d'événements ----------
const handlers = new Map();
export const bus = {
  on(name, fn) { for (const n of name.split(' ')) (handlers.get(n) || handlers.set(n, new Set()).get(n)).add(fn); },
  emit(name, data) { handlers.get(name)?.forEach(fn => { try { fn(data); } catch (e) { console.error(e); } }); },
};

// ---------- Conversations ----------
export const isDm = ch => ch.startsWith('@');
export const channel = ch => state.channels.get(ch) || null;
export const isGroup = ch => channel(ch)?.kind === 'group';
export const isDirect = ch => isDm(ch) || isGroup(ch); // tout message y est « pour moi »
export const dmId = other => '@' + [state.me, other].sort().join('|');
export const dmOther = ch => ch.slice(1).split('|').find(n => n !== state.me) || state.me;
export const isSelf = ch => isDm(ch) && dmOther(ch) === state.me;
export const isMember = ch => isDm(ch) || !!channel(ch)?.members.includes(state.me);
export const membersOf = ch => (isDm(ch) ? [...new Set(ch.slice(1).split('|'))] : channel(ch)?.members || []);
export const prefOf = ch => ({ starred: false, muted: false, hidden: false, section: '', ...state.prefs[ch] });
export const retentionOf = ch => (isDm(ch) ? state.retention[ch] : channel(ch)?.retention) || 0;
export const unreadOf = ch => state.unread[ch] || { count: 0, mentions: 0 };

// ---------- Personnes ----------
export const user = name => state.users.get(name) || { name, displayName: '', title: '', status: null, avatar: '' };
export const nameOf = name => user(name).displayName || name;
export const firstName = name => nameOf(name).split(/\s+/)[0];
export const isAdmin = (name = state.me) => ['owner', 'admin'].includes(user(name).role);
export const isOnline = name => state.online.has(name) && !user(name).away && !state.idle.has(name);
export const isDnd = name => (user(name).dndUntil || 0) > Date.now();
export const presenceOf = name => isDnd(name) ? 'Ne pas déranger' : isOnline(name) ? 'En ligne' : state.online.has(name) ? 'Absent' : 'Hors ligne';
export const statusOf = name => {
  const s = user(name).status;
  return s && (!s.until || s.until > Date.now()) ? s : null;
};
// Libellé lisible d'une conversation
export const groupTitle = c => c.title || c.members.filter(n => n !== state.me).map(firstName).join(', ') || 'Groupe';
export const label = ch => isSelf(ch) ? `${nameOf(state.me)} (toi)` : isDm(ch) ? nameOf(dmOther(ch)) : isGroup(ch) ? groupTitle(channel(ch)) : '#' + ch;
export const people = () => [...state.users.values()]
  .filter(u => !u.deactivated && u.name !== state.me)
  .sort((a, b) => nameOf(a.name).localeCompare(nameOf(b.name), 'fr'));

// Message qui me concerne directement
export const mentionsMe = m => m.user !== state.me && (isDirect(m.channel) || (m.mentions || []).includes(state.me) || (m.mentions || []).includes('here'));

// Heures calmes : { on, from: minutes, to: minutes, weekend }
export function inQuiet(q = state.settings.quiet, d = new Date()) {
  if (!q?.on) return false;
  if (q.weekend && [0, 6].includes(d.getDay())) return true;
  const min = d.getHours() * 60 + d.getMinutes();
  return q.from === q.to ? false : q.from < q.to ? min >= q.from && min < q.to : min >= q.from || min < q.to;
}
