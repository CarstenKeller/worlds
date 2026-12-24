import * as THREE from 'three';
import { LocalFrame, LatLon, chooseZoom, tileXToLon, tileYToLat } from './geo';
import { HeightField, buildHeightField, loadElevation } from './terrain';
import { OsmData, fetchOsm, parseOsm } from './osm';
import { loadVectorOsm } from './vectortiles';
import { Grass, buildCarsAndLamps, buildDoorsAndBins } from './details';
import { FACADE_GLASS, addDetail, createLayers, detailTexture, facadeTextures, grassTexture, layeredMap, makeRoofSampler, roofTexture } from './materials';
import { PlaceKind, createLabels } from './labels';
import { ImagerySource, loadImage, pool, tileUrl } from './sources';
import {
  buildBarriers, buildBuildings, buildLines, buildRim, buildTrees, buildWater, carveWater, paintGround, placeTrees,
} from './builders';
import { Surface, planDecks } from './decks';
import { loadLod2, mergeLod2 } from './lod2';
import { Near } from './near';
import { createPace } from './pace';
import { PolyIndex, Polygon, cellKey, pointInPolygon, ringBounds, seedFrom } from './util';

export type ViewMode = 'fantasy' | 'real';

export interface WorldOptions {
  center: LatLon;
  radius: number;
  imagery: ImagerySource;
  customUrl?: string;
  maxTextureSize: number;
}

export interface WorldStats {
  buildings: number;
  trees: number;
  /** davon aus einem amtlichen Stadtmodell */
  lod2: number;
  cars: number;
  lamps: number;
  lines: number;
  elevationZoom: number;
  imageryZoom: number | null;
  failedImageryTiles: number;
  failedElevationTiles: number;
  osmError: string | null;
  osmSource: 'overpass' | 'openfreemap' | null;
  minHeight: number;
  maxHeight: number;
}

export interface World {
  group: THREE.Group;
  heightField: HeightField;
  /** Begehbare Höhe samt Brücken; from = Höhe der Füße (darunter bleibt man unter der Brücke) */
  surface(x: number, z: number, from?: number): number;
  footprints: Polygon[];
  /** Baumstämme für die Kollision */
  trunks: { x: number; z: number; r: number }[];
  /** Hindernisse der Fantasie-Ebene (Autos, Laternen, Tonnen) – nur in Ansicht Fantasie */
  fantasyPosts: { x: number; z: number; r: number }[];
  /** Ansicht umschalten (A-01): "fantasy" = alles, "real" = ohne Erfundenes, Schätzungen orange */
  setMode(mode: ViewMode): void;
  /** 0 = Tag, 1 = Nacht: Fenster und Laternen (Fantasie) */
  setNight(k: number): void;
  /** Was an dieser Stelle ist: Name aus den Daten, sonst die Art der Fläche */
  labelAt(x: number, z: number): { name?: string; kind: PlaceKind };
  radius: number;
  /** Pro Bild aufrufen: nachführen, was der Kamera folgt (Gras) */
  update(x: number, z: number): void;
  /** Blick auf die ganze Insel: Kleinteile großer Welten ausblenden */
  overview(): void;
  /** Bodentextur (Draufsicht) für die Minikarte; deckt [-half, half]² ab */
  groundCanvas: HTMLCanvasElement;
  half: number;
  stats: WorldStats;
  dispose(): void;
}

export interface LoadState {
  elevation: [number, number]; // geladen, gesamt
  imagery: [number, number];
  osmHost: string | null; // gerade angefragter Overpass-Server
  osmDone: boolean; // Overpass fertig (Erfolg oder aufgegeben)
  vt: 'loading' | 'ok' | 'error'; // OpenFreeMap-Vektorkacheln
  building: boolean;
  built: number; // Anteil des Aufbaus, 0…1
}
export type Progress = (s: LoadState) => void;

/** Lädt alle Daten und baut die Szene. Schritte: Gelände, OSM, Bildkacheln, Aufbau. */
export async function createWorld(o: WorldOptions, progress: Progress, signal?: AbortSignal): Promise<World> {
  const frame = new LocalFrame(o.center);
  const half = o.radius + 10;
  const seed = seedFrom(o.center.lat, o.center.lon);

  // Alle drei Quellen gleichzeitig laden; Fortschritt je Quelle melden
  const st: LoadState = { elevation: [0, 1], imagery: [0, 1], osmHost: null, osmDone: false, vt: 'loading', building: false, built: 0 };
  const report = () => progress({ ...st });
  report();
  const elevP = loadElevation(frame, half, (d, t) => { st.elevation = [d, t]; report(); }, signal);
  const osmP = loadOsmData(frame, o, st, report, signal);
  const texP = loadImageryCanvas(frame, half, o, (d, t) => { st.imagery = [d, t]; report(); }, signal);
  const lodP = loadLod2(o.center, frame, half, signal);
  const [elev, osmRes, tex, lodAll] = await Promise.all([elevP, osmP, texP, lodP]);
  const osm = osmRes.data;
  const osmError = osmRes.error;
  const hf = buildHeightField(frame, half, elev.sample);
  const raw = new HeightField(hf.n, hf.half, hf.h.slice());
  // Gelände unter Seen ebnen, bevor Mesh und alles Andere darauf aufbauen
  const waters = carveWater(osm.areas, hf);
  // Bodenfarben aus OSM unter die Kacheln legen (füllt Lücken fehlender Kacheln)
  // Dachfarben aus dem Luftbild, bevor die Bodenfarben die Lücken füllen
  const roofColorAt = tex.zoom !== null ? makeRoofSampler(tex.canvas, half) : undefined;
  const gctx = tex.canvas.getContext('2d')!;
  gctx.globalCompositeOperation = 'destination-over';
  paintGround(gctx, tex.canvas.width, half, osm.areas);
  gctx.globalCompositeOperation = 'source-over';
  st.building = true;
  report();
  const pace = createPace((k) => { st.built = k; report(); }, signal);
  const near = new Near(o.radius);

  await nextFrame();
  const group = new THREE.Group();
  const { decks, rest } = planDecks(osm.lines, raw, hf);
  const surface = new Surface(hf, decks);
  const texture = new THREE.CanvasTexture(tex.canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  const detail = detailTexture();
  const terrainMat = new THREE.MeshLambertMaterial({ map: texture });
  const layers = createLayers(o.radius);
  addDetail(terrainMat, detail, 0.35, 0.45, 70, false, layers, 0.13);
  for (const g of hf.buildTiles(o.radius, o.radius > 400 ? 5 : 1)) {
    const terrain = new THREE.Mesh(g, terrainMat);
    terrain.receiveShadow = true;
    terrain.name = 'terrain';
    group.add(terrain);
  }
  // Unterseite der Insel: sicher erfunden, aber Rahmen der Darstellung und deshalb in beiden Ansichten da
  group.add(new THREE.Mesh(buildRim(hf, o.radius, seed), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })));

  const mat = (opts: THREE.MeshLambertMaterialParameters = {}) =>
    new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, ...opts });

  // Gebäude: Umrisse überspringen, wenn sie in building:part-Teile zerlegt sind
  const parts = osm.buildings.filter((b) => b.tags['building:part'] && !b.tags.building);
  const CELL = 40, partCenters = new Map<number, [number, number][]>();
  for (const p of parts) {
    const b = ringBounds(p.poly.outer), x = (b.minX + b.maxX) / 2, z = (b.minZ + b.maxZ) / 2;
    const k = cellKey(Math.floor(x / CELL), Math.floor(z / CELL)), l = partCenters.get(k);
    if (l) l.push([x, z]); else partCenters.set(k, [[x, z]]);
  }
  const hasParts = (poly: Polygon) => {
    const b = ringBounds(poly.outer);
    for (let i = Math.floor(b.minX / CELL); i <= Math.floor(b.maxX / CELL); i++)
      for (let j = Math.floor(b.minZ / CELL); j <= Math.floor(b.maxZ / CELL); j++)
        if (partCenters.get(cellKey(i, j))?.some(([x, z]) => pointInPolygon(x, z, poly))) return true;
    return false;
  };
  // Gotteshäuser aus den Ortspunkten der Vektorkacheln an ihr Gebäude heften
  if (osm.churches) {
    const idx = new PolyIndex(osm.buildings.map((b) => b.poly)), at = new Set(osm.churches.map(([x, z]) => idx.at(x, z)));
    for (const b of osm.buildings) if (b.tags.building === 'yes' && at.has(b.poly)) b.tags = { ...b.tags, building: 'church' };
  }
  // Amtliches Stadtmodell geht vor, wo es Häuser kennt (ohne OSM-Daten gilt es allein)
  const merged = lodAll?.length ? (osm.buildings.length ? mergeLod2(lodAll, osm.buildings) : { lod: lodAll, rest: [] }) : { lod: [], rest: osm.buildings };
  const buildingsToDraw = merged.rest.filter((b) => b.tags['building:part'] || !hasParts(b.poly));
  await pace.stage(0.02, 0.4);
  const b = await buildBuildings(buildingsToDraw, hf, o.radius, seed, roofColorAt, pace, merged.lod);
  // Kollision: Gesamtumrisse (auch die zerlegten)
  const footprints = b.footprints;
  const houses = new PolyIndex(footprints);
  const solid = (g: THREE.BufferGeometry, m: THREE.Material) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  // Ebenen (A-01): geschätzte Teile merken (Ansicht "Echt" färbt sie), Fantasie-Materialien merken
  const estMats: THREE.MeshLambertMaterial[] = [];
  const facadeTex = facadeTextures();
  const tiles = roofTexture();
  const add = (list: THREE.BufferGeometry[], est: boolean, tex?: THREE.Texture, glass?: [number, number, number, number]) => {
    if (!list.length) return [];
    const m = mat(tex ? { map: tex } : {});
    if (est) estMats.push(m);
    if (tex) layeredMap(m, layers, glass); // Texturen gelten als Fantasie (A-01)
    return list.map((g) => solid(g, m));
  };
  b.walls.forEach((w, i) => { add(w.known, false, facadeTex[i], FACADE_GLASS[i]); add(w.est, true, facadeTex[i], FACADE_GLASS[i]); });
  add(b.plainWalls.known, false);
  add(b.plainWalls.est, true);
  for (const m of [...add(b.plinths.known, false), ...add(b.plinths.est, true)]) near.tile(m);
  add(b.roofs.known, false, tiles);
  add(b.roofs.est, true, tiles);
  add(b.flatRoofs.known, false);
  add(b.flatRoofs.est, true);
  await pace.stage(0.4, 0.5);

  const lines = await buildLines(rest, decks, hf, surface, o.radius, pace);
  add(lines.body, true); // Brückenkörper: Höhe und Form geschätzt
  if (lines.geometry.length) {
    const roadMat = mat({ polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    addDetail(roadMat, detail, 0.6, 0.55, 50, false, layers);
    for (const g of lines.geometry) {
      const roads = new THREE.Mesh(g, roadMat);
      roads.receiveShadow = true;
      group.add(roads);
    }
  }
  const water = buildWater(waters);
  if (water) {
    const waterMat = new THREE.MeshLambertMaterial({ color: '#3f74a3', transparent: true, opacity: 0.88, side: THREE.DoubleSide });
    addDetail(waterMat, detail, 0.05, 0, 1, false, layers); // Stärke 0: nur der Inselrand
    group.add(new THREE.Mesh(water, waterMat));
  }
  await pace.stage(0.5, 0.55);
  const barrierMat = mat();
  for (const g of await buildBarriers(osm.lines, hf, o.radius, pace)) solid(g, barrierMat);
  await pace.stage(0.55, 0.65);

  const trees = await placeTrees(osm, o.radius, lines.segments, houses, seed, pace);
  for (const est of [false, true]) {
    const tg = buildTrees(trees.filter((t) => !!t.est === est), hf, seed + (est ? 1 : 0), o.radius, near);
    await pace.tick(1);
    tg.traverse((o) => {
      o.castShadow = o.receiveShadow = true;
      const m = (o as THREE.Mesh).material as THREE.MeshLambertMaterial | undefined;
      if (est && m && !estMats.includes(m)) estMats.push(m);
    });
    group.add(tg);
  }
  // Türen (Schätzung: es gibt sie, ihr Ort ist abgeleitet) – zur nächsten Straße hin
  await pace.stage(0.65, 0.85);
  const dd = await buildDoorsAndBins(b.entrances, lines.segments, hf, o.radius, seed, houses, near, pace);
  group.add(dd.doors);
  dd.doors.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.MeshLambertMaterial | undefined; if (m) estMats.push(m); });
  // Fantasie: Autos, Laternen, Mülltonnen
  const fantasyGroup = new THREE.Group();
  fantasyGroup.name = 'fantasy';
  await pace.stage(0.85, 1);
  const cl = await buildCarsAndLamps(rest, osm.areas, lines.segments, houses, new PolyIndex(waters.map((w) => w.f.poly)), hf, o.radius, seed, dd.drivewayCars, pace);
  fantasyGroup.add(cl.group, dd.bins, dd.yard);
  // Gras nahe der Kamera auf grünen Flächen (Luftbild bzw. Bodenfarbe)
  const grass = new Grass(tex.canvas, half, hf, lines.segments, houses, grassTexture());
  fantasyGroup.add(grass.mesh);
  group.add(fantasyGroup);
  for (const g of [dd.doors, dd.bins, cl.group]) near.instances(g);
  near.update(null);
  await pace.tick(1);
  const fantasyPosts = [...cl.posts, ...dd.binPosts];
  const baseColors = estMats.map((m) => m.color.clone());
  const ESTIMATE_TINT = new THREE.Color('#ff8a3d');
  const setMode = (mode: ViewMode) => {
    const fantasy = mode === 'fantasy';
    layers.real.value = fantasy ? 0 : 1;
    fantasyGroup.visible = fantasy;
    // Leuchtendes Orange über Eigenleuchten, damit es auch auf dunklen Flächen deutlich ist
    estMats.forEach((m, i) => {
      m.color.copy(baseColors[i]);
      if (fantasy) m.emissive.setRGB(0, 0, 0);
      else { m.color.multiplyScalar(0.55); m.emissive.copy(ESTIMATE_TINT).multiplyScalar(0.45); }
    });
  };

  let minH = Infinity, maxH = -Infinity;
  for (const h of hf.h) { if (h < minH) minH = h; if (h > maxH) maxH = h; }

  return {
    group,
    heightField: hf,
    surface: (x: number, z: number, from?: number) => surface.height(x, z, from),
    footprints,
    // Stammradius wie in buildTrees (0,2 m × Höhe/12) plus ~0,3 m Körperbreite; Büsche bleiben begehbar
    trunks: trees.filter((t) => !t.bush).map((t) => ({ x: t.x, z: t.z, r: 0.2 * (t.h / 12) + 0.3 })),
    fantasyPosts,
    groundCanvas: tex.canvas,
    radius: o.radius,
    setMode,
    setNight: (k: number) => { layers.night.value = k; cl.bulbMat.emissiveIntensity = k * 1.6; },
    labelAt: createLabels(osm),
    update: (x: number, z: number) => { grass.update(x, z, o.radius); near.update([x, z]); },
    overview: () => near.update(null),
    half,
    stats: {
      buildings: buildingsToDraw.length + merged.lod.length,
      lod2: merged.lod.length,
      trees: trees.length,
      cars: cl.cars,
      lamps: cl.lamps,
      lines: osm.lines.length,
      elevationZoom: elev.zoom,
      imageryZoom: tex.zoom,
      failedImageryTiles: tex.failed,
      failedElevationTiles: elev.failed,
      osmError,
      osmSource: osmRes.source,
      minHeight: minH,
      maxHeight: maxH,
    },
    dispose() {
      group.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if ((obj as THREE.InstancedMesh).isInstancedMesh) (obj as THREE.InstancedMesh).dispose();
        m.geometry?.dispose();
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        for (const mt of mats) {
          (mt as THREE.MeshLambertMaterial).map?.dispose();
          mt.dispose();
        }
      });
    },
  };
}

const EMPTY = (): OsmData => ({ buildings: [], areas: [], lines: [], points: [] });
/** Wartezeit auf Overpass, wenn die Vektorkacheln schon da sind. */
export const OVERPASS_BUDGET_MS = 30000;

/**
 * OSM-Daten aus zwei Quellen: OpenFreeMap-Vektorkacheln (schnell, weniger Details) und
 * Overpass (alle Details, aber die öffentlichen Server sind oft überlastet).
 * Overpass gewinnt, wenn es innerhalb des Zeitbudgets antwortet; sonst gelten die Vektorkacheln.
 */
async function loadOsmData(
  frame: LocalFrame, o: WorldOptions, st: LoadState, report: () => void, signal?: AbortSignal,
): Promise<{ data: OsmData; source: 'overpass' | 'openfreemap' | null; error: string | null }> {
  const t0 = performance.now();
  const ovCtl = new AbortController();
  const stopOv = () => ovCtl.abort();
  signal?.addEventListener('abort', stopOv, { once: true });
  let ovError: string | null = null;
  const ovP = fetchOsm(o.center, o.radius * 1.05, ovCtl.signal, (h) => { st.osmHost = h; report(); }, 25000)
    .then((els) => parseOsm(frame, els))
    .catch((e) => { ovError = String((e as Error).message ?? e); return null; })
    .finally(() => { st.osmDone = true; report(); });
  let vtError: string | null = null;
  const vt = await loadVectorOsm(o.center, o.radius * 1.05, signal)
    .catch((e) => {
      if (signal?.aborted) throw e;
      vtError = String((e as Error).message ?? e);
      return null;
    });
  st.vt = vt ? 'ok' : 'error';
  report();
  try {
    if (vt) {
      const left = OVERPASS_BUDGET_MS - (performance.now() - t0);
      const ov = await Promise.race([ovP, new Promise<null>((r) => setTimeout(() => r(null), Math.max(0, left)))]);
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
      if (ov) return { data: ov, source: 'overpass', error: null };
      ovCtl.abort();
      return { data: vt, source: 'openfreemap', error: null };
    }
    const ov = await ovP;
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (ov) return { data: ov, source: 'overpass', error: null };
    return { data: EMPTY(), source: null, error: `OpenFreeMap: ${vtError}; Overpass: ${ovError}` };
  } finally {
    signal?.removeEventListener('abort', stopOv);
  }
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

async function loadImageryCanvas(
  frame: LocalFrame, half: number, o: WorldOptions, progress: (done: number, total: number) => void, signal?: AbortSignal,
): Promise<{ canvas: HTMLCanvasElement; zoom: number | null; failed: number }> {
  const template = o.imagery.id === 'custom' ? (o.customUrl ?? '') : o.imagery.url;
  const maxSize = Math.min(4096, o.maxTextureSize);
  if (!template) {
    progress(1, 1);
    return { canvas: makeCanvas(Math.min(maxSize, 2048)), zoom: null, failed: 0 };
  }
  const t = chooseZoom(frame.bbox(half), o.imagery.maxZoom, 16);
  // Auflösung der Kacheln (m/Pixel) bestimmt die Canvasgröße
  const mpp = (156543.03392 * Math.cos((o.center.lat * Math.PI) / 180)) / 2 ** t.z;
  const size = Math.max(512, Math.min(maxSize, Math.ceil((2 * half) / mpp)));
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d')!;
  const s = size / (2 * half);
  const tiles: [number, number][] = [];
  for (let y = t.y0; y <= t.y1; y++) for (let x = t.x0; x <= t.x1; x++) tiles.push([x, y]);
  let done = 0, failed = 0;
  progress(0, tiles.length);
  await pool(tiles, 8, async ([x, y]) => {
    try {
      const img = await loadImage(tileUrl(template, t.z, x, y, o.imagery.subdomains), signal);
      // Kachelecken exakt umrechnen (jede Kachel einzeln -> Mercator-Verzerrung vernachlässigbar)
      const [x0, z0] = frame.toLocal(tileYToLat(y, t.z), tileXToLon(x, t.z));
      const [x1, z1] = frame.toLocal(tileYToLat(y + 1, t.z), tileXToLon(x + 1, t.z));
      // +0.5 px Überlappung gegen feine Nähte
      ctx.drawImage(img, (x0 + half) * s - 0.25, (z0 + half) * s - 0.25, (x1 - x0) * s + 0.5, (z1 - z0) * s + 0.5);
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      failed++;
    }
    progress(++done, tiles.length);
  });
  return { canvas, zoom: t.z, failed };
}

function makeCanvas(size: number) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}
