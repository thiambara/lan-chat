// Sélecteur d'emoji : catégories, recherche en français, récents, et emojis de l'équipe.
import { $, h, esc, icon, norm } from '../lib/dom.js';
import { store } from '../lib/store.js';
import { EMOJIS, EMOJI_CATS } from '../lib/emoji-data.js';
import { emojiHtml } from '../lib/markdown.js';
import { state, bus } from '../core/state.js';
import { place } from './layer.js';

const known = ch => !/^:.+:$/.test(ch) || state.emojis.has(ch.slice(1, -1));
export const recents = () => store.json('recent-emoji', []).filter(known);
export const recentEmoji = (n, fallback) => [...new Set([...recents(), ...fallback])].slice(0, n);
export function addRecent(ch) { store.setJson('recent-emoji', [ch, ...recents().filter(x => x !== ch)].slice(0, 27)); }

let el = null, cb = null, anchorMsg = null;
export function closePicker() {
  if (!el) return;
  el._io?.disconnect();
  el.remove(); el = null; cb = null;
  anchorMsg?.classList.remove('menu-open'); anchorMsg = null;
}
export const pickerOpen = () => !!el;

const btn = (e, kw = '') => `<button type="button" data-e="${esc(e)}" data-kw="${esc(kw)}" aria-label="${esc(kw || e)}">${emojiHtml(e)}</button>`;
let sections = null, cache = ''; // le HTML des emojis standard ne change jamais
function catalogue() {
  if (!cache) {
    const by = new Map(EMOJI_CATS.map(([cat]) => [cat, []]));
    for (const e of EMOJIS) by.get(e.cat).push(btn(e.ch, e.kw[0]));
    cache = EMOJI_CATS.map(([cat], i) => `<section data-cat="${i}"><div class="pk-cat">${esc(cat)}</div><div class="pk-grid">${by.get(cat).join('')}</div></section>`).join('');
  }
  return cache;
}
export function openPicker(anchor, onPick) {
  if (el) { const same = el._anchor === anchor; closePicker(); if (same) return; }
  cb = onPick;
  const custom = [...state.emojis.keys()].sort();
  el = h(`<div class="picker" role="dialog" aria-label="Choisir un emoji">
    <nav class="pk-tabs">${[['rec', '🕘', 'Récents'], ...(custom.length ? [['team', '⭐', 'Équipe']] : []), ...EMOJI_CATS.map(([cat, ic], i) => [i, ic, cat])].map(([id, ic, t]) => `<button type="button" data-tab="${id}" title="${esc(t)}" aria-label="${esc(t)}">${ic}</button>`).join('')}</nav>
    <div class="pk-search">${icon('search', 'sm')}<input type="search" placeholder="Rechercher : merci, feu, bug…" aria-label="Rechercher un emoji" autocomplete="off" spellcheck="false"></div>
    <div class="pk-body"></div><div class="pk-foot"><b></b><span>Choisis un emoji</span><button type="button" class="link-btn" data-manage>Ajouter un emoji</button></div></div>`);
  el._anchor = anchor;
  $('#layer').appendChild(el);
  const input = $('input', el), body = $('.pk-body', el);
  const render = q => {
    q = norm(q.trim());
    if (q) {
      const found = [...custom.filter(n => norm(n).includes(q)).map(n => btn(`:${n}:`, n)), ...EMOJIS.filter(e => e.kw.some(k => norm(k).includes(q))).map(e => btn(e.ch, e.kw[0]))];
      body.innerHTML = found.length ? `<div class="pk-grid">${found.join('')}</div>` : '<div class="pk-cat">Aucun emoji pour cette recherche</div>';
      return;
    }
    const rec = recents();
    body.innerHTML = `<section data-cat="rec">${rec.length ? `<div class="pk-cat">Récents</div><div class="pk-grid">${rec.map(e => btn(e, e.startsWith(':') ? e.slice(1, -1) : EMOJIS.find(x => x.ch === e)?.kw[0])).join('')}</div>` : ''}</section>`
      + (custom.length ? `<section data-cat="team"><div class="pk-cat">Équipe</div><div class="pk-grid">${custom.map(n => btn(`:${n}:`, n)).join('')}</div></section>` : '') + catalogue();
    el._io?.disconnect();
    el._io = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) el?.querySelectorAll('[data-tab]').forEach(t => t.classList.toggle('on', t.dataset.tab === e.target.dataset.cat)); }, { root: body, rootMargin: '0px 0px -85% 0px' });
    sections = body.querySelectorAll('section');
    sections.forEach(s => el._io.observe(s));
  };
  render('');
  input.addEventListener('input', () => render(input.value));
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); $('.pk-grid button', el)?.click(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); $('.pk-grid button', el)?.focus(); }
  });
  body.addEventListener('keydown', e => {
    const all = [...body.querySelectorAll('.pk-grid button')], i = all.indexOf(document.activeElement), per = 9;
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + per, ArrowUp: i - per }[e.key];
    if (to === undefined || i < 0) return;
    e.preventDefault();
    if (to < 0) input.focus(); else all[to]?.focus();
  });
  el.addEventListener('click', e => {
    const tab = e.target.closest('[data-tab]');
    if (tab) { input.value = ''; render(''); return body.querySelector(`[data-cat="${tab.dataset.tab}"]`)?.scrollIntoView({ block: 'start' }); }
    if (e.target.closest('[data-manage]')) { closePicker(); return bus.emit('manage-emoji'); }
    const b = e.target.closest('button[data-e]');
    if (!b) return;
    addRecent(b.dataset.e);
    const fn = cb; closePicker(); fn?.(b.dataset.e);
  });
  const hint = e => {
    const b = e.target.closest('button[data-e]');
    if (b) { $('.pk-foot b', el).innerHTML = emojiHtml(b.dataset.e); $('.pk-foot span', el).textContent = b.dataset.kw ? `:${b.dataset.kw}:` : ''; }
  };
  body.addEventListener('mouseover', hint); body.addEventListener('focusin', hint);
  place(el, anchor, { align: 'end', side: 'top' });
  anchorMsg = anchor.closest?.('.msg');
  anchorMsg?.classList.add('menu-open');
  if (matchMedia('(pointer: fine)').matches) input.focus();
}
document.addEventListener('mousedown', e => { if (el && !el.contains(e.target) && !el._anchor?.contains?.(e.target)) closePicker(); }, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && el) { e.stopPropagation(); e.preventDefault(); const a = el._anchor; closePicker(); a?.focus?.(); } }, true);
