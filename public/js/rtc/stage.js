// Scène des appels : les caméras et écrans reçus (et le sien), dans une fenêtre flottante. Un écran partagé prend la
// grande place ; un clic met quelqu'un en avant.
import { esc, icon, h, $ } from '../lib/dom.js';
import { nameOf, state } from '../core/state.js';

const tiles = new Map(); // personne ('' : moi) -> { track, kind, el }
let pinned = null, small = false;
const view = h(`<section id="stage" hidden aria-label="Vidéos de l’appel"><header><span class="st-title"></span>
    <button type="button" class="icon-btn" data-st="pip" title="Image dans l’image" aria-label="Image dans l’image">${icon('pip')}</button>
    <button type="button" class="icon-btn" data-st="full" title="Plein écran" aria-label="Plein écran">${icon('maximize')}</button>
    <button type="button" class="icon-btn" data-st="min" title="Réduire ou agrandir" aria-label="Réduire ou agrandir">${icon('minimize')}</button></header><div class="st-tiles"></div></section>`);
document.body.appendChild(view);

function render() {
  view.hidden = !tiles.size;
  if (!tiles.size) { pinned = null; small = false; if (document.fullscreenElement === view) document.exitFullscreen().catch(() => {}); return; }
  const others = [...tiles].filter(([u]) => u);
  const main = tiles.has(pinned) ? pinned : (others.find(([, t]) => t.kind === 'screen') || others[0] || [...tiles][0])[0];
  const spot = tiles.size > 1 && (pinned !== null || [...tiles.values()].some(t => t.kind === 'screen') || tiles.size === 2);
  view.classList.toggle('small', small);
  view.classList.toggle('spot', spot);
  $('.st-tiles', view).style.setProperty('--cols', Math.ceil(Math.sqrt(tiles.size)));
  for (const [u, t] of tiles) t.el.classList.toggle('main', u === main);
  const m = tiles.get(main);
  $('.st-title', view).textContent = m.kind === 'screen' ? (main ? `Écran de ${nameOf(main)}` : 'Tu partages ton écran') : tiles.size > 1 ? `${tiles.size} vidéos` : main ? nameOf(main) : 'Ta caméra';
}
export const Stage = {
  set(user, track, kind) {
    const t = tiles.get(user);
    if (!track) { if (t) { t.el.remove(); tiles.delete(user); if (pinned === user) pinned = null; } return render(); }
    if (t && t.track === track && t.kind === kind) return;
    t?.el.remove();
    const el = h(`<figure class="tile${kind === 'camera' ? ' cam' : ' scr'}${user ? '' : ' self'}" data-st-user="${esc(user)}"><video autoplay playsinline muted></video><figcaption>${esc(user ? nameOf(user) : nameOf(state.me) + ' (toi)')}</figcaption></figure>`);
    const v = $('video', el);
    v.srcObject = new MediaStream([track]);
    v.play().catch(() => {});
    tiles.set(user, { track, kind, el });
    $('.st-tiles', view).appendChild(el);
    render();
  },
  speaking(user, on) { tiles.get(user)?.el.classList.toggle('speaking', on); },
  clear() { for (const t of tiles.values()) t.el.remove(); tiles.clear(); render(); },
};
view.addEventListener('click', e => {
  const b = e.target.closest('[data-st]')?.dataset.st, tile = e.target.closest('.tile');
  if (b === 'min' || (small && !b)) { small = !small; return render(); }
  if (b === 'full') return document.fullscreenElement ? document.exitFullscreen() : view.requestFullscreen?.().catch(() => {});
  if (b === 'pip') return $('.tile.main video', view)?.requestPictureInPicture?.().catch(() => {});
  if (tile) { pinned = pinned === tile.dataset.stUser ? null : tile.dataset.stUser; render(); }
});
if (!document.pictureInPictureEnabled) $('[data-st="pip"]', view).hidden = true;
