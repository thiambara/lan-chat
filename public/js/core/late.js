// Ce qui arrive en temps réel pendant qu'une page de messages se charge. La réponse du serveur peut avoir été écrite
// juste avant : sans cette reprise, un message reçu entre-temps manquerait à l'écran jusqu'à la prochaine reconnexion.
import { bus } from './state.js';

const running = new Set();
const note = type => v => { for (const events of running) events.push([type, v]); };
for (const type of ['message', 'update', 'delete', 'purge']) bus.on(type, note(type));
bus.on('sent', ({ message }) => { if (message) note('message')(message); });

// load : charge une page ; merge(data, type, valeur) : y applique ce qui est arrivé pendant ce temps
export async function withLate(load, merge) {
  const events = [];
  running.add(events);
  try {
    const data = await load();
    for (const [type, v] of events) merge(data, type, v);
    return data;
  } finally { running.delete(events); }
}
// Applique un événement à une liste triée ; accept dit si un nouveau message y a sa place
export function mergeInto(list, type, v, accept) {
  if (type === 'delete' || type === 'purge') { const gone = new Set(v.ids || [v.id]); return list.filter(m => !gone.has(m.id)); }
  const i = list.findIndex(m => m.id === v.id);
  if (i >= 0) return type === 'update' ? list.with(i, v) : list;
  if (type !== 'message' || !accept(v)) return list;
  return list.toSpliced(list.findLastIndex(m => m.id < v.id) + 1, 0, v);
}
