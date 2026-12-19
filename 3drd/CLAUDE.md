# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Projet
Rendu 3D de Pointe-Noire (République du Congo) dans le navigateur : MapLibre GL JS (CDN unpkg, `maplibre-gl@5`) + données OpenStreetMap. Pas de build, pas de Node, pas de tests automatisés. L'utilisateur parle français : interface, textes et réponses en français.
V1 = quartiers **Centre-ville + Mpita** seulement (choix de performance). Port autonome, Côte Sauvage, stade et Mvoumvou sont prévus pour une V2.

## Commandes
```powershell
python tools/fetch_osm.py                           # régénère data/buildings.geojson + data/landmarks.geojson (API Overpass)
python -m http.server 8000 --bind 127.0.0.1         # servir la page (ou serve.bat), puis http://localhost:8000
```
- Un serveur HTTP est obligatoire : la page charge les GeoJSON avec `fetch` (pas de `file://`).
- Version (actuellement `v1.1`) : elle figure dans `index.html` à 4 endroits (`<title>`, badge `.ver`, `?v=` du CSS et du JS). Les changer ensemble : le `?v=` contourne le cache du navigateur. Les données sont chargées avec `cache: 'no-cache'`.
- Aperçu dans le navigateur intégré : la config `pointe-noire-3d` est dans `../.claude/launch.json` (à la racine du dépôt, avec `--directory 3drd`). Le canvas WebGL ne se rend que si le panneau Browser est visible : sinon, les captures montrent une carte sans volumes.
- Git : le disque D: n'enregistre pas le propriétaire des fichiers, donc git refuse le dépôt. Préfixer avec `git -c safe.directory=D:/DATAS/WORK/DATA_NADFORYOU/AI/ClaudeAI_1/claudeaigh`, sauf si l'utilisateur l'a ajouté à sa config globale. Le dépôt git est le dossier parent `claudeaigh` ; le travail V1 est sur la branche `pointe-noire-3d-v1`.

## Architecture (flux des données)
1. **`data/zones.geojson`** : polygones des quartiers, **dessinés à la main** (OSM n'a pas de limites pour Centre-ville et Mpita, seulement des points `place=suburb`). Ces polygones délimitent la zone modélisée.
2. **`data/landmarks.json`** : source éditée à la main. `landmarks[]` (id OSM du bâtiment, hauteur, `height_src` `verifiee|estimee`, couleur, description, cadrage `camera`), `pois[]` (points sans bâtiment), `tour[]` (ordre de la visite guidée).
3. **`tools/fetch_osm.py`** (bibliothèque standard uniquement) : interroge Overpass sur la bbox des zones listées dans `ZONES`, garde les bâtiments dont le centroïde est dans une zone, et calcule `h` dans cet ordre : `height` → `building:levels × 3` → plage par type (`TYPE_HEIGHTS`) + jitter déterministe dérivé de l'id (crc32), pour que la régénération soit stable. Les ways cités dans `landmarks.json` sont **retirés** de `buildings.geojson` et écrits dans `landmarks.geojson` (évite le z-fighting). Au chargement, `main.js` réapplique la couleur et la hauteur de `landmarks.json` : les modifier ne demande pas de relancer le script. Propriétés compactes : `id, h, t (type), s (source), o ("r" si relation, sinon absent = way), mh, n`. Les relations multipolygones sont assemblées par `assemble_rings` ; les hauteurs non finies ou supérieures à `MAX_HEIGHT_M` sont ignorées. Si Overpass est en panne (502), le script s'arrête sans rien écrire : relancer plus tard.
4. **`js/main.js`** (IIFE, aucune dépendance hormis `maplibregl`) :
   - `addLayers()` (re)crée toutes les sources et couches ; elle est idempotente. Le mode jour/nuit fait `setStyle(..., {diff:false})` (styles OpenFreeMap `liberty` / `dark`), et un écouteur **permanent** `style.load` rappelle `addLayers`. Toute nouvelle couche doit donc être ajoutée dans `addLayers`.
   - Tout texte venu des données (OSM ou `landmarks.json`) passe par `textContent` ou des nœuds DOM, jamais par `innerHTML` (un tag OSM peut contenir du HTML).
   - Les boutons sont `disabled` dans le HTML et activés à la fin du chargement.
   - Les couches `fill-extrusion` du fond de carte sont masquées (`styleBasemap`) : nos bâtiments les remplacent.
   - Les étiquettes sont des `maplibregl.Marker` HTML, ancrées au sol. Une « tige » dont la longueur en pixels approxime la hauteur du bâtiment (`updateStems`, d'après les mètres par pixel et le pitch) les remonte au sommet. `declutter()` masque les étiquettes qui se chevauchent, en priorité au monument sélectionné puis au plus haut.
   - Le survol utilise `feature-state` via `promoteId: 'fid'`, où `fid` = `w<id>` ou `r<id>`, calculé au chargement (un way et une relation peuvent partager un numéro).
   - La visite guidée est une boucle async avec un jeton (`state.tour` : `cancelled`, `skip`, `timer`, `wake`). `focus()` appelle `map.stop()` avant d'attendre `moveend`, sinon l'animation interrompue résout la promesse trop tôt ; elle calcule aussi `padding` et `offset` selon les panneaux affichés.
   - `window.__pn3d = { map, state }` sert au débogage.

## Règles de données
- Ne pas inventer de hauteurs ni de dates pour les monuments. Seule la Tour Mayombe (82,64 m) est sourcée (champ `source`). Toute autre valeur reste `"height_src": "estimee"`, affichée comme telle dans la fiche. Une date qui ne concerne pas le bâtiment lui-même doit avoir un `year_label` explicite (ex. Gare : « Inauguration de la ligne »).
- Le sous-agent `code-reviewer` (`.claude/agents/`, lecture seule) relit le code pour y trouver des bugs et évaluer la lisibilité.
- Ajouter un quartier : polygone dans `zones.geojson`, son nom dans `ZONES` (`tools/fetch_osm.py`), puis relancer le script. Viser un `buildings.geojson` de quelques Mo (actuellement 12 569 bâtiments, 3,3 Mo).
- Ajouter un monument : trouver l'id du way OSM (requête Overpass), l'ajouter à `landmarks.json` (et dans `tour` si besoin), puis relancer le script.
- Attribution OSM et OpenFreeMap obligatoire : elle est dans le footer, car l'attribution MapLibre est masquée en CSS.
