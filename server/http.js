// Outils HTTP : réponses JSON (compressées), lecture du corps, petit routeur, fichiers statiques compressés et mis en cache.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { promisify } = require('util');
const { MAX_JSON, PUBLIC_DIR } = require('./config');
const brotli = promisify(zlib.brotliCompress), gzip = promisify(zlib.gzip);

const csp = (scripts = '') => `default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'${scripts}; worker-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), geolocation=(), microphone=(self), display-capture=(self)',
  'Content-Security-Policy': csp(),
};

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const fail = (status, message, extra) => { throw new HttpError(status, message, extra); };

// Les réponses un peu longues (historique, recherche) sont compressées, hors du fil principal.
async function json(res, status, data) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  let body = Buffer.from(JSON.stringify(data));
  const accept = String(res.req?.headers['accept-encoding'] || '');
  if (body.length > 1400) {
    headers.Vary = 'Accept-Encoding';
    if (/\bbr\b/.test(accept)) { body = await brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }); headers['Content-Encoding'] = 'br'; }
    else if (/\bgzip\b/.test(accept)) { body = await gzip(body, { level: 5 }); headers['Content-Encoding'] = 'gzip'; }
  }
  if (res.headersSent || res.destroyed) return;
  headers['Content-Length'] = body.length;
  res.writeHead(status, headers);
  res.end(body);
}
// Corps JSON : toujours un objet (jamais null ni un tableau), pour que les routes puissent le lire sans précaution
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0, tooBig = false;
    const chunks = [];
    req.on('data', c => {
      if (tooBig) return;
      size += c.length;
      if (size > MAX_JSON) {
        // On répond d'abord, puis on coupe : le navigateur voit la vraie erreur au lieu d'une connexion rompue
        tooBig = true;
        chunks.length = 0;
        const e = new HttpError(413, 'Message trop volumineux');
        e.close = true;
        reject(e);
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) return;
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
        resolve(v);
      } catch { reject(new HttpError(400, 'JSON invalide')); }
    });
    req.on('error', () => reject(new HttpError(400, 'Requête interrompue')));
    req.on('close', () => { if (!req.complete) reject(new HttpError(400, 'Requête interrompue')); });
  });
}
const isB64 = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && /^[A-Za-z0-9+/=]+$/.test(s);
const validEnc = e => !!e && isB64(e.iv, 32) && isB64(e.ct, MAX_JSON);
const cleanEnc = e => ({ iv: e.iv, ct: e.ct });
// Sans caractère nul ni moitié d'emoji (coupé par la limite de longueur) : PostgreSQL les refuse
const str = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replaceAll('\0', '').trim().slice(0, max).toWellFormed().replace(/\ufffd$/, '');
// Date (ms) plausible, ou null : un nombre démesuré ne doit jamais arriver jusqu'à la base
const date = v => { const n = Math.round(Number(v)); return n > 0 && n < 4102444800000 ? n : null; };
const arr = v => (Array.isArray(v) ? v : []);
const strings = v => arr(v).filter(x => typeof x === 'string');

// ---------- Routeur ----------
// route('GET', '/api/thread/:id', handler, { public: true })
// handler(ctx) reçoit { req, res, url, me, token, params, body() } et renvoie un objet (envoyé en JSON) ou rien.
const routes = [];
function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, opts });
}
const decode = s => { try { return decodeURIComponent(s); } catch { return fail(400, 'Adresse invalide'); } };
function match(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = pathname.match(r.re);
    if (m) return { r, params: Object.fromEntries(r.keys.map((k, i) => [k, decode(m[i + 1])])) };
  }
  return null;
}

// ---------- Fichiers statiques ----------
// Gardés en mémoire, compressés une fois au démarrage (en tâche de fond), servis avec un ETag : un rechargement ne
// transfère que des « 304 Not Modified ». Sur un poste de développement, une modification est vue en 2 secondes au plus.
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};
const etagOf = buf => '"' + crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 16) + '"';
const files = new Map(); // "/js/main.js" -> { raw, type, etag, br, gz, mtime, immutable }
let index = null, scannedAt = 0;

const walk = dir => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap(d => d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]);

let compressing = Promise.resolve();
function compress(entry, quality) {
  // L'un après l'autre : le démarrage ne monopolise pas le processeur d'un petit serveur
  compressing = compressing.then(async () => {
    entry.gz = await gzip(entry.raw, { level: 9 });
    entry.br = await brotli(entry.raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.raw.length } });
  }).catch(() => {});
}
function scan() {
  if (Date.now() - scannedAt < 2000) return;
  scannedAt = Date.now();
  let changed = !index;
  const seen = new Set();
  for (const file of walk(PUBLIC_DIR)) {
    const url = '/' + path.relative(PUBLIC_DIR, file).split(path.sep).join('/');
    seen.add(url);
    const mtime = fs.statSync(file).mtimeMs;
    if (files.get(url)?.mtime === mtime) continue;
    const raw = fs.readFileSync(file), ext = path.extname(file);
    const entry = { raw, mtime, type: MIME[ext] || 'application/octet-stream', etag: etagOf(raw), br: null, gz: null, immutable: ext === '.woff2' };
    files.set(url, entry);
    changed = true;
    if (/\.(js|css|svg|json|webmanifest|txt)$/.test(ext)) compress(entry, 11);
  }
  for (const url of files.keys()) if (!seen.has(url)) { files.delete(url); changed = true; }
  if (changed) index = buildIndex();
}
// index.html reçoit une « import map » qui ajoute à chaque module son empreinte (?v=…) : les modules et la feuille
// de style sont alors cachés pour toujours, et un rechargement ne redemande que index.html.
// Les scripts écrits dans la page sont autorisés par leur empreinte SHA-256 (aucun « unsafe-inline »).
function buildIndex() {
  const versioned = url => `${url}?v=${files.get(url).etag.slice(1, 9)}`;
  const modules = [...files.keys()].filter(u => u.startsWith('/js/') && u.endsWith('.js')).sort();
  const map = Object.fromEntries(modules.map(u => [u, versioned(u)]));
  const lazy = u => u.startsWith('/js/lazy/'); // chargés à la demande : pas de préchargement
  const assets = [
    `<link rel="stylesheet" href="${versioned('/css/app.css')}">`,
    `<script type="importmap">${JSON.stringify({ imports: map })}</script>`,
    ...modules.filter(u => !lazy(u)).map(u => `<link rel="modulepreload" href="${map[u]}">`),
    `<script type="module" src="${map['/js/main.js']}"></script>`,
  ].join('\n');
  const html = files.get('/index.html').raw.toString('utf8').replace('<!--ASSETS-->', () => assets);
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map(m => ` 'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`).join('');
  const raw = Buffer.from(html);
  const entry = { raw, type: MIME['.html'], etag: etagOf(raw), br: null, gz: null, immutable: false, csp: csp(hashes) };
  // Petite page : compressée tout de suite, elle est prête dès la première visite
  entry.gz = zlib.gzipSync(raw);
  entry.br = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } });
  return entry;
}
// Change dès qu'un fichier de l'application change : les onglets ouverts proposent alors de se recharger
const buildId = () => index?.etag.slice(1, 9) || '';
const warmup = () => { scan(); return compressing; };

function serveStatic(req, res, pathname, query) {
  scan();
  const e = pathname === '/' || pathname === '/index.html' ? index : files.get(pathname);
  if (!e) return false;
  const headers = {
    'Content-Type': e.type, ETag: e.etag, Vary: 'Accept-Encoding',
    'Cache-Control': e.immutable || query?.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...SECURITY_HEADERS, ...(e.csp ? { 'Content-Security-Policy': e.csp } : {}),
  };
  if (req.headers['if-none-match'] === e.etag) { res.writeHead(304, headers); res.end(); return true; }
  const accept = String(req.headers['accept-encoding'] || '');
  let body = e.raw;
  if (e.br && /\bbr\b/.test(accept)) { body = e.br; headers['Content-Encoding'] = 'br'; }
  else if (e.gz && /\bgzip\b/.test(accept)) { body = e.gz; headers['Content-Encoding'] = 'gzip'; }
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

module.exports = { SECURITY_HEADERS, HttpError, fail, json, readJson, isB64, validEnc, cleanEnc, str, date, arr, strings, route, match, serveStatic, warmup, buildId };
