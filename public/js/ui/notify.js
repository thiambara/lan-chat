// Notifications : son, toast dans l'onglet, notification du système quand l'onglet est en arrière-plan.
// Règles (les mêmes que pour les notifications push, côté serveur) : jamais pour ses propres messages ni pour ce qu'on
// est en train de lire ; rien pendant une pause ou les heures calmes ; une conversation en sourdine ne notifie que les
// mentions explicites ; sinon, le niveau choisi dans les préférences.
import { plainPreview } from '../lib/markdown.js';
import { ping } from '../lib/sound.js';
import { state, bus, isDm, label, nameOf, prefOf, mentionsMe, isDnd, inQuiet } from '../core/state.js';
import { openConvo } from '../core/router.js';
import { Push } from '../core/push.js';
import { toast } from './layer.js';
import { openThread } from './thread.js';

export const notifyLevel = () => state.settings.notify?.level || 'mentions'; // all | mentions | none
const files = m => m.atts?.length && (m.atts[0].voice ? 'Message vocal' : m.atts.length > 1 ? `${m.atts.length} fichiers` : `Fichier : ${m.atts[0].name || ''}`);
export const previewOf = m => m.text ? plainPreview(m.text, 140)
  : m.poll ? `Sondage : ${m.poll.question}` : m.shared ? 'a transféré un message'
  : m.call ? (m.call.kind === 'group' ? 'Appel de groupe' : m.call.status === 'ended' ? 'Appel terminé' : 'Appel manqué')
  : files(m) || 'Message chiffré';

// Notification du système, seulement si l'onglet n'est pas visible et que l'appareil ne reçoit pas déjà les push
export function systemNotify(title, body, tag, run) {
  if (!document.hidden || Push.on || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, { body, tag: 'lanchat-' + tag, icon: '/icons/192.png' });
    n.onclick = () => { window.focus(); run(); n.close(); };
  } catch {} // Android : seulement possible depuis le service worker
}
export function notify(m) {
  if (m.user === state.me || isDnd(state.me) || inQuiet() || m.call?.status === 'ended') return;
  const inThread = !!m.parent && (m.participants || []).includes(state.me);
  const named = (m.mentions || []).includes(state.me) || (m.mentions || []).includes('here');
  if (m.parent && !inThread && !m.broadcast && !(m.mentions || []).includes(state.me)) return;
  const level = notifyLevel();
  if (level === 'none' || (prefOf(m.channel).muted && !(named && !isDm(m.channel)))) return;
  if (level === 'mentions' && !mentionsMe(m) && !inThread) return;
  if (state.reading(m)) return;
  const open = () => { openConvo(m.channel, m.parent ? null : m.id); if (m.parent) openThread(m.parent, m.id); };
  const where = inThread ? `Fil · ${label(m.channel)}` : label(m.channel), who = nameOf(m.user), dm = isDm(m.channel);
  const quiet = state.settings.notify?.preview === false;
  ping();
  const shown = !m.parent && state.route.view === 'channel' && state.route.ch === m.channel; // déjà sous les yeux
  if (!document.hidden && !shown) toast(`${who}${dm ? '' : ' · ' + where} : ${previewOf(m).slice(0, 80)}`, { onClick: open, key: m.channel });
  systemNotify(dm ? who : `${who} · ${where}`, quiet ? 'Nouveau message' : previewOf(m), m.parent ? 't' + m.parent : m.channel, open);
}
export function notifyReminder(s) {
  const m = s.message, open = () => { openConvo(m.channel, m.parent && !m.broadcast ? null : m.id); if (m.parent && !m.broadcast) openThread(m.parent, m.id); };
  ping();
  toast(`Rappel : ${nameOf(m.user)} · ${previewOf(m).slice(0, 60)}`, { action: 'Voir', onAction: open, duration: 20000 });
  systemNotify('Rappel', `${nameOf(m.user)} : ${previewOf(m)}`, 'reminder-' + s.id, open);
}
bus.on('message', notify);
bus.on('reminder', notifyReminder);
bus.on('read', key => Push.clear(key.startsWith('t:') ? 't' + key.slice(2) : key));
