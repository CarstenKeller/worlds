import * as THREE from 'three';
import { HeightField } from './terrain';
import { AreaFeature, LineFeature, OsmData } from './osm';
import { Deck, Surface, buildDecks, drape } from './decks';
import { roofInset } from './roof';
import { LodBuilding, buildLodHouse, lodArea } from './lod2';
import { NO_PACE, Pace } from './pace';
import { Near, SMALL_WORLD } from './near';
import { PolyIndex, Polygon, Pt, Ring, cellKey, densify, parseMeters, pointInPolygon, pointInRing, rng, ringBounds, signedArea } from './util';

/** Sammelt Dreiecke mit Normalen und Farben zu einer einzigen Geometrie (ein Draw-Call). Wachsende, kompakte Puffer. */
export class MeshBuilder {
  private n = 0; // Eckpunkte
  private pos = new Float32Array(0);
  private nor = new Int8Array(0);
  private col = new Uint16Array(0);
  private uv = new Float32Array(0);
  private grow() {
    const cap = Math.max(384, Math.ceil((this.pos.length / 3) * 1.7));
    const g = <T extends Float32Array | Int8Array | Uint16Array>(a: T, b: T) => { b.set(a); return b; };
    this.pos = g(this.pos, new Float32Array(cap * 3));
    this.nor = g(this.nor, new Int8Array(cap * 4));
    this.col = g(this.col, new Uint16Array(cap * 4));
    this.uv = g(this.uv, new Float32Array(cap * 2));
  }
  private put(v: THREE.Vector3, nx: number, ny: number, nz: number, c: THREE.Color, t?: [number, number]) {
    const i = this.n++;
    this.pos[i * 3] = v.x; this.pos[i * 3 + 1] = v.y; this.pos[i * 3 + 2] = v.z;
    this.nor[i * 4] = Math.round(nx * 127); this.nor[i * 4 + 1] = Math.round(ny * 127); this.nor[i * 4 + 2] = Math.round(nz * 127);
    const u = (k: number) => Math.round(Math.min(1, Math.max(0, k)) * 65535);
    this.col[i * 4] = u(c.r); this.col[i * 4 + 1] = u(c.g); this.col[i * 4 + 2] = u(c.b); this.col[i * 4 + 3] = 65535;
    if (t) { this.uv[i * 2] = t[0]; this.uv[i * 2 + 1] = t[1]; }
  }
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, color: THREE.Color, n?: THREE.Vector3, uvs?: [number, number][]) {
    if ((this.n + 3) * 3 > this.pos.length) this.grow();
    const ux = c.x - b.x, uy = c.y - b.y, uz = c.z - b.z, vx = a.x - b.x, vy = a.y - b.y, vz = a.z - b.z;
    let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const L = Math.hypot(x, y, z) || 1;
    x /= L; y /= L; z /= L;
    // Umlaufsinn an die gewünschte Normale anpassen: sonst gilt die Fläche als Rückseite
    // und three.js dreht die Normale bei DoubleSide um (Fläche wirkt dunkel).
    const swap = !!n && x * n.x + y * n.y + z * n.z < 0;
    if (n) { x = n.x; y = n.y; z = n.z; }
    this.put(a, x, y, z, color, uvs?.[0]);
    if (swap) { this.put(c, x, y, z, color, uvs?.[2]); this.put(b, x, y, z, color, uvs?.[1]); }
    else { this.put(b, x, y, z, color, uvs?.[1]); this.put(c, x, y, z, color, uvs?.[2]); }
  }
  /** Viereck a-b-c-d (gegen den Uhrzeigersinn von außen gesehen). */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, color: THREE.Color, uvs?: [number, number][]) {
    this.tri(a, b, c, color, undefined, uvs && [uvs[0], uvs[1], uvs[2]]);
    this.tri(a, c, d, color, undefined, uvs && [uvs[0], uvs[2], uvs[3]]);
  }
  get empty() {
    return this.n === 0;
  }
  /** Fertige Geometrie; der Sammler ist danach leer. */
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry(), n = this.n;
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, n * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nor.slice(0, n * 4), 4, true));
    g.setAttribute('color', new THREE.BufferAttribute(this.col.slice(0, n * 4), 4, true));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(0, n * 2), 2));
    g.computeBoundingSphere();
    this.n = 0;
    this.pos = this.uv = new Float32Array(0);
    this.nor = new Int8Array(0);
    this.col = new Uint16Array(0);
    return g;
  }
}

/** Ein Sammler je Feld der Welt, damit nur gezeichnet wird, was im Blick liegt. */
export class Tiles {
  private map = new Map<number, MeshBuilder>();
  constructor(private size: number) {}
  at(x: number, z: number): MeshBuilder {
    const k = cellKey(Math.floor(x / this.size + 0.5), Math.floor(z / this.size + 0.5));
    let m = this.map.get(k);
    if (!m) this.map.set(k, (m = new MeshBuilder()));
    return m;
  }
  build(): THREE.BufferGeometry[] {
    return [...this.map.values()].filter((m) => !m.empty).map((m) => m.build());
  }
}
/** Feldgröße: kleine Welten am Stück */
export const tileSize = (radius: number) => (radius <= SMALL_WORLD ? 1e6 : Math.max(400, radius / 3));

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** OSM-Farbangabe (#rgb, #rrggbb oder CSS-Farbname) lesen; sonst fallback. */
export function cssColor(v: string | undefined, fallback: THREE.Color): THREE.Color {
  if (!v) return fallback;
  const t = v.trim().toLowerCase().replace(/[\s_-]/g, '');
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(t)) return new THREE.Color().setStyle(t);
  const names = THREE.Color.NAMES as Record<string, number>;
  if (t in names) return new THREE.Color(names[t]);
  return fallback;
}

// ---------------------------------------------------------------- Gebäude

const WALL_COLORS = ['#e8e0d0', '#d9cdb8', '#f0ece4', '#c9b79c', '#b5654a', '#d6c4a8', '#e3d5c0'];
/** Putzfarben dichter Altstadt- und Gründerzeitviertel: Creme, Ocker, Hellgrau, Altrosa */
const WALL_OLD = ['#efe6d2', '#e9d9b0', '#e4cf9a', '#e6e2d8', '#d9d6cd', '#ead7c8', '#dfe0d6', '#f1ecdf'];
const ROOF_SLOPED = ['#8a3b2a', '#6e3326', '#4a4a4f', '#7a4a32', '#9a5440'];
const ROOF_FLAT = ['#7d7d7d', '#6b6b6b', '#8c8a85'];

export function estimateHeight(tags: Record<string, string>): { height: number; minHeight: number; roofHeight: number } {
  const levels = parseFloat(tags['building:levels'] ?? '');
  const roofLevels = parseFloat(tags['roof:levels'] ?? '');
  const shape = tags['roof:shape'];
  const sloped = shape === 'gabled' || shape === 'hipped' || shape === 'pyramidal';
  let roofHeight = parseMeters(tags['roof:height']) ?? (Number.isFinite(roofLevels) ? roofLevels * 2.8 : sloped ? 3 : 0);
  let height = parseMeters(tags.height);
  if (height === undefined) {
    if (Number.isFinite(levels)) height = levels * 3 + roofHeight;
    else {
      const b = tags.building ?? tags['building:part'] ?? 'yes';
      const def: Record<string, number> = {
        garage: 2.8, garages: 2.8, shed: 2.5, carport: 2.6, hut: 2.8, cabin: 3, roof: 4, kiosk: 3,
        house: 7, detached: 7, semidetached_house: 7, terrace: 8, bungalow: 4, farm: 7, barn: 8,
        residential: 9, apartments: 13, office: 14, commercial: 10, retail: 7, industrial: 8, warehouse: 9,
        school: 11, church: 16, chapel: 8, hospital: 16, train_station: 10, greenhouse: 3.5,
      };
      height = (def[b] ?? 6) + (sloped && def[b] === undefined ? roofHeight : 0);
    }
  }
  roofHeight = Math.min(roofHeight, height * 0.6);
  const minLevel = parseFloat(tags['building:min_level'] ?? '');
  const minHeight = parseMeters(tags.min_height) ?? (Number.isFinite(minLevel) ? minLevel * 3 : 0);
  return { height, minHeight, roofHeight };
}

function ccw(r: Ring): Ring {
  // Im x/z-System (z nach Süden) entspricht positive signedArea von oben gesehen dem Uhrzeigersinn.
  return signedArea(r) > 0 ? r.slice().reverse() : r;
}

/** Fassaden-Raster: ein Fensterfeld ist so breit (m) und so hoch wie ein Stockwerk. */
export const FACADE_MODULE = 3;
const FLOOR_HEIGHT = 3;

/** Gebäude ohne Fenster (Garagen, Schuppen, Scheunen, sehr niedrige Bauten). */
function plainBuilding(tags: Record<string, string>, height: number): boolean {
  const b = tags.building ?? tags['building:part'] ?? '';
  return /^(garage|garages|shed|carport|hut|barn|cowshed|stable|silo|storage_tank|transformer_tower|greenhouse|roof|ruins|bunker)$/.test(b) || height < 3.2;
}

/** Konvexe Hülle (monotone chain). */
export function convexHull(pts: Pt[]): Pt[] {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: Pt[] = [], hi: Pt[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

/** Kleinstes umschließendes Rechteck (an einer Hüllkante ausgerichtet). */
export function minAreaRect(ring: Ring): { rect: Ring; area: number } {
  const h = convexHull(ring);
  let best = { rect: ring, area: Infinity };
  for (let i = 0; i < h.length; i++) {
    const [x0, z0] = h[i], [x1, z1] = h[(i + 1) % h.length];
    const L = Math.hypot(x1 - x0, z1 - z0) || 1;
    const ux = (x1 - x0) / L, uz = (z1 - z0) / L;
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const [x, z] of h) {
      const a = x * ux + z * uz, b = -x * uz + z * ux;
      a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
    }
    const area = (a1 - a0) * (b1 - b0);
    if (area < best.area) {
      const P = (a: number, b: number): Pt => [a * ux - b * uz, a * uz + b * ux];
      best = { rect: [P(a0, b0), P(a1, b0), P(a1, b1), P(a0, b1)], area };
    }
  }
  return best;
}

/**
 * Dachform, wenn die Daten keine angeben (Annahme A11 in plan.md): kleine Wohngebäude mit
 * annähernd rechteckigem Grundriss bekommen ein Sattel- (80 %) oder Walmdach (20 %).
 */
export function guessRoof(tags: Record<string, string>, ring: Ring, height: number, r: number): { shape: 'gabled' | 'hipped'; rect: Ring } | null {
  if (tags['roof:shape']) return null;
  const b = tags.building ?? tags['building:part'] ?? 'yes';
  if (!/^(yes|house|detached|semidetached_house|terrace|residential|farm|farm_auxiliary|bungalow|church|chapel|school|barn|garage)$/.test(b)) return null;
  const area = Math.abs(signedArea(ring));
  if (area < 15 || area > (b === 'church' || b === 'barn' ? 1500 : 400) || height > 16) return null;
  const { rect, area: ra } = minAreaRect(ring);
  if (area / ra < 0.8) return null; // L-förmig o. ä.: Flachdach statt falscher Firstlinie
  return { shape: r < 0.2 ? 'hipped' : 'gabled', rect };
}

/** Dachfarbe aus dem Luftbild ablesen (leicht aufgehellt, Sättigung begrenzt). */
export type ColorSampler = (x: number, z: number) => THREE.Color | null;

export async function buildBuildings(list: AreaFeature[], hf: HeightField, radius: number, seed: number, roofColorAt?: ColorSampler, pace: Pace = NO_PACE, lod: LodBuilding[] = []) {
  // Herkunft (A-01): "known" = Angabe aus den Daten, "est" = geschätzt
  const size = tileSize(radius);
  const mk = () => ({ known: new Tiles(size), est: new Tiles(size) });
  const facadesV = [mk(), mk(), mk(), mk()]; // Wände mit Fensterraster – vier Fassadentypen (Textur)
  const plainB = mk(); // Wände ohne Fenster
  const plinthB = mk(); // Sockel
  const roofsB = mk(); // geneigte Dächer (Ziegeltextur)
  const flatB = mk(); // Flachdächer
  const rand = rng(seed ^ 0xb11d);
  const footprints: Polygon[] = [];
  /** Gebäude mit Fassade (Wohn-/Nutzbau) für Türen und Mülltonnen */
  const entrances: { ring: Ring; area: number; residential: boolean }[] = [];
  const up = V(0, 1, 0);
  // Bebauungsdichte je 100-m-Feld: In dichten Altstadt- und Blockrandvierteln stehen andere Häuser als am Stadtrand
  const cover = new Map<number, number>();
  for (const f of list) {
    const b = ringBounds(f.poly.outer), k = cellKey(Math.floor((b.minX + b.maxX) / 200), Math.floor((b.minZ + b.maxZ) / 200));
    cover.set(k, (cover.get(k) ?? 0) + Math.abs(signedArea(f.poly.outer)) - f.poly.holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0));
  }
  for (const l of lod) {
    const b = ringBounds(l.outline[0]?.outer ?? []), k = cellKey(Math.floor((b.minX + b.maxX) / 200), Math.floor((b.minZ + b.maxZ) / 200));
    cover.set(k, (cover.get(k) ?? 0) + l.outline.reduce((s, o) => s + Math.abs(signedArea(o.outer)) - o.holes.reduce((t, h) => t + Math.abs(signedArea(h)), 0), 0));
  }
  const dense = (x: number, z: number) => {
    let s = 0;
    for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) s += cover.get(cellKey(Math.floor(x / 100) + u, Math.floor(z / 100) + v)) ?? 0;
    return s / 90000;
  };
  for (let fi = 0; fi < list.length; fi++) {
    const p = pace.tick(fi / (list.length + lod.length));
    if (p) await p;
    const f = list[fi];
    const { outer } = f.poly;
    const bb = ringBounds(outer);
    const cx = (bb.minX + bb.maxX) / 2, cz = (bb.minZ + bb.maxZ) / 2;
    if (cx * cx + cz * cz > radius * radius) continue;
    if (f.tags.location === 'underground' || f.tags.layer?.startsWith('-')) continue;
    const outerR = ccw(outer);
    const holes = f.poly.holes.map((h) => (signedArea(h) > 0 ? h : h.slice().reverse()));
    let gMin = Infinity, gMax = -Infinity;
    for (const [x, z] of outerR) {
      const h = hf.height(x, z);
      gMin = Math.min(gMin, h);
      gMax = Math.max(gMax, h);
    }
    const est = estimateHeight(f.tags);
    const { height, minHeight } = est;
    let { roofHeight } = est;
    const isRoofOnly = f.tags.building === 'roof';
    let shape = f.tags['roof:shape'];
    let roofRing = outerR;
    const guess = holes.length === 0 && !isRoofOnly ? guessRoof(f.tags, outerR, height, rand()) : null;
    if (guess) {
      shape = guess.shape;
      roofRing = ccw(guess.rect);
      const L = (i: number) => Math.hypot(roofRing[(i + 1) % 4][0] - roofRing[i][0], roofRing[(i + 1) % 4][1] - roofRing[i][1]);
      const short = Math.min(L(0), L(1));
      // Dachneigung ~40°, höchstens 45 % der Gebäudehöhe
      roofHeight = Math.min(0.42 * short, height * 0.45);
    }
    // Verwinkelte Häuser und solche mit Innenhof: Dachflächen rundum nach innen geneigt, oben flach (Schätzung A16)
    const areaAll = Math.abs(signedArea(outerR));
    const kindOf = f.tags.building ?? f.tags['building:part'] ?? 'yes';
    const old = height >= 9 && height < 32 && minHeight === 0 && dense(cx, cz) > 0.28 && !/^(industrial|warehouse|office|hospital|train_station|supermarket|parking|hotel)$/.test(kindOf);
    const inset = !guess && !shape && !isRoofOnly && old && areaAll > 60 && areaAll < 6000 && rand() < 0.88 ? roofInset(outerR, holes) : null;
    if (inset) roofHeight = Math.min(inset.d * 0.95, height * 0.3);
    const base = isRoofOnly ? gMin + Math.max(minHeight, height - 0.5) : gMin + minHeight - (minHeight > 0 ? 0 : 1.0);
    // Ohne Höhenangabe: geschätztes Dach kommt auf die Wände (2 Geschosse, kleine Bauten 1)
    const tagged = !!(f.tags.height || f.tags['building:levels']);
    const wallH = guess && !tagged ? (Math.abs(signedArea(outerR)) > 70 ? 5.6 : 2.8) : height - roofHeight;
    const eave = Math.max(gMin + wallH, gMax + 2.2);
    // Fassadentyp: Wohnhäuser modern/klassisch, ~20 % Klinker; große Bauten eher modern
    const big = Math.abs(signedArea(outerR)) > 400 || height > 13;
    const vr = rand();
    const variant = old ? (vr < 0.82 ? 3 : 0) : vr < 0.2 && dense(cx, cz) < 0.18 ? 2 : big || vr < 0.6 ? 0 : 1;
    const floorH = variant === 3 ? 3.7 : FLOOR_HEIGHT;
    const wallCol = cssColor(f.tags['building:colour'], new THREE.Color(variant === 2 ? '#f4efe9' : (old ? WALL_OLD : WALL_COLORS)[Math.floor(rand() * (old ? WALL_OLD : WALL_COLORS).length)]));
    const sloped = !!inset || (roofHeight > 0 && (shape === 'gabled' || shape === 'hipped' || shape === 'pyramidal'));
    const sampled = !f.tags['roof:colour'] && roofColorAt ? roofColorAt(cx, cz) : null;
    const roofCol = sampled ?? cssColor(
      f.tags['roof:colour'],
      new THREE.Color((sloped ? ROOF_SLOPED : ROOF_FLAT)[Math.floor(rand() * (sloped ? ROOF_SLOPED.length : ROOF_FLAT.length))]),
    );
    if (!isRoofOnly && f.tags.building !== 'carport') footprints.push({ outer: outerR, holes });
    const heightKnown = !!(f.tags.height || f.tags['building:levels']);
    const roofKnown = !!f.tags['roof:shape'] || isRoofOnly;
    // Schlanke hohe Teile sind meist Kirch- und andere Türme: ohne Wohnungsfenster
    const plainB_ = plainBuilding(f.tags, height) || (height > 30 && areaAll < 200 && height > 3 * Math.sqrt(areaAll));
    const kk = heightKnown ? 'known' : 'est';
    const walls = (plainB_ ? plainB : facadesV[variant])[kk].at(cx, cz);
    const plinth = plinthB[kk].at(cx, cz);
    const cornice = plinthB[kk].at(cx, cz);
    const plinthCol = new THREE.Color(variant === 2 ? '#7a6f66' : '#8a8580').multiplyScalar(0.85 + rand() * 0.3);
    const areaM2 = Math.abs(signedArea(outerR));
    if (!plainB_ && areaM2 > 25 && f.tags['building:part'] === undefined)
      entrances.push({ ring: outerR, area: areaM2, residential: !/^(industrial|warehouse|commercial|retail|office|church|school|hospital|train_station)$/.test(f.tags.building ?? '') });
    const rk = roofKnown && heightKnown ? 'known' : 'est';
    const roofs = roofsB[rk].at(cx, cz);
    const flats = flatB[rk].at(cx, cz);
    const ground = gMin; // Fensterraster beginnt am tiefsten Geländepunkt

    const wallRing = (ring: Ring, top: number) => {
      for (let i = 0; i < ring.length; i++) {
        const [x0, z0] = ring[i];
        const [x1, z1] = ring[(i + 1) % ring.length];
        // Ganze Fensterfelder je Wandstück, damit an Ecken keine halben Fenster entstehen
        const n = Math.max(1, Math.round(Math.hypot(x1 - x0, z1 - z0) / FACADE_MODULE));
        // Raster leicht strecken, damit die Wand mit einem ganzen Stockwerk endet (keine halben Fenster an der Traufe)
        const span = (top - ground) / floorH, k = Math.max(1, Math.round(span)) / span;
        const vb = ((base - ground) / floorH) * k, vt = span * k;
        walls.quad(V(x0, base, z0), V(x1, base, z1), V(x1, top, z1), V(x0, top, z0), wallCol, [[0, vb], [n, vb], [n, vt], [0, vt]]);
        // Sockel: 4 cm vorstehend, bis 0,45 m über dem jeweiligen Gelände
        if (!plainB_) {
          const L = Math.hypot(x1 - x0, z1 - z0) || 1;
          let ox = (z1 - z0) / L * 0.04, oz = -(x1 - x0) / L * 0.04;
          if (pointInRing((x0 + x1) / 2 + ox * 5, (z0 + z1) / 2 + oz * 5, ring)) { ox = -ox; oz = -oz; }
          const t0 = hf.height(x0, z0) + 0.45, t1 = hf.height(x1, z1) + 0.45;
          plinth.quad(V(x0 + ox, base, z0 + oz), V(x1 + ox, base, z1 + oz), V(x1 + ox, t1, z1 + oz), V(x0 + ox, t0, z0 + oz), plinthCol);
          // Kranzgesims alter Häuser: 35 cm vorstehend unter der Traufe
          if (variant === 3) {
            const gx = ox * 8.75, gz = oz * 8.75, y = top + 0.05, h = 0.55;
            const p = V(x0 + gx, y, z0 + gz), q = V(x1 + gx, y, z1 + gz);
            cornice.quad(V(p.x, y - h, p.z), V(q.x, y - h, q.z), q, p, wallCol);
            cornice.tri(V(x0, y, z0), V(x1, y, z1), q, wallCol, up);
            cornice.tri(V(x0, y, z0), q, p, wallCol, up);
            cornice.quad(V(x0, y - h - 0.3, z0), V(x1, y - h - 0.3, z1), V(q.x, y - h, q.z), V(p.x, y - h, p.z), wallCol);
          }
        }
      }
    };
    if (isRoofOnly) {
      // Dach ohne Wände (Tankstellen, Unterstände): dünne Platte
      flatRoof(flats, outerR, holes, eave + 0.3, roofCol, up);
      flatRoof(flats, outerR.slice().reverse(), [], base, roofCol, V(0, -1, 0));
      continue;
    }
    wallRing(outerR, eave);
    for (const h of holes) wallRing(h, eave);

    if (inset) {
      const slope = Math.hypot(inset.d, roofHeight), yt = eave + roofHeight;
      for (const { from, to } of inset.rings)
        for (let i = 0; i < from.length; i++) {
          const j = (i + 1) % from.length, a = from[i], b = from[j], c = to[j], d = to[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          const u = (p: Pt) => ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / L;
          roofs.quad(V(a[0], eave, a[1]), V(b[0], eave, b[1]), V(c[0], yt, c[1]), V(d[0], yt, d[1]), roofCol, [[0, 0], [L, 0], [u(c), slope], [u(d), slope]]);
        }
      flatRoof(flats, inset.rings[0].to, inset.rings.slice(1).map((q) => q.to), yt, roofCol, up);
    } else if (sloped && roofRing.length === 4 && holes.length === 0 && shape !== 'pyramidal') {
      if (guess) flatRoof(flats, outerR, [], eave, roofCol, up); // deckt Abweichung Grundriss/Rechteck ab
      gableRoof(walls, roofs, roofRing, eave, roofHeight, shape === 'hipped', wallCol, roofCol, ground);
    } else if (sloped && holes.length === 0 && shape === 'pyramidal') {
      const top = V(cx, eave + roofHeight, cz);
      for (let i = 0; i < outerR.length; i++) {
        const [x0, z0] = outerR[i], [x1, z1] = outerR[(i + 1) % outerR.length];
        roofs.tri(V(x0, eave, z0), V(x1, eave, z1), top, roofCol);
      }
    } else {
      flatRoof(flats, outerR, holes, eave, roofCol, up);
    }
  }
  // Häuser aus dem amtlichen Stadtmodell: Höhe und Dachform vermessen, Fassade gestaltet
  const flatOnly = new THREE.Color();
  for (let i = 0; i < lod.length; i++) {
    const p = pace.tick((list.length + i) / (list.length + lod.length));
    if (p) await p;
    const l = lod[i];
    if (!l.outline.length) continue;
    const bb = ringBounds(l.outline[0].outer), cx = (bb.minX + bb.maxX) / 2, cz = (bb.minZ + bb.maxZ) / 2;
    if (cx * cx + cz * cz > radius * radius) continue;
    const kind = l.tags.building ?? 'yes', h = l.top - l.base, church = /^(church|cathedral|chapel|synagogue|mosque)$/.test(kind) && h > 33 && lodArea(l) < 4500; // sonst meist Kloster oder Palais mit Kapelle
    const old = !/^(industrial|warehouse|office|hospital|train_station|supermarket|parking|hotel)$/.test(kind) && dense(cx, cz) > 0.18 && h > 9;
    const vr = rand(), variant = old ? (vr < 0.85 ? 3 : 0) : vr < 0.6 ? 0 : 1, cols = old ? WALL_OLD : WALL_COLORS;
    const wall = cssColor(l.tags['building:colour'], new THREE.Color(church ? '#b9ad98' : cols[Math.floor(rand() * cols.length)]));
    const fallback = [new THREE.Color(ROOF_FLAT[Math.floor(rand() * ROOF_FLAT.length)]), new THREE.Color(ROOF_SLOPED[Math.floor(rand() * ROOF_SLOPED.length)])];
    const tagged = l.tags['roof:colour'] ? cssColor(l.tags['roof:colour'], flatOnly) : null, seen = roofColorAt?.(cx, cz) ?? null;
    buildLodHouse(l, {
      walls: facadesV[variant].known, plain: plainB.known, trim: plinthB.known, roofs: roofsB.known, flats: flatB.known, hf,
      wall, plinth: new THREE.Color('#8a8580').multiplyScalar(0.85 + rand() * 0.3), roof: (_x, _z, sloped) => tagged ?? seen ?? fallback[sloped ? 1 : 0],
      floor: variant === 3 ? 3.7 : FLOOR_HEIGHT, module: FACADE_MODULE, cornice: variant === 3, windows: !church && !plainBuilding(l.tags, h),
    });
    for (const o of l.outline) footprints.push(o);
    if (!church && lodArea(l) > 25 && h > 3.2) entrances.push({ ring: ccw(l.outline[0].outer), area: lodArea(l), residential: !/^(industrial|warehouse|commercial|retail|office|school|hospital|train_station)$/.test(kind) });
  }
  const pair = (p: { known: Tiles; est: Tiles }) => ({ known: p.known.build(), est: p.est.build() });
  return {
    walls: facadesV.map(pair), plainWalls: pair(plainB), plinths: pair(plinthB), roofs: pair(roofsB), flatRoofs: pair(flatB),
    footprints, entrances,
  };
}

function flatRoof(mb: MeshBuilder, outer: Ring, holes: Ring[], y: number, color: THREE.Color, n: THREE.Vector3) {
  const contour = outer.map(([x, z]) => new THREE.Vector2(x, z));
  const hs = holes.map((h) => h.map(([x, z]) => new THREE.Vector2(x, z)));
  const all = contour.concat(...hs);
  const tris = THREE.ShapeUtils.triangulateShape(contour, hs);
  for (const [a, b, c] of tris) {
    const pa = all[a], pb = all[b], pc = all[c];
    // Orientierung so wählen, dass die Fläche zur Normalen n zeigt
    const va = V(pa.x, y, pa.y), vb = V(pb.x, y, pb.y), vc = V(pc.x, y, pc.y);
    const geomN = new THREE.Vector3().subVectors(vc, vb).cross(new THREE.Vector3().subVectors(va, vb));
    if (geomN.dot(n) >= 0) mb.tri(va, vb, vc, color, n);
    else mb.tri(va, vc, vb, color, n);
  }
}

function gableRoof(
  walls: MeshBuilder, roofs: MeshBuilder, r: Ring, eave: number, rh: number, hipped: boolean,
  wallCol: THREE.Color, roofCol: THREE.Color, ground = eave,
) {
  // Längere Seite = Traufseite; First parallel dazu.
  const len = (i: number) => Math.hypot(r[(i + 1) % 4][0] - r[i][0], r[(i + 1) % 4][1] - r[i][1]);
  const s = len(0) + len(2) >= len(1) + len(3) ? 0 : 1;
  const A = r[s], B = r[(s + 1) % 4], C = r[(s + 2) % 4], D = r[(s + 3) % 4];
  const mid = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  let r1 = mid(D, A), r2 = mid(B, C); // Firstendpunkte über den Giebelseiten
  if (hipped) {
    const short = (len((s + 1) % 4) + len((s + 3) % 4)) / 4; // halbe Gebäudebreite
    const dx = r2[0] - r1[0], dz = r2[1] - r1[1];
    const L = Math.hypot(dx, dz);
    const k = Math.min(short / L, 0.45);
    r1 = [r1[0] + dx * k, r1[1] + dz * k];
    r2 = [r2[0] - dx * k, r2[1] - dz * k];
  }
  const yt = eave + rh;
  const P = (p: Pt, y: number) => V(p[0], y, p[1]);
  // Dachüberstand: Traufe 0,45 m nach außen und entsprechend tiefer, First an Giebeln ebenso verlängert
  const O = 0.45;
  const cxr = (A[0] + C[0]) / 2, czr = (A[1] + C[1]) / 2;
  const lx = (B[0] - A[0]) / len(s), lz = (B[1] - A[1]) / len(s); // entlang Traufe
  const half = Math.hypot(D[0] - A[0], D[1] - A[1]) / 2; // halbe Gebäudetiefe
  const drop = (O * rh) / Math.max(half, 0.5);
  const grow = (p: Pt): Pt => {
    const dx = p[0] - cxr, dz = p[1] - czr;
    const a = dx * lx + dz * lz, b = -dx * lz + dz * lx; // Längs-/Querkoordinate
    const a2 = a + Math.sign(a) * O, b2 = b + Math.sign(b) * O;
    return [cxr + a2 * lx - b2 * lz, czr + a2 * lz + b2 * lx];
  };
  const A2 = grow(A), B2 = grow(B), C2 = grow(C), D2 = grow(D);
  const ext = (p: Pt, dir: number): Pt => (hipped ? p : [p[0] + lx * O * dir, p[1] + lz * O * dir]);
  const R1 = ext(r1, -1), R2 = ext(r2, 1);
  const ye = eave - drop;
  // UV: u = Meter entlang der Traufe, v = Meter die Dachfläche hinauf (Ziegeltextur 1 m)
  const slope = Math.hypot(half + O, rh + drop);
  const uvOf = (p: Pt, y: number, origin: Pt): [number, number] => [
    (p[0] - origin[0]) * lx + (p[1] - origin[1]) * lz,
    ((y - ye) / (yt - ye)) * slope,
  ];
  const face = (a: Pt, b: Pt, c: Pt, d: Pt) =>
    roofs.quad(P(a, ye), P(b, ye), P(c, yt), P(d, yt), roofCol, [uvOf(a, ye, A2), uvOf(b, ye, A2), uvOf(c, yt, A2), uvOf(d, yt, A2)]);
  face(A2, B2, R2, R1);
  face(C2, D2, R1, R2);
  if (hipped) {
    roofs.tri(P(B2, ye), P(C2, ye), P(R2, yt), roofCol, undefined, [[0, 0], [half * 2, 0], [half, slope]]);
    roofs.tri(P(D2, ye), P(A2, ye), P(R1, yt), roofCol, undefined, [[0, 0], [half * 2, 0], [half, slope]]);
  } else {
    // Giebeldreiecke mit Fensterraster (u entlang der Giebelseite, v in Stockwerken)
    const gable = (p: Pt, q: Pt, top: Pt) => {
      const n = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / FACADE_MODULE));
      // Giebel fensterlos: v in den leeren Streifen der Textur oberhalb der Fenster (0,86–0,98) legen
      void ground;
      walls.tri(P(p, eave), P(q, eave), P(top, yt), wallCol, undefined, [[0, 0.86], [n, 0.86], [n / 2, 0.98]]);
    };
    gable(B, C, r2);
    gable(D, A, r1);
  }
}

// ---------------------------------------------------------------- Linien (Wege, Gewässer, Bahn)

interface LineStyle { width: number; color: string; lift: number }

export function roadStyle(t: Record<string, string>): LineStyle | null {
  if (t.tunnel && t.tunnel !== 'no') return null;
  if (t.highway) {
    const hw = t.highway;
    if (hw === 'proposed' || hw === 'abandoned' || hw === 'razed' || hw === 'elevator') return null;
    const widths: Record<string, number> = {
      motorway: 11, trunk: 9, primary: 7.5, secondary: 7, tertiary: 6, unclassified: 5, residential: 5,
      living_street: 4.5, service: 3.5, motorway_link: 5, trunk_link: 5, primary_link: 5, secondary_link: 5,
      tertiary_link: 4.5, pedestrian: 5, track: 2.8, footway: 1.8, path: 1.2, cycleway: 2, bridleway: 2,
      steps: 1.8, construction: 5, platform: 3, corridor: 2, raceway: 8, busway: 6,
    };
    const unpaved = /^(unpaved|gravel|fine_gravel|dirt|earth|ground|grass|mud|sand|compacted|wood|woodchips|pebblestone)$/.test(t.surface ?? '');
    const natural = hw === 'track' || hw === 'path' || hw === 'bridleway';
    const paved = /^(asphalt|paved|concrete|paving_stones|sett|cobblestone|concrete:plates)$/.test(t.surface ?? '');
    const color = unpaved || (natural && !paved) ? (t.surface === 'grass' ? '#6f8f45' : '#a08a66') : hw === 'footway' || hw === 'pedestrian' || hw === 'steps' ? '#9b968c' : '#55575a';
    const lift = hw === 'footway' || hw === 'path' || hw === 'cycleway' || hw === 'steps' ? 0.14 : natural ? 0.12 : 0.1;
    return { width: parseMeters(t.width) ?? widths[hw] ?? 3, color, lift };
  }
  if (t.railway) return { width: 3.2, color: '#6d635a', lift: 0.16 };
  if (t.waterway) {
    const w: Record<string, number> = { river: 12, canal: 10, stream: 2, ditch: 1.2, drain: 1.2 };
    return { width: parseMeters(t.width) ?? w[t.waterway] ?? 2, color: '#3c6f9c', lift: 0.08 };
  }
  return null;
}

/** Band entlang einer Linie, an das Gelände angeschmiegt. */
function ribbon(tiles: Tiles, line: Pt[], hf: HeightField, width: number, lift: number, color: THREE.Color, radius: number, capped: Set<string>) {
  const pts = densify(line, Math.max(6, hf.step * 1.5));
  const half = width / 2;
  const left: Pt[] = [], right: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1];
    const L = Math.hypot(dx, dz) || 1;
    dx /= L; dz /= L;
    left.push([p[0] - dz * half, p[1] + dx * half]);
    right.push([p[0] + dz * half, p[1] - dx * half]);
  }
  const r2 = (radius + 2) ** 2;
  for (let i = 0; i < pts.length - 1; i++) {
    const m = pts[i];
    if (m[0] * m[0] + m[1] * m[1] > r2) continue;
    const q = [left[i], right[i], right[i + 1], left[i + 1]], mb = tiles.at(m[0], m[1]);
    const turn = q.map((a, k) => { const b = q[(k + 1) % 4], c = q[(k + 2) % 4]; return Math.sign((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])); });
    if (Math.abs(turn[0] + turn[1] + turn[2] + turn[3]) === 4) drape(q, hf, lift, color, mb);
    else { // in engen Kurven nicht konvex: zwei Dreiecke
      drape([q[0], q[1], q[2]], hf, lift, color, mb);
      drape([q[0], q[2], q[3]], hf, lift, color, mb);
    }
  }
  // Runde Enden schließen die Keile, wo Straßenstücke im Winkel aufeinandertreffen
  if (width < 3) return;
  for (const [x, z] of [pts[0], pts[pts.length - 1]]) {
    // eine je Knoten genügt; die breiteste Straße kommt zuerst
    const key = Math.round(x) + ',' + Math.round(z);
    if (x * x + z * z > r2 || capped.has(key)) continue;
    capped.add(key);
    drape(Array.from({ length: 8 }, (_, k): Pt => [x + Math.cos((k / 4) * Math.PI) * half, z + Math.sin((k / 4) * Math.PI) * half]), hf, lift, color, tiles.at(x, z));
  }
}

export async function buildLines(lines: LineFeature[], decks: Deck[], hf: HeightField, surface: Surface, radius: number, pace: Pace = NO_PACE) {
  const tiles = new Tiles(tileSize(radius)), body = new Tiles(tileSize(radius));
  buildDecks(decks, hf, surface, tiles, body, radius);
  // Breite zuerst, damit schmale Wege bei gleichem Abstand nicht verdeckt werden (lift regelt den Rest)
  const items = lines
    .map((l) => ({ l, s: roadStyle(l.tags) }))
    .filter((x): x is { l: LineFeature; s: LineStyle } => !!x.s)
    .sort((a, b) => b.s.width - a.s.width);
  const segs: RoadSeg[] = [], capped = new Set<string>();
  let done = 0;
  for (const { l, s } of items) {
    const p = pace.tick(done++ / items.length);
    if (p) await p;
    ribbon(tiles, l.line, hf, s.width, s.lift, new THREE.Color(s.color), radius, capped);
    if (l.tags.highway || l.tags.railway || l.tags.waterway)
      for (let i = 0; i < l.line.length - 1; i++) segs.push({ a: l.line[i], b: l.line[i + 1], half: s.width / 2, kind: l.tags.highway ?? (l.tags.railway ? 'rail' : 'water'), src: l });
  }
  // Brücken und Rampen zählen als Straße (Bäume und Autos halten Abstand)
  for (const d of decks) for (let i = 1; i < d.line.length; i++) segs.push({ a: d.line[i - 1], b: d.line[i], half: d.half, kind: 'bridge' });
  return { geometry: tiles.build(), body: body.build(), segments: segs };
}

// ---------------------------------------------------------------- Barrieren (Hecke, Mauer, Zaun)

export async function buildBarriers(lines: LineFeature[], hf: HeightField, radius: number, pace: Pace = NO_PACE) {
  const tiles = new Tiles(tileSize(radius));
  const styles: Record<string, { h: number; w: number; c: string }> = {
    hedge: { h: 1.6, w: 0.9, c: '#3d5e2c' },
    wall: { h: 1.8, w: 0.3, c: '#a8a39a' },
    city_wall: { h: 6, w: 1.5, c: '#9a8f80' },
    retaining_wall: { h: 1.2, w: 0.4, c: '#8f8a80' },
    fence: { h: 1.2, w: 0.06, c: '#7a6a55' },
  };
  const r2 = radius * radius;
  let done = 0;
  for (const l of lines) {
    done++;
    const st = styles[l.tags.barrier ?? ''];
    if (!st) continue;
    const p = pace.tick(done / lines.length);
    if (p) await p;
    const h = parseMeters(l.tags.height) ?? st.h;
    const col = new THREE.Color(st.c);
    const pts = densify(l.line, 3);
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
      if (x0 * x0 + z0 * z0 > r2) continue;
      let dx = x1 - x0, dz = z1 - z0;
      const L = Math.hypot(dx, dz) || 1;
      dx /= L; dz /= L;
      const mb = tiles.at(x0, z0);
      const nx = -dz * st.w / 2, nz = dx * st.w / 2;
      const g0 = hf.height(x0, z0), g1 = hf.height(x1, z1);
      const a = V(x0 + nx, g0 - 0.3, z0 + nz), b = V(x1 + nx, g1 - 0.3, z1 + nz);
      const c = V(x1 - nx, g1 - 0.3, z1 - nz), d = V(x0 - nx, g0 - 0.3, z0 - nz);
      const at = V(a.x, g0 + h, a.z), bt = V(b.x, g1 + h, b.z), ct = V(c.x, g1 + h, c.z), dt = V(d.x, g0 + h, d.z);
      mb.quad(a, b, bt, at, col);
      mb.quad(c, d, dt, ct, col);
      mb.quad(at, bt, ct, dt, col);
      mb.quad(b, c, ct, bt, col);
      mb.quad(d, a, at, dt, col);
    }
  }
  return tiles.build();
}

// ---------------------------------------------------------------- Flächen: Wasser + Bodenbemalung

export function isWater(t: Record<string, string>): boolean {
  return t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin';
}

/** Gelände unter Wasserflächen absenken, damit Seen eben sind. Gibt die Wasserspiegel zurück. */
export function carveWater(areas: AreaFeature[], hf: HeightField): { f: AreaFeature; level: number }[] {
  const out: { f: AreaFeature; level: number }[] = [];
  for (const f of areas) {
    if (!isWater(f.tags)) continue;
    const hs = f.poly.outer.map(([x, z]) => hf.height(x, z)).sort((a, b) => a - b);
    if (!hs.length) continue;
    const level = hs[Math.floor(hs.length * 0.1)];
    const bb = ringBounds(f.poly.outer);
    const i0 = Math.max(0, Math.floor((bb.minX + hf.half) / hf.step)), i1 = Math.min(hf.n - 1, Math.ceil((bb.maxX + hf.half) / hf.step));
    const j0 = Math.max(0, Math.floor((bb.minZ + hf.half) / hf.step)), j1 = Math.min(hf.n - 1, Math.ceil((bb.maxZ + hf.half) / hf.step));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const x = -hf.half + i * hf.step, z = -hf.half + j * hf.step;
        if (pointInPolygon(x, z, f.poly)) hf.h[j * hf.n + i] = Math.min(hf.h[j * hf.n + i], level - 0.6);
      }
    out.push({ f, level });
  }
  return out;
}

export function buildWater(waters: { f: AreaFeature; level: number }[]) {
  const mb = new MeshBuilder();
  const col = new THREE.Color('#3f74a3');
  for (const { f, level } of waters) flatRoof(mb, ccw(f.poly.outer), f.poly.holes, level, col, V(0, 1, 0));
  return mb.empty ? null : mb.build();
}

export function groundColor(t: Record<string, string>): string | null {
  if (isWater(t)) return '#3a6ea5';
  if (t.landuse === 'forest' || t.natural === 'wood') return '#35552c';
  if (t.natural === 'scrub' || t.natural === 'heath') return '#5f7440';
  if (t.natural === 'wetland') return '#5d7a5a';
  if (t.natural === 'sand' || t.natural === 'beach') return '#d8c890';
  if (t.natural === 'bare_rock' || t.natural === 'scree') return '#8f8a82';
  if (t.landuse === 'farmland') return '#a99a62';
  if (t.landuse === 'vineyard' || t.landuse === 'orchard') return '#7c8a4a';
  if (/^(grass|meadow|village_green|recreation_ground|cemetery|allotments)$/.test(t.landuse ?? '') || t.natural === 'grassland') return '#6c9a48';
  if (t.leisure === 'park' || t.leisure === 'garden' || t.leisure === 'playground') return '#6fa04c';
  if (t.leisure === 'pitch') return '#5f9a45';
  if (t.amenity === 'parking' || t.highway) return '#77787a';
  if (/^(residential|commercial|retail)$/.test(t.landuse ?? '')) return '#8e917f';
  if (t.landuse === 'industrial') return '#8a8580';
  return null;
}

/** Grundbemalung der Bodentextur aus OSM-Flächen (Untergrund, falls Kartenkacheln fehlen). */
export function paintGround(ctx: CanvasRenderingContext2D, size: number, half: number, areas: AreaFeature[]) {
  ctx.fillStyle = '#7a8f55';
  ctx.fillRect(0, 0, size, size);
  const s = size / (2 * half);
  const order = (t: Record<string, string>) => (t.landuse ? 0 : t.leisure ? 1 : 2);
  const sorted = areas.slice().sort((a, b) => order(a.tags) - order(b.tags));
  for (const a of sorted) {
    const c = groundColor(a.tags);
    if (!c) continue;
    ctx.fillStyle = c;
    ctx.beginPath();
    for (const r of [a.poly.outer, ...a.poly.holes]) {
      r.forEach(([x, z], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, (x + half) * s, (z + half) * s));
      ctx.closePath();
    }
    ctx.fill('evenodd');
  }
}

// ---------------------------------------------------------------- Inselrand

/** Rand und Unterseite der schwebenden Insel: Grasnarbe, Erde, nach unten zulaufender Fels. */
export function buildRim(hf: HeightField, radius: number, seed: number): THREE.BufferGeometry {
  const n = 128, mb = new MeshBuilder(), rand = rng(seed ^ 0x71a5);
  const edge = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2, x = Math.cos(a) * radius, z = Math.sin(a) * radius;
    return V(x, hf.height(x, z), z);
  });
  const low = Math.min(...edge.map((p) => p.y));
  // je Ring: Anteil des Radius, Tiefe unter dem tiefsten Randpunkt (Anteil des Radius), Farbe
  const steps: [number, number, string][] = [[0.995, 0.035, '#7a5a3a'], [0.93, 0.1, '#6b4f38'], [0.76, 0.19, '#5d4a3c'], [0.48, 0.28, '#50443e'], [0.18, 0.36, '#463d3c']];
  let prev = edge;
  const col = new THREE.Color();
  for (const [f, depth, c] of steps) {
    const ring = edge.map((p) => {
      const k = f * (1 + (rand() - 0.5) * 0.06);
      return V(p.x * k, low - radius * depth * (0.8 + rand() * 0.4), p.z * k);
    });
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      mb.quad(prev[i], prev[j], ring[j], ring[i], col.set(c).multiplyScalar(0.85 + rand() * 0.3));
    }
    prev = ring;
  }
  const tip = V(0, low - radius * 0.42, 0);
  for (let i = 0; i < n; i++) mb.tri(prev[i], prev[(i + 1) % n], tip, col.set('#3d3638'));
  return mb.build();
}

// ---------------------------------------------------------------- Bäume

export interface RoadSeg { a: Pt; b: Pt; half: number; /** highway/railway/waterway-Wert */ kind?: string; src?: LineFeature }

class SegGrid {
  cell = 12;
  map = new Map<number, RoadSeg[]>();
  add(s: RoadSeg) {
    const x0 = Math.floor((Math.min(s.a[0], s.b[0]) - s.half) / this.cell), x1 = Math.floor((Math.max(s.a[0], s.b[0]) + s.half) / this.cell);
    const z0 = Math.floor((Math.min(s.a[1], s.b[1]) - s.half) / this.cell), z1 = Math.floor((Math.max(s.a[1], s.b[1]) + s.half) / this.cell);
    if ((x1 - x0) * (z1 - z0) > 400) return;
    for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
      const k = cellKey(i, j);
      let l = this.map.get(k);
      if (!l) this.map.set(k, (l = []));
      l.push(s);
    }
  }
  near(x: number, z: number, margin: number): boolean {
    const l = this.map.get(cellKey(Math.floor(x / this.cell), Math.floor(z / this.cell)));
    if (!l) return false;
    for (const s of l) {
      const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1];
      const L2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / L2));
      const px = s.a[0] + t * dx - x, pz = s.a[1] + t * dz - z;
      if (px * px + pz * pz < (s.half + margin) ** 2) return true;
    }
    return false;
  }
}

export interface TreeInstance { x: number; z: number; h: number; conifer: boolean; bush?: boolean; /** Standort geschätzt (A-01) */ est?: boolean }

export async function placeTrees(osm: OsmData, radius: number, segments: RoadSeg[], houses: PolyIndex, seed: number, pace: Pace = NO_PACE, maxTrees = 25000): Promise<TreeInstance[]> {
  const rand = rng(seed ^ 0x7ee5);
  const grid = new SegGrid();
  for (const s of segments) grid.add(s);
  const r2 = radius * radius;
  const ok = (x: number, z: number) => x * x + z * z <= r2 && !grid.near(x, z, 0.8) && !houses.hit(x, z);
  const trees: TreeInstance[] = [];
  const kind = (t: Record<string, string>) =>
    t.leaf_type === 'needleleaved' ? true : t.leaf_type === 'broadleaved' ? false : rand() < 0.5; // Annahme: ohne Angabe Mischwald

  // Flächen: Wald (dicht), Obstwiese (Raster), Gebüsch (Büsche)
  type Job = { f: AreaFeature; spacing: number; bush: boolean; orchard: boolean };
  const jobs: Job[] = [];
  for (const f of osm.areas) {
    const t = f.tags;
    if (t.landuse === 'forest' || t.natural === 'wood') jobs.push({ f, spacing: 5.5, bush: false, orchard: false });
    else if (t.landuse === 'orchard') jobs.push({ f, spacing: 8, bush: false, orchard: true });
    else if (t.natural === 'scrub') jobs.push({ f, spacing: 4, bush: true, orchard: false });
  }
  // Erwartete Anzahl abschätzen und Dichte notfalls senken
  let expected = 0;
  for (const j of jobs) {
    const b = ringBounds(j.f.poly.outer);
    const w = Math.min(b.maxX, radius) - Math.max(b.minX, -radius), h = Math.min(b.maxZ, radius) - Math.max(b.minZ, -radius);
    if (w > 0 && h > 0) expected += Math.min(w * h, Math.abs(signedArea(j.f.poly.outer))) / (j.spacing * j.spacing);
  }
  const budget = maxTrees - osm.points.length;
  const scale = expected > budget ? Math.sqrt(expected / Math.max(budget, 1)) : 1;

  for (const j of jobs) {
    const b = ringBounds(j.f.poly.outer);
    const sp = j.spacing * scale;
    const x0 = Math.max(b.minX, -radius), x1 = Math.min(b.maxX, radius), z0 = Math.max(b.minZ, -radius), z1 = Math.min(b.maxZ, radius);
    for (let z = z0; z < z1; z += sp) {
      const p = pace.tick(jobs.indexOf(j) / jobs.length);
      if (p) await p;
      for (let x = x0; x < x1; x += sp) {
        // Raster mit Zufallsversatz (Wald) bzw. fast regelmäßig (Obstwiese)
        const jit = j.orchard ? 0.1 : 0.9;
        const px = x + (rand() - 0.5) * sp * jit, pz = z + (rand() - 0.5) * sp * jit;
        if (!pointInPolygon(px, pz, j.f.poly) || !ok(px, pz)) continue;
        if (j.bush) trees.push({ x: px, z: pz, h: 1 + rand() * 2.5, conifer: false, bush: true, est: true });
        else if (j.orchard) trees.push({ x: px, z: pz, h: 4 + rand() * 3, conifer: false, est: true });
        else {
          const conifer = kind(j.f.tags);
          trees.push({ x: px, z: pz, h: conifer ? 15 + rand() * 15 : 12 + rand() * 14, conifer, est: true });
        }
      }
    }
  }
  // Baumreihen
  for (const l of osm.lines) {
    if (l.tags.natural !== 'tree_row') continue;
    for (const [x, z] of densify(l.line, 7)) if (ok(x, z)) trees.push({ x, z, h: parseMeters(l.tags.height) ?? 8 + rand() * 8, conifer: l.tags.leaf_type === 'needleleaved', est: true });
  }
  // Einzelbäume (nicht gegen Wege prüfen: OSM-Position gilt)
  for (const p of osm.points) {
    const [x, z] = p.p;
    if (x * x + z * z > r2 || p.tags.natural !== 'tree') continue;
    trees.push({ x, z, h: parseMeters(p.tags.height) ?? 8 + rand() * 7, conifer: p.tags.leaf_type === 'needleleaved' });
  }
  return trees.slice(0, maxTrees);
}

/** Bäume feldweise, damit nur gezeichnet wird, was im Blick liegt; ferne Kronen großer Welten vereinfacht und ohne Stamm. */
export function buildTrees(trees: TreeInstance[], hf: HeightField, seed: number, radius: number, near: Near): THREE.Object3D {
  const size = radius <= SMALL_WORLD ? 1e6 : 250;
  const fields = new Map<number, TreeInstance[]>();
  for (const t of trees) {
    const k = cellKey(Math.floor(t.x / size + 0.5), Math.floor(t.z / size + 0.5)), l = fields.get(k);
    if (l) l.push(t); else fields.set(k, [t]);
  }
  const shape = {
    trunk: new THREE.CylinderGeometry(0.12, 0.2, 1, 5).translate(0, 0.5, 0),
    cone: new THREE.ConeGeometry(0.5, 1, 7).translate(0, 0.5, 0),
    blob: new THREE.IcosahedronGeometry(0.5, 1).translate(0, 0.5, 0),
    farBlob: new THREE.IcosahedronGeometry(0.5, 0).translate(0, 0.5, 0),
    trunkMat: new THREE.MeshLambertMaterial({ color: '#5a4030' }),
    crownMat: new THREE.MeshLambertMaterial({ color: '#ffffff' }), // Farbe je Instanz
  };
  const all = new THREE.Group();
  let i = 0;
  for (const l of fields.values()) all.add(treeField(l, hf, seed + i++, shape, near));
  return all;
}

type TreeShape = Record<'trunk' | 'cone' | 'blob' | 'farBlob', THREE.BufferGeometry> & Record<'trunkMat' | 'crownMat', THREE.Material>;
function treeField(trees: TreeInstance[], hf: HeightField, seed: number, shape: TreeShape, near: Near): THREE.Object3D {
  const group = new THREE.Group();
  const rand = rng(seed ^ 0x51ab);
  const conifers = trees.filter((t) => t.conifer);
  const leafy = trees.filter((t) => !t.conifer);
  const trunks = new THREE.InstancedMesh(shape.trunk, shape.trunkMat, trees.length);
  const cones = new THREE.InstancedMesh(shape.cone, shape.crownMat, Math.max(conifers.length, 1));
  const blobs = new THREE.InstancedMesh(shape.blob, shape.crownMat, Math.max(leafy.length, 1));
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const c = new THREE.Color(), up = V(0, 1, 0);
  let ti = 0, ci = 0, bi = 0;
  for (const t of trees) {
    const g = hf.height(t.x, t.z);
    q.setFromAxisAngle(up, rand() * Math.PI * 2);
    if (t.bush) {
      p.set(t.x, g - 0.2, t.z);
      s.set(t.h * 1.3, t.h, t.h * 1.3);
      blobs.setMatrixAt(bi, m.compose(p, q, s));
      blobs.setColorAt(bi++, c.setHSL(0.25 + rand() * 0.05, 0.35, 0.22 + rand() * 0.08));
      continue;
    }
    const trunkH = t.conifer ? t.h * 0.25 : t.h * 0.4;
    p.set(t.x, g - 0.1, t.z);
    s.set(t.h / 12, trunkH + 0.2, t.h / 12);
    trunks.setMatrixAt(ti++, m.compose(p, q, s));
    if (t.conifer) {
      p.set(t.x, g + trunkH * 0.6, t.z);
      const w = t.h * (0.32 + rand() * 0.1);
      s.set(w, t.h - trunkH * 0.6, w);
      cones.setMatrixAt(ci, m.compose(p, q, s));
      cones.setColorAt(ci++, c.setHSL(0.33 + rand() * 0.04, 0.4, 0.16 + rand() * 0.06));
    } else {
      const w = t.h * (0.55 + rand() * 0.2);
      p.set(t.x, g + trunkH * 0.75, t.z);
      s.set(w, t.h - trunkH * 0.75, w);
      blobs.setMatrixAt(bi, m.compose(p, q, s));
      blobs.setColorAt(bi++, c.setHSL(0.24 + rand() * 0.06, 0.42, 0.22 + rand() * 0.1));
    }
  }
  trunks.count = ti;
  cones.count = ci;
  blobs.count = bi;
  for (const im of [trunks, cones, blobs]) {
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    im.castShadow = false;
    if (im.count > 0) group.add(im);
  }
  const s0 = (bi ? blobs : ci ? cones : trunks).boundingSphere;
  if (s0) near.swap(s0, (close) => { trunks.visible = close; blobs.geometry = close ? shape.blob : shape.farBlob; });
  return group;
}
