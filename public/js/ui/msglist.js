// Une liste de messages (conversation ou fil) : regroupement par jour et par auteur, ligne « Nouveaux », accusés de
// lecture, défilement collé en bas. Chaque rendu réutilise les éléments déjà à l'écran : seul ce qui change est touché.
import { esc, h } from '../lib/dom.js';
import { fmtDay, fmtFull } from '../lib/format.js';
import { state, nameOf } from '../core/state.js';
import { renderMessage, patchMessage, isCont, progressOf } from './messages.js';
import { avatarHtml } from './avatar.js';

const keyOf = m => m.cid || m.id;
// Place `nodes` dans `parent`, dans cet ordre, en ne déplaçant que ce qui doit l'être
function arrange(parent, nodes) {
  let at = parent.firstChild;
  for (const n of nodes) {
    if (n === at) at = at.nextSibling; else parent.insertBefore(n, at);
  }
  while (at) { const next = at.nextSibling; at.remove(); at = next; }
}

export class MsgList {
  // opts : { inThread, onStick(bool) }
  constructor(box, opts = {}) {
    this.box = box;
    this.opts = opts;
    this.inner = h('<div class="ml"></div>');
    this.items = new Map(); // clé -> élément
    this.days = new Map();
    this.stick = true;
    box.replaceChildren(this.inner);
    this.onScroll = () => {
      const s = this.distance() < 120;
      if (s !== this.stick) { this.stick = s; opts.onStick?.(s); }
    };
    box.addEventListener('scroll', this.onScroll, { passive: true });
    // Une image qui se charge, la zone de saisie qui grandit… : on reste en bas si on y était
    this.ro = new ResizeObserver(() => { if (this.stick) this.toBottom(); });
    this.ro.observe(this.inner);
    this.ro.observe(box);
  }
  distance() { return this.box.scrollHeight - this.box.scrollTop - this.box.clientHeight; }
  toBottom(smooth = false) { this.stick = true; this.box.scrollTo({ top: this.box.scrollHeight, behavior: smooth ? 'smooth' : 'instant' }); }
  destroy() { this.ro.disconnect(); this.box.removeEventListener('scroll', this.onScroll); }
  el(id) { return this.inner.querySelector(`.msg[data-id="${id}"]`); }

  // top / bottom : éléments placés avant et après les messages. readMark : dernier message lu (ligne « Nouveaux »).
  // seen : Map(id du message -> [pseudos qui ont lu jusque-là]). anchor : garder ce qui est à l'écran au même endroit.
  render(messages, { top = [], bottom = [], readMark = null, seen = null, anchor = !this.stick, fresh = false } = {}) {
    const keep = anchor ? this.firstVisible() : null;
    const days = [], items = new Map();
    let day = null, prev = null, marked = false;
    this.newLine = null;
    for (const m of messages) {
      const d = new Date(m.ts).toDateString();
      if (!day || day.id !== d) {
        day = { id: d, ts: m.ts, nodes: [] };
        days.push(day);
        prev = null;
      }
      if (!marked && readMark !== null && typeof m.id === 'number' && m.id > readMark && m.user !== state.me) {
        marked = true;
        this.newLine = this.line = this.line || h('<div class="new-line" role="separator"><span>Nouveaux</span></div>');
        day.nodes.push(this.newLine);
        prev = null; // le premier message non lu affiche toujours son en-tête
      }
      const cont = isCont(m, prev, this.opts), key = keyOf(m);
      let el = fresh ? null : this.items.get(key);
      if (!el) {
        el = renderMessage(m, cont, { inThread: this.opts.inThread });
        if (this.ready && m.ts > Date.now() - 20e3) el.classList.add('new');
      } else if (el._msg !== m || el._cont !== cont || el._v !== version(m)) patchMessage(el, m, cont);
      el._v = version(m);
      items.set(key, el);
      day.nodes.push(el);
      if (seen?.has(m.id)) day.nodes.push(this.seenEl(m.id, seen.get(m.id)));
      prev = m;
    }
    this.items = items;
    const groups = days.map(({ id, ts, nodes }) => {
      const g = this.days.get(id) || h(`<section class="dgroup"><div class="day" title="${esc(fmtFull(ts).split(' à ')[0])}"><span></span></div></section>`);
      const text = fmtDay(ts), span = g.firstElementChild.firstElementChild;
      if (span.textContent !== text) span.textContent = text;
      arrange(g, [g.firstElementChild, ...nodes]);
      return [id, g];
    });
    this.days = new Map(groups);
    arrange(this.inner, [...top, ...groups.map(([, g]) => g), ...bottom]);
    this.ready = true;
    if (keep?.el.isConnected) this.box.scrollTop += keep.el.getBoundingClientRect().top - keep.top;
    else if (this.stick) this.toBottom();
  }
  seenEl(id, users) {
    const el = (this.seen = this.seen || new Map()).get(id) || h('<div class="seen"></div>');
    this.seen.set(id, el);
    const html = users.length === 1 && this.opts.single ? '<span>Vu</span>' : users.slice(0, 8).map(u => avatarHtml(u)).join('');
    if (el._html !== html) { el._html = html; el.innerHTML = html; el.title = `Vu par ${users.map(nameOf).join(', ')}`; }
    return el;
  }
  firstVisible() {
    const top = this.box.getBoundingClientRect().top;
    for (const el of this.items.values()) {
      const r = el.getBoundingClientRect();
      if (r.bottom > top) return { el, top: r.top };
    }
    return null;
  }
  flash(id) {
    const el = this.el(id);
    if (!el) return false;
    this.stick = false;
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
    return true;
  }
  // Redessine les messages affichés (nom changé, emoji ajouté…)
  repaint(test = () => true) { for (const el of this.items.values()) if (test(el._msg)) patchMessage(el, el._msg); }
}
// Ce qui change l'apparence d'un message sans que l'objet change
const version = m => `${state.saved.has(m.id)}|${state.threadUnread.has(m.id)}|${m.failed || ''}|${m.pending ? 1 + progressOf(m) : 0}|${state.thread?.id === m.id}`;
