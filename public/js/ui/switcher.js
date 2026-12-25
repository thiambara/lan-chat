// Aller à… (Ctrl/⌘ K) : canaux, personnes, pages, actions, au clavier. En mode « nouveau message » : une ou plusieurs
// personnes, un groupe est créé s'il y en a plusieurs.
import { $, esc, icon, modKey, norm } from '../lib/dom.js';
import { state, bus, dmId, people, nameOf, isOnline, prefOf, unreadOf, groupTitle } from '../core/state.js';
import { go, openConvo } from '../core/router.js';
import { modal } from './layer.js';
import { avatarHtml } from './avatar.js';
import { openGroup } from './details.js';

let current = null;
// Note de pertinence : début du nom > début d'un mot > initiales > lettres dans l'ordre
function score(key, q) {
  if (!q) return 1;
  if (key.startsWith(q)) return 100 - key.length / 100;
  const words = key.split(/[\s\-_.@#]+/);
  if (words.some(w => w.startsWith(q))) return 80 - key.length / 100;
  if (words.map(w => w[0]).join('').startsWith(q)) return 60;
  if (key.includes(q)) return 40;
  let i = 0;
  for (const c of key) if (c === q[i]) i++;
  return i === q.length && q.length > 2 ? 10 : 0;
}
export function openSwitcher({ title = 'Aller à…', peopleOnly = false } = {}) {
  if (current) { current.close(); return; }
  const picked = [];
  const m = modal({
    cls: 'switcher', label: title,
    body: `<div class="sw-input">${icon(peopleOnly ? 'compose' : 'search')}<span class="sw-chips"></span><input placeholder="${esc(peopleOnly ? 'À qui veux-tu écrire ? Une ou plusieurs personnes' : 'Canal, personne, page ou action…')}" autocomplete="off" spellcheck="false" aria-label="${esc(title)}" role="combobox" aria-expanded="true" aria-controls="swList"></div>
      <div class="sw-list" id="swList" role="listbox"></div>
      <div class="sw-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> choisir</span><span><kbd>Entrée</kbd> ${peopleOnly ? 'ajouter' : 'ouvrir'}</span>${peopleOnly ? '<span class="spacer"></span><button type="button" class="btn sm primary" data-go disabled>Écrire</button>' : '<span><kbd>Échap</kbd> fermer</span>'}</div>`,
    onClose: () => { current = null; },
  });
  current = m;
  const input = $('input', m.el), list = $('.sw-list', m.el);
  let sel = 0, items = [];
  const nav = (key, ic, text, run, hint = '') => ({ key: norm(key), html: `<span class="s-ic">${icon(ic)}</span><span>${text}</span>${hint ? `<kbd>${hint}</kbd>` : ''}`, run, rank: -1 });
  const badge = ch => (unreadOf(ch).count ? `<small class="sw-un">${unreadOf(ch).count} non lu${unreadOf(ch).count > 1 ? 's' : ''}</small>` : '');
  const person = u => { const ch = dmId(u.name); return { key: norm(`${nameOf(u.name)} ${u.name} ${u.title || ''}`), name: u.name, ch, html: `${avatarHtml(u.name, { presence: true })}<span>${esc(nameOf(u.name))}${u.title ? ` <small>${esc(u.title)}</small>` : ''}</span>${badge(ch) || (isOnline(u.name) ? '<small>en ligne</small>' : '')}` }; };
  const all = (() => {
    if (peopleOnly) return people().map(person);
    const out = [...state.channels.values()].filter(c => !c.archived || c.members.includes(state.me)).map(c => {
      const member = c.members.includes(state.me), group = c.kind === 'group';
      return { key: norm(group ? `${groupTitle(c)} ${c.members.map(nameOf).join(' ')}` : `${c.name} ${c.topic || ''}`), ch: c.name, member,
        html: `<span class="s-ic">${icon(group ? 'users' : c.archived ? 'archive' : c.private ? 'lock' : 'hash')}</span><span>${esc(group ? groupTitle(c) : c.name)}${c.topic ? ` <small>${esc(c.topic)}</small>` : ''}</span>${badge(c.name) || (member ? '' : '<small>pas membre</small>')}` };
    });
    out.push({ key: norm(`${nameOf(state.me)} ${state.me} toi moi notes perso`), ch: dmId(state.me), html: `${avatarHtml(state.me)}<span>${esc(nameOf(state.me))} <small>toi · notes perso</small></span>` }, ...people().map(person),
      nav('non lus unread', 'inbox', 'Non lus', () => go({ view: 'unreads' })), nav('fils de discussion threads', 'thread', 'Fils de discussion', () => go({ view: 'threads' })),
      nav('activite mentions activity', 'at', 'Activité', () => go({ view: 'activity' })), nav('plus tard enregistres later saved', 'bookmark', 'Plus tard', () => go({ view: 'later' })),
      nav('brouillons envois programmes drafts', 'draft', 'Brouillons et envois', () => go({ view: 'drafts' })), nav('fichiers files images documents', 'clip', 'Fichiers', () => go({ view: 'files' })),
      nav('parcourir canaux browse', 'hash', 'Parcourir les canaux', () => go({ view: 'browse' })), nav('annuaire personnes membres equipe', 'users', 'Annuaire', () => go({ view: 'people' })),
      nav('creer un canal nouveau', 'plus', 'Créer un canal', () => bus.emit('create-channel')), nav('nouveau message groupe ecrire', 'compose', 'Nouveau message', () => bus.emit('new-message')),
      nav('statut definir', 'smile', 'Définir un statut', () => bus.emit('edit-status')), nav('preferences reglages theme sombre notifications', 'settings', 'Préférences', () => bus.emit('preferences')));
    return out;
  })();
  const recency = it => (it.ch ? (unreadOf(it.ch).count && !prefOf(it.ch).muted ? 1e15 : 0) + (state.last[it.ch] || 0) + (prefOf(it.ch).starred ? 0.5 : 0) : -1);
  const render = () => {
    const q = norm(input.value.trim().replace(/^[#@]/, ''));
    items = all.filter(it => !picked.includes(it.name) && (it.ch || q)).map(it => [score(it.key, q), it]).filter(([s]) => s > 0)
      .sort(([a, x], [b, y]) => (q ? b - a : 0) || recency(y) - recency(x)).map(([, it]) => it).slice(0, 60);
    // Rien de tel ici : proposer de chercher dans les messages
    if (q && !peopleOnly) items.push({ html: `<span class="s-ic">${icon('search')}</span><span>Rechercher « ${esc(input.value.trim())} » dans les messages</span>`, run: () => go({ view: 'search', q: input.value.trim() }) });
    sel = Math.min(sel, Math.max(0, items.length - 1));
    list.innerHTML = items.map((it, i) => `<div class="sw-item${i === sel ? ' sel' : ''}" data-i="${i}" role="option" aria-selected="${i === sel}">${it.html}</div>`).join('') || '<div class="pane-empty">Aucun résultat</div>';
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  };
  const chips = () => {
    $('.sw-chips', m.el).innerHTML = picked.map(n => `<button type="button" class="chip on" data-un="${esc(n)}">${esc(nameOf(n))}${icon('x', 'xs')}</button>`).join('');
    const b = $('[data-go]', m.el);
    b.disabled = !picked.length;
    b.textContent = picked.length > 1 ? `Créer le groupe (${picked.length + 1})` : 'Écrire';
    render(); input.focus();
  };
  const pick = it => {
    if (peopleOnly) { picked.push(it.name); input.value = ''; sel = 0; return chips(); }
    m.close();
    if (it.run) it.run(); else openConvo(it.ch);
    $('#app').classList.add('in-convo');
  };
  const write = () => { if (!picked.length) return; m.close(); $('#app').classList.add('in-convo'); openGroup(picked); };
  input.addEventListener('input', () => { sel = 0; render(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, items.length - 1); render(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); render(); }
    if (e.key === 'Backspace' && !input.value && picked.length) { picked.pop(); chips(); }
    if (e.key === 'Tab' && peopleOnly && input.value.trim() && items[sel]) { e.preventDefault(); e.stopPropagation(); return pick(items[sel]); }
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (peopleOnly && picked.length && !input.value.trim()) write(); else if (items[sel]) pick(items[sel]); }
  });
  m.el.addEventListener('click', e => {
    const un = e.target.closest('[data-un]');
    if (un) { picked.splice(picked.indexOf(un.dataset.un), 1); return chips(); }
    if (e.target.closest('[data-go]')) return write();
    const it = e.target.closest('[data-i]');
    if (it) pick(items[it.dataset.i]);
  });
  list.addEventListener('mousemove', e => { const it = e.target.closest('[data-i]'); if (it && Number(it.dataset.i) !== sel) { sel = Number(it.dataset.i); list.querySelectorAll('.sw-item').forEach((x, i) => x.classList.toggle('sel', i === sel)); } });
  render();
  input.focus();
}
bus.on('new-message', () => openSwitcher({ title: 'Nouveau message', peopleOnly: true }));
export const jumpHint = modKey === '⌘' ? '⌘K' : 'Ctrl K';
