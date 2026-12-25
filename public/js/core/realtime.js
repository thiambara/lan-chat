// Temps réel : flux Server-Sent Events. Chaque événement met à jour l'état puis prévient l'interface (bus).
// Les événements sont traités dans l'ordre, l'un après l'autre (le déchiffrement est asynchrone).
import { state, bus, isDm, isMember, mentionsMe } from './state.js';
import { api } from './api.js';
import { applyKeys, reloadKeys, scheduleShare, decryptMsg } from './keys.js';
import { DEVICE_ID } from './device.js';
import { isActive } from './presence.js';
import { Offline } from './offline.js';
import { settle } from './outbox.js';

let es = null, retryTimer = null, attempts = 0, failingSince = 0;
const handlers = {};
export const onEvent = (name, fn) => { handlers[name] = fn; };
const EVENTS = ['hello', 'presence', 'user', 'channel', 'channel-gone', 'convo', 'keys', 'typing', 'message', 'update', 'delete', 'purge',
  'read', 'receipt', 'prefs', 'settings', 'emojis', 'saved', 'scheduled', 'reminder', 'note', 'workspace', 'call', 'huddle', 'huddle-signal', 'kicked'];

function setConnected(on) {
  if (state.connected === on) return;
  state.connected = on;
  bus.emit('connection');
}
export function connect() {
  clearTimeout(retryTimer);
  es?.close();
  const source = es = new EventSource(`/api/events?${new URLSearchParams({ token: state.token, device: DEVICE_ID, ...(isActive() ? {} : { idle: '1' }) })}`);
  source.onerror = () => {
    if (source !== es) return;
    failingSince = failingSince || Date.now();
    setConnected(false);
    // Flux fermé pour de bon (session expirée, proxy, serveur arrêté) : on vérifie la session, puis on retente
    if (source.readyState === EventSource.CLOSED) {
      retryTimer = setTimeout(() => api('/api/users').then(connect).catch(() => { attempts++; source.onerror(); }), Math.min(20000, 1000 * 2 ** attempts));
    }
  };
  let queue = Promise.resolve();
  for (const name of EVENTS) {
    source.addEventListener(name, e => {
      queue = queue.then(() => (source === es ? (core[name] || handlers[name])?.(JSON.parse(e.data)) : null)).catch(err => console.error(name, err));
    });
  }
}
export const disconnect = () => { clearTimeout(retryTimer); es?.close(); es = null; };
// Retour du réseau, ordinateur qui se réveille : inutile d'attendre la prochaine tentative
const wake = () => { if (es && !state.connected) { attempts = 0; connect(); } };
addEventListener('online', wake);
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });

// Sans réponse rapide du serveur, on affiche la dernière version connue (lecture seule, le temps de se connecter)
export async function startOffline() {
  const d = await Offline.hello();
  if (d && d.me === state.me && !state.ready) { await applyHello(d); state.stale = true; bus.emit('hello'); }
}
async function applyHello(d) {
  state.workspace = d.workspace;
  state.session = d.session; state.version = d.version;
  state.settings = { ...state.settings, ...d.settings };
  state.pushKey = d.push;
  state.emojis = new Map((d.emojis || []).map(e => [e.name, e]));
  state.users = new Map(d.users.map(u => [u.name, u]));
  state.channels = new Map(d.channels.map(c => [c.name, c]));
  state.online = new Set(d.online); state.idle = new Set(d.idle);
  state.prefs = d.prefs; state.reads = d.reads; state.unread = d.unread; state.last = d.last || {};
  state.retention = d.retention || {};
  state.receipts = {};
  state.threadUnread = new Set(d.threads);
  state.saved = new Set(d.saved);
  state.scheduledCount = d.scheduled;
  state.dms = new Set([...d.dms, ...state.dms]);
  await applyKeys(d.keys);
  state.ready = true;
}

// Mises à jour de l'état ; l'interface réagit via le bus.
const core = {
  async hello(d) {
    const reconnected = state.ready && !state.stale;
    if (state.build && d.build !== state.build) bus.emit('new-version', d.version);
    state.build = d.build;
    attempts = 0; failingSince = 0;
    for (const c of Object.values(state.cache)) c.stale = true; // on resynchronise, pour récupérer ce qui a été raté
    await applyHello(d);
    state.stale = false;
    handlers.rooms?.(d.rooms);
    scheduleShare();
    if (reconnected) bus.emit('resync');
    bus.emit('hello');
    setConnected(true);
    Offline.saveHello(d);
  },
  presence(d) { state.online = new Set(d.online); state.idle = new Set(d.idle); bus.emit('presence'); },
  user(u) {
    const fresh = !state.users.has(u.name);
    state.users.set(u.name, u);
    bus.emit('users', u.name);
    if (fresh) scheduleShare();
  },
  async channel(c) {
    const before = state.channels.get(c.name);
    state.channels.set(c.name, c);
    bus.emit('channels');
    bus.emit('channel-changed', c.name);
    // Nouveau membre d'un canal privé, ou nouveau canal : il faudra sa clé ; on partage la nôtre avec les nouveaux venus
    if (!before || before.members.length !== c.members.length) scheduleShare();
    if (c.members.includes(state.me) && !state.chKeys.has(c.name)) (await reloadKeys()).forEach(ch => bus.emit('key', ch));
  },
  'channel-gone'({ name }) {
    const c = state.channels.get(name);
    state.channels.delete(name);
    delete state.cache[name];
    delete state.unread[name];
    // Un canal recréé sous le même nom aura une autre clé
    state.chKeys.delete(name);
    delete state.holders[name];
    bus.emit('channels');
    bus.emit('channel-gone', { name, channel: c });
  },
  convo({ channel, retention }) { state.retention[channel] = retention; bus.emit('channel-changed', channel); },
  async keys({ channel, holders }) {
    state.holders[channel] = holders;
    if (holders.includes(state.me) && !state.chKeys.has(channel)) (await reloadKeys()).forEach(ch => bus.emit('key', ch));
    if (state.chKeys.has(channel)) scheduleShare();
  },
  typing({ user, channel, parent }) {
    if (user === state.me) return;
    const key = `${channel}|${parent || 0}`;
    if (!state.typers.has(key)) state.typers.set(key, new Map());
    state.typers.get(key).set(user, Date.now() + 4500);
    bus.emit('typing');
  },
  async message(m) {
    await decryptMsg(m);
    state.typers.get(`${m.channel}|${m.parent || 0}`)?.delete(m.user);
    state.last[m.channel] = m.id;
    if (isDm(m.channel)) state.dms.add(m.channel);
    if (state.prefs[m.channel]?.hidden) state.prefs[m.channel].hidden = false; // une conversation fermée se rouvre
    const mine = m.user === state.me;
    // Écrire marque la conversation comme lue, sur tous mes appareils
    if (mine) { if (!m.auto) state.reads[m.parent && !m.broadcast ? 't:' + m.parent : m.channel] = m.id; } // (sauf un envoi programmé)
    // Ce qui est sous les yeux n'est pas compté comme non lu
    else if (!state.reading(m)) {
      if ((!m.parent || m.broadcast) && isMember(m.channel)) {
        const u = state.unread[m.channel] || (state.unread[m.channel] = { count: 0, mentions: 0 });
        u.count++;
        if (mentionsMe(m)) u.mentions++;
      }
      if (m.parent && (m.participants || []).includes(state.me)) state.threadUnread.add(m.parent);
    }
    if (m.cid) settle(m.cid, m);
    bus.emit('message', m);
  },
  async update(m) { await decryptMsg(m); bus.emit('update', m); },
  delete(d) { bus.emit('delete', d); },
  purge(d) { bus.emit('purge', d); },
  read({ key, id, unread }) {
    state.reads[key] = id;
    const u = unread || { count: 0, mentions: 0 };
    if (key.startsWith('t:')) { if (u.count) state.threadUnread.add(Number(key.slice(2))); else state.threadUnread.delete(Number(key.slice(2))); }
    else state.unread[key] = u;
    bus.emit('read', key);
  },
  receipt({ channel, user, id }) { (state.receipts[channel] = state.receipts[channel] || {})[user] = id; bus.emit('receipt', channel); },
  prefs({ channel, pref }) { state.prefs[channel] = pref; bus.emit('prefs'); },
  settings(s) { state.settings = { ...state.settings, ...s }; bus.emit('settings'); },
  emojis({ emojis }) { state.emojis = new Map(emojis.map(e => [e.name, e])); bus.emit('emojis'); },
  saved(s) {
    if (s.removed || s.done) state.saved.delete(s.id); else state.saved.add(s.id);
    bus.emit('saved', s);
  },
  scheduled(d) { state.scheduledCount = d.count; bus.emit('scheduled', d); },
  async reminder(s) { await decryptMsg(s.message); bus.emit('reminder', s); },
  note(n) { bus.emit('note', n); },
  workspace(w) { state.workspace = w; bus.emit('workspace'); },
  kicked(d) { bus.emit('kicked', d.reason); },
};
