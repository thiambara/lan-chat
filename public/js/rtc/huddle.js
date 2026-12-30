// Appels de groupe (« huddles »), audio et vidéo — WebRTC en maillage : chaque participant est relié directement à
// chacun des autres (8 personnes maximum).
//
// - Le serveur tient la liste des participants de chaque canal et relaie les signaux ; il ne voit ni le son ni l'image.
// - Celui qui arrive envoie une offre à chacun des présents ; les présents répondent. Pas de collision possible.
// - Les SDP sont chiffrés avec la clé du canal, et liés à l'appel, à l'expéditeur et au destinataire.
// - Celui qui démarre l'appel écrit « a démarré un appel » dans le canal ; le dernier à partir écrit la durée.
import { esc, icon, morph } from '../lib/dom.js';
import { fmtDur, plural } from '../lib/format.js';
import { blip } from '../lib/sound.js';
import { E2E } from '../lib/e2e.js';
import { state, bus, nameOf, label, prefOf, isGroup, isDnd } from '../core/state.js';
import { post as send, beacon } from '../core/api.js';
import { keyFor, ensureChannelKey } from '../core/keys.js';
import { DEVICE_ID } from '../core/device.js';
import { openConvo } from '../core/router.js';
import { toast } from '../ui/layer.js';
import { avatarHtml } from '../ui/avatar.js';
import { systemNotify } from '../ui/notify.js';
import { Local, getIce, waitIce, watchLevel, callsSupported, canShareScreen, mediaError } from './media.js';
import { Stage } from './stage.js';
import { Call } from './call.js';

export const Huddle = (() => {
  const rooms = state.rooms; // canal -> salle telle que décrite par le serveur (partagé avec l'interface)
  let hd = null;   // appel en cours : { channel, roomId, startedAt, peers: Map(user -> { deviceId, pc, audio, videoTx, videoTrack, speaking }) }

  const post = (action, body) => send(`/api/huddle/${action}`, { deviceId: DEVICE_ID, ...body });
  const inRoom = (room, user, deviceId) => room?.members.some(m => m.user === user && (!deviceId || m.deviceId === deviceId));
  const encSdp = async (desc, to) => E2E.encryptPayload(await keyFor(hd.channel), { type: desc.type, sdp: desc.sdp, roomId: hd.roomId, from: state.me, to }, hd.channel);
  async function decSdp(enc, from) {
    const p = await E2E.decryptPayload(await keyFor(hd.channel), enc, hd.channel);
    if (p.roomId !== hd.roomId || p.from !== from || p.to !== state.me) throw new Error('signal incohérent');
    return { type: p.type, sdp: p.sdp };
  }

  // ---------- Connexions avec chaque participant ----------
  async function makePeer(user, deviceId) {
    closePeer(user);
    const peer = { deviceId, audio: new Audio(), speaking: false };
    hd.peers.set(user, peer); // réservé avant toute attente : deux offres simultanées ne créent pas deux connexions
    peer.pc = new RTCPeerConnection({ iceServers: await getIce() });
    if (hd?.peers.get(user) !== peer) { peer.pc.close(); throw new Error('appel terminé'); }
    Local.stream.getTracks().forEach(t => peer.pc.addTrack(t, Local.stream));
    peer.pc.ontrack = e => {
      if (e.track.kind === 'video') { peer.videoTrack = e.track; return syncStage(); }
      const stream = e.streams[0] || new MediaStream([e.track]);
      peer.audio.srcObject = stream;
      peer.audio.play().catch(() => {});
      peer.stopLevel?.();
      peer.stopLevel = watchLevel(stream, on => { peer.speaking = on; Stage.speaking(user, on); render(); });
    };
    peer.pc.onconnectionstatechange = () => {
      if (peer.pc.connectionState === 'failed' && hd?.peers.get(user) === peer) {
        closePeer(user);
        // Un seul des deux relance (celui dont le pseudo vient en premier), pour ne pas se croiser
        const m = rooms[hd.channel]?.members.find(x => x.user === user && x.deviceId === deviceId);
        if (m && !peer.retried && state.me < user) setTimeout(() => hd && !hd.peers.has(user) && offerTo(user, deviceId, true).catch(() => {}), 1500);
        else if (peer.retried) toast(`Connexion impossible avec ${nameOf(user)}`);
      }
      render();
    };
    return peer;
  }
  function closePeer(user) {
    const peer = hd?.peers.get(user);
    if (!peer) return;
    peer.stopLevel?.();
    try { peer.pc?.close(); } catch {}
    peer.audio.srcObject = null;
    hd.peers.delete(user);
    Stage.set(user, null);
  }
  async function offerTo(user, deviceId, retried = false) {
    const peer = await makePeer(user, deviceId);
    peer.retried = retried;
    peer.videoTx = peer.pc.addTransceiver('video', { direction: 'sendrecv' }); // caméra ou écran
    await Local.attach(peer.videoTx.sender);
    await peer.pc.setLocalDescription(await peer.pc.createOffer());
    await waitIce(peer.pc);
    if (hd?.peers.get(user) !== peer) return;
    await post('signal', { channel: hd.channel, to: user, toDevice: deviceId, kind: 'offer', enc: await encSdp(peer.pc.localDescription, user) });
  }

  // ---------- Rejoindre / quitter ----------
  async function join(channel) {
    if (hd) return hd.channel === channel ? null : toast(`Tu es déjà dans l’appel de ${label(hd.channel)}`);
    if (Call.active()) return toast('Termine d’abord ton appel en cours');
    if (!callsSupported()) return toast('Les appels ne sont pas pris en charge par ce navigateur.');
    const h = hd = { channel, peers: new Map(), joining: true };
    render();
    try {
      await ensureChannelKey(channel).catch(() => {});
      if (!(await keyFor(channel))) throw new Error('La clé de chiffrement de cette conversation n’est pas encore arrivée.');
      await Local.open({
        senders: kind => [...h.peers.values()].flatMap(p => (kind === 'video' ? [p.videoTx?.sender] : p.pc?.getSenders().filter(s => s.track?.kind === 'audio') || [])).filter(Boolean),
        peers: () => h.peers.size,
        changed: what => {
          if (what === 'video') post('screen', { channel, on: !!Local.kind, video: Local.kind || undefined }).catch(() => {});
          if (what === 'mute') post('state', { channel, muted: Local.muted }).catch(() => {});
          render();
        },
      });
      if (hd !== h) return;
      const { room } = await post('join', { channel });
      if (hd !== h) return post('leave', { channel }).catch(() => {}); // raccroché entre-temps
      rooms[channel] = room;
      Object.assign(h, { roomId: room.id, startedAt: room.startedAt, joining: false });
      h.stopLevel = watchLevel(Local.stream, on => { h.speaking = on && !Local.muted; Stage.speaking('', h.speaking); render(); });
      blip(true);
      const others = room.members.filter(m => m.user !== state.me);
      if (!others.length && room.startedBy === state.me) postTrace(channel, { kind: 'group', status: 'started' });
      for (const m of others) offerTo(m.user, m.deviceId).catch(() => toast(`Impossible de joindre ${nameOf(m.user)}`));
    } catch (err) { if (hd !== h) return; toast(mediaError(err)); teardown(); }
    render();
    bus.emit('rooms');
  }
  async function leave() {
    if (!hd) return;
    const { channel, startedAt } = hd;
    const alone = !(rooms[channel]?.members || []).some(m => m.user !== state.me);
    teardown();
    blip(false);
    try { await post('leave', { channel }); } catch {}
    if (alone && startedAt) postTrace(channel, { kind: 'group', status: 'ended', duration: Date.now() - startedAt });
  }
  function teardown() {
    if (!hd) return;
    for (const user of [...hd.peers.keys()]) closePeer(user);
    hd.stopLevel?.();
    hd = null;
    Local.close();
    render();
    bus.emit('rooms');
  }
  // Caméras et écrans des participants (état tenu par le serveur dans la salle)
  function syncStage() {
    if (!hd) return;
    for (const [user, peer] of hd.peers) {
      const m = rooms[hd.channel]?.members.find(x => x.user === user && x.deviceId === peer.deviceId);
      const kind = m?.video || (m?.sharing ? 'screen' : null);
      Stage.set(user, kind && peer.videoTrack ? peer.videoTrack : null, kind);
    }
  }
  async function postTrace(channel, call) {
    try { await send('/api/messages', { channel, enc: await E2E.encryptPayload(await keyFor(channel), { text: '', call }, channel) }); } catch {}
  }
  // Fermeture de l'onglet : le serveur nous retire de la salle à la coupure du flux ; on prévient quand même.
  window.addEventListener('pagehide', () => { if (hd) beacon('/api/huddle/leave', { channel: hd.channel, deviceId: DEVICE_ID }); });

  // ---------- Événements serveur ----------
  function setRooms(list) {
    for (const k of Object.keys(rooms)) delete rooms[k];
    for (const r of list || []) if (r) rooms[r.channel] = r;
    if (hd && !hd.joining && !inRoom(rooms[hd.channel], state.me, DEVICE_ID)) { toast('Appel interrompu : connexion perdue.'); teardown(); } // la salle nous a oubliés
    bus.emit('rooms');
  }
  function onRoom({ channel, room }) {
    const before = rooms[channel];
    if (room) rooms[channel] = room; else delete rooms[channel];
    // Quelqu'un démarre un appel : on prévient (sans sonnerie)
    if (!before && room && room.startedBy !== state.me && !hd && !prefOf(channel).muted && !isDnd(state.me)) {
      if (isGroup(channel)) blip(true);
      toast(`${nameOf(room.startedBy)} a démarré un appel dans ${label(channel)}`, { action: 'Rejoindre', onAction: () => { openConvo(channel); join(channel); }, duration: 12000, key: 'huddle-' + channel });
      systemNotify(`Appel de groupe dans ${label(channel)}`, `${nameOf(room.startedBy)} a démarré un appel`, 'huddle-' + channel, () => openConvo(channel));
    }
    if (hd && !hd.joining && hd.channel === channel) {
      if (!inRoom(room, state.me, DEVICE_ID)) { toast('Tu as quitté l’appel (rejoint depuis un autre onglet ?)'); teardown(); return; }
      const present = new Map(room.members.map(m => [m.user, m.deviceId]));
      for (const [user, peer] of [...hd.peers]) if (present.get(user) !== peer.deviceId) { closePeer(user); blip(false); }
      for (const m of room.members) if (m.user !== state.me && !hd.peers.has(m.user) && before && !inRoom(before, m.user)) blip(true);
      syncStage();
      render();
    }
    bus.emit('rooms');
  }
  async function onSignal(d) {
    if (!hd || d.channel !== hd.channel || d.roomId !== hd.roomId) return;
    try {
      const desc = await decSdp(d.enc, d.from);
      if (d.kind === 'offer') {
        const peer = await makePeer(d.from, d.fromDevice);
        await peer.pc.setRemoteDescription(desc);
        peer.videoTx = peer.pc.getTransceivers().find(t => t.receiver.track?.kind === 'video');
        if (peer.videoTx) { peer.videoTx.direction = 'sendrecv'; await Local.attach(peer.videoTx.sender); }
        await peer.pc.setLocalDescription(await peer.pc.createAnswer());
        await waitIce(peer.pc);
        if (hd?.peers.get(d.from) !== peer) return;
        await post('signal', { channel: hd.channel, to: d.from, toDevice: d.fromDevice, kind: 'answer', enc: await encSdp(peer.pc.localDescription, d.from) });
      } else {
        const peer = hd.peers.get(d.from);
        if (peer?.deviceId === d.fromDevice && peer.pc.signalingState === 'have-local-offer') await peer.pc.setRemoteDescription(desc);
      }
    } catch (err) { console.warn('Signal d’appel de groupe ignoré :', err.message); }
    render();
  }

  // Retiré du canal, ou canal supprimé : on n'y est plus, l'appel non plus
  bus.on('channel-gone', ({ name }) => {
    delete rooms[name];
    if (hd?.channel === name) { toast('Appel terminé : tu n’as plus accès à cette conversation'); teardown(); }
    bus.emit('rooms');
  });

  // ---------- Interface ----------
  const ui = document.createElement('div');
  ui.id = 'huddleUi';
  document.body.appendChild(ui);
  const status = () => (hd.joining ? 'Connexion…' : `${fmtDur(Date.now() - hd.startedAt)} · ${plural(hd.peers.size + 1, 'participant', 'participants')}`);
  setInterval(() => { const s = hd && ui.querySelector('.call-status'); if (s) s.textContent = status(); }, 1000);
  function render() {
    if (!hd) { ui.innerHTML = ''; ui.className = ''; return; }
    const members = rooms[hd.channel]?.members || [];
    const avatars = [state.me, ...hd.peers.keys()].map(u => {
      const peer = hd.peers.get(u), mine = u === state.me, muted = mine ? Local.muted : members.find(m => m.user === u)?.muted;
      const cls = `${(mine ? hd.speaking : peer?.speaking) && !muted ? 'speaking' : ''}${peer && peer.pc?.connectionState !== 'connected' ? ' pending' : ''}`;
      return `<span class="hu-av" data-key="${esc(u)}" title="${esc(nameOf(u))}${mine ? ' (toi)' : ''}${muted ? ' · micro coupé' : ''}">${avatarHtml(u, { cls: cls.trim() })}${muted ? icon('mic-off', 'xs') : ''}</span>`;
    }).join('');
    const live = !hd.joining;
    const btn = (act, ic, text, on, cls = '') => `<button type="button" class="call-btn small ${cls}${on ? ' sharing' : ''}" data-key="${act}" data-huddle="${act}" title="${text}" aria-label="${text}" ${live || act === 'leave' ? '' : 'disabled'}>${icon(ic)}</button>`;
    ui.className = 'call-bar huddle-bar active';
    morph(ui, `<div class="call-head"><div class="call-info"><button type="button" class="call-name" data-huddle="open">${icon('headphones', 'sm')} ${esc(label(hd.channel))}</button><div class="call-status">${status()}</div></div></div>
      <div class="hu-avs">${avatars}</div>
      <div class="call-row">${btn('mute', Local.muted ? 'mic-off' : 'mic', Local.muted ? 'Réactiver le micro' : 'Couper le micro', false, Local.muted ? 'muted' : '')}
        ${btn('camera', Local.kind === 'camera' ? 'video' : 'video-off', Local.kind === 'camera' ? 'Couper la caméra' : 'Activer la caméra', Local.kind === 'camera')}
        ${canShareScreen() ? btn('screen', 'screen', Local.kind === 'screen' ? 'Arrêter le partage d’écran' : 'Partager mon écran', Local.kind === 'screen') : ''}
        ${btn('devices', 'more', 'Micro et caméra', false)}<span class="call-spacer"></span>${btn('leave', 'phone-off', 'Quitter l’appel', false, 'decline wide')}</div>`);
  }
  ui.addEventListener('click', e => {
    const b = e.target.closest('[data-huddle]');
    if (b) ({ mute: () => Local.toggleMute(), leave, camera: () => Local.show('camera'), screen: () => Local.show('screen'), devices: () => Local.devices(b), open: () => openConvo(hd.channel) })[b.dataset.huddle]?.();
  });

  return { join, leave, setRooms, onRoom, onSignal, active: () => !!hd, isIn: ch => hd?.channel === ch };
})();
