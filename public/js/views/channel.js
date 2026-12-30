// Vue d'une conversation (canal, groupe ou message direct) : en-tête, bandeaux, historique, zone de saisie.
import { $, $$, esc, icon, h, desktop, batched } from '../lib/dom.js';
import { fmtOn, fmtTime, plural } from '../lib/format.js';
import { emojiHtml } from '../lib/markdown.js';
import { E2E } from '../lib/e2e.js';
import { state, bus, isDm, isGroup, isDirect, isSelf, dmOther, dmId, channel, isMember, nameOf, statusOf, label, user, presenceOf, groupTitle, retentionOf } from '../core/state.js';
import { api, post } from '../core/api.js';
import { decryptAll, ensureChannelKey, hasKey } from '../core/keys.js';
import { pendingIn } from '../core/outbox.js';
import { withLate, mergeInto } from '../core/late.js';
import { Offline } from '../core/offline.js';
import { isLooking } from '../core/presence.js';
import { go } from '../core/router.js';
import { MsgList } from '../ui/msglist.js';
import { makeComposer, typingHtml } from '../ui/composer.js';
import { weave } from '../ui/weave.js';
import { avatarHtml } from '../ui/avatar.js';
import { openProfile } from '../ui/profile.js';
import { openDetails, editTopic, durationLabel } from '../ui/details.js';
import { paneIs, closePane } from '../ui/pane.js';
import { toast, dropToasts } from '../ui/layer.js';
import { setupDrop } from '../ui/drop.js';
import { Huddle } from '../rtc/huddle.js';

const box = $('#msgs');
const list = new MsgList(box, { onStick: s => { if (s) { setPill(0); markRead(); } } });
const MAX_LOADED = 400;   // au-delà, l'autre bout de l'historique est retiré de l'écran (et rechargé si on y revient)
let readMark = null;      // dernier id lu à l'ouverture (pour la ligne « Nouveaux »)
let away = 0;             // messages arrivés pendant qu'on lisait plus haut
let loading = null;
export const visibleConvo = ch => state.route.view === 'channel' && state.route.ch === ch;
const here = () => state.cache[state.route.ch];

export const mainComposer = makeComposer($('#mainComposer'), {
  target: () => ({ channel: state.route.ch, parent: null }),
  lastOwn: () => (here()?.messages || []).filter(m => m.user === state.me && !m.call && !m.poll).at(-1),
  scope: '#msgs',
});
const canWrite = ch => isDm(ch) ? !user(dmOther(ch)).deactivated : (channel(ch) && !channel(ch).archived);
setupDrop($('#main'), () => (state.route.view === 'channel' && canWrite(state.route.ch) ? mainComposer : null), () => state.route.view === 'channel', 'Déposer pour joindre');

// ---------- En-tête ----------
// Redessiné par morceaux : la recherche en cours de frappe et les menus ouverts ne sont pas perturbés
export const topShell = (title, { q = '', tools = '' } = {}) => {
  const top = $('#top');
  if (!$('.searchbox', top)) {
    top.innerHTML = `<button type="button" class="icon-btn top-back" data-top="back" aria-label="Retour">${icon('back')}</button><div class="top-title"></div><span class="top-spacer"></span><div class="top-tools"></div>
      <label class="searchbox">${icon('search', 'sm')}<input type="search" data-search placeholder="Rechercher" aria-label="Rechercher dans les messages" enterkeyhint="search" autocomplete="off"><kbd>/</kbd></label>`;
  }
  const set = (el, html) => { if (el._html !== html) { el._html = html; el.innerHTML = html; } };
  set($('.top-title', top), title);
  set($('.top-tools', top), tools);
  const input = $('[data-search]', top);
  if (document.activeElement !== input && input.value !== q) input.value = q;
};
export function renderTop() {
  if (state.route.view !== 'channel') return;
  const ch = state.route.ch, c = channel(ch);
  let title, topic = '', tools = '';
  const tool = (act, ic, text, cls = '') => `<button type="button" class="icon-btn${cls}" data-top="${act}" title="${esc(text)}" aria-label="${esc(text)}">${icon(ic)}</button>`;
  const ttl = retentionOf(ch) ? `<button type="button" class="chip" data-top="details" title="Les messages disparaissent après ${durationLabel(retentionOf(ch))}">${icon('timer', 'xs')}${durationLabel(retentionOf(ch))}</button>` : '';
  if (isDm(ch)) {
    const other = dmOther(ch), st = statusOf(other), u = user(other);
    title = `<button type="button" class="top-name" data-top="${isSelf(ch) ? 'details' : 'profile'}">${avatarHtml(other, { presence: !isSelf(ch) })}<span>${esc(nameOf(other))}${isSelf(ch) ? ' (toi)' : ''}</span>${st?.emoji ? `<span class="top-status" title="${esc(st.text || '')}">${emojiHtml(st.emoji)}</span>` : ''}</button>`;
    const bits = isSelf(ch) ? ['Ton espace personnel'] : [presenceOf(other), st?.text, u.title].filter(Boolean);
    topic = `<span class="top-topic">${esc(bits.join(' · '))}</span>`;
    if (!isSelf(ch) && !u.deactivated) tools = tool('call', 'phone', 'Appel audio') + tool('vcall', 'video', 'Appel vidéo');
    tools += tool('notes', 'note', 'Notes partagées') + tool('details', 'info', 'Détails');
  } else if (c) {
    const group = c.kind === 'group', live = state.rooms[ch];
    title = `<button type="button" class="top-name" data-top="details">${icon(group ? 'users' : c.private ? 'lock' : 'hash')}<span>${esc(group ? groupTitle(c) : c.name)}</span>${icon('chev-down', 'sm')}</button>`;
    topic = group ? '' : c.topic ? `<button type="button" class="top-topic" data-top="topic" title="${esc(c.topic)}">${esc(c.topic)}</button>`
      : isMember(ch) && !c.archived ? '<button type="button" class="top-topic faint" data-top="topic">Ajouter un sujet</button>' : '';
    const members = c.members.filter(n => !user(n).deactivated);
    tools = `<button type="button" class="facepile" data-top="members" title="${plural(members.length, 'membre', 'membres')}" aria-label="${plural(members.length, 'membre', 'membres')}"><span class="avs">${members.slice(0, 3).map(n => avatarHtml(n)).join('')}</span><span class="num">${members.length}</span></button>
      ${c.archived ? '' : tool('huddle', 'headphones', live ? 'Rejoindre l’appel' : 'Démarrer un appel de groupe', live ? ' live' : '')}${tool('notes', 'note', 'Notes partagées')}`;
  } else title = `<span class="top-name"><span>${esc(label(ch))}</span></span>`;
  topShell(`${title}<span class="top-sub">${ttl}${topic}</span>`, { tools });
}

$('#top').addEventListener('click', e => {
  const b = e.target.closest('[data-top]');
  if (!b) return;
  const ch = state.route.ch;
  switch (b.dataset.top) {
    case 'back': $('#app').classList.remove('in-convo'); break;
    case 'profile': openProfile(dmOther(ch)); break;
    case 'details': paneIs('details', ch) ? closePane() : openDetails(ch, 'about'); break;
    case 'notes': paneIs('notes', ch) ? closePane() : bus.emit('open-notes', { ch }); break;
    case 'members': openDetails(ch, 'members'); break;
    case 'topic': editTopic(ch); break;
    case 'call': bus.emit('start-call', { ch }); break;
    case 'vcall': bus.emit('start-call', { ch, camera: true }); break;
    case 'huddle': Huddle.join(ch); break;
  }
});
// Recherche depuis l'en-tête (toutes les vues)
let searchTimer;
const searchNow = q => go({ view: 'search', q }, { replace: state.route.view === 'search' });
$('#top').addEventListener('input', e => {
  if (!e.target.matches('[data-search]')) return;
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  searchTimer = setTimeout(() => { if (q || state.route.view === 'search') searchNow(q); }, 200);
});
$('#top').addEventListener('keydown', e => {
  if (!e.target.matches('[data-search]')) return;
  if (e.key === 'Enter' && e.target.value.trim()) { clearTimeout(searchTimer); searchNow(e.target.value.trim()); }
  if (e.key === 'Escape') { e.stopPropagation(); clearTimeout(searchTimer); e.target.value = ''; e.target.blur(); }
});

// ---------- Bandeaux ----------
export function renderBanners() {
  const el = $('#banners');
  let html = '';
  if (state.route.view === 'channel') {
    const ch = state.route.ch, c = channel(ch), room = !isDm(ch) && state.rooms[ch];
    if (room) {
      html += `<div class="banner live"><span class="live-dot"></span><span><b>Appel en cours</b></span>
        <span class="hb-avs">${room.members.map(m => avatarHtml(m.user, { attrs: ` title="${esc(nameOf(m.user))}"` })).join('')}</span><span class="spacer"></span>
        ${Huddle.isIn(ch) ? '<span class="muted">Tu es dans l’appel</span>' : `<button type="button" class="btn sm primary" data-huddle-join="${esc(ch)}">Rejoindre</button>`}</div>`;
    }
    if (isDm(ch) ? !state.users.has(dmOther(ch)) : c && !hasKey(ch) && (c.private ? isMember(ch) : true) && (state.holders[ch] || []).length) {
      html += `<div class="banner">${icon('key')}<span>${isDm(ch) ? `${esc(dmOther(ch))} n’a pas encore de compte.` : 'En attente de la clé de chiffrement : elle arrivera d’elle-même dès qu’un membre sera connecté.'}</span></div>`;
    }
  }
  if (el._html !== html) { el._html = html; el.innerHTML = html; }
}

// ---------- Introduction (début de la conversation) ----------
function introEl(ch) {
  const c = channel(ch);
  if (isSelf(ch)) return h(`<div class="intro">${weave(ch)}${avatarHtml(state.me, { size: 's72' })}<h2>Ton espace perso</h2>
    <p>Garde ici tes notes, liens, bouts de code et fichiers. Tout est chiffré avec ta propre clé : <b>personne d’autre ne peut le lire</b>, et tu le retrouves sur tous tes appareils.</p></div>`);
  if (isDm(ch)) {
    const other = dmOther(ch);
    const el = h(`<div class="intro">${weave(ch)}${avatarHtml(other, { size: 's72' })}<h2>${esc(nameOf(other))}</h2>
      <p>Le début de ta conversation privée avec <b>${esc(nameOf(other))}</b>. Elle est chiffrée de bout en bout : vous seuls pouvez la lire.</p>
      <div class="intro-actions"><button type="button" class="btn sm" data-intro="profile">${icon('info', 'sm')}Voir le profil</button></div>
      <div class="safety">${icon('shield')}<span>Code de sécurité : <code>…</code><br>Comparez-le de vive voix : s’il est identique chez vous deux, personne ne s’est glissé entre vous.</span></div></div>`);
    const pub = state.users.get(other)?.pub;
    if (pub) E2E.safetyNumber(state.pub, pub).then(n => { $('.safety code', el).textContent = n; });
    else $('.safety', el).remove();
    $('[data-intro="profile"]', el).onclick = () => openProfile(other);
    return el;
  }
  if (isGroup(ch)) {
    const others = c.members.filter(n => n !== state.me);
    const el = h(`<div class="intro">${weave(ch)}<div class="intro-avs">${others.slice(0, 5).map(n => avatarHtml(n, { size: 's56' })).join('')}</div><h2>${esc(groupTitle(c))}</h2>
      <p>Une conversation à ${c.members.length}, avec ${esc(others.map(nameOf).join(', '))}. Elle est privée et chiffrée de bout en bout.</p>
      <div class="intro-actions"><button type="button" class="btn sm" data-intro="about">${icon('edit', 'sm')}Donner un nom</button><button type="button" class="btn sm" data-intro="invite">${icon('user-plus', 'sm')}Ajouter quelqu’un</button></div></div>`);
    $('[data-intro="about"]', el).onclick = () => openDetails(ch, 'about', true);
    $('[data-intro="invite"]', el).onclick = () => openDetails(ch, 'members', true);
    return el;
  }
  const by = c?.createdBy ? `créé par ${esc(nameOf(c.createdBy))} ` : '';
  const el = h(`<div class="intro">${weave(ch)}<div class="intro-mark">${icon(c?.private ? 'lock' : 'hash')}</div><h2>${c?.private ? '' : '#'}${esc(ch)}</h2>
    <p>${c?.description ? esc(c.description) : `C’est le tout début du canal ${c?.private ? 'privé' : ''} <b>#${esc(ch)}</b>${by ? `, ${by}` : ''}${c?.created ? ` ${esc(fmtOn(c.created))}` : ''}.`}</p>
    <p class="intro-note">Les messages sont chiffrés de bout en bout. Mentionne <b>@tous</b> pour prévenir tout le canal ; ${matchMedia('(pointer: coarse)').matches ? 'appuie longuement sur' : 'survole'} un message pour y répondre dans un fil.</p>
    <div class="intro-actions">${isMember(ch) && !c?.archived ? `<button type="button" class="btn sm" data-intro="about">${icon('edit', 'sm')}${c?.description ? 'Modifier la description' : 'Ajouter une description'}</button>` : ''}
      ${c?.private && isMember(ch) ? `<button type="button" class="btn sm" data-intro="invite">${icon('user-plus', 'sm')}Ajouter des personnes</button>` : ''}</div></div>`);
  el.querySelector('[data-intro="about"]')?.addEventListener('click', () => openDetails(ch, 'about', true));
  el.querySelector('[data-intro="invite"]')?.addEventListener('click', () => openDetails(ch, 'members', true));
  return el;
}

// ---------- Chargement ----------
const url = (ch, q) => `/api/messages?channel=${encodeURIComponent(ch)}${q ? '&' + q : ''}`;
const fetchPage = (ch, q = '') => withLate(async () => {
  const data = await api(url(ch, q));
  if (!q) Offline.saveConvo(ch, structuredClone(data));
  await decryptAll(data.messages);
  return data;
}, (data, type, v) => {
  if (v.channel !== ch) return;
  data.messages = mergeInto(data.messages, type, v, m => !q.startsWith('before') && !data.hasNewer && (!m.parent || m.broadcast));
});
// Ouvre une conversation : au dernier message, sur un message précis (lien, recherche) ou à une date
export async function openChannel(ch, msgId = null) {
  const c = channel(ch);
  if (!isDm(ch) && !c) { toast('Ce canal n’existe pas ou tu n’y as pas accès'); return go({ view: 'channel', ch: 'general' }, { replace: true }); }
  if (isDm(ch) && ![state.me, dmOther(ch)].every(n => state.users.has(n))) { toast('Conversation introuvable'); return go({ view: 'channel', ch: dmId(state.me) }, { replace: true }); }
  if (isDm(ch)) state.dms.add(ch);
  dropToasts(ch);
  mainComposer.load();
  mainComposer.setPlaceholder(isSelf(ch) ? 'Note pour toi-même…' : `Écrire ${isDm(ch) ? 'à' : 'dans'} ${label(ch)}`);
  renderTop(); renderBanners(); renderFoot(); renderTyping();
  setPill(0);
  let data = state.cache[ch];
  const missing = msgId && data && !data.messages.some(m => m.id === msgId);
  readMark = state.unread[ch]?.count ? state.reads[ch] ?? 0 : null;
  const token = loading = {};
  if (data && !missing) { paint(true, msgId); if (!data.stale) return settled(ch, msgId); }
  else { list.render([], { fresh: true, top: [h('<div aria-hidden="true">' + [70, 44, 86, 58, 30, 74].map(w => `<div class="skel"><i></i><i style="--w:${w}%"></i></div>`).join('') + '</div>')] }); }
  if (!isDm(ch) && isMember(ch)) ensureChannelKey(ch).then(renderBanners).catch(() => {});
  try { data = await fetchPage(ch, msgId ? `around=${msgId}` : ''); }
  catch (e) {
    const saved = !state.cache[ch] && await Offline.convo(ch);
    if (loading !== token) return;
    if (!saved) { if (!state.cache[ch]) { list.render([], { top: [h(`<div class="pane-empty">${esc(e.message)}</div>`)] }); toast(e.message); } return; }
    data = { ...saved, stale: true };
    await decryptAll(data.messages);
  }
  if (loading !== token || !visibleConvo(ch)) return;
  const refreshed = !!state.cache[ch] && !missing;
  state.cache[ch] = data;
  if (refreshed && !msgId) paint(); else paint(true, msgId);
  settled(ch, msgId);
}
function settled(ch, msgId) {
  renderTop();
  markRead();
  loadReceipts(ch);
  if (desktop() && !msgId && canWrite(ch) && isMember(ch) && !document.querySelector('#layer .modal-wrap')) mainComposer.focus();
  // Un lien vers un message ne doit pas y ramener à chaque retour dans la conversation
  if (msgId) history.replaceState(null, '', `#/c/${encodeURIComponent(ch)}/${msgId}`);
}
const intros = new Map(); // conversation -> { el, sig } : l'introduction n'est refaite que si elle change
function intro(ch) {
  const c = channel(ch), sig = JSON.stringify(c ? [c.description, c.createdBy, c.members.length, c.title, c.archived, isMember(ch)] : [nameOf(dmOther(ch)), user(dmOther(ch)).avatar]);
  if (intros.get(ch)?.sig !== sig) intros.set(ch, { sig, el: introEl(ch) });
  return intros.get(ch).el;
}
const topLoader = h('<div class="edge" aria-hidden="true"><span class="spin"></span></div>'), bottomLoader = h('<div class="edge" aria-hidden="true"><span class="spin"></span></div>');
// opening : premier affichage de la conversation (on se place en bas, à la ligne « Nouveaux » ou sur msgId)
function paint(opening = false, msgId = null) {
  const ch = state.route.ch, data = state.cache[ch];
  if (state.route.view !== 'channel' || !data) return;
  if (opening) list.stick = !msgId && !data.hasNewer;
  list.opts.single = isDm(ch);
  list.render([...data.messages, ...(data.hasNewer ? [] : pendingIn(ch, null))], {
    top: [data.hasMore ? topLoader : intro(ch)], bottom: data.hasNewer ? [bottomLoader] : [],
    readMark, seen: seenMap(ch, data), anchor: !opening && !list.stick,
  });
  if (!opening) return;
  $('.unread-bar')?.remove();
  if (msgId) { list.flash(msgId); return; }
  const line = list.newLine;
  if (!line || line.offsetTop > box.scrollHeight - box.clientHeight) return;
  list.stick = false;
  box.scrollTop = line.offsetTop - 90;
  const news = data.messages.filter(m => m.id > readMark && m.user !== state.me);
  if (!news.length) return;
  barAt = Date.now();
  $('#ub').appendChild(h(`<div class="unread-bar" role="status"><span>${plural(Math.max(state.unread[ch]?.count || 0, news.length), 'nouveau message', 'nouveaux messages')} depuis ${fmtTime(news[0].ts)}</span>
    <button type="button" data-ub="read">Tout lu</button><button type="button" data-ub="latest" aria-label="Aller au dernier message">${icon('down', 'sm')}</button></div>`));
}
export const repaint = batched(() => paint());

// Suite de l'historique, chargée quand on approche d'un bord
let edgeBusy = false;
async function loadEdge(older) {
  const ch = state.route.ch, data = here();
  if (edgeBusy || !data || !state.connected || !(older ? data.hasMore : data.hasNewer)) return;
  edgeBusy = true;
  try {
    const page = await fetchPage(ch, older ? `before=${data.messages[0]?.id || ''}` : `after=${data.messages.at(-1)?.id || 0}`);
    if (state.cache[ch] !== data) return;
    const known = new Set(data.messages.map(m => m.id)), fresh = page.messages.filter(m => !known.has(m.id));
    if (older) {
      data.messages = [...fresh, ...data.messages]; data.hasMore = page.hasMore;
      if (data.messages.length > MAX_LOADED) { data.messages.length = MAX_LOADED; data.hasNewer = true; }
    } else {
      data.messages = [...data.messages, ...fresh]; data.hasNewer = page.hasNewer;
      if (data.messages.length > MAX_LOADED) { data.messages = data.messages.slice(-MAX_LOADED); data.hasMore = true; }
    }
    if (visibleConvo(ch)) { list.stick = false; paint(); }
  } catch (e) { toast(e.message); }
  finally { edgeBusy = false; }
  // L'écran n'est pas encore plein : on continue
  if (visibleConvo(ch) && state.cache[ch] === data) requestAnimationFrame(checkEdges);
}
function checkEdges() {
  const data = here();
  if (state.route.view !== 'channel' || !data) return;
  if (data.hasMore && box.scrollTop < 700) loadEdge(true);
  else if (data.hasNewer && list.distance() < 700) loadEdge(false);
}
let barAt = 0, idleTimer;
// La date collée en haut ne sert que pendant le défilement ; à l'arrêt elle cacherait le texte en dessous
function restDays() {
  const top = box.getBoundingClientRect().top;
  for (const d of $$('.day', box)) d.classList.toggle('idle', d.parentElement.getBoundingClientRect().top < top - 4);
}
box.addEventListener('scroll', () => {
  if (!idleTimer) for (const d of $$('.day.idle', box)) d.classList.remove('idle');
  clearTimeout(idleTimer); idleTimer = setTimeout(() => { idleTimer = 0; restDays(); }, 1100);
  checkEdges();
  // Arrivé tout en bas : la barre « nouveaux messages » n'a plus rien à dire
  if (list.distance() < 24 && Date.now() - barAt > 600) $('.unread-bar')?.remove();
}, { passive: true });
export async function toLatest() {
  const ch = state.route.ch, data = here();
  $('.unread-bar')?.remove();
  setPill(0);
  if (data?.hasNewer) { delete state.cache[ch]; readMark = null; await openChannel(ch); }
  list.toBottom(!data?.hasNewer);
  markRead();
}
export async function jumpToDate(ts) {
  const ch = state.route.ch;
  try {
    const data = await fetchPage(ch, `at=${ts}`);
    if (!visibleConvo(ch)) return;
    state.cache[ch] = data;
    readMark = null;
    paint(true, data.first);
  } catch (e) { toast(e.message); }
}
$('#main').addEventListener('click', e => {
  const b = e.target.closest('[data-ub]');
  if (!b) return;
  b.closest('.unread-bar').remove();
  if (b.dataset.ub === 'latest') return toLatest();
  readMark = null; paint(); markRead(true);
});

// ---------- Bas de page : saisie, ou bouton « Rejoindre », ou lecture seule ----------
function renderFoot() {
  const ch = state.route.ch, c = channel(ch), host = $('#mainComposer');
  $('.join-bar, .readonly-bar', host)?.remove();
  const composer = $('.composer', host), under = $('.c-under', host);
  let bar = '';
  if (c?.archived) bar = `<div class="readonly-bar">${icon('archive')}<span>Ce canal est archivé : tu peux lire son historique, mais plus y écrire.</span></div>`;
  else if (isDm(ch) && user(dmOther(ch)).deactivated) bar = `<div class="readonly-bar">${icon('lock')}<span>Ce compte a été désactivé.</span></div>`;
  else if (c && !isMember(ch)) bar = `<div class="join-bar"><span>Tu consultes <b>#${esc(ch)}</b>${c.topic ? ` · ${esc(c.topic)}` : ''}</span><button type="button" class="btn primary" data-join>Rejoindre le canal</button></div>`;
  composer.hidden = under.hidden = !!bar;
  if (bar) host.insertAdjacentHTML('afterbegin', bar);
  $('[data-join]', host)?.addEventListener('click', async () => {
    try { await post(`/api/channels/${encodeURIComponent(ch)}/join`); toast(`Tu as rejoint #${ch}`); } catch (e) { toast(e.message); }
  });
}

// ---------- Lus ----------
let readTimer;
export const channelReading = m => visibleConvo(m.channel) && (!m.parent || !!m.broadcast) && list.stick && !here()?.hasNewer && isLooking();
export function markRead(force = false) {
  clearTimeout(readTimer);
  readTimer = setTimeout(() => {
    if (state.route.view !== 'channel' || (!force && !isLooking())) return;
    const ch = state.route.ch, data = state.cache[ch];
    if (!data || data.stale || (!force && (data.hasNewer || !list.stick))) return;
    if (state.unread[ch]?.count) { state.unread[ch] = { count: 0, mentions: 0 }; bus.emit('unread'); }
    const last = data.hasNewer ? null : data.messages.at(-1);
    if (data.hasNewer) post('/api/read', { key: ch, latest: true }).catch(() => {});
    else if (last && last.id > (state.reads[ch] || 0)) {
      state.reads[ch] = last.id;
      post('/api/read', { key: ch, id: last.id }).catch(() => {});
    }
  }, force ? 0 : 400);
}
function setPill(n) {
  away = n;
  const pill = $('#newPill'), data = here();
  const show = n > 0 || (!list.stick && !!data && (data.hasNewer || list.distance() > 1600));
  pill.hidden = !show;
  const html = n ? `${icon('down', 'sm')}${plural(n, 'nouveau message', 'nouveaux messages')}` : `${icon('down', 'sm')}<span class="sr">Aller au dernier message</span>`;
  if (pill._html !== html) { pill._html = html; pill.innerHTML = html; pill.classList.toggle('bare', !n); }
}
box.addEventListener('scroll', () => setPill(away), { passive: true });
$('#newPill').onclick = toLatest;

// Accusés de lecture (messages directs et groupes) : « Vu » sous le dernier message lu par chacun
async function loadReceipts(ch) {
  if (!isDirect(ch) || isSelf(ch) || state.receipts[ch] || state.settings.receipts === false) return;
  try { state.receipts[ch] = { ...(await api(`/api/receipts?channel=${encodeURIComponent(ch)}`)).reads, ...state.receipts[ch] }; if (visibleConvo(ch)) paint(); } catch {}
}
function seenMap(ch, data) {
  const reads = state.receipts[ch];
  if (!reads || !isDirect(ch) || state.settings.receipts === false) return null;
  const out = new Map();
  for (const [u, id] of Object.entries(reads)) {
    if (u === state.me) continue;
    // Le dernier message lu par cette personne ; rien si c'est le sien (elle l'a forcément lu)
    let i = data.messages.length - 1;
    while (i >= 0 && data.messages[i].id > id) i--;
    if (i < 0 || (isDm(ch) && data.messages[i].user !== state.me) || (!isDm(ch) && data.messages[i].user === u)) continue;
    const mid = data.messages[i].id;
    out.set(mid, [...(out.get(mid) || []), u]);
  }
  return out;
}

// ---------- Temps réel ----------
function add(m) {
  const data = state.cache[m.channel];
  if (!data || (m.parent && !m.broadcast)) return;
  const shown = visibleConvo(m.channel), mine = m.user === state.me;
  if (data.hasNewer) { if (shown && !mine) setPill(away + 1); return; }
  if (data.messages.some(x => x.id === m.id)) return;
  const i = data.messages.findLastIndex(x => x.id < m.id);
  data.messages.splice(i + 1, 0, m);
  // Conversation gardée en mémoire mais pas affichée : on n'accumule pas sans fin
  if (!shown) { if (data.messages.length > MAX_LOADED) { data.messages = data.messages.slice(-MAX_LOADED / 2); data.hasMore = true; } return; }
  if (mine) { list.stick = true; readMark = null; }
  else if (!isLooking() && readMark === null) readMark = state.reads[m.channel] || m.id - 1; // la ligne « Nouveaux » attendra le retour
  paint();
  if (!list.stick && !mine) setPill(away + 1);
  markRead();
}
bus.on('message', add);
bus.on('sent', ({ message: m }) => { if (m) add(m); repaint(); });
bus.on('pending', m => {
  if (!visibleConvo(m.channel) || (m.parent && !m.broadcast)) return;
  if (!list.items.has(m.cid)) { if (here()?.hasNewer) return toLatest(); list.stick = true; paint(); } else repaint();
});
bus.on('update', m => {
  const data = state.cache[m.channel];
  const i = data ? data.messages.findIndex(x => x.id === m.id) : -1;
  if (i < 0) return;
  data.messages[i] = { ...m, cid: data.messages[i].cid };
  if (visibleConvo(m.channel)) paint();
});
const drop = (ch, ids) => {
  const data = state.cache[ch], s = new Set(ids);
  if (data) data.messages = data.messages.filter(m => !s.has(m.id));
  if (visibleConvo(ch)) paint();
};
bus.on('delete', d => drop(d.channel, [d.id]));
bus.on('purge', d => drop(d.channel, d.ids));
bus.on('receipt', ch => { if (visibleConvo(ch)) repaint(); });
bus.on('saved read thread unread', () => repaint());
bus.on('settings', () => { state.receipts = {}; if (state.route.view === 'channel') { loadReceipts(state.route.ch); repaint(); } });
bus.on('emojis users', () => { if (state.route.view === 'channel') list.repaint(); });
bus.on('rooms', () => list.repaint(m => m.call?.kind === 'group' && m.call.status === 'started'));
export function renderTyping() { mainComposer.setTyping(state.route.view === 'channel' ? typingHtml(`${state.route.ch}|0`) : ''); }
bus.on('typing', renderTyping);
setInterval(renderTyping, 1500);
// Le sujet, les membres ou l'archivage du canal ont changé
bus.on('channel-changed', name => { if (visibleConvo(name)) { renderTop(); renderBanners(); renderFoot(); repaint(); } });
// Première connexion après un affichage hors ligne : c'est maintenant qu'on sait si le canal a une clé
bus.on('hello', () => { const { view, ch } = state.route; if (view === 'channel' && !isDm(ch) && isMember(ch)) ensureChannelKey(ch).then(renderBanners).catch(() => {}); });
bus.on('active', on => { if (on) markRead(); });
addEventListener('focus', () => markRead());
// Quand on quitte la conversation, la ligne « Nouveaux » a fait son office
bus.on('route', r => { if (r.view !== 'channel') $('.unread-bar')?.remove(); });
