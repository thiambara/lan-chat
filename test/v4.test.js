// Tests des fonctions de la version 4 : sessions, mot de passe, récupération, groupes, notes, messages éphémères,
// emoji, push (déchiffré comme le ferait un navigateur), robustesse, redémarrage et mise à niveau d'une ancienne base.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = 5300 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'lanchat-v4-'));
const b64 = n => crypto.randomBytes(n).toString('base64');
const enc = () => ({ iv: b64(12), ct: b64(48) });
const wait = ms => new Promise(r => setTimeout(r, ms));
let server, pushServer;
const pushes = [];

async function call(method, url, { token, body, raw } = {}) {
  const res = await fetch(BASE + url, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const T = {}, keyOf = {}; // jetons, clés d'authentification
async function register(name) {
  keyOf[name] = b64(32);
  const r = await call('POST', '/api/register', { body: { name, code: 'test', authKey: keyOf[name], kdfSalt: b64(16), pub: b64(65), encPriv: enc() } });
  if (r.status === 201) T[name] = r.data.token;
  return r;
}
// Flux temps réel : garde tous les événements reçus
function listen(token, device) {
  const events = [];
  return new Promise((resolve, reject) => {
    const req = http.get(`${BASE}/api/events?token=${encodeURIComponent(token)}&device=${device}`, res => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', d => {
        buf += d;
        for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) {
          const m = /^event: (.*)\ndata: (.*)$/.exec(buf.slice(0, i));
          if (m) events.push({ event: m[1], data: JSON.parse(m[2]) });
        }
        if (events.length) resolve(stream);
      });
      res.on('close', () => { stream.closed = true; });
    });
    req.on('error', reject);
    const stream = {
      events, closed: false, hello: () => events[0].data, close: () => req.destroy(),
      of: name => events.filter(e => e.event === name).map(e => e.data),
      async next(name, n = 1) { for (let i = 0; i < 80; i++) { const l = stream.of(name); if (l.length >= n) return l[n - 1]; await wait(25); } throw new Error('événement absent : ' + name); },
    };
  });
}
async function boot() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), LANCHAT_HTTP: '1', LANCHAT_CODE: 'test', DATABASE_URL: '', LANCHAT_PUSH_HOSTS: `127.0.0.1:${PORT + 600}` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('le serveur ne démarre pas')), 15000);
    server.stdout.on('data', d => { if (String(d).includes('démarré')) { clearTimeout(t); setTimeout(resolve, 100); } });
  });
}
const halt = () => new Promise(r => { server.on('exit', code => r(code)); server.kill('SIGTERM'); });

before(async () => {
  // Une base de la version 2/3 (schéma 1, sans numéro de version) : la mise à niveau doit garder ses données
  const { BASE_SCHEMA, sqliteSql } = require('../server/db.js');
  const db = new DatabaseSync(path.join(DATA, 'lanchat.db'));
  db.exec(sqliteSql(BASE_SCHEMA));
  keyOf.ancien = b64(32);
  const salt = b64(16);
  db.prepare('INSERT INTO channels (name, created) VALUES (?, ?)').run('general', 1);
  db.prepare('INSERT INTO users (name, auth_salt, auth_hash, kdf_salt, pub, enc_priv, created) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('ancien', salt, crypto.scryptSync(Buffer.from(keyOf.ancien, 'base64'), Buffer.from(salt, 'base64'), 32).toString('base64'), b64(16), b64(65), JSON.stringify(enc()), 1);
  db.prepare('INSERT INTO messages (id, channel, username, ts, enc) VALUES (?, ?, ?, ?, ?)').run(7, 'general', 'ancien', 1000, JSON.stringify(enc()));
  db.close();
  pushServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c)).on('end', () => { pushes.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(req.url === '/mort' ? 410 : 201); res.end(); });
  }).listen(PORT + 600, '127.0.0.1');
  await boot();
  for (const n of ['awa', 'moussa', 'fatou', 'ines']) assert.equal((await register(n)).status, 201);
});
after(() => { server?.kill(); pushServer?.close(); fs.rmSync(DATA, { recursive: true, force: true }); });

test('mise à niveau : une ancienne base garde ses comptes et ses messages', async () => {
  const { data } = await call('GET', '/api/messages?channel=general', { token: T.awa });
  assert.equal(data.messages[0].id, 7);
  assert.equal(data.messages[0].user, 'ancien');
  assert.equal((await call('GET', '/api/prelogin?name=ANCIEN')).data.name, 'ancien'); // casse ignorée
});

test('mise à niveau : l’ancien mot de passe marche, le premier compte est propriétaire', async () => {
  const r = await call('POST', '/api/login', { body: { name: 'Ancien', authKey: keyOf.ancien } });
  assert.equal(r.status, 200);
  T.ancien = r.data.token;
  assert.equal((await call('GET', '/api/admin', { token: T.ancien })).status, 200);
});

test('robustesse : entrées hostiles ou malformées', async () => {
  for (const name of ['constructor', '__proto__', 'here', 'toString']) assert.equal((await register(name)).status, 400, name);
  assert.equal((await call('GET', '/api/prelogin?name=__proto__')).data.exists, false);
  assert.equal((await call('POST', '/api/login', { body: { name: 'constructor', authKey: b64(32) } })).status, 401);
  assert.equal((await call('GET', '/api/thread/%E0%A4%A', { token: T.awa })).status, 400);
  assert.equal((await call('POST', '/api/messages', { token: T.awa, raw: 'null' })).status, 400);
  assert.equal((await call('POST', '/api/messages', { token: T.awa, raw: '[1]' })).status, 400);
  assert.equal((await call('POST', '/api/channels/general/members', { token: T.awa, body: { add: 'awa', remove: { a: 1 } } })).status, 200);
  assert.equal((await call('POST', '/api/messages', { token: T.awa, body: { channel: 'general', enc: { iv: 'aa', ct: 'a'.repeat(2.2e6) } } })).status, 413);
  assert.equal((await call('GET', '/api/messages?channel=constructor', { token: T.awa })).status, 403);
  // Le jeton n'est accepté dans l'adresse que pour le flux et les fichiers
  assert.equal((await call('GET', `/api/users?token=${T.awa}`)).status, 401);
});

test('clé de canal : deux créations simultanées, une seule gagne et la base dit la même chose', async () => {
  await call('POST', '/api/channels', { token: T.awa, body: { name: 'course' } });
  const [a, b] = await Promise.all(['awa', 'moussa'].map(u => call('POST', '/api/keys', { token: T[u], body: { channel: 'course', keys: { [u]: enc(), fatou: enc() } } })));
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const db = new DatabaseSync(path.join(DATA, 'lanchat.db'), { readOnly: true });
  const rows = db.prepare("SELECT * FROM channel_keys WHERE channel = 'course'").all();
  db.close();
  assert.equal(new Set(rows.map(r => r.sender)).size, 1);
});

test('envoi répété : le même message ne part qu’une fois', async () => {
  const body = { channel: 'general', enc: enc(), cid: 'abcdefgh-1' };
  const [a, b] = await Promise.all([1, 2].map(() => call('POST', '/api/messages', { token: T.awa, body })));
  assert.equal(a.data.id, b.data.id);
});

test('plusieurs fichiers par message, accès contrôlé, fichiers retirés avec le message', async () => {
  const up = async who => (await (await fetch(BASE + '/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + T[who] }, body: crypto.randomBytes(5000) })).json()).fileId;
  const ids = [await up('awa'), await up('awa')];
  const m = await call('POST', '/api/messages', { token: T.awa, body: { channel: '@awa|moussa', enc: enc(), fileIds: ids } });
  assert.equal(m.status, 201);
  assert.equal(m.data.file.id, ids[0]);
  assert.equal(m.data.files[0].id, ids[1]);
  const get = (id, who) => fetch(`${BASE}/files/${id}`, { headers: { Authorization: 'Bearer ' + T[who] } });
  assert.equal((await (await get(ids[1], 'moussa')).arrayBuffer()).byteLength, 5000);
  assert.equal((await get(ids[1], 'fatou')).status, 404);
  // Le fichier de quelqu'un d'autre ne peut pas être rattaché
  assert.equal((await call('POST', '/api/messages', { token: T.awa, body: { channel: 'general', enc: enc(), fileId: await up('moussa') } })).status, 410);
  await call('DELETE', `/api/messages/${m.data.id}`, { token: T.awa });
  await wait(100);
  assert.ok(!fs.existsSync(path.join(DATA, 'uploads', ids[1])));
});

test('clé de canal : qui l’a déjà ne peut pas en créer une seconde sans le savoir', async () => {
  await call('POST', '/api/channels', { token: T.awa, body: { name: 'une-cle' } });
  const post = keys => call('POST', '/api/keys', { token: T.awa, body: { channel: 'une-cle', keys } });
  const first = enc();
  assert.equal((await post({ awa: first })).status, 200);
  assert.equal((await post({ awa: enc() })).status, 409); // deuxième onglet : il doit reprendre la première
  assert.equal((await post({ moussa: enc() })).status, 200); // la partager reste permis
  assert.deepEqual((await call('GET', '/api/keys', { token: T.awa })).data.mine['une-cle'].wrapped, first);
});

test('valeurs démesurées ou mal formées : jamais enregistrées', async () => {
  const m = (await call('POST', '/api/messages', { token: T.awa, body: { channel: 'general', enc: enc() } })).data;
  for (const id of [2 ** 60, 1e300, m.id + .5]) {
    const r = await call('POST', '/api/read', { token: T.awa, body: { key: 'general', id, force: true } });
    assert.equal(r.data.id, m.id);
  }
  assert.equal((await call('POST', `/api/messages/${m.id}/save`, { token: T.awa, body: { remindAt: 2 ** 60 } })).data.remindAt, null);
  await call('POST', `/api/messages/${m.id}/save`, { token: T.awa, body: { on: false } });
  const me = (await call('PATCH', '/api/me', { token: T.awa, body: { displayName: 'a'.repeat(59) + '😀', title: 'x\0y' } })).data;
  assert.equal(me.displayName, 'a'.repeat(59));
  assert.equal(me.title, 'xy');
  await call('PATCH', '/api/me', { token: T.awa, body: { displayName: '', title: '' } });
  assert.equal((await register('..')).status, 400);
  assert.equal((await call('POST', `/api/messages/${m.id}/react`, { token: T.awa, body: { emoji: 'constructor' } })).status, 400);
  assert.equal((await call('POST', '/api/channels/general/members', { token: T.awa, body: { remove: ['moussa'] } })).status, 400);
});

test('force brute : une rafale de tentatives simultanées est arrêtée aussi', async () => {
  await register('cible');
  const tries = await Promise.all(Array.from({ length: 40 }, () => call('POST', '/api/login', { body: { name: 'cible', authKey: b64(32) } })));
  assert.ok(tries.filter(r => r.status === 401).length <= 5);
  assert.ok(tries.some(r => r.status === 429));
});

test('envoi programmé : ne marque pas la conversation comme lue, ne part pas d’un compte désactivé', async () => {
  const ch = '@awa|moussa';
  await register('partie');
  const later = (token, channel) => call('POST', '/api/scheduled', { token, body: { channel, enc: enc(), at: Date.now() + 60e3 } }).then(r => r.data.id);
  const id = await later(T.awa, ch), lost = await later(T.partie, 'general');
  await call('POST', '/api/messages', { token: T.moussa, body: { channel: ch, enc: enc() } });
  await call('POST', `/api/scheduled/${id}/send`, { token: T.awa });
  const s = await listen(T.awa, 'prog');
  assert.equal(s.hello().unread[ch].count, 1);
  s.close();
  assert.equal((await call('GET', `/api/scheduled`, { token: T.partie })).data.items[0].id, lost);
});

test('appel de groupe : une personne retirée du canal sort de l’appel', async () => {
  await call('POST', '/api/channels', { token: T.awa, body: { name: 'reunion', private: true, members: ['moussa'] } });
  const a = await listen(T.awa, 'ra'), b = await listen(T.moussa, 'rb');
  for (const [u, d] of [['awa', 'ra'], ['moussa', 'rb']]) assert.equal((await call('POST', '/api/huddle/join', { token: T[u], body: { channel: 'reunion', deviceId: d } })).status, 200);
  await call('POST', '/api/channels/reunion/members', { token: T.awa, body: { remove: ['moussa'] } });
  assert.deepEqual((await a.next('huddle', 3)).room.members.map(m => m.user), ['awa']);
  assert.equal((await b.next('channel-gone')).name, 'reunion');
  await call('PATCH', '/api/channels/reunion', { token: T.awa, body: { archived: true } });
  assert.equal((await a.next('huddle', 4)).room, null);
  a.close(); b.close();
});

test('sessions : liste, fermeture à distance, changement de mot de passe', async () => {
  const other = (await call('POST', '/api/login', { body: { name: 'moussa', authKey: keyOf.moussa } })).data.token;
  const stream = await listen(other, 'autre');
  const { sessions } = (await call('GET', '/api/sessions', { token: T.moussa })).data;
  assert.equal(sessions.length, 2);
  assert.ok(sessions[0].current);
  await call('DELETE', `/api/sessions/${sessions[1].id}`, { token: T.moussa });
  assert.ok((await stream.next('kicked')).reason);
  assert.equal((await call('GET', '/api/users', { token: other })).status, 401);

  const third = (await call('POST', '/api/login', { body: { name: 'moussa', authKey: keyOf.moussa } })).data.token;
  const next = b64(32), body = { authKey: next, kdfSalt: b64(16), encPriv: enc() };
  assert.equal((await call('POST', '/api/me/password', { token: T.moussa, body: { ...body, currentKey: b64(32) } })).status, 403);
  assert.equal((await call('POST', '/api/me/password', { token: T.moussa, body: { ...body, currentKey: keyOf.moussa } })).status, 200);
  assert.equal((await call('GET', '/api/users', { token: third })).status, 401);
  assert.equal((await call('GET', '/api/users', { token: T.moussa })).status, 200);
  assert.equal((await call('POST', '/api/login', { body: { name: 'moussa', authKey: keyOf.moussa } })).status, 401);
  assert.equal((await call('POST', '/api/login', { body: { name: 'moussa', authKey: next } })).status, 200);
  keyOf.moussa = next;
});

test('clé de récupération : rend la clé privée, sert une seule fois', async () => {
  const rec = b64(32), box = enc();
  assert.equal((await call('POST', '/api/me/recovery', { token: T.ines, body: { currentKey: keyOf.ines, authKey: rec, encPriv: box } })).status, 200);
  assert.equal((await call('GET', '/api/prelogin?name=ines')).data.recovery, true);
  assert.equal((await call('POST', '/api/recover', { body: { name: 'ines', recoveryKey: b64(32) } })).status, 401);
  assert.deepEqual((await call('POST', '/api/recover', { body: { name: 'ines', recoveryKey: rec } })).data.encPriv, box);
  const next = b64(32);
  const done = await call('POST', '/api/recover/finish', { body: { name: 'ines', recoveryKey: rec, authKey: next, kdfSalt: b64(16), encPriv: enc() } });
  assert.equal(done.status, 200);
  assert.equal((await call('GET', '/api/users', { token: T.ines })).status, 401);
  T.ines = done.data.token; keyOf.ines = next;
  assert.equal((await call('POST', '/api/recover', { body: { name: 'ines', recoveryKey: rec } })).status, 401);
});

test('groupes : privés, retrouvés, renommables', async () => {
  assert.equal((await call('POST', '/api/groups', { token: T.awa, body: { members: ['moussa'] } })).status, 400);
  const g = await call('POST', '/api/groups', { token: T.awa, body: { members: ['moussa', 'fatou'] } });
  assert.equal(g.status, 201);
  assert.equal(g.data.kind, 'group');
  assert.equal((await call('POST', '/api/groups', { token: T.fatou, body: { members: ['awa', 'moussa'] } })).data.name, g.data.name);
  assert.equal((await call('GET', `/api/messages?channel=${g.data.name}`, { token: T.ines })).status, 403);
  assert.equal((await call('PATCH', `/api/channels/${g.data.name}`, { token: T.awa, body: { title: 'Déjeuner' } })).data.title, 'Déjeuner');
  await call('POST', '/api/messages', { token: T.awa, body: { channel: g.data.name, enc: enc() } });
  const s = await listen(T.fatou, 'f1'); // un message de groupe compte comme un message direct
  assert.equal(s.hello().unread[g.data.name].mentions, 1);
  s.close();
});

test('notes partagées : versions, conflit, droits', async () => {
  const n = await call('POST', '/api/notes', { token: T.awa, body: { channel: 'general', enc: enc() } });
  assert.equal(n.status, 201);
  assert.equal((await call('PUT', `/api/notes/${n.data.id}`, { token: T.moussa, body: { enc: enc(), version: 1 } })).data.version, 2);
  const late = await call('PUT', `/api/notes/${n.data.id}`, { token: T.fatou, body: { enc: enc(), version: 1 } });
  assert.equal(late.status, 409);
  assert.equal(late.data.note.version, 2);
  assert.equal((await call('DELETE', `/api/notes/${n.data.id}`, { token: T.fatou })).status, 403);
  const priv = await call('POST', '/api/notes', { token: T.awa, body: { channel: '@awa|moussa', enc: enc() } });
  assert.equal((await call('PUT', `/api/notes/${priv.data.id}`, { token: T.fatou, body: { enc: enc(), version: 1 } })).status, 404);
});

test('messages éphémères : ce qui a expiré disparaît, l’épinglé reste', async () => {
  const ch = '@awa|awa';
  assert.equal((await call('PATCH', '/api/convo', { token: T.moussa, body: { channel: 'general', retention: 3600e3 } })).status, 403);
  assert.equal((await call('PATCH', '/api/convo', { token: T.awa, body: { channel: ch, retention: 60 } })).status, 400);
  assert.equal((await call('PATCH', '/api/convo', { token: T.awa, body: { channel: ch, retention: 3600e3 } })).data.retention, 3600e3);
});

test('accusés de lecture : réciproques', async () => {
  const ch = '@awa|moussa';
  const m = (await call('POST', '/api/messages', { token: T.awa, body: { channel: ch, enc: enc() } })).data;
  const s = await listen(T.awa, 'a1');
  await call('POST', '/api/read', { token: T.moussa, body: { key: ch, id: m.id } });
  assert.deepEqual(await s.next('receipt'), { channel: ch, user: 'moussa', id: m.id });
  assert.equal((await call('GET', `/api/receipts?channel=${encodeURIComponent(ch)}`, { token: T.awa })).data.reads.moussa, m.id);
  await call('PATCH', '/api/me', { token: T.moussa, body: { receipts: false } });
  assert.deepEqual((await call('GET', `/api/receipts?channel=${encodeURIComponent(ch)}`, { token: T.awa })).data.reads, {});
  await call('PATCH', '/api/me', { token: T.moussa, body: { receipts: true } });
  s.close();
});

test('emoji de l’équipe : ajout, réaction, droits', async () => {
  const image = 'data:image/png;base64,' + b64(200);
  assert.equal((await call('POST', '/api/emoji', { token: T.moussa, body: { name: 'thieb', image: 'data:image/svg+xml;base64,AAAA' } })).status, 400);
  const e = await call('POST', '/api/emoji', { token: T.moussa, body: { name: 'thieb', image } });
  assert.equal(e.status, 201);
  assert.equal((await fetch(BASE + e.data.url)).headers.get('content-type'), 'image/png');
  const m = (await call('POST', '/api/messages', { token: T.awa, body: { channel: 'general', enc: enc() } })).data;
  assert.equal((await call('POST', `/api/messages/${m.id}/react`, { token: T.awa, body: { emoji: ':inconnu:' } })).status, 400);
  assert.equal((await call('POST', `/api/messages/${m.id}/react`, { token: T.awa, body: { emoji: '<b>x</b>' } })).status, 400);
  assert.deepEqual((await call('POST', `/api/messages/${m.id}/react`, { token: T.awa, body: { emoji: ':thieb:' } })).data.reactions, { ':thieb:': ['awa'] });
  for (const emoji of ['1️⃣', '👩🏽‍💻', '❤️', '🇸🇳']) assert.equal((await call('POST', `/api/messages/${m.id}/react`, { token: T.awa, body: { emoji } })).status, 200, emoji);
  assert.equal((await call('DELETE', '/api/emoji/thieb', { token: T.fatou })).status, 403);
});

test('historique : aller à une date, puis remonter vers le présent', async () => {
  await call('POST', '/api/channels', { token: T.awa, body: { name: 'histoire' } });
  const ids = [];
  for (let i = 0; i < 25; i++) ids.push((await call('POST', '/api/messages', { token: T.awa, body: { channel: 'histoire', enc: enc() } })).data);
  const at = ids[15];
  const day = (await call('GET', `/api/messages?channel=histoire&at=${at.ts}`, { token: T.awa })).data;
  assert.ok(day.first <= at.id && day.messages.some(m => m.id === at.id));
  const next = (await call('GET', `/api/messages?channel=histoire&after=${ids[19].id}`, { token: T.awa })).data;
  assert.deepEqual(next.messages.map(m => m.id).filter(id => ids.some(x => x.id === id)), ids.slice(20).map(m => m.id));
  assert.equal(next.hasNewer, false);
});

test('appel : un appareil qui se connecte pendant la sonnerie la reçoit, plus après un refus', async () => {
  const callId = 'appel-test-01', offer = { to: 'moussa', kind: 'offer', callId, deviceId: 'devawa01', data: { sdp: 'x' } };
  assert.equal((await call('POST', '/api/call', { token: T.awa, body: offer })).status, 200);
  const late = await listen(T.moussa, 'tardif01');
  const ring = await late.next('call');
  assert.equal(ring.callId, callId);
  assert.ok(late.hello().build, 'la version des fichiers est annoncée');
  late.close();
  await call('POST', '/api/call', { token: T.moussa, body: { to: 'awa', kind: 'decline', callId, deviceId: 'tardif01' } });
  const after = await listen(T.moussa, 'tardif02');
  await wait(150);
  assert.equal(after.of('call').length, 0);
  after.close();
});

test('activité et non-lus calculés par le serveur', async () => {
  const m = (await call('POST', '/api/messages', { token: T.awa, body: { channel: 'general', enc: enc(), mentions: ['ines'] } })).data;
  const { items } = (await call('GET', '/api/activity', { token: T.ines })).data;
  assert.equal(items[0].kind, 'mention');
  assert.equal(items[0].message.id, m.id);
  const { convos } = (await call('GET', '/api/unreads', { token: T.ines })).data;
  assert.equal(convos.find(c => c.channel === 'general').messages.at(-1).id, m.id);
});

test('push : reçu seulement quand personne n’est devant l’écran, et déchiffrable par l’appareil', async () => {
  const device = crypto.createECDH('prime256v1'); device.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = url => ({ subscription: { endpoint: `http://127.0.0.1:${PORT + 600}${url}`, keys: { p256dh: device.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } } });
  assert.equal((await call('POST', '/api/push', { token: T.fatou, body: { subscription: { ...sub('/x').subscription, endpoint: 'http://192.168.1.1/admin' } } })).status, 400);
  assert.equal((await call('POST', '/api/push', { token: T.fatou, body: sub('/fatou') })).status, 200);
  await call('POST', '/api/push', { token: T.fatou, body: sub('/mort') });
  const online = await listen(T.fatou, 'ecran');
  await call('POST', '/api/messages', { token: T.awa, body: { channel: '@awa|fatou', enc: enc() } });
  await wait(150);
  assert.equal(pushes.length, 0);
  await call('POST', '/api/active', { token: T.fatou, body: { deviceId: 'ecran', active: false } });
  const sent = (await call('POST', '/api/messages', { token: T.awa, body: { channel: '@awa|fatou', enc: enc() } })).data;
  for (let i = 0; i < 40 && !pushes.some(p => p.url === '/fatou'); i++) await wait(25);
  const p = pushes.find(x => x.url === '/fatou');
  // Déchiffrement RFC 8291, côté appareil
  const salt = p.body.subarray(0, 16), idlen = p.body[20], from = p.body.subarray(21, 21 + idlen), ct = p.body.subarray(21 + idlen);
  const hk = (ikm, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const ikm = hk(device.computeSecret(from), auth, Buffer.concat([Buffer.from('WebPush: info\0'), device.getPublicKey(), from]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hk(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hk(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  d.setAuthTag(ct.subarray(-16));
  const plain = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2);
  const data = JSON.parse(plain.subarray(0, -1));
  assert.equal(data.id, sent.id);
  assert.deepEqual(data.enc, sent.enc); // le contenu reste chiffré de bout en bout, même dans le paquet
  assert.match(p.headers.authorization, /^vapid t=.+, k=.+/);
  // L'abonnement mort (410) est oublié ; en « ne pas déranger », rien ne part
  await wait(100);
  await call('PATCH', '/api/me', { token: T.fatou, body: { dndUntil: Date.now() + 3600e3 } });
  pushes.length = 0;
  await call('POST', '/api/messages', { token: T.awa, body: { channel: '@awa|fatou', enc: enc() } });
  const callId = crypto.randomUUID();
  for (const kind of ['offer', 'cancel']) await call('POST', '/api/call', { token: T.awa, body: { to: 'fatou', kind, callId, enc: enc() } });
  await wait(200);
  assert.equal(pushes.length, 0);
  await call('PATCH', '/api/me', { token: T.fatou, body: { dndUntil: null } });
  // La pause commence pendant la sonnerie : la notification d'appel déjà affichée est quand même arrêtée
  const late = crypto.randomUUID();
  await call('POST', '/api/call', { token: T.awa, body: { to: 'fatou', kind: 'offer', callId: late, enc: enc() } });
  await call('PATCH', '/api/me', { token: T.fatou, body: { dndUntil: Date.now() + 3600e3 } });
  await call('POST', '/api/call', { token: T.awa, body: { to: 'fatou', kind: 'cancel', callId: late } });
  await wait(200);
  assert.equal(pushes.length, 2);
  pushes.length = 0;
  await call('PATCH', '/api/me', { token: T.fatou, body: { dndUntil: null } });
  await call('POST', '/api/messages', { token: T.awa, body: { channel: '@awa|fatou', enc: enc() } });
  await wait(200);
  assert.deepEqual(pushes.map(x => x.url), ['/fatou']);
  online.close();
});

test('tableau de bord et suppression d’un canal', async () => {
  assert.equal((await call('GET', '/api/admin/stats', { token: T.moussa })).status, 403);
  const { data } = await call('GET', '/api/admin/stats', { token: T.ancien });
  assert.equal(data.daily.length, 30);
  assert.ok(data.daily.at(-1).messages > 3);
  assert.equal(data.database, 'SQLite');
  await call('POST', '/api/channels', { token: T.moussa, body: { name: 'jetable' } });
  await call('POST', '/api/messages', { token: T.moussa, body: { channel: 'jetable', enc: enc() } });
  assert.equal((await call('DELETE', '/api/channels/jetable', { token: T.moussa })).status, 400); // d'abord l'archiver
  await call('PATCH', '/api/channels/jetable', { token: T.moussa, body: { archived: true } });
  assert.equal((await call('DELETE', '/api/channels/jetable', { token: T.fatou })).status, 403);
  assert.equal((await call('DELETE', '/api/channels/jetable', { token: T.moussa })).status, 200);
  assert.equal((await call('GET', '/api/messages?channel=jetable', { token: T.moussa })).status, 403);
});

test('arrêt propre puis redémarrage : rien n’est perdu, les flux sont fermés, les vieux éphémères expirent', async () => {
  const s = await listen(T.awa, 'z');
  const last = (await call('POST', '/api/messages', { token: T.awa, body: { channel: '@awa|awa', enc: enc() } })).data;
  const body = { channel: 'general', enc: enc(), cid: 'renvoi-apres-maj' };
  const sent = (await call('POST', '/api/messages', { token: T.awa, body })).data;
  const { fileId } = (await call('POST', '/api/upload', { token: T.awa, raw: Buffer.from('fichier chiffré') })).data;
  const before = (await call('GET', '/api/messages?channel=general', { token: T.awa })).data;
  assert.equal(await halt(), 0);
  assert.ok(s.closed);
  const db = new DatabaseSync(path.join(DATA, 'lanchat.db')); // deux messages d'il y a longtemps, dont un épinglé
  const old = db.prepare('INSERT INTO messages (id, channel, username, ts, enc, pinned) VALUES (?, ?, ?, ?, ?, ?)');
  old.run(1, '@awa|awa', 'awa', 1000, JSON.stringify(enc()), null);
  old.run(2, '@awa|awa', 'awa', 1000, JSON.stringify(enc()), JSON.stringify({ by: 'awa', ts: 1000 }));
  // Conversation à deux : réglage actif depuis ts = 500. Avant : gardé. Après : effacé, y compris une réponse sous un vieux message.
  const reply = db.prepare('INSERT INTO messages (id, channel, username, ts, enc, parent) VALUES (?, ?, ?, ?, ?, ?)');
  old.run(3, '@awa|fatou', 'awa', 100, JSON.stringify(enc()), null);
  old.run(4, '@awa|fatou', 'awa', 1000, JSON.stringify(enc()), null);
  reply.run(5, '@awa|fatou', 'awa', 200, JSON.stringify(enc()), 3);
  reply.run(6, '@awa|fatou', 'awa', 1000, JSON.stringify(enc()), 3);
  db.prepare('INSERT INTO convo_settings (channel, retention, set_by, set_at) VALUES (?, ?, ?, ?)').run('@awa|fatou', 3600e3, 'awa', 500);
  db.prepare('UPDATE convo_settings SET set_at = 500 WHERE channel = ?').run('@awa|awa');
  db.close();
  await boot();
  assert.deepEqual((await call('GET', '/api/messages?channel=general', { token: T.awa })).data, before);
  // Pendant une mise à jour : le même message renvoyé n'est pas publié deux fois, un fichier déjà déposé reste utilisable
  assert.equal((await call('POST', '/api/messages', { token: T.awa, body })).data.id, sent.id);
  const withFile = await call('POST', '/api/messages', { token: T.awa, body: { channel: 'general', enc: enc(), fileIds: [fileId] } });
  assert.equal(withFile.status, 201);
  assert.equal((await call('POST', '/api/messages', { token: T.awa, body: { channel: 'general', enc: enc(), fileIds: [fileId] } })).status, 410);
  const again = await listen(T.awa, 'z2');
  assert.equal(again.hello().emojis[0].name, 'thieb');
  assert.equal(again.hello().retention['@awa|awa'], 3600e3);
  assert.ok(again.hello().channels.some(c => c.kind === 'group' && c.title === 'Déjeuner'));
  const mine = (await call('GET', `/api/messages?channel=${encodeURIComponent('@awa|awa')}`, { token: T.awa })).data.messages;
  assert.deepEqual(mine.map(m => m.id), [2, last.id]);
  const duo = (await call('GET', `/api/messages?channel=${encodeURIComponent('@awa|fatou')}`, { token: T.awa })).data.messages.map(m => m.id);
  assert.ok(duo.includes(3) && !duo.includes(4));
  assert.deepEqual((await call('GET', '/api/thread/3', { token: T.awa })).data.replies?.map(m => m.id), [5]);
  again.close();
});
