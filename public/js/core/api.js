// Appels au serveur. Toute réponse 401 (session expirée, compte désactivé) déclenche la déconnexion.
import { state } from './state.js';

let onExpired = () => {};
export const setExpiredHandler = fn => { onExpired = fn; };
const headers = extra => ({ 'Content-Type': 'application/json', ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}), ...extra });

// `retry` sur l'erreur : panne passagère (réseau, serveur en redémarrage), réessayer a un sens
const problem = (message, status, data) => Object.assign(new Error(message), { status, data, retry: !status || status >= 500 || status === 429 });

export async function api(path, opts = {}) {
  const init = { ...opts, headers: headers(opts.headers) };
  if (opts.body && typeof opts.body !== 'string') init.body = JSON.stringify(opts.body);
  let res;
  try { res = await fetch(path, init); } catch { throw problem('Serveur injoignable : vérifie ta connexion.', 0); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.token) onExpired('Ta session a expiré : reconnecte-toi.');
  if (!res.ok) throw problem(data.error || `Erreur ${res.status}`, res.status, data);
  return data;
}
export const post = (path, body) => api(path, { method: 'POST', body: body || {} });
export const patch = (path, body) => api(path, { method: 'PATCH', body });
export const put = (path, body) => api(path, { method: 'PUT', body });
export const del = (path, body) => api(path, { method: 'DELETE', ...(body ? { body } : {}) });

// Envoi d'un fichier déjà chiffré, avec progression (fetch ne la donne pas pour l'envoi). `signal` permet d'annuler.
export function upload(blob, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.setRequestHeader('Authorization', 'Bearer ' + state.token);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 300) reject(problem(data.error || 'Échec de l’envoi du fichier', xhr.status, data)); else resolve(data);
    };
    xhr.onerror = () => reject(problem('Connexion interrompue pendant l’envoi', 0));
    xhr.onabort = () => reject(Object.assign(new Error('Envoi annulé'), { aborted: true }));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(blob);
  });
}
// Requête qui doit partir même pendant la fermeture de l'onglet
export const beacon = (path, body) => fetch(path, { method: 'POST', keepalive: true, headers: headers(), body: JSON.stringify(body) }).catch(() => {});
