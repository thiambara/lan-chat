// Petits outils DOM, partagés par tous les modules.
export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Icône du sprite SVG d'index.html (aria-hidden : le bouton porte son propre libellé)
export const icon = (id, cls = '') => `<svg class="ic${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${id}"/></svg>`;

// Crée un élément depuis du HTML (un seul nœud racine)
export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
// Délégation : on(root, 'click', '[data-act]', (e, el) => …)
export function on(root, type, selector, fn, opts) {
  root.addEventListener(type, e => {
    const el = e.target.closest?.(selector);
    if (el && root.contains(el)) fn(e, el);
  }, opts);
}
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? '⌘' : 'Ctrl';
export const desktop = () => matchMedia('(min-width: 861px)').matches;
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { // http:// sur IP : API du presse-papiers indisponible, on passe par un textarea
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
}
// Hauteur automatique d'un textarea
export function autosize(ta, max = 0) {
  ta.style.height = 'auto';
  ta.style.height = (max ? Math.min(ta.scrollHeight, max) : ta.scrollHeight) + 'px';
}

// Met à jour `el` pour qu'il ressemble à `html` en ne touchant qu'à ce qui change : les éléments inchangés restent
// en place (un clic en cours, le focus, le survol, une image déjà chargée ou une vidéo en lecture ne sont pas perdus).
// Un élément qui porte `data-keep` n'est jamais retouché tant que cette valeur reste la même.
export function morph(el, html) {
  const next = document.createElement(el.tagName);
  next.innerHTML = html;
  syncChildren(el, next);
}
const keyOf = n => n.dataset?.keep || n.dataset?.key || n.dataset?.ch || '';
const same = (x, y) => x.nodeType === y.nodeType && x.nodeName === y.nodeName && keyOf(x) === keyOf(y);
export function syncNode(n, m) {
  if (n.isEqualNode(m)) return;
  if (n.nodeType !== 1) { n.nodeValue = m.nodeValue; return; }
  if (n.dataset.keep) return;
  for (const at of [...n.attributes]) if (!m.hasAttribute(at.name)) n.removeAttribute(at.name);
  for (const at of [...m.attributes]) if (n.getAttribute(at.name) !== at.value) n.setAttribute(at.name, at.value);
  syncChildren(n, m);
}
export function syncChildren(from, to) {
  const a = [...from.childNodes], b = [...to.childNodes];
  let s = 0, ea = a.length, eb = b.length;
  while (s < ea && s < eb && same(a[s], b[s])) { syncNode(a[s], b[s]); s++; }
  while (ea > s && eb > s && same(a[ea - 1], b[eb - 1])) syncNode(a[--ea], b[--eb]);
  const ref = a[ea] || null, old = new Map();
  for (let i = s; i < ea; i++) { const k = keyOf(a[i]); if (k) old.set(k, a[i]); }
  for (let i = s; i < eb; i++) {
    const n = old.get(keyOf(b[i]));
    if (n && same(n, b[i])) { old.delete(keyOf(b[i])); syncNode(n, b[i]); a[a.indexOf(n)] = null; from.insertBefore(n, ref); }
    else from.insertBefore(b[i], ref);
  }
  for (let i = s; i < ea; i++) a[i]?.remove();
}
// Regroupe les appels rapprochés en un seul (le dernier état gagne). Fonctionne aussi dans un onglet en arrière-plan.
export function batched(fn, ms = 16) {
  let t = null;
  const run = () => { t = null; fn(); };
  const call = () => { t = t || setTimeout(run, ms); };
  call.now = () => { clearTimeout(t); run(); };
  return call;
}
export const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Appui long au doigt. Le clic et le menu natif qui suivent sont avalés : sinon le bouton sous le doigt partirait aussi.
export function longPress(root, selector, run, ms = 450) {
  let timer, from, fired = 0;
  const stop = () => clearTimeout(timer);
  root.addEventListener('touchstart', e => {
    stop();
    const el = e.touches.length === 1 && e.target.closest(selector);
    if (!el) return;
    const { clientX: x, clientY: y } = e.touches[0], target = e.target;
    from = { x, y };
    timer = setTimeout(() => { if (run(el, { x, y }, target) !== false) { fired = Date.now(); navigator.vibrate?.(10); } }, ms);
  }, { passive: true });
  root.addEventListener('touchmove', e => { const t = e.touches[0]; if (from && Math.hypot(t.clientX - from.x, t.clientY - from.y) > 10) stop(); }, { passive: true });
  root.addEventListener('touchcancel', stop, { passive: true });
  root.addEventListener('touchend', e => { stop(); if (fired && Date.now() - fired < 5000 && e.cancelable) e.preventDefault(); if (fired) fired = Date.now(); setTimeout(() => { fired = 0; }, 400); });
  root.addEventListener('contextmenu', e => { if (fired) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
}
