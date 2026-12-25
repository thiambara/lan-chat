// Comptes : création (protégée par le code d'accès), connexion, sessions, mot de passe, clé de récupération.
// Le mot de passe ne quitte jamais le navigateur : il en dérive une clé d'authentification (seule reçue ici,
// re-hachée avec scrypt) et une clé qui chiffre la clé privée d'identité. La clé de récupération suit le même principe.
const crypto = require('crypto');
const { promisify } = require('util');
const M = require('../model');
const rt = require('../realtime');
const { route, fail, isB64, validEnc, cleanEnc, str } = require('../http');
const { NAME_RE, RESERVED, HTTP_ONLY, SESSION_TTL } = require('../config');

const scrypt = promisify(crypto.scrypt); // asynchrone : une connexion ne fige pas les autres
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const hashAuthKey = async (authKey, salt) => (await scrypt(Buffer.from(authKey, 'base64'), Buffer.from(salt, 'base64'), 32)).toString('base64');
const checkAuthKey = async (authKey, salt, hash) => isB64(authKey, 64)
  && crypto.timingSafeEqual(Buffer.from(await hashAuthKey(authKey, salt)), Buffer.from(hash));
const DUMMY = { salt: crypto.randomBytes(16).toString('base64'), hash: crypto.randomBytes(32).toString('base64') };

// ---------- Sessions ----------
// « Chrome sur Windows » : assez pour reconnaître ses appareils dans la liste, sans garder l'agent complet
function deviceLabel(req) {
  const ua = String(req.headers['user-agent'] || '');
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : /lanchat-mcp/i.test(ua) || /^node$|undici/i.test(ua) ? 'Client MCP' : 'Navigateur';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac'
    : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} sur ${os}` : browser;
}
async function newSession(user, req) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const s = { id: crypto.randomBytes(8).toString('hex'), user, created: now, lastSeen: now, label: deviceLabel(req) };
  await M.db.write(M.db.S.saveSession(sha256(token), s));
  M.sessions[sha256(token)] = s;
  return token;
}
function sessionOf(token) {
  if (!token) return null;
  const hash = sha256(token), s = M.sessions[hash], now = Date.now();
  if (!s || !M.active(s.user)) return null;
  if (now - (s.lastSeen || s.created) > SESSION_TTL) { dropSession(hash).catch(() => {}); return null; }
  if (now - (s.lastSeen || 0) > 3600e3) { // noté une fois par heure au plus
    s.lastSeen = M.users[s.user].lastSeen = now;
    M.db.batch([M.db.S.saveSession(hash, s), M.db.S.saveUser(s.user, M.users[s.user])]).catch(() => {});
  }
  return s;
}
// Fermer une session retire aussi son abonnement aux notifications push
async function dropSession(hash) {
  const s = M.sessions[hash];
  if (!s) return;
  delete M.sessions[hash];
  const subs = [...M.push.values()].filter(p => p.user === s.user && p.session === s.id);
  subs.forEach(p => M.push.delete(p.endpoint));
  rt.kick(s.user, 'Cette session a été fermée depuis un autre appareil.', c => c.session === s.id);
  await M.db.batch([M.db.S.deleteSession(hash), ...subs.map(p => M.db.S.deletePush(p.endpoint))]);
}
const sessionsOf = user => Object.entries(M.sessions).filter(([, s]) => s.user === user);
async function dropSessions(user, except = null) {
  for (const [hash, s] of sessionsOf(user)) if (s !== except) await dropSession(hash);
}
setInterval(() => { // ménage quotidien des sessions expirées
  for (const [hash, s] of Object.entries(M.sessions)) if (Date.now() - (s.lastSeen || s.created) > SESSION_TTL) dropSession(hash).catch(() => {});
}, 864e5).unref();

// ---------- Anti force brute ----------
// Compté par pseudo ET par adresse : quelqu'un qui se trompe exprès sur le compte d'un autre ne le bloque pas.
// Un plafond plus haut, par pseudo seul, arrête les attaques réparties sur beaucoup d'adresses.
const failures = new Map(); // clé -> { count, until, last }
const ipOf = req => (HTTP_ONLY && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim()) || req.socket.remoteAddress || '';
const keysOf = (req, name) => [[`${name}|${ipOf(req)}`, 5], [`${name}|*`, 40]];
function checkThrottle(req, name) {
  const until = Math.max(0, ...keysOf(req, name).map(([k]) => failures.get(k)?.until || 0));
  if (until > Date.now()) fail(429, `Trop de tentatives, réessaie dans ${Math.ceil((until - Date.now()) / 1000)} s`);
}
// Compté AVANT de vérifier le mot de passe (calcul asynchrone), effacé en cas de succès : une rafale de tentatives
// simultanées ne passe pas sous la limite.
function recordFailure(req, name) {
  for (const [k, max] of keysOf(req, name)) {
    const f = failures.get(k) || { count: 0, until: 0 };
    f.count++; f.last = Date.now();
    if (f.count >= max) f.until = Date.now() + Math.min(300, 15 * 2 ** (f.count - max)) * 1000;
    failures.set(k, f);
  }
}
const clearFailures = (req, name) => keysOf(req, name).forEach(([k]) => failures.delete(k));
setInterval(() => { for (const [k, f] of failures) if (Date.now() - f.last > 900e3) failures.delete(k); }, 60e3).unref();

// Pseudo exact, ou à la casse près (« Awa » retrouve « awa »)
const findName = raw => {
  const name = str(raw, 64);
  return M.users[name] ? name : Object.keys(M.users).find(n => n.toLowerCase() === name.toLowerCase()) || null;
};
const validAuth = b => isB64(b.authKey, 64) && isB64(b.kdfSalt, 64) && validEnc(b.encPriv);

// ---------- Création et connexion ----------
route('GET', '/api/prelogin', ({ url }) => {
  const name = findName(url.searchParams.get('name') || '');
  const u = name && M.users[name];
  return { exists: !!u, name: name || null, kdfSalt: u ? u.kdfSalt : null, recovery: !!u?.recovery, workspace: M.workspace.name };
}, { public: true });

route('POST', '/api/register', async ({ req, body, ctx }) => {
  const b = await body();
  const name = str(b.name, 64);
  if (!NAME_RE.test(name)) fail(400, 'Pseudo invalide (2 à 32 lettres, chiffres, . - _)');
  if (RESERVED.has(name.toLowerCase())) fail(400, 'Ce pseudo est réservé, choisis-en un autre');
  checkThrottle(req, 'inscription');
  if (str(b.code, 64).toLowerCase() !== M.accessCode.toLowerCase()) {
    recordFailure(req, 'inscription');
    fail(403, 'Code d\'accès incorrect. Demande-le à la personne qui administre le chat.');
  }
  if (!validAuth(b) || !isB64(b.pub, 200)) fail(400, 'Données de compte invalides');
  const authSalt = crypto.randomBytes(16).toString('base64');
  const authHash = await hashAuthKey(b.authKey, authSalt);
  // Vérifié après le calcul (asynchrone) : deux inscriptions simultanées au même pseudo ne s'écrasent pas
  if (findName(name)) fail(409, 'Ce pseudo est déjà pris');
  const first = !Object.keys(M.users).length;
  M.users[name] = {
    authSalt, authHash, kdfSalt: b.kdfSalt, pub: b.pub, encPriv: cleanEnc(b.encPriv),
    created: Date.now(), role: first ? 'owner' : 'member', deactivated: false,
    profile: { displayName: str(b.displayName, 60) }, avatar: null, recovery: null, lastSeen: Date.now(),
  };
  // Le nouveau venu rejoint les canaux publics et part de « tout est lu »
  const ops = [M.db.S.saveUser(name, M.users[name])];
  for (const c of M.channels.values()) {
    if (c.private || c.archived) continue;
    M.members.get(c.name).add(name);
    ops.push(M.db.S.addMember(c.name, name));
    const last = M.convo(c.name).last;
    if (last) { (M.reads[name] = M.reads[name] || Object.create(null))[c.name] = last; ops.push(M.db.S.saveRead(name, c.name, last)); }
  }
  try { await M.db.batch(ops); }
  catch (err) { // rien n'est enregistré : le pseudo reste libre
    delete M.users[name]; delete M.reads[name];
    for (const set of M.members.values()) set.delete(name);
    throw err;
  }
  clearFailures(req, 'inscription');
  rt.broadcast('user', M.userView(name));
  for (const c of M.channels.values()) if (M.members.get(c.name).has(name)) rt.broadcast('channel', M.channelView(c), c.name);
  ctx.status = 201;
  return { token: await newSession(name, req), name };
}, { public: true });

route('POST', '/api/login', async ({ req, body }) => {
  const b = await body();
  const name = findName(b.name) || str(b.name, 64);
  checkThrottle(req, name);
  recordFailure(req, name);
  const u = M.users[name];
  // Même durée de calcul que le compte existe ou non
  const ok = await checkAuthKey(b.authKey, u?.authSalt || DUMMY.salt, u?.authHash || DUMMY.hash);
  if (!u || !ok) fail(401, 'Pseudo ou mot de passe incorrect');
  if (u.deactivated) fail(403, 'Ce compte a été désactivé. Contacte une personne qui administre le chat.');
  clearFailures(req, name);
  u.lastSeen = Date.now();
  return { token: await newSession(name, req), name, pub: u.pub, encPriv: u.encPriv };
}, { public: true });

route('POST', '/api/logout', async ({ token }) => {
  const hash = sha256(token), s = M.sessions[hash];
  if (s) await dropSession(hash);
  return { ok: true };
});

// ---------- Mes sessions ----------
route('GET', '/api/sessions', ({ me, session }) => ({
  sessions: sessionsOf(me).map(([, s]) => ({
    id: s.id, label: s.label || 'Navigateur', created: s.created, lastSeen: s.lastSeen || s.created, current: s === session,
    online: [...rt.clients].some(c => c.session === s.id), push: [...M.push.values()].some(p => p.session === s.id),
  })).sort((a, b) => b.current - a.current || b.lastSeen - a.lastSeen),
}));
route('DELETE', '/api/sessions/:id', async ({ me, session, params }) => {
  if (params.id === 'others') { await dropSessions(me, session); return { ok: true }; }
  const found = sessionsOf(me).find(([, s]) => s.id === params.id);
  if (!found) fail(404, 'Session introuvable');
  await dropSession(found[0]);
  return { ok: true };
});

// ---------- Mot de passe et clé de récupération ----------
async function confirmPassword(req, me, authKey) {
  checkThrottle(req, me);
  recordFailure(req, me);
  if (!await checkAuthKey(authKey, M.users[me].authSalt, M.users[me].authHash)) fail(403, 'Mot de passe actuel incorrect');
  clearFailures(req, me);
}
// Rend la clé privée (chiffrée) à son propriétaire, une fois le mot de passe vérifié : le navigateur la re-chiffre lui-même
route('POST', '/api/me/unlock', async ({ req, me, body }) => {
  await confirmPassword(req, me, (await body()).authKey);
  return { encPriv: M.users[me].encPriv, kdfSalt: M.users[me].kdfSalt };
});
route('POST', '/api/me/password', async ({ req, me, session, body }) => {
  const b = await body();
  await confirmPassword(req, me, b.currentKey);
  if (!validAuth(b)) fail(400, 'Données de compte invalides');
  await setPassword(me, b);
  await dropSessions(me, session); // les autres appareils devront se reconnecter
  return { ok: true };
});
async function setPassword(name, b) {
  const authSalt = crypto.randomBytes(16).toString('base64');
  const authHash = await hashAuthKey(b.authKey, authSalt);
  Object.assign(M.users[name], { authSalt, authHash, kdfSalt: b.kdfSalt, encPriv: cleanEnc(b.encPriv) });
  await M.saveUser(name);
}
route('POST', '/api/me/recovery', async ({ req, me, body }) => {
  const b = await body();
  await confirmPassword(req, me, b.currentKey);
  if (b.remove) M.users[me].recovery = null;
  else {
    if (!isB64(b.authKey, 64) || !validEnc(b.encPriv)) fail(400, 'Clé de récupération invalide');
    const authSalt = crypto.randomBytes(16).toString('base64');
    M.users[me].recovery = { authSalt, authHash: await hashAuthKey(b.authKey, authSalt), encPriv: cleanEnc(b.encPriv), created: Date.now() };
  }
  await M.saveUser(me);
  rt.toUser(me, 'settings', M.settingsOf(me));
  return M.settingsOf(me);
});
// Mot de passe oublié : la clé de récupération rend la clé privée, puis un nouveau mot de passe est choisi.
// Elle ne sert qu'une fois.
async function checkRecovery(req, b) {
  const name = findName(b.name) || str(b.name, 64);
  checkThrottle(req, name);
  recordFailure(req, name);
  const r = M.users[name]?.recovery;
  const ok = await checkAuthKey(b.recoveryKey, r?.authSalt || DUMMY.salt, r?.authHash || DUMMY.hash);
  if (!r || !ok) fail(401, 'Clé de récupération incorrecte, ou aucune n\'a été créée pour ce compte');
  clearFailures(req, name);
  if (!M.active(name)) fail(403, 'Ce compte a été désactivé. Contacte une personne qui administre le chat.');
  return name;
}
route('POST', '/api/recover', async ({ req, body }) => {
  const name = await checkRecovery(req, await body());
  return { name, pub: M.users[name].pub, encPriv: M.users[name].recovery.encPriv };
}, { public: true });
route('POST', '/api/recover/finish', async ({ req, body }) => {
  const b = await body();
  const name = await checkRecovery(req, b);
  if (!validAuth(b)) fail(400, 'Données de compte invalides');
  M.users[name].recovery = null;
  await setPassword(name, b);
  await dropSessions(name);
  clearFailures(req, name);
  return { token: await newSession(name, req), name, pub: M.users[name].pub };
}, { public: true });

module.exports = { sessionOf, dropSessions };
