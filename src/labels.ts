import { OsmData } from './osm';
import { Polygon, pointInPolygon, ringBounds } from './util';
import { isWater, roadStyle } from './builders';

/** Art einer Stelle, wenn die Daten keinen Namen nennen (Text in i18n.ts). */
export type PlaceKind = 'street' | 'path' | 'rail' | 'water' | 'wood' | 'field' | 'park' | 'parking' | 'green' | 'ground';

const CELL = 50;

/** Sucht zu einer Stelle den Namen des Weges oder der Fläche. Erfunden wird nichts: ohne Namen nur die Art. */
export function createLabels(osm: OsmData): (x: number, z: number) => { name?: string; kind: PlaceKind } {
  type Seg = { ax: number; az: number; bx: number; bz: number; half: number; name?: string; kind: PlaceKind };
  const grid = new Map<string, Seg[]>();
  for (const l of osm.names ? [...osm.names, ...osm.lines] : osm.lines) {
    const st = roadStyle(l.tags);
    if (!st || !(l.tags.highway || l.tags.railway || l.tags.waterway)) continue;
    const kind: PlaceKind = l.tags.railway && !l.tags.highway ? 'rail' : l.tags.waterway ? 'water' : /^(track|path|footway|bridleway|cycleway|steps)$/.test(l.tags.highway) ? 'path' : 'street';
    for (let i = 1; i < l.line.length; i++) {
      const [ax, az] = l.line[i - 1], [bx, bz] = l.line[i];
      const seg: Seg = { ax, az, bx, bz, half: st.width / 2, name: l.tags.name, kind };
      for (let u = Math.floor(Math.min(ax, bx) / CELL); u <= Math.floor(Math.max(ax, bx) / CELL); u++)
        for (let v = Math.floor(Math.min(az, bz) / CELL); v <= Math.floor(Math.max(az, bz) / CELL); v++) {
          const k = u + ',' + v;
          (grid.get(k) ?? grid.set(k, []).get(k)!).push(seg);
        }
    }
  }
  const areas: { poly: Polygon; b: ReturnType<typeof ringBounds>; name?: string; kind: PlaceKind }[] = [];
  for (const a of osm.areas) {
    const t = a.tags;
    const kind: PlaceKind | null = isWater(t) ? 'water'
      : t.landuse === 'forest' || t.natural === 'wood' ? 'wood'
      : /^(farmland|vineyard|orchard)$/.test(t.landuse ?? '') ? 'field'
      : t.leisure ? 'park'
      : t.amenity === 'parking' ? 'parking'
      : t.highway ? 'street'
      : /^(grass|meadow|village_green|recreation_ground|allotments|cemetery)$/.test(t.landuse ?? '') || /^(grassland|scrub|heath)$/.test(t.natural ?? '') ? 'green'
      : null;
    if (kind) areas.push({ poly: a.poly, b: ringBounds(a.poly.outer), name: t.name, kind });
  }
  return (x, z) => {
    let near: Seg | null = null, best = 25;
    for (let u = -1; u <= 1; u++)
      for (let v = -1; v <= 1; v++)
        for (const s of grid.get(Math.floor(x / CELL) + u + ',' + (Math.floor(z / CELL) + v)) ?? []) {
          const dx = s.bx - s.ax, dz = s.bz - s.az;
          const k = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / (dx * dx + dz * dz || 1)));
          // benannte Straßen gehen namenlosen Gehwegen daneben vor
          const d = Math.max(0, Math.hypot(s.ax + dx * k - x, s.az + dz * k - z) - s.half) + (s.name ? 0 : 6);
          if (d < best) { best = d; near = s; }
        }
    const on = near && best <= (near.name ? 4 : 7.5);
    if (near && on) return { name: near.name, kind: near.kind };
    const a = areas.find((q) => x >= q.b.minX && x <= q.b.maxX && z >= q.b.minZ && z <= q.b.maxZ && pointInPolygon(x, z, q.poly));
    if (a) return { name: a.name, kind: a.kind };
    if (near?.name) return { name: near.name, kind: near.kind };
    return { kind: 'ground' };
  };
}
