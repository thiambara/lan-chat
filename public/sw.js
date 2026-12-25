// Service worker : l'application s'ouvre même sans réseau, et les notifications arrivent quand elle est fermée.
//
// Le serveur n'envoie que le message chiffré : c'est ici, sur l'appareil, avec la clé privée de la session (non
// exportable, rangée dans IndexedDB), que l'aperçu est déchiffré. Le service push du navigateur et le serveur n'en
// voient rien. Fichier autonome : un service worker classique ne peut pas importer les modules de l'application.
const CACHE = 'lanchat-app';
const SHELL = '/';

// ---------- Application hors ligne ----------
addEventListener('install', e => { skipWaiting(); e.waitUntil(refreshShell().catch(() => {})); });
addEventListener('activate', e => e.waitUntil(clients.claim()));

// Garde la page et tous les fichiers qu'elle cite ; oublie ceux de la version précédente
async function storeShell(res) {
  const cache = await caches.open(CACHE), html = await res.clone().text();
  const urls = [...new Set([...html.matchAll(/\/(?:js|css)\/[\w./-]+\?v=[\w-]+/g)].map(m => m[0])), '/icon.svg', '/fonts/next.woff2'];
  const have = new Set((await cache.keys()).map(r => { const u = new URL(r.url); return u.pathname + u.search; }));
  await Promise.all(urls.filter(u => !have.has(u)).map(u => cache.add(u).catch(() => {})));
  await cache.put(SHELL, res);
  for (const u of have) if (u.includes('?v=') && !urls.includes(u)) cache.delete(u);
}
const refreshShell = async () => { const res = await fetch(SHELL, { cache: 'no-cache' }); if (res.ok) await storeShell(res); };

addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;
  if (e.request.mode === 'navigate') return e.respondWith(page(e));
  if (url.search.startsWith('?v=') || url.pathname.startsWith('/fonts/') || url.pathname === '/icon.svg') e.respondWith(asset(e.request));
});
async function page(e) {
  const saved = await caches.match(SHELL);
  const net = fetch(e.request).then(res => { if (res.ok && new URL(e.request.url).pathname === '/') e.waitUntil(storeShell(res.clone()).catch(() => {})); return res; });
  if (!saved) return net;
  // Réseau lent ou absent : la page gardée s'affiche au bout de 2,5 secondes
  return Promise.race([net.catch(() => saved), new Promise(r => setTimeout(r, 2500, saved))]);
}
async function asset(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}); }
  return res;
}

// ---------- Déchiffrement de l'aperçu (mêmes calculs que js/lib/e2e.js) ----------
const te = new TextEncoder(), CURVE = { name: 'ECDH', namedCurve: 'P-256' };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const session = () => new Promise(resolve => {
  const open = indexedDB.open('lanchat', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('kv');
  open.onerror = () => resolve(null);
  open.onsuccess = () => {
    const req = open.result.transaction('kv').objectStore('kv').get('session');
    req.onsuccess = () => { resolve(req.result); open.result.close(); };
    req.onerror = () => resolve(null);
  };
});
async function shared(priv, pub, info) {
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', unb64(pub), CURVE, false, []) }, priv, 256);
  const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode(info) }, hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}
const open = async (key, enc, ad) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(enc.iv), additionalData: te.encode(ad) }, key, unb64(enc.ct)));
async function preview(d) {
  if (!d.preview || !d.enc) return '';
  try {
    const s = await session();
    if (!s?.priv) return '';
    const key = d.key ? await crypto.subtle.importKey('raw', await open(await shared(s.priv, d.key.fromPub, 'lanchat-wrap|' + d.ch), d.key.wrapped, d.ch), 'AES-GCM', false, ['decrypt'])
      : await shared(s.priv, d.pub, 'lanchat-dm|' + d.ch);
    const p = JSON.parse(new TextDecoder().decode(await open(key, d.enc, d.ch)));
    const files = [p.file, ...(p.files || [])].filter(Boolean);
    const text = String(p.text || '').replace(/```[\s\S]*?```/g, '[code]').replace(/\|\|.+?\|\|/g, '[masqué]').replace(/[*_~`>#]/g, '').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, 180) : p.poll ? `Sondage : ${p.poll.question}` : files[0]?.voice ? 'Message vocal' : files.length > 1 ? `${files.length} fichiers` : files.length ? `Fichier : ${files[0].name || ''}` : p.shared ? 'A transféré un message' : '';
  } catch { return ''; }
}

// ---------- Notifications ----------
addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(show(d));
});
async function show(d) {
  const base = { icon: '/icons/192.png', badge: '/icons/badge.png', lang: 'fr', data: d };
  const say = (title, opts) => registration.showNotification(title, { ...base, ...opts });
  if (d.t === 'message') {
    const tag = 'lanchat-' + (d.parent ? `t${d.parent}` : d.ch);
    const before = (await registration.getNotifications({ tag }))[0];
    const n = (before?.data?.n || 0) + 1;
    const body = (await preview(d)) || (d.kind === 'dm' ? 'Nouveau message' : 'Nouveau message dans la conversation');
    const where = d.kind === 'dm' ? d.name : `${d.name} · ${d.parent ? 'Fil · ' : ''}${d.kind === 'channel' ? '#' + d.ch : d.title || 'Groupe'}`;
    return say(n > 1 ? `${where} (${n})` : where, { body, tag, renotify: true, data: { ...d, n }, actions: [{ action: 'read', title: 'Marquer comme lu' }] });
  }
  if (d.t === 'reminder') return say('Rappel', { body: `Tu voulais revenir sur un message de ${d.name}`, tag: 'lanchat-reminder-' + d.id, requireInteraction: true });
  if (d.t === 'call') return say(`${d.name} t’appelle`, { body: d.camera ? 'Appel vidéo entrant' : 'Appel audio entrant', tag: 'lanchat-call', requireInteraction: true, vibrate: [400, 200, 400, 200, 400], actions: [{ action: 'open', title: 'Répondre' }, { action: 'decline', title: 'Refuser' }] });
  if (d.t === 'call-end') {
    const ringing = await registration.getNotifications({ tag: 'lanchat-call' });
    const c = ringing.find(x => x.data?.callId === d.callId);
    return say('Appel manqué', { body: c ? `${c.data.name} a essayé de t’appeler` : 'Quelqu’un a essayé de t’appeler', tag: 'lanchat-call', data: { t: 'missed', ch: c?.data.ch } });
  }
  if (d.t === 'test') return say('Les notifications fonctionnent', { body: 'Tu seras prévenu ici quand tu n’es pas devant l’application.', tag: 'lanchat-test' });
  return say('LAN Chat', { body: 'Il y a du nouveau', tag: 'lanchat' });
}
const call = async (path, body) => {
  const s = await session();
  return s?.token && fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token }, body: JSON.stringify(body) });
};
addEventListener('notificationclick', e => {
  const d = e.notification.data || {};
  e.notification.close();
  if (e.action === 'read') return e.waitUntil(call('/api/read', { key: d.parent ? 't:' + d.parent : d.ch, id: d.id }));
  if (e.action === 'decline') return e.waitUntil(call('/api/call', { to: d.from, kind: 'decline', callId: d.callId, deviceId: 'push' }));
  const msg = d.parent || d.id;
  const hash = d.ch ? `#/c/${encodeURIComponent(d.ch)}${msg ? '/' + msg : ''}` : '';
  e.waitUntil((async () => {
    const wins = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find(c => c.focused) || wins[0];
    if (!w) return clients.openWindow('/' + hash);
    await w.focus().catch(() => {});
    w.postMessage({ open: { ch: d.ch, id: msg, thread: d.parent || null, msg: d.id || null } });
  })());
});
// Abonnement renouvelé par le navigateur : on transmet le nouveau
addEventListener('pushsubscriptionchange', e => e.waitUntil((async () => {
  const sub = e.newSubscription || await registration.pushManager.subscribe(e.oldSubscription.options);
  await call('/api/push', { subscription: sub.toJSON() });
})().catch(() => {})));
