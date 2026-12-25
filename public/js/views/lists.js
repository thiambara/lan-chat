// Vues transverses, affichées à la place d'une conversation : non lus, fils, activité, plus tard, brouillons et envois
// programmés, fichiers, recherche, annuaire des canaux et des personnes.
import { $, esc, icon, h, norm, batched } from '../lib/dom.js';
import { fmtWhen, fmtFuture, fmtAgo, fmtSize, plural } from '../lib/format.js';
import { plainPreview, emojiHtml } from '../lib/markdown.js';
import { state, bus, isDm, isGroup, label, nameOf, channel, isMember, dmOther, dmId, people, user, statusOf } from '../core/state.js';
import { api, post, del, patch } from '../core/api.js';
import { decryptAll, decryptMsg } from '../core/keys.js';
import { go, openConvo } from '../core/router.js';
import { Archive } from '../core/archive.js';
import { store } from '../lib/store.js';
import { renderMessage, isCont, whereOf, kindOf, extOf, fileColor } from '../ui/messages.js';
import { weave } from '../ui/weave.js';
import { avatarHtml } from '../ui/avatar.js';
import { drafts } from '../ui/composer.js';
import { openThread } from '../ui/thread.js';
import { openProfile } from '../ui/profile.js';
import { markConvoRead } from '../ui/sidebar.js';
import { toast, menu } from '../ui/layer.js';
import { remindChoices, pickDateTime, viewFile, download } from '../ui/actions.js';
import { createChannel } from '../ui/details.js';
import { topShell } from './channel.js';

const box = $('#view');
const TITLES = {
  unreads: ['inbox', 'Non lus', 'Tout ce que tu n’as pas encore lu, conversation par conversation.'],
  threads: ['thread', 'Fils de discussion', 'Les fils auxquels tu participes, du plus récent au plus ancien.'],
  activity: ['activity', 'Activité', 'Ce qui te concerne : mentions, réponses à tes fils, réactions à tes messages.'],
  later: ['bookmark', 'Plus tard', 'Les messages que tu as gardés de côté, avec leurs rappels.'],
  drafts: ['draft', 'Brouillons et envois', 'Tes messages commencés et ceux programmés pour plus tard.'],
  files: ['clip', 'Fichiers', 'Tout ce qui a été partagé dans tes conversations.'],
  search: ['search', 'Recherche', ''],
  browse: ['hash', 'Canaux', 'Tous les canaux de l’espace de travail. Rejoins ceux qui t’intéressent.'],
  people: ['users', 'Annuaire', 'Toutes les personnes de l’espace de travail.'],
};
let token = 0, shown = '';
export async function openView(r) {
  const [ic, title] = TITLES[r.view];
  topShell(`<span class="top-name">${icon(ic)}<span>${esc(title)}</span></span>`, { q: r.view === 'search' ? r.q : '' });
  $('#banners').innerHTML = ''; $('#banners')._html = '';
  const my = ++token, alive = () => my === token && state.route.view === r.view;
  if (shown !== r.view) { box.innerHTML = ''; box.scrollTop = 0; }
  shown = r.view;
  try { await RENDER[r.view](r, alive); }
  catch (e) { if (alive()) box.innerHTML = empty('info', 'Impossible d’afficher cette page', esc(e.message)); }
}
export const leaveView = () => { token++; shown = ''; box.innerHTML = ''; };
// Rafraîchit la vue affichée quand quelque chose qu'elle montre a changé
const refresh = batched(() => { if (state.route.view !== 'channel' && !document.hidden) openView(state.route); }, 400);
const refreshOn = (events, views) => bus.on(events, () => { if (views.includes(state.route.view)) refresh(); });
refreshOn('message', ['threads', 'activity', 'unreads']);
refreshOn('saved', ['later']);
refreshOn('scheduled drafts', ['drafts']);
refreshOn('channels', ['browse']);
refreshOn('users presence', ['people']);
refreshOn('archive', ['search', 'files']);
refreshOn('resync', ['threads', 'activity', 'unreads', 'later', 'drafts']);

const head = (view, extra = '') => `<div class="view-head"><h1>${esc(TITLES[view][1])}</h1>${TITLES[view][2] ? `<p>${TITLES[view][2]}</p>` : ''}${extra}</div>`;
const empty = (ic, title, text, action = '') => `<div class="empty"><div class="empty-ic">${icon(ic)}</div><h3>${title}</h3><p>${text}</p>${action}</div>`;
const chips = (list, cur) => `<div class="filters">${list.map(([k, l, n]) => `<button type="button" class="chip${cur === k ? ' on' : ''}" data-f="${k}" aria-pressed="${cur === k}">${l}${n ? ` <small>${n}</small>` : ''}</button>`).join('')}</div>`;
const onChip = (view, first) => { $('.filters', box).onclick = e => { const b = e.target.closest('[data-f]'); if (b) go({ view, q: b.dataset.f === first ? '' : b.dataset.f }, { replace: true }); }; };
// Carte : en-tête (où, quand) + message en lecture seule ; cliquer ouvre le message à sa place
function card(m, { headHtml, unread = false, actions = '' } = {}) {
  const el = h(`<div class="item${unread ? ' unread' : ''}" tabindex="0"><div class="item-head">${headHtml || `<b>${esc(whereOf(m))}</b><span class="spacer"></span><span>${esc(fmtWhen(m.ts))}</span>`}</div></div>`);
  el.appendChild(renderMessage(m, false, { card: true, inThread: true }));
  if (actions) el.insertAdjacentHTML('beforeend', `<div class="item-actions">${actions}</div>`);
  const open = () => openMessage(m);
  el.addEventListener('click', e => { if (!e.target.closest('button,a,video,audio,[data-user]')) open(); });
  el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === el) open(); });
  return el;
}
export function openMessage(m) { if (m.parent && !m.broadcast) { openConvo(m.channel); openThread(m.parent, m.id); } else openConvo(m.channel, m.id); }

const RENDER = {
  // ---------- Non lus ----------
  async unreads(r, alive) {
    const { convos } = await api('/api/unreads');
    await decryptAll(convos.flatMap(c => c.messages));
    if (!alive()) return;
    const total = convos.reduce((n, c) => n + c.count, 0);
    box.innerHTML = head('unreads', total ? `<button type="button" class="btn sm" data-allread>${icon('check', 'sm')}Tout marquer comme lu</button>` : '');
    if (!total) { box.insertAdjacentHTML('beforeend', empty('check-circle', 'Tu es à jour', 'Aucun message non lu. Tu peux souffler.')); return; }
    $('[data-allread]', box).onclick = async () => { await Promise.all(convos.map(c => markConvoRead(c.channel))); openView(state.route); };
    for (const c of convos) {
      const el = h(`<details class="th-card un-card" open><summary class="th-card-head">${icon('chev-down', 'sm')}<b>${esc(label(c.channel))}</b>${c.mentions && !isDm(c.channel) ? `<span class="badge">${c.mentions}</span>` : ''}<span class="spacer"></span><span>${plural(c.count, 'message', 'messages')}</span></summary></details>`);
      if (c.count > c.messages.length) el.appendChild(h(`<div class="th-more"><button type="button" class="link-btn">Voir les ${c.count - c.messages.length} messages plus anciens</button></div>`));
      let prev = null;
      for (const m of c.messages) { el.appendChild(renderMessage(m, isCont(m, prev), { unread: true })); prev = m; }
      el.appendChild(h(`<div class="th-foot"><button type="button" class="btn sm primary" data-u="open">Ouvrir</button><button type="button" class="btn sm" data-u="read">${icon('check', 'sm')}Marquer comme lu</button></div>`));
      el.addEventListener('click', e => {
        const b = e.target.closest('[data-u], .th-more button');
        if (!b) return;
        if (b.dataset.u === 'read') { markConvoRead(c.channel); el.remove(); if (!$('.un-card', box)) openView(state.route); } else openConvo(c.channel);
      });
      box.appendChild(el);
    }
  },

  // ---------- Fils ----------
  async threads(r, alive) {
    const { threads } = await api('/api/threads');
    await decryptAll(threads.flatMap(t => [t.parent, ...t.latest]));
    if (!alive()) return;
    box.innerHTML = head('threads', threads.some(t => state.threadUnread.has(t.parent.id)) ? '<button type="button" class="btn sm" data-allread>Tout marquer comme lu</button>' : '');
    $('[data-allread]', box)?.addEventListener('click', () => { for (const id of [...state.threadUnread]) { state.threadUnread.delete(id); post('/api/read', { key: 't:' + id, latest: true }).catch(() => {}); } bus.emit('unread'); openView(state.route); });
    if (!threads.length) { box.insertAdjacentHTML('beforeend', empty('thread', 'Aucun fil pour l’instant', 'Survole un message et choisis « Répondre dans un fil » : la conversation continue à côté, sans encombrer le canal.')); return; }
    for (const { parent, latest } of threads) {
      const unread = state.threadUnread.has(parent.id);
      const c = h(`<div class="th-card"><div class="th-card-head"><b>${esc(label(parent.channel))}</b><span class="spacer"></span>${unread ? '<span class="new">Nouvelles réponses</span> · ' : ''}<span>${plural(parent.thread.count, 'réponse', 'réponses')}</span></div></div>`);
      c.appendChild(renderMessage(parent, false, { inThread: true, isParent: true }));
      const hidden = parent.thread.count - latest.length;
      if (hidden > 0) c.appendChild(h(`<div class="th-more"><button type="button" class="link-btn">Voir ${plural(hidden, 'réponse de plus', 'réponses de plus')}</button></div>`));
      let prev = null;
      for (const m of latest) { c.appendChild(renderMessage(m, isCont(m, prev), { inThread: true })); prev = m; }
      c.appendChild(h(`<div class="th-foot"><button type="button" class="btn sm">${icon('thread', 'sm')}Répondre…</button></div>`));
      c.querySelectorAll('.th-more button, .th-foot button').forEach(b => { b.onclick = () => openThread(parent.id); });
      box.appendChild(c);
    }
  },

  // ---------- Activité ----------
  async activity(r, alive) {
    const { items } = await api('/api/activity');
    await decryptAll(items.map(i => i.message));
    if (!alive()) return;
    const filter = r.q || 'all', count = k => items.filter(i => i.kind === k).length;
    const list = items.filter(i => filter === 'all' || i.kind === filter);
    box.innerHTML = head('activity') + chips([['all', 'Tout', items.length], ['mention', 'Mentions', count('mention')], ['reply', 'Réponses', count('reply')], ['reaction', 'Réactions', count('reaction')]], filter);
    onChip('activity', 'all');
    if (!list.length) { box.insertAdjacentHTML('beforeend', empty('activity', 'Rien de neuf', 'Quand quelqu’un te mentionne, répond à un de tes fils ou réagit à ton message, ça s’affiche ici.')); return; }
    const wrap = h('<div class="card-list"></div>');
    for (const { kind, message: m } of list) {
      const read = state.reads[m.parent && !m.broadcast ? 't:' + m.parent : m.channel] || 0;
      const reacts = Object.entries(m.reactions || {}).map(([e, us]) => [e, us.filter(u => u !== state.me)]).filter(([, us]) => us.length);
      const who = [...new Set(reacts.flatMap(([, us]) => us))];
      const what = kind === 'mention' ? `${icon('at')}<b>${esc(nameOf(m.user))}</b> t’a mentionné · ${esc(whereOf(m))}`
        : kind === 'reply' ? `${icon('thread')}<b>${esc(nameOf(m.user))}</b> a répondu · ${esc(whereOf(m))}`
        : `<span>${reacts.map(([e]) => emojiHtml(e)).join(' ')}</span><b>${esc(who.slice(0, 3).map(nameOf).join(', '))}${who.length > 3 ? ` et ${who.length - 3} autre(s)` : ''}</b> ${who.length > 1 ? 'ont' : 'a'} réagi · ${esc(label(m.channel))}`;
      wrap.appendChild(card(m, { headHtml: `${what}<span class="spacer"></span><span>${esc(fmtAgo(m.ts))}</span>`, unread: kind !== 'reaction' && m.id > read }));
    }
    box.appendChild(wrap);
  },

  // ---------- Plus tard ----------
  async later(r, alive) {
    const { items } = await api('/api/saved');
    await decryptAll(items.map(i => i.message));
    if (!alive()) return;
    const tab = r.q === 'done' ? 'done' : 'open';
    const list = items.filter(i => (tab === 'done') === i.done);
    box.innerHTML = head('later') + chips([['open', 'En cours', items.filter(i => !i.done).length], ['done', 'Terminés']], tab);
    onChip('later', 'open');
    if (!list.length) {
      box.insertAdjacentHTML('beforeend', tab === 'done' ? empty('check-circle', 'Rien de terminé', 'Les messages marqués « Terminé » se rangent ici.')
        : empty('bookmark', 'Rien de côté', 'Survole un message et clique sur le signet pour le garder ici. Avec « Me le rappeler », tu reçois un rappel au bon moment.'));
      return;
    }
    const wrap = h('<div class="card-list"></div>');
    for (const it of list) {
      const due = it.remindAt && !it.done;
      const late = due && it.remindAt < Date.now();
      const el = card(it.message, {
        headHtml: `<b>${esc(whereOf(it.message))}</b><span class="spacer"></span>${due ? `<span class="${late ? 'late' : 'due'}">${icon('alarm')} ${late ? 'Rappel passé' : 'Rappel ' + esc(fmtFuture(it.remindAt))}</span>` : `<span>Gardé ${esc(fmtAgo(it.ts))}</span>`}`,
        actions: `<button type="button" class="btn sm" data-l="done">${icon('check', 'sm')}${it.done ? 'Remettre en cours' : 'Terminé'}</button>
          ${it.done ? '' : `<button type="button" class="btn sm" data-l="remind">${icon('alarm', 'sm')}${it.remindAt ? 'Changer le rappel' : 'Me le rappeler'}</button>`}
          <button type="button" class="btn sm ghost" data-l="remove">${icon('trash', 'sm')}Retirer</button>`,
      });
      el.querySelector('.item-actions').addEventListener('click', e => {
        const b = e.target.closest('[data-l]');
        if (!b) return;
        e.stopPropagation();
        const save = body => post(`/api/messages/${it.id}/save`, body).catch(err => toast(err.message));
        if (b.dataset.l === 'done') save({ on: true, done: !it.done, remindAt: it.remindAt });
        if (b.dataset.l === 'remove') save({ on: false });
        if (b.dataset.l === 'remind') menu(b, [...remindChoices().map(ch => ({ label: ch.label, hint: ch.hint, run: () => save({ on: true, remindAt: ch.run() }) })),
          '-', { label: 'Choisir une date…', icon: 'clock', run: async () => { const ts = await pickDateTime({ title: 'Me le rappeler', ok: 'Programmer le rappel' }); if (ts) save({ on: true, remindAt: ts }); } },
          ...(it.remindAt ? [{ label: 'Supprimer le rappel', icon: 'x', run: () => save({ on: true, remindAt: null }) }] : [])]);
      });
      wrap.appendChild(el);
    }
    box.appendChild(wrap);
  },

  // ---------- Brouillons et envois programmés ----------
  async drafts(r, alive) {
    const { items } = await api('/api/scheduled');
    for (const s of items) { s.user = state.me; s.ts = s.at; await decryptMsg(s); }
    if (!alive()) return;
    const all = drafts.all();
    const dlist = Object.entries(all).map(([key, d]) => { const [ch, parent] = key.split('|'); return { key, ch, parent: Number(parent), ...d }; })
      .filter(d => isDm(d.ch) ? d.ch.slice(1).split('|').includes(state.me) : channel(d.ch)).sort((a, b) => b.ts - a.ts);
    box.innerHTML = head('drafts');
    if (!dlist.length && !items.length) { box.insertAdjacentHTML('beforeend', empty('draft', 'Aucun brouillon', 'Un message commencé et pas envoyé est gardé ici, conversation par conversation. Pour programmer un envoi, utilise la flèche à côté du bouton Envoyer.')); return; }
    const wrap = h('<div class="card-list"></div>');
    if (items.length) {
      wrap.insertAdjacentHTML('beforeend', `<div class="mi-label list-label">Programmés · ${items.length}</div>`);
      for (const s of items) {
        const el = h(`<div class="item"><div class="item-head">${icon('clock')}<b>${esc(label(s.channel))}${s.parent ? ' · dans un fil' : ''}</b><span class="spacer"></span>${s.error ? `<span class="late">Non envoyé : ${esc(s.error)}</span>` : `<span class="due">Envoi ${esc(fmtFuture(s.at))}</span>`}</div>
          <div class="body">${s.locked ? '<p class="locked">Message chiffré</p>' : `<p>${esc(plainPreview(s.text, 400) || (s.poll ? 'Sondage : ' + s.poll.question : ''))}</p>`}</div>
          <div class="item-actions"><button type="button" class="btn sm primary" data-s="now">${icon('send', 'sm')}Envoyer maintenant</button><button type="button" class="btn sm" data-s="when">${icon('clock', 'sm')}Changer l’heure</button><button type="button" class="btn sm ghost" data-s="cancel">${icon('trash', 'sm')}Annuler l’envoi</button></div></div>`);
        el.addEventListener('click', async e => {
          const b = e.target.closest('[data-s]');
          if (!b) return;
          try {
            if (b.dataset.s === 'now') { await post(`/api/scheduled/${s.id}/send`); toast('Message envoyé'); }
            if (b.dataset.s === 'cancel') {
              await del(`/api/scheduled/${s.id}`);
              if (!s.locked) drafts.set(`${s.channel}|${s.parent || 0}`, s.text || '');
              toast('Envoi annulé, le texte est revenu dans tes brouillons');
            }
            if (b.dataset.s === 'when') { const at = await pickDateTime({ title: 'Changer l’heure d’envoi', ok: 'Programmer', initial: s.at }); if (at) await patch(`/api/scheduled/${s.id}`, { at }); }
            openView(state.route);
          } catch (err) { toast(err.message); }
        });
        wrap.appendChild(el);
      }
    }
    if (dlist.length) {
      wrap.insertAdjacentHTML('beforeend', `<div class="mi-label list-label">Brouillons · ${dlist.length}</div>`);
      for (const d of dlist) {
        const el = h(`<div class="item" tabindex="0"><div class="item-head">${icon('draft')}<b>${esc(label(d.ch))}${d.parent ? ' · dans un fil' : ''}</b><span class="spacer"></span><span>${esc(fmtAgo(d.ts))}</span></div>
          <div class="body"><p>${esc(plainPreview(d.text, 400))}</p></div>
          <div class="item-actions"><button type="button" class="btn sm" data-d="open">${icon('edit', 'sm')}Reprendre</button><button type="button" class="btn sm ghost" data-d="del">${icon('trash', 'sm')}Supprimer</button></div></div>`);
        el.addEventListener('click', e => {
          const b = e.target.closest('[data-d]');
          if (b?.dataset.d === 'del') { drafts.set(d.key, ''); el.remove(); return; }
          if (b || !e.target.closest('button')) { openConvo(d.ch); if (d.parent) openThread(d.parent); }
        });
        wrap.appendChild(el);
      }
    }
    box.appendChild(wrap);
  },

  // ---------- Recherche ----------
  async search(r, alive) {
    const q = (r.q || '').trim();
    if (!$('.search-head', box)) {
      box.innerHTML = '<div class="view-head search-head"><h1></h1><p></p></div><div class="filters s-filters"></div><div class="s-out"></div>';
      $('.s-filters', box).onclick = e => { const b = e.target.closest('[data-sf]'); if (b) searchFilter(b, b.dataset.sf); };
    }
    const h1 = $('h1', box), sub = $('.search-head p', box), out = $('.s-out', box);
    const f = parseQuery(q);
    const chip = (k, text, on) => `<button type="button" class="chip${on ? ' on' : ''}" data-sf="${k}">${esc(text)}${icon(on ? 'x' : 'chev-down', 'xs')}</button>`;
    $('.s-filters', box).innerHTML = chip('de', f.from ? `De ${nameOf(findUser(f.from) || f.from)}` : 'De', f.from) + chip('dans', f.inCh ? `Dans ${convoLabel(f.inCh)}` : 'Dans', f.inCh)
      + chip('avec', f.has ? `Avec ${f.has}` : 'Contient', f.has) + chip('date', f.after || f.before ? [f.after && `Depuis ${f.after}`, f.before && `Avant ${f.before}`].filter(Boolean).join(' · ') : 'Période', f.after || f.before);
    if (!q) {
      h1.textContent = 'Rechercher'; sub.textContent = 'Dans tous tes messages et fichiers. Tout se passe dans ton navigateur, sur tes messages déchiffrés.';
      const last = store.json('searches', []);
      out.innerHTML = last.length ? `<div class="mi-label list-label">Recherches récentes</div><div class="row-list">${last.map(x => `<a class="row" href="#/search/${encodeURIComponent(x)}"><span class="row-ic">${icon('clock')}</span><span class="row-text"><b>${esc(x)}</b></span></a>`).join('')}</div>`
        : empty('search', 'Que cherches-tu ?', 'Un mot, une « phrase exacte » entre guillemets, le nom d’un fichier… Les filtres ci-dessus affinent.');
      Archive.load().catch(() => {});
      return;
    }
    if (!Archive.complete) Archive.load().catch(e => toast(e.message));
    const found = runSearch(f), more = Archive.complete ? '' : ` · ${Archive.size.toLocaleString('fr-FR')} messages parcourus…`;
    if (!alive()) return;
    h1.textContent = found.length ? plural(found.length, 'résultat', 'résultats') : Archive.complete ? 'Aucun résultat' : 'Recherche…';
    sub.textContent = `pour « ${q} »${more}`;
    clearTimeout(rememberTimer);
    if (found.length) rememberTimer = setTimeout(() => store.setJson('searches', [q, ...store.json('searches', []).filter(x => x !== q && !q.startsWith(x))].slice(0, 8)), 1500);
    out.innerHTML = '';
    if (!found.length) { if (Archive.complete) out.innerHTML = empty('search', 'Rien trouvé', 'Essaie avec moins de mots, ou retire un filtre.'); return; }
    paged(out, found, m => { const c = card(m); if (f.words.length) highlight(c, f.words); return c; });
  },

  // ---------- Fichiers ----------
  async files(r, alive) {
    if (!$('.f-out', box)) box.innerHTML = head('files') + '<div class="f-chips"></div><div class="f-out"></div>';
    if (!Archive.complete) Archive.load().catch(e => toast(e.message));
    const all = Archive.list.flatMap(m => (m.atts || []).map(f => ({ m, f, kind: kindOf(f) })));
    const group = k => (['image', 'video'].includes(k) ? 'media' : ['voice', 'audio'].includes(k) ? 'audio' : 'doc');
    const filter = r.q || 'all', n = k => all.filter(x => group(x.kind) === k).length;
    if (!alive()) return;
    $('.f-chips', box).innerHTML = chips([['all', 'Tout', all.length], ['media', 'Images et vidéos', n('media')], ['doc', 'Documents', n('doc')], ['audio', 'Audio', n('audio')]], filter);
    onChip('files', 'all');
    const list = all.filter(x => filter === 'all' || group(x.kind) === filter), out = $('.f-out', box);
    out.innerHTML = '';
    if (!list.length) { out.innerHTML = Archive.complete ? empty('clip', 'Aucun fichier', 'Les fichiers partagés dans tes conversations s’afficheront ici.') : '<div class="edge"><span class="spin"></span></div>'; return; }
    paged(out, list, x => fileRow(x), 'row-list');
  },

  // ---------- Annuaire des canaux ----------
  async browse() {
    if (!$('.browse-list', box)) {
      box.innerHTML = head('browse', `<div class="view-tools"><input class="input" data-filter placeholder="Rechercher un canal…" aria-label="Filtrer les canaux"><button type="button" class="btn primary" data-b="create">${icon('plus', 'sm')}Créer un canal</button></div>`) + '<div class="browse-list"></div>';
      $('[data-filter]', box).addEventListener('input', () => RENDER.browse());
      $('.view-tools [data-b]', box).onclick = () => createChannel();
      $('.browse-list', box).onclick = async e => {
        const b = e.target.closest('[data-b]'), row = e.target.closest('.browse-row');
        if (!row) return;
        const ch = row.dataset.ch;
        if (b?.dataset.b === 'join') { try { await post(`/api/channels/${encodeURIComponent(ch)}/join`); toast(`Tu as rejoint #${ch}`); } catch (err) { toast(err.message); } return; }
        if (b?.dataset.b === 'leave') return bus.emit('leave-channel', ch);
        openConvo(ch);
      };
    }
    const q = norm($('[data-filter]', box).value.trim());
    const list = [...state.channels.values()].filter(c => c.kind !== 'group' && (norm(c.name).includes(q) || norm(c.topic + c.description).includes(q)))
      .sort((a, b) => a.archived - b.archived || (state.last[b.name] || 0) - (state.last[a.name] || 0));
    $('.browse-list', box).innerHTML = list.map(c => `<div class="browse-row" data-ch="${esc(c.name)}">${weave(c.name, { cell: 2 })}
        <div class="row-text"><b>${icon(c.archived ? 'archive' : c.private ? 'lock' : 'hash', 'sm')}${esc(c.name)}${c.archived ? ' <span class="tag">archivé</span>' : ''}</b>
        <small>${isMember(c.name) ? `<span class="joined">${icon('check', 'xs')}Membre</span> · ` : ''}${plural(c.members.length, 'membre', 'membres')}${c.topic ? ' · ' + esc(c.topic) : c.description ? ' · ' + esc(c.description) : ''}</small></div>
        ${c.archived ? '' : isMember(c.name) ? (c.name === 'general' ? '' : '<button type="button" class="btn sm" data-b="leave">Quitter</button>') : '<button type="button" class="btn sm primary" data-b="join">Rejoindre</button>'}</div>`).join('')
      || '<div class="pane-empty">Aucun canal ne correspond.</div>';
  },

  // ---------- Annuaire des personnes ----------
  async people() {
    if (!$('.people', box)) {
      box.innerHTML = head('people', '<div class="view-tools"><input class="input" data-filter placeholder="Nom, fonction…" aria-label="Filtrer les personnes"></div>') + '<div class="people"></div>';
      $('[data-filter]', box).addEventListener('input', () => RENDER.people());
      $('.people', box).onclick = e => {
        const c = e.target.closest('[data-name]');
        if (!c) return;
        if (e.target.closest('[data-dm]')) openConvo(dmId(c.dataset.name)); else openProfile(c.dataset.name);
      };
    }
    const q = norm($('[data-filter]', box).value.trim());
    const list = [user(state.me), ...people()].filter(u => norm(`${u.name} ${nameOf(u.name)} ${u.title}`).includes(q));
    $('.people', box).innerHTML = list.map(u => { const st = statusOf(u.name); return `<div class="p-card" data-name="${esc(u.name)}">${avatarHtml(u.name, { size: 's56', presence: true })}
      <button type="button" class="p-name">${esc(nameOf(u.name))}${u.name === state.me ? ' (toi)' : ''}</button><small>${esc(u.title || '@' + u.name)}</small>${st ? `<span class="p-st">${emojiHtml(st.emoji)} ${esc(st.text)}</span>` : ''}
      <button type="button" class="btn sm" data-dm>${icon('thread', 'sm')}Écrire</button></div>`; }).join('') || '<div class="pane-empty">Personne ne correspond.</div>';
  },
};
// Affiche une longue liste par tranches, au fil du défilement
let pager = null;
function paged(out, items, make, cls = 'card-list') {
  pager?.disconnect();
  const wrap = h(`<div class="${cls}"></div>`), end = h('<div class="edge"></div>');
  out.append(wrap, end);
  let n = 0;
  const add = () => { for (const x of items.slice(n, n + 40)) wrap.appendChild(make(x)); n += 40; if (n >= items.length) { pager?.disconnect(); end.remove(); } };
  add();
  if (n < items.length) { pager = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) add(); }, { root: box, rootMargin: '600px' }); pager.observe(end); }
}
export function fileRow({ m, f, kind = kindOf(f) }) {
  const el = h(`<div class="row file-row" tabindex="0"><span class="tile" style="--fc:${fileColor(f.name)}">${kind === 'voice' ? icon('mic', 'sm') : kind === 'image' ? icon('image', 'sm') : esc(extOf(f.name).slice(0, 4) || 'fic')}</span>
    <span class="row-text"><b>${esc(kind === 'voice' ? 'Message vocal' : f.name || 'Fichier')}</b><small>${esc(nameOf(m.user))} · ${esc(label(m.channel))} · ${esc(fmtWhen(m.ts))} · ${fmtSize(f.size || 0)}</small></span>
    <button type="button" class="icon-btn" data-fr="save" title="Télécharger" aria-label="Télécharger">${icon('download')}</button></div>`);
  el.onclick = e => (e.target.closest('[data-fr]') ? download(m.channel, f) : ['image', 'text', 'pdf'].includes(kind) ? viewFile(m, f.id) : openMessage(m));
  el.onkeydown = e => { if (e.key === 'Enter' && e.target === el) el.click(); };
  return el;
}

// ---------- Syntaxe de recherche ----------
// de:@awa  dans:#general  avec:fichier|image|lien|sondage  depuis:2026-01-31  avant:2026-02-28  "phrase exacte"
let rememberTimer = null;
const findUser = n => [...state.users.keys()].find(u => u.toLowerCase() === n.toLowerCase()) || [...state.users.keys()].find(u => norm(nameOf(u)).replace(/\s+/g, '.') === norm(n));
const convoLabel = v => (channel(v) ? label(v) : findUser(v) ? nameOf(findUser(v)) : v);
const RE = { from: /(?:^|\s)(?:de|from):@?(\S+)/i, inCh: /(?:^|\s)(?:dans|in):[#@]?(\S+)/i, has: /(?:^|\s)(?:avec|has):(\S+)/i, after: /(?:^|\s)(?:depuis|apr[eè]s|after):(\d{4}-\d{2}-\d{2})/i, before: /(?:^|\s)(?:avant|before):(\d{4}-\d{2}-\d{2})/i };
function parseQuery(q) {
  const f = {};
  for (const [k, re] of Object.entries(RE)) q = q.replace(re, (_, v) => { f[k] = v; return ' '; });
  f.words = [];
  q = q.replace(/["«“]([^"»”]+)["»”]/g, (_, p) => { f.words.push(norm(p.trim())); return ' '; });
  f.words.push(...norm(q).split(/\s+/).filter(Boolean));
  return f;
}
const HAS = { fichier: m => m.atts?.length, file: m => m.atts?.length, image: m => m.atts?.some(a => kindOf(a) === 'image'), lien: m => /https?:\/\//.test(m.text || ''), link: m => /https?:\/\//.test(m.text || ''), sondage: m => m.poll, vocal: m => m.atts?.some(a => a.voice) };
function runSearch(f) {
  const from = f.from && (findUser(f.from) || '?'), who = f.inCh && findUser(f.inCh);
  const inCh = f.inCh && (channel(f.inCh) ? f.inCh : who ? dmId(who) : '?');
  const after = f.after ? new Date(f.after + 'T00:00').getTime() : 0, before = f.before ? new Date(f.before + 'T00:00').getTime() : Infinity;
  const has = f.has && (HAS[norm(f.has)] || (() => true));
  return Archive.list.filter(m => !m.call && !m.locked && (!from || m.user === from) && (!inCh || m.channel === inCh) && m.ts >= after && m.ts < before
    && (!has || has(m)) && (!f.words.length || f.words.every(w => Archive.text(m).includes(w))));
}
function searchFilter(btn, kind) {
  const q = (state.route.q || '').trim(), f = parseQuery(q);
  const without = (...keys) => keys.reduce((s, k) => s.replace(RE[k], ' '), q).replace(/\s+/g, ' ').trim();
  const apply = (keys, add) => go({ view: 'search', q: `${without(...keys)} ${add}`.trim() }, { replace: true });
  if (kind === 'de') return f.from ? apply(['from'], '') : menu(btn, [user(state.me), ...people()].slice(0, 30).map(u => ({ label: u.name === state.me ? 'Moi' : nameOf(u.name), run: () => apply(['from'], `de:@${u.name}`) })));
  if (kind === 'dans') {
    if (f.inCh) return apply(['inCh'], '');
    const convos = [...state.channels.values()].filter(c => c.members.includes(state.me)).map(c => c.name).concat([...state.dms]).sort((a, b) => (state.last[b] || 0) - (state.last[a] || 0));
    return menu(btn, convos.slice(0, 30).map(ch => ({ label: label(ch), icon: isDm(ch) ? 'thread' : isGroup(ch) ? 'users' : 'hash', run: () => apply(['inCh'], `dans:${isDm(ch) ? '@' + dmOther(ch) : ch}`) })));
  }
  if (kind === 'avec') return f.has ? apply(['has'], '') : menu(btn, [['un fichier', 'fichier', 'clip'], ['une image', 'image', 'image'], ['un lien', 'lien', 'link'], ['un sondage', 'sondage', 'chart'], ['un message vocal', 'vocal', 'mic']].map(([l, v, ic]) => ({ label: `Contient ${l}`, icon: ic, run: () => apply(['has'], `avec:${v}`) })));
  if (f.after || f.before) return apply(['after', 'before'], '');
  const day = n => new Date(Date.now() - n * 864e5).toLocaleDateString('sv');
  menu(btn, [['Aujourd’hui', 0], ['7 derniers jours', 7], ['30 derniers jours', 30], ['12 derniers mois', 365]].map(([l, n]) => ({ label: l, icon: 'clock', run: () => apply(['after', 'before'], `depuis:${day(n)}`) }))
    .concat({ label: 'Avant une date…', icon: 'clock', run: async () => { const { pickDate } = await import('../ui/details.js'); const d = await pickDate('Messages envoyés avant le'); if (d) apply(['after', 'before'], `avant:${d}`); } }));
}

// Surligne les mots cherchés dans le texte des résultats (sans toucher au HTML), accents ignorés
function highlight(root, words) {
  for (const body of root.querySelectorAll('.body, .fname')) {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT), nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      const text = n.nodeValue.normalize('NFC'), plain = norm(text);
      if (plain.length !== text.length) continue; // caractères composés : on ne surligne pas plutôt que de mal couper
      const cuts = [];
      for (const w of words) for (let i = plain.indexOf(w); i >= 0; i = plain.indexOf(w, i + w.length)) cuts.push([i, i + w.length]);
      if (!cuts.length) continue;
      cuts.sort((a, b) => a[0] - b[0]);
      const out = [];
      let at = 0;
      for (const [a, b] of cuts) { if (a < at) continue; out.push(text.slice(at, a), h(`<mark>${esc(text.slice(a, b))}</mark>`)); at = b; }
      n.replaceWith(...out, text.slice(at));
    }
  }
}
