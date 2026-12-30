// Fil de discussion, dans le panneau de droite. Une seule zone de saisie, réutilisée d'un fil à l'autre.
import { $, h, desktop } from '../lib/dom.js';
import { plural } from '../lib/format.js';
import { state, bus, isDirect, label } from '../core/state.js';
import { api, post } from '../core/api.js';
import { decryptAll } from '../core/keys.js';
import { pendingIn } from '../core/outbox.js';
import { withLate, mergeInto } from '../core/late.js';
import { isLooking } from '../core/presence.js';
import { MsgList } from './msglist.js';
import { renderMessage, patchMessage } from './messages.js';
import { makeComposer, typingHtml } from './composer.js';
import { openPane, closePane, paneIs } from './pane.js';
import { toast } from './layer.js';
import { setupDrop } from './drop.js';

let composer = null, host = null, zones = null, list = null, parentEl = null, countEl = null, readMark = null;

export async function openThread(id, flashId) {
  if (state.thread?.id === id && paneIs('thread', id) && !state.thread.stale) {
    if (flashId && flashId !== id) list.flash(flashId); else if (desktop()) composer.focus();
    return;
  }
  let data;
  try {
    data = await withLate(async () => { const d = await api(`/api/thread/${id}`); await decryptAll([d.parent, ...d.replies]); return d; }, (d, type, v) => {
      if (type === 'update' && v.id === id) d.parent = v;
      d.replies = mergeInto(d.replies, type, v, m => m.parent === id);
    });
  }
  catch (e) { return toast(e.message); }
  const again = state.thread?.id === id && paneIs('thread', id);
  const next = { id, channel: data.parent.channel, parent: data.parent, replies: data.replies };
  if (again) { state.thread = next; return render(); } // resynchronisation : on garde l'affichage en place
  zones = openPane({ kind: 'thread', key: id, title: 'Fil de discussion', sub: label(next.channel), onClose: onClosed });
  state.thread = next; // après openPane, qui referme le fil précédent
  readMark = state.threadUnread.has(id) ? state.reads['t:' + id] || 0 : null;
  if (!composer) {
    host = h('<div class="composer-host"></div>');
    composer = makeComposer(host, {
      target: () => ({ channel: state.thread?.channel, parent: state.thread?.id }),
      lastOwn: () => (state.thread?.replies || []).filter(m => m.user === state.me).at(-1),
      scope: '#pane', thread: true,
    });
    setupDrop($('#pane'), () => composer, () => !!state.thread);
  }
  zones.foot.appendChild(host);
  composer.setPlaceholder('Répondre…');
  composer.setBroadcastLabel(`Aussi dans ${isDirect(next.channel) ? 'la conversation' : '#' + next.channel}`);
  composer.load();
  list?.destroy();
  list = new MsgList(zones.body, { inThread: true, onStick: s => { if (s) markThreadRead(); } });
  parentEl = null; countEl = null;
  render();
  if (readMark !== null && list.newLine && list.distance() > 0) list.newLine.scrollIntoView({ block: 'center' });
  bus.emit('thread');
  markThreadRead();
  if (flashId && flashId !== id) list.flash(flashId);
  if (desktop()) composer.focus();
}
function onClosed() {
  composer?.store(); // range le brouillon
  state.thread = null;
  list?.destroy(); list = null; zones = null;
  bus.emit('thread');
}
export const closeThread = () => { if (paneIs('thread')) closePane(); };

function render() {
  const t = state.thread;
  if (!t || !list) return;
  if (!parentEl) { parentEl = renderMessage(t.parent, false, { inThread: true, isParent: true }); countEl = h('<div class="th-count"></div>'); }
  else patchMessage(parentEl, t.parent);
  countEl.textContent = t.replies.length ? plural(t.replies.length, 'réponse', 'réponses') : 'Aucune réponse pour l’instant';
  list.render([...t.replies, ...pendingIn(t.channel, t.id)], { top: [parentEl, countEl], readMark });
}
export const threadReading = m => !!state.thread && state.thread.id === m.parent && !!list?.stick && isLooking();
export function markThreadRead() {
  const t = state.thread;
  if (!t || !list?.stick || !isLooking()) return;
  const last = t.replies.at(-1);
  if (state.threadUnread.delete(t.id)) bus.emit('unread');
  if (last && last.id > (state.reads['t:' + t.id] || 0)) {
    state.reads['t:' + t.id] = last.id;
    post('/api/read', { key: 't:' + t.id, id: last.id }).catch(() => {});
  }
}

// ---------- Temps réel ----------
function add(m) {
  const t = state.thread;
  if (!t || t.id !== m.parent || t.replies.some(x => x.id === m.id)) return;
  t.replies.push(m);
  if (m.user === state.me) list.stick = true;
  render();
  markThreadRead();
}
bus.on('message', m => { if (m.parent) add(m); });
bus.on('sent', ({ message: m }) => { if (m?.parent) add(m); else render(); });
bus.on('pending', m => { if (m.parent && m.parent === state.thread?.id) { if (!list.items.has(m.cid)) list.stick = true; render(); } });
bus.on('update', m => {
  const t = state.thread;
  if (!t) return;
  if (t.id === m.id) t.parent = m;
  const i = t.replies.findIndex(x => x.id === m.id);
  if (i >= 0) t.replies[i] = { ...m, cid: t.replies[i].cid };
  if (i >= 0 || t.id === m.id) render();
});
bus.on('delete', ({ id, parent }) => {
  const t = state.thread;
  if (!t) return;
  if (t.id === id) { closePane(); toast('Le fil a été supprimé'); }
  else if (t.id === parent) { t.replies = t.replies.filter(r => r.id !== id); render(); }
});
bus.on('purge', ({ ids }) => {
  const t = state.thread;
  if (!t) return;
  if (ids.includes(t.id)) return closePane();
  t.replies = t.replies.filter(r => !ids.includes(r.id));
  render();
});
bus.on('resync', () => { if (state.thread) { state.thread.stale = true; openThread(state.thread.id); } });
bus.on('saved emojis users', () => render());
bus.on('emojis users', () => { list?.repaint(); if (parentEl && state.thread) patchMessage(parentEl, state.thread.parent); });
const typing = () => { if (composer && state.thread) composer.setTyping(typingHtml(`${state.thread.channel}|${state.thread.id}`)); };
bus.on('typing', typing);
setInterval(typing, 1500);
export const quoteInThread = text => composer?.quote(text);
