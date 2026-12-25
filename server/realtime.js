// Temps réel : un flux Server-Sent Events par onglet ouvert.
const M = require('./model');

const clients = new Set(); // { res, user, deviceId, session, active }
const byUser = new Map();  // nom -> Set(clients)
const MAX_BACKLOG = 8 * 1024 * 1024; // un navigateur qui n'absorbe plus rien est déconnecté : il se resynchronisera

const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
function push(client, text) {
  if (client.res.writableEnded || client.res.destroyed) return;
  client.res.write(text);
  if (client.res.writableLength > MAX_BACKLOG) client.res.destroy();
}
const send = (client, event, data) => push(client, frame(event, data));

// À tous ceux qui peuvent voir la conversation (ou à tout le monde sans conversation)
function broadcast(event, data, channel) {
  let text = null; // mis en forme une seule fois, quel que soit le nombre d'onglets
  for (const [user, set] of byUser) {
    if (channel && !M.canSee(user, channel)) continue;
    text = text || frame(event, data);
    for (const c of set) push(c, text);
  }
}
// À tous les onglets d'un compte (synchronisation entre appareils)
function toUser(user, event, data) {
  const set = byUser.get(user);
  if (!set) return;
  const text = frame(event, data);
  for (const c of set) push(c, text);
}
const isOnline = user => byUser.has(user);
// Devant son écran sur au moins un appareil (sinon : absent, et ses notifications partent sur son téléphone)
const isActive = user => [...(byUser.get(user) || [])].some(c => c.active);
const hasDevice = (user, deviceId) => [...(byUser.get(user) || [])].some(c => c.deviceId === deviceId);

const presence = () => ({
  online: [...byUser.keys()].sort((a, b) => a.localeCompare(b)),
  idle: [...byUser.keys()].filter(u => !isActive(u)),
});
// Un rechargement de page coupe puis rouvre le flux : on attend un peu avant d'annoncer un départ
let timer = null, lastPresence = '';
function presenceChanged(delay = 150) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const p = presence(), key = JSON.stringify(p);
    if (key !== lastPresence) { lastPresence = key; broadcast('presence', p); }
  }, delay);
  timer.unref();
}
function add(client) {
  clients.add(client);
  if (!byUser.has(client.user)) byUser.set(client.user, new Set());
  byUser.get(client.user).add(client);
  presenceChanged();
}
function remove(client) {
  if (!clients.delete(client)) return;
  const set = byUser.get(client.user);
  set.delete(client);
  if (!set.size) byUser.delete(client.user);
  presenceChanged(2500);
}
// Ferme les flux d'un compte (désactivation, réinitialisation) ou d'une session révoquée
function kick(user, reason = '', test = () => true) {
  for (const c of [...(byUser.get(user) || [])]) if (test(c)) { send(c, 'kicked', { reason }); c.res.end(); }
}
// Arrêt du serveur : les navigateurs se reconnectent d'eux-mêmes dès qu'il revient
function closeAll() { for (const c of clients) c.res.end(); }

module.exports = { clients, send, broadcast, toUser, presence, presenceChanged, add, remove, isOnline, isActive, hasDevice, kick, closeAll };
