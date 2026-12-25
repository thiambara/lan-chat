// Notifications push (Web Push, RFC 8030 / 8188 / 8291 / 8292) — crypto natif de Node, aucune dépendance.
//
// Quand quelqu'un n'est devant aucun écran, le serveur prévient son téléphone ou son ordinateur via le service push
// du navigateur (Google, Mozilla, Apple, Microsoft). Ce service ne voit qu'un paquet chiffré pour l'appareil.
// Le contenu reste chiffré de bout en bout : le paquet contient le message chiffré, tel que stocké ici ; c'est le
// service worker, sur l'appareil, qui le déchiffre pour afficher l'aperçu. Le serveur, lui, ne peut toujours pas le lire.
const crypto = require('crypto');
const C = require('./config');
const M = require('./model');

const b64u = buf => Buffer.from(buf).toString('base64url');
let vapid = null; // { pub (point non compressé, base64url), key (KeyObject) }

async function init() {
  if (!C.PUSH) return;
  let jwk = await M.db.getConfig('vapid');
  if (jwk) jwk = JSON.parse(jwk);
  else {
    jwk = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
    await M.db.setConfig('vapid', JSON.stringify(jwk));
  }
  vapid = {
    key: crypto.createPrivateKey({ key: jwk, format: 'jwk' }),
    pub: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])),
  };
}
const publicKey = () => vapid?.pub || null;

// Seuls les services push connus sont acceptés : une adresse d'abonnement ne doit pas servir à faire appeler au
// serveur une machine de son réseau interne.
const KNOWN = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
function validEndpoint(s) {
  let u;
  try { u = new URL(String(s)); } catch { return false; }
  if (C.PUSH_HOSTS.includes(u.host)) return true;
  return u.protocol === 'https:' && !u.port && KNOWN.some(re => re.test(u.hostname));
}

// En-tête d'authentification VAPID (jeton ES256 valable 12 h, réutilisé par service push)
const tokens = new Map();
function authorization(endpoint) {
  const aud = new URL(endpoint).origin, now = Math.floor(Date.now() / 1000);
  let t = tokens.get(aud);
  if (!t || t.exp - now < 3600) {
    const exp = now + 12 * 3600;
    const body = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' + b64u(JSON.stringify({ aud, exp, sub: C.PUSH_CONTACT }));
    const sig = crypto.sign('sha256', Buffer.from(body), { key: vapid.key, dsaEncoding: 'ieee-p1363' });
    tokens.set(aud, t = { exp, value: `vapid t=${body}.${b64u(sig)}, k=${vapid.pub}` });
  }
  return t.value;
}
const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));
// Chiffrement « aes128gcm » pour l'appareil destinataire (RFC 8291)
function encrypt(payload, p256dh, auth) {
  const theirs = Buffer.from(p256dh, 'base64url');
  const ecdh = crypto.createECDH('prime256v1');
  const mine = ecdh.generateKeys();
  const ikm = hkdf(Buffer.from(auth, 'base64url'), ecdh.computeSecret(theirs), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine]), 32);
  const salt = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-128-gcm', hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12));
  const size = Buffer.alloc(5);
  size.writeUInt32BE(4096); size[4] = mine.length;
  return Buffer.concat([salt, size, mine, cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
}

async function post(sub, data, { ttl = 24 * 3600, urgency = 'normal', topic } = {}) {
  const res = await fetch(sub.endpoint, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: authorization(sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      TTL: String(ttl), Urgency: urgency, ...(topic ? { Topic: topic } : {}),
    },
    body: encrypt(Buffer.from(JSON.stringify(data)), sub.p256dh, sub.auth),
  });
  await res.arrayBuffer().catch(() => {});
  // Abonnement mort (navigateur désinstallé, permission retirée) : on l'oublie
  if (res.status === 404 || res.status === 410) { M.push.delete(sub.endpoint); await M.db.write(M.db.S.deletePush(sub.endpoint)); }
  return res.status;
}

const subsOf = user => [...M.push.values()].filter(p => p.user === user);
const canPush = user => !!vapid && M.active(user) && subsOf(user).length > 0;
// Envoi sans attendre : une notification perdue ne doit jamais ralentir ni faire échouer un message
function notify(user, data, opts) {
  if (!vapid) return false;
  const subs = subsOf(user);
  for (const s of subs) post(s, data, opts).catch(() => {});
  return subs.length > 0;
}

module.exports = { init, publicKey, validEndpoint, canPush, notify, encrypt };
