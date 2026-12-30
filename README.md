# LAN Chat

Le chat de l'équipe, façon Slack, sur votre propre serveur : canaux, groupes et messages directs, fils, notes partagées, appels vidéo et partage d'écran, notifications sur le téléphone. **Chiffré de bout en bout**, léger (aucun framework, aucune compilation, une seule dépendance facultative), base **PostgreSQL** ou **SQLite** sans rien installer.

![Aperçu](docs/apercu.png)

## Démarrer sur le réseau du bureau

```bash
git clone https://github.com/yuri2397/lan-chat.git
cd lan-chat
node server.js          # ou PORT=4000 node server.js
```

Il suffit de Node.js **22.13 ou plus récent** (https://nodejs.org) et d'`openssl` (déjà présent sur macOS et Linux). Pas de `npm install` dans ce mode : les données vont dans une base SQLite, `data/lanchat.db`.

Le terminal affiche :
- l'adresse à partager, ex. `https://192.168.1.15:3000` ;
- le **code d'accès** à donner aux collègues pour qu'ils créent leur compte (aussi visible, et renouvelable, dans *Administration*).

La première personne à créer son compte devient **propriétaire** de l'espace de travail.

Au premier accès, le navigateur prévient que le certificat est auto-signé : cliquer sur « Paramètres avancés » puis « Continuer vers le site ». C'est normal et à faire une seule fois. Le HTTPS est obligatoire : sans lui, le navigateur désactive les fonctions de chiffrement.

Pour utiliser PostgreSQL à la place : `npm install`, puis `DATABASE_URL=postgres://utilisateur:motdepasse@hote:5432/base node server.js`.

## Base de données

| | PostgreSQL | SQLite (repli) |
|---|---|---|
| Quand | `DATABASE_URL` définie | `DATABASE_URL` absente |
| Où | le serveur Postgres | `data/lanchat.db` |
| Pour | la production (Dokploy) | le mode bureau, un essai rapide |

Les tables sont créées et **mises à jour automatiquement** au démarrage (migrations numérotées dans `server/db.js`, version notée dans `config.schemaVersion`). Passer d'une ancienne version à celle-ci ne perd rien : comptes, messages, fichiers et mots de passe restent valables, personne n'a rien à refaire. En cas de besoin, la version 3 sait encore relire une base passée en version 4. Les fichiers envoyés restent sur disque dans `data/uploads/` (chiffrés).

## Déployer sur Dokploy

Le chat tourne alors sur un vrai domaine avec un certificat Let's Encrypt (plus aucun avertissement).

**Option 1 — Compose, tout-en-un (recommandée)** : l'application et sa base PostgreSQL ensemble.
1. *Create Service → Compose*, source GitHub `yuri2397/lan-chat`, branche `main`, fichier `docker-compose.yml`.
2. *Environment* :
   - `POSTGRES_PASSWORD=` un mot de passe long et aléatoire (obligatoire) ;
   - `LANCHAT_CODE=` le code à donner aux collègues (sinon il est généré et affiché dans les logs).
3. *Domains* : service `lanchat`, *Container Port* `3000`, **HTTPS activé**, certificat *Let's Encrypt*.
4. *Deploy*.

**Option 2 — Application + base Dokploy**
1. *Create Service → Database → PostgreSQL* (Dokploy génère le mot de passe) et noter son **Internal Connection URL**.
2. *Create Service → Application*, dépôt `yuri2397/lan-chat`, *Build Type* **Dockerfile**.
3. *Environment* : `DATABASE_URL=` l'URL interne de l'étape 1, et `LANCHAT_CODE=…`.
4. *Advanced → Volumes* : volume monté sur `/data` (fichiers envoyés).
5. *Domains* : port `3000`, HTTPS activé. Puis *Deploy*.

**Déploiement automatique** : la production (https://chat.digita.sn) est redéployée à chaque push sur `main`, via un webhook GitHub qui appelle l'URL de déploiement du service dans Dokploy (onglet *Deployments* → *Webhook URL*). Les tests (`npm test`) tournent sur GitHub Actions à chaque push : attendre qu'ils soient verts avant de fusionner sur `main`.

**Sauvegardes** : la base Postgres (sauvegardes planifiables dans Dokploy) **et** le volume des fichiers (`lanchat-files` ou `/data`). Les contenus sensibles y sont chiffrés ; seules les métadonnées sont en clair.

**En local avec Docker** :
```bash
POSTGRES_PASSWORD=change-moi docker compose up --build
```
(ajouter `ports: ["3000:3000"]` au service `lanchat` pour y accéder sur http://localhost:3000).

## Réglages (variables d'environnement)

Aucun n'est obligatoire en dehors de ceux cités plus haut.

| Variable | Défaut | |
|---|---|---|
| `PORT`, `DATA_DIR` | `3000`, `data/` | port d'écoute, dossier des fichiers (et de la base SQLite) |
| `DATABASE_URL` | vide | PostgreSQL ; vide : SQLite |
| `LANCHAT_CODE` | généré | code d'accès pour créer un compte |
| `LANCHAT_HTTP=1` | | servir en HTTP (derrière un proxy qui fait le HTTPS) |
| `LANCHAT_STUN`, `LANCHAT_TURN_URLS`, `LANCHAT_TURN_SECRET` | STUN public | appels, voir ci-dessous |
| `LANCHAT_PUSH=0` | activé | couper les notifications push : le serveur ne contacte alors jamais l'extérieur |
| `LANCHAT_PUSH_CONTACT` | adresse fictive (Compose : l'adresse du site) | adresse (`mailto:…` ou `https://…`) transmise aux services push, pour qu'ils puissent prévenir l'hébergeur d'un problème |
| `LANCHAT_PUSH_HOSTS` | vide | hôtes push supplémentaires à accepter (service auto-hébergé) |

## Notifications push et application installée

Le chat s'installe comme une application (menu de l'espace de travail → *Installer l'application*, ou « Sur l'écran d'accueil » sur iPhone). Une fois les notifications activées dans *Préférences → Notifications*, les messages, rappels et appels arrivent **même quand l'application est fermée**. Il n'y a rien à configurer côté serveur : les clés sont créées au premier démarrage et rangées dans la base.

- Une notification ne part que si la personne n'est devant aucun de ses écrans, et respecte sa pause, ses heures calmes et ses sourdines.
- Le serveur n'envoie que le message **chiffré**. L'aperçu est déchiffré sur l'appareil ; le service push du navigateur (Google, Mozilla, Apple) ne voit rien du contenu. L'aperçu se coupe dans les préférences.
- Il faut un vrai certificat HTTPS (le mode Dokploy). Avec le certificat auto-signé du mode bureau, les navigateurs refusent les notifications push et le mode hors ligne ; les notifications classiques, onglet ouvert, restent disponibles.
- **Hors ligne**, l'application s'ouvre et montre les dernières conversations lues ; ce qui est écrit part au retour du réseau.

## Appels audio et vidéo

Boutons téléphone et caméra en haut d'une conversation privée : appel en tête-à-tête, sonnerie, couper le micro (`Ctrl+Maj+M`), activer ou couper la caméra à tout moment, choisir le micro et la caméra, raccrocher ; la trace (« Appel audio · 3 min », « Appel manqué ») reste dans la conversation.

**Appels de groupe** : bouton casque en haut d'un canal ou d'un groupe. Le premier démarre l'appel, les autres voient « Appel en cours · Rejoindre » (bandeau, barre latérale, notification) et entrent ou sortent librement, sans sonnerie. Jusqu'à 8 personnes : chaque participant est relié directement à chacun des autres (maillage WebRTC), le serveur ne fait que tenir la liste et relayer les signaux, chiffrés avec la clé du canal.

**Vidéo et partage d'écran** (partage : appels en tête-à-tête et de groupe, depuis un ordinateur) : boutons caméra et écran dans la barre d'appel. Les vidéos s'affichent dans un panneau (plein écran, image dans l'image, réduction, choix de la vidéo agrandie) ; quelqu'un qui rejoint un appel de groupe les voit tout de suite. Chaque connexion réserve dès le départ une voie vidéo : allumer la caméra, partager ou arrêter est instantané, sans renégociation. Le débit est plafonné (1,2 à 1,5 Mbit/s, 600 kbit/s à partir de 4 personnes, car le partageur envoie l'écran à chacun). Sur mobile, on peut voir un écran partagé, pas partager le sien.

- Le son et l'image vont directement d'un navigateur à l'autre (WebRTC), chiffré (DTLS-SRTP). Le serveur ne fait que la mise en relation, et les descriptions de session qu'il relaie sont chiffrées avec la clé de la conversation : il ne peut pas s'intercaler.
- Par défaut, un serveur STUN public aide les navigateurs à se trouver (`LANCHAT_STUN`, vide pour le désactiver). Ça suffit au bureau et sur la plupart des box/4G.
- Réseaux très fermés : relais **TURN** (coturn). Le serveur remet à chaque client des identifiants temporaires (12 h) signés par un secret partagé avec coturn (`LANCHAT_TURN_URLS`, `LANCHAT_TURN_SECRET`).

**Activer le relais TURN sur Dokploy** (service coturn déjà prévu dans `docker-compose.yml`, profil `turn`) :
1. Pare-feu du VPS (UFW ; en réseau « host », c'est lui qui filtre) :
   ```bash
   sudo ufw allow 3478/udp comment coturn && sudo ufw allow 3478/tcp comment coturn && sudo ufw allow 49160:49200/udp comment coturn-relay
   ```
2. Dokploy → service → *Environment* : `COMPOSE_PROFILES=turn` et `TURN_SECRET=` un secret long (`openssl rand -hex 32`). `TURN_HOST` vaut `chat.digita.sn` par défaut.
3. Redéployer. coturn n'accepte que des identifiants valides et refuse de relayer vers les réseaux privés du serveur.

## Sécurité

- **Comptes** : pseudo + mot de passe personnel, création protégée par le code d'accès. Le mot de passe **ne quitte jamais le navigateur** : il est dérivé (PBKDF2, 310 000 itérations) en une clé d'authentification, seule envoyée au serveur, qui la re-hache (scrypt). Blocage progressif après 5 échecs.
- **Chiffrement de bout en bout** (WebCrypto, aucune bibliothèque) :
  - chaque compte a une paire de clés ECDH P-256 générée dans le navigateur ; la clé privée est stockée sur le serveur **chiffrée par le mot de passe** (pour se connecter depuis un autre poste) ;
  - **messages privés** : clé AES-256-GCM dérivée de ECDH entre les deux personnes ;
  - **canaux** : une clé AES-256-GCM aléatoire par canal, transmise automatiquement (chiffrée pour chacun) par n'importe quel membre connecté : à tous les comptes pour un canal public, aux seuls membres pour un canal privé (le serveur refuse de la remettre à quelqu'un d'autre) ;
  - textes, noms et contenus des **fichiers** sont chiffrés avant l'envoi. Le serveur ne stocke et ne relaie que du chiffré.
- **Code de sécurité** : au début de chaque conversation privée et sur le profil de la personne. S'il est identique chez les deux personnes, aucune clé n'a été substituée.
- Restent visibles pour le serveur : pseudos et profils (nom, fonction, photo, statut), noms, sujets et membres des canaux, horaires, réactions emoji et votes des sondages, **personnes mentionnées** (pour les compteurs de mentions et les notifications), messages épinglés ou enregistrés, taille des fichiers, images et noms des emojis de l'équipe, nom des groupes. Le titre et le texte des notes sont chiffrés. Les envois programmés sont chiffrés avant d'être confiés au serveur.
- En-têtes de sécurité (CSP, anti-iframe, no-referrer). Le mot de passe de la base n'apparaît jamais dans les logs.

- **Sessions** : *Préférences → Compte et sécurité* liste les appareils connectés et permet de les fermer à distance. Changer son mot de passe déconnecte tous les autres. Une session inutilisée 90 jours expire ; la base ne contient que l'empreinte des jetons.
- **Messages éphémères** : par conversation (de 1 heure à 1 an). Passé le délai, messages et fichiers sont supprimés du serveur pour tout le monde, sauf ceux qui sont épinglés. Seuls les messages envoyés après l'activation sont concernés.

**Mot de passe oublié** : chacun peut créer une **clé de récupération** (32 caractères, *Préférences → Compte et sécurité*). Elle ouvre une copie chiffrée de la clé privée, donne un nouveau mot de passe **sans perdre les anciens messages**, et ne sert qu'une fois. Le serveur ne la connaît pas : sans elle, personne ne peut récupérer le compte. L'hébergeur peut alors seulement le supprimer pour qu'il soit recréé :
```bash
node server.js reset-user Awa          # avec DATABASE_URL=… si la base est PostgreSQL
node server.js make-admin Awa          # donner le rôle d'administrateur
```
Sur Dokploy : onglet *Terminal* du conteneur `lanchat`, puis la même commande.
La personne au compte recréé retrouve l'accès aux canaux (la clé lui est re-partagée), mais pas à ses anciens messages privés.

**Limites assumées** : le serveur distribue le code de l'application et l'annuaire des clés publiques. Un hébergeur malveillant pourrait donc modifier l'un ou l'autre ; le code de sécurité permet de détecter la seconde attaque. Pas de rotation de clé quand quelqu'un quitte un canal privé : il ne reçoit plus rien, mais garde la clé déjà reçue. Les messages d'avant l'activation du chiffrement restent en clair et sont marqués « non chiffré ».

## Fonctionnalités

**Conversations**
- Canaux **publics** (tout le monde peut les lire et les rejoindre) et **privés** (sur invitation), avec sujet, description, membres, archivage ; annuaire des canaux
- Messages directs, **groupes privés** (jusqu'à 20 personnes, renommables), et un espace perso pour ses propres notes
- **Notes partagées** dans chaque conversation : comptes rendus, listes à cocher, modèles, enregistrement automatique, conflits détectés (rien n'est écrasé) ; chiffrées comme le reste
- **Fils** de discussion dans un panneau latéral, option « Aussi dans #canal », vue « Fils » avec pastille de nouvelles réponses
- **Réactions**, **sondages** (`/poll "Question" "Choix 1" "Choix 2"`), **messages transférés** vers une autre conversation
- **Épingles** par conversation, **Plus tard** (messages gardés de côté, avec rappel : dans 20 min, demain 9 h, une date au choix)
- **Envois programmés** (flèche à côté du bouton Envoyer) et **brouillons** gardés conversation par conversation
- Non-lus et mentions **synchronisés entre appareils** ; ligne « Nouveaux », « Marquer comme non lu », « Tout marquer comme lu » (Échap)
- **Non lus** : tout ce qui attend, conversation par conversation, dans une seule page
- **Activité** : mentions, réponses à tes fils, réactions à tes messages
- **Confirmations de lecture** dans les messages directs et les groupes (réciproques, désactivables)
- **Messages éphémères**, **aller à une date**, **export** d'une conversation (texte ou JSON, déchiffré dans le navigateur)
- Recherche dans le navigateur (sur les messages déchiffrés), avec filtres `de:@pseudo`, `dans:#canal`, `avec:fichier|lien|image`, sur tout l'historique
- Liens profonds vers un message (« Copier le lien »), boutons Précédent / Suivant du navigateur

**Écrire**
- Mise en forme façon Slack : `*gras*`, `_italique_`, `~barré~`, `` `code` ``, blocs ```` ``` ```` avec coloration et bouton Copier, `> citation`, listes, `[texte](lien)`
- Autocomplétion : `@` personnes (et `@tous`), `#` canaux, `:` emoji, `/` commandes
- **Listes à cocher** (`- [ ] tâche`), à cocher directement dans ses propres messages ; `||texte masqué||`
- Jusqu'à 10 fichiers par message, 500 Mo chacun, chiffrés dans le navigateur (bouton +, glisser-déposer, coller une capture) ; galerie, visionneuse avec zoom, aperçu des textes et du code, messages vocaux
- **Emojis de l'équipe** : une image devient un `:raccourci:` pour les messages et les réactions

**Personnes**
- Profil (nom complet, fonction, photo), **statut** avec échéance (« En réunion · 1 h »), absent, **pause des notifications**, **heures calmes**
- Préférences par conversation : favori, sourdine, section personnelle, fermer
- **Tableau de bord** pour les administrateurs : activité, conversations les plus actives, espace disque
- Rôles propriétaire / admin / membre ; les admins désactivent un compte, renouvellent le code d'accès, renomment l'espace de travail et peuvent supprimer un message (modération)

**Appels** : audio et vidéo, en tête-à-tête ou à plusieurs jusqu'à 8, partage d'écran (voir plus haut)

**Confort**
- `⌘K` / `Ctrl+K` pour aller partout, `Alt+↑/↓` (et `Alt+Maj+↑/↓` pour les non-lus) pour changer de conversation, `⌘/` / `Ctrl+/` pour la liste des raccourcis
- Notifications push, notifications du système et sons, niveau réglable (tout, ce qui me concerne, rien)
- Thème clair / sombre / automatique, six couleurs de barre latérale, taille du texte, densité confortable ou compacte, version mobile complète (appui long sur un message pour ses actions)

## Utiliser LAN Chat depuis Claude (MCP)

`mcp/lanchat-mcp.mjs` est un serveur [MCP](https://modelcontextprotocol.io) : branché à Claude (Claude Code, l'application Claude…), il lui permet de lire les conversations et d'envoyer des messages **en ton nom**, comme il le fait avec Slack.

Il tourne **sur ton poste**, avec **ton** compte : chacun branche le sien à son propre Claude. Il se connecte comme le navigateur (ton mot de passe ne part jamais au serveur), ouvre ta clé privée en local et chiffre / déchiffre avec le même code que l'application (`public/js/lib/e2e.js`). Le serveur ne voit toujours que du chiffré. Rien à installer ni à changer côté serveur.

Outils : `whoami`, `list_channels`, `list_users`, `read_messages`, `read_thread`, `search_messages`, `send_message` (canal, personne ou fil ; Markdown et @mentions), `send_file` (un fichier de ton poste, chiffré, 500 Mo max, avec un texte facultatif) et `download_file` (enregistre déchiffré, par défaut dans `~/Downloads`, les fichiers joints à un message).

**Installation (macOS, 2 minutes)** — Node.js 20 ou plus récent :

1. Récupérer le dépôt : `git clone https://github.com/yuri2397/lan-chat.git ~/lan-chat`
2. Ranger ton mot de passe LAN Chat dans le trousseau (la commande le demande, il n'apparaît nulle part) :
   ```bash
   security add-generic-password -s lanchat -a TON_PSEUDO -w
   ```
3. Brancher le MCP à Claude Code :
   ```bash
   claude mcp add lanchat --scope user \
     -e LANCHAT_URL=https://chat.digita.sn -e LANCHAT_USER=TON_PSEUDO -e LANCHAT_KEYCHAIN_SERVICE=lanchat \
     -- node ~/lan-chat/mcp/lanchat-mcp.mjs
   ```
   Pour l'application Claude Desktop, même chose dans `claude_desktop_config.json` (`mcpServers.lanchat` : `command` `node`, `args` le chemin du fichier, `env` les trois variables).
4. Demander à Claude : « Envoie sur LAN Chat à @awa : … ».

| Variable | |
|---|---|
| `LANCHAT_URL` | adresse du chat |
| `LANCHAT_USER` | ton pseudo |
| `LANCHAT_KEYCHAIN_SERVICE` | entrée du trousseau macOS (compte = ton pseudo) |
| `LANCHAT_PASSWORD` | à défaut (Linux, Windows), le mot de passe en clair : à réserver à un poste sûr |
| `LANCHAT_INSECURE=1` | accepter le certificat auto-signé du mode bureau |

Bon à savoir : Claude écrit **en ton nom** ; le MCP lui demande de te faire valider texte et destinataire avant chaque envoi. La clé d'un canal arrive comme dans le navigateur : si tu n'as jamais ouvert un canal, ouvre-le une fois dans l'application pendant qu'un membre est connecté.

## Performances

Mesuré sur la même machine (4 cœurs), base SQLite de 60 000 messages, 30 comptes et 120 onglets connectés ; médianes :

| | version 3 | version 4 |
|---|---|---|
| Ouverture de session (état complet) | 18,2 ms | 1,2 ms |
| Page de 100 messages | 4,1 ms, 37 Ko | 2,5 ms, 22 Ko |
| Envoi d'un message | 2,5 ms | 1,7 ms |
| Première page après un démarrage | 694 ms | 3 ms |
| Mémoire au repos / après la charge | 181 / 192 Mo | 187 / 211 Mo |

Côté navigateur : environ 220 Ko au premier chargement (compressés), puis presque rien. La version 4 ne demande donc pas de serveur plus gros.

## Architecture

```
server.js            point d'entrée (et commandes reset-user, make-admin)
server/
  config.js          réglages (variables d'environnement)
  db.js              PostgreSQL / SQLite, schéma, migrations
  model.js           état en mémoire et règles d'accès (qui voit quoi)
  realtime.js        flux temps réel (Server-Sent Events)
  push.js            notifications push (Web Push, VAPID), sans dépendance
  http.js            routeur, JSON, fichiers statiques compressés et versionnés
  routes/            auth, workspace (profils, lus, admin), channels, messages, notes, files, calls
public/
  index.html         coquille de l'application, icônes
  sw.js              service worker : hors ligne, notifications et leur déchiffrement
  css/app.css        toute la feuille de style (jetons, thèmes, composants)
  fonts/             Atkinson Hyperlegible Next & Mono (OFL), hébergées sur place
  js/main.js         point d'entrée du navigateur
  js/lib/            outils sans état : DOM, formats, Markdown, chiffrement, sons, emoji
  js/core/           état et bus d'événements, API, clés de chiffrement, temps réel, navigation
  js/lazy/           écrans rares, chargés à la demande : préférences, administration, notes, visionneuse, export…
  js/ui/             composants : barre latérale, messages, saisie, panneau, menus, profils, réglages…
  js/views/          conversation affichée, vues transverses (fils, activité, plus tard, recherche…)
  js/rtc/            appels, caméra, partage d'écran (WebRTC)
mcp/lanchat-mcp.mjs  serveur MCP : Claude (ou un autre assistant) lit et écrit en ton nom, chiffré de bout en bout
test/                tests de l'API et du MCP (node:test)
```

Tout l'état vit en mémoire côté serveur, avec un index par conversation (les réponses ne dépendent pas de la taille de l'historique), et chaque changement est écrit aussitôt dans la base. À l'arrêt (`SIGTERM`, donc à chaque redéploiement), le serveur termine les écritures en cours et ferme proprement les flux ; les navigateurs se reconnectent et rattrapent ce qui leur manque. Le navigateur charge des **modules natifs**, sans compilation : le serveur ajoute à `index.html` une *import map* qui donne à chaque module son empreinte, puis sert modules, styles et polices compressés (brotli) avec un cache permanent. Un rechargement ne télécharge que `index.html`. Quand une nouvelle version est déployée, les onglets ouverts proposent de recharger.

Le design est décrit dans [docs/DESIGN.md](docs/DESIGN.md).

## Développement

```bash
node server.js                       # démarrer (SQLite dans data/)
LANCHAT_HTTP=1 PORT=3000 node server.js   # en HTTP : http://localhost:3000 reste un contexte sécurisé
npm test                             # tests de l'API et du MCP, sur un serveur jetable
TEST_DATABASE_URL=postgres://… npm test   # les tests de l'API sur PostgreSQL (base vide)
```

Aucune étape de compilation : modifier un fichier de `public/` et recharger la page suffit.
