# Design

Ce document explique les choix visuels de LAN Chat, pour que les prochaines évolutions restent cohérentes.

## Le sujet

Un outil ouvert toute la journée par une petite équipe, au bureau et sur mobile. Son travail : **lire vite, répondre vite, savoir ce qui attend une réponse.** Le design est donc calme par défaut et ne s'élève que pour ce qui concerne la personne (mention, message direct, appel).

## Principes

1. **Calme par défaut, visible quand ça te concerne.** Les canaux non lus passent en gras ; seuls les messages directs, les mentions et les fils ont une pastille. Le rouge (`--signal`) est réservé à ces signaux et aux actions destructrices.
2. **Le contenu avant le décor.** Pas de bulles ni de cartes autour des messages : un alignement net (avatar, nom, heure), des messages regroupés par auteur et par jour. Les cartes n'apparaissent que là où elles portent un sens (sondage, fichier, appel, fil dans la vue « Fils »).
3. **Une signature : la trame.** Une équipe est un tissage, et le chat l'emprunte aux pagnes d'Afrique de l'Ouest : bandes étroites, motifs géométriques (chevrons, losanges, damiers, rayures) cousus côte à côte. Chaque conversation a **son** pagne, calculé à partir de son nom (`js/ui/weave.js`) : même nom, même motif, sur tous les écrans, sans image à charger. Il sert à reconnaître, pas à remplir : début de conversation, liste des canaux, logo, écran de connexion. Jamais derrière du texte, jamais répété à chaque message.
4. **La couleur de l'espace de travail est dans la barre latérale** (« Forêt » par défaut, cinq autres au choix) ; la conversation reste neutre, posée dessus comme une feuille. L'élément actif est une pastille claire, très lisible, plutôt qu'un simple surlignage.
5. **Une police hyperlisible.** *Atkinson Hyperlegible Next*, dessinée par le Braille Institute pour distinguer chaque lettre (l / I / 1, O / 0), et sa version *Mono* pour le code : une seule famille, deux rôles. Hébergées sur place (sous-ensemble latin, ~52 Ko au total), sans dépendre d'un service externe.
6. **Léger.** Aucun framework ni compilation ; une feuille de style unique organisée par jetons ; les écrans rares (préférences, administration, notes, visionneuse) ne sont téléchargés qu'à l'ouverture ; icônes en sprite SVG dans la page.

## Jetons

Toutes les couleurs sont des variables CSS (`public/css/app.css`, section 2), redéfinies pour le thème sombre et pour chaque barre latérale.

| Rôle | Clair | Sombre | Usage |
|---|---|---|---|
| `--accent` | `#0d6e4c` | `#3dbd8f` | actions principales, liens, focus, sélection |
| `--signal` | `#cf3a28` | `#d94a36` | fonds : pastilles de non-lus, ligne « Nouveaux », suppression |
| `--signal-text`, `--ok-text` | `#b3301f`, `#0c6338` | `#ff917e`, `#58d594` | les mêmes signaux quand c'est le **texte** qui est coloré (contraste AA) |
| `--wv-*` | | | teintes de la trame |
| `--av-*` | | | avatars sans photo |
| `--mention-*` | ambre doux | ambre doux | messages qui te mentionnent |
| `--side-*` | selon le thème | | barre latérale |
| neutres | gris légèrement verts | | texte, fonds, bordures |

Le thème est décidé **avant** le premier affichage (petit script en tête de `index.html`) et noté dans `data-theme` : `light` ou `dark`, « automatique » compris. Le sombre ne s'écrit donc qu'à un seul endroit, `:root[data-theme="dark"]`, sans `prefers-color-scheme` dans la feuille de style.

Échelle de texte : 12,5 (méta) · 14,5 (barre latérale) · **15 (messages)** · 17 (titre de conversation) · 24-26 (titres de vues) · 32-48 (écran de connexion). Toute l'échelle suit `--fs` (taille du texte choisie dans les préférences) et l'espacement des messages suit `--gap` (densité). Graisses : 400, 650-750, 800 pour les titres.

Rayons : 6, 9, 14 px (les enfants n'ont jamais un rayon plus grand que leur parent). Ombres à deux couches (lumière ambiante + directe).

## Comportements

- **Mouvement** : réservé à la cause et à l'effet (un message qui arrive monte de 6 px, un menu s'ouvre depuis son bouton). Tout est désactivé avec `prefers-reduced-motion`.
- **Accessibilité** : focus visible partout (`:focus-visible`), boutons icônes avec libellé, navigation au clavier dans les menus, le sélecteur ⌘K et les fenêtres (piège à focus), contraste AA vérifié avec axe en clair et en sombre sur les écrans principaux, textes d'état qui ne reposent pas sur la seule couleur.
- **Mobile** : la barre latérale devient l'écran d'accueil, la conversation glisse par-dessus, les menus et fenêtres deviennent des feuilles en bas de l'écran, les cibles tactiles principales font 40 px ou plus, les zones sûres (encoche) sont respectées. Un appui long remplace le survol.
- **Date flottante** : la date du jour affiché n'apparaît en haut que pendant le défilement ; à l'arrêt, elle s'efface pour ne rien cacher.
- **Graphiques** (tableau de bord) : une seule teinte, une seule échelle, valeur au survol et tableau équivalent.
- **Rédaction** : en français, à la deuxième personne, à la voix active. Chaque état vide explique ce qui se passe et ce qu'on peut faire.

## Références suivies

- [Frontend design skill](https://github.com/anthropics/skills/tree/main/skills/frontend-design) (Anthropic) : partir du sujet, une seule audace, éviter les clichés « générés ».
- [Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines) (Vercel) : focus, cibles, état dans l'adresse, chargements, formulaires, ombres, contraste.
