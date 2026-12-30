// Détails d'une conversation (panneau) : à propos, membres, épinglés, fichiers. Création d'un canal, sujet, départ,
// messages éphémères, archivage, suppression.
import { $, esc, icon, h } from '../lib/dom.js';
import { fmtOn } from '../lib/format.js';
import { state, bus, channel, isMember, nameOf, isAdmin, user, people, prefOf, isDm, isSelf, isGroup, dmOther, dmId, label, groupTitle, retentionOf } from '../core/state.js';
import { api, post, patch, del } from '../core/api.js';
import { decryptAll } from '../core/keys.js';
import { send } from '../core/outbox.js';
import { go, openConvo } from '../core/router.js';
import { openPane, paneIs, closePane } from './pane.js';
import { modal, toast, confirmBox, promptBox, busy, menu } from './layer.js';
import { avatarHtml } from './avatar.js';
import { renderMessage, kindOf } from './messages.js';
import { openProfile } from './profile.js';
import { setPref, sectionMenu } from './sidebar.js';
import { fileRow, openMessage } from '../views/lists.js';

const HOUR = 3600e3, DAY = 24 * HOUR;
const RETENTION = [[0, 'Jamais'], [HOUR, '1 heure'], [8 * HOUR, '8 heures'], [DAY, '24 heures'], [7 * DAY, '7 jours'], [30 * DAY, '30 jours'], [90 * DAY, '90 jours'], [365 * DAY, '1 an']];
export const durationLabel = ms => RETENTION.find(([v]) => v === ms)?.[1] || (ms % DAY === 0 ? `${ms / DAY} jours` : `${Math.round(ms / HOUR)} heures`);
const canManage = c => isAdmin() || c.createdBy === state.me;
const enc = encodeURIComponent;
let tab = 'about', shown = null;

const titleOf = ch => (isSelf(ch) ? 'Ton espace perso' : label(ch));
const subOf = ch => { const c = channel(ch); return isDm(ch) ? 'Message direct' : c.kind === 'group' ? `Groupe · ${c.members.length} personnes` : c.private ? 'Canal privé' : 'Canal public'; };
export function openDetails(ch, which = 'about', edit = false) {
  const c = channel(ch);
  if (!isDm(ch) && !c) return;
  tab = which;
  const z = openPane({ kind: 'details', key: ch, title: titleOf(ch), sub: subOf(ch) });
  const tabs = [['about', 'À propos'], ...(isDm(ch) ? [] : [['members', 'Membres']]), ['pins', 'Épinglés'], ['files', 'Fichiers']];
  z.body.innerHTML = `<div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}">${l}<small></small></button>`).join('')}</div><div data-tabbody></div>`;
  shown = { ch, z };
  $('.tabs', z.body).onclick = e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; refresh(); } };
  refresh();
  if (edit && which === 'about') isGroup(ch) ? renameGroup(ch) : editAbout(ch);
  if (edit && which === 'members') addMembers(ch);
}
function refresh() {
  if (!shown || !paneIs('details', shown.ch)) return;
  const { ch, z } = shown, c = channel(ch);
  if (!isDm(ch) && !c) return closePane();
  $('h2', z.head).textContent = titleOf(ch);
  $('small', z.head).textContent = subOf(ch);
  for (const b of z.body.querySelectorAll('[data-tab]')) { b.classList.toggle('on', b.dataset.tab === tab); b.setAttribute('aria-selected', b.dataset.tab === tab); }
  const n = $('[data-tab="members"] small', z.body);
  if (n) n.textContent = c.members.filter(x => !user(x).deactivated).length;
  const el = h('<div data-tabbody></div>'); // élément neuf : pas d'écouteurs qui s'accumulent
  $('[data-tabbody]', z.body).replaceWith(el);
  ({ about, members, pins, files }[tab])(ch, el);
}
// Temps réel : le panneau suit les changements
bus.on('channel-changed', ch => { if (shown?.ch === ch && ['about', 'members'].includes(tab)) refresh(); });
bus.on('prefs', () => { if (tab === 'about') refresh(); });
bus.on('update', m => { if (tab === 'pins' && shown?.ch === m.channel) refresh(); });
bus.on('open-details', ch => openDetails(ch));

const toggle = (a, on, title, text) => `<label class="check switch-row"><span><b>${title}</b><small>${text}</small></span><input type="checkbox" class="switch" role="switch" data-a="${a}" ${on ? 'checked' : ''}></label>`;
function about(ch, el) {
  const c = channel(ch), member = isMember(ch), pref = prefOf(ch), group = c?.kind === 'group', edit = member && !c?.archived;
  const link = (a, t) => (edit ? `<button type="button" class="link-btn" data-a="${a}">${t}</button>` : '');
  const manage = isDm(ch) || group || (c && canManage(c));
  let html = '';
  if (isDm(ch) && !isSelf(ch)) html += `<button type="button" class="row" data-a="profile">${avatarHtml(dmOther(ch), { presence: true, size: 's40' })}<span class="row-text"><b>${esc(nameOf(dmOther(ch)))}</b><small>Voir le profil</small></span>${icon('chev-right', 'sm')}</button>`;
  if (group) html += `<div class="sect"><h3>Nom du groupe ${link('rename', 'Modifier')}</h3><p class="${c.title ? '' : 'muted'}">${esc(c.title || 'Sans nom : les prénoms des membres sont affichés')}</p></div>`;
  if (c && !group) html += `<div class="sect"><h3>Sujet ${link('topic', 'Modifier')}</h3><p class="${c.topic ? '' : 'muted'}">${c.topic ? esc(c.topic) : 'Aucun sujet'}</p></div>
    <div class="sect"><h3>Description ${link('about', 'Modifier')}</h3><p class="${c.description ? '' : 'muted'}">${c.description ? esc(c.description) : 'Aucune description'}</p></div>`;
  if (c) html += `<div class="sect"><h3>Créé</h3><p>${c.created ? esc(fmtOn(c.created)[0].toUpperCase() + fmtOn(c.created).slice(1)) : '—'}${c.createdBy ? `, par ${esc(nameOf(c.createdBy))}` : ''}</p></div>`;
  if (member) {
    html += `<div class="sect"><h3>Pour toi</h3>
      ${isSelf(ch) ? '' : toggle('mute', pref.muted, 'Sourdine', isDm(ch) || group ? 'Ni pastille ni notification.' : 'Ni pastille ni notification, sauf si on te mentionne.')}
      ${toggle('star', pref.starred, 'Favori', 'Affiché en haut de ta barre latérale.')}
      <button type="button" class="row flat" data-a="section"><span class="row-text"><b>Section</b><small>${esc(pref.section || 'Aucune')}</small></span>${icon('chev-right', 'sm')}</button></div>
    <div class="sect"><h3>${icon('timer', 'sm')} Messages éphémères</h3>
      <label class="field"><select data-a="retention" ${manage ? '' : 'disabled'} aria-label="Effacer les messages après">${RETENTION.concat(RETENTION.some(([v]) => v === retentionOf(ch)) ? [] : [[retentionOf(ch), durationLabel(retentionOf(ch))]]).map(([v, l]) => `<option value="${v}" ${v === retentionOf(ch) ? 'selected' : ''}>${v ? 'Effacer après ' + l : 'Garder tous les messages'}</option>`).join('')}</select>
      <small>${manage ? 'Passé ce délai, messages et fichiers sont supprimés du serveur pour tout le monde. Les messages envoyés avant l’activation sont gardés.' : 'Seuls la personne qui a créé le canal et les admins peuvent changer ce réglage.'}</small></label></div>
    <div class="sect"><h3>Historique</h3><div class="btn-row"><button type="button" class="btn sm" data-a="date">${icon('calendar', 'sm')}Aller à une date</button><button type="button" class="btn sm" data-a="export">${icon('export', 'sm')}Exporter</button></div></div>`;
  }
  if (c) html += `<div class="sect btn-row">
      ${member ? '' : '<button type="button" class="btn primary" data-a="join">Rejoindre le canal</button>'}
      ${member && ch !== 'general' ? `<button type="button" class="btn" data-a="leave">${icon('door', 'sm')}Quitter ${group ? 'le groupe' : 'le canal'}</button>` : ''}
      ${canManage(c) && ch !== 'general' && !group ? `<button type="button" class="btn" data-a="archive">${icon('archive', 'sm')}${c.archived ? 'Désarchiver' : 'Archiver'}</button>` : ''}
      ${canManage(c) && c.archived ? `<button type="button" class="btn danger" data-a="delete">${icon('trash', 'sm')}Supprimer définitivement</button>` : ''}</div>`;
  el.innerHTML = html;
  el.onclick = async e => {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const run = {
      profile: () => openProfile(dmOther(ch)), rename: () => renameGroup(ch), topic: () => editTopic(ch), about: () => editAbout(ch),
      section: () => menu(b, sectionMenu(ch), { align: 'end' }), leave: () => leaveChannel(ch), archive: () => archive(c), delete: () => remove(c),
      join: () => post(`/api/channels/${enc(ch)}/join`).then(() => toast(`Tu as rejoint #${ch}`)).catch(err => toast(err.message)),
      date: async () => { const d = await pickDate('Aller à une date', 'Y aller'); if (d) { openConvo(ch); (await import('../views/channel.js')).jumpToDate(new Date(d + 'T00:00').getTime()); } },
      export: () => menu(b, [['Texte lisible (Markdown)', 'md'], ['Données (JSON)', 'json']].map(([l, f]) => ({ label: l, icon: 'download', run: async () => (await import('../lazy/export.js')).exportConvo(ch, f) }))),
    }[b.dataset.a];
    run?.();
  };
  el.onchange = async e => {
    const t = e.target;
    if (t.dataset.a === 'mute') setPref(ch, { muted: t.checked });
    if (t.dataset.a === 'star') setPref(ch, { starred: t.checked });
    if (t.dataset.a === 'retention') {
      const ms = Number(t.value), shorter = ms && ms < retentionOf(ch); // déjà actif : s'applique à tout ce qui a été envoyé depuis l'activation
      if (shorter && !await confirmBox({ title: `Effacer les messages après ${durationLabel(ms)} ?`, text: `Les messages éphémères sont déjà actifs dans ${esc(label(ch))} : ceux envoyés depuis l’activation et plus anciens que ce délai vont être supprimés <b>tout de suite et pour tout le monde</b>. Un message préviendra la conversation.`, ok: 'Réduire la durée', danger: true })) { t.value = String(retentionOf(ch)); return; }
      if (ms && !shorter && !await confirmBox({ title: `Effacer les messages après ${durationLabel(ms)} ?`, text: `Les nouveaux messages et fichiers de ${esc(label(ch))} seront supprimés <b>pour tout le monde</b> passé ce délai. Ceux d’avant l’activation sont gardés. Un message préviendra la conversation.`, ok: 'Activer' })) { t.value = String(retentionOf(ch)); return; }
      try {
        await patch('/api/convo', { channel: ch, retention: ms });
        if (!isSelf(ch) && !c?.archived) send(ch, { text: ms ? `⏱️ Messages éphémères : ${shorter ? 'durée réduite, les messages envoyés depuis l’activation' : 'les nouveaux messages'} sont effacés après ${durationLabel(ms)}.` : '⏱️ Messages éphémères désactivés : les messages sont conservés.' });
        toast(ms ? `Messages effacés après ${durationLabel(ms)}` : 'Les messages sont conservés');
      } catch (err) { toast(err.message); t.value = String(retentionOf(ch)); }
    }
  };
}
function members(ch, el) {
  const c = channel(ch), member = isMember(ch), group = c.kind === 'group';
  const list = c.members.filter(n => state.users.has(n) && !user(n).deactivated).sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'fr'));
  const add = member && !c.archived && (c.private || isAdmin() || c.createdBy === state.me), kick = canManage(c) && c.private;
  el.innerHTML = `<div class="row-list">
    ${add ? `<button type="button" class="row" data-m="add"><span class="row-ic">${icon('user-plus')}</span><span class="row-text"><b>Ajouter des personnes</b></span></button>` : ''}
    ${list.map(n => `<div class="row" data-user="${esc(n)}" tabindex="0">${avatarHtml(n, { presence: true })}<span class="row-text"><b>${esc(nameOf(n))}${n === state.me ? ' (toi)' : ''}</b><small>${esc(user(n).title || '@' + n)}</small></span>
      ${n === c.createdBy ? '<span class="row-end">créateur</span>' : ''}
      ${kick && n !== state.me ? `<button type="button" class="icon-btn" data-remove="${esc(n)}" aria-label="Retirer ${esc(nameOf(n))}" title="Retirer ${group ? 'du groupe' : 'du canal'}">${icon('x')}</button>` : ''}</div>`).join('')}</div>`;
  el.onclick = async e => {
    const n = e.target.closest('[data-remove]')?.dataset.remove;
    if (n) {
      if (await confirmBox({ title: `Retirer ${nameOf(n)} de ${label(ch)} ?`, text: 'Cette personne ne verra plus la conversation ni ses nouveaux messages.', ok: 'Retirer', danger: true })) post(`/api/channels/${enc(ch)}/members`, { remove: [n] }).catch(err => toast(err.message));
      return;
    }
    if (e.target.closest('[data-m="add"]')) return addMembers(ch);
    const row = e.target.closest('[data-user]');
    if (row) openProfile(row.dataset.user);
  };
}
async function listTab(ch, el, what, emptyText, fill) {
  el.innerHTML = '<div class="edge"><span class="spin"></span></div>';
  try {
    const { messages } = await api(`/api/${what}?channel=${enc(ch)}`);
    await decryptAll(messages);
    if (!el.isConnected) return;
    if (!messages.length) { el.innerHTML = `<div class="pane-empty">${emptyText}</div>`; return; }
    el.innerHTML = '';
    fill(messages);
  } catch (e) { el.innerHTML = `<div class="pane-empty">${esc(e.message)}</div>`; }
}
const pins = (ch, el) => listTab(ch, el, 'pins', 'Aucun message épinglé. Épingle les messages importants depuis le menu « … » d’un message : tout le monde les retrouve ici.', messages => {
  for (const m of messages) {
    const item = h('<div class="item"></div>');
    item.appendChild(renderMessage(m, false, { card: true, inThread: true }));
    item.onclick = e => { if (!e.target.closest('button,a,video,audio')) openMessage(m); };
    el.appendChild(item);
  }
});
const files = (ch, el) => listTab(ch, el, 'files', 'Aucun fichier partagé dans cette conversation.', messages => {
  const all = messages.flatMap(m => (m.atts || []).map(f => ({ m, f, kind: kindOf(f) })));
  const wrap = h('<div class="row-list"></div>');
  for (const x of all) wrap.appendChild(fileRow(x));
  el.appendChild(wrap);
});

// ---------- Modifications ----------
const save = (ch, body) => patch(`/api/channels/${enc(ch)}`, body).catch(e => toast(e.message));
export async function editTopic(ch) {
  const c = channel(ch);
  const topic = await promptBox({ title: 'Sujet du canal', sub: `Affiché en haut de #${esc(ch)}, pour dire de quoi on parle en ce moment.`, value: c.topic, placeholder: 'Livraison de la v2 vendredi', max: 250 });
  if (topic !== null && topic !== c.topic) save(ch, { topic });
}
async function editAbout(ch) {
  const c = channel(ch);
  const description = await promptBox({ title: 'Description du canal', sub: 'À quoi sert ce canal ? Elle s’affiche au début de son historique.', value: c.description, placeholder: 'Les échanges de l’équipe technique : déploiements, incidents, revues de code.', max: 1000, multiline: true });
  if (description !== null && description !== c.description) save(ch, { description });
}
async function renameGroup(ch) {
  const title = await promptBox({ title: 'Nom du groupe', sub: 'Vide : les prénoms des membres sont affichés.', value: channel(ch).title, placeholder: 'Déjeuner du vendredi', max: 60 });
  if (title !== null) save(ch, { title });
}
const pickList = (list, cls = '') => `<input class="input pick-q" placeholder="Rechercher…" aria-label="Rechercher une personne" autocomplete="off"><div class="pick-list ${cls}">${list.map(u => `<label data-n="${esc((u.name + ' ' + nameOf(u.name)).toLowerCase())}"><input type="checkbox" value="${esc(u.name)}">${avatarHtml(u.name)}<span>${esc(nameOf(u.name))}<small>${esc(u.title || '')}</small></span></label>`).join('')}</div>`;
const wirePick = root => $('.pick-q', root)?.addEventListener('input', e => { const q = e.target.value.trim().toLowerCase(); root.querySelectorAll('.pick-list label').forEach(l => { l.hidden = !l.dataset.n.includes(q); }); });
function addMembers(ch) {
  const c = channel(ch), candidates = people().filter(u => !c.members.includes(u.name));
  if (!candidates.length) return toast('Tout le monde est déjà là');
  const m = modal({
    title: `Ajouter des personnes ${isGroup(ch) ? 'au groupe' : 'à #' + ch}`, sub: 'Elles pourront lire tout l’historique.', body: pickList(candidates),
    foot: '<button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" data-ok>Ajouter</button>',
  });
  wirePick(m.el);
  const ok = $('[data-ok]', m.el);
  ok.onclick = () => busy(ok, async () => {
    const add = [...m.el.querySelectorAll('input:checked')].map(i => i.value);
    if (!add.length) return m.close();
    try { await post(`/api/channels/${enc(ch)}/members`, { add }); m.close(); toast(add.length > 1 ? `${add.length} personnes ajoutées` : `${nameOf(add[0])} a rejoint la conversation`); }
    catch (e) { toast(e.message); }
  });
}
export async function leaveChannel(ch) {
  const c = channel(ch);
  if (!c) return;
  const group = c.kind === 'group', what = group ? groupTitle(c) : '#' + ch;
  if (c.private && !await confirmBox({ title: `Quitter ${what} ?`, text: group ? 'Il faudra qu’un membre t’y ajoute à nouveau pour revenir.' : 'C’est un canal privé : il faudra qu’un membre t’y ajoute à nouveau pour revenir.', ok: 'Quitter', danger: true })) return;
  try {
    await post(`/api/channels/${enc(ch)}/leave`);
    if (paneIs('details', ch)) closePane();
    if (state.route.view === 'channel' && state.route.ch === ch) go({ view: 'channel', ch: 'general' });
    toast(`Tu as quitté ${what}`);
  } catch (e) { toast(e.message); }
}
bus.on('leave-channel', leaveChannel);
async function archive(c) {
  if (!c.archived && !await confirmBox({ title: `Archiver #${c.name} ?`, text: 'Plus personne ne pourra y écrire. L’historique reste consultable, et le canal peut être désarchivé.', ok: 'Archiver', danger: true })) return;
  try { await patch(`/api/channels/${enc(c.name)}`, { archived: !c.archived }); toast(c.archived ? 'Canal désarchivé' : 'Canal archivé'); } catch (e) { toast(e.message); }
}
async function remove(c) {
  const typed = await promptBox({ title: `Supprimer #${c.name} ?`, sub: `Tous ses messages et fichiers seront effacés pour tout le monde, <b>sans retour possible</b>. Écris <b>${esc(c.name)}</b> pour confirmer.`, placeholder: c.name, ok: 'Supprimer définitivement', required: true });
  if (typed === null) return;
  if (typed !== c.name) return toast('Le nom ne correspond pas : rien n’a été supprimé');
  try { await del(`/api/channels/${enc(c.name)}`); toast(`#${c.name} a été supprimé`); } catch (e) { toast(e.message); }
}

// ---------- Créer un canal, choisir une date ----------
export function createChannel(initial = '') {
  const m = modal({
    title: 'Créer un canal', sub: 'Un canal regroupe les échanges autour d’un sujet, d’un projet ou d’une équipe.',
    body: `<label class="field"><span>Nom</span><div class="input-prefix"><b>#</b><input name="name" maxlength="40" value="${esc(typeof initial === 'string' ? initial : '')}" placeholder="projet-site-web" autocomplete="off" spellcheck="false" autofocus></div><small>Minuscules, chiffres et tirets. Les espaces deviennent des tirets.</small></label>
      <label class="field"><span>Description <small>(facultatif)</small></span><input name="description" maxlength="1000" placeholder="De quoi parle-t-on ici ?"></label>
      <label class="check switch-row"><span><b>Canal privé</b><small>Seules les personnes invitées peuvent le voir et le lire. Sinon, tout le monde peut le rejoindre.</small></span><input type="checkbox" class="switch" role="switch" name="private"></label>
      <div data-invite hidden style="margin-top:14px"><div class="field" style="margin-bottom:6px"><span>Inviter</span></div>${people().length ? pickList(people()) : '<p class="muted">Personne d’autre pour l’instant.</p>'}</div>
      <p class="form-error" role="alert" hidden></p>`,
    foot: '<button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" data-ok>Créer</button>',
  });
  wirePick(m.el);
  const name = $('[name=name]', m.el), err = $('.form-error', m.el);
  name.addEventListener('input', () => { const pos = name.selectionStart; name.value = name.value.toLowerCase().replace(/\s/g, '-'); name.selectionStart = name.selectionEnd = pos; });
  $('[name=private]', m.el).onchange = e => { $('[data-invite]', m.el).hidden = !e.target.checked; };
  const ok = $('[data-ok]', m.el);
  const submit = () => busy(ok, async () => {
    try {
      const priv = $('[name=private]', m.el).checked;
      const c = await post('/api/channels', { name: name.value, description: $('[name=description]', m.el).value, private: priv, members: priv ? [...m.el.querySelectorAll('[data-invite] input:checked')].map(i => i.value) : [] });
      state.channels.set(c.name, c);
      m.close();
      openConvo(c.name);
    } catch (e) { err.textContent = e.message; err.hidden = false; name.focus(); }
  });
  ok.onclick = submit;
  name.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
}
bus.on('create-channel', createChannel);
export const pickDate = (title, ok = 'Choisir') => promptBox({ title, label: 'Date', type: 'date', value: new Date().toLocaleDateString('sv'), ok, required: true });

// Groupe : une conversation privée à plusieurs. Le même groupe est réutilisé s'il existe déjà.
export async function openGroup(names, title = '') {
  if (names.length === 1 && !title) return openConvo(dmId(names[0]));
  try { const c = await post('/api/groups', { members: names, title }); state.channels.set(c.name, c); openConvo(c.name); }
  catch (e) { toast(e.message); }
}
