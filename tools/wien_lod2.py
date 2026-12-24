#!/usr/bin/env python3
"""Wandelt das Generalisierte Dachmodell (LOD2.1) der Stadt Wien in kleine Dateien für die App um.

Quelle: Stadt Wien – data.wien.gv.at, Lizenz CC BY 4.0
        https://www.data.gv.at/katalog/datasets/86d88cae-ad97-4476-bae5-73488a12776d
Aufruf: pip install pyproj shapely numpy
        python3 tools/wien_lod2.py <Ordner mit *.zip (CityGML je Kartenblatt)> public/lod2/wien
        Blätter: https://www.wien.gv.at/ma41datenviewer/downloads/geodaten/lod2_gml/<blatt>_lod2_gml.zip
        Blatt = (100 + Ost/500 m) dreistellig, (Nord/500 m - 600) dreistellig in EPSG:31256

Format je Blatt (gzip, Int16 little endian, Lage in 5e-7 Grad ab lon0/lat0, Höhe in 2 cm über Wiener Null):
  Erst alle niederen, dann alle hohen Bytes. Punkte als Differenz zum vorigen Punkt des Gebäudes (Start 0, 0, Fußhöhe).
  je Gebäude: nUmrisse, nDachflächen, Fußhöhe
    Umriss:    nRinge, je Ring: n, n × (x, y)
    Dachfläche: nRinge, je Ring: n, n × (x, y, z),
               n × Wand unter der Kante zum nächsten Punkt: 0 = keine sichtbar, 1 = bis zum Boden,
               < 0 = Unterkante (über dem Nachbardach) relativ zum ersten Punkt der Kante
"""
import glob, gzip, json, math, os, re, sys, zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict
import numpy as np
import shapely
from pyproj import Transformer
from shapely.geometry import MultiPolygon, Polygon

BLDG, GML, GEN = ('{http://www.opengis.net/citygml/%s/1.0}' % 'building', '{http://www.opengis.net/gml}', '{http://www.opengis.net/citygml/generics/1.0}')
Q, QZ = 5e-7, 0.02
to_wgs = Transformer.from_crs(31256, 4326, always_xy=True)


def ring(el, up):
    v = [float(t) for t in el.find('.//' + GML + 'posList').text.split()]
    p = [(round(v[i], 2), round(v[i + 1], 2), round(v[i + 2], 2)) for i in range(0, len(v) - 2, 3)]
    if p[0] == p[-1]: p.pop()
    a = sum(p[i][0] * p[(i + 1) % len(p)][1] - p[(i + 1) % len(p)][0] * p[i][1] for i in range(len(p))) / 2
    return (p if (a > 0) == up else p[::-1]), abs(a)


def surfaces(obj, kind):
    for s in obj.findall(f'{BLDG}boundedBy/{BLDG}{kind}'):
        for poly in s.iter(GML + 'Polygon'):
            outer, a = ring(poly.find(GML + 'exterior'), True)
            if len(outer) < 3 or a < 0.05: continue
            yield [outer] + [r for r, b in (ring(i, False) for i in poly.findall(GML + 'interior')) if len(r) > 2 and b > 0.05]


def read(path, seen):
    out = []
    with zipfile.ZipFile(path) as z:
        for name in z.namelist():
            if not name.endswith('.gml'): continue
            for _, el in ET.iterparse(z.open(name)):
                if el.tag != BLDG + 'Building': continue
                key = el.get(GML + 'id')
                objs = [el] + list(el.iter(BLDG + 'BuildingPart'))
                if key not in seen:
                    seen.add(key)
                    parts = []
                    for o in objs:
                        roofs, floor = list(surfaces(o, 'RoofSurface')), list(surfaces(o, 'GroundSurface'))
                        if roofs: parts.append((roofs, floor or [[[q for q in r] for r in p] for p in roofs]))
                    if parts: out.append(parts)
                el.clear()
    return out


def plane(outer):
    """z = a x + b y + c, nach Newell"""
    n = np.zeros(3); P = np.array(outer); o = P[0].copy(); P = P - o
    for i in range(len(P)): n += np.cross(P[i], P[(i + 1) % len(P)])
    if abs(n[2]) < 1e-6: return 0, 0, float(o[2])
    a, b = -n[0] / n[2], -n[1] / n[2]
    return a, b, o[2] - a * o[0] - b * o[1]


def thin(ri, fl):
    """Punkte weglassen, die höchstens 15 cm neben der Verbindung ihrer Nachbarn liegen (gleiche Art Wand vorausgesetzt)"""
    def off(p, a, b):
        ab = [b[i] - a[i] for i in range(3)]; L = sum(v * v for v in ab)
        t = max(0, min(1, sum((p[i] - a[i]) * ab[i] for i in range(3)) / L)) if L else 0
        return math.dist(p, [a[i] + ab[i] * t for i in range(3)])
    alike = lambda f, g, p, q: f == g or (f is not None and g is not None and f not in (0, 1) and g not in (0, 1) and abs(f - g) < 0.6)
    pts = [[q, f, []] for q, f in zip(ri, fl)]  # Punkt, Wand bis zum nächsten, weggelassene Punkte auf dieser Kante
    changed = True
    while changed and len(pts) > 3:
        changed, i = False, 0
        while i < len(pts) and len(pts) > 3:
            a, p, b = pts[i - 1], pts[i], pts[(i + 1) % len(pts)]
            gone = a[2] + [p[0]] + p[2]
            if alike(a[1], p[1], p, b) and all(off(q, a[0], b[0]) < 0.15 for q in gone):
                a[2] = gone; pts.pop(i); changed = True
            else: i += 1
    area = sum(p[0][0] * q[0][1] - q[0][0] * p[0][1] for p, q in zip(pts, pts[1:] + pts[:1])) / 2
    return ([p[0] for p in pts], [p[1] for p in pts]) if abs(area) > 0.05 else (ri, fl)


def main(src, dst):
    seen, sheets = set(), {}
    for f in sorted(glob.glob(src + '/*.zip')): sheets[re.search(r'(\d{6})', os.path.basename(f)).group(1)] = read(f, seen)
    # Alle Dachflächen in einen Suchbaum: Wände zwischen aneinandergebauten Häusern sieht man nicht
    polys, planes, owner, edges = [], [], [], []
    for s, bs in sheets.items():
        for bi, parts in enumerate(bs):
            for roofs, _ in parts:
                inner = defaultdict(int)
                for r in roofs:
                    for ri in r:
                        for i, p in enumerate(ri): inner[(p, ri[(i + 1) % len(ri)])] += 1
                for r in roofs:
                    polys.append(Polygon([q[:2] for q in r[0]], [[q[:2] for q in h] for h in r[1:]])); planes.append(plane(r[0])); owner.append((s, bi))
                    for ri in r:
                        for i, p in enumerate(ri):
                            q = ri[(i + 1) % len(ri)]
                            if inner.get((q, p)) or math.dist(p[:2], q[:2]) < 0.05: continue
                            edges.append((s, bi, p, q))
    print(len(polys), 'Dachflächen', len(edges), 'Kanten', file=sys.stderr)
    P, Qe = np.array([e[2] for e in edges]), np.array([e[3] for e in edges])
    d = Qe[:, :2] - P[:, :2]; L = np.hypot(d[:, 0], d[:, 1])
    nrm = np.stack([d[:, 1], -d[:, 0]], 1) / L[:, None]
    tree, pl = shapely.STRtree(polys), np.array(planes)
    ok = np.array([shapely.is_valid(p) for p in polys]); oid = {o: i for i, o in enumerate(dict.fromkeys(owner))}; own = np.array([oid[o] for o in owner]); eo = np.array([oid[(e[0], e[1])] for e in edges])
    cover, foreign = np.full((3, len(edges)), -1e9), np.zeros((3, len(edges)), bool)
    for k, t in enumerate((0.15, 0.5, 0.85)):
        xy = P[:, :2] + d * t + nrm * 0.3
        a, b = tree.query(shapely.points(xy), predicate='within')
        z = pl[b, 0] * xy[a, 0] + pl[b, 1] * xy[a, 1] + pl[b, 2]
        np.maximum.at(cover[k], a, z)
        foreign[k][a[own[b] != eo[a]]] = True
    top = np.stack([P[:, 2] + (Qe[:, 2] - P[:, 2]) * t for t in (0.15, 0.5, 0.85)])
    hidden = (cover >= top - 0.15).all(0)
    low = cover.min(0)
    walls = defaultdict(list)
    for i, (s, bi, p, q) in enumerate(edges):
        if not hidden[i]: walls[(s, bi)].append((p, q, None if low[i] < -1e8 else float(low[i]) - 0.3))
    print('sichtbare Wände', sum(map(len, walls.values())), file=sys.stderr)

    os.makedirs(dst, exist_ok=True)
    index = []
    for s, bs in sheets.items():
        x0, y0 = (int(s[:3]) - 100) * 500 - 100, (int(s[3:]) + 600) * 500 - 100
        lon0, lat0 = to_wgs.transform(x0, y0)
        allp = [q for parts in bs for roofs, fl in parts for g in (roofs, fl) for r in g for ri in r for q in ri]
        if not allp: continue
        lon, lat = to_wgs.transform([q[0] for q in allp], [q[1] for q in allp])
        xy = {q[:2]: (round((a - lon0) / Q), round((b - lat0) / Q)) for q, a, b in zip(allp, lon, lat)}
        out = []
        H = lambda z: round(z / QZ)
        for bi, parts in enumerate(bs):
            floors = [Polygon([q[:2] for q in f[0]], [[q[:2] for q in h] for h in f[1:]]).buffer(0) for _, fl in parts for f in fl]
            u = shapely.unary_union(shapely.set_precision(floors, 0.01)).simplify(0.1)
            u = [g for g in (u.geoms if isinstance(u, MultiPolygon) else [u]) if g.geom_type == 'Polygon' and g.area > 1]
            roofs = [r for rs, _ in parts for r in rs]
            low_at = {(p, q): 1 if v is None else v + 1000 for p, q, v in walls.get((s, bi), [])}
            base = min(q[2] for _, fl in parts for f in fl for ri in f for q in ri)
            o, last = [0, len(roofs), H(base)], [0, 0, H(base)]

            def pt(*v):
                for i, a in enumerate(v): o.append(a - last[i]); last[i] = a
            for g in u:
                rs = [list(r.coords)[:-1] for r in (g.exterior, *g.interiors)]
                a, b = to_wgs.transform([q[0] for r in rs for q in r], [q[1] for r in rs for q in r]); k = 0
                o[0] += 1; o.append(len(rs))
                for r in rs:
                    o.append(len(r))
                    for _ in r: pt(round((a[k] - lon0) / Q), round((b[k] - lat0) / Q)); k += 1
            for r in roofs:
                o.append(len(r))
                for ri in r:
                    ri, fl = thin(ri, [low_at.get((q, ri[(i + 1) % len(ri)]), 0) for i, q in enumerate(ri)])
                    o.append(len(ri))
                    for q in ri: pt(*xy[q[:2]], H(q[2]))
                    for i, (q, f) in enumerate(zip(ri, fl)):
                        n = ri[(i + 1) % len(ri)]; h = q[2] - (f - 1000)
                        # Absätze unter einem halben Quadratmeter über dem Nachbardach fallen nicht auf
                        o.append(f if f in (0, 1) else 0 if h * math.dist(q[:2], n[:2]) < 0.5 else min(-1, -H(h)))
            out += o
        lon1, lat1 = to_wgs.transform(x0 + 700, y0 + 700)
        with open(f'{dst}/{s}.bin', 'wb') as f: f.write(gzip.compress(np.array(out, '<i2').view('u1').reshape(-1, 2).T.tobytes(), 9, mtime=0))
        index.append({'n': s, 'lon0': round(lon0, 8), 'lat0': round(lat0, 8), 'lon1': round(lon1, 6), 'lat1': round(lat1, 6), 'b': len(bs)})
    json.dump({'z0': 156.68, 'sheets': index}, open(f'{dst}/index.json', 'w'), separators=(',', ':'))


main(*sys.argv[1:3])
