// Ce qui est commun aux appels en tête-à-tête (call.js) et de groupe (huddle.js) : micro, caméra, écran, débit, niveau
// sonore, choix des appareils. Un seul appel à la fois, donc un seul jeu de pistes locales : `Local`.
//
// Chaque connexion WebRTC réserve dès sa création une voie vidéo (transceiver « sendrecv »). Montrer sa caméra ou son
// écran revient à y brancher une piste avec replaceTrack() : pas de renégociation, donc instantané.
import { api } from '../core/api.js';
import { store } from '../lib/store.js';
import { menu, toast } from '../ui/layer.js';
import { Stage } from './stage.js';

let ice = null; // { at, servers } : les identifiants TURN expirent au bout de 12 h
export async function getIce() {
  if (!ice || Date.now() - ice.at > 6 * 3600e3) ice = { at: Date.now(), servers: (await api('/api/ice')).iceServers };
  return ice.servers;
}
// On envoie le SDP complet (candidats réseau inclus) plutôt qu'au fil de l'eau : plus simple, ~1 s de plus au pire
export const waitIce = pc => new Promise(resolve => {
  if (pc.iceGatheringState === 'complete') return resolve();
  const t = setTimeout(resolve, 2500);
  pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); } });
});
export const callsSupported = () => !!(window.RTCPeerConnection && navigator.mediaDevices?.getUserMedia);
export const canShareScreen = () => !!navigator.mediaDevices?.getDisplayMedia;
export function mediaError(err, what = 'micro') {
  return err.name === 'NotAllowedError' ? `Accès ${what === 'micro' ? 'au micro' : 'à la caméra'} refusé : autorise-le depuis l’icône à gauche de l’adresse du site.`
    : err.name === 'NotFoundError' ? `Aucun${what === 'micro' ? ' micro' : 'e caméra'} détecté${what === 'micro' ? '' : 'e'} sur cet appareil.`
    : err.name === 'NotReadableError' ? `${what === 'micro' ? 'Le micro est utilisé' : 'La caméra est utilisée'} par une autre application.` : err.message;
}
async function applyTo(sender, track, maxBitrate) {
  if (!sender) return;
  await sender.replaceTrack(track);
  if (!track) return;
  try {
    const p = sender.getParameters();
    p.encodings = p.encodings?.length ? p.encodings : [{}];
    p.encodings[0].maxBitrate = maxBitrate;
    await sender.setParameters(p);
  } catch {}
}
const mic = () => ({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(store.get('mic') ? { deviceId: { ideal: store.get('mic') } } : {}) });
const cam = () => ({ width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 }, ...(store.get('cam') ? { deviceId: { ideal: store.get('cam') } } : { facingMode: 'user' }) });

export const Local = {
  stream: null, muted: false, video: null, kind: null, // kind : 'camera' | 'screen' | null
  hooks: null, // { senders(kind) -> RTCRtpSender[], peers() -> n, changed(quoi) }
  async open(hooks) {
    const ask = this.ask = {};
    const stream = await navigator.mediaDevices.getUserMedia({ audio: mic() });
    // Appel terminé pendant la demande d'autorisation : le micro ne doit pas rester ouvert
    if (this.ask !== ask) { stream.getTracks().forEach(t => t.stop()); return null; }
    Object.assign(this, { stream, hooks, muted: false, video: null, kind: null });
    return stream;
  },
  bitrate() { const n = this.hooks?.peers() || 1; return this.kind === 'screen' ? (n >= 3 ? 700e3 : 1500e3) : n >= 4 ? 250e3 : n >= 2 ? 450e3 : 1200e3; },
  // Branche la vidéo en cours sur la voie d'une connexion qui vient de s'ouvrir
  attach(sender) { return this.video ? applyTo(sender, this.video, this.bitrate()).catch(() => {}) : null; },
  toggleMute() {
    if (!this.stream) return;
    this.muted = !this.muted;
    this.stream.getAudioTracks().forEach(t => { t.enabled = !this.muted; });
    this.hooks?.changed('mute');
  },
  async show(kind) {
    if (kind && this.kind === kind) kind = null; // même bouton : on arrête
    let track = null;
    const { hooks } = this;
    if (kind) {
      try {
        const s = kind === 'camera' ? await navigator.mediaDevices.getUserMedia({ video: cam() })
          : await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 }, width: { max: 1920 }, height: { max: 1080 } }, audio: false });
        track = s.getVideoTracks()[0];
      } catch (err) { if (kind === 'camera') toast(mediaError(err, 'camera')); return; } // écran : choix annulé
      if (!hooks || this.hooks !== hooks) return track.stop();
      track.contentHint = kind === 'screen' ? 'detail' : 'motion'; // texte net, ou mouvement fluide
      track.onended = () => { if (this.video === track) this.show(null); }; // bouton « Arrêter le partage » du navigateur
    }
    const old = this.video;
    this.video = track; this.kind = kind || null;
    if (old) { old.onended = null; old.stop(); }
    for (const s of this.hooks?.senders('video') || []) applyTo(s, track, this.bitrate()).catch(() => {});
    Stage.set('', track, this.kind);
    this.hooks?.changed('video');
  },
  close() {
    if (this.video) { this.video.onended = null; this.video.stop(); }
    this.stream?.getTracks().forEach(t => t.stop());
    Object.assign(this, { stream: null, video: null, kind: null, hooks: null, muted: false, ask: null });
    Stage.clear();
  },
  async devices(anchor) {
    const list = await navigator.mediaDevices.enumerateDevices();
    const cur = this.stream?.getAudioTracks()[0]?.getSettings().deviceId, curCam = this.kind === 'camera' ? this.video?.getSettings().deviceId : store.get('cam');
    const of = (kind, now, run) => list.filter(d => d.kind === kind && d.deviceId).map((d, i) => ({ label: d.label || `Appareil ${i + 1}`, icon: d.deviceId === now ? 'check' : kind === 'audioinput' ? 'mic' : 'video', run: () => run(d.deviceId) }));
    menu(anchor, [{ section: 'Micro' }, ...of('audioinput', cur, id => this.useMic(id)), { section: 'Caméra' }, ...of('videoinput', curCam, async id => { store.set('cam', id); if (this.kind === 'camera') { await this.show(null); this.show('camera'); } })], { side: 'top', align: 'end' });
  },
  async useMic(id) {
    store.set('mic', id);
    try {
      const track = (await navigator.mediaDevices.getUserMedia({ audio: mic() })).getAudioTracks()[0];
      if (!this.stream) return track.stop();
      track.enabled = !this.muted;
      this.stream.getAudioTracks().forEach(t => { this.stream.removeTrack(t); t.stop(); });
      this.stream.addTrack(track);
      for (const s of this.hooks?.senders('audio') || []) s.replaceTrack(track).catch(() => {});
      toast('Micro changé');
    } catch (err) { toast(mediaError(err)); }
  },
};

// Niveau sonore d'une voix : appelle cb(true|false) quand la personne se met à parler ou se tait. Renvoie de quoi arrêter.
let ctx = null;
export function watchLevel(stream, cb) {
  try {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    ctx.resume().catch(() => {});
    const src = ctx.createMediaStreamSource(stream), an = ctx.createAnalyser();
    an.fftSize = 256;
    src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    let was = false, quiet = 0;
    const timer = setInterval(() => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
      if (Math.sqrt(sum / buf.length) > 0.03) quiet = 0; else quiet++;
      if ((quiet < 4) !== was) cb(was = quiet < 4);
    }, 150);
    return () => { clearInterval(timer); src.disconnect(); };
  } catch { return () => {}; }
}
