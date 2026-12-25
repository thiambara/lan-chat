// Actions sur les messages : réagir, répondre en fil, citer, enregistrer, rappeler, épingler, transférer, modifier,
// supprimer, marquer non lu, copier le lien… au survol, au clic droit, à l'appui long et au clavier.
import { $, $$, esc, icon, h, on, copyText, autosize, norm } from '../lib/dom.js';
import { at, nextMonday, fmtFuture, fmtDur } from '../lib/format.js';
import { extractMentions, emojiHtml, toggleTask } from '../lib/markdown.js';
import { state, bus, isDm, isDirect, dmOther, dmId, label, nameOf, isAdmin, people } from '../core/state.js';
import { post, patch, del } from '../core/api.js';
import { encryptFor, decryptMsg, fileUrl, fileBlob, payloadOf, ensureChannelKey } from '../core/keys.js';
import { send, retry, discard } from '../core/outbox.js';
import { linkToMessage, openConvo } from '../core/router.js';
import { toast, menu, closeMenu, modal, confirmBox, busy } from './layer.js';
import { openPicker, addRecent, recentEmoji } from './picker.js';
import { refreshMsg, kindOf, POLL_KEYS } from './messages.js';
import { avatarHtml } from './avatar.js';
import { confetti } from './fx.js';
import { openThread, quoteInThread } from './thread.js';
import { openProfile } from './profile.js';
import { makeUpload } from './uploads.js';
import { Huddle } from '../rtc/huddle.js';

// L'effet est visible tout de suite ; le serveur confirme (ou on revient en arrière)
export async function react(m, emoji, only) {
  if (m.pending) return;
  const before = m.reactions, r = { ...(before || {}) }, had = (r[emoji] || []).includes(state.me);
  const without = e => { const l = (r[e] || []).filter(u => u !== state.me); if (l.length) r[e] = l; else delete r[e]; };
  if (had) without(emoji); else { (only || []).forEach(without); r[emoji] = [...(r[emoji] || []), state.me]; }
  m.reactions = r;
  refreshMsg(m);
  if (emoji === '🎉' && !had) confetti();
  try { await post(`/api/messages/${m.id}/react`, { emoji, on: !had, ...(only ? { only } : {}) }); }
  catch (e) { m.reactions = before; refreshMsg(m); toast(e.message); }
}
const vote = (m, i) => react(m, POLL_KEYS[i], m.poll.single ? POLL_KEYS.filter((_, k) => k !== Number(i)) : null);

export async function toggleSave(m, remindAt) {
  if (m.pending) return;
  const saved = state.saved.has(m.id);
  try {
    if (saved && !remindAt) { await post(`/api/messages/${m.id}/save`, { on: false }); toast('Retiré de Plus tard'); }
    else {
      await post(`/api/messages/${m.id}/save`, { on: true, remindAt: remindAt || null });
      toast(remindAt ? `Rappel ${fmtFuture(remindAt)}` : 'Enregistré dans Plus tard', { action: 'Voir', onAction: () => { location.hash = '#/later'; }, key: 'saved' });
    }
  } catch (e) { toast(e.message); }
}
export const remindChoices = () => [
  { label: 'Dans 20 minutes', run: () => Date.now() + 20 * 60e3 },
  { label: 'Dans 1 heure', run: () => Date.now() + 3600e3 },
  { label: 'Dans 3 heures', run: () => Date.now() + 3 * 3600e3 },
  { label: 'Demain', hint: '9:00', run: () => at(9, 1) },
  { label: 'Lundi prochain', hint: '9:00', run: () => nextMonday(9) },
];
// Date et heure au choix
export function pickDateTime({ title, ok = 'Valider', initial = at(9, 1) }) {
  return new Promise(resolve => {
    const d = new Date(initial);
    const pad = n => String(n).padStart(2, '0');
    const m = modal({
      title,
      body: `<div class="when-grid"><label class="field"><span>Date</span><input type="date" value="${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}" required></label>
        <label class="field"><span>Heure</span><input type="time" value="${pad(d.getHours())}:${pad(d.getMinutes())}" required></label></div>`,
      foot: `<button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" data-ok>${esc(ok)}</button>`,
      onClose: () => resolve(null),
    });
    m.el.querySelector('[data-ok]').onclick = () => {
      const [date, time] = $$('input', m.el).map(i => i.value);
      const ts = new Date(`${date}T${time}`).getTime();
      if (!(ts > Date.now())) return toast('Choisis un moment dans le futur');
      resolve(ts); m.close();
    };
  });
}

async function togglePin(m) {
  try {
    await post(`/api/messages/${m.id}/pin`, { on: !m.pinned });
    toast(m.pinned ? 'Message désépinglé' : `Épinglé dans ${label(m.channel)}`);
  } catch (e) { toast(e.message); }
}
async function markUnread(m) {
  try {
    await post('/api/read', { key: m.channel, id: m.id - 1, force: true });
    toast('Marqué comme non lu à partir d’ici');
    openConvo('general' === m.channel ? dmId(state.me) : 'general');
  } catch (e) { toast(e.message); }
}
export async function deleteMsg(m) {
  const root = !m.parent && m.thread;
  const ok = await confirmBox({
    title: 'Supprimer ce message ?',
    text: root ? `Les ${m.thread.count} réponses de son fil seront aussi supprimées. C’est définitif.` : 'C’est définitif.',
    ok: 'Supprimer', danger: true,
  });
  if (!ok) return;
  try { await del(`/api/messages/${m.id}`); } catch (e) { toast(e.message); }
}

// Transférer : le message et ses fichiers sont re-chiffrés pour la conversation de destination
export function forward(m) {
  const mine = [...state.channels.values()].filter(c => c.members.includes(state.me) && !c.archived);
  const targets = [
    ...mine.map(c => ({ ch: c.name, html: `<span class="s-ic">${icon(c.kind === 'group' ? 'users' : c.private ? 'lock' : 'hash', 'sm')}</span><span>${esc(c.kind === 'group' ? label(c.name) : c.name)}</span>`, key: norm(c.name + ' ' + label(c.name)) })),
    { ch: dmId(state.me), html: `${avatarHtml(state.me)}<span>${esc(nameOf(state.me))} (toi)</span>`, key: norm('moi notes ' + nameOf(state.me)) },
    ...people().map(u => ({ ch: dmId(u.name), html: `${avatarHtml(u.name)}<span>${esc(nameOf(u.name))}</span>`, key: norm(u.name + ' ' + nameOf(u.name)) })),
  ].sort((a, b) => (state.last[b.ch] || 0) - (state.last[a.ch] || 0));
  const md = modal({
    title: 'Transférer le message',
    body: `<label class="field"><span>Vers</span><input class="fw-q" placeholder="Un canal ou une personne…" autocomplete="off"></label>
      <div class="pick-list fw-list" role="listbox"></div>
      <label class="field" style="margin-top:14px"><span>Ajouter un message <small>(facultatif)</small></span><textarea class="fw-text" rows="2"></textarea></label>`,
    foot: '<button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" data-ok disabled>Transférer</button>',
  });
  const list = $('.fw-list', md.el), q = $('.fw-q', md.el), ok = $('[data-ok]', md.el);
  let picked = null;
  const render = () => {
    const s = norm(q.value.trim());
    list.innerHTML = targets.filter(t => t.key.includes(s)).slice(0, 40)
      .map(t => `<label class="sw-item${picked === t.ch ? ' sel' : ''}"><input type="radio" name="fw" value="${esc(t.ch)}" ${picked === t.ch ? 'checked' : ''} hidden>${t.html}</label>`).join('')
      || '<div class="pane-empty">Aucun résultat</div>';
  };
  render();
  q.addEventListener('input', render);
  list.addEventListener('change', e => { picked = e.target.value; ok.disabled = false; render(); });
  ok.onclick = () => busy(ok, async () => {
    try {
      if (!isDm(picked)) await ensureChannelKey(picked).catch(() => {});
      const text = $('.fw-text', md.el).value, src = m.shared || m;
      const uploads = [];
      for (const f of m.atts || []) uploads.push(makeUpload(picked, new File([await fileBlob(m.channel, f)], f.name || 'fichier', { type: f.type || '' }), f.voice ? { voice: f.voice } : {}));
      const shared = { user: src.user, ts: src.ts, text: (m.shared && m.text ? m.text + '\n' : '') + (src.text || ''), id: src.id, ch: src.ch || m.channel, where: src.where || label(m.channel) };
      send(picked, { text, shared }, { mentions: extractMentions(text, n => state.users.has(n)), uploads });
      md.close();
      toast(`Transféré à ${label(picked)}`, { action: 'Ouvrir', onAction: () => openConvo(picked) });
    } catch (e) { toast(e.message); }
  });
}
// Case cochée dans un de mes messages
async function tickTask(m, i) {
  if (m.pending) return;
  const text = toggleTask(m.text, i), before = m.text;
  m.text = text; refreshMsg(m);
  try { await patch(`/api/messages/${m.id}`, { enc: await encryptFor(m.channel, payloadOf(m, text)), mentions: m.mentions || [], silent: true }); }
  catch (e) { m.text = before; refreshMsg(m); toast(e.message); }
}
async function closePoll(m) {
  if (!await confirmBox({ title: 'Terminer ce sondage ?', text: 'Plus personne ne pourra voter. Les résultats restent affichés.', ok: 'Terminer' })) return;
  try { await patch(`/api/messages/${m.id}`, { enc: await encryptFor(m.channel, { ...payloadOf(m), poll: { ...m.poll, closed: true } }) }); } catch (e) { toast(e.message); }
}

// ---------- Modifier en place ----------
const inFence = ta => ((ta.value.slice(0, ta.selectionStart).match(/```/g) || []).length % 2) === 1;
const editable = m => m.user === state.me && !m.call && !m.poll && !m.pending && !m.locked;
export function startEdit(el) {
  const m = el._msg;
  if (!m || !editable(m) || el.classList.contains('editing')) return;
  el.classList.add('editing');
  $('.actions', el)?.remove();
  const body = $('.body', el);
  const box = h(`<div class="edit-box"><textarea rows="1" aria-label="Modifier le message"></textarea>
    <div class="edit-foot"><span>Échap pour annuler</span><button type="button" class="btn sm" data-edit="cancel">Annuler</button><button type="button" class="btn sm primary" data-edit="save">Enregistrer</button></div></div>`);
  body.after(box);
  const ta = $('textarea', box);
  ta.value = m.text || '';
  autosize(ta); ta.addEventListener('input', () => autosize(ta));
  ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length;
  box.scrollIntoView({ block: 'nearest' });
  const done = () => { box.remove(); el.classList.remove('editing'); refreshMsg(el._msg); $('#mainComposer:not([hidden]) textarea')?.focus({ preventScroll: true }); };
  const save = async () => {
    const text = ta.value;
    if (text === (m.text || '')) return done();
    if (!text.trim() && !m.atts?.length && !m.shared) { done(); return deleteMsg(m); }
    try {
      const enc = await encryptFor(m.channel, payloadOf(m, text));
      const updated = await decryptMsg(await patch(`/api/messages/${m.id}`, { enc, mentions: extractMentions(text, n => state.users.has(n)) }));
      el._msg = updated;
      done();
      bus.emit('update', updated);
    } catch (e) { toast(e.message); }
  };
  ta.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); }
    else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches && !inFence(ta)) { e.preventDefault(); save(); }
  });
  $('[data-edit="cancel"]', box).onclick = done;
  $('[data-edit="save"]', box).onclick = save;
}

// ---------- Barre d'actions au survol ----------
// Une seule barre pour toute l'application, posée sur le message survolé : des centaines de boutons en moins à créer.
let bar = null, barEl = null;
function showBar(el) {
  if (el === barEl && bar?.isConnected) return;
  const m = el?._msg;
  if (!m || el._opts.card || m.pending || el.classList.contains('editing') || !matchMedia('(hover: hover)').matches) return hideBar();
  hideBar();
  const saved = state.saved.has(m.id), btn = (act, ic, text, cls = '') => `<button type="button" data-act="${act}" class="${cls}" title="${text}" aria-label="${text}">${icon(ic)}</button>`;
  bar = h(`<div class="actions" role="toolbar" aria-label="Actions sur le message">
    ${recentEmoji(3, ['👍', '✅', '👀']).map(e => `<button type="button" data-quick="${esc(e)}" title="Réagir ${esc(e)}" aria-label="Réagir ${esc(e)}">${emojiHtml(e)}</button>`).join('')}
    ${btn('react', 'smile-plus', 'Ajouter une réaction')}${m.parent && !el._opts.inThread ? btn('open-parent', 'thread', 'Ouvrir le fil') : !el._opts.inThread ? btn('thread', 'thread', 'Répondre dans un fil') : ''}
    ${btn('save', saved ? 'bookmark-on' : 'bookmark', saved ? 'Retirer de Plus tard' : 'Enregistrer pour plus tard', saved ? 'on' : '')}${editable(m) ? btn('edit', 'edit', 'Modifier') : ''}
    <button type="button" data-act="more" title="Plus d’actions" aria-label="Plus d’actions" aria-haspopup="menu">${icon('more')}</button></div>`);
  barEl = el;
  el.appendChild(bar);
}
function hideBar() { if (barEl?.classList.contains('menu-open')) return; bar?.remove(); bar = barEl = null; }
document.addEventListener('pointerover', e => { if (e.pointerType === 'touch') return; const el = e.target.closest?.('.msg'); if (el) showBar(el); else if (!e.target.closest?.('.menu, .picker')) hideBar(); });
document.addEventListener('focusin', e => { const el = e.target.closest?.('.msg'); if (el) showBar(el); });

// ---------- Menu « … » ----------
function moreMenu(anchor, m, el) {
  if (m.pending) return;
  const mine = m.user === state.me, inList = !m.parent || m.broadcast, inThread = el._opts.inThread;
  el.classList.add('menu-open');
  menu(anchor, [
    { html: `<div class="quick-react">${recentEmoji(6, ['👍', '❤️', '😂', '🎉', '🙏', '🔥']).map(e => `<button type="button" data-qr="${esc(e)}" aria-label="Réagir ${esc(e)}">${emojiHtml(e)}</button>`).join('')}<button type="button" data-qr="+" aria-label="Autre réaction">${icon('smile-plus')}</button></div>` },
    !inThread && !m.parent ? { label: 'Répondre dans un fil', icon: 'thread', hint: 'T', run: () => openThread(m.id) } : null,
    m.text ? { label: 'Citer', icon: 'quote', run: () => (inThread ? quoteInThread(m.text) : bus.emit('quote', m.text)) } : null,
    !m.call ? { label: 'Transférer…', icon: 'forward', run: () => forward(m) } : null,
    '-',
    inList && !mine ? { label: 'Marquer comme non lu', icon: 'mark-unread', hint: 'U', run: () => markUnread(m) } : null,
    { label: 'Me le rappeler', icon: 'alarm', sub: () => [
      ...remindChoices().map(ch => ({ label: ch.label, hint: ch.hint, run: () => toggleSave(m, ch.run()) })),
      '-', { label: 'Choisir une date…', icon: 'clock', run: async () => { const ts = await pickDateTime({ title: 'Me le rappeler', ok: 'Programmer le rappel' }); if (ts) toggleSave(m, ts); } },
    ] },
    { label: state.saved.has(m.id) ? 'Retirer de Plus tard' : 'Enregistrer pour plus tard', icon: state.saved.has(m.id) ? 'bookmark-on' : 'bookmark', hint: 'S', run: () => toggleSave(m) },
    { label: m.pinned ? 'Désépingler' : `Épingler ${isDirect(m.channel) ? 'dans la conversation' : 'dans le canal'}`, icon: 'pin', run: () => togglePin(m) },
    '-',
    { label: 'Copier le lien', icon: 'link', run: () => { copyText(linkToMessage(m.channel, m.parent && !m.broadcast ? m.parent : m.id)); toast('Lien copié'); } },
    m.text ? { label: 'Copier le texte', icon: 'copy', run: () => { copyText(m.text); toast('Texte copié'); } } : null,
    editable(m) ? { label: 'Modifier', icon: 'edit', hint: 'E', run: () => startEdit(el) } : null,
    mine && m.poll && !m.poll.closed ? { label: 'Terminer le sondage', icon: 'check-circle', run: () => closePoll(m) } : null,
    ...(mine || isAdmin() ? ['-', { label: mine ? 'Supprimer' : 'Supprimer (modération)', icon: 'trash', danger: true, run: () => deleteMsg(m) }] : []),
  ], { align: 'end', onClose: () => { el.classList.remove('menu-open'); } });
}
document.addEventListener('click', e => {
  const q = e.target.closest('[data-qr]');
  if (!q) return;
  const el = document.querySelector('.msg.menu-open');
  closeMenu();
  if (!el?._msg) return;
  if (q.dataset.qr === '+') return openPicker(el, emoji => react(el._msg, emoji));
  addRecent(q.dataset.qr); react(el._msg, q.dataset.qr);
});

// ---------- Fichiers ----------
export async function download(ch, f) {
  try {
    const a = document.createElement('a');
    a.href = await fileUrl(ch, f); a.download = f.name || 'fichier';
    document.body.appendChild(a); a.click(); a.remove();
  } catch (err) { toast(err.message); }
}
export async function viewFile(m, id) {
  const { openViewer } = await import('../lazy/viewer.js');
  const f = m.atts.find(a => a.id === id);
  // Les images de la conversation affichée se parcourent d'une traite
  const around = kindOf(f) === 'image' && !m.pending ? $$(`${document.querySelector(`#pane .msg[data-id="${m.id}"]`) ? '#pane' : '#msgs'} .msg`).map(el => el._msg).filter(x => x?.atts && x.channel === m.channel) : [m];
  const all = (around.includes(m) ? around : [m]).flatMap(x => x.atts.filter(a => (kindOf(f) === 'image' ? kindOf(a) === 'image' : a === f)).map(a => ({ m: x, f: a })));
  openViewer(all, Math.max(0, all.findIndex(x => x.f.id === id)));
}

// ---------- Délégation ----------
on(document, 'click', '.msg [data-act], .msg [data-quick], .msg .react[data-emoji], .msg [data-user], .msg [data-vote], .msg [data-voice], .msg [data-task]', async (e, t) => {
  const el = t.closest('.msg'), m = el?._msg;
  if (!m) return;
  if (t.dataset.user) { e.preventDefault(); return openProfile(t.dataset.user, t); }
  if (t.dataset.task) return tickTask(m, Number(t.dataset.task));
  if (t.dataset.voice) return voiceAction(t, m, e);
  if (t.dataset.vote !== undefined) return vote(m, t.dataset.vote);
  if (t.dataset.quick) { addRecent(t.dataset.quick); return react(m, t.dataset.quick); }
  if (t.dataset.emoji) return react(m, t.dataset.emoji);
  const file = t.dataset.file && m.atts?.find(f => f.id === t.dataset.file);
  switch (t.dataset.act) {
    case 'react': return openPicker(t, emoji => react(m, emoji));
    case 'thread': return openThread(m.id);
    case 'open-parent': e.preventDefault(); return openThread(m.parent, m.id);
    case 'save': return toggleSave(m);
    case 'edit': return startEdit(el);
    case 'more': return moreMenu(t, m, el);
    case 'callback': return bus.emit('start-call', { ch: dmId(dmOther(m.channel)), camera: !!m.call?.video });
    case 'p-retry': return retry(m.cid);
    case 'p-drop': return discard(m.cid);
    case 'view': return viewFile(m, t.dataset.file);
    case 'download': return download(m.channel, file);
  }
});
// Ces boutons existent aussi hors des messages (notes, visionneuse)
on(document, 'click', '[data-act="copy-code"], [data-act="expand-code"], [data-act="spoiler"]', (e, t) => {
  if (t.dataset.act === 'spoiler') return t.classList.toggle('open');
  if (t.dataset.act === 'expand-code') { t.closest('.codeblock').classList.remove('long'); return t.remove(); }
  copyText(t.closest('.codeblock').querySelector('code').textContent);
  const s = t.querySelector('span');
  s.textContent = 'Copié';
  setTimeout(() => { s.textContent = 'Copier'; }, 1500);
});
// Clavier : flèches pour parcourir les messages, une lettre pour agir sur celui qui est sélectionné
document.addEventListener('keydown', e => {
  // Éléments « bouton » qui ne sont pas des <button> (mentions dans le texte) : Entrée et Espace les activent
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role="button"]:not(button)')) { e.preventDefault(); return e.target.click(); }
  const box = e.target.closest?.('#msgs, .pane-body');
  if (!box || e.target.matches('input, textarea, select, button, a, video, audio') || e.ctrlKey || e.metaKey || e.altKey) return;
  const el = e.target.closest('.msg'), m = el?._msg;
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    const all = $$('.msg', box), i = all.indexOf(el);
    const next = i < 0 ? all.at(-1) : all[i + (e.key === 'ArrowUp' ? -1 : 1)];
    if (next) { e.preventDefault(); next.focus(); next.scrollIntoView({ block: 'nearest' }); } else if (i >= 0 && e.key === 'ArrowDown') { e.preventDefault(); $('textarea', box.id === 'msgs' ? $('#mainComposer') : $('#pane'))?.focus(); }
    return;
  }
  if (!m || m.pending) return;
  const run = { r: () => openPicker(el, emoji => react(m, emoji)), t: () => openThread(m.parent || m.id, m.parent ? m.id : null), s: () => toggleSave(m), e: () => startEdit(el), u: () => m.user !== state.me && markUnread(m), delete: () => (m.user === state.me || isAdmin()) && deleteMsg(m), enter: () => moreMenu(el, m, el) }[e.key.toLowerCase()];
  if (run) { e.preventDefault(); e.stopPropagation(); run(); }
}, true);
// Clic droit sur un message : son menu d'actions (sauf sur un lien ou une sélection de texte)
document.addEventListener('contextmenu', e => {
  const el = e.target.closest('.msg');
  if (!el?._msg || el._opts?.card || e.target.closest('a,img,video,textarea') || String(getSelection())) return;
  e.preventDefault();
  moreMenu({ x: e.clientX, y: e.clientY, getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) }, el._msg, el);
});
// Téléphone : appui long pour le menu, double tape pour ❤️ ou 👍 (la réaction la plus utilisée)
let pressTimer, lastTap = { t: 0, el: null };
document.addEventListener('touchstart', e => {
  const el = e.target.closest('.msg');
  if (!el?._msg || el._opts?.card || e.target.closest('button,a,textarea,input,video,audio')) return;
  pressTimer = setTimeout(() => { lastTap.t = 0; navigator.vibrate?.(10); moreMenu(el, el._msg, el); }, 450);
  const now = Date.now();
  if (lastTap.el === el && now - lastTap.t < 320) { clearTimeout(pressTimer); lastTap.t = 0; navigator.vibrate?.(10); react(el._msg, recentEmoji(1, ['👍'])[0]); } else lastTap = { t: now, el };
}, { passive: true });
for (const t of ['touchend', 'touchmove', 'touchcancel']) document.addEventListener(t, () => clearTimeout(pressTimer), { passive: true });
on(document, 'click', '[data-huddle-join]', (e, b) => Huddle.join(b.dataset.huddleJoin));

// ---------- Lecteur des messages vocaux ----------
const SPEEDS = [1, 1.5, 2];
const voiceTotal = audio => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(audio.closest('.voice').dataset.duration) / 1000) || 0;
async function voiceAction(t, m, e) {
  const box = t.closest('.voice'), audio = $('audio', box);
  if (!audio.src) { try { audio.src = await fileUrl(m.channel, m.atts.find(f => f.id === box.dataset.file)); } catch (err) { return toast(err.message); } }
  if (t.dataset.voice === 'play') return audio.paused ? audio.play().catch(() => toast('Lecture impossible')) : audio.pause();
  if (t.dataset.voice === 'speed') {
    const next = SPEEDS[(SPEEDS.indexOf(audio.playbackRate) + 1) % SPEEDS.length] || 1;
    audio.playbackRate = next;
    t.textContent = `${next}×`.replace('.', ',');
    return;
  }
  if (t.dataset.voice === 'seek') {
    const r = t.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const go = () => { audio.currentTime = ratio * voiceTotal(audio); if (audio.paused) audio.play().catch(() => {}); };
    if (audio.readyState >= 1) go(); else audio.addEventListener('loadedmetadata', go, { once: true });
  }
}
// Les événements média ne remontent pas : on les capture au niveau du document.
const voiceOf = e => (e.target instanceof HTMLAudioElement ? e.target.closest('.voice') : null);
document.addEventListener('play', e => {
  const box = voiceOf(e); if (!box) return;
  $$('.voice audio').forEach(a => { if (a !== e.target && !a.paused) a.pause(); }); // un seul à la fois
  $('.voice-play', box).innerHTML = icon('pause');
  $('.voice-play', box).setAttribute('aria-label', 'Pause');
}, true);
for (const type of ['pause', 'ended']) {
  document.addEventListener(type, e => {
    const box = voiceOf(e); if (!box) return;
    $('.voice-play', box).innerHTML = icon('play');
    $('.voice-play', box).setAttribute('aria-label', 'Lire le message vocal');
    if (type === 'ended') { e.target.currentTime = 0; box.style.setProperty('--p', '0%'); $('.voice-time', box).textContent = fmtDur(Number(box.dataset.duration)); }
  }, true);
}
document.addEventListener('timeupdate', e => {
  const box = voiceOf(e); if (!box) return;
  const total = voiceTotal(e.target);
  box.style.setProperty('--p', `${total ? Math.min(100, e.target.currentTime / total * 100) : 0}%`);
  if (!e.target.paused) $('.voice-time', box).textContent = fmtDur(e.target.currentTime * 1000);
}, true);
// Les enregistrements WebM de Chrome n'annoncent pas leur durée : on force son calcul pour pouvoir se déplacer.
document.addEventListener('loadedmetadata', e => {
  const a = e.target;
  if (!voiceOf(e) || Number.isFinite(a.duration)) return;
  const back = () => { a.removeEventListener('timeupdate', back); a.currentTime = 0; };
  a.addEventListener('timeupdate', back);
  a.currentTime = 1e101;
}, true);

