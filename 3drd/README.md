# Pointe-Noire 3D – V1 (Centre-ville + Mpita)

Rendu 3D interactif de Pointe-Noire (République du Congo) dans le navigateur, avec **MapLibre GL JS**
et les données **OpenStreetMap**. Sans compilation et sans clé d'API.

## Lancer
Double-cliquer sur `serve.bat`, ou :

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

puis ouvrir **http://localhost:8000**. Un serveur est obligatoire : la page charge les fichiers GeoJSON.
Une connexion internet est nécessaire pour la bibliothèque MapLibre et le fond de carte OpenFreeMap.

## Fonctionnalités
- 12 500 bâtiments environ, mis en volume, des quartiers Centre-ville et Mpita, colorés selon leur hauteur.
- 7 monuments mis en valeur : Gare CFCO, Direction CFCO, Hôtel de Ville, Cathédrale, Tour Mayombe (82,64 m), siège ENI Congo, DoubleTree by Hilton.
- Étiquettes, fiche infos au clic sur un monument ou sur n'importe quel bâtiment.
- Visite guidée (▶, ⏭, ⏹), mode jour / nuit, bouton ⌂ pour revenir à la vue d'ensemble.

## Données
| Fichier | Rôle |
|---|---|
| `data/zones.geojson` | polygones des quartiers modélisés (dessinés à la main) |
| `data/landmarks.json` | monuments : id OSM, hauteur, couleur, description, cadrage caméra, ordre de la visite |
| `data/buildings.geojson` | bâtiments générés par le script |
| `data/landmarks.geojson` | emprises des monuments générées par le script |

**Hauteurs** : `height` d'OSM, sinon `building:levels × 3 m`, sinon estimation selon le type et la surface.
Seule la hauteur de la Tour Mayombe est sourcée (82,64 m) ; les autres hauteurs de monuments sont marquées « estimée » dans les fiches.

## Mettre à jour ou étendre (V2)
1. Ajouter un polygone de quartier dans `data/zones.geojson` (par exemple Port / Pointe Indienne, Côte Sauvage, Mvoumvou).
2. Ajouter son nom dans `ZONES` en haut de `tools/fetch_osm.py`.
3. Ajouter les monuments dans `data/landmarks.json` (id OSM du bâtiment), puis lancer :

```powershell
python tools/fetch_osm.py
```

Prévu en V2 : Port autonome (grues), Côte Sauvage, stade.
