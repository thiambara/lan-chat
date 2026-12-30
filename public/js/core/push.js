// Notifications push : inscription de cet appareil. Demandée par la personne (jamais au chargement), gardée tant que
// la session vit. Voir /sw.js pour l'affichage et le déchiffrement des aperçus.
import { post, del } from './api.js';
import { state, bus } from './state.js';
import { store } from '../lib/store.js';

const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let reg = null, on = false;

export const Push = {
  get supported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; },
  get on() { return on; },
  // iPhone / iPad : les notifications n'existent que pour l'application installée sur l'écran d'accueil
  get needsInstall() { return /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone && !this.supported; },
  async start() {
    if (!('serviceWorker' in navigator)) return;
    try { reg = await navigator.serviceWorker.register('/sw.js'); } catch { return; }
    navigator.serviceWorker.addEventListener('message', e => { if (e.data?.open) bus.emit('open-from-push', e.data.open); });
    await this.sync();
  },
  // Au démarrage : l'abonnement existant est confirmé au serveur (nouvelle session, clé du serveur changée…)
  async sync() {
    if (!reg || !this.supported || !state.pushKey) return;
    try {
      const sub = await reg.pushManager.getSubscription();
      if (!sub || Notification.permission !== 'granted' || store.get('push') === 'off') { on = false; return bus.emit('push'); }
      if (b64u(sub.options.applicationServerKey) !== state.pushKey) { await sub.unsubscribe(); return await this.enable(); }
      const sig = `${state.session}|${sub.endpoint}`;
      if (store.get('push-sync') !== sig) { await post('/api/push', { subscription: sub.toJSON() }); store.set('push-sync', sig); }
      on = true;
    } catch { on = false; }
    bus.emit('push');
  },
  // À appeler depuis un clic : demande la permission si besoin
  async enable() {
    if (!this.supported || !state.pushKey) throw new Error('Ce navigateur ne prend pas en charge les notifications');
    if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications refusées : autorise-les depuis l’icône à gauche de l’adresse du site');
    reg = reg || await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(state.pushKey) });
    await post('/api/push', { subscription: sub.toJSON() });
    store.set('push', 'on'); store.set('push-sync', `${state.session}|${sub.endpoint}`);
    on = true; bus.emit('push');
  },
  async disable() {
    store.set('push', 'off'); store.del('push-sync');
    const sub = await reg?.pushManager.getSubscription().catch(() => null);
    if (sub) { await del('/api/push', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
    on = false; bus.emit('push');
  },
  test: () => post('/api/push/test'),
  // Conversation lue ici : ses notifications n'ont plus de raison d'être
  async clear(tag) { try { for (const n of await reg?.getNotifications({ tag: 'lanchat-' + tag }) || []) n.close(); } catch {} },
  async forget() { try { const sub = await reg?.pushManager.getSubscription(); await sub?.unsubscribe(); store.del('push-sync'); } catch {} },
};
