// Réglages, lus une fois au démarrage dans les variables d'environnement.
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const list = v => String(v || '').split(',').map(s => s.trim()).filter(Boolean);

module.exports = {
  ROOT,
  VERSION: require('../package.json').version,
  PORT: Number(process.env.PORT) || 3000,
  DATA_DIR,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  UPLOAD_DIR: path.join(DATA_DIR, 'uploads'),
  TLS_DIR: path.join(DATA_DIR, 'tls'),
  HTTP_ONLY: process.env.LANCHAT_HTTP === '1',
  DATABASE_URL: process.env.DATABASE_URL,
  ACCESS_CODE_ENV: process.env.LANCHAT_CODE || '',
  STUN: process.env.LANCHAT_STUN ?? 'stun:stun.l.google.com:19302',
  TURN_URLS: list(process.env.LANCHAT_TURN_URLS),
  TURN_SECRET: process.env.LANCHAT_TURN_SECRET || '',
  // Notifications push : LANCHAT_PUSH=0 les coupe (le serveur ne contacte alors jamais l'extérieur).
  PUSH: process.env.LANCHAT_PUSH !== '0',
  PUSH_HOSTS: list(process.env.LANCHAT_PUSH_HOSTS), // hôtes de plus à accepter (service push auto-hébergé, tests)
  PUSH_CONTACT: process.env.LANCHAT_PUSH_CONTACT || 'mailto:admin@lanchat.invalid',

  MAX_UPLOAD: 500 * 1024 * 1024, // 500 Mo
  MAX_JSON: 2 * 1024 * 1024,     // 2 Mo (un message chiffré est ~1,4× plus gros que le texte)
  MAX_AVATAR: 200 * 1024,        // photo de profil, déjà réduite par le navigateur
  MAX_EMOJI: 64 * 1024,          // emoji de l'équipe, déjà réduit par le navigateur
  MAX_FILES: 10,                 // fichiers par message
  MAX_NOTES: 100,                // notes par conversation
  GROUP_MAX: 20,                 // personnes par conversation de groupe
  PAGE_SIZE: 100,
  HUDDLE_MAX: 8,
  SESSION_TTL: 90 * 864e5,       // une session inutilisée pendant 90 jours expire
  NAME_RE: /^(?=.*[a-z0-9À-ÿ])[\w.\-À-ÿ]{2,32}$/i, // au moins une lettre ou un chiffre
  CHANNEL_RE: /^[a-z0-9][a-z0-9\-_]{0,39}$/,
  EMOJI_NAME_RE: /^[a-z0-9_+-]{2,32}$/,
  // Pseudos impossibles : mots réservés aux mentions, noms internes de JavaScript
  RESERVED: new Set(['here', 'tous', 'channel', ...Object.getOwnPropertyNames(Object.prototype).map(s => s.toLowerCase())]),
};
