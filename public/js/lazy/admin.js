// Administration : tableau de bord, espace de travail, membres.
import { $, esc, icon, h, copyText } from '../lib/dom.js';
import { fmtOn, fmtAgo, fmtSize, plural } from '../lib/format.js';
import { state, nameOf, user, label } from '../core/state.js';
import { api, patch, post } from '../core/api.js';
import { modal, toast, confirmBox, busy, menu } from '../ui/layer.js';
import { avatarHtml } from '../ui/avatar.js';

const num = n => Number(n || 0).toLocaleString('fr-FR');
const uptime = s => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : s < 86400 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : `${plural(Math.floor(s / 86400), 'jour', 'jours')} ${Math.floor(s % 86400 / 3600)} h`);
const TABS = [['stats', 'chart', 'Tableau de bord'], ['ws', 'settings', 'Espace de travail'], ['members', 'users', 'Membres']];

export async function admin(section = 'stats') {
  let info;
  try { info = await api('/api/admin'); } catch (e) { return toast(e.message); }
  const m = modal({ title: 'Administration', wide: true, cls: 'has-nav', body: `<div class="settings"><nav class="settings-nav">${TABS.map(([k, ic, l]) => `<button type="button" data-s="${k}">${icon(ic)}<span>${l}</span></button>`).join('')}</nav><div class="settings-body"></div></div>` });
  const show = s => {
    m.el.querySelectorAll('[data-s]').forEach(b => b.classList.toggle('on', b.dataset.s === s));
    const el = h('<div class="settings-body"></div>');
    $('.settings-body', m.el).replaceWith(el);
    ({ stats, ws, members })[s](el, info, i => { info = i; }).catch(e => { el.textContent = e.message; });
  };
  $('.settings-nav', m.el).onclick = e => { const b = e.target.closest('[data-s]'); if (b) show(b.dataset.s); };
  show(section);
}

// Un groupe dont l'admin ne fait pas partie reste anonyme
const convoName = t => t.title || (state.channels.has(t.name) ? label(t.name) : t.name.startsWith('g-') ? 'Un groupe' : `#${t.name}`);

// ---------- Tableau de bord ----------
async function stats(el) {
  el.innerHTML = '<div class="edge"><span class="spin"></span></div>';
  const s = await api('/api/admin/stats');
  const week = s.daily.slice(-7).reduce((n, d) => n + d.messages, 0), prev = s.daily.slice(-14, -7).reduce((n, d) => n + d.messages, 0);
  const diff = prev ? Math.round((week - prev) / prev * 100) : null;
  const tile = (label, value, sub = '') => `<div class="stat"><span>${label}</span><b>${value}</b><small>${sub}</small></div>`;
  el.innerHTML = `<div class="stats">
      ${tile('En ligne', num(s.online), `sur ${plural(s.users - s.deactivated, 'membre', 'membres')}`)}
      ${tile('Cette semaine', num(week), diff === null ? 'messages' : `messages, ${diff > 0 ? '+' : ''}${diff} % en 7 jours`)}
      ${tile('Au total', num(s.messages), `messages,  ${plural(s.channels, 'canal ou groupe', 'canaux et groupes')}`)}
      ${tile('Fichiers', fmtSize(s.files.bytes), `${num(s.files.count)} chiffrés${s.disk ? `, ${fmtSize(s.disk.free)} libres` : ''}`)}</div>
    <h3>Messages par jour <small>30 derniers jours</small><button type="button" class="link-btn" data-table aria-expanded="false">Voir en tableau</button></h3>
    <div class="chart"></div>
    <h3>Conversations les plus actives <small>30 derniers jours</small></h3>
    <div class="bars">${s.top.map(t => `<div class="bar-row"><span>${esc(convoName(t))}</span><i style="--w:${t.count / s.top[0].count * 100}%"></i><b>${num(t.count)}</b></div>`).join('') || '<p class="muted">Pas encore de messages.</p>'}</div>
    <h3>Serveur</h3><dl class="kv"><div><dt>Version</dt><dd>LAN Chat ${esc(s.version)} · Node ${esc(s.node)}</dd></div><div><dt>Base de données</dt><dd>${esc(s.database)}</dd></div>
      <div><dt>En marche depuis</dt><dd>${uptime(s.uptime)}</dd></div><div><dt>Mémoire</dt><dd>${fmtSize(s.memory)}</dd></div>
      <div><dt>Clé de récupération créée par</dt><dd>${plural(s.recovery, 'membre', 'membres')} sur ${s.users - s.deactivated}</dd></div></dl>`;
  const chart = $('.chart', el);
  barChart(chart, s.daily);
  $('[data-table]', el).onclick = e => {
    const on = e.target.getAttribute('aria-expanded') !== 'true';
    e.target.setAttribute('aria-expanded', on); e.target.textContent = on ? 'Voir le graphique' : 'Voir en tableau';
    if (on) chart.innerHTML = `<div class="tbl-scroll"><table class="data"><thead><tr><th>Jour</th><th>Messages</th><th>Personnes actives</th></tr></thead><tbody>${[...s.daily].reverse().map(d => `<tr><td>${dayName(d.day)}</td><td>${num(d.messages)}</td><td>${num(d.users)}</td></tr>`).join('')}</tbody></table></div>`;
    else barChart(chart, s.daily);
  };
}
const dayName = (d, o = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date(d).toLocaleDateString('fr-FR', o);
// Une seule série : barres fines à bout arrondi, trois repères discrets, info-bulle par jour
function barChart(box, daily) {
  const max = Math.max(1, ...daily.map(d => d.messages)), pow = 10 ** Math.floor(Math.log10(max)), top = [1, 2, 5, 10].map(k => k * pow).find(v => v >= max);
  box.innerHTML = `<div class="plot" role="img" aria-label="Messages par jour sur 30 jours, au plus ${num(max)} en un jour">
      <div class="grid">${[top, top / 2, 0].map(v => `<span><em>${Number.isInteger(v) ? num(v) : ''}</em></span>`).join('')}</div>
      <div class="cols">${daily.map((d, i) => `<div class="col" data-i="${i}" tabindex="0" aria-label="${dayName(d.day)} : ${plural(d.messages, 'message', 'messages')}"><i style="--v:${d.messages / top * 100}%"></i></div>`).join('')}</div>
      <div class="chart-tip" hidden></div></div><div class="x-axis">${[0, Math.floor(daily.length / 2), daily.length - 1].map(i => `<span>${dayName(daily[i].day, { day: 'numeric', month: 'short' })}</span>`).join('')}</div>`;
  const tip = $('.chart-tip', box), plot = $('.plot', box);
  const show = e => {
    const c = e.target.closest('.col');
    if (!c) return;
    const d = daily[c.dataset.i];
    tip.innerHTML = `<b>${plural(d.messages, 'message', 'messages')}</b><span>${dayName(d.day)} · ${plural(d.users, 'personne', 'personnes')}</span>`;
    tip.hidden = false;
    const x = c.offsetLeft + c.offsetWidth / 2 + $('.cols', box).offsetLeft;
    tip.style.left = Math.min(plot.clientWidth - tip.offsetWidth, Math.max(0, x - tip.offsetWidth / 2)) + 'px';
  };
  plot.onpointermove = show; plot.onfocusin = show;
  plot.onpointerleave = plot.onfocusout = () => { tip.hidden = true; };
}

// ---------- Espace de travail ----------
async function ws(el, info, setInfo) {
  el.innerHTML = `<h3>Nom</h3><div class="btn-row"><input class="input" data-name maxlength="40" value="${esc(info.workspace.name)}" aria-label="Nom de l’espace de travail"><button type="button" class="btn primary" data-save>Enregistrer</button></div>
    <h3>Code d’accès</h3><p class="muted">Demandé à la création d’un compte. Changer le code n’affecte pas les comptes existants.</p>
    <div class="code-box"><code>${esc(info.accessCode)}</code><button type="button" class="btn sm" data-copy>${icon('copy', 'sm')}Copier</button>${info.codeFromEnv ? '' : '<button type="button" class="btn sm" data-regen>Nouveau code</button>'}</div>
    ${info.codeFromEnv ? '<p class="muted note">Ce code est fixé par la variable LANCHAT_CODE du serveur.</p>' : ''}
    <h3>Confidentialité</h3><p class="muted">Messages, notes et fichiers sont chiffrés dans les navigateurs. Ni toi ni le serveur ne pouvez lire les conversations dont tu ne fais pas partie, ni remplacer le mot de passe de quelqu’un : encourage chacun à créer sa clé de récupération (Préférences, Compte et sécurité).</p>`;
  el.onclick = async e => {
    const save = e.target.closest('[data-save]');
    if (save) busy(save, async () => { try { setInfo(await patch('/api/admin', { name: $('[data-name]', el).value })); toast('Nom enregistré'); } catch (err) { toast(err.message); } });
    if (e.target.closest('[data-copy]')) { copyText(info.accessCode); toast('Code copié'); }
    if (e.target.closest('[data-regen]') && await confirmBox({ title: 'Générer un nouveau code ?', text: 'L’ancien code ne permettra plus de créer de compte.', ok: 'Générer' })) {
      try { const i = await patch('/api/admin', { regenerateCode: true }); setInfo(i); ws(el, i, setInfo); } catch (err) { toast(err.message); }
    }
  };
}

// ---------- Membres ----------
async function members(el) {
  const { lastSeen } = await api('/api/admin/stats');
  let q = '';
  el.innerHTML = '<h3></h3><input class="input" placeholder="Rechercher un membre…" aria-label="Rechercher un membre"><div class="row-list admin-users"></div>';
  const draw = () => {
    const all = [...state.users.values()].sort((a, b) => !!a.deactivated - !!b.deactivated || nameOf(a.name).localeCompare(nameOf(b.name), 'fr'));
    $('h3', el).textContent = plural(all.filter(u => !u.deactivated).length, 'membre actif', 'membres actifs');
    $('.admin-users', el).innerHTML = all.filter(u => `${u.name} ${nameOf(u.name)}`.toLowerCase().includes(q)).map(u => `<div class="row static${u.deactivated ? ' off' : ''}" data-u="${esc(u.name)}">
        ${avatarHtml(u.name, { presence: !u.deactivated })}<span class="row-text"><b>${esc(nameOf(u.name))}</b><small>@${esc(u.name)}${state.online.has(u.name) ? ' · en ligne' : lastSeen[u.name] ? ` · vu ${esc(fmtAgo(lastSeen[u.name]))}` : ''}${u.created ? ` · depuis ${esc(fmtOn(u.created))}` : ''}</small></span>
        ${u.role === 'owner' ? '<span class="role owner">Propriétaire</span>' : u.name === state.me ? '<span class="role">Admin</span>' : `<button type="button" class="btn sm" data-more>${u.deactivated ? 'Désactivé' : u.role === 'admin' ? 'Admin' : 'Membre'}${icon('chev-down', 'xs')}</button>`}</div>`).join('');
  };
  draw();
  $('input', el).oninput = e => { q = e.target.value.trim().toLowerCase(); draw(); };
  el.onclick = e => {
    const b = e.target.closest('[data-more]');
    if (!b) return;
    const name = b.closest('[data-u]').dataset.u, u = user(name);
    const set = async body => { try { await post(`/api/admin/users/${encodeURIComponent(name)}`, body); setTimeout(draw, 150); } catch (err) { toast(err.message); } };
    menu(b, [
      !u.deactivated ? { label: u.role === 'admin' ? 'Retirer le rôle d’admin' : 'Nommer admin', icon: 'shield', run: () => set({ role: u.role === 'admin' ? 'member' : 'admin' }) } : null,
      u.deactivated ? { label: 'Réactiver le compte', icon: 'check', run: () => set({ deactivated: false }) }
        : { label: 'Désactiver le compte', icon: 'x', danger: true, run: async () => { if (await confirmBox({ title: `Désactiver ${nameOf(name)} ?`, text: 'La personne est déconnectée partout et ne peut plus se connecter. Ses messages restent visibles. Tu pourras réactiver le compte.', ok: 'Désactiver', danger: true })) set({ deactivated: true }); } },
    ], { align: 'end' });
  };
}
