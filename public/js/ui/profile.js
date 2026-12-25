// Profils : fiche d'une personne (panneau), modifier son profil et sa photo, statut, pause des notifications.
import { $, esc, icon, copyText } from '../lib/dom.js';
import { fmtDay, fmtFuture, at, endOfDay } from '../lib/format.js';
import { E2E } from '../lib/e2e.js';
import { state, bus, user, nameOf, statusOf, isDnd, dmId, presenceOf } from '../core/state.js';
import { patch, put } from '../core/api.js';
import { openConvo } from '../core/router.js';
import { openPane, paneIs } from './pane.js';
import { modal, toast, busy } from './layer.js';
import { avatarHtml } from './avatar.js';
import { openPicker } from './picker.js';
import { emojiHtml } from '../lib/markdown.js';

const ROLE = { owner: 'Propriétaire', admin: 'Admin', member: '' };

export function openProfile(name) {
  if (!state.users.has(name)) return toast(`${name} n’a pas de compte`);
  const u = user(name), me = name === state.me, st = statusOf(name);
  const z = openPane({ kind: 'profile', key: name, title: 'Profil' });
  const presence = isDnd(name) ? `Ne pas déranger jusqu’à ${fmtFuture(u.dndUntil).replace(/^aujourd’hui à /, '')}` : presenceOf(name);
  const shared = [...state.channels.values()].filter(c => c.kind !== 'group' && !c.archived && c.name !== 'general' && c.members.includes(name) && c.members.includes(state.me));
  const act = (p, ic, text, cls = '') => `<button type="button" class="btn${cls}" data-p="${p}">${icon(ic, 'sm')}${text}</button>`;
  z.body.innerHTML = `<div class="profile">
      ${avatarHtml(name, { presence: true, size: 's96' })}
      <h2>${esc(nameOf(name))}</h2>
      ${u.title ? `<div class="p-title">${esc(u.title)}</div>` : ''}
      ${st ? `<div class="p-status"><span>${emojiHtml(st.emoji || '💬')}</span><span>${esc(st.text || '')}</span>${st.until ? `<small>· jusqu’à ${esc(fmtFuture(st.until))}</small>` : ''}</div>` : ''}
      <div class="p-meta">${esc(presence)}${u.deactivated ? ' · compte désactivé' : ''}</div>
      <div class="p-actions">${me ? act('edit', 'edit', 'Modifier') + act('status', 'smile', 'Statut') + act('dm', 'note', 'Notes perso')
        : act('dm', 'thread', 'Message', ' primary') + (u.deactivated ? '' : act('call', 'phone', 'Appel') + act('video', 'video', 'Vidéo'))}</div>
    </div>
    <div class="sect"><h3>Pseudo</h3><p>@${esc(name)} <button type="button" class="icon-btn sm" data-p="copy" title="Copier le pseudo" aria-label="Copier le pseudo">${icon('copy', 'sm')}</button>${ROLE[u.role] ? `<span class="role${u.role === 'owner' ? ' owner' : ''}">${ROLE[u.role]}</span>` : ''}</p></div>
    <div class="sect"><h3>Membre depuis</h3><p>${u.created ? esc(fmtDay(u.created)) : '—'}</p></div>
    ${shared.length && !me ? `<div class="sect"><h3>Canaux en commun</h3><p class="tags">${shared.slice(0, 12).map(c => `<a class="chip" href="#/c/${encodeURIComponent(c.name)}">${icon(c.private ? 'lock' : 'hash', 'xs')}${esc(c.name)}</a>`).join('')}</p></div>` : ''}
    ${me ? '' : `<div class="sect"><h3>Code de sécurité</h3><p class="muted" data-safety>Calcul…</p><p class="muted note">Comparez-le de vive voix : s’il est identique chez vous deux, personne ne s’est glissé dans votre conversation chiffrée.</p></div>`}`;
  z.body.onclick = e => {
    const run = { dm: () => openConvo(dmId(name)), call: () => bus.emit('start-call', { ch: dmId(name) }), video: () => bus.emit('start-call', { ch: dmId(name), camera: true }),
      edit: editProfile, status: editStatus, copy: () => { copyText('@' + name); toast('Pseudo copié'); } }[e.target.closest('[data-p]')?.dataset.p];
    run?.();
  };
  if (!me && u.pub) E2E.safetyNumber(state.pub, u.pub).then(n => { const el = $('[data-safety]', z.body); if (el) el.innerHTML = `<code class="safety-code">${n}</code>`; });
}
// La fiche ouverte suit les changements de la personne (statut, présence, photo)
bus.on('users', name => { if (paneIs('profile', name)) openProfile(name); });

// ---------- Mon profil ----------
// Photo : recadrée en carré et réduite à 256 px dans le navigateur avant l'envoi
// Emoji de l'équipe : même principe, sans recadrage et en gardant la transparence
export async function resizeImage(file, max = 256, square = true) {
  const bmp = await createImageBitmap(file).catch(() => { throw new Error('Image illisible'); });
  const side = Math.min(bmp.width, bmp.height), k = Math.min(1, max / (square ? side : Math.max(bmp.width, bmp.height)));
  const w = Math.max(1, Math.round((square ? side : bmp.width) * k)), hgt = Math.max(1, Math.round((square ? side : bmp.height) * k));
  const cv = Object.assign(document.createElement('canvas'), { width: w, height: hgt });
  cv.getContext('2d').drawImage(bmp, square ? (bmp.width - side) / 2 : 0, square ? (bmp.height - side) / 2 : 0, square ? side : bmp.width, square ? side : bmp.height, 0, 0, w, hgt);
  const webp = cv.toDataURL('image/webp', 0.86);
  return webp.startsWith('data:image/webp') ? webp : cv.toDataURL(square ? 'image/jpeg' : 'image/png', 0.86);
}
export function editProfile() {
  const u = user(state.me);
  const m = modal({
    title: 'Modifier ton profil',
    body: `<div class="avatar-edit"><span data-av>${avatarHtml(state.me)}</span><div style="display:grid;gap:6px;justify-items:start">
        <button type="button" class="btn sm" data-photo>${icon('image', 'sm')}Changer la photo</button>
        ${u.avatar ? '<button type="button" class="link-btn" data-nophoto style="font-size:13px">Retirer la photo</button>' : ''}
        <input type="file" accept="image/*" hidden></div></div>
      <label class="field"><span>Nom complet</span><input name="displayName" maxlength="60" value="${esc(u.displayName)}" placeholder="Awa Ndiaye" autocomplete="name"><small>C’est ce que verront tes collègues. Ton pseudo @${esc(state.me)} reste le même.</small></label>
      <label class="field"><span>Fonction</span><input name="title" maxlength="80" value="${esc(u.title)}" placeholder="Développeuse front, Comptabilité…"></label>`,
    foot: '<button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" data-ok>Enregistrer</button>',
  });
  const input = $('input[type=file]', m.el);
  $('[data-photo]', m.el).onclick = () => input.click();
  input.onchange = async () => {
    const f = input.files[0];
    if (!f) return;
    try {
      await put('/api/me/avatar', { image: await resizeImage(f, 256) });
      $('[data-av]', m.el).innerHTML = avatarHtml(state.me);
      toast('Photo mise à jour');
    } catch (e) { toast(e.message || 'Image illisible'); }
  };
  $('[data-nophoto]', m.el)?.addEventListener('click', async () => {
    await put('/api/me/avatar', { image: null }).catch(e => toast(e.message));
    $('[data-av]', m.el).innerHTML = avatarHtml(state.me);
  });
  const ok = $('[data-ok]', m.el);
  ok.onclick = () => busy(ok, async () => {
    try {
      await patch('/api/me', { displayName: $('[name=displayName]', m.el).value, title: $('[name=title]', m.el).value });
      m.close(); toast('Profil enregistré');
    } catch (e) { toast(e.message); }
  });
}

// ---------- Statut ----------
const PRESETS = [
  { emoji: '📅', text: 'En réunion', until: () => Date.now() + 3600e3, hint: '1 heure' },
  { emoji: '🚗', text: 'En déplacement', until: () => Date.now() + 2 * 3600e3, hint: '2 heures' },
  { emoji: '🍽️', text: 'En pause déjeuner', until: () => Date.now() + 3600e3, hint: '1 heure' },
  { emoji: '🤒', text: 'Malade', until: endOfDay, hint: 'aujourd’hui' },
  { emoji: '🏠', text: 'En télétravail', until: endOfDay, hint: 'aujourd’hui' },
  { emoji: '🌴', text: 'En congé', until: () => null, hint: '' },
];
const CLEAR = [
  ['Ne pas effacer', () => null], ['30 minutes', () => Date.now() + 30 * 60e3], ['1 heure', () => Date.now() + 3600e3],
  ['4 heures', () => Date.now() + 4 * 3600e3], ['Aujourd’hui', endOfDay], ['Cette semaine', () => at(23, (7 - new Date().getDay()) % 7)],
];
export function editStatus() {
  const cur = statusOf(state.me);
  let emoji = cur?.emoji || '💬';
  const m = modal({
    title: 'Ton statut',
    body: `<div class="status-input"><button type="button" class="emoji-btn" data-emoji aria-label="Choisir un emoji">${emojiHtml(emoji)}</button>
        <input class="input" name="text" maxlength="100" value="${esc(cur?.text || '')}" placeholder="Quoi de neuf ?" autocomplete="off"></div>
      <label class="field" style="margin-top:12px"><span>Effacer après</span><select name="clear">${CLEAR.map(([l], i) => `<option value="${i}">${l}</option>`).join('')}</select></label>
      ${cur ? '' : `<div class="mi-label" style="padding-left:0">Suggestions</div><div class="status-presets">${PRESETS.map((p, i) => `<button type="button" data-preset="${i}"><span>${p.emoji}</span><span>${esc(p.text)}</span>${p.hint ? `<small>· ${p.hint}</small>` : ''}</button>`).join('')}</div>`}`,
    foot: `${cur ? '<button type="button" class="btn ghost" data-clear>Effacer le statut</button><span class="spacer"></span>' : ''}<button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" data-ok>Enregistrer</button>`,
  });
  const save = async status => {
    try { await patch('/api/me', { status }); m.close(); toast(status ? 'Statut mis à jour' : 'Statut effacé'); }
    catch (e) { toast(e.message); }
  };
  const eb = $('[data-emoji]', m.el);
  eb.onclick = () => openPicker(eb, x => { emoji = x; eb.innerHTML = emojiHtml(x); }); // l'événement est terminé quand on choisit : garder le bouton
  m.el.querySelectorAll('[data-preset]').forEach(b => { b.onclick = () => { const p = PRESETS[b.dataset.preset]; save({ emoji: p.emoji, text: p.text, until: p.until() }); }; });
  $('[data-clear]', m.el)?.addEventListener('click', () => save(null));
  $('[data-ok]', m.el).onclick = () => {
    const text = $('[name=text]', m.el).value.trim();
    save(text || emoji !== '💬' ? { emoji, text, until: CLEAR[$('[name=clear]', m.el).value][1]() } : null);
  };
}

// Pause des notifications
export const DND_CHOICES = [
  ['30 minutes', () => Date.now() + 30 * 60e3], ['1 heure', () => Date.now() + 3600e3], ['2 heures', () => Date.now() + 2 * 3600e3],
  ['Jusqu’à demain', () => at(9, 1)], ['Jusqu’à lundi', () => { const d = new Date(); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); d.setHours(9, 0, 0, 0); return d.getTime(); }],
];
export async function setDnd(until) {
  try {
    await patch('/api/me', { dndUntil: until });
    toast(until ? `Notifications en pause ${fmtFuture(until).replace(/^aujourd’hui /, '')}` : 'Notifications réactivées');
  } catch (e) { toast(e.message); }
}
bus.on('edit-status', editStatus);
