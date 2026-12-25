// Copie locale de ce qui a été vu en dernier, pour s'ouvrir sans réseau ou quand le serveur redémarre.
// Les messages y restent chiffrés, tels que le serveur les a envoyés ; tout est effacé à la déconnexion.
const NAME = 'lanchat-cache', MAX_CONVOS = 40;
let opening = null;
const open = () => (opening = opening || new Promise((resolve, reject) => {
  const r = indexedDB.open(NAME, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => { opening = null; reject(r.error); };
}));
async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', mode), req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
const get = k => run('readonly', s => s.get(k)).catch(() => null);
const set = (k, v) => run('readwrite', s => s.put(v, k)).catch(() => {});

export const Offline = {
  saveHello: d => set('hello', d),
  hello: () => get('hello'),
  async saveConvo(ch, data) {
    await set('c:' + ch, { at: Date.now(), data });
    const keys = (await run('readonly', s => s.getAllKeys()).catch(() => [])).filter(k => String(k).startsWith('c:'));
    if (keys.length <= MAX_CONVOS) return;
    const all = await Promise.all(keys.map(async k => ({ k, at: (await get(k))?.at || 0 })));
    all.sort((a, b) => a.at - b.at).slice(0, all.length - MAX_CONVOS).forEach(({ k }) => run('readwrite', s => s.delete(k)).catch(() => {}));
  },
  convo: async ch => (await get('c:' + ch))?.data || null,
  clear: () => run('readwrite', s => s.clear()).catch(() => {}),
};
