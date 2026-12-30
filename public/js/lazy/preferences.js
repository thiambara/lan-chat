// Préférences : apparence, notifications, sécurité du compte, emojis de l'équipe, raccourcis.
import { $, esc, icon, h, copyText, modKey } from '../lib/dom.js';
import { store } from '../lib/store.js';
import { E2E } from '../lib/e2e.js';
import { fmtAgo, fmtOn, fmtFuture } from '../lib/format.js';
import { sound, ping } from '../lib/sound.js';
import { state, bus, nameOf, isAdmin, user, isDnd } from '../core/state.js';
import { api, patch, post, del } from '../core/api.js';
import { Push } from '../core/push.js';
import { modal, toast, confirmBox, busy, menu } from '../ui/layer.js';
import { SIDES, applyAppearance } from '../ui/settings.js';
import { setDnd, DND_CHOICES, resizeImage } from '../ui/profile.js';

const seg = (key, cur, list) => `<div class="seg" data-pref="${key}" role="group">${list.map(([k, l]) => `<button type="button" data-v="${k}" class="${cur === k ? 'on' : ''}" aria-pressed="${cur === k}">${l}</button>`).join('')}</div>`;
const sw = (name, on, title, text, off = false) => `<label class="check switch-row"><span><b>${title}</b><small>${text}</small></span><input type="checkbox" class="switch" role="switch" data-sw="${name}" ${on ? 'checked' : ''} ${off ? 'disabled' : ''}></label>`;
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const mins = s => { const [a, b] = s.split(':').map(Number); return a * 60 + b; };
const saveMe = body => patch('/api/me', body).catch(e => toast(e.message));

const TABS = [['look', 'sun', 'Apparence'], ['notif', 'bell', 'Notifications'], ['account', 'shield', 'Compte et sécurité'], ['emoji', 'smile', 'Emojis de l’équipe'], ['keys', 'keyboard', 'Raccourcis']];
let open = null;
export function preferences(section = 'look') {
  if (open) { open.show(section); return; }
  const m = modal({
    title: 'Préférences', wide: true, cls: 'has-nav', onClose: () => { open = null; },
    body: `<div class="settings"><nav class="settings-nav">${TABS.map(([k, ic, l]) => `<button type="button" data-s="${k}">${icon(ic)}<span>${l}</span></button>`).join('')}</nav><div class="settings-body"></div></div>`,
  });
  let tab = section;
  const show = s => {
    tab = s;
    m.el.querySelectorAll('[data-s]').forEach(b => { b.classList.toggle('on', b.dataset.s === s); b.setAttribute('aria-current', b.dataset.s === s); });
    const el = h('<div class="settings-body" tabindex="0"></div>');
    $('.settings-body', m.el).replaceWith(el);
    PAGES[s](el);
  };
  $('.settings-nav', m.el).onclick = e => { const b = e.target.closest('[data-s]'); if (b) show(b.dataset.s); };
  open = { show, refresh: names => { if (names.includes(tab)) show(tab); } };
  show(section);
}
bus.on('push', () => open?.refresh(['notif']));
bus.on('settings', () => open?.refresh(['account']));
bus.on('emojis', () => open?.refresh(['emoji']));

const PAGES = {
  look(el) {
    const get = (k, d) => store.get(k) || d;
    el.innerHTML = `<h3>Thème</h3>${seg('theme', get('theme', 'auto'), [['auto', 'Automatique'], ['light', 'Clair'], ['dark', 'Sombre']])}
      <h3>Barre latérale</h3><div class="swatches" data-pref="side">${SIDES.map(([k, l, c]) => `<button type="button" class="swatch${get('side', 'foret') === k ? ' on' : ''}" data-v="${k}" style="--sw:${c}"><i></i>${l}</button>`).join('')}</div>
      <h3>Taille du texte</h3>${seg('textsize', get('textsize', 'normal'), [['small', 'Petite'], ['normal', 'Normale'], ['large', 'Grande']])}
      <h3>Densité des messages</h3>${seg('density', get('density', 'normal'), [['normal', 'Confortable'], ['compact', 'Compacte']])}
      <p class="muted note">Ces réglages sont propres à ce navigateur.</p>`;
    el.onclick = e => {
      const b = e.target.closest('[data-pref] [data-v]');
      if (!b) return;
      const box = b.closest('[data-pref]');
      store.set(box.dataset.pref, b.dataset.v);
      box.querySelectorAll('[data-v]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
      applyAppearance();
    };
  },

  notif(el) {
    const n = state.settings.notify || {}, level = n.level || 'mentions', q = state.settings.quiet || { on: false, from: 20 * 60, to: 8 * 60, weekend: true };
    const perm = 'Notification' in window ? Notification.permission : 'unsupported', me = user(state.me);
    const pushText = !state.pushKey ? 'Les notifications push sont désactivées sur ce serveur.' : Push.needsInstall ? 'Sur iPhone et iPad : ouvre le menu Partager puis « Sur l’écran d’accueil », et active-les depuis l’application installée.'
      : !Push.supported ? 'Ce navigateur ne les prend pas en charge.' : perm === 'denied' ? 'Bloquées par le navigateur : autorise-les depuis l’icône à gauche de l’adresse du site.'
      : 'Reçois les messages et les appels même quand LAN Chat est fermé. L’aperçu est déchiffré sur ton appareil : ni le serveur ni le service de notifications ne peuvent le lire.';
    el.innerHTML = `<h3>Sur cet appareil</h3>
      ${sw('push', Push.on, 'Notifications push', pushText, !state.pushKey || !Push.supported || perm === 'denied')}
      ${Push.on ? '<button type="button" class="btn sm" data-do="test">Envoyer une notification d’essai</button>' : ''}
      ${sw('sound', sound.on, 'Sons', 'À l’arrivée d’un message qui t’est adressé, et pendant les appels.')}
      <h3>M’avertir pour <small>sur tous tes appareils</small></h3>
      <div class="radio-list">${[['all', 'Tous les nouveaux messages', 'Dans toutes tes conversations, hors sourdine.'], ['mentions', 'Ce qui me concerne', 'Messages directs, groupes, mentions et réponses à tes fils. Recommandé.'], ['none', 'Rien', 'Tu consultes quand tu veux ; les pastilles restent.']]
        .map(([k, l, d]) => `<label class="check"><input type="radio" name="level" value="${k}" ${level === k ? 'checked' : ''}><span><b>${l}</b><small>${d}</small></span></label>`).join('')}</div>
      ${sw('preview', n.preview !== false, 'Afficher un aperçu du message', 'Sinon, la notification dit seulement qui t’a écrit.')}
      <h3>Ne pas déranger</h3>
      <p class="row-line">${isDnd(state.me) ? `<span>En pause jusqu’à ${esc(fmtFuture(me.dndUntil))}</span><button type="button" class="btn sm" data-do="undnd">Réactiver</button>` : '<span>Met en pause toutes les notifications.</span><button type="button" class="btn sm" data-do="dnd">Mettre en pause…</button>'}</p>
      ${sw('quiet', q.on, 'Heures calmes', 'Chaque jour, aucune notification pendant cette plage.')}
      <div class="quiet" ${q.on ? '' : 'hidden'}><label>De <input type="time" class="input" data-q="from" value="${hhmm(q.from)}"></label><label>à <input type="time" class="input" data-q="to" value="${hhmm(q.to)}"></label>
        <label class="check"><input type="checkbox" data-q="weekend" ${q.weekend ? 'checked' : ''}><span>Tout le week-end aussi</span></label></div>`;
    el.onchange = async e => {
      const t = e.target;
      if (t.name === 'level') return saveMe({ notify: { ...n, level: t.value } });
      if (t.dataset.sw === 'preview') return saveMe({ notify: { ...n, level, preview: t.checked } });
      if (t.dataset.sw === 'sound') { sound.on = t.checked; if (t.checked) ping(); return; }
      if (t.dataset.sw === 'push') {
        t.disabled = true;
        try { if (t.checked) { await Push.enable(); toast('Notifications activées sur cet appareil'); } else await Push.disable(); } catch (err) { toast(err.message); PAGES.notif(el); }
        return;
      }
      if (t.dataset.sw === 'quiet' || t.dataset.q) {
        Object.assign(q, { on: $('[data-sw="quiet"]', el).checked, from: mins($('[data-q="from"]', el).value || '20:00'), to: mins($('[data-q="to"]', el).value || '08:00'), weekend: $('[data-q="weekend"]', el).checked, tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
        $('.quiet', el).hidden = !q.on;
        saveMe({ quiet: q });
      }
    };
    el.onclick = async e => {
      const b = e.target.closest('[data-do]');
      if (b?.dataset.do === 'test') Push.test().then(() => toast('Envoyée : elle arrive dans quelques secondes')).catch(err => toast(err.message));
      if (b?.dataset.do === 'dnd') menu(b, DND_CHOICES.map(([l, f]) => ({ label: l, run: async () => { await setDnd(f()); PAGES.notif(el); } })), { align: 'end' });
      if (b?.dataset.do === 'undnd') { await setDnd(null); PAGES.notif(el); }
    };
  },

  async account(el) {
    const s = state.settings;
    el.innerHTML = `<h3>Mot de passe</h3><p class="row-line"><span>Il protège ta clé de chiffrement. En changer déconnecte tes autres appareils.</span><button type="button" class="btn sm" data-do="password">Changer…</button></p>
      <h3>Clé de récupération</h3><p class="row-line"><span>${s.recovery ? `Active, créée ${esc(fmtOn(s.recovery))}. Elle te permet de retrouver ton compte et tes messages si tu oublies ton mot de passe.` : '<b class="warn-text">Pas encore de clé.</b> Sans elle, un mot de passe oublié rend tes anciens messages illisibles pour toujours : personne ne peut les récupérer.'}</span>
        <button type="button" class="btn sm${s.recovery ? '' : ' primary'}" data-do="recovery">${s.recovery ? 'Gérer…' : 'Créer une clé'}</button></p>
      <h3>Confidentialité</h3>${sw('receipts', s.receipts !== false, 'Confirmations de lecture', 'Dans les messages directs et les groupes. Si tu les désactives, tu ne vois plus non plus celles des autres.')}
      <h3>Appareils connectés</h3><div class="sessions"><div class="edge"><span class="spin"></span></div></div>`;
    el.onchange = e => { if (e.target.dataset.sw === 'receipts') saveMe({ receipts: e.target.checked }); };
    el.onclick = async e => {
      const b = e.target.closest('[data-do]');
      if (!b) return;
      if (b.dataset.do === 'password') return changePassword();
      if (b.dataset.do === 'recovery') return s.recovery ? menu(b, [{ label: 'Remplacer par une nouvelle clé', icon: 'key', run: createRecovery }, { label: 'Supprimer la clé', icon: 'trash', danger: true, run: removeRecovery }], { align: 'end' }) : createRecovery();
      if (b.dataset.do === 'kick') { b.disabled = true; await del(`/api/sessions/${b.dataset.id}`).catch(err => toast(err.message)); list(); }
      if (b.dataset.do === 'kick-all' && await confirmBox({ title: 'Déconnecter tous les autres appareils ?', text: 'Il faudra y saisir à nouveau ton mot de passe.', ok: 'Déconnecter', danger: true })) { await del('/api/sessions/others').catch(err => toast(err.message)); list(); }
    };
    async function list() {
      try {
        const { sessions } = await api('/api/sessions');
        $('.sessions', el).innerHTML = `<div class="row-list">${sessions.map(x => `<div class="row static"><span class="row-ic">${icon(/iPhone|Android|iPad/.test(x.label) ? 'device' : 'screen')}</span><span class="row-text"><b>${esc(x.label)}${x.current ? ' <span class="tag ok">cet appareil</span>' : ''}</b><small>${x.online ? 'En ligne' : `Vu ${esc(fmtAgo(x.lastSeen))}`} · connecté ${esc(fmtOn(x.created))}${x.push ? ' · notifications actives' : ''}</small></span>
          ${x.current ? '' : `<button type="button" class="btn sm" data-do="kick" data-id="${esc(x.id)}">Déconnecter</button>`}</div>`).join('')}</div>${sessions.length > 1 ? '<button type="button" class="btn sm danger-text" data-do="kick-all">Déconnecter tous les autres appareils</button>' : ''}`;
      } catch (e) { const b = $('.sessions', el); if (b) b.textContent = e.message; }
    }
    list();
  },

  emoji(el) {
    const all = [...state.emojis.values()].sort((a, b) => a.name.localeCompare(b.name));
    el.innerHTML = `<h3>Ajouter un emoji</h3><p class="muted">Un logo, une mascotte, un collègue célèbre… Il s’utilise partout avec <code>:son-nom:</code>, dans les messages comme en réaction.</p>
      <form class="emo-form"><button type="button" class="emo-drop" data-do="file" aria-label="Choisir une image">${icon('image')}</button><input type="file" accept="image/*" hidden><div class="input-prefix"><b>:</b><input name="n" maxlength="32" placeholder="nom" pattern="[a-z0-9_+\\-]{2,32}" autocomplete="off" spellcheck="false" aria-label="Nom de l’emoji"><b>:</b></div><button class="btn primary" disabled>Ajouter</button></form>
      <h3>${all.length ? `${all.length} emoji${all.length > 1 ? 's' : ''} d’équipe` : 'Aucun emoji d’équipe pour l’instant'}</h3>
      <div class="emo-list">${all.map(e => `<div class="emo"><img src="${esc(e.url)}" alt="" loading="lazy"><span><b>:${esc(e.name)}:</b><small>par ${esc(nameOf(e.by))}</small></span>${e.by === state.me || isAdmin() ? `<button type="button" class="icon-btn sm" data-del="${esc(e.name)}" aria-label="Supprimer :${esc(e.name)}:" title="Supprimer">${icon('trash', 'sm')}</button>` : ''}</div>`).join('')}</div>`;
    const form = $('form', el), file = $('input[type=file]', el), name = $('[name=n]', el), ok = $('button.primary', el);
    let image = null;
    const ready = () => { ok.disabled = !image || !/^[a-z0-9_+-]{2,32}$/.test(name.value); };
    name.oninput = () => { name.value = name.value.toLowerCase().replace(/[\s:]+/g, '-').normalize('NFD').replace(/[̀-ͯ]/g, ''); ready(); };
    file.onchange = async () => {
      const f = file.files[0];
      if (!f) return;
      try {
        // Les GIF animés sont gardés tels quels ; le reste est réduit à 128 px
        image = f.type === 'image/gif' && f.size < 120e3 ? await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); }) : await resizeImage(f, 128, false);
        $('.emo-drop', el).innerHTML = `<img src="${image}" alt="">`;
        if (!name.value) { name.value = f.name.replace(/\.\w+$/, ''); name.oninput(); }
        ready(); name.focus();
      } catch (err) { toast(err.message); }
    };
    form.onsubmit = e => { e.preventDefault(); if (!ok.disabled) busy(ok, () => post('/api/emoji', { name: name.value, image }).then(() => toast(`:${name.value}: est prêt`)).catch(err => toast(err.message))); };
    el.onclick = async e => {
      if (e.target.closest('[data-do="file"]')) file.click();
      const n = e.target.closest('[data-del]')?.dataset.del;
      if (n && await confirmBox({ title: `Supprimer :${n}: ?`, text: 'Les messages qui l’utilisent afficheront son nom.', ok: 'Supprimer', danger: true })) del(`/api/emoji/${encodeURIComponent(n)}`).catch(err => toast(err.message));
    };
  },

  keys(el) {
    const groups = [
      ['Naviguer', [[`${modKey} K`, 'Aller à un canal, une personne, une page'], [`${modKey} Maj K`, 'Nouveau message'], ['/', 'Rechercher'], ['Alt ↑ · Alt ↓', 'Conversation précédente, suivante'], ['Alt Maj ↑ · Alt Maj ↓', 'Conversation non lue précédente, suivante'], ['Échap', 'Fermer un panneau, marquer comme lu'], [`${modKey} /`, 'Afficher cette liste']]],
      ['Écrire', [['↑', 'Modifier ton dernier message (saisie vide)'], [`${modKey} B · ${modKey} I · ${modKey} Maj X`, 'Gras, italique, barré'], [`${modKey} K`, 'Ajouter un lien au texte sélectionné'], [':', 'Chercher un emoji'], ['@', 'Mentionner quelqu’un'], ['/', 'Commandes, en début de message']]],
      ['Sur un message sélectionné', [['↑ · ↓', 'Message précédent, suivant'], ['T', 'Répondre dans un fil'], ['R', 'Réagir'], ['E', 'Modifier'], ['S', 'Garder pour plus tard'], ['U', 'Marquer comme non lu'], ['Suppr', 'Supprimer'], ['Entrée', 'Toutes les actions']]],
      ['En appel', [[`${modKey} Maj M`, 'Couper ou réactiver le micro']]],
    ];
    el.innerHTML = groups.map(([t, list]) => `<h3>${t}</h3><dl class="keys">${list.map(([k, d]) => `<div><dt>${esc(d)}</dt><dd>${k.split(' · ').map(x => x.split(' ').map(y => `<kbd>${esc(y)}</kbd>`).join('')).join('<i>ou</i>')}</dd></div>`).join('')}</dl>`).join('')
      + '<h3>Mise en forme</h3><p class="muted fmt-help"><code>*gras*</code> <code>_italique_</code> <code>~barré~</code> <code>`code`</code> <code>&gt; citation</code> <code>- liste</code> <code>- [ ] tâche</code> <code>||masqué||</code> <code>| tableau |</code> <code># titre</code> <code>```js</code></p>';
  },
};

// ---------- Mot de passe et clé de récupération ----------
// Vérifie le mot de passe actuel et rend de quoi ré-emballer la clé privée. Rien de tout cela ne quitte le navigateur.
async function unlock(password) {
  const pre = await api(`/api/prelogin?${new URLSearchParams({ name: state.me })}`);
  const cur = await E2E.deriveFromPassword(password, pre.kdfSalt);
  const { encPriv } = await post('/api/me/unlock', { authKey: cur.authKey });
  return { cur, encPriv };
}
const pwField = (name, label, auto) => `<label class="field"><span>${label}</span><input type="password" name="${name}" autocomplete="${auto}" required></label>`;
function passwordForm({ title, sub, fields, ok, danger, submit }) {
  const m = modal({ title, sub, body: `<form>${fields}<p class="form-error" role="alert" hidden></p><button hidden></button></form>`, foot: `<button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-ok>${ok}</button>` });
  const form = $('form', m.el), err = $('.form-error', m.el), btn = $('[data-ok]', m.el);
  const run = () => busy(btn, async () => { err.hidden = true; try { await submit(Object.fromEntries(new FormData(form)), m); } catch (e) { err.textContent = e.message; err.hidden = false; } });
  form.onsubmit = e => { e.preventDefault(); run(); };
  btn.onclick = run;
}
function changePassword() {
  passwordForm({
    title: 'Changer de mot de passe', sub: 'Au moins 8 caractères. Tes autres appareils seront déconnectés.', ok: 'Changer',
    fields: pwField('cur', 'Mot de passe actuel', 'current-password') + pwField('pw', 'Nouveau mot de passe', 'new-password') + pwField('pw2', 'Confirme le nouveau', 'new-password'),
    async submit({ cur, pw, pw2 }, m) {
      if (pw.length < 8) throw new Error('Le mot de passe doit faire au moins 8 caractères.');
      if (pw !== pw2) throw new Error('Les deux mots de passe ne correspondent pas.');
      const old = await unlock(cur), kdfSalt = E2E.randomB64(16), next = await E2E.deriveFromPassword(pw, kdfSalt);
      await post('/api/me/password', { currentKey: old.cur.authKey, authKey: next.authKey, kdfSalt, encPriv: await E2E.rewrapIdentity(old.cur.encKey, old.encPriv, next.encKey) });
      m.close(); toast('Mot de passe changé');
    },
  });
}
export function createRecovery() {
  passwordForm({
    title: 'Créer une clé de récupération', sub: 'Confirme ton mot de passe. La clé est fabriquée ici, dans ton navigateur : le serveur ne la connaîtra pas.', ok: 'Créer la clé',
    fields: pwField('cur', 'Mot de passe', 'current-password'),
    async submit({ cur }, m) {
      const old = await unlock(cur), code = E2E.newRecoveryCode(), rec = await E2E.deriveFromRecovery(code);
      await post('/api/me/recovery', { currentKey: old.cur.authKey, authKey: rec.authKey, encPriv: await E2E.rewrapIdentity(old.cur.encKey, old.encPriv, rec.encKey) });
      m.close();
      const w = modal({ title: 'Ta clé de récupération', sub: 'Garde-la hors de ce chat : gestionnaire de mots de passe, ou feuille rangée en lieu sûr. <b>Elle ne sera plus jamais affichée</b>, et ne sert qu’une fois.',
        body: `<div class="recovery-code">${code.split('-').map(x => `<code>${x}</code>`).join('')}</div>`,
        foot: `<button type="button" class="btn" data-c="copy">${icon('copy', 'sm')}Copier</button><button type="button" class="btn" data-c="file">${icon('download', 'sm')}Télécharger</button><span class="spacer"></span><button type="button" class="btn primary" data-close>C’est noté</button>` });
      w.el.addEventListener('click', e => {
        const c = e.target.closest('[data-c]')?.dataset.c;
        if (c === 'copy') { copyText(code); toast('Clé copiée'); }
        if (c === 'file') { const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([`Clé de récupération ${state.workspace.name}\nAdresse : ${location.origin}\nPseudo : ${state.me}\n\n${code}\n\nÀ saisir depuis l’écran de connexion, « Mot de passe oublié ». Ne la partage avec personne.\n`])), download: 'cle-de-recuperation.txt' }); a.click(); }
      });
    },
  });
}
function removeRecovery() {
  passwordForm({ title: 'Supprimer la clé de récupération', sub: 'Un mot de passe oublié ne pourra plus être remplacé.', ok: 'Supprimer', danger: true, fields: pwField('cur', 'Mot de passe', 'current-password'),
    async submit({ cur }, m) { const { cur: k } = await unlock(cur); await post('/api/me/recovery', { currentKey: k.authKey, remove: true }); m.close(); toast('Clé supprimée'); } });
}
