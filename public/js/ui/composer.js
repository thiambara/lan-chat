// Zone de saisie (réutilisée pour le canal et le fil) : mise en forme, autocomplétion (@ # : /), commandes,
// brouillons par conversation, envoi programmé, pièces jointes, messages vocaux, sondages.
import { $, esc, icon, h, autosize, modKey, norm } from '../lib/dom.js';
import { store } from '../lib/store.js';
import { fmtFuture, fmtSize, at, nextMonday } from '../lib/format.js';
import { extractMentions, emojiHtml } from '../lib/markdown.js';
import { EMOJIS } from '../lib/emoji-data.js';
import { state, bus, isDm, isDirect, nameOf, label, people, channel, isOnline } from '../core/state.js';
import { post, patch } from '../core/api.js';
import { openConvo } from '../core/router.js';
import { ensureChannelKey, encryptFor } from '../core/keys.js';
import { send as sendMessage } from '../core/outbox.js';
import { toast, menu, modal } from './layer.js';
import { openPicker, closePicker, pickerOpen, addRecent } from './picker.js';
import { avatarHtml } from './avatar.js';
import { pickDateTime, startEdit } from './actions.js';
import { kindOf, extOf, fileColor } from './messages.js';
import { makeUpload, MAX_FILES, MAX_SIZE } from './uploads.js';
import { confetti } from './fx.js';

// ---------- Brouillons (gardés dans ce navigateur) ----------
// "conversation|parent" -> { text, ts }
let draftCache = null; // copie en mémoire ; relue si un autre onglet écrit un brouillon
addEventListener('storage', e => { if (e.key === 'lanchat:drafts') { draftCache = null; bus.emit('drafts'); } });
export const drafts = {
  all: () => draftCache || (draftCache = store.json('drafts', {})),
  get: key => drafts.all()[key]?.text || '',
  has: ch => !!drafts.all()[`${ch}|0`],
  set(key, text) {
    const all = drafts.all();
    if (text.trim()) all[key] = { text, ts: Date.now() }; else if (all[key]) delete all[key]; else return;
    store.setJson('drafts', all);
    clearTimeout(drafts.timer); // différé : ne pas redessiner la barre latérale au milieu d'un clic
    drafts.timer = setTimeout(() => bus.emit('drafts'), 350);
  },
  reset() { draftCache = null; },
};
const draftKey = t => `${t.channel}|${t.parent || 0}`;

// ---------- Commandes ----------
const setMe = body => patch('/api/me', body);
const COMMANDS = [
  { name: 'poll', args: '"Question" "Choix 1" "Choix 2"', desc: 'Créer un sondage' },
  { name: 'note', args: 'titre', desc: 'Créer une note partagée ici', local: (a, t) => { bus.emit('open-notes', { ch: t.channel, create: true, title: a }); } },
  { name: 'topic', args: 'nouveau sujet', desc: 'Changer le sujet du canal', local: async (a, t) => { if (isDirect(t.channel)) throw new Error('Un message direct n’a pas de sujet'); await patch(`/api/channels/${encodeURIComponent(t.channel)}`, { topic: a }); toast('Sujet modifié'); } },
  { name: 'call', args: '', desc: 'Appeler, ou démarrer un appel de groupe', local: (a, t) => { bus.emit('start-call', { ch: t.channel }); } },
  { name: 'status', args: '🌴 En congé', desc: 'Changer ton statut (vide pour l’effacer)', local: async a => {
    const m = a.match(/^(\p{Extended_Pictographic}(?:\ufe0f|\u200d\p{Extended_Pictographic})*)?\s*(.*)$/u);
    await setMe({ status: a ? { emoji: m?.[1] || '💬', text: m?.[2] || '' } : null }); toast(a ? 'Statut mis à jour' : 'Statut effacé'); } },
  { name: 'dnd', args: 'minutes', desc: 'Suspendre tes notifications (60 min par défaut)', local: async a => { const n = a === '0' || a === 'off' ? 0 : Math.max(1, parseInt(a, 10) || 60); await setMe({ dndUntil: n ? Date.now() + n * 60e3 : null }); toast(n ? `Notifications suspendues pendant ${n} min` : 'Notifications rétablies'); } },
  { name: 'code', args: 'texte', desc: 'Envoyer comme bloc de code', run: a => '```\n' + a + '\n```' },
  { name: 'shrug', args: '', desc: 'Ajoute ¯\\_(ツ)_/¯', run: a => `${a} ¯\\_(ツ)_/¯`.trim() },
  { name: 'flip', args: '', desc: 'Renverse la table', run: a => `${a} (╯°□°)╯︵ ┻━┻`.trim() },
  { name: 'unflip', args: '', desc: 'Remet la table en place', run: a => `${a} ┬─┬ノ( º _ ºノ)`.trim() },
  { name: 'party', args: 'texte', desc: 'Confettis pour tout le monde', run: a => `🎉 ${a || 'C’est la fête !'} 🎉` },
  { name: 'away', args: '', desc: 'Basculer absent / disponible', local: async () => { const away = !state.users.get(state.me)?.away; await setMe({ away }); toast(away ? 'Tu apparais absent' : 'Tu apparais disponible'); } },
];
const parseArgs = s => [...s.matchAll(/"([^"]+)"|“([^”]+)”|«\s*([^»]+?)\s*»|(\S+)/g)].map(m => (m[1] || m[2] || m[3] || m[4]).trim()).filter(Boolean);

const inFence = ta => ((ta.value.slice(0, ta.selectionStart).match(/```/g) || []).length % 2) === 1;

const TEMPLATE = `
  <div class="composer">
    <div class="ac" hidden role="listbox"></div>
    <div class="c-fmt" role="toolbar" aria-label="Mise en forme" hidden>
      <button type="button" class="icon-btn" data-wrap="*" title="Gras (${modKey}+B)" aria-label="Gras">${icon('bold')}</button>
      <button type="button" class="icon-btn" data-wrap="_" title="Italique (${modKey}+I)" aria-label="Italique">${icon('italic')}</button>
      <button type="button" class="icon-btn" data-wrap="~" title="Barré (${modKey}+Maj+X)" aria-label="Barré">${icon('strike')}</button>
      <button type="button" class="icon-btn" data-wrap="||" title="Texte caché" aria-label="Texte caché">${icon('eye-off')}</button>
      <span class="sep"></span>
      <button type="button" class="icon-btn" data-tool="link" title="Lien (${modKey}+K dans une sélection)" aria-label="Lien">${icon('link')}</button>
      <button type="button" class="icon-btn" data-line="- " title="Liste" aria-label="Liste">${icon('list')}</button>
      <button type="button" class="icon-btn" data-line="- [ ] " title="Cases à cocher" aria-label="Cases à cocher">${icon('check-square')}</button>
      <button type="button" class="icon-btn" data-line="> " title="Citation" aria-label="Citation">${icon('quote')}</button>
      <span class="sep"></span>
      <button type="button" class="icon-btn" data-wrap="\`" title="Code" aria-label="Code">${icon('code')}</button>
      <button type="button" class="icon-btn" data-tool="codeblock" title="Bloc de code" aria-label="Bloc de code">${icon('codeblock')}</button>
    </div>
    <div class="c-tray" hidden></div>
    <div class="rec" hidden></div>
    <textarea rows="1" aria-label="Message"></textarea>
    <div class="c-tools">
      <button type="button" class="icon-btn" data-tool="plus" title="Joindre, sondage, note…" aria-label="Joindre un fichier, créer un sondage ou une note" aria-haspopup="menu">${icon('plus')}</button>
      <button type="button" class="icon-btn" data-tool="fmt" title="Mise en forme" aria-label="Mise en forme" aria-pressed="false">${icon('type')}</button>
      <button type="button" class="icon-btn" data-tool="emoji" title="Emoji" aria-label="Emoji">${icon('smile')}</button>
      <button type="button" class="icon-btn" data-tool="mention" title="Mentionner quelqu’un" aria-label="Mentionner">${icon('at')}</button>
      <button type="button" class="icon-btn" data-tool="voice" title="Message vocal" aria-label="Enregistrer un message vocal">${icon('mic')}</button>
      <span class="spacer"></span>
      <label class="c-bc" hidden><input type="checkbox"><span></span></label>
      <div class="c-send">
        <button type="button" class="c-go" aria-label="Envoyer" title="Envoyer (Entrée)">${icon('send')}</button>
        <button type="button" class="c-later" aria-label="Programmer l’envoi" title="Programmer l’envoi" aria-haspopup="menu">${icon('chev-down', 'xs')}</button>
      </div>
    </div>
    <input type="file" multiple hidden>
  </div>
  <div class="c-under"><span class="c-typing" aria-live="polite"></span>
    <span class="c-hint"><kbd>Entrée</kbd> envoyer · <kbd>Maj</kbd> <kbd>Entrée</kbd> à la ligne</span></div>`;

const trays = new Map(); // "conversation|parent" -> pièces jointes en préparation (gardées si on change de conversation)

// opts : { target: () => ({ channel, parent }), lastOwn: () => message, scope: '#msgs', thread: bool }
export function makeComposer(host, opts) {
  host.innerHTML = TEMPLATE;
  const root = $('.composer', host);
  const ta = $('textarea', root), sendBox = $('.c-send', root), fileInput = $('input[type=file]', root);
  const ac = $('.ac', root), trayEl = $('.c-tray', root), bc = $('.c-bc', root), typingEl = $('.c-typing', host);
  if (opts.thread) { bc.hidden = false; $('.c-hint', host).remove(); }
  const c = { host, root, typingHtml: '', lastTypingPing: 0, ac: { items: [], sel: 0, range: null }, key: null };

  const tray = () => trays.get(c.key) || [];
  const refresh = () => { autosize(ta); sendBox.classList.toggle('ready', !!ta.value.trim() || tray().length > 0); };
  let draftTimer;
  const saveDraft = () => { clearTimeout(draftTimer); if (c.key) drafts.set(c.key, ta.value); };
  // Remplace une portion du texte en gardant l'historique d'annulation (Ctrl+Z)
  const replace = (from, to, text) => {
    ta.focus();
    ta.setSelectionRange(from, to);
    const done = text ? document.execCommand('insertText', false, text) : from === to || document.execCommand('delete');
    if (!done) { ta.setRangeText(text, from, to, 'end'); ta.dispatchEvent(new Event('input')); }
  };
  // Change de conversation : on range le brouillon de la précédente et on ressort celui de la nouvelle
  c.load = () => {
    const key = draftKey(opts.target());
    if (key === c.key) return;
    if (c.key) drafts.set(c.key, ta.value);
    if (root.classList.contains('recording')) import('../lazy/recorder.js').then(r => r.hold());
    c.key = key;
    ta.value = drafts.get(key);
    renderTray(); refresh(); hideAc();
  };
  c.store = () => { saveDraft(); };
  c.focus = () => { ta.focus({ preventScroll: true }); ta.selectionStart = ta.selectionEnd = ta.value.length; };
  c.setPlaceholder = p => { ta.placeholder = p; ta.setAttribute('aria-label', p); };
  c.setBroadcastLabel = l => { $('span', bc).textContent = l; };
  c.setTyping = html => { if (c.typingHtml !== html) { c.typingHtml = html; typingEl.innerHTML = html; } };
  c.insert = (text, before = '', after = '') => {
    const { selectionStart: s, selectionEnd: e, value: v } = ta;
    const sel = v.slice(s, e) || text;
    replace(s, e, before + sel + after);
    ta.setSelectionRange(s + before.length, s + before.length + sel.length);
    if (!before && !after) ta.selectionStart = ta.selectionEnd;
    refresh(); saveDraft();
  };
  c.quote = text => { const at = ta.value.length, q = text.split('\n').map(l => '> ' + l).join('\n') + '\n'; replace(at, at, (at && !ta.value.endsWith('\n') ? '\n' : '') + q); saveDraft(); };
  // Préfixe (ou retire le préfixe) des lignes sélectionnées : puces, cases à cocher, citation
  const prefixLines = p => {
    const v = ta.value, from = v.lastIndexOf('\n', ta.selectionStart - 1) + 1, to = (i => (i < 0 ? v.length : i))(v.indexOf('\n', ta.selectionEnd));
    const lines = v.slice(from, to).split('\n'), all = lines.every(l => l.startsWith(p));
    replace(from, to, lines.map(l => (all ? l.slice(p.length) : p + l)).join('\n'));
  };

  // ---------- Autocomplétion : @mention, #canal, :emoji, /commande ----------
  function acQuery() {
    const before = ta.value.slice(0, ta.selectionStart);
    let m = before.match(/^\/(\w*)$/);
    if (m) return { kind: '/', q: m[1], start: 0 };
    m = before.match(/(^|[\s(])([@#:])([\w\-.À-ÿ+]*)$/);
    if (!m || (m[2] === ':' && m[3].length < 2)) return null;
    return { kind: m[2], q: m[3], start: before.length - m[3].length - 1 };
  }
  function updateAc() {
    const query = acQuery();
    if (!query) return hideAc();
    const q = query.q.toLowerCase();
    let items = [], title = '';
    if (query.kind === '@') {
      title = 'Personnes';
      const ch = opts.target().channel;
      const c0 = channel(ch);
      const inConvo = u => isDm(ch) ? ch.includes(u) : c0?.members.includes(u);
      items = people().filter(u => u.name.toLowerCase().startsWith(q) || norm(nameOf(u.name)).split(/\s+/).some(w => w.startsWith(norm(q))))
        .sort((a, b) => inConvo(b.name) - inConvo(a.name)).slice(0, 7)
        .map(u => ({ html: `${avatarHtml(u.name, { presence: true })}<span><b>${esc(nameOf(u.name))}</b>${u.displayName ? ` <span style="color:var(--muted)">${esc(u.name)}</span>` : ''}</span>${!inConvo(u.name) && !isDm(ch) ? '<small>pas dans le canal</small>' : isOnline(u.name) ? '<small>en ligne</small>' : ''}`, value: '@' + u.name + ' ' }));
      if (!isDirect(ch) && 'tous'.startsWith(q)) items.push({ html: `<span class="s-ic">${icon('users', 'sm')}</span><span><b>@tous</b></span><small>notifie tout le canal</small>`, value: '@tous ' });
    } else if (query.kind === '#') {
      title = 'Canaux';
      items = [...state.channels.values()].filter(x => x.kind !== 'group' && !x.archived && x.name.includes(q)).sort((a, b) => b.name.startsWith(q) - a.name.startsWith(q)).slice(0, 7)
        .map(x => ({ html: `<span class="s-ic">${icon(x.private ? 'lock' : 'hash', 'sm')}</span><span><b>${esc(x.name)}</b></span>${x.topic ? `<small>${esc(x.topic.slice(0, 40))}</small>` : ''}`, value: '#' + x.name + ' ' }));
    } else if (query.kind === ':') {
      title = 'Emoji';
      items = [...state.emojis.values()].filter(e => e.name.includes(q)).slice(0, 4).map(e => ({ html: `<span class="ac-emoji">${emojiHtml(`:${e.name}:`)}</span><span>:${esc(e.name)}:</span><small>équipe</small>`, value: `:${e.name}: `, emoji: `:${e.name}:` }));
      items.push(...EMOJIS.map(e => ({ e, k: e.kw.find(k => k.startsWith(q)) })).filter(x => x.k).sort((a, b) => a.k.length - b.k.length).slice(0, 8 - items.length)
        .map(({ e, k }) => ({ html: `<span class="ac-emoji">${e.ch}</span><span>:${esc(k)}:</span>`, value: e.ch + ' ', emoji: e.ch })));
    } else {
      title = 'Commandes';
      items = COMMANDS.filter(cmd => cmd.name.startsWith(q)).map(cmd => ({ html: `<span><b>/${cmd.name}</b> <span style="color:var(--muted)">${esc(cmd.args)}</span></span><small>${esc(cmd.desc)}</small>`, value: '/' + cmd.name + ' ' }));
    }
    if (!items.length) return hideAc();
    c.ac = { items, sel: Math.min(c.ac.sel, items.length - 1), range: query };
    ac.innerHTML = `<div class="ac-title">${title}</div>` + items.map((it, i) => `<div class="ac-item${i === c.ac.sel ? ' sel' : ''}" data-i="${i}" role="option" aria-selected="${i === c.ac.sel}">${it.html}</div>`).join('');
    ac.hidden = false;
  }
  function hideAc() { ac.hidden = true; c.ac = { items: [], sel: 0, range: null }; }
  function pickAc(i) {
    const it = c.ac.items[i], r = c.ac.range;
    if (!it) return;
    if (it.emoji) addRecent(it.emoji);
    replace(r.start, ta.selectionStart, it.value);
    hideAc(); refresh(); saveDraft();
  }
  ac.addEventListener('mousedown', e => { const item = e.target.closest('.ac-item'); if (item) { e.preventDefault(); pickAc(Number(item.dataset.i)); } });

  ta.addEventListener('input', () => {
    // « :smile: » ou « :sourire: » tapé en entier devient l'emoji (les emojis de l'équipe gardent leur nom)
    const at = ta.selectionStart, code = ta.value[at - 1] === ':' && ta.value.slice(Math.max(0, at - 36), at).match(/(?:^|[\s(]):([a-z0-9_+-]{2,32}):$/i);
    const known = code && !state.emojis.has(code[1]) && EMOJIS.find(e => e.kw.includes(code[1].toLowerCase()));
    if (known) return replace(at - code[1].length - 2, at, known.ch);
    refresh(); updateAc();
    clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 400);
    const now = Date.now();
    if (ta.value.trim() && now - c.lastTypingPing > 2500) {
      c.lastTypingPing = now;
      const { channel: ch, parent } = opts.target();
      post('/api/typing', { channel: ch, parent }).catch(() => {});
    }
  });
  ta.addEventListener('click', updateAc);
  ta.addEventListener('blur', () => { if (ta.value !== drafts.get(c.key)) saveDraft(); setTimeout(hideAc, 150); });
  ta.addEventListener('keydown', e => {
    if (!ac.hidden) {
      if (e.key === 'ArrowDown') { e.preventDefault(); c.ac.sel = (c.ac.sel + 1) % c.ac.items.length; return updateAc(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); c.ac.sel = (c.ac.sel - 1 + c.ac.items.length) % c.ac.items.length; return updateAc(); }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return pickAc(c.ac.sel); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return hideAc(); }
    }
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); return c.insert('', '*', '*'); }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'i') { e.preventDefault(); return c.insert('', '_', '_'); }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'x') { e.preventDefault(); return c.insert('', '~', '~'); }
    if (mod && e.key.toLowerCase() === 'k' && ta.selectionStart !== ta.selectionEnd) { e.preventDefault(); e.stopPropagation(); return insertLink(); }
    if (e.key === 'ArrowUp' && !ta.value) {
      const m = opts.lastOwn();
      const el = m && document.querySelector(`${opts.scope} .msg[data-id="${m.id}"]`);
      if (el) { e.preventDefault(); startEdit(el); }
      return;
    }
    if (e.key !== 'Enter' || e.isComposing) return;
    // Sur téléphone, Entrée va à la ligne : on envoie avec le bouton
    if (e.shiftKey || (!mod && (inFence(ta) || !matchMedia('(pointer: fine)').matches))) return;
    // Entrée dans une liste : nouvelle puce
    const line = ta.value.slice(0, ta.selectionStart).split('\n').pop();
    // Entrée sur une puce vide : on sort de la liste
    if (/^\s*([-*•](\s+\[[ xX]\])?|\d+[.)])\s*$/.test(line) && ta.selectionStart === ta.selectionEnd) {
      e.preventDefault();
      return replace(ta.selectionStart - line.length, ta.selectionStart, '');
    }
    const bullet = line.match(/^(\s*)([-*•]|\d+[.)])(\s+\[[ xX]\])?\s+\S/);
    if (bullet && !mod) {
      e.preventDefault();
      const n = /\d/.test(bullet[2]) ? `${parseInt(bullet[2], 10) + 1}${bullet[2].slice(-1)}` : bullet[2];
      return c.insert(`\n${bullet[1]}${n}${bullet[3] ? ' [ ]' : ''} `);
    }
    e.preventDefault();
    send();
  });
  function insertLink() {
    const { selectionStart: s, selectionEnd: e2, value: v } = ta;
    const m = modal({
      title: 'Ajouter un lien',
      body: `<label class="field"><span>Texte</span><input class="l-text" value="${esc(v.slice(s, e2))}" placeholder="Le compte rendu de lundi"></label>
        <label class="field"><span>Adresse</span><input class="l-url" type="url" placeholder="https://…" inputmode="url" spellcheck="false"></label>`,
      foot: '<button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" data-ok>Ajouter</button>',
      onClose: () => ta.focus(),
    });
    const ok = () => {
      const url = $('.l-url', m.el).value.trim(), text = $('.l-text', m.el).value.trim();
      if (!/^https?:\/\/\S+$/.test(url)) return toast('L’adresse doit commencer par https://');
      m.close();
      replace(s, e2, text ? `[${text}](${url})` : url);
      refresh(); saveDraft();
    };
    $('[data-ok]', m.el).onclick = ok;
    m.el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    if (v.slice(s, e2)) requestAnimationFrame(() => $('.l-url', m.el).focus());
  }

  // ---------- Envoi ----------
  // Transforme le texte saisi en contenu à chiffrer (commandes, sondage) ; null = rien à envoyer
  async function prepare(text, target) {
    const payload = {};
    const cmd = text.match(/^\/(\w+)(?:\s([\s\S]*))?$/);
    if (cmd) {
      const found = COMMANDS.find(x => x.name === cmd[1]);
      if (!found) { toast(`Commande inconnue : /${cmd[1]}`); return null; }
      const arg = (cmd[2] || '').trim();
      if (found.local) { try { await found.local(arg, target); } catch (err) { toast(err.message); } return false; }
      if (found.name === 'poll') {
        const [question, ...options] = parseArgs(arg);
        if (!question || options.length < 2) { openPoll(target, question); return false; }
        if (options.length > 10) { toast('10 choix au maximum'); return null; }
        payload.poll = { question, options };
        text = '';
      } else text = found.run(arg);
    }
    payload.text = text;
    return payload;
  }
  async function send(at = null) {
    const original = ta.value, files = tray();
    if (!original.trim() && !files.length) return;
    const target = opts.target(), { channel: ch, parent } = target;
    const broadcast = opts.thread && $('input', bc).checked;
    if (at && files.length) return toast('Un envoi programmé ne peut pas contenir de fichier');
    const payload = await prepare(original, target);
    if (payload === null) return;
    // La zone se vide tout de suite ; le message s'affiche et part (ou attend le réseau) tout seul
    ta.value = ''; trays.delete(c.key); renderTray(); refresh(); hideAc(); drafts.set(c.key, '');
    if (payload === false) return;
    if (!isDm(ch)) await ensureChannelKey(ch).catch(() => {});
    const mentions = extractMentions(payload.text, n => state.users.has(n));
    if (at) {
      try {
        await post('/api/scheduled', { channel: ch, parent, enc: await encryptFor(ch, payload), mentions, at });
        toast(`Envoi programmé ${fmtFuture(at)}`, { action: 'Voir', onAction: () => { location.hash = '#/drafts'; } });
      } catch (e) { if (!ta.value) { ta.value = original; refresh(); saveDraft(); } toast(e.message); }
      return;
    }
    sendMessage(ch, payload, { parent, broadcast, mentions, uploads: files });
    if (/🎉/.test(payload.text || '')) confetti();
    if (broadcast) $('input', bc).checked = false;
  }
  $('.c-go', root).onclick = () => send();
  $('.c-later', root).onclick = e => {
    if (!ta.value.trim()) return toast('Écris d’abord ton message, puis choisis quand l’envoyer');
    menu(e.currentTarget, [
      { section: 'Programmer l’envoi' },
      { label: 'Demain', hint: '9:00', icon: 'clock', run: () => send(at(9, 1)) },
      { label: 'Lundi prochain', hint: '9:00', icon: 'clock', run: () => send(nextMonday(9)) },
      { label: 'Dans 1 heure', icon: 'clock', run: () => send(Date.now() + 3600e3) },
      '-',
      { label: 'Date et heure au choix…', icon: 'alarm', run: async () => { const ts = await pickDateTime({ title: 'Programmer l’envoi', ok: 'Programmer' }); if (ts) send(ts); } },
    ], { align: 'end' });
  };

  const fmt = $('.c-fmt', root), fmtBtn = $('[data-tool="fmt"]', root);
  const showFmt = on => { fmt.hidden = !on; fmtBtn.setAttribute('aria-pressed', on); fmtBtn.classList.toggle('on', on); };
  showFmt(store.get('fmt') === 'on');
  fmtBtn.onclick = () => { store.set('fmt', fmt.hidden ? 'on' : 'off'); showFmt(fmt.hidden); ta.focus(); };
  fmt.addEventListener('mousedown', e => e.preventDefault()); // garde la sélection
  root.querySelectorAll('[data-line]').forEach(b => { b.onclick = () => prefixLines(b.dataset.line); });
  root.querySelectorAll('[data-wrap]').forEach(b => { b.onclick = () => c.insert('', b.dataset.wrap, b.dataset.wrap); });
  $('[data-tool="codeblock"]', root).onclick = () => c.insert('', '```\n', '\n```');
  $('[data-tool="link"]', root).onclick = insertLink;
  $('[data-tool="mention"]', root).onclick = () => { c.insert(ta.value && !/\s$/.test(ta.value.slice(0, ta.selectionStart)) ? ' @' : '@'); updateAc(); };
  $('[data-tool="emoji"]', root).onclick = e => {
    if (pickerOpen()) return closePicker();
    openPicker(e.currentTarget, emoji => c.insert(emoji));
  };
  $('[data-tool="plus"]', root).onclick = e => {
    const target = opts.target();
    menu(e.currentTarget, [
      { label: 'Joindre des fichiers', hint: '10 max', icon: 'clip', run: () => fileInput.click() },
      { label: 'Créer un sondage', icon: 'chart', run: () => openPoll(target) },
      opts.thread ? null : { label: 'Nouvelle note partagée', icon: 'note', run: () => bus.emit('open-notes', { ch: target.channel, create: true }) },
      { label: 'Bloc de code', icon: 'codeblock', run: () => c.insert('', '```\n', '\n```') },
    ], { side: 'top' });
  };
  async function openPoll(target, question = '') {
    const { pollBuilder } = await import('../lazy/poll.js');
    const poll = await pollBuilder(question);
    if (!poll) return;
    if (!isDm(target.channel)) await ensureChannelKey(target.channel).catch(() => {});
    sendMessage(target.channel, { text: '', poll }, { parent: target.parent });
  }
  fileInput.onchange = () => { c.attach([...fileInput.files]); fileInput.value = ''; };
  ta.addEventListener('paste', e => {
    const files = [...e.clipboardData.files];
    if (files.length) {
      e.preventDefault();
      const stamp = new Date().toLocaleString('sv').replace(/[: ]/g, '-');
      return c.attach(files.map(f => (f.name === 'image.png' ? new File([f], `capture-${stamp}.png`, { type: f.type }) : f)));
    }
    // Coller une adresse sur du texte sélectionné en fait un lien
    const url = e.clipboardData.getData('text/plain').trim(), { selectionStart: s, selectionEnd: e2 } = ta;
    if (s !== e2 && /^https?:\/\/\S+$/.test(url) && !/^https?:/.test(ta.value.slice(s, e2))) { e.preventDefault(); replace(s, e2, `[${ta.value.slice(s, e2)}](${url})`); }
  });

  // ---------- Pièces jointes ----------
  c.attach = files => {
    const list = tray(), { channel: ch } = opts.target();
    for (const f of files) {
      if (list.length >= MAX_FILES) { toast(`${MAX_FILES} fichiers au maximum par message`); break; }
      if (f.size > MAX_SIZE) { toast(`« ${f.name} » dépasse 500 Mo`); continue; }
      if (!f.size) { toast(`« ${f.name} » est vide (ou c’est un dossier)`); continue; }
      list.push(makeUpload(ch, f));
    }
    trays.set(c.key, list);
    renderTray(); refresh(); ta.focus();
  };
  function renderTray() {
    const list = tray();
    trayEl.hidden = !list.length;
    trayEl.replaceChildren(...list.map(it => {
      if (!it.el) {
        const url = kindOf(it.file) === 'image' ? URL.createObjectURL(it.file) : '';
        it.el = h(`<div class="ti${url ? ' img' : ''}" title="${esc(it.file.name)}">${url ? `<img src="${url}" alt="">` : `<span class="tile" style="--fc:${fileColor(it.file.name)}">${esc(extOf(it.file.name).slice(0, 4) || 'fic')}</span><span class="finfo"><b>${esc(it.file.name)}</b><small></small></span>`}
          <i class="ti-bar"></i><button type="button" class="ti-x" aria-label="Retirer ${esc(it.file.name)}">${icon('x', 'xs')}</button></div>`);
        $('.ti-x', it.el).onclick = () => { it.cancel(); if (url) URL.revokeObjectURL(url); const l = tray(); l.splice(l.indexOf(it), 1); renderTray(); refresh(); ta.focus(); };
      }
      const paint = () => {
        it.el.style.setProperty('--p', `${it.progress * 100}%`);
        it.el.classList.toggle('done', it.done); it.el.classList.toggle('bad', !!it.error);
        const small = $('small', it.el);
        if (small) small.textContent = it.error || fmtSize(it.file.size);
      };
      it.onChange = paint; paint();
      return it.el;
    }));
  }

  // ---------- Message vocal ----------
  $('[data-tool="voice"]', root).onclick = async () => {
    const target = opts.target(), from = c.key;
    const { record } = await import('../lazy/recorder.js');
    const v = await record($('.rec', root), root);
    if (!v) return;
    if (!isDm(target.channel)) await ensureChannelKey(target.channel).catch(() => {});
    const up = makeUpload(target.channel, v.file, { voice: v.voice });
    if (!v.held) return sendMessage(target.channel, { text: '' }, { parent: target.parent, uploads: [up] });
    trays.set(from, [...(trays.get(from) || []), up]);
    if (c.key === from) { renderTray(); refresh(); }
    toast(`Message vocal gardé en brouillon dans ${label(target.channel)}`, { action: 'Y retourner', onAction: () => openConvo(target.channel) });
  };
  return c;
}

// « est en train d'écrire » sous la zone de saisie
export function typingHtml(key) {
  const now = Date.now();
  const users = [...(state.typers.get(key) || new Map())].filter(([, exp]) => exp > now).map(([u]) => u);
  if (!users.length) return '';
  const who = users.length === 1 ? `<b>${esc(nameOf(users[0]))}</b> écrit` :
    users.length === 2 ? `<b>${esc(nameOf(users[0]))}</b> et <b>${esc(nameOf(users[1]))}</b> écrivent` : 'Plusieurs personnes écrivent';
  return `<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${who}…</span>`;
}
