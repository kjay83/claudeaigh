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


def parse_num(v):
    if not v:
        return None
    try:
        return float(v.replace(",", ".").replace("m", "").strip().split(";")[0])
    except ValueError:
        return None


def jitter(osm_id):
    """Valeur pseudo-aléatoire stable dans [0, 1) dérivée de l'id."""
    return (zlib.crc32(str(osm_id).encode()) % 10000) / 10000


def estimate_height(osm_id, tags, area):
    h = parse_num(tags.get("height"))
    if h and h > 0:
        return round(h, 1), "osm"
    lv = parse_num(tags.get("building:levels"))
    if lv is not None and lv >= 0:
        return round(max(lv, 1) * 3 + 0.5 + jitter(osm_id) * 0.8, 1), "niveaux"
    lo, hi = TYPE_HEIGHTS.get(tags.get("building", "yes"), DEFAULT_RANGE)
    # Les grandes emprises "yes" du centre sont souvent des immeubles plus hauts
    if tags.get("building", "yes") == "yes" and area > 400:
        lo, hi = lo + 3, hi + 6
    return round(lo + (hi - lo) * jitter(osm_id), 1), "estimee"


def way_ring(geom):
    ring = [[round(p["lon"], 6), round(p["lat"], 6)] for p in geom]
    if ring and ring[0] != ring[-1]:
        ring.append(ring[0])
    return ring


def main():
    zones_fc = json.load(open(os.path.join(DATA, "zones.geojson"), encoding="utf-8"))
    zones = [f for f in zones_fc["features"] if f["properties"]["name"] in ZONES]
    missing = set(ZONES) - {f["properties"]["name"] for f in zones}
    if missing:
        raise SystemExit(f"Zones absentes de zones.geojson : {missing}")
    rings = [f["geometry"]["coordinates"][0] for f in zones]
    xs = [p[0] for r in rings for p in r]
    ys = [p[1] for r in rings for p in r]
    bbox = f"({min(ys)},{min(xs)},{max(ys)},{max(xs)})"

    lm = json.load(open(os.path.join(DATA, "landmarks.json"), encoding="utf-8"))
    lm_by_osm = {l["osm"]: l for l in lm["landmarks"] if l.get("osm")}

    print(f"Zones : {', '.join(ZONES)}  bbox {bbox}")
    q = f'[out:json][timeout:200];(way["building"]{bbox};relation["building"]{bbox};);out tags geom;'
    data = overpass(q)
    print(f"  {len(data['elements'])} éléments reçus")

    buildings, landmarks = [], []
    stats = {"osm": 0, "niveaux": 0, "estimee": 0}
    for e in data["elements"]:
        tags = e.get("tags", {})
        polys = []
        if e["type"] == "way" and e.get("geometry"):
            polys.append([way_ring(e["geometry"])])
        elif e["type"] == "relation":
            outers = [way_ring(m["geometry"]) for m in e.get("members", [])
                      if m.get("role") == "outer" and m.get("geometry")]
            inners = [way_ring(m["geometry"]) for m in e.get("members", [])
                      if m.get("role") == "inner" and m.get("geometry")]
            for o in outers:
                polys.append([o] + inners)
        for poly in polys:
            outer = poly[0]
            if len(outer) < 4:
                continue
            cx = sum(p[0] for p in outer[:-1]) / (len(outer) - 1)
            cy = sum(p[1] for p in outer[:-1]) / (len(outer) - 1)
            is_lm = e["type"] == "way" and e["id"] in lm_by_osm
            if not is_lm and not any(point_in_poly(cx, cy, r) for r in rings):
                continue
            area = ring_area_m2(outer)
            if is_lm:
                l = lm_by_osm[e["id"]]
                landmarks.append({
                    "type": "Feature",
                    "geometry": {"type": "Polygon", "coordinates": poly},
                    "properties": {"lid": l["id"], "name": l["name"], "h": l["height"],
                                   "color": l["color"], "cx": round(cx, 6), "cy": round(cy, 6)},
                })
                continue
            h, src = estimate_height(e["id"], tags, area)
            stats[src] += 1
            props = {"id": e["id"], "h": h, "t": tags.get("building", "yes"), "s": src}
            mh = parse_num(tags.get("min_height"))
            if mh:
                props["mh"] = mh
            if tags.get("name"):
                props["n"] = tags["name"]
            buildings.append({"type": "Feature",
                              "geometry": {"type": "Polygon", "coordinates": poly},
                              "properties": props})

    out_b = os.path.join(DATA, "buildings.geojson")
    out_l = os.path.join(DATA, "landmarks.geojson")
    json.dump({"type": "FeatureCollection", "features": buildings},
              open(out_b, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    json.dump({"type": "FeatureCollection", "features": landmarks},
              open(out_l, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

    found = {f["properties"]["lid"] for f in landmarks}
    print(f"Bâtiments : {len(buildings)}  ({os.path.getsize(out_b) / 1e6:.1f} Mo)")
    print(f"  hauteur OSM : {stats['osm']}, par niveaux : {stats['niveaux']}, estimée : {stats['estimee']}")
    hs = sorted(b["properties"]["h"] for b in buildings)
    if hs:
        print(f"  hauteur min/médiane/max : {hs[0]} / {hs[len(hs)//2]} / {hs[-1]} m")
    print(f"Monuments trouvés : {len(found)}/{len(lm_by_osm)}  {sorted(found)}")
    absent = [l["id"] for l in lm_by_osm.values() if l["id"] not in found]
    if absent:
        print(f"  ATTENTION, monuments introuvables dans la bbox : {absent}")


if __name__ == "__main__":
    main()
