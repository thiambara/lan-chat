// Appels audio et vidéo en tête-à-tête — WebRTC, aucune dépendance.
//
// Déroulé : l'appelant envoie une « offre » (description de session SDP), l'appelé répond par une « réponse ».
// Le son et l'image circulent ensuite directement entre les deux navigateurs, chiffrés par WebRTC (DTLS-SRTP).
// Les SDP passent par le serveur mais sont chiffrés avec la clé de la conversation privée : le serveur ne peut
// pas remplacer les empreintes DTLS pour s'intercaler dans l'appel. L'identifiant d'appel est inclus dans le
// chiffré pour qu'une ancienne offre ne puisse pas être rejouée.
// Seul l'appelant écrit la trace de l'appel dans la conversation (« Appel audio · 3 min », « Appel manqué »).
import { esc, icon, morph } from '../lib/dom.js';
import { fmtDur } from '../lib/format.js';
import { Tones } from '../lib/sound.js';
import { E2E } from '../lib/e2e.js';
import { state, bus, nameOf, dmId, dmOther, isDm } from '../core/state.js';
import { post, beacon } from '../core/api.js';
import { DEVICE_ID } from '../core/device.js';
import { keyFor } from '../core/keys.js';
import { toast } from '../ui/layer.js';
import { avatarHtml } from '../ui/avatar.js';
import { systemNotify } from '../ui/notify.js';
import { Local, getIce, waitIce, watchLevel, callsSupported, canShareScreen, mediaError } from './media.js';
import { Stage } from './stage.js';
import { Huddle } from './huddle.js';

export const Call = (() => {
  const RING_TIMEOUT = 45000;
  let call = null; // { id, peer, role: 'caller'|'callee', state: 'calling'|'ringing'|'connecting'|'active'|'reconnecting', pc, audio, startedAt, video, … }

  const signal = (to, kind, callId, extra = {}) => post('/api/call', { to, kind, callId, deviceId: DEVICE_ID, ...extra });
  const encSdp = async (peer, desc, callId) => E2E.encryptPayload(await keyFor(dmId(peer)), { type: desc.type, sdp: desc.sdp, callId }, dmId(peer));
  async function decSdp(peer, enc, callId) {
    const p = await E2E.decryptPayload(await keyFor(dmId(peer)), enc, dmId(peer));
    if (p.callId !== callId) throw new Error('signal d’appel incohérent');
    return { type: p.type, sdp: p.sdp };
  }
  const openLocal = c => Local.open({
    senders: kind => (kind === 'video' ? [c.videoTx?.sender] : c.pc?.getSenders().filter(s => s.track?.kind === 'audio') || []).filter(Boolean),
    peers: () => 1,
    changed: what => { if (what === 'video') tellVideo(c); render(); },
  });
  // L'autre doit savoir ce que montre la voie vidéo (caméra, écran ou rien)
  function tellVideo(c) { if (call === c && ['active', 'reconnecting'].includes(c.state)) signal(c.peer, 'screen', c.id, { on: !!Local.kind, video: Local.kind || undefined }).catch(() => {}); }
  const syncStage = c => Stage.set(c.peer, c.peerVideo ? c.remoteVideo : null, c.peerVideo);

  async function makePc(c) {
    const pc = new RTCPeerConnection({ iceServers: await getIce() });
    pc.ontrack = e => {
      if (e.track.kind === 'video') { c.remoteVideo = e.track; return syncStage(c); }
      const stream = e.streams[0] || new MediaStream([e.track]);
      c.audio.srcObject = stream;
      c.audio.play().catch(() => {});
      c.stopLevel?.();
      c.stopLevel = watchLevel(stream, on => { document.querySelector('#callUi .call-avatar')?.classList.toggle('speaking', on); Stage.speaking(c.peer, on); });
    };
    pc.onconnectionstatechange = () => {
      if (call !== c) return;
      const st = pc.connectionState;
      clearTimeout(c.dropTimer);
      if (st === 'connected') {
        if (!c.startedAt) c.startedAt = Date.now();
        c.state = 'active';
        if (Local.kind) tellVideo(c);
      } else if (st === 'disconnected') {
        // Coupure réseau passagère : WebRTC tente de se rétablir seul ; au-delà de 15 s on raccroche proprement.
        c.state = 'reconnecting';
        c.dropTimer = setTimeout(() => {
          if (call !== c || pc.connectionState === 'connected') return;
          toast('Appel interrompu : connexion perdue.');
          signal(c.peer, 'hangup', c.id).catch(() => {});
          end('ended');
        }, 15000);
      } else if (st === 'failed') {
        toast(c.startedAt ? 'Appel interrompu : connexion perdue.' : 'Connexion impossible : le réseau bloque l’appel (un relais TURN serait nécessaire).');
        signal(c.peer, 'hangup', c.id).catch(() => {});
        return end(c.startedAt ? 'ended' : 'failed');
      }
      render();
    };
    return pc;
  }

  // ---------- Appeler ----------
  async function start(peer, camera = false) {
    if (call || Huddle.active()) return toast('Un appel est déjà en cours');
    if (!callsSupported()) return toast('Les appels ne sont pas pris en charge par ce navigateur.');
    if (!state.users.has(peer) || peer === state.me) return toast('Impossible d’appeler cette personne');
    const c = call = { id: crypto.randomUUID(), peer, role: 'caller', state: 'calling', audio: new Audio(), camera };
    c.audio.play().catch(() => {}); // débloque la lecture audio pendant le clic
    render();
    try {
      await openLocal(c);
      if (call !== c) return;
      if (camera) await Local.show('camera');
      if (call !== c) return;
      c.pc = await makePc(c);
      if (call !== c) return c.pc.close();
      Local.stream.getTracks().forEach(t => c.pc.addTrack(t, Local.stream));
      c.videoTx = c.pc.addTransceiver('video', { direction: 'sendrecv' }); // caméra ou écran
      await Local.attach(c.videoTx.sender);
      await c.pc.setLocalDescription(await c.pc.createOffer());
      await waitIce(c.pc);
      if (call !== c) return;
      const { delivered, pushed } = await signal(peer, 'offer', c.id, { enc: await encSdp(peer, c.pc.localDescription, c.id), camera: !!Local.kind });
      if (call !== c) return;
      if (!delivered && !pushed) { toast(`${nameOf(peer)} est hors ligne : ton appel apparaîtra comme manqué.`); return end('missed'); }
      Tones.ringback();
      c.timeout = setTimeout(() => { if (call === c && c.state === 'calling') { signal(peer, 'cancel', c.id).catch(() => {}); end('missed'); } }, RING_TIMEOUT);
    } catch (err) {
      if (call !== c) return;
      toast(mediaError(err));
      cleanup();
    }
  }

  // ---------- Recevoir ----------
  async function accept(camera = false) {
    const c = call;
    if (!c || c.role !== 'callee' || c.state !== 'ringing') return;
    Tones.stop();
    stopTitleFlash();
    clearTimeout(c.timeout);
    c.state = 'connecting';
    c.audio.play().catch(() => {});
    render();
    try {
      await openLocal(c);
      if (call !== c) return;
      if (camera) await Local.show('camera');
      if (call !== c) return;
      c.pc = await makePc(c);
      if (call !== c) return c.pc.close();
      Local.stream.getTracks().forEach(t => c.pc.addTrack(t, Local.stream));
      await c.pc.setRemoteDescription(await decSdp(c.peer, c.offerEnc, c.id));
      c.videoTx = c.pc.getTransceivers().find(t => t.receiver.track?.kind === 'video');
      if (c.videoTx) { c.videoTx.direction = 'sendrecv'; await Local.attach(c.videoTx.sender); }
      await c.pc.setLocalDescription(await c.pc.createAnswer());
      await waitIce(c.pc);
      if (call !== c) return;
      await signal(c.peer, 'answer', c.id, { enc: await encSdp(c.peer, c.pc.localDescription, c.id) });
    } catch (err) {
      if (call !== c) return;
      toast(mediaError(err));
      signal(c.peer, 'decline', c.id).catch(() => {});
      cleanup();
    }
  }
  function decline() {
    const c = call;
    if (!c || c.role !== 'callee') return;
    signal(c.peer, 'decline', c.id).catch(() => {});
    cleanup();
  }
  function hangup() {
    const c = call;
    if (!c) return;
    if (c.role === 'callee' && c.state === 'ringing') return decline();
    if (c.role === 'caller' && c.state === 'calling') { signal(c.peer, 'cancel', c.id).catch(() => {}); return end('missed'); }
    signal(c.peer, 'hangup', c.id).catch(() => {});
    end('ended');
  }

  // Signaux reçus via le flux temps réel (événement « call »)
  async function onSignal(d) {
    if (d.deviceId === DEVICE_ID) return;
    // Copie d'une réponse ou d'un refus fait sur un autre de mes onglets : on arrête de sonner ici.
    if (d.from === state.me) {
      if (call && call.id === d.callId && call.role === 'callee' && call.state === 'ringing') {
        cleanup();
        toast(d.kind === 'answer' ? 'Appel pris sur un autre appareil' : 'Appel refusé');
      }
      return;
    }
    const mine = call && call.id === d.callId && call.peer === d.from;
    switch (d.kind) {
      case 'offer':
        if (mine) return; // offre redonnée après une reconnexion
        if (call || Huddle.active()) return signal(d.from, 'busy', d.callId).catch(() => {});
        call = { id: d.callId, peer: d.from, role: 'callee', state: 'ringing', offerEnc: d.enc, camera: !!d.camera, audio: new Audio() };
        Tones.ring();
        render();
        notifyIncoming(d);
        call.timeout = setTimeout(() => { if (call?.id === d.callId && call.state === 'ringing') cleanup(); }, RING_TIMEOUT + 5000);
        break;
      case 'answer':
        if (!mine || call.role !== 'caller' || call.state !== 'calling') return;
        Tones.stop();
        clearTimeout(call.timeout);
        call.state = 'connecting';
        render();
        try { await call.pc.setRemoteDescription(await decSdp(d.from, d.enc, d.callId)); }
        catch (err) { toast('Appel impossible : ' + err.message); signal(d.from, 'hangup', d.callId).catch(() => {}); end('failed'); }
        break;
      case 'decline': if (mine) { toast(`${nameOf(d.from)} a refusé l’appel`); end('declined'); } break;
      case 'busy': if (mine) { toast(`${nameOf(d.from)} est déjà en ligne`); end('busy'); } break;
      case 'cancel': if (mine && call.role === 'callee') cleanup(); break;
      case 'hangup': if (mine) end('ended'); break;
      case 'screen':
        if (!mine) return;
        call.peerVideo = d.on ? d.video || 'screen' : null;
        syncStage(call);
        render();
        break;
    }
  }

  // ---------- Fin d'appel ----------
  function end(status) {
    const c = call;
    if (!c) return;
    if (c.role === 'caller' && status) postLog(c, status);
    cleanup();
  }
  async function postLog(c, status) {
    try {
      const ch = dmId(c.peer);
      await post('/api/messages', { channel: ch, enc: await E2E.encryptPayload(await keyFor(ch), { text: '', call: { status, duration: c.startedAt ? Date.now() - c.startedAt : 0, ...(c.camera ? { video: true } : {}) } }, ch) });
    } catch {}
  }
  function cleanup() {
    const c = call;
    call = null;
    Tones.stop();
    stopTitleFlash();
    if (c) {
      clearTimeout(c.timeout);
      clearTimeout(c.dropTimer);
      c.stopLevel?.();
      try { c.pc?.close(); } catch {}
      c.audio.srcObject = null;
      Local.close();
    }
    render();
  }
  // Fermeture de l'onglet pendant un appel : on prévient l'autre (fetch keepalive survit au déchargement).
  window.addEventListener('pagehide', () => {
    const c = call;
    if (!c) return;
    const kind = c.role === 'callee' && c.state === 'ringing' ? null : c.role === 'caller' && c.state === 'calling' ? 'cancel' : 'hangup';
    if (kind) beacon('/api/call', { to: c.peer, kind, callId: c.id, deviceId: DEVICE_ID });
  });

  // ---------- Notification d'appel entrant ----------
  let titleTimer = null;
  function notifyIncoming(d) {
    stopTitleFlash();
    const before = document.title;
    let on = false;
    titleTimer = setInterval(() => { on = !on; document.title = on ? `📞 ${nameOf(d.from)} t’appelle` : before; }, 1000);
    systemNotify(`${nameOf(d.from)} t’appelle`, d.camera ? 'Appel vidéo entrant' : 'Appel audio entrant', 'call', () => {});
  }
  function stopTitleFlash() {
    if (!titleTimer) return;
    clearInterval(titleTimer);
    titleTimer = null;
    bus.emit('unread'); // recalcule le titre avec le nombre de non-lus
  }

  // ---------- Interface ----------
  const ui = document.createElement('div');
  ui.id = 'callUi';
  document.body.appendChild(ui);
  const statusOf = c => ({
    calling: 'Sonnerie…', ringing: 'Sonnerie…', connecting: 'Connexion…', reconnecting: 'Reconnexion…',
    active: fmtDur(Date.now() - (c.startedAt || Date.now())) + (Local.kind === 'screen' ? ' · tu partages ton écran' : c.peerVideo === 'screen' ? ' · écran partagé' : ''),
  }[c.state]);
  setInterval(() => { const s = call?.state === 'active' && ui.querySelector('.call-status'); if (s) s.textContent = statusOf(call); }, 1000);
  function render() {
    const c = call;
    if (!c) { ui.innerHTML = ''; ui.className = ''; return; }
    const avatar = avatarHtml(c.peer, { cls: 'call-avatar' });
    const btn = (act, ic, text, cls = '', attrs = '') => `<button type="button" class="call-btn ${cls}" data-key="${act}" data-call="${act}" title="${text}" aria-label="${text}" ${attrs}>${icon(ic)}</button>`;
    if (c.role === 'callee' && c.state === 'ringing') {
      ui.className = 'call-incoming';
      return morph(ui, `<div class="call-card" role="alertdialog" aria-label="Appel entrant">
        ${avatar}<div class="call-kind">Appel ${c.camera ? 'vidéo' : 'audio'} entrant</div><div class="call-name">${esc(nameOf(c.peer))}</div>
        <div class="call-actions">${btn('decline', 'phone-off', 'Refuser', 'decline')}${btn('accept', 'phone', 'Répondre', 'accept')}${c.camera ? btn('vaccept', 'video', 'Répondre avec la caméra', 'accept') : ''}</div>
        <div class="call-note">${icon('lock')}Chiffré de bout en bout</div></div>`);
    }
    const live = !!Local.stream;
    ui.className = 'call-bar' + (c.state === 'active' ? ' active' : '');
    morph(ui, `<div class="call-head">${avatar}<div class="call-info"><div class="call-name">${esc(nameOf(c.peer))}</div><div class="call-status">${statusOf(c)}</div></div></div>
      <div class="call-row">${btn('mute', Local.muted ? 'mic-off' : 'mic', Local.muted ? 'Réactiver le micro' : 'Couper le micro', 'small' + (Local.muted ? ' muted' : ''), live ? '' : 'disabled')}
        ${btn('camera', Local.kind === 'camera' ? 'video' : 'video-off', Local.kind === 'camera' ? 'Couper la caméra' : 'Activer la caméra', 'small' + (Local.kind === 'camera' ? ' sharing' : ''), live ? '' : 'disabled')}
        ${canShareScreen() ? btn('screen', 'screen', Local.kind === 'screen' ? 'Arrêter le partage d’écran' : 'Partager mon écran', 'small' + (Local.kind === 'screen' ? ' sharing' : ''), live ? '' : 'disabled') : ''}
        ${btn('devices', 'more', 'Micro et caméra', 'small', live ? '' : 'disabled')}
        <span class="call-spacer"></span>${btn('hangup', 'phone-off', 'Raccrocher', 'small decline wide')}</div>`);
  }
  ui.addEventListener('click', e => {
    const b = e.target.closest('[data-call]');
    if (!b) return;
    ({ accept: () => accept(), vaccept: () => accept(true), decline, hangup, mute: () => Local.toggleMute(), camera: () => Local.show('camera'), screen: () => Local.show('screen'), devices: () => Local.devices(b) })[b.dataset.call]?.();
  });

  bus.on('start-call', ({ ch, camera }) => (isDm(ch) ? start(dmOther(ch), !!camera) : Huddle.join(ch)));
  return { start, onSignal, active: () => !!call };
})();
