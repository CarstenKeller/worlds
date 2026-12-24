import * as THREE from 'three';
import { HeightField } from './terrain';
import { LineFeature } from './osm';
import { MeshBuilder, Tiles, roadStyle } from './builders';
import { Pt, cellKey } from './util';

/**
 * Brücken: Die Fahrbahn verbindet die Ufer, statt dem Gelände ins Wasser zu folgen. Höhen kennt OSM nicht – sie sind
 * aus dem Gelände an den Enden geschätzt (A-01). Straßen davor bekommen bei Bedarf eine kurze Rampe.
 */
export interface Deck { line: Pt[]; y: number[]; half: number; color: string; lift: number; bridge: boolean }

export const isBridge = (t: Record<string, string>) => !!t.bridge && t.bridge !== 'no' && !!(t.highway || t.railway);
const isRoad = (t: Record<string, string>) => !!(t.highway || t.railway) && !!roadStyle(t);
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Endpunkte, die höchstens 1,2 m auseinanderliegen, gelten als derselbe Knoten (Kachelgrenzen runden). */
class Nodes {
  private map = new Map<number, number[]>();
  readonly pts: Pt[] = [];
  find(p: Pt, add: boolean): number {
    const i = Math.floor(p[0] / 1.5), j = Math.floor(p[1] / 1.5);
    for (let u = -1; u <= 1; u++)
      for (let v = -1; v <= 1; v++)
        for (const k of this.map.get(cellKey(i + u, j + v)) ?? []) if (dist(this.pts[k], p) < 1.2) return k;
    if (!add) return -1;
    const k = this.pts.push(p) - 1, c = cellKey(i, j), l = this.map.get(c);
    if (l) l.push(k); else this.map.set(c, [k]);
    return k;
  }
}

/** raw = Gelände vor dem Absenken der Gewässer, hf = sichtbares Gelände. Gibt Brücken, Rampen und die übrigen Linien zurück. */
export function planDecks(lines: LineFeature[], raw: HeightField, hf: HeightField): { decks: Deck[]; rest: LineFeature[] } {
  const bridges = lines.filter((l) => isBridge(l.tags) && isRoad(l.tags) && l.line.length > 1);
  if (!bridges.length) return { decks: [], rest: lines };
  const nodes = new Nodes();
  const edges = bridges.map((l) => {
    let len = 0;
    for (let i = 1; i < l.line.length; i++) len += dist(l.line[i - 1], l.line[i]);
    return { l, a: nodes.find(l.line[0], true), b: nodes.find(l.line.at(-1)!, true), len: Math.max(len, 0.5) };
  });
  const roads = lines.filter((l) => !isBridge(l.tags) && isRoad(l.tags) && l.line.length > 1);
  const n = nodes.pts.length, land = new Uint8Array(n), degree = new Uint8Array(n);
  for (const e of edges) { degree[e.a]++; degree[e.b]++; }
  for (const r of roads) for (const p of r.line) { const k = nodes.find(p, false); if (k >= 0) land[k] = 1; }
  // Höhe am Ufer: das höchste Gelände auf den ersten Metern hinter dem Brückenende
  const y = new Float64Array(n).fill(-Infinity);
  for (const e of edges)
    for (const [k, p, q] of [[e.a, e.l.line[0], e.l.line[1]], [e.b, e.l.line.at(-1)!, e.l.line.at(-2)!]] as [number, Pt, Pt][]) {
      if (!land[k] && degree[k] > 1) continue;
      const L = dist(p, q) || 1, ux = (p[0] - q[0]) / L, uz = (p[1] - q[1]) / L;
      for (const d of [0, 4, 8, 12]) y[k] = Math.max(y[k], raw.height(p[0] + ux * d, p[1] + uz * d));
      land[k] = 1;
    }
  // Zwischenknoten längerer Brücken liegen auf der Verbindung der Ufer
  const nb: { k: number; w: number }[][] = Array.from({ length: n }, () => []);
  for (const e of edges) { nb[e.a].push({ k: e.b, w: 1 / e.len }); nb[e.b].push({ k: e.a, w: 1 / e.len }); }
  let mean = 0, cnt = 0;
  for (let k = 0; k < n; k++) if (land[k]) { mean += y[k]; cnt++; }
  for (let k = 0; k < n; k++) if (!land[k]) y[k] = cnt ? mean / cnt : raw.height(...nodes.pts[k]);
  for (let round = 0; round < 80; round++)
    for (let k = 0; k < n; k++) {
      if (land[k]) continue;
      let s = 0, w = 0;
      for (const q of nb[k]) if (q.k !== k) { s += y[q.k] * q.w; w += q.w; }
      if (w) y[k] = s / w;
    }
  const decks: Deck[] = [];
  for (const e of edges) {
    const st = roadStyle(e.l.tags)!;
    let d = 0;
    const ys = e.l.line.map((p, i) => {
      if (i) d += dist(e.l.line[i - 1], p);
      return Math.max(y[e.a] + (y[e.b] - y[e.a]) * Math.min(1, d / e.len), hf.height(p[0], p[1]));
    });
    decks.push({ line: e.l.line, y: ys, half: st.width / 2, color: st.color, lift: st.lift, bridge: true });
  }
  // Rampen: Straße auf den letzten Metern vor der Brücke anheben
  const rest = lines.filter((l) => !(isBridge(l.tags) && isRoad(l.tags)));
  const out: LineFeature[] = [];
  for (const l of rest) {
    if (!isRoad(l.tags) || l.line.length < 2) { out.push(l); continue; }
    let line = l.line;
    for (let end = 0; end < 2; end++) {
      if (line.length < 2) break; // kurze Straße: schon ganz zur Rampe geworden
      const k = nodes.find(line[0], false);
      const dy = k >= 0 && land[k] ? y[k] - hf.height(line[0][0], line[0][1]) : 0;
      if (dy > 0.25 && line.length > 1) {
        const want = Math.min(60, Math.max(12, dy * 12)), ramp: Pt[] = [line[0]], ys = [y[k]];
        let d = 0, i = 1;
        for (; i < line.length && d < want; i++) {
          const a = line[i - 1], b = line[i], L = dist(a, b), m = Math.max(1, Math.ceil(L / 4));
          for (let s = 1; s <= m && d < want; s++) {
            const p: Pt = [a[0] + ((b[0] - a[0]) * s) / m, a[1] + ((b[1] - a[1]) * s) / m];
            d += L / m;
            ramp.push(p);
            const g = hf.height(p[0], p[1]);
            ys.push(Math.max(g, g + (y[k] - g) * (1 - Math.min(1, d / want))));
          }
        }
        const st = roadStyle(l.tags)!;
        decks.push({ line: ramp, y: ys, half: st.width / 2, color: st.color, lift: st.lift, bridge: false });
        const last = ramp.at(-1)!, tail = line.slice(i - 1).filter((p) => dist(p, last) > 0.01);
        line = d >= want ? [last, ...tail] : tail;
      }
      line = line.slice().reverse();
    }
    if (line.length > 1) out.push({ tags: l.tags, line });
  }
  return { decks, rest: out };
}

/** Begehbare Höhe: Gelände oder die Brücke, auf der man steht. */
export class Surface {
  private map = new Map<number, { a: Pt; b: Pt; ya: number; yb: number; half: number }[]>();
  constructor(private hf: HeightField, decks: Deck[]) {
    for (const d of decks)
      for (let i = 1; i < d.line.length; i++) {
        const a = d.line[i - 1], b = d.line[i], s = { a, b, ya: d.y[i - 1] + d.lift, yb: d.y[i] + d.lift, half: d.half };
        for (let u = Math.floor((Math.min(a[0], b[0]) - d.half) / 20); u <= Math.floor((Math.max(a[0], b[0]) + d.half) / 20); u++)
          for (let v = Math.floor((Math.min(a[1], b[1]) - d.half) / 20); v <= Math.floor((Math.max(a[1], b[1]) + d.half) / 20); v++) {
            const k = cellKey(u, v), l = this.map.get(k);
            if (l) l.push(s); else this.map.set(k, [s]);
          }
      }
  }
  /** Fahrbahn über (x, z), höchstens top Meter hoch, sonst -Infinity. */
  deck(x: number, z: number, top = Infinity): number {
    let best = -Infinity;
    for (const s of this.map.get(cellKey(Math.floor(x / 20), Math.floor(z / 20))) ?? []) {
      const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1], L2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / L2));
      if (Math.hypot(s.a[0] + dx * t - x, s.a[1] + dz * t - z) > s.half) continue;
      const y = s.ya + (s.yb - s.ya) * t;
      if (y <= top && y > best) best = y;
    }
    return best;
  }
  /** from = Höhe der Füße: Unter einer Brücke bleibt man unten, auf ihr oben. */
  height(x: number, z: number, from = Infinity): number {
    return Math.max(this.hf.height(x, z), this.deck(x, z, from + 1.2));
  }
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Fahrbahnen in `roads`, Platte, Pfeiler und Geländer in `body`. */
export function buildDecks(decks: Deck[], hf: HeightField, surface: Surface, roads: Tiles, body: Tiles, radius: number) {
  const stone = new THREE.Color('#8d8982'), rail = new THREE.Color('#5d6468'), up = V(0, 1, 0), down = V(0, -1, 0);
  for (const d of decks) {
    const n = d.line.length, col = new THREE.Color(d.color);
    const side = (s: number) => d.line.map((p, i) => {
      const a = d.line[Math.max(0, i - 1)], b = d.line[Math.min(n - 1, i + 1)], L = dist(a, b) || 1;
      return V(p[0] - ((b[1] - a[1]) / L) * d.half * s, d.y[i] + d.lift, p[1] + ((b[0] - a[0]) / L) * d.half * s);
    });
    const l = side(1), r = side(-1);
    let pier = 12;
    for (let i = 1; i < n; i++) {
      const [x, z] = d.line[i];
      if (x * x + z * z > radius * radius) continue;
      const top = roads.at(x, z), mb = body.at(x, z);
      top.tri(l[i - 1], r[i - 1], r[i], col, up);
      top.tri(l[i - 1], r[i], l[i], col, up);
      const under = (v: THREE.Vector3) => V(v.x, d.bridge ? v.y - 0.8 : Math.min(v.y - 0.1, hf.height(v.x, v.z) - 0.6), v.z);
      for (const [e, s] of [[l, 1], [r, -1]] as const) {
        const a = e[i - 1], b = e[i];
        mb.quad(a, b, under(b), under(a), stone);
        // Geländer nur am Außenrand, nicht zwischen nebeneinanderliegenden Spuren
        const L = Math.hypot(b.x - a.x, b.z - a.z), m = Math.max(1, Math.round(L / 3));
        if (!d.bridge) continue;
        for (let k = 0; k < m; k++) {
          const p = a.clone().lerp(b, k / m), q = a.clone().lerp(b, (k + 1) / m), mx = (p.x + q.x) / 2, mz = (p.z + q.z) / 2;
          const ox = -((b.z - a.z) / (L || 1)) * s, oz = ((b.x - a.x) / (L || 1)) * s, y = (p.y + q.y) / 2;
          if ([0.7, 2.2].some((o) => surface.deck(mx + ox * o, mz + oz * o, y + 1.5) > y - 1.5)) continue;
          if (hf.height(mx + ox, mz + oz) > y - 0.8) continue;
          const h = (v: THREE.Vector3, t: number) => V(v.x, v.y + t, v.z);
          mb.quad(h(p, 0.95), h(q, 0.95), h(q, 1.05), h(p, 1.05), rail);
          mb.quad(h(p, 0.5), h(q, 0.5), h(q, 0.55), h(p, 0.55), rail);
          const dx = (q.x - p.x) * 0.02, dz = (q.z - p.z) * 0.02;
          mb.quad(p, V(p.x + dx, p.y, p.z + dz), V(p.x + dx, p.y + 1, p.z + dz), h(p, 1), rail);
        }
      }
      if (!d.bridge) continue;
      const [la, lb, ra, rb] = [l[i - 1], l[i], r[i - 1], r[i]].map(under);
      mb.tri(la, ra, rb, stone, down);
      mb.tri(la, rb, lb, stone, down);
      const L = dist(d.line[i - 1], d.line[i]);
      for (; pier < L; pier += 24) {
        const t = pier / L, p = l[i - 1].clone().lerp(l[i], t), q = r[i - 1].clone().lerp(r[i], t), g = hf.height((p.x + q.x) / 2, (p.z + q.z) / 2) - 0.5;
        if (d.half < 2 || p.y - g < 4) continue;
        const ux = ((d.line[i][0] - d.line[i - 1][0]) / L) * 0.6, uz = ((d.line[i][1] - d.line[i - 1][1]) / L) * 0.6;
        const c = [[p.x - ux, p.z - uz], [p.x + ux, p.z + uz], [q.x + ux, q.z + uz], [q.x - ux, q.z - uz]];
        for (let k = 0; k < 4; k++) {
          const [ax, az] = c[k], [bx, bz] = c[(k + 1) % 4];
          mb.quad(V(ax, g, az), V(bx, g, bz), V(bx, p.y - 0.8, bz), V(ax, p.y - 0.8, az), stone);
        }
      }
      pier -= L;
    }
  }
}

/**
 * Konvexe Fläche genau auf das Gelände legen: an den Dreiecken des Höhengitters zerschnitten. Sonst sticht der Boden
 * zwischen den Stützpunkten durch und die Straße zerfällt in Streifen.
 */
export function drape(poly: Pt[], hf: HeightField, lift: number, color: THREE.Color, mb: MeshBuilder) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const G = poly.map(([x, z]): Pt => {
    const g: Pt = [(x + hf.half) / hf.step, (z + hf.half) / hf.step];
    x0 = Math.min(x0, g[0]); x1 = Math.max(x1, g[0]); z0 = Math.min(z0, g[1]); z1 = Math.max(z1, g[1]);
    return g;
  });
  if (x0 < 0 || z0 < 0 || x1 > hf.n - 1 || z1 > hf.n - 1) return;
  const cut = (p: Pt[], f: (q: Pt) => number): Pt[] => {
    const out: Pt[] = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[(i || p.length) - 1], b = p[i], da = f(a), db = f(b);
      if (da >= 0 !== db >= 0) { const t = da / (da - db); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
      if (db >= 0) out.push(b);
    }
    return out;
  };
  const up = V(0, 1, 0);
  for (let i = Math.floor(x0); i <= Math.floor(x1); i++) {
    const col = cut(cut(G, (q) => q[0] - i), (q) => i + 1 - q[0]);
    if (col.length < 3) continue;
    for (let j = Math.floor(z0); j <= Math.floor(z1); j++) {
      const cell = cut(cut(col, (q) => q[1] - j), (q) => j + 1 - q[1]);
      if (cell.length < 3) continue;
      const a = hf.at(i, j), b = hf.at(Math.min(i + 1, hf.n - 1), j), c = hf.at(i, Math.min(j + 1, hf.n - 1)), e = hf.at(Math.min(i + 1, hf.n - 1), Math.min(j + 1, hf.n - 1));
      // Fast ebene Zelle (Abweichung unter 2 cm): nicht entlang der Diagonale teilen
      const even = Math.abs(a + e - b - c) < 0.04;
      for (const s of even ? [1] : [1, -1]) {
        const p = even ? cell : cut(cell, (q) => s * (i + 1 + j - q[0] - q[1]));
        if (p.length < 3) continue;
        const w = p.map(([gx, gz]) => {
          const fx = gx - i, fz = gz - j;
          return V(gx * hf.step - hf.half, (s > 0 ? a + (b - a) * fx + (c - a) * fz : e + (c - e) * (1 - fx) + (b - e) * (1 - fz)) + lift, gz * hf.step - hf.half);
        });
        for (let k = 2; k < w.length; k++) mb.tri(w[0], w[k - 1], w[k], color, up);
      }
    }
  }
}

