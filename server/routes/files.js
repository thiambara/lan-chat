// Fichiers : chiffrés dans le navigateur, envoyés tels quels (corps brut), puis rattachés à un message via `fileId(s)`.
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const M = require('../model');
const { route, json, fail, HttpError, SECURITY_HEADERS } = require('../http');
const { MAX_UPLOAD, UPLOAD_DIR } = require('../config');

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg',
};
// Anciens fichiers en clair affichables dans le navigateur sans risque (le SVG/HTML est forcé en téléchargement).
const INLINE_OK = new Set(Object.keys(MIME));
const TOO_BIG = 'Fichier trop gros (500 Mo max)';

route('POST', '/api/upload', async ({ req, res, me }) => {
  if (Number(req.headers['content-length'] || 0) > MAX_UPLOAD) fail(413, TOO_BIG);
  const id = crypto.randomBytes(12).toString('hex');
  const dest = path.join(UPLOAD_DIR, id);
  let size = 0;
  const limit = new Transform({
    transform(chunk, _, done) { size += chunk.length; done(size > MAX_UPLOAD ? new HttpError(413, TOO_BIG) : null, chunk); },
  });
  M.pendingFiles.set(id, { user: me, size: 0, ts: Date.now() }); // connu tout de suite : le ménage n'y touche pas
  try { await pipeline(req, limit, fs.createWriteStream(dest, { mode: 0o600 })); }
  catch (err) { // envoi interrompu, trop gros ou disque plein : rien ne reste sur le disque
    M.pendingFiles.delete(id);
    await fsp.rm(dest, { force: true }).catch(() => {});
    if (res.destroyed) return false;
    if (err instanceof HttpError) throw err;
    return fail(err.code === 'ENOSPC' ? 507 : 500, err.code === 'ENOSPC' ? 'Le serveur n\'a plus de place pour ce fichier' : 'Écriture impossible');
  }
  M.pendingFiles.set(id, { user: me, size, ts: Date.now() });
  json(res, 201, { fileId: id, size });
  return false;
});

// Téléchargement : /files/<id>[/<nom>] — contrôle d'accès selon la conversation du message
route('GET', '/files/:id', serve);
route('GET', '/files/:id/:name', serve);
async function serve({ req, res, url, me, params }) {
  const owner = M.fileOwner.get(params.id);
  if (!owner || !M.canSee(me, owner.channel)) fail(404, 'Fichier introuvable');
  const file = path.join(UPLOAD_DIR, params.id);
  const stat = await fsp.stat(file).catch(() => null);
  if (!stat) fail(404, 'Fichier introuvable');
  const name = owner.enc ? 'fichier-chiffre.bin' : params.name || owner.file.name || 'fichier';
  const ext = path.extname(name).toLowerCase();
  const inline = !owner.enc && INLINE_OK.has(ext) && url.searchParams.get('dl') !== '1';
  const etag = `"${params.id}"`; // un fichier ne change jamais
  const headers = {
    'Content-Type': inline ? MIME[ext] : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
    'Cache-Control': 'private, max-age=31536000, immutable', ETag: etag,
    ...SECURITY_HEADERS,
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return false; }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  await pipeline(fs.createReadStream(file), res).catch(() => {}); // téléchargement annulé : le fichier est bien refermé
  return false;
}

// Ménage : fichiers envoyés mais jamais rattachés à un message (envoi interrompu), après six heures
async function cleanOrphans() {
  for (const [id, f] of M.pendingFiles) if (Date.now() - f.ts > 6 * 3600e3) M.pendingFiles.delete(id);
  for (const f of await fsp.readdir(UPLOAD_DIR)) {
    if (M.fileOwner.has(f) || M.pendingFiles.has(f)) continue;
    const p = path.join(UPLOAD_DIR, f);
    const stat = await fsp.stat(p).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > 6 * 3600e3 && !M.fileOwner.has(f)) await fsp.rm(p, { force: true });
  }
}

module.exports = { cleanOrphans };
