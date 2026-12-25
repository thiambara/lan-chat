// Notes partagées d'une conversation (panneau) : comptes rendus, listes de tâches, marches à suivre. Chiffrées comme les
// messages, enregistrées au fil de la frappe ; les cases à cocher se cochent directement dans la note.
import { $, esc, icon, h, autosize } from '../lib/dom.js';
import { renderText, toggleTask, plainPreview } from '../lib/markdown.js';
import { fmtAgo } from '../lib/format.js';
import { E2E } from '../lib/e2e.js';
import { state, bus, isMember, channel, nameOf, label, isAdmin, isDm } from '../core/state.js';
import { api, post, put, del } from '../core/api.js';
import { encryptFor, keyFor } from '../core/keys.js';
import { openPane, paneIs } from '../ui/pane.js';
import { toast, confirmBox, menu } from '../ui/layer.js';

const open = async n => { try { return { ...n, ...(await E2E.decryptPayload(await keyFor(n.channel), n.enc, n.channel)) }; } catch { return { ...n, title: 'Note chiffrée', text: '', locked: true }; } };
const seal = (ch, title, text) => encryptFor(ch, { note: true, title, text });
const canWrite = ch => isMember(ch) && !channel(ch)?.archived;
let view = null; // { ch, z, notes: Map, id, editing, dirty, timer }

const TEMPLATES = [['Note vide', 'note', '', ''], ['Liste de tâches', 'check-square', 'À faire', '- [ ] \n'], ['Compte rendu de réunion', 'users', () => `Réunion du ${new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}`, '## Présents\n\n## Points abordés\n- \n\n## Décisions\n- \n\n## À faire\n- [ ] ']];

export async function openNotes({ ch, create, title = '' }) {
  await flush();
  const z = openPane({ kind: 'notes', key: ch, title: 'Notes', sub: esc(label(ch)), onClose: flush });
  view = { ch, z, notes: new Map(), id: null };
  z.body.innerHTML = '<div class="edge"><span class="spin"></span></div>';
  const v = view;
  try {
    const { notes } = await api(`/api/notes?channel=${encodeURIComponent(ch)}`);
    for (const n of await Promise.all(notes.map(open))) v.notes.set(n.id, n);
  } catch (e) { toast(e.message); }
  if (view !== v || !paneIs('notes', ch)) return;
  if (create) return add(title, '');
  list();
}
function list() {
  const { ch, z, notes } = view;
  view.id = null;
  const all = [...notes.values()].sort((a, b) => b.updated - a.updated);
  z.body.innerHTML = `${canWrite(ch) ? `<button type="button" class="row" data-n="add"><span class="row-ic">${icon('plus')}</span><span class="row-text"><b>Nouvelle note</b></span></button>` : ''}
    ${all.map(n => { const done = (n.text.match(/^\s*[-*] \[x\]/gim) || []).length, todo = (n.text.match(/^\s*[-*] \[ \]/gm) || []).length; return `<button type="button" class="row note-row" data-id="${n.id}"><span class="row-ic">${icon(done + todo ? 'check-square' : 'note')}</span><span class="row-text"><b>${esc(n.title || 'Sans titre')}</b><small>${done + todo ? `${done}/${done + todo} faites · ` : ''}${esc(plainPreview(n.text, 60)) || 'Vide'}</small><small>${esc(nameOf(n.updatedBy))}, ${esc(fmtAgo(n.updated))}</small></span></button>`; }).join('')}
    ${all.length ? '' : '<div class="pane-empty">Aucune note ici. Un compte rendu, une liste de tâches, une marche à suivre : tout le monde peut la lire et la compléter, et elle reste facile à retrouver.</div>'}`;
  z.body.onclick = e => {
    const id = e.target.closest('[data-id]')?.dataset.id, b = e.target.closest('[data-n="add"]');
    if (id) show(id);
    if (b) menu(b, TEMPLATES.map(([l, ic, t, x]) => ({ label: l, icon: ic, run: () => add(typeof t === 'function' ? t() : t, x) })));
  };
}
async function add(title, text) {
  try {
    const n = await open(await post('/api/notes', { channel: view.ch, enc: await seal(view.ch, title, text) }));
    view.notes.set(n.id, n);
    show(n.id, true);
  } catch (e) { toast(e.message); }
}
function show(id, edit = false) {
  const { z, notes, ch } = view, n = notes.get(id), write = canWrite(ch) && !n.locked;
  Object.assign(view, { id, editing: edit, dirty: false });
  z.body.innerHTML = `<article class="note"><div class="note-bar"><button type="button" class="btn sm ghost" data-n="back">${icon('back', 'sm')}Toutes les notes</button><span class="spacer"></span><small class="note-state"></small>
      ${write ? `<button type="button" class="btn sm${edit ? ' primary' : ''}" data-n="edit">${edit ? 'Terminé' : icon('edit', 'sm') + 'Modifier'}</button><button type="button" class="icon-btn" data-n="more" aria-label="Plus d’actions">${icon('more')}</button>` : ''}</div>
    ${edit ? `<input class="note-title" maxlength="120" placeholder="Titre" aria-label="Titre de la note" value="${esc(n.title)}"><textarea class="note-text" placeholder="Écris ici. La mise en forme des messages fonctionne : # titre, - liste, - [ ] tâche, *gras*…" aria-label="Texte de la note"></textarea>`
      : `<h2>${esc(n.title || 'Sans titre')}</h2><div class="body note-body">${renderText(n.text, { tasks: write }) || '<p class="muted">Note vide.</p>'}</div>`}</article>`;
  status();
  if (edit) {
    const ta = $('.note-text', z.body), title = $('.note-title', z.body);
    ta.value = n.text;
    const size = () => autosize(ta);
    requestAnimationFrame(size);
    ta.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing) return;
      // Entrée continue la liste en cours ; sur une puce vide, elle la termine
      const at = ta.selectionStart, line = ta.value.slice(ta.value.lastIndexOf('\n', at - 1) + 1, at), li = line.match(/^(\s*)([-*]|\d+\.) (\[[ x]\] )?(.*)$/i);
      if (!li) return;
      e.preventDefault();
      if (!li[4]) ta.setRangeText('', at - line.length, at, 'end');
      else ta.setRangeText(`\n${li[1]}${/\d/.test(li[2]) ? parseInt(li[2], 10) + 1 + '.' : li[2]} ${li[3] ? '[ ] ' : ''}`, at, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input'));
    });
    const changed = () => { size(); Object.assign(n, { title: title.value.trim(), text: ta.value }); view.dirty = true; status('Modifications non enregistrées'); clearTimeout(view.timer); view.timer = setTimeout(save, 900); };
    ta.addEventListener('input', changed); title.addEventListener('input', changed);
    (n.title ? ta : title).focus();
    ta.selectionStart = ta.value.length;
  }
  z.body.onclick = async e => {
    const task = e.target.closest('[data-task]');
    if (task && write && !view.editing) { n.text = toggleTask(n.text, Number(task.dataset.task)); view.dirty = true; await save(); if (view.id === id && !view.editing) show(id); return; }
    const a = e.target.closest('[data-n]');
    if (a?.dataset.n === 'back') { await save(); list(); }
    if (a?.dataset.n === 'edit') { await save(); show(id, !view.editing); }
    if (a?.dataset.n === 'more') menu(a, [
      { label: 'Partager dans la conversation', icon: 'send', run: () => bus.emit('insert-text', `📝 *${n.title || 'Note'}*\n${n.text}`) },
      { label: 'Télécharger (.md)', icon: 'download', run: () => Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([`# ${n.title}\n\n${n.text}`], { type: 'text/markdown' })), download: `${n.title || 'note'}.md` }).click() },
      n.createdBy === state.me || isAdmin() || isDm(ch) || channel(ch)?.createdBy === state.me ? { label: 'Supprimer la note', icon: 'trash', danger: true, run: async () => { if (await confirmBox({ title: 'Supprimer cette note ?', text: 'Elle disparaît pour tout le monde.', ok: 'Supprimer', danger: true })) { view.dirty = false; del(`/api/notes/${id}`).catch(err => toast(err.message)); } } } : null,
    ], { align: 'end' });
  };
}
const status = text => { const el = view && $('.note-state', view.z.body), n = view?.notes.get(view.id); if (el && n) el.textContent = text || `${nameOf(n.updatedBy)}, ${fmtAgo(n.updated)}`; };
let saving = Promise.resolve();
function save() {
  const v = view;
  clearTimeout(v?.timer);
  if (!v?.dirty || !v.id) return saving;
  const n = v.notes.get(v.id);
  v.dirty = false;
  return (saving = saving.then(async () => {
    const { title, text } = n;
    try {
      const r = await put(`/api/notes/${n.id}`, { enc: await seal(n.channel, title, text), version: n.version });
      Object.assign(n, { version: r.version, updated: r.updated, updatedBy: r.updatedBy });
      if (view === v && v.id === n.id && !v.dirty) status('Enregistré');
    } catch (e) {
      if (e.status !== 409) { v.dirty = true; status('Non enregistré'); return toast(e.message); }
      // Quelqu'un a écrit en même temps : on garde les deux versions plutôt que d'en perdre une
      const theirs = await open(e.data.note);
      if (theirs.text !== text || theirs.title !== title) {
        await post('/api/notes', { channel: n.channel, enc: await seal(n.channel, `${title || 'Sans titre'} (copie de ${nameOf(state.me)})`, text) }).catch(() => {});
        toast(`${nameOf(theirs.updatedBy)} modifiait cette note en même temps : ta version est gardée dans une copie`, { duration: 7000 });
      }
      v.notes.set(n.id, theirs);
      if (view === v && v.id === n.id) show(n.id);
    }
  }));
}
async function flush() { if (view?.dirty) await save(); }
bus.on('note', async d => {
  if (view?.ch !== d.channel || !paneIs('notes', d.channel)) return;
  if (d.removed) { view.notes.delete(d.id); if (view.id === d.id || !view.id) list(); return; }
  if (d.updatedBy === state.me && view.notes.get(d.id)?.version >= d.version - 1 && view.id === d.id && view.editing) return; // ma propre frappe
  const n = await open(d);
  if (view.id === d.id && view.editing) { if (!view.dirty) { view.notes.set(d.id, n); show(d.id, true); } return; } // sinon le 409 tranchera
  view.notes.set(d.id, n);
  if (view.id === d.id) show(d.id); else if (!view.id) list();
});
addEventListener('pagehide', flush);
