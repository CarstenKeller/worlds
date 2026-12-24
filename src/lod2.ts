// Amtliche 3D-Gebäude (LOD2: echte Dachform und Höhe). Bisher nur Wien, aufbereitet mit tools/wien_lod2.py.
import * as THREE from 'three';
import { LatLon, LocalFrame } from './geo';
import { AreaFeature } from './osm';
import type { Tiles } from './builders';
import { HeightField } from './terrain';
import { PolyIndex, Polygon, Pt, Ring, pointInPolygon, ringBounds, signedArea } from './util';

type P3 = [number, number, number]; // x, z, Höhe über Adria
export interface LodRing { p: P3[]; wall: Int16Array }
export interface LodBuilding {
  outline: Polygon[];
  roofs: LodRing[][];
  /** Fußhöhe laut Stadtmodell */
  base: number;
  top: number;
  /** Angaben aus OSM am selben Ort (Farbe, Nutzung) */
  tags: Record<string, string>;
}
interface Sheet { n: string; lon0: number; lat0: number; lon1: number; lat1: number }

const MODELS = [{ dir: 'lod2/wien/', west: 16.337, east: 16.411, south: 48.183, north: 48.234, attribution: 'Stadt Wien – data.wien.gv.at (CC BY 4.0)' }];
export const LOD2_ATTRIBUTION = MODELS[0].attribution;
const Q = 5e-7, QZ = 0.02;

/** Ein Blatt lesen; Format siehe tools/wien_lod2.py. */
export function decodeSheet(bytes: Uint8Array, s: { lon0: number; lat0: number }, z0: number, frame: LocalFrame): LodBuilding[] {
  const n = bytes.length >> 1, v = new Int16Array(n);
  for (let i = 0; i < n; i++) v[i] = bytes[i] | (bytes[i + n] << 8);
  const out: LodBuilding[] = [];
  let i = 0, x = 0, y = 0, h = 0;
  const pt = (): Pt => { x += v[i++]; y += v[i++]; return frame.toLocal(s.lat0 + y * Q, s.lon0 + x * Q); };
  while (i < n) {
    const no = v[i++], nr = v[i++];
    x = y = 0;
    h = v[i++];
    const b: LodBuilding = { outline: [], roofs: [], base: z0 + h * QZ, top: -Infinity, tags: {} };
    for (let k = 0; k < no; k++) {
      const rings: Ring[] = [];
      for (let r = v[i++]; r > 0; r--) { const m = v[i++]; rings.push(Array.from({ length: m }, pt)); }
      b.outline.push({ outer: rings[0], holes: rings.slice(1) });
    }
    for (let k = 0; k < nr; k++) {
      const rings: LodRing[] = [];
      for (let r = v[i++]; r > 0; r--) {
        const m = v[i++], p: P3[] = [];
        for (let q = 0; q < m; q++) { const [px, pz] = pt(); h += v[i++]; const e = z0 + h * QZ; if (e > b.top) b.top = e; p.push([px, pz, e]); }
        rings.push({ p, wall: v.subarray(i, i + m) });
        i += m;
      }
      b.roofs.push(rings);
    }
    out.push(b);
  }
  return out;
}

/** Stadtmodell um die Mitte laden; null, wenn es hier keins gibt. Fehlt es, bleiben die Gebäude aus OSM. */
export async function loadLod2(center: LatLon, frame: LocalFrame, radius: number, signal?: AbortSignal): Promise<LodBuilding[] | null> {
  const box = frame.bbox(radius);
  const m = MODELS.find((k) => box.west < k.east && box.east > k.west && box.south < k.north && box.north > k.south);
  if (!m || typeof DecompressionStream === 'undefined') return null;
  try {
    const idx = (await (await fetch(m.dir + 'index.json', { signal })).json()) as { z0: number; sheets: Sheet[] };
    const want = idx.sheets.filter((s) => {
      const dLon = Math.max(s.lon0 - center.lon, 0, center.lon - s.lon1), dLat = Math.max(s.lat0 - center.lat, 0, center.lat - s.lat1);
      return Math.hypot(dLon * frame.mPerDegLon, dLat * frame.mPerDegLat) < radius;
    });
    const parts = await Promise.all(want.map(async (s) => {
      const r = await fetch(`${m.dir}${s.n}.bin`, { signal });
      if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
      const buf = await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      return decodeSheet(new Uint8Array(buf), s, idx.z0, frame);
    }));
    return parts.flat();
  } catch (e) {
    if (signal?.aborted) throw e;
    console.warn('Stadtmodell nicht geladen', e);
    return null;
  }
}

/** Punkte knapp innerhalb der Außenwand, über den Umriss verteilt */
function probes(p: Polygon): Pt[] {
  const r = p.outer, out: Pt[] = [], step = Math.max(1, Math.floor(r.length / 8));
  for (let i = 0; i < r.length; i += step) {
    const a = r[i], b = r[(i + 1) % r.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 1.5) continue;
    for (const s of [1.2, -1.2]) {
      const q: Pt = [(a[0] + b[0]) / 2 - ((b[1] - a[1]) / L) * s, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / L) * s];
      if (pointInPolygon(q[0], q[1], p)) { out.push(q); break; }
    }
  }
  if (!out.length) { const b = ringBounds(r); out.push([(b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2]); }
  return out;
}

/**
 * Stadtmodell und OSM zusammenführen: Wo das Modell ein Haus kennt, ersetzt es den OSM-Umriss. Das Modell ist älter als
 * OSM – Häuser, die dort nicht (mehr) stehen, entfallen; neue bleiben aus OSM.
 */
export function mergeLod2(lod: LodBuilding[], osm: AreaFeature[]): { lod: LodBuilding[]; rest: AreaFeature[] } {
  const osmPolys = osm.map((f) => f.poly), osmIdx = new PolyIndex(osmPolys), tagsOf = new Map(osm.map((f) => [f.poly, f.tags]));
  const kept = lod.filter((b) => {
    const seen = new Map<Polygon, number>();
    let hits = 0, all = 0;
    for (const o of b.outline)
      for (const [x, z] of probes(o)) {
        all++;
        const p = osmIdx.at(x, z);
        if (p) { hits++; seen.set(p, (seen.get(p) ?? 0) + 1); }
      }
    if (hits < all * 0.3) return false;
    // Nutzung bestimmt der Umriss mit dem größten Anteil: Eine Kapelle macht das Stadthaus um sie herum nicht zur Kirche
    const rank = [...seen].sort((a, c) => a[1] - c[1]);
    rank.forEach(([p, n], i) => {
      for (const [k, v] of Object.entries(tagsOf.get(p)!)) if (k !== 'building' || (i === rank.length - 1 && n >= all * 0.4)) b.tags[k] = v;
    });
    return true;
  });
  const idx = new PolyIndex(kept.flatMap((b) => b.outline));
  return { lod: kept, rest: osm.filter((f) => { const q = probes(f.poly); return q.filter(([x, z]) => idx.hit(x, z, false)).length < q.length * 0.5; }) };
}

export interface LodSink {
  walls: Tiles; plain: Tiles; trim: Tiles; roofs: Tiles; flats: Tiles;
  hf: HeightField;
  wall: THREE.Color; roof(x: number, z: number, sloped: boolean): THREE.Color; plinth: THREE.Color;
  floor: number; module: number; cornice: boolean; windows: boolean;
}
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

/** Ein Haus aus dem Stadtmodell: Dachflächen und Wände wie vermessen, Fenster und Gesimse gestaltet. */
export function buildLodHouse(b: LodBuilding, s: LodSink) {
  const o0 = b.outline[0]?.outer ?? b.roofs[0][0].p.map((q): Pt => [q[0], q[1]]);
  let ground = Infinity;
  for (const [x, z] of o0) ground = Math.min(ground, s.hf.height(x, z));
  const base = ground - 1, bb = ringBounds(o0), cx = (bb.minX + bb.maxX) / 2, cz = (bb.minZ + bb.maxZ) / 2;
  const plain = s.plain.at(cx, cz), walls = s.windows ? s.walls.at(cx, cz) : plain, trim = s.trim.at(cx, cz), roofs = s.roofs.at(cx, cz), flats = s.flats.at(cx, cz);
  const open: { a: P3; b: P3; nx: number; nz: number }[] = [];
  let best = 0, topFlat = true, topH = -Infinity;
  const slopes: boolean[] = [];
  for (const r of b.roofs) {
    // Neigung nach Newell
    let nx = 0, ny = 0, nz = 0, hi = -Infinity;
    const p = r[0].p;
    for (let i = 0; i < p.length; i++) {
      const a = p[i], c = p[(i + 1) % p.length];
      nx += (a[2] - c[2]) * (a[1] + c[1]); ny += (a[1] - c[1]) * (a[0] + c[0]); nz += (a[0] - c[0]) * (a[2] + c[2]);
      hi = Math.max(hi, a[2]);
    }
    if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const L = Math.hypot(nx, ny, nz) || 1, n = V(nx / L, ny / L, nz / L), flat = n.y > 0.985;
    slopes.push(!flat);
    if (hi > topH + 0.5 || (hi > topH - 0.5 && ny > best)) { topH = Math.max(hi, topH); topFlat = flat; best = ny; }
    const color = s.roof(p[0][0], p[0][1], !flat), mb = flat ? flats : roofs;
    // Ziegel laufen in Falllinie
    const g = Math.hypot(n.x, n.z) || 1, ux = -n.z / g, uz = n.x / g;
    const uv = (q: P3): [number, number] => [q[0] * ux + q[1] * uz, (q[0] * -n.x + q[1] * -n.z) / g / Math.max(0.2, n.y)];
    const all = r.flatMap((k) => k.p);
    const tris = p.length === 3 && r.length === 1 ? [[0, 1, 2]] : THREE.ShapeUtils.triangulateShape(p.map((q) => new THREE.Vector2(q[0], q[1])), r.slice(1).map((k) => k.p.map((q) => new THREE.Vector2(q[0], q[1]))));
    for (const [i, j, k] of tris) {
      const [A, B, C] = [all[i], all[j], all[k]];
      mb.tri(V(A[0], A[2], A[1]), V(B[0], B[2], B[1]), V(C[0], C[2], C[1]), color, n, flat ? undefined : [uv(A), uv(B), uv(C)]);
    }
    for (const { p: q, wall } of r)
      for (let i = 0; i < q.length; i++) {
        if (!wall[i]) continue;
        const a = q[i], c = q[(i + 1) % q.length], len = Math.hypot(c[0] - a[0], c[1] - a[1]);
        if (len < 0.02) continue;
        if (wall[i] > 0) { open.push({ a, b: c, nx: -(c[1] - a[1]) / len, nz: (c[0] - a[0]) / len }); continue; }
        const low = a[2] + wall[i] * QZ;
        // Steht nur etwas Niedriges davor (Vordach, Terrasse), ist es trotzdem eine Fassade
        if (low - ground < 4.5 && a[2] - ground > 7) { open.push({ a, b: c, nx: -(c[1] - a[1]) / len, nz: (c[0] - a[0]) / len }); continue; }
        plain.quad(V(a[0], Math.min(low, a[2]), a[1]), V(c[0], Math.min(low, c[2]), c[1]), V(c[0], c[2], c[1]), V(a[0], a[2], a[1]), s.wall);
      }
  }
  // Übliche Traufhöhe des Hauses: Median nach Wandlänge. Was als schmaler Teil weit darüber ragt, ist ein Turm
  const tops = open.map((w): [number, number] => [Math.min(w.a[2], w.b[2]), Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1])]).sort((a, c) => a[0] - c[0]);
  let mainEave = 0;
  for (let i = 0, sum = 0, half = tops.reduce((t, q) => t + q[1], 0) / 2; i < tops.length && sum <= half; i++) { sum += tops[i][1]; mainEave = tops[i][0]; }
  const glazed = s.windows && (topFlat || b.top - ground < 90); // 90 m mit Spitze: Dom, kein Wohnhaus
  // Wandstücke auf einer Linie zusammenfassen, damit sich die Fenster gleichmäßig verteilen
  const key = (p: P3) => Math.round(p[0] * 5) + ',' + Math.round(p[1] * 5);
  const from = new Map<string, number[]>(), used = new Uint8Array(open.length), cont = new Uint8Array(open.length);
  open.forEach((w, i) => { const k = key(w.a), l = from.get(k); if (l) l.push(i); else from.set(k, [i]); });
  const next = open.map((w) => (from.get(key(w.b)) ?? []).find((j) => open[j].nx * w.nx + open[j].nz * w.nz > 0.99 && Math.abs(open[j].a[2] - w.b[2]) < 1) ?? -1);
  for (const j of next) if (j >= 0) cont[j] = 1;
  for (const pass of [0, 1])
    for (let i = 0; i < open.length; i++) {
      if (used[i] || (!pass && cont[i])) continue;
      const run: number[] = [];
      for (let j = i; j >= 0 && !used[j]; j = next[j]) { used[j] = 1; run.push(j); }
      let len = 0, eave = Infinity;
      for (const j of run) { const w = open[j]; len += Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]); eave = Math.min(eave, w.a[2], w.b[2]); }
      const windows = glazed && eave - ground > 2.8 && (topFlat || eave < mainEave + 8 || len > 14) && len > 1.4;
      const mb = windows ? walls : plain, fields = Math.max(1, Math.round(len / s.module)), span = Math.max(0.5, (eave - ground) / s.floor), k = Math.max(1, Math.round(span)) / span;
      let at = 0;
      for (const j of run) {
        const { a, b: c, nx, nz } = open[j], L = Math.hypot(c[0] - a[0], c[1] - a[1]);
        const u0 = (at / len) * fields, u1 = ((at + L) / len) * fields, t = (y: number) => ((y - ground) / s.floor) * k;
        at += L;
        mb.quad(V(a[0], base, a[1]), V(c[0], base, c[1]), V(c[0], c[2], c[1]), V(a[0], a[2], a[1]), s.wall, windows ? [[u0, t(base)], [u1, t(base)], [u1, t(c[2])], [u0, t(a[2])]] : undefined);
        if (!windows) continue;
        const e = 0.04, g0 = s.hf.height(a[0], a[1]) + 0.45, g1 = s.hf.height(c[0], c[1]) + 0.45;
        trim.quad(V(a[0] + nx * e, base, a[1] + nz * e), V(c[0] + nx * e, base, c[1] + nz * e), V(c[0] + nx * e, g1, c[1] + nz * e), V(a[0] + nx * e, g0, a[1] + nz * e), s.plinth);
        if (!s.cornice || L < 0.8 || Math.abs(a[2] - c[2]) > L * 0.15) continue;
        const d = 0.35, h = 0.55, p = V(a[0] + nx * d, a[2] + 0.03, a[1] + nz * d), q = V(c[0] + nx * d, c[2] + 0.03, c[1] + nz * d), A = V(a[0], p.y, a[1]), C = V(c[0], q.y, c[1]);
        const dn = (v: THREE.Vector3, w: number) => V(v.x, v.y - w, v.z);
        trim.quad(dn(p, h), dn(q, h), q, p, s.wall);
        trim.tri(A, C, q, s.wall, UP);
        trim.tri(A, q, p, s.wall, UP);
        trim.quad(dn(A, h + 0.3), dn(C, h + 0.3), dn(q, h), dn(p, h), s.wall);
      }
    }
}

export const lodArea = (b: LodBuilding) => b.outline.reduce((s, o) => s + Math.abs(signedArea(o.outer)), 0);
