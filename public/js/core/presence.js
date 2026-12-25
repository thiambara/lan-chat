// Devant l'écran, ou pas ? Sert à la pastille « absent » et décide si une notification doit partir sur le téléphone.
import { post } from './api.js';
import { state, bus } from './state.js';
import { DEVICE_ID } from './device.js';

const IDLE_AFTER = 5 * 60e3;
let last = Date.now(), active = !document.hidden;
export const isActive = () => active;
export const isLooking = () => !document.hidden && document.hasFocus(); // la fenêtre est au premier plan, maintenant

function update() {
  const now = !document.hidden && Date.now() - last < IDLE_AFTER;
  if (now === active) return;
  active = now;
  bus.emit('active', now);
  if (state.connected) post('/api/active', { deviceId: DEVICE_ID, active }).catch(() => {});
}
const seen = () => { last = Date.now(); if (!active) update(); };
for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focus']) addEventListener(ev, seen, { passive: true, capture: true });
document.addEventListener('visibilitychange', () => { if (document.hidden) update(); else seen(); });
setInterval(update, 20e3);
