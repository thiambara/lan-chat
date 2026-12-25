// Connexion et création de compte. Le mot de passe ne quitte jamais le navigateur (voir lib/e2e.js).
import { $, esc, icon } from '../lib/dom.js';
import { store } from '../lib/store.js';
import { E2E } from '../lib/e2e.js';
import { busy } from './layer.js';

const NAME_RE = /^[\w.\-À-ÿ]{2,32}$/;
async function postJson(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Erreur ' + r.status);
  return d;
}

const MODES = {
  login: { title: 'Bon retour !', sub: w => `Connecte-toi à ${w}.`, go: 'Se connecter', wait: 'Vérification…' },
  register: { title: 'Créer ton compte', sub: w => `Rejoins ${w}.`, go: 'Créer mon compte', wait: 'Création de tes clés…' },
  recover: { title: 'Mot de passe oublié', sub: () => 'Ta clé de récupération déverrouille ton compte et tes anciens messages.', go: 'Changer mon mot de passe', wait: 'Récupération…' },
};
const input = (name, label, attrs, modes, extra = '') => `<label class="field" data-for="${modes}"><span>${label}</span>${extra || `<input name="${name}" ${attrs}>`}</label>`;
// Solidité approximative : la longueur compte plus que les symboles
function strength(pw) {
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^\w]/].filter(r => r.test(pw)).length, s = pw.length + kinds * 2 - (/^(.)\1+$|^\d+$|azerty|qwerty|password|motdepasse|1234/i.test(pw) ? 8 : 0);
  return pw.length < 8 ? [0, 'Trop court'] : s < 14 ? [1, 'Faible'] : s < 19 ? [2, 'Correct'] : [3, 'Solide'];
}
// Affiche l'écran ; résout avec la session { name, token, priv, pub, fresh } une fois connecté
export function showAuth({ flash = '' } = {}) {
  return new Promise(async resolve => {
    const account = store.get('account'), legacy = store.get('user');
    let mode = 'login', workspace = 'LAN Chat';
    const ask = fetch('/api/prelogin?name=').then(r => r.json()).then(d => d.workspace || workspace).catch(() => workspace);
    workspace = await Promise.race([ask, new Promise(r => setTimeout(r, 1200, workspace))]);
    const el = $('#auth');
    el.innerHTML = `<section class="auth-brand">
        <div class="auth-logo"><img src="/icon.svg" alt="">${esc(workspace)}</div>
        <div class="auth-pitch"><h1>Le chat de l’équipe, rien que pour vous.</h1>
          <p>Canaux, messages directs, fils, notes partagées, appels audio et vidéo, sur votre propre serveur.</p>
          <div class="auth-convo" aria-hidden="true"><div><i></i><span></span></div><div><i></i><span></span></div><div><i></i><span></span></div><div><i></i><span><b></b><b></b><b></b></span></div></div></div>
        <ul class="auth-points">
          <li>${icon('lock')}<span><b>Chiffré de bout en bout.</b> Tes messages et fichiers sont chiffrés dans ton navigateur : le serveur ne peut pas les lire.</span></li>
          <li>${icon('shield')}<span><b>Chez vous.</b> Les données restent sur le serveur de l’équipe, sur votre réseau.</span></li>
        </ul>
      </section>
      <section class="auth-form-wrap"><form class="auth-form" novalidate>
        <h2 data-title></h2><p data-sub></p>
        <div class="seg" role="tablist"><button type="button" role="tab" data-mode="login">Se connecter</button><button type="button" role="tab" data-mode="register">Créer un compte</button></div>
        ${input('username', 'Pseudo', '', 'login register recover', '<div class="input-prefix"><b>@</b><input name="username" maxlength="32" placeholder="awa.ndiaye" autocomplete="username" autocapitalize="none" spellcheck="false" required></div>')}
        ${input('displayName', 'Nom complet <small>(facultatif)</small>', 'maxlength="60" placeholder="Awa Ndiaye" autocomplete="name"', 'register')}
        ${input('recovery', 'Clé de récupération', 'autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD-EFGH-…"', 'recover')}
        ${input('password', '<em data-pwlabel>Mot de passe</em>', '', 'login register recover', `<div class="input-pw"><input name="password" type="password" required><button type="button" data-eye aria-label="Afficher le mot de passe" title="Afficher le mot de passe">${icon('eye')}</button></div><span class="pw-meter" data-meter hidden><i></i><i></i><i></i><small></small></span>`)}
        ${input('password2', 'Confirme le mot de passe', 'type="password" autocomplete="new-password"', 'register recover')}
        <label class="field" data-for="register"><span>Code d’accès de l’équipe</span><input name="code" autocomplete="off" spellcheck="false" placeholder="abcd-efgh"><small>Demande-le à la personne qui administre le chat.</small></label>
        <p class="auth-note" data-for="register">Ton mot de passe protège aussi ta clé de chiffrement. Une fois connecté, crée une <b>clé de récupération</b> : sans elle, un mot de passe oublié rend tes anciens messages illisibles.</p>
        <p class="form-error" role="alert" hidden></p>
        <button class="btn primary" type="submit"></button>
        <p class="auth-links"><button type="button" class="link-btn" data-mode="recover" data-for="login">Mot de passe oublié ?</button><button type="button" class="link-btn" data-mode="login" data-for="recover">Retour à la connexion</button></p>
        <p class="auth-foot">${icon('lock')}<span>Ton mot de passe n’est jamais envoyé : il sert seulement à déverrouiller tes clés, ici.</span></p>
      </form></section>`;
    el.hidden = false;
    const form = $('form', el), err = $('.form-error', el), btn = $('button[type=submit]', el), f = n => form.elements[n];
    const setError = t => { err.textContent = t; err.hidden = !t; };
    const meter = () => {
      const m = $('[data-meter]', el), [n, text] = strength(f('password').value);
      m.hidden = mode === 'login' || !f('password').value; m.dataset.n = n; $('small', m).textContent = text;
    };
    const setMode = m => {
      mode = m;
      el.querySelectorAll('.seg [data-mode]').forEach(b => { b.classList.toggle('on', b.dataset.mode === m); b.setAttribute('aria-selected', b.dataset.mode === m); });
      el.querySelectorAll('[data-for]').forEach(x => { x.hidden = !x.dataset.for.split(' ').includes(m); });
      f('password').autocomplete = m === 'login' ? 'current-password' : 'new-password';
      $('[data-pwlabel]', el).textContent = m === 'recover' ? 'Nouveau mot de passe' : 'Mot de passe';
      $('[data-title]', el).textContent = MODES[m].title;
      $('[data-sub]', el).textContent = MODES[m].sub(workspace);
      btn.textContent = MODES[m].go;
      setError(''); meter();
    };
    form.addEventListener('click', e => {
      const b = e.target.closest('[data-mode]');
      if (b) setMode(b.dataset.mode);
      const eye = e.target.closest('[data-eye]');
      if (eye) { const on = f('password').type === 'password'; f('password').type = f('password2').type = on ? 'text' : 'password'; eye.innerHTML = icon(on ? 'eye-off' : 'eye'); f('password').focus(); }
    });
    f('password').addEventListener('input', meter);
    f('username').value = account || legacy || '';
    setMode(!account && legacy ? 'register' : 'login'); // ancien utilisateur sans compte : on lui propose d'en créer un
    setError(flash);
    (f('username').value ? f('password') : f('username')).focus();

    form.onsubmit = e => {
      e.preventDefault();
      const name = f('username').value.trim().replace(/^@/, ''), pw = f('password').value;
      const stop = (field, text) => { setError(text); f(field).focus(); };
      if (!NAME_RE.test(name)) return stop('username', 'Pseudo : 2 à 32 caractères (lettres, chiffres, . - _), sans espace.');
      if (mode === 'recover' && f('recovery').value.replace(/[^A-Za-z0-9]/g, '').length !== 32) return stop('recovery', 'La clé de récupération compte 32 caractères, en 8 groupes de 4.');
      if (!pw) return stop('password', 'Saisis ton mot de passe.');
      if (mode !== 'login') {
        if (pw.length < 8) return stop('password', 'Le mot de passe doit faire au moins 8 caractères.');
        if (pw !== f('password2').value) return stop('password2', 'Les deux mots de passe ne correspondent pas.');
        if (mode === 'register' && !f('code').value.trim()) return stop('code', 'Saisis le code d’accès de l’équipe.');
      }
      setError('');
      busy(btn, async () => {
        btn.lastChild.textContent = MODES[mode].wait;
        try {
          const session = await RUN[mode]({ name, pw, displayName: f('displayName').value, code: f('code').value.trim(), recovery: f('recovery').value });
          const { fresh, recovered, ...keep } = session;
          try { await E2E.saveSession(keep); } catch {} // navigation privée : il faudra se reconnecter au rechargement
          store.set('account', session.name);
          el.hidden = true; el.innerHTML = '';
          resolve(session);
        } catch (er) { setError(er.message === 'Failed to fetch' ? 'Serveur injoignable : vérifie ta connexion.' : er.message || 'Échec de la connexion'); btn.lastChild.textContent = MODES[mode].go; }
      });
    };
  });
}
const prelogin = name => fetch('/api/prelogin?' + new URLSearchParams({ name })).then(r => r.json());
const RUN = {
  async login({ name, pw }) {
    const pre = await prelogin(name);
    if (!pre.exists) throw new Error('Pseudo ou mot de passe incorrect');
    const { authKey, encKey } = await E2E.deriveFromPassword(pw, pre.kdfSalt);
    const r = await postJson('/api/login', { name, authKey });
    return { name: r.name || pre.name || name, token: r.token, priv: await E2E.openIdentity(encKey, r.encPriv), pub: r.pub };
  },
  async register({ name, pw, displayName, code }) {
    if ((await prelogin(name)).exists) throw new Error('Ce pseudo est déjà pris.');
    const kdfSalt = E2E.randomB64(16), { authKey, encKey } = await E2E.deriveFromPassword(pw, kdfSalt), id = await E2E.createIdentity(encKey);
    const r = await postJson('/api/register', { name, displayName, code, kdfSalt, authKey, pub: id.pub, encPriv: id.encPriv });
    return { name, token: r.token, priv: id.priv, pub: id.pub, fresh: true };
  },
  async recover({ name, pw, recovery }) {
    const rec = await E2E.deriveFromRecovery(recovery);
    const old = await postJson('/api/recover', { name, recoveryKey: rec.authKey });
    const kdfSalt = E2E.randomB64(16), { authKey, encKey } = await E2E.deriveFromPassword(pw, kdfSalt);
    const encPriv = await E2E.rewrapIdentity(rec.encKey, old.encPriv, encKey);
    const r = await postJson('/api/recover/finish', { name, recoveryKey: rec.authKey, authKey, kdfSalt, encPriv });
    return { name: r.name, token: r.token, priv: await E2E.openIdentity(encKey, encPriv), pub: r.pub, recovered: true };
  },
};

// WebCrypto n'existe qu'en HTTPS (ou sur localhost) : sans lui, pas de chiffrement possible
export function showInsecure() {
  const el = $('#auth');
  el.innerHTML = `<section class="auth-brand"><div class="auth-logo"><img src="/icon.svg" alt="">LAN Chat</div><div class="auth-pitch"><h1>Une connexion sécurisée est nécessaire.</h1></div><span></span></section>
    <section class="auth-form-wrap"><div class="auth-form"><h2>Passe en HTTPS</h2>
      <p>Le chiffrement de bout en bout ne fonctionne qu’en HTTPS. Ouvre la version sécurisée du chat ; si le navigateur affiche un avertissement de certificat, choisis « Paramètres avancés » puis « Continuer vers le site ».</p>
      <a class="btn primary" style="width:100%;margin-top:18px" href="https://${esc(location.host + location.pathname)}">Ouvrir la version sécurisée</a></div></section>`;
  el.hidden = false;
}
