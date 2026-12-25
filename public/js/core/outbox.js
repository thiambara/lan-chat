// Envoi des messages : affichés tout de suite, chiffrés, puis envoyés. Sans réseau, ils attendent et repartent
// d'eux-mêmes au retour de la connexion, même après un rechargement de la page (gardés chiffrés sur l'appareil).
// Chaque message porte un identifiant choisi ici (`cid`) : le renvoyer deux fois ne le publie qu'une fois.
import { state, bus } from './state.js';
import { post } from './api.js';
import { store } from '../lib/store.js';
import { encryptFor, decryptMsg } from './keys.js';

export const pending = new Map(); // cid -> message affiché { id: cid, cid, pending: true, failed?, ... }
const KEY = () => `outbox:${state.me}`;
const chains = new Map(); // conversation -> dernier envoi : l'ordre des messages est conservé

const save = () => {
  const list = [...pending.values()].filter(m => m.body).map(m => ({ cid: m.cid, ts: m.ts, body: m.body }));
  if (list.length) store.setJson(KEY(), list); else store.del(KEY());
};
export const pendingIn = (ch, parent) => [...pending.values()].filter(m => m.channel === ch && (parent ? m.parent === parent : !m.parent || m.broadcast));
const newCid = () => crypto.randomUUID().replaceAll('-', '');

// payload : contenu à chiffrer. extra : { parent, broadcast, mentions, uploads (voir ui/uploads.js), atts (fichiers déjà envoyés) }
export function send(ch, payload, { parent = null, broadcast = false, mentions = [], uploads = [] } = {}) {
  const cid = newCid();
  const m = {
    id: cid, cid, pending: true, channel: ch, user: state.me, ts: Date.now(), text: payload.text || '', mentions,
    ...(parent ? { parent } : {}), ...(broadcast ? { broadcast: true } : {}), ...(uploads.length ? { atts: uploads.map(u => u.local()), uploads } : {}),
    ...(payload.poll ? { poll: payload.poll } : {}), ...(payload.shared ? { shared: payload.shared } : {}), ...(payload.call ? { call: payload.call } : {}),
  };
  m.prepare = async () => {
    const files = await Promise.all(uploads.map(u => u.ready()));
    const metas = files.map(({ meta: { id, ...rest } }) => rest);
    const full = { ...payload, ...(metas[0] ? { file: metas[0] } : {}), ...(metas.length > 1 ? { files: metas.slice(1) } : {}) };
    m.body = { channel: ch, cid, enc: await encryptFor(ch, full), mentions, ...(parent ? { parent } : {}), ...(broadcast ? { broadcast: true } : {}), ...(files.length ? { fileIds: files.map(f => f.fileId) } : {}) };
    save();
  };
  pending.set(cid, m);
  for (const u of uploads) u.onChange = () => bus.emit('pending', m);
  bus.emit('pending', m);
  return deliver(m);
}
function deliver(m) {
  const prev = chains.get(m.channel) || Promise.resolve();
  const run = prev.then(() => attempt(m));
  chains.set(m.channel, run.catch(() => {}));
  return run;
}
async function attempt(m) {
  if (!pending.has(m.cid)) return null;
  try {
    if (!m.body) await m.prepare();
    const sent = await post('/api/messages', m.body);
    const known = m.settled || await decryptMsg(sent);
    settle(m.cid, known);
    return known;
  } catch (err) {
    if (!pending.has(m.cid)) return m.settled || null; // l'événement temps réel est arrivé avant la réponse
    // Le serveur n'a plus les fichiers (message resté trop longtemps en attente) : on les renvoie, une fois
    if (err.status === 410 && m.uploads?.length && !m.again) {
      m.again = true; m.body = null;
      m.uploads.forEach(u => u.reset());
      return attempt(m);
    }
    m.failed = err.retry ? 'waiting' : 'error';
    m.error = err.message;
    if (!err.retry) { m.body && save(); }
    bus.emit('pending', m);
    if (err.retry) scheduleRetry();
    return null;
  }
}
// Le message est publié : le vrai prend la place de celui qui attendait
export function settle(cid, m) {
  const p = pending.get(cid);
  if (!p) return false;
  p.settled = m;
  pending.delete(cid);
  save();
  bus.emit('sent', { cid, message: m });
  return true;
}
let retryTimer = null, delay = 3000;
function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => { retryTimer = null; delay = Math.min(30000, delay * 1.7); flush(); }, delay);
}
export function flush() {
  clearTimeout(retryTimer); retryTimer = null;
  for (const m of pending.values()) if (m.failed === 'waiting') { m.failed = null; deliver(m); }
}
bus.on('connection', () => { if (state.connected) { delay = 3000; flush(); } });
export function retry(cid) {
  const m = pending.get(cid);
  if (!m) return;
  m.failed = null;
  bus.emit('pending', m);
  deliver(m);
}
export function discard(cid) { pending.get(cid)?.uploads?.forEach(u => u.cancel()); if (pending.delete(cid)) { save(); bus.emit('sent', { cid, message: null }); } }
// Au démarrage : reprend ce qui n'était pas parti
export async function resume() {
  for (const s of store.json(KEY(), [])) {
    if (pending.has(s.cid)) continue;
    const m = await decryptMsg({ id: s.cid, cid: s.cid, pending: true, user: state.me, ts: s.ts, channel: s.body.channel, enc: s.body.enc, mentions: s.body.mentions, parent: s.body.parent, broadcast: s.body.broadcast, body: s.body });
    pending.set(s.cid, m);
    bus.emit('pending', m);
    deliver(m);
  }
}
