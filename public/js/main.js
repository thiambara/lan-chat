// LAN Chat — point d'entrée du navigateur. Vanilla JS en modules natifs, aucune dépendance, aucune compilation.
//
//   lib/    outils sans état : DOM, formats, Markdown, chiffrement (e2e.js), sons, emoji
//   core/   état et bus, appels au serveur, clés, temps réel, file d'envoi, copie locale, navigation, notifications push
//   ui/     composants : barre latérale, liste de messages, zone de saisie, panneau, menus et fenêtres, profils…
//   views/  la conversation affichée, et les vues transverses (non lus, fils, activité, recherche…)
//   lazy/   ce qui ne sert pas tout de suite, chargé à la demande : visionneuse, notes, préférences, administration…
//   rtc/    appels audio et vidéo, en tête-à-tête et de groupe, partage d'écran (WebRTC)
//
// Chaque module s'abonne lui-même au bus (core/state.js) pour ce qui le concerne ; ici, seulement l'assemblage.
import { $, isMac, desktop } from './lib/dom.js';
import { E2E } from './lib/e2e.js';
import { store } from './lib/store.js';
import { setResolver } from './lib/markdown.js';
import { state, bus, groupTitle } from './core/state.js';
import { setExpiredHandler } from './core/api.js';
import { connect, disconnect, onEvent, startOffline } from './core/realtime.js';
import { startRouter, go, openConvo } from './core/router.js';
import { resume } from './core/outbox.js';
import { Offline } from './core/offline.js';
import { Push } from './core/push.js';
import { toast, topModal, menuOpen, modal } from './ui/layer.js';
import { renderSidebar, markConvoRead } from './ui/sidebar.js';
import { threadReading, openThread } from './ui/thread.js';
import { closePane, paneKind, paneIs } from './ui/pane.js';
import { openSwitcher, jumpHint } from './ui/switcher.js';
import { applyAppearance, workspaceMenu, meMenu, preferences } from './ui/settings.js';
import { showAuth, showInsecure } from './ui/auth.js';
import { confetti } from './ui/fx.js';
import { pickerOpen } from './ui/picker.js';
import { openChannel, renderTop, renderBanners, mainComposer, channelReading } from './views/channel.js';
import { openView, leaveView } from './views/lists.js';
import './ui/actions.js';
import './ui/notify.js';
import { Call } from './rtc/call.js';
import { Huddle } from './rtc/huddle.js';
import { Local } from './rtc/media.js';

applyAppearance();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyAppearance);
$('#jumpKbd').textContent = jumpHint;
setResolver({
  user: n => (state.users.has(n) ? state.users.get(n).displayName || n : null),
  channel: n => state.channels.has(n),
  emoji: n => state.emojis.get(n)?.url || null,
  get me() { return state.me; },
});
state.reading = m => channelReading(m) || threadReading(m);

// ---------- Navigation ----------
function showRoute(r) {
  const convo = r.view === 'channel';
  // Le panneau reste ouvert s'il concerne la conversation affichée (fil, détails, notes) ou une personne
  const k = paneKind();
  if ((k === 'thread' && convo && state.thread?.channel !== r.ch) || (['details', 'notes'].includes(k) && !(convo && paneIs(k, r.ch)))) closePane();
  $('#msgs').hidden = $('#mainComposer').hidden = !convo;
  $('#view').hidden = convo;
  if (convo) { leaveView(); openChannel(r.ch, r.msg); }
  else { $('#newPill').hidden = true; openView(r); }
  if (!convo || r.msg) $('#app').classList.add('in-convo');
  renderSidebar();
}
bus.on('route', showRoute);

// ---------- Temps réel -> interface ----------
let started = false;
bus.on('hello', () => {
  document.documentElement.classList.remove('booting');
  if (!started) { started = true; startRouter(); }
  else showRoute(state.route); // reconnexion : on réaffiche ce qui était à l'écran
  if (!state.stale) { resume(); Push.sync(); }
});
const visibleConvo = ch => state.route.view === 'channel' && state.route.ch === ch;
bus.on('message', m => { if ((m.text || '').includes('🎉') && m.user !== state.me && visibleConvo(m.channel) && !document.hidden) confetti(); });
bus.on('presence users', renderTop);
bus.on('rooms', () => { renderTop(); renderBanners(); });
bus.on('channel-gone', ({ name, channel }) => {
  if (visibleConvo(name)) { toast(`Tu n’as plus accès à ${channel?.kind === 'group' ? groupTitle(channel) : '#' + name}`); go({ view: 'channel', ch: 'general' }, { replace: true }); }
  if (state.thread?.channel === name || paneIs('details', name) || paneIs('notes', name)) closePane();
});
bus.on('key', ch => {
  delete state.cache[ch];
  if (visibleConvo(ch)) openChannel(ch);
  if (state.thread?.channel === ch) openThread(state.thread.id);
});
bus.on('scheduled', d => { if (d.sent) toast('Ton message programmé vient d’être envoyé'); if (d.failed) toast(`Un message programmé n’est pas parti : ${d.error || 'erreur'}`, { action: 'Voir', onAction: () => go({ view: 'drafts' }) }); });
bus.on('quote', t => mainComposer.quote(t));
bus.on('insert-text', t => mainComposer.insert(t));
bus.on('open-notes', o => import('./lazy/notes.js').then(m => m.openNotes(o)).catch(e => toast(e.message)));
bus.on('open-from-push', ({ ch, thread, msg }) => { if (ch) { openConvo(ch, thread ? null : msg); if (thread) openThread(thread, msg); } });
bus.on('new-version', () => toast('Une nouvelle version de LAN Chat est disponible', { action: 'Recharger', onAction: () => location.reload(), duration: 3600e3, key: 'version' }));
// Coupure : signalée seulement si elle dure, pour ne pas clignoter à chaque micro-coupure
let offTimer = null;
bus.on('connection', () => {
  clearTimeout(offTimer);
  if (state.connected) $('#offline').hidden = true;
  else offTimer = setTimeout(() => { $('#offline').hidden = false; }, 1500);
});
bus.on('kicked', reason => logout(reason || 'Cet appareil a été déconnecté.'));
bus.on('logout', () => logout());
onEvent('call', d => Call.onSignal(d));
onEvent('huddle', d => Huddle.onRoom(d));
onEvent('huddle-signal', d => Huddle.onSignal(d));
onEvent('rooms', list => Huddle.setRooms(list));

// ---------- Barre latérale : en-tête et pied ----------
$('#wsBtn').onclick = e => workspaceMenu(e.currentTarget);
$('#meBtn').onclick = e => meMenu(e.currentTarget);
$('#jumpBtn').onclick = () => openSwitcher();
$('#newMsgBtn').onclick = () => bus.emit('new-message');

// ---------- Raccourcis clavier ----------
function cycle(dir, unreadOnly) {
  const items = [...document.querySelectorAll('#sideNav .s-item[data-ch]')].filter(a => a.offsetParent && (!unreadOnly || a.classList.contains('unread') || a.classList.contains('active')));
  const i = items.findIndex(a => a.classList.contains('active')), next = items[(i + dir + items.length) % items.length];
  if (next && next !== items[i]) openConvo(next.dataset.ch);
}
document.addEventListener('keydown', e => {
  if (!state.ready || e.defaultPrevented) return;
  const mod = isMac ? e.metaKey : e.ctrlKey, key = e.key.toLowerCase();
  const typing = e.target.closest?.('input, textarea, select, [contenteditable]');
  const busy = topModal() || menuOpen() || pickerOpen() || $('.viewer');
  if (mod && key === 'k' && !(typing && e.target.selectionStart !== e.target.selectionEnd)) { e.preventDefault(); return e.shiftKey ? bus.emit('new-message') : openSwitcher(); }
  if (mod && e.shiftKey && key === 'm' && (Call.active() || Huddle.active())) { e.preventDefault(); return Local.toggleMute(); }
  if (mod && e.key === '/') { e.preventDefault(); return preferences('keys'); }
  if (busy) return;
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); return cycle(e.key === 'ArrowUp' ? -1 : 1, e.shiftKey); }
  if (e.key === 'Escape') {
    if (paneKind()) return closePane();
    if (state.route.view === 'channel' && !typing?.value && state.unread[state.route.ch]?.count) markConvoRead(state.route.ch);
    return;
  }
  if (typing || mod || e.altKey) return;
  if (e.key === '/') { e.preventDefault(); return $('#top [data-search]')?.focus(); }
  // Taper n'importe où envoie le texte dans la zone de saisie
  if (e.key.length === 1 && e.key !== ' ' && state.route.view === 'channel' && desktop()) $('#mainComposer .composer:not([hidden]) textarea')?.focus();
});

// ---------- Session ----------
async function begin(s) {
  Object.assign(state, { me: s.name, token: s.token, priv: s.priv, pub: s.pub });
  $('#app').hidden = false;
  connect();
  // Serveur lent ou injoignable : la dernière version connue s'affiche en attendant
  setTimeout(() => { if (!state.ready) startOffline().catch(() => {}).then(() => { if (!state.connected) bus.emit('connection'); }); }, 600);
  Push.start();
  if (s.recovered) toast('Mot de passe changé. Ta clé de récupération a servi : crées-en une nouvelle.', { action: 'Créer', onAction: () => preferences('account'), duration: 20000 });
  if (s.fresh) setTimeout(welcome, 900);
}
// Première connexion : les deux réglages qu'il vaut mieux faire tout de suite
function welcome() {
  const m = modal({ title: `Bienvenue dans ${state.workspace.name}`, sub: 'Trois choses utiles avant de commencer.',
    body: `<div class="welcome"><button type="button" class="row" data-w="recovery"><b>1</b><span class="row-text"><b>Créer ta clé de récupération</b><small>Pour ne pas perdre tes messages si tu oublies ton mot de passe.</small></span></button>
      <button type="button" class="row" data-w="push"><b>2</b><span class="row-text"><b>Activer les notifications</b><small>Pour être prévenu quand l’application est fermée.</small></span></button>
      <button type="button" class="row" data-w="profile"><b>3</b><span class="row-text"><b>Ajouter ta photo et ta fonction</b><small>Tes collègues te reconnaîtront plus vite.</small></span></button></div>`,
    foot: '<button type="button" class="btn primary" data-close>Commencer</button>' });
  m.el.addEventListener('click', async e => {
    const w = e.target.closest('[data-w]');
    if (!w) return;
    if (w.dataset.w === 'recovery') (await import('./lazy/preferences.js')).createRecovery();
    if (w.dataset.w === 'profile') (await import('./ui/profile.js')).editProfile();
    if (w.dataset.w === 'push') { try { await Push.enable(); toast('Notifications activées'); } catch (err) { return toast(err.message); } }
    w.classList.add('done');
  });
}
let leaving = false;
async function logout(reason) {
  if (leaving) return;
  leaving = true;
  disconnect();
  await Promise.race([(async () => {
    try { await fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + state.token } }); } catch {}
    await Push.forget();
  })(), new Promise(r => setTimeout(r, 2500))]);
  await Promise.all([E2E.clearSession(), Offline.clear()]).catch(() => {});
  if (!reason) store.del('drafts'); // départ volontaire : rien de lisible ne reste sur un poste partagé
  try { if (typeof reason === 'string') sessionStorage.setItem('lanchat:flash', reason); } catch {}
  location.reload();
}
setExpiredHandler(logout);

(async () => {
  if (!E2E.available()) return showInsecure();
  const s = await E2E.loadSession();
  if (s?.token && s?.priv) return begin(s);
  document.documentElement.classList.remove('booting');
  let flash = '';
  try { flash = sessionStorage.getItem('lanchat:flash') || ''; sessionStorage.removeItem('lanchat:flash'); } catch {}
  begin(await showAuth({ flash }));
})();
