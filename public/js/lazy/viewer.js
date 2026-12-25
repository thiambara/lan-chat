// Visionneuse : images (zoom, déplacement, suivante / précédente), vidéos et textes. Les PDF s'ouvrent dans un onglet.
import { $, esc, icon, h } from '../lib/dom.js';
import { highlight, renderText } from '../lib/markdown.js';
import { fmtSize, fmtFull } from '../lib/format.js';
import { nameOf } from '../core/state.js';
import { fileUrl, fileBlob } from '../core/keys.js';
import { openConvo } from '../core/router.js';
import { kindOf, extOf } from '../ui/messages.js';
import { download } from '../ui/actions.js';
import { toast } from '../ui/layer.js';

let current = null;
export async function openViewer(items, index = 0) {
  current?.close();
  if (kindOf(items[index].f) === 'pdf') {
    const tab = open('', '_blank'); // ouvert tout de suite : sinon le navigateur le bloque
    try { const url = await fileUrl(items[index].m.channel, items[index].f); if (tab) tab.location = url; else download(items[index].m.channel, items[index].f); }
    catch (e) { tab?.close(); toast(e.message); }
    return;
  }
  const el = h(`<div class="viewer" role="dialog" aria-modal="true" aria-label="Visionneuse">
    <header><div class="v-info"><b></b><small></small></div><span class="v-count"></span>
      <button type="button" class="icon-btn" data-v="goto" title="Voir le message" aria-label="Voir le message">${icon('forward')}</button>
      <button type="button" class="icon-btn" data-v="save" title="Télécharger" aria-label="Télécharger">${icon('download')}</button>
      <button type="button" class="icon-btn" data-v="close" title="Fermer (Échap)" aria-label="Fermer">${icon('x')}</button></header>
    <button type="button" class="v-nav prev" data-v="prev" aria-label="Image précédente">${icon('chev-right')}</button>
    <div class="v-stage"></div>
    <button type="button" class="v-nav next" data-v="next" aria-label="Image suivante">${icon('chev-right')}</button></div>`);
  const stage = $('.v-stage', el), back = document.activeElement;
  let i = index, zoom = 1, x = 0, y = 0, img = null;
  const apply = () => { if (img) { img.style.transform = `translate(${x}px,${y}px) scale(${zoom})`; stage.classList.toggle('zoomed', zoom > 1); } };
  const setZoom = (z, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) => {
    const n = Math.min(8, Math.max(1, z)), r = stage.getBoundingClientRect();
    const px = cx - r.width / 2, py = cy - r.height / 2;
    x = n === 1 ? 0 : px - (px - x) * n / zoom; y = n === 1 ? 0 : py - (py - y) * n / zoom;
    zoom = n; apply();
  };
  async function show(n) {
    i = (n + items.length) % items.length;
    const { m, f } = items[i];
    zoom = 1; x = y = 0; img = null;
    $('.v-info b', el).textContent = f.name || 'fichier';
    $('.v-info small', el).textContent = `${nameOf(m.user)} · ${fmtFull(m.ts)} · ${fmtSize(f.size || 0)}`;
    $('.v-count', el).textContent = items.length > 1 ? `${i + 1} / ${items.length}` : '';
    el.querySelectorAll('.v-nav').forEach(b => { b.hidden = items.length < 2; });
    stage.className = 'v-stage';
    stage.innerHTML = '<span class="spin"></span>';
    const at = i;
    try {
      if (kindOf(f) === 'text') {
        const text = await (await fileBlob(m.channel, f)).text();
        if (at !== i || !el.isConnected) return;
        const ext = extOf(f.name), cut = text.slice(0, 200000);
        stage.classList.add('doc');
        stage.innerHTML = ext === 'md' ? `<div class="v-doc body">${renderText(cut)}</div>`
          : `<pre class="v-doc"><code translate="no">${cut.length > 60000 ? esc(cut) : highlight(cut, ext)}</code></pre>`;
        if (text.length > cut.length) stage.firstChild.append(h('<p class="muted">Aperçu limité au début du fichier.</p>'));
        return;
      }
      const url = await fileUrl(m.channel, f);
      const next = Object.assign(new Image(), { src: url, alt: f.name || '', draggable: false });
      await next.decode().catch(() => {});
      if (at !== i || !el.isConnected) return;
      stage.replaceChildren(img = next);
      if (items.length > 1) fileUrl(items[(i + 1) % items.length].m.channel, items[(i + 1) % items.length].f).catch(() => {}); // la suivante est prête
    } catch (e) { if (at === i) stage.innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
  }
  const close = () => { el.remove(); document.removeEventListener('keydown', onKey, true); current = null; back?.focus?.({ preventScroll: true }); };
  const onKey = e => {
    const act = { Escape: close, ArrowLeft: () => items.length > 1 && show(i - 1), ArrowRight: () => items.length > 1 && show(i + 1), '+': () => setZoom(zoom * 1.5), '=': () => setZoom(zoom * 1.5), '-': () => setZoom(zoom / 1.5), 0: () => setZoom(1) }[e.key];
    if (act) { e.preventDefault(); e.stopPropagation(); act(); }
  };
  document.addEventListener('keydown', onKey, true);
  el.addEventListener('click', e => {
    const a = e.target.closest('[data-v]')?.dataset.v;
    if (a === 'close') close();
    if (a === 'prev') show(i - 1);
    if (a === 'next') show(i + 1);
    if (a === 'save') download(items[i].m.channel, items[i].f);
    if (a === 'goto') { const { m } = items[i]; close(); openConvo(m.channel, m.parent && !m.broadcast ? m.parent : m.id); }
    if (!a && e.target === stage && !moved) close();
  });
  stage.addEventListener('wheel', e => { if (!img) return; e.preventDefault(); const r = stage.getBoundingClientRect(); setZoom(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  stage.addEventListener('dblclick', e => { if (!img) return; const r = stage.getBoundingClientRect(); setZoom(zoom > 1 ? 1 : 2.5, e.clientX - r.left, e.clientY - r.top); });
  // Glisser : déplacer l'image agrandie, ou passer à la suivante (téléphone) ; pincer : zoomer
  const pts = new Map();
  let start = null, moved = false;
  stage.addEventListener('pointerdown', e => {
    if (!img) return;
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, e); moved = false;
    const [a, b] = [...pts.values()];
    start = { x, y, zoom, cx: e.clientX, cy: e.clientY, dist: b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0 };
  });
  stage.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId) || !start) return;
    pts.set(e.pointerId, e);
    const [a, b] = [...pts.values()];
    if (Math.hypot(e.clientX - start.cx, e.clientY - start.cy) > 6) moved = true;
    if (b && start.dist) { zoom = Math.min(8, Math.max(1, start.zoom * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / start.dist)); apply(); }
    else if (zoom > 1) { x = start.x + e.clientX - start.cx; y = start.y + e.clientY - start.cy; apply(); }
    else if (e.pointerType === 'touch') img.style.transform = `translateX(${e.clientX - start.cx}px)`;
  });
  for (const type of ['pointerup', 'pointercancel']) stage.addEventListener(type, e => {
    if (!pts.delete(e.pointerId) || !start) return;
    const dx = e.clientX - start.cx, dy = e.clientY - start.cy;
    if (zoom === 1 && e.pointerType === 'touch') {
      if (Math.abs(dy) > 110 && Math.abs(dy) > Math.abs(dx)) return close();
      if (Math.abs(dx) > 70 && items.length > 1) show(i + (dx < 0 ? 1 : -1)); else apply();
    }
    if (!pts.size) start = null;
  });
  document.body.appendChild(el);
  current = { close };
  $('[data-v="close"]', el).focus();
  show(i);
}
