"""Télécharge les bâtiments OpenStreetMap des quartiers choisis de Pointe-Noire.

Usage :  python tools/fetch_osm.py
Entrées : data/zones.geojson (polygones des quartiers), data/landmarks.json
Sorties : data/buildings.geojson (bâtiments ordinaires, hauteur estimée)
          data/landmarks.geojson (emprises des monuments)

Pour ajouter un quartier (V2) : ajouter son polygone dans data/zones.geojson,
puis son nom dans ZONES ci-dessous, et relancer le script.
Bibliothèque standard Python uniquement.
"""
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request
import zlib

ZONES = ["Centre-ville", "Mpita"]

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

LEVEL_HEIGHT_M = 3          # hauteur d'un niveau
MAX_HEIGHT_M = 150          # au-delà, la valeur OSM est jugée erronée (la plus haute tour fait ~83 m)
BIG_FOOTPRINT_M2 = 400      # emprise au-delà de laquelle un « building=yes » est supposé plus haut

# (min, max) en mètres pour les bâtiments sans hauteur ni nombre de niveaux
TYPE_HEIGHTS = {
    "house": (3, 6), "residential": (3, 7), "detached": (3, 6), "hut": (2.5, 3.5),
    "apartments": (9, 15), "dormitory": (9, 14),
    "commercial": (5, 12), "retail": (4, 9), "office": (9, 20), "hotel": (10, 22),
    "industrial": (6, 10), "warehouse": (6, 10), "garage": (3, 4), "garages": (3, 4),
    "shed": (2.5, 3.5), "roof": (3, 5), "construction": (3, 9),
    "school": (5, 9), "college": (6, 10), "university": (8, 14), "hospital": (8, 15),
    "church": (10, 15), "cathedral": (15, 22), "mosque": (8, 14), "chapel": (6, 9),
    "public": (6, 12), "government": (8, 14), "civic": (6, 12), "station": (8, 14),
    "kiosk": (2.5, 3), "service": (3, 4),
}
DEFAULT_RANGE = (3, 7)


# ---------- Entrées / sorties ----------
def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_geojson(path, features):
    with open(path, "w", encoding="utf-8") as f:
        # allow_nan=False : une valeur infinie lèverait une erreur au lieu d'écrire du JSON invalide
        json.dump({"type": "FeatureCollection", "features": features}, f,
                  ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def overpass(query):
    body = urllib.parse.urlencode({"data": query}).encode()
    last = None
    for attempt in range(4):
        url = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            req = urllib.request.Request(url, data=body, headers={"User-Agent": "pn3d-render/0.1"})
            with urllib.request.urlopen(req, timeout=240) as r:
                return json.load(r)
        except Exception as ex:  # timeouts / 429 / 504 : on réessaie ailleurs
            last = ex
            print(f"  Overpass indisponible ({ex}), nouvel essai…", file=sys.stderr)
            time.sleep(8)
    raise SystemExit(f"Échec Overpass : {last}")


# ---------- Géométrie ----------
def point_in_poly(x, y, ring):
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def ring_area_m2(ring):
    """Surface approchée (m²) d'un anneau lon/lat."""
    lat0 = math.radians(ring[0][1])
    kx, ky = 111320 * math.cos(lat0), 110540
    s = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        s += (x1 * kx) * (y2 * ky) - (x2 * kx) * (y1 * ky)
    return abs(s) / 2


def centroid(ring):
    pts = ring[:-1]
    return sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)


def coords(geom):
    return [[round(p["lon"], 6), round(p["lat"], 6)] for p in geom]


def close_ring(ring):
    if ring and ring[0] != ring[-1]:
        ring = ring + [ring[0]]
    return ring


def assemble_rings(segments):
    """Chaîne des ways (listes de points) par leurs extrémités pour former des anneaux fermés.
    Les morceaux qui ne se referment pas sont ignorés."""
    pending = [s for s in segments if len(s) >= 2]
    rings = []
    while pending:
        ring = list(pending.pop(0))
        while ring[0] != ring[-1]:
            for i, seg in enumerate(pending):
                if seg[0] == ring[-1]:
                    ring += seg[1:]
                elif seg[-1] == ring[-1]:
                    ring += seg[-2::-1]
                else:
                    continue
                pending.pop(i)
                break
            else:
                ring = None  # anneau incomplet (membre hors de la zone téléchargée)
                break
        if ring and len(ring) >= 4:
            rings.append(ring)
    return rings


def element_polygons(e):
    """Polygones GeoJSON (liste d'anneaux : extérieur puis trous) d'un way ou d'une relation OSM."""
    if e["type"] == "way":
        ring = close_ring(coords(e.get("geometry", [])))
        return [[ring]] if len(ring) >= 4 else []
    members = [m for m in e.get("members", []) if m.get("type") == "way" and m.get("geometry")]
    outers = assemble_rings([coords(m["geometry"]) for m in members if m.get("role") == "outer"])
    inners = assemble_rings([coords(m["geometry"]) for m in members if m.get("role") == "inner"])
    polys = [[o] for o in outers]
    for inner in inners:  # chaque trou est rattaché à l'extérieur qui le contient
        for poly in polys:
            if point_in_poly(inner[0][0], inner[0][1], poly[0]):
                poly.append(inner)
                break
    return polys


# ---------- Hauteurs ----------
def parse_num(v):
    """Nombre positif et fini lu dans un tag OSM (« 12 », « 12,5 m », « 3;4 »), sinon None."""
    if not v:
        return None
    try:
        n = float(v.replace(",", ".").replace("m", "").strip().split(";")[0])
    except ValueError:
        return None
    return n if math.isfinite(n) and n >= 0 else None


def jitter(osm_id):
    """Valeur pseudo-aléatoire stable dans [0, 1) dérivée de l'id."""
    return (zlib.crc32(str(osm_id).encode()) % 10000) / 10000


def estimate_height(osm_id, tags, area):
    h = parse_num(tags.get("height"))
    if h and h <= MAX_HEIGHT_M:
        return round(h, 1), "osm"
    lv = parse_num(tags.get("building:levels"))
    if lv is not None and lv * LEVEL_HEIGHT_M <= MAX_HEIGHT_M:
        return round(max(lv, 1) * LEVEL_HEIGHT_M + 0.5 + jitter(osm_id) * 0.8, 1), "niveaux"
    lo, hi = TYPE_HEIGHTS.get(tags.get("building", "yes"), DEFAULT_RANGE)
    if tags.get("building", "yes") == "yes" and area > BIG_FOOTPRINT_M2:
        lo, hi = lo + 3, hi + 6
    return round(lo + (hi - lo) * jitter(osm_id), 1), "estimee"


def min_height(tags, h):
    """Hauteur de la base (bâtiment surélevé), gardée seulement si elle est sous le toit."""
    mh = parse_num(tags.get("min_height"))
    if mh is None:
        lvl = parse_num(tags.get("building:min_level"))
        mh = lvl * LEVEL_HEIGHT_M if lvl is not None else None
    return mh if mh and 0 < mh < h else None


# ---------- Construction des features ----------
def make_landmark_feature(poly, entry):
    cx, cy = centroid(poly[0])
    return {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": poly},
            "properties": {"lid": entry["id"], "name": entry["name"], "h": entry["height"],
                           "color": entry["color"], "cx": round(cx, 6), "cy": round(cy, 6)}}


def make_building_feature(poly, e, stats):
    tags = e.get("tags", {})
    h, src = estimate_height(e["id"], tags, ring_area_m2(poly[0]))
    stats[src] += 1
    props = {"id": e["id"], "h": h, "t": tags.get("building", "yes"), "s": src}
    if e["type"] == "relation":
        props["o"] = "r"  # un way et une relation peuvent avoir le même numéro
    mh = min_height(tags, h)
    if mh:
        props["mh"] = round(mh, 1)
    if tags.get("name"):
        props["n"] = tags["name"]
    return {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": poly}, "properties": props}


def load_zone_rings():
    zones = [f for f in read_json(os.path.join(DATA, "zones.geojson"))["features"]
             if f["properties"]["name"] in ZONES]
    missing = set(ZONES) - {f["properties"]["name"] for f in zones}
    if missing:
        raise SystemExit(f"Zones absentes de zones.geojson : {missing}")
    return [f["geometry"]["coordinates"][0] for f in zones]


def bbox_of(rings):
    xs = [p[0] for r in rings for p in r]
    ys = [p[1] for r in rings for p in r]
    return f"({min(ys)},{min(xs)},{max(ys)},{max(xs)})"


def print_report(buildings, landmarks, stats, lm_by_osm, out_b):
    print(f"Bâtiments : {len(buildings)}  ({os.path.getsize(out_b) / 1e6:.1f} Mo)")
    print(f"  hauteur OSM : {stats['osm']}, par niveaux : {stats['niveaux']}, estimée : {stats['estimee']}")
    hs = sorted(b["properties"]["h"] for b in buildings)
    if hs:
        print(f"  hauteur min/médiane/max : {hs[0]} / {hs[len(hs) // 2]} / {hs[-1]} m")
    found = {f["properties"]["lid"] for f in landmarks}
    print(f"Monuments trouvés : {len(found)}/{len(lm_by_osm)}  {sorted(found)}")
    absent = [entry["id"] for entry in lm_by_osm.values() if entry["id"] not in found]
    if absent:
        print(f"  ATTENTION, monuments introuvables dans la bbox : {absent}")


def main():
    rings = load_zone_rings()
    bbox = bbox_of(rings)
    meta = read_json(os.path.join(DATA, "landmarks.json"))
    lm_by_osm = {entry["osm"]: entry for entry in meta["landmarks"] if entry.get("osm")}

    print(f"Zones : {', '.join(ZONES)}  bbox {bbox}")
    data = overpass(f'[out:json][timeout:200];(way["building"]{bbox};relation["building"]{bbox};);out tags geom;')
    print(f"  {len(data['elements'])} éléments reçus")

    buildings, landmarks = [], []
    stats = {"osm": 0, "niveaux": 0, "estimee": 0}
    for e in data["elements"]:
        lm_entry = lm_by_osm.get(e["id"]) if e["type"] == "way" else None
        for poly in element_polygons(e):
            if lm_entry:
                landmarks.append(make_landmark_feature(poly, lm_entry))
                continue
            cx, cy = centroid(poly[0])
            if any(point_in_poly(cx, cy, r) for r in rings):
                buildings.append(make_building_feature(poly, e, stats))

    out_b = os.path.join(DATA, "buildings.geojson")
    write_geojson(out_b, buildings)
    write_geojson(os.path.join(DATA, "landmarks.geojson"), landmarks)
    print_report(buildings, landmarks, stats, lm_by_osm, out_b)


if __name__ == "__main__":
    main()
