// Enregistreur de messages vocaux (5 min au maximum) : niveau sonore en direct, pause, envoi ou annulation.
import { $, icon } from '../lib/dom.js';
import { fmtDur } from '../lib/format.js';
import { toast, topModal } from '../ui/layer.js';

const MAX = 5 * 60e3;
let active = null;
// Changement de conversation pendant l'enregistrement : on s'arrête là, sans rien perdre ni envoyer
export const hold = () => active?.finish(true, true);
// Réduit les niveaux relevés à n barres (0-100) pour la forme d'onde
function downsample(levels, n) {
  if (!levels.length) return [];
  const out = Array.from({ length: n }, (_, i) => {
    const a = Math.floor(i * levels.length / n), slice = levels.slice(a, Math.max(Math.floor((i + 1) * levels.length / n), a + 1));
    return slice.reduce((x, y) => x + y, 0) / slice.length;
  });
  const max = Math.max(...out) || 1;
  return out.map(v => Math.round(v / max * 100));
}
// Affiche l'enregistreur dans `host` ; renvoie { file, voice } ou null (annulé)
export async function record(host, root) {
  if (active) return null;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { toast('L’enregistrement audio n’est pas disponible dans ce navigateur.'); return null; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
  catch { toast('Accès au micro refusé : autorise-le via l’icône à gauche de l’adresse du site.'); return null; }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  const mr = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32000 });
  const actx = new (window.AudioContext || window.webkitAudioContext)();
  const analyser = actx.createAnalyser();
  analyser.fftSize = 512;
  actx.createMediaStreamSource(stream).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize), chunks = [], levels = [];
  mr.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  host.innerHTML = `<button type="button" class="icon-btn" data-r="cancel" aria-label="Annuler l’enregistrement" title="Annuler (Échap)">${icon('trash')}</button>
    <button type="button" class="icon-btn" data-r="pause" aria-label="Mettre en pause">${icon('pause')}</button>
    <span class="rec-dot"></span><span class="rec-time">0:00</span><div class="rec-bars"></div>
    <button type="button" class="btn sm primary" data-r="send">${icon('send', 'sm')}Envoyer</button>`;
  host.hidden = false;
  root.classList.add('recording');
  const bars = $('.rec-bars', host);
  let elapsed = 0, last = Date.now();
  mr.start(250);
  return new Promise(resolve => {
    const timer = setInterval(() => {
      const now = Date.now();
      if (mr.state === 'paused') { last = now; return; }
      elapsed += now - last; last = now;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) { const x = (v - 128) / 128; sum += x * x; }
      const level = Math.min(1, Math.sqrt(sum / samples.length) * 4);
      levels.push(level);
      const bar = document.createElement('i');
      bar.style.height = `${Math.max(8, level * 100)}%`;
      bars.appendChild(bar);
      while (bars.children.length > 90) bars.firstChild.remove();
      $('.rec-time', host).textContent = fmtDur(elapsed);
      if (elapsed >= MAX) finish(true);
    }, 100);
    const onKey = e => { if (e.key === 'Escape' && !topModal()) { e.preventDefault(); e.stopPropagation(); finish(false); } };
    document.addEventListener('keydown', onKey, true);
    host.onclick = e => {
      const b = e.target.closest('[data-r]');
      if (!b) return;
      if (b.dataset.r === 'pause') {
        const paused = mr.state === 'paused';
        if (paused) mr.resume(); else mr.pause();
        host.classList.toggle('paused', !paused);
        b.innerHTML = icon(paused ? 'pause' : 'mic');
        b.setAttribute('aria-label', paused ? 'Mettre en pause' : 'Reprendre');
      } else finish(b.dataset.r === 'send');
    };
    function finish(send, held = false) {
      if (!active) return;
      active = null;
      clearInterval(timer);
      document.removeEventListener('keydown', onKey, true);
      host.hidden = true; host.classList.remove('paused');
      root.classList.remove('recording');
      mr.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        actx.close().catch(() => {});
        if (!send) return resolve(null);
        if (elapsed < 700) { if (!held) toast('Message vocal trop court'); return resolve(null); }
        const type = (mr.mimeType || 'audio/webm').split(';')[0];
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        const stamp = new Date().toLocaleString('sv').replace(/[: ]/g, '-');
        resolve({ held, file: new File(chunks, `vocal-${stamp}.${ext}`, { type }), voice: { duration: elapsed, peaks: downsample(levels, 48) } });
      };
      mr.stop();
    }
    active = { finish };
  });
}
