// Tous les messages que je peux lire, déchiffrés une seule fois et gardés en mémoire : la recherche est instantanée,
// et rien n'est retéléchargé quand un message arrive. Chargé à la première recherche, du plus récent au plus ancien.
import { api } from './api.js';
import { bus } from './state.js';
import { decryptMsg } from './keys.js';
import { norm } from '../lib/dom.js';

let list = [];           // triés du plus récent au plus ancien
let byId = new Map();
let complete = false, loading = null, started = false, round = 0;

const textOf = m => m._n ?? (m._n = norm([m.text, ...(m.atts || []).map(f => f.name), m.poll && [m.poll.question, ...m.poll.options].join(' '), m.shared?.text].filter(Boolean).join(' ')));
async function decryptChunked(msgs) { // par paquets : l'interface reste fluide
  for (let i = 0; i < msgs.length; i += 400) {
    await Promise.all(msgs.slice(i, i + 400).map(decryptMsg));
    await new Promise(r => setTimeout(r));
  }
}
export const Archive = {
  get complete() { return complete; },
  get list() { return list; },
  get size() { return list.length; },
  text: textOf,
  // onPage est appelé à chaque tranche reçue : les premiers résultats s'affichent sans attendre la fin
  load(onPage) {
    started = true;
    if (complete) return Promise.resolve();
    const mine = round;
    loading = loading || (async () => {
      try {
        while (!complete) {
          const before = list.length ? list.at(-1).id : 0;
          const r = await api(`/api/all?limit=3000${before ? `&before=${before}` : ''}`);
          if (mine !== round) return; // reparti de zéro entre-temps
          const fresh = r.messages.reverse().filter(m => !byId.has(m.id));
          await decryptChunked(fresh);
          if (mine !== round) return;
          for (const m of fresh) { byId.set(m.id, m); list.push(m); }
          complete = !r.hasMore;
          bus.emit('archive');
        }
      } finally { if (mine === round) loading = null; }
    })();
    if (onPage) loading.then(onPage, () => {});
    return loading;
  },
  // Après une coupure, des messages, modifications ou suppressions ont pu être manqués : on rechargera à la prochaine recherche
  reset() {
    if (!started) return;
    round++; list = []; byId = new Map(); complete = false; loading = null;
    bus.emit('archive');
  },
};
bus.on('resync', () => Archive.reset());
bus.on('channel-gone', ({ name }) => drop(list.filter(m => m.channel === name).map(m => m.id)));
bus.on('message', m => { if (!started || byId.has(m.id)) return; const c = { ...m, _n: undefined }; byId.set(m.id, c); list.unshift(c); });
bus.on('update', m => { const old = byId.get(m.id); if (old) Object.assign(old, { reactions: undefined, pinned: undefined, thread: undefined, mentions: undefined }, m, { _n: undefined }); });
const drop = ids => { if (!list.length) return; const s = new Set(ids); list = list.filter(m => !s.has(m.id)); ids.forEach(id => byId.delete(id)); };
bus.on('delete', d => drop([d.id]));
bus.on('purge', d => drop(d.ids));
bus.on('key', ch => { for (const m of list) if (m.channel === ch && m.locked) { m._n = undefined; decryptMsg(m); } });
