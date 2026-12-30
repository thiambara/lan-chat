// Menus de l'espace de travail et du profil, apparence, invitation.
// Les préférences et l'administration sont dans lazy/ : chargées à la première ouverture.
import { esc, icon, modKey, copyText } from '../lib/dom.js';
import { emojiHtml } from '../lib/markdown.js';
import { store } from '../lib/store.js';
import { state, bus, nameOf, statusOf, isAdmin, user, dmId } from '../core/state.js';
import { api, patch } from '../core/api.js';
import { openConvo } from '../core/router.js';
import { menu, modal, toast, confirmBox } from './layer.js';
import { avatarHtml } from './avatar.js';
import { openProfile, editStatus, setDnd, DND_CHOICES } from './profile.js';
import { createChannel } from './details.js';

// ---------- Apparence (appliquée tout de suite, gardée dans ce navigateur) ----------
export const SIDES = [['foret', 'Forêt', '#0f2f28'], ['nuit', 'Nuit', '#131b2e'], ['aubergine', 'Aubergine', '#34193a'], ['terre', 'Terre', '#3a2418'], ['graphite', 'Graphite', '#1b1d1f'], ['clair', 'Clair', '#f1f3f2']];
export function applyAppearance() {
  const root = document.documentElement;
  const theme = store.get('theme') || 'auto';
  root.dataset.theme = theme === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;
  root.dataset.side = store.get('side') || 'foret';
  const density = store.get('density');
  if (density === 'compact') root.dataset.density = 'compact'; else delete root.dataset.density;
  const size = store.get('textsize');
  if (size && size !== 'normal') root.dataset.textsize = size; else delete root.dataset.textsize;
  const side = getComputedStyle(root).getPropertyValue('--side-bg').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', side || '#0f2f28');
}

// Le navigateur propose d'installer l'application : on garde l'occasion pour le menu
let installEvent = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; });
addEventListener('appinstalled', () => { installEvent = null; });

// ---------- Menu de l'espace de travail ----------
export function workspaceMenu(anchor) {
  menu(anchor, [
    { html: `<div class="menu-head"><img src="/icon.svg" width="36" height="36" alt=""><div><b>${esc(state.workspace.name)}</b><small>${esc(location.host)}</small></div></div>` },
    { label: 'Inviter des collègues', icon: 'user-plus', run: invite },
    installEvent ? { label: 'Installer l’application', icon: 'download', run: () => { installEvent.prompt(); installEvent = null; } } : null,
    { label: 'Créer un canal', icon: 'plus', run: () => createChannel() },
    { label: 'Parcourir les canaux', icon: 'hash', run: () => { location.hash = '#/browse'; } },
    '-',
    { label: 'Préférences', icon: 'settings', run: () => preferences() },
    { label: 'Raccourcis clavier', icon: 'info', hint: matchMedia('(pointer: coarse)').matches ? '' : `${modKey} /`, run: () => preferences('keys') },
    isAdmin() ? { label: 'Administration', icon: 'shield', run: () => admin() } : null,
  ]);
}
async function invite() {
  let code = '';
  if (isAdmin()) { try { code = (await api('/api/admin')).accessCode; } catch {} }
  const text = `Rejoins ${state.workspace.name}, notre chat d’équipe chiffré : ${location.origin}${code ? `\nCode d’accès pour créer ton compte : ${code}` : ''}`;
  const m = modal({
    title: 'Inviter des collègues',
    sub: 'Envoie-leur l’adresse du chat. Pour créer un compte, il faut aussi le code d’accès de l’espace de travail.',
    body: `<label class="field"><span>Adresse</span><div class="code-box"><code class="url">${esc(location.origin)}</code><button type="button" class="btn sm" data-copy="url">${icon('copy', 'sm')}Copier</button></div></label>
      ${code ? `<label class="field"><span>Code d’accès</span><div class="code-box"><code>${esc(code)}</code><button type="button" class="btn sm" data-copy="code">${icon('copy', 'sm')}Copier</button></div></label>`
      : '<p class="muted">Le code d’accès est connu des administrateurs de l’espace de travail.</p>'}`,
    foot: `<button type="button" class="btn" data-close>Fermer</button><button type="button" class="btn primary" data-copy="all">${icon('copy', 'sm')}Copier l’invitation</button>`,
  });
  m.el.addEventListener('click', e => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    copyText(b.dataset.copy === 'url' ? location.origin : b.dataset.copy === 'code' ? code : text);
    toast(b.dataset.copy === 'all' ? 'Invitation copiée : colle-la dans un e-mail ou un message' : 'Copié');
  });
}

// ---------- Menu du profil ----------
export function meMenu(anchor) {
  const u = user(state.me), st = statusOf(state.me);
  const dnd = (u.dndUntil || 0) > Date.now();
  menu(anchor, [
    { html: `<div class="menu-head">${avatarHtml(state.me, { presence: true })}<div><b>${esc(nameOf(state.me))}</b><small>${u.away ? 'Absent' : 'Disponible'}${st ? ` · ${emojiHtml(st.emoji || '')} ${esc(st.text || '')}` : ''}</small></div></div>` },
    { label: st ? 'Modifier le statut' : 'Définir un statut', icon: 'smile', run: editStatus },
    { label: u.away ? 'Apparaître disponible' : 'Apparaître absent', icon: 'clock', run: () => patch('/api/me', { away: !u.away }).catch(e => toast(e.message)) },
    { label: dnd ? 'Réactiver les notifications' : 'Mettre en pause les notifications', icon: dnd ? 'bell' : 'bell-off', sub: dnd ? null : () => DND_CHOICES.map(([l, f]) => ({ label: l, run: () => setDnd(f()) })), run: dnd ? () => setDnd(null) : null },
    '-',
    { label: 'Notes perso', icon: 'note', run: () => openConvo(dmId(state.me)) },
    { label: 'Profil', icon: 'user', run: () => openProfile(state.me) },
    { label: 'Préférences', icon: 'settings', run: () => preferences() },
    '-',
    { label: 'Se déconnecter', icon: 'logout', run: async () => { if (await confirmBox({ title: 'Se déconnecter ?', text: `Tu devras saisir ton mot de passe pour revenir sur ce navigateur.`, ok: 'Se déconnecter' })) bus.emit('logout'); } },
  ], { side: 'top' });
}

// Fenêtres peu utilisées : chargées seulement quand on les ouvre
export const preferences = (section = 'look') => import('../lazy/preferences.js').then(m => m.preferences(section)).catch(e => toast(e.message));
export const admin = (section = 'stats') => import('../lazy/admin.js').then(m => m.admin(section)).catch(e => toast(e.message));
bus.on('preferences', s => preferences(s));
bus.on('manage-emoji', () => preferences('emoji'));
