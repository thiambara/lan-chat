// Rendu des messages : en-tête (auteur, heure, statut), corps (texte, pièces jointes, vocal, sondage, message
// transféré, trace d'appel), réactions, résumé de fil. Les listes elles-mêmes sont tenues par msglist.js.
import { $, $$, esc, icon, syncNode } from '../lib/dom.js';
import { renderText, isEmojiOnly, emojiHtml } from '../lib/markdown.js';
import { fmtTime, fmtFull, fmtDay, fmtWhen, fmtSize, fmtDur, fmtCallDur, sameDay, plural } from '../lib/format.js';
import { state, isDm, isSelf, isDirect, nameOf, statusOf, label, mentionsMe, channel } from '../core/state.js';
import { fileUrl } from '../core/keys.js';
import { avatarHtml } from './avatar.js';

export const POLL_KEYS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

// ---------- Pièces jointes ----------
const FILE_COLORS = [
  [['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic'], '#7e4fc2'],
  [['pdf'], '#c8382a'],
  [['zip', 'rar', '7z', 'gz', 'tar'], '#a8740a'],
  [['xls', 'xlsx', 'csv', 'ods'], '#1d8a52'],
  [['doc', 'docx', 'odt', 'txt', 'md', 'rtf'], '#2563c9'],
  [['ppt', 'pptx', 'key', 'odp'], '#d0601b'],
  [['mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'mov'], '#b83b85'],
  [['js', 'ts', 'php', 'py', 'java', 'dart', 'json', 'sql', 'html', 'css', 'vue', 'sh', 'go', 'rs', 'c', 'cpp'], '#3d4f9e'],
];
export const extOf = name => (name || '').includes('.') ? name.split('.').pop().toLowerCase() : '';
export const fileColor = name => (FILE_COLORS.find(([exts]) => exts.includes(extOf(name))) || [0, '#66706b'])[1];
const TEXT_EXT = new Set(('txt md log csv json yml yaml xml ini conf env sql sh py js ts jsx tsx css scss html vue php java kt go rs c h cpp hpp cs rb dart swift lua toml diff patch').split(' '));
// image · video · audio · voice · text (aperçu possible) · pdf · file
export function kindOf(f) {
  const ext = extOf(f.name);
  if (f.voice) return 'voice';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif'].includes(ext)) return 'image';
  if (['mp4', 'webm', 'mov'].includes(ext) && !/^audio/.test(f.type || '')) return 'video';
  if (['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'].includes(ext) || /^audio/.test(f.type || '')) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (TEXT_EXT.has(ext) && (f.size || 0) < 2e6) return 'text';
  return 'file';
}
const AUTO_MAX = 12 * 1024 * 1024; // au-delà, une image n'est chargée que si on la demande
function imageHtml(f, single) {
  const known = f.w > 0 && f.h > 0;
  const style = [known && single ? `aspect-ratio:${f.w}/${f.h};width:${Math.round(Math.min(f.w, 420, 340 * f.w / f.h))}px` : '', /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(f.blur || '') ? `background-image:url(${f.blur})` : ''].filter(Boolean).join(';');
  const heavy = (f.size || 0) > AUTO_MAX;
  return `<button type="button" class="shot${known ? '' : ' free'}" data-act="view" data-file="${esc(f.id)}" style="${style}" aria-label="Agrandir ${esc(f.name || 'l’image')}">${heavy
    ? `<span class="shot-ask">${icon('image')}${esc(f.name || 'image')}<small>${fmtSize(f.size)}</small></span>`
    : `<img data-keep="m:${esc(f.id)}" data-media="${esc(f.id)}" alt="${esc(f.name || '')}" decoding="async" draggable="false">`}</button>`;
}
function fileHtml(f) {
  const name = f.name || 'fichier', kind = kindOf(f);
  if (kind === 'voice') return voiceHtml(f);
  const card = `<div class="file" style="--fc:${fileColor(name)}">
    <span class="tile">${esc(extOf(name).slice(0, 4) || 'fic')}</span>
    <${kind === 'text' || kind === 'pdf' ? `button type="button" data-act="view" data-file="${esc(f.id)}"` : 'span'} class="finfo"><span class="fname">${esc(name)}</span><small>${fmtSize(f.size || 0)}${kind === 'text' || kind === 'pdf' ? ' · aperçu' : ''}</small></${kind === 'text' || kind === 'pdf' ? 'button' : 'span'}>
    <button type="button" class="dl" data-act="download" data-file="${esc(f.id)}" aria-label="Télécharger ${esc(name)}" title="Télécharger">${icon('download')}</button></div>`;
  if (kind === 'video') return `<div class="preview"><video data-keep="m:${esc(f.id)}" data-media="${esc(f.id)}" controls preload="metadata" playsinline></video></div>${card}`;
  if (kind === 'audio') return `${card}<audio class="plain-audio" data-keep="m:${esc(f.id)}" data-media="${esc(f.id)}" controls preload="none"></audio>`;
  return card;
}
export function attsHtml(m) {
  const atts = m.atts || [];
  if (!atts.length) return '';
  const images = atts.filter(f => kindOf(f) === 'image'), rest = atts.filter(f => kindOf(f) !== 'image');
  return (images.length ? `<div class="gallery n${Math.min(5, images.length)}">${images.map(f => imageHtml(f, images.length === 1)).join('')}</div>` : '')
    + rest.map(fileHtml).join('');
}
function voiceHtml(f) {
  const peaks = f.voice.peaks?.length ? f.voice.peaks : Array(40).fill(30);
  const bars = peaks.map(p => `<i style="height:${Math.max(12, Math.min(100, Number(p) || 0))}%"></i>`).join('');
  return `<div class="voice" data-keep="v:${esc(f.id)}" data-duration="${Number(f.voice.duration) || 0}" data-file="${esc(f.id)}">
    <button type="button" class="voice-play" data-voice="play" aria-label="Lire le message vocal">${icon('play')}</button>
    <div class="voice-wave" data-voice="seek"><div class="vw">${bars}</div><div class="vw vw-fill">${bars}</div></div>
    <span class="voice-time">${fmtDur(f.voice.duration)}</span>
    <button type="button" class="voice-speed" data-voice="speed" aria-label="Vitesse de lecture">1×</button>
    <button type="button" class="voice-dl" data-act="download" data-file="${esc(f.id)}" aria-label="Télécharger">${icon('download')}</button>
    <audio preload="none"></audio>
  </div>`;
}
function callHtml(m) {
  const c = m.call, mine = m.user === state.me;
  if (c.kind === 'group') {
    const room = c.status === 'started' && state.rooms[m.channel];
    const live = room && !room.members.some(x => x.user === state.me);
    const text = c.status === 'started' ? `${mine ? 'Tu as démarré' : 'A démarré'} un appel de groupe` : `Appel de groupe terminé · ${fmtCallDur(c.duration || 0)}`;
    return `<div class="call-log">${icon('headphones')}<span>${esc(text)}</span>${live ? `<button type="button" class="btn sm primary" data-huddle-join="${esc(m.channel)}">Rejoindre</button>` : ''}</div>`;
  }
  const what = c.video ? 'Appel vidéo' : 'Appel audio';
  const text = {
    ended: `${what} · ${fmtCallDur(c.duration || 0)}`,
    missed: mine ? 'Appel sans réponse' : 'Appel manqué',
    declined: 'Appel refusé',
    busy: mine ? 'Ton correspondant était déjà en ligne' : 'Appel manqué (tu étais déjà en ligne)',
    failed: 'Appel interrompu : connexion impossible',
  }[c.status] || what;
  const bad = c.status !== 'ended';
  return `<div class="call-log${bad ? ' missed' : ''}">${icon(bad ? 'phone-off' : c.video ? 'video' : 'phone')}<span>${esc(text)}</span>
    ${isDm(m.channel) && !isSelf(m.channel) ? `<button type="button" class="btn sm" data-act="callback">Rappeler</button>` : ''}</div>`;
}
function pollHtml(m) {
  const votes = m.reactions || {}, p = m.poll;
  const opts = p.options || [];
  const total = new Set(opts.flatMap((_, i) => votes[POLL_KEYS[i]] || [])).size;
  const max = Math.max(0, ...opts.map((_, i) => (votes[POLL_KEYS[i]] || []).length));
  return `<div class="poll${p.closed ? ' closed' : ''}"><h4>${esc(p.question)}</h4>${opts.map((o, i) => {
    const who = votes[POLL_KEYS[i]] || [], pct = total ? Math.round(who.length / total * 100) : 0;
    return `<button type="button" class="poll-opt${who.includes(state.me) ? ' mine' : ''}${who.length && who.length === max ? ' lead' : ''}" data-vote="${i}" style="--w:${pct}%" ${p.closed ? 'disabled' : ''} aria-pressed="${who.includes(state.me)}" title="${esc(who.map(nameOf).join(', ') || 'Aucun vote')}">
      <span class="po-mark${p.single ? ' one' : ''}">${icon('check')}</span><span class="po-label">${esc(o)}</span>
      <span class="avs">${who.slice(0, 3).map(u => avatarHtml(u)).join('')}</span><span class="po-count">${who.length ? `${pct} %` : ''}</span></button>`;
  }).join('')}<div class="poll-foot">${total ? plural(total, 'personne a voté', 'personnes ont voté') : 'Personne n’a encore voté'} · ${p.closed ? 'Sondage terminé' : p.single ? 'Un seul choix' : 'Plusieurs choix possibles'}</div></div>`;
}
function sharedHtml(s, m) {
  const reachable = s.ch && (isDm(s.ch) ? s.ch.slice(1).split('|').includes(state.me) : channel(s.ch));
  return `<div class="shared"><div class="shared-head">${avatarHtml(s.user)}<b>${esc(nameOf(s.user))}</b><span>${esc(fmtDay(s.ts))} à ${fmtTime(s.ts)}</span></div>
    <div class="body">${renderText(s.text || '')}${attsHtml(m)}${s.file && !m.atts?.length ? `<div class="shared-foot">${icon('clip', 'xs')} ${esc(s.file)}</div>` : ''}</div>
    <div class="shared-foot">${reachable ? `<a href="#/c/${encodeURIComponent(s.ch)}/${Number(s.id)}">Voir dans ${esc(s.where || 'la conversation')}</a>` : esc(s.where || '')}</div></div>`;
}
function bodyHtml(m) {
  if (m.call) return callHtml(m);
  if (m.locked) return `<p class="locked">${icon('lock', 'sm')} Message chiffré : la clé n’est pas encore arrivée sur ce poste.</p>`;
  let html = m.text ? renderText(m.text, { tasks: m.user === state.me && !m.pending }) : '';
  if (m.edited && !m.poll) {
    const tag = `<span class="edited" title="Modifié ${esc(fmtFull(m.edited))}">(modifié)</span>`;
    html = html.endsWith('</p>') ? html.slice(0, -4) + tag + '</p>' : html + tag;
  }
  if (m.poll) html += pollHtml(m);
  return html + (m.shared ? sharedHtml(m.shared, m) : attsHtml(m));
}
function reactionsHtml(m) {
  const list = Object.entries(m.reactions || {}).filter(([e]) => !(m.poll && POLL_KEYS.includes(e)));
  if (!list.length) return '';
  return `<div class="reactions">${list.map(([e, users]) => {
    const names = users.map(u => u === state.me ? 'toi' : nameOf(u));
    const who = names.length > 12 ? `${names.slice(0, 12).join(', ')} et ${names.length - 12} autre(s)` : names.join(', ');
    return `<button type="button" class="react${users.includes(state.me) ? ' mine' : ''}" data-key="${esc(e)}" data-emoji="${esc(e)}" title="${esc(who)}" aria-label="${esc(e)}, ${users.length}, ${esc(who)}">${emojiHtml(e)}<span>${users.length}</span></button>`;
  }).join('')}<button type="button" class="react add" data-act="react" aria-label="Ajouter une réaction">${icon('smile-plus', 'sm')}</button></div>`;
}
function threadSumHtml(m) {
  const t = m.thread;
  if (!t) return '';
  const unread = state.threadUnread.has(m.id);
  return `<button type="button" class="thread-sum${unread ? ' unread' : ''}" data-act="thread"><span class="avs">${t.users.map(u => avatarHtml(u)).join('')}</span>
    <b>${plural(t.count, 'réponse', 'réponses')}</b><span class="last">Dernière ${fmtWhen(t.lastTs)}</span><span class="go">${icon('chev-right', 'sm')}</span></button>`;
}
export const progressOf = m => (m.uploads ? Math.round(m.uploads.reduce((s, u) => s + (u.done ? 1 : u.progress), 0) / m.uploads.length * 100) : 0);
// Message pas encore parti : en attente du réseau, ou refusé
function pendingHtml(m) {
  if (!m.pending) return '';
  if (!m.failed) return m.uploads?.some(u => !u.done) ? `<div class="p-state">${icon('upload', 'xs')}Envoi… ${progressOf(m)} %<button type="button" data-act="p-drop">Annuler</button></div>` : '';
  if (m.failed === 'waiting') return `<div class="p-state">${icon('clock', 'xs')}En attente de connexion : il partira tout seul.<button type="button" data-act="p-drop">Annuler</button></div>`;
  return `<div class="p-state bad">${icon('info', 'xs')}Non envoyé : ${esc(m.error || 'erreur')}<button type="button" data-act="p-retry">Réessayer</button><button type="button" data-act="p-drop">Supprimer</button></div>`;
}

// ---------- Un message ----------
export const isCont = (m, prev, opts = {}) => !!prev && !opts.card && !opts.isParent && prev.user === m.user && m.ts - prev.ts < 5 * 60e3 && sameDay(prev.ts, m.ts)
  && !m.broadcast && !prev.call && !m.call && !m.pinned && !prev.shared;
// opts : { inThread, isParent, card }
export function renderMessage(m, cont, opts = {}) {
  try { return buildMessage(m, cont, opts); }
  catch (err) { // un message impossible à afficher ne doit pas cacher les autres
    console.error('Message illisible', m.id, err);
    const el = buildMessage({ id: m.id, cid: m.cid, channel: m.channel, user: m.user, ts: m.ts, parent: m.parent, text: '', locked: true }, cont, opts);
    el._msg = m;
    return el;
  }
}
function buildMessage(m, cont, opts) {
  const st = statusOf(m.user);
  const el = document.createElement('div');
  el.className = 'msg' + (cont ? ' cont' : '') + (m.user === state.me ? ' own' : '') + (mentionsMe(m) && !isDirect(m.channel) ? ' mentioned' : '') + (m.pinned ? ' pinned' : '')
    + (state.saved.has(m.id) ? ' saved' : '') + (m.pending ? ' pending' : '') + (m.failed === 'error' ? ' failed' : '') + (!opts.inThread && !opts.card && state.thread?.id === m.id ? ' selected' : '');
  el.dataset.id = m.id;
  el.setAttribute('role', 'article');
  if (!opts.card) el.tabIndex = -1;
  const jumbo = isEmojiOnly(m.text) && !m.atts?.length && !m.poll && !m.shared;
  el.innerHTML = `
    ${cont ? `<div class="gutter" title="${esc(fmtFull(m.ts))}">${fmtTime(m.ts)}</div>` : avatarHtml(m.user, { attrs: ` data-user="${esc(m.user)}"` })}
    <div class="content">
      ${cont ? '' : `<div class="meta"><button type="button" class="who" data-user="${esc(m.user)}">${esc(nameOf(m.user))}</button>${st?.emoji ? `<span class="st" title="${esc(st.text || '')}">${emojiHtml(st.emoji)}</span>` : ''}${m.legacy ? '<span class="tag warn" title="Envoyé avant l’activation du chiffrement">non chiffré</span>' : ''}<time datetime="${new Date(m.ts).toISOString()}" title="${esc(fmtFull(m.ts))}">${fmtTime(m.ts)}</time>${state.saved.has(m.id) ? `<span class="saved-mark" title="Enregistré dans Plus tard">${icon('bookmark-on', 'xs')}</span>` : ''}</div>`}
      ${m.pinned ? `<div class="pin-note">${icon('pin')}Épinglé par ${m.pinned.by === state.me ? 'toi' : esc(nameOf(m.pinned.by))}</div>` : ''}
      ${m.broadcast && !opts.inThread ? `<div class="bc-label">${icon('thread', 'xs')}a répondu dans <a href="#" data-act="open-parent">un fil</a></div>` : ''}
      <div class="body${jumbo ? ' jumbo' : ''}">${bodyHtml(m)}</div>
      ${reactionsHtml(m)}
      ${!opts.inThread && !opts.card ? threadSumHtml(m) : ''}${pendingHtml(m)}
    </div>`;
  el._msg = m; el._cont = cont; el._opts = opts;
  watchMedia(el);
  return el;
}
// Met à jour un message déjà affiché, sans toucher à ce qui n'a pas changé (image chargée, lecture en cours…)
export function patchMessage(el, m, cont = el._cont) {
  if (el.classList.contains('editing')) { el._msg = m; return; }
  const n = renderMessage(m, cont, el._opts);
  for (const c of ['menu-open', 'flash', 'new']) if (el.classList.contains(c)) n.classList.add(c);
  const bar = $('.actions', el);
  bar?.remove(); // barre d'actions partagée, posée par actions.js : elle n'est pas dans le rendu
  syncNode(el, n);
  if (bar) el.appendChild(bar);
  el._msg = m; el._cont = cont;
}
// Partout où ce message est affiché (conversation, fil, listes)
export function refreshMsg(m) { $$(`.msg[data-id="${m.id}"]`).forEach(el => patchMessage(el, m)); }

// ---------- Fichiers chiffrés : téléchargés et déchiffrés quand ils approchent de l'écran ----------
const io = new IntersectionObserver(entries => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    io.unobserve(e.target);
    loadMedia(e.target);
  }
}, { rootMargin: '500px 0px' });
function watchMedia(el) { el.querySelectorAll('[data-media]').forEach(x => io.observe(x)); }
async function loadMedia(x) {
  const m = x.closest('.msg')?._msg, f = m?.atts?.find(a => a.id === x.dataset.media);
  if (!f || x.src) return;
  try {
    x.src = await fileUrl(m.channel, f);
    if (x.tagName === 'IMG') { await x.decode().catch(() => {}); x.classList.add('ready'); }
  } catch { x.closest('.shot, .preview')?.classList.add('broken'); }
}

// Où se trouve un message (pour les en-têtes de listes : activité, recherche…)
export const whereOf = m => `${label(m.channel)}${m.parent ? ' · dans un fil' : ''}`;
