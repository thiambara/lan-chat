// Barre latérale : vues transverses, favoris, sections personnelles, canaux, messages directs et groupes.
import { $, esc, icon, on, copyText, morph, batched } from '../lib/dom.js';
import { store } from '../lib/store.js';
import { emojiHtml } from '../lib/markdown.js';
import { state, bus, isDm, isGroup, isDirect, isSelf, dmId, dmOther, nameOf, statusOf, prefOf, people, label, unreadOf, groupTitle, isOnline } from '../core/state.js';
import { post } from '../core/api.js';
import { hrefOf, linkToMessage } from '../core/router.js';
import { menu, toast, promptBox } from './layer.js';
import { weave } from './weave.js';
import { avatarHtml } from './avatar.js';
import { drafts } from './composer.js';

const nav = $('#sideNav');
const collapsed = new Set(store.json('collapsed', []));
// Pastille : nombre de messages pour une conversation privée, de mentions pour un canal
export const badgeOf = ch => (prefOf(ch).muted && !isDirect(ch) ? unreadOf(ch).mentions : isDirect(ch) ? (prefOf(ch).muted ? 0 : unreadOf(ch).count) : unreadOf(ch).mentions);
const active = r => (state.route.view === 'channel' ? state.route.ch === r.ch && r.view === 'channel' : state.route.view === r.view);

function item(r, inner, { ch, unread = false, badge = 0, cls = '' } = {}) {
  const pref = ch ? prefOf(ch) : {}, on = active(r);
  return `<a class="s-item${on ? ' active' : ''}${unread ? ' unread' : ''}${pref.muted ? ' muted' : ''}${cls ? ' ' + cls : ''}" href="${hrefOf(r)}" data-key="${esc(ch || r.view)}"${ch ? ` data-ch="${esc(ch)}"` : ''}${on ? ' aria-current="page"' : ''}>${inner}${badge ? `<span class="badge" aria-label="${badge} non lu${badge > 1 ? 's' : ''}">${badge > 99 ? '99+' : badge}</span>` : ''}</a>`;
}
function convoItem(ch) {
  const u = unreadOf(ch), muted = prefOf(ch).muted, live = state.rooms[ch], draft = drafts.has(ch) && !active({ view: 'channel', ch });
  const extra = `${draft ? `<span class="s-draft" title="Brouillon">${icon('edit', 'xs')}</span>` : ''}${live ? `<span class="s-live" title="Appel en cours">${icon('headphones', 'sm')}</span>` : ''}`;
  let inner, cls = '';
  if (isDm(ch)) {
    const name = dmOther(ch), st = statusOf(name), self = isSelf(ch);
    inner = `<span class="s-ic">${avatarHtml(name, { presence: !self })}</span><span class="s-name">${esc(nameOf(name))}${self ? ' <small>toi</small>' : ''}</span>${st?.emoji ? `<span class="s-emoji" title="${esc(st.text || '')}">${emojiHtml(st.emoji)}</span>` : ''}${extra}`;
  } else {
    const c = state.channels.get(ch);
    cls = c.archived ? 'archived' : '';
    inner = c.kind === 'group' ? `<span class="s-ic"><span class="s-num">${c.members.length - 1}</span></span><span class="s-name">${esc(groupTitle(c))}</span>${extra}`
      : `<span class="s-ic">${icon(c.private ? 'lock' : 'hash')}</span><span class="s-name">${esc(ch)}</span>${extra}`;
  }
  return item({ view: 'channel', ch }, inner, { ch, unread: u.count > 0 && !muted, badge: badgeOf(ch), cls });
}
function section(id, title, body, add) {
  const open = !collapsed.has(id);
  return `<div class="s-sec${open ? '' : ' collapsed'}" data-key="sec-${esc(id)}" data-sec="${esc(id)}">
    <div class="s-sec-head"><button type="button" class="s-sec-toggle" aria-expanded="${open}">${icon('chev-down')}<span>${esc(title)}</span></button>
    ${add ? `<button type="button" class="s-sec-add" data-add="${esc(id)}" aria-label="${esc(add)}" title="${esc(add)}">${icon(id.startsWith('u:') ? 'more' : 'plus')}</button>` : ''}</div>${body}</div>`;
}
const byLast = (a, b) => (state.last[b] || 0) - (state.last[a] || 0);
export const sectionsOf = () => [...new Set(Object.values(state.prefs).map(p => p.section).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));

function draw() {
  if (!state.me) return;
  const unreads = Object.entries(state.unread).filter(([ch, u]) => u.count && !prefOf(ch).muted).length;
  const mentions = Object.entries(state.unread).filter(([ch]) => !isDm(ch)).reduce((n, [ch, u]) => n + (isGroup(ch) ? 0 : u.mentions), 0);
  const draftCount = Object.keys(drafts.all()).length + state.scheduledCount;
  const count = n => (n ? `<small class="s-count">${n}</small>` : '');
  const views = [
    item({ view: 'unreads' }, `<span class="s-ic">${icon('inbox')}</span><span class="s-name">Non lus</span>${count(unreads)}`, { unread: unreads > 0 }),
    item({ view: 'threads' }, `<span class="s-ic">${icon('thread')}</span><span class="s-name">Fils</span>`, { unread: state.threadUnread.size > 0, badge: state.threadUnread.size }),
    item({ view: 'activity' }, `<span class="s-ic">${icon('at')}</span><span class="s-name">Activité</span>`, { unread: mentions > 0, badge: mentions }),
    item({ view: 'later' }, `<span class="s-ic">${icon('bookmark')}</span><span class="s-name">Plus tard</span>${count(state.saved.size)}`),
    item({ view: 'drafts' }, `<span class="s-ic">${icon('draft')}</span><span class="s-name">Brouillons et envois</span>${count(draftCount)}`),
    item({ view: 'files' }, `<span class="s-ic">${icon('clip')}</span><span class="s-name">Fichiers</span>`),
  ].join('');

  const shownGone = ch => unreadOf(ch).count || (state.route.view === 'channel' && state.route.ch === ch);
  const mine = [...state.channels.values()].filter(c => c.members.includes(state.me) && (!c.archived || shownGone(c.name)) && (!prefOf(c.name).hidden || shownGone(c.name)));
  const everyone = people();
  // Messages directs : ceux qui ont déjà une histoire, du plus récent au plus ancien ; puis quelques collègues à qui écrire
  const talked = everyone.map(u => dmId(u.name)).filter(ch => (state.last[ch] || state.dms.has(ch) || prefOf(ch).starred) && (!prefOf(ch).hidden || shownGone(ch)));
  const groups = mine.filter(c => c.kind === 'group').map(c => c.name);
  const others = everyone.map(u => dmId(u.name)).filter(ch => !talked.includes(ch) && !prefOf(ch).hidden).sort((a, b) => isOnline(dmOther(b)) - isOnline(dmOther(a)));
  const dms = [...talked, ...groups].sort(byLast), self = dmId(state.me);
  const all = [...mine.filter(c => c.kind !== 'group').map(c => c.name).sort((a, b) => a.localeCompare(b, 'fr')), self, ...dms];
  const place = ch => (prefOf(ch).starred ? '*' : prefOf(ch).section || '');
  const of = p => all.filter(ch => place(ch) === p).map(convoItem).join('');
  const starred = of('*');
  const rest = all.filter(ch => !place(ch)), fill = others.slice(0, Math.max(0, 10 - rest.filter(isDirect).length));

  morph(nav, `<div class="s-nav-group" data-key="views">${views}</div>
    ${starred ? section('starred', 'Favoris', starred) : ''}
    ${sectionsOf().map(s => section('u:' + s, s, of(s), 'Options de la section')).join('')}
    ${section('channels', 'Canaux', rest.filter(ch => !isDirect(ch)).map(convoItem).join('') + item({ view: 'browse' }, `<span class="s-ic">${icon('plus')}</span><span class="s-name s-more">Parcourir les canaux</span>`), 'Créer un canal')}
    ${section('dms', 'Messages directs', [...rest.filter(isDirect), ...fill].map(convoItem).join('') + (everyone.length ? item({ view: 'people' }, `<span class="s-ic">${icon('users')}</span><span class="s-name s-more">Annuaire</span>`) : `<p class="s-hint">Personne d’autre pour l’instant. Invite tes collègues depuis le menu ${esc(state.workspace.name)}.</p>`), 'Nouveau message')}`);

  renderMe();
  const total = Object.keys(state.unread).reduce((n, ch) => n + badgeOf(ch), 0) + state.threadUnread.size;
  document.title = `${total ? `(${total}) ` : ''}${state.route.view === 'channel' ? label(state.route.ch) + ' · ' : ''}${state.workspace.name}`;
  if (total !== badgeShown) { badgeShown = total; (total ? navigator.setAppBadge?.(total) : navigator.clearAppBadge?.())?.catch?.(() => {}); }
}
let badgeShown = -1;
export const renderSidebar = batched(draw);
export function renderMe() {
  const st = statusOf(state.me), u = state.users.get(state.me), dnd = (u?.dndUntil || 0) > Date.now();
  const html = `${avatarHtml(state.me, { presence: true })}<span class="me-text"><b>${esc(nameOf(state.me))}</b>
    <span>${st ? `${emojiHtml(st.emoji || '')} ${esc(st.text || '')}` : dnd ? 'Notifications en pause' : u?.away ? 'Absent' : 'En ligne'}</span></span>${icon('settings', 'sm')}`;
  const b = $('#meBtn');
  if (b._html !== html) { b._html = html; b.innerHTML = html; b.setAttribute('aria-label', `Ton profil et tes préférences : ${nameOf(state.me)}`); }
  if ($('#wsName').textContent !== state.workspace.name || !$('#wsMark').firstChild) { $('#wsName').textContent = state.workspace.name; $('#wsMark').innerHTML = weave(state.workspace.name, { cell: 2.5 }); }
}

// ---------- Interactions ----------
on(nav, 'click', '.s-sec-toggle', (e, b) => {
  const id = b.closest('.s-sec').dataset.sec;
  collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id);
  store.setJson('collapsed', [...collapsed]);
  renderSidebar();
});
on(nav, 'click', '.s-sec-add', (e, b) => {
  e.stopPropagation();
  const id = b.dataset.add;
  if (id === 'channels') return menu(b, [
    { label: 'Créer un canal', icon: 'plus', run: () => bus.emit('create-channel') },
    { label: 'Parcourir les canaux', icon: 'hash', run: () => { location.hash = '#/browse'; } },
  ]);
  if (id === 'dms') return bus.emit('new-message');
  const name = id.slice(2), inside = () => Object.keys(state.prefs).filter(ch => state.prefs[ch].section === name);
  menu(b, [
    { label: 'Renommer la section', icon: 'edit', run: async () => { const n = await promptBox({ title: 'Renommer la section', value: name, max: 30 }); if (n && n !== name) for (const ch of inside()) setPref(ch, { section: n }); } },
    { label: 'Supprimer la section', icon: 'trash', danger: true, run: () => { for (const ch of inside()) setPref(ch, { section: '' }); } },
  ]);
});
on(nav, 'click', '.s-item', () => $('#app').classList.add('in-convo'));
on(nav, 'contextmenu', '.s-item[data-ch]', (e, a) => { e.preventDefault(); convoMenu({ x: e.clientX, y: e.clientY }, a.dataset.ch); });
// Appui long (téléphone)
let press;
nav.addEventListener('touchstart', e => {
  const a = e.target.closest('.s-item[data-ch]');
  if (a) press = setTimeout(() => { navigator.vibrate?.(10); const t = e.touches[0]; convoMenu({ x: t.clientX, y: t.clientY }, a.dataset.ch); }, 500);
}, { passive: true });
for (const t of ['touchend', 'touchmove', 'touchcancel']) nav.addEventListener(t, () => clearTimeout(press), { passive: true });

export async function setPref(ch, patch) {
  state.prefs[ch] = { ...prefOf(ch), ...patch };
  bus.emit('prefs');
  try { await post('/api/prefs', { channel: ch, ...patch }); } catch (e) { toast(e.message); }
}
export async function markConvoRead(ch) {
  state.unread[ch] = { count: 0, mentions: 0 };
  bus.emit('unread');
  await post('/api/read', { key: ch, latest: true }).catch(() => {});
}
export const sectionMenu = ch => [
  ...sectionsOf().map(s => ({ label: s, icon: prefOf(ch).section === s ? 'check' : 'list', run: () => setPref(ch, { section: prefOf(ch).section === s ? '' : s, starred: false }) })),
  { label: 'Nouvelle section…', icon: 'plus', run: async () => { const s = await promptBox({ title: 'Nouvelle section', sub: 'Range tes conversations par projet, par équipe, par client… Les sections ne sont visibles que par toi.', placeholder: 'Projet site web', max: 30, ok: 'Créer', required: true }); if (s) setPref(ch, { section: s, starred: false }); } },
  prefOf(ch).section ? { label: 'Retirer de la section', icon: 'x', run: () => setPref(ch, { section: '' }) } : null,
];

// Menu d'une conversation : favori, section, sourdine, marquer lu, quitter / fermer
export function convoMenu(anchor, ch) {
  const pref = prefOf(ch), c = state.channels.get(ch);
  menu(anchor, [
    unreadOf(ch).count ? { label: 'Marquer comme lu', icon: 'check', run: () => markConvoRead(ch) } : null,
    { label: pref.starred ? 'Retirer des favoris' : 'Ajouter aux favoris', icon: pref.starred ? 'star-on' : 'star', run: () => setPref(ch, { starred: !pref.starred }) },
    { label: 'Ranger dans…', icon: 'list', sub: () => sectionMenu(ch) },
    { label: pref.muted ? 'Réactiver les notifications' : 'Mettre en sourdine', icon: pref.muted ? 'bell' : 'bell-off', run: () => setPref(ch, { muted: !pref.muted }) },
    { label: 'Copier le lien', icon: 'link', run: () => { copyText(linkToMessage(ch)); toast('Lien copié'); } },
    { label: 'Détails', icon: 'info', run: () => bus.emit('open-details', ch) },
    '-',
    isDirect(ch) && !isSelf(ch) ? { label: 'Masquer la conversation', icon: 'eye-off', run: () => setPref(ch, { hidden: true }) } : null,
    c && ch !== 'general' ? { label: `Quitter ${c.kind === 'group' ? 'le groupe' : '#' + ch}`, icon: 'door', danger: true, run: () => bus.emit('leave-channel', ch) } : null,
  ]);
}
bus.on('message read delete unread prefs users channels presence rooms saved scheduled drafts hello thread route workspace emojis', renderSidebar);
