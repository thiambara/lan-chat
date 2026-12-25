// Pièces jointes en préparation : chaque fichier est chiffré puis envoyé dès qu'il est ajouté, pendant qu'on écrit
// encore. Au moment d'envoyer, tout est en général déjà parti ; sinon le message s'affiche et attend la fin.
import { upload } from '../core/api.js';
import { encryptBlob, rememberFile, fileMeta, ensureChannelKey } from '../core/keys.js';
import { isDm } from '../core/state.js';
import { kindOf } from './messages.js';

export const MAX_FILES = 10, MAX_SIZE = 500 * 1024 * 1024;

// Dimensions et aperçu flou (quelques centaines d'octets) : la place de l'image est réservée avant même de la charger
async function describe(file) {
  if (kindOf({ name: file.name, type: file.type }) !== 'image') return {};
  try {
    const bmp = await createImageBitmap(file);
    const { width: w, height: h } = bmp, k = 20 / Math.max(w, h);
    const cv = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    bmp.close();
    const blur = cv.toDataURL('image/webp', .5);
    return { w, h, ...(blur.length < 1500 ? { blur } : {}) };
  } catch { return {}; }
}
// Un fichier à joindre : { id (local), file, meta, progress, done } ; ready() se résout quand il est arrivé au serveur
export function makeUpload(ch, file, extra = {}) {
  const id = 'local-' + crypto.randomUUID();
  rememberFile(id, file);
  const abort = new AbortController();
  const item = { id, file, extra, progress: 0, done: false, error: '', fileId: null, onChange: null };
  const change = () => item.onChange?.();
  item.info = describe(file).then(d => { item.dims = d; change(); return d; });
  let running = null;
  item.ready = () => (running = running || (async () => {
    item.error = '';
    try {
      if (!isDm(ch)) await ensureChannelKey(ch).catch(() => {});
      const dims = await item.info;
      let enc;
      try { enc = await encryptBlob(ch, file); }
      catch (e) { throw /clé/.test(e.message) ? Object.assign(e, { retry: true }) : new Error('Impossible de chiffrer ce fichier (trop gros pour ce navigateur ?)'); }
      const { fileId } = await upload(enc.data, p => { item.progress = p; change(); }, abort.signal);
      rememberFile(fileId, file);
      item.fileId = fileId;
      item.meta = { id: fileId, ...fileMeta({ name: file.name, type: file.type, size: file.size, iv: enc.iv, ...dims, ...extra }) };
      item.done = true;
      change();
      return item;
    } catch (e) { running = null; item.error = e.message; change(); throw e; }
  })());
  item.reset = () => { running = null; item.done = false; item.progress = 0; }; // le serveur n'a plus le fichier : ready() le renverra
  item.cancel = () => abort.abort();
  item.local = () => ({ id, name: file.name, type: file.type, size: file.size, e2e: true, ...(item.dims || {}), ...extra });
  item.ready().catch(() => {});
  return item;
}
