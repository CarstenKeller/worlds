import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildBuildings } from '../src/builders';
import { LocalFrame } from '../src/geo';
import { decodeSheet, mergeLod2 } from '../src/lod2';
import { HeightField } from '../src/terrain';
import { Ring } from '../src/util';

const frame = new LocalFrame({ lat: 48.2, lon: 16.37 });
/** Haus 100 × 100 Einheiten (≈ 5,6 × 3,7 m), 10 m hoch, eine Kante grenzt an ein 4 m niedrigeres Dach */
const values = [1, 1, 0, 1, 4, 0, 0, 100, 0, 0, 100, -100, 0, 1, 4, 0, -100, 500, 100, 0, 0, 0, 100, 0, -100, 0, 0, 1, 1, 0, -200];
const pack = (v: number[]) => { const i = new Int16Array(v), b = new Uint8Array(v.length * 2); i.forEach((x, k) => { b[k] = x & 255; b[k + v.length] = (x >> 8) & 255; }); return b; };
const house = () => decodeSheet(pack(values), { lon0: 16.37, lat0: 48.2 }, 150, frame);
const box = (x: number, z: number, s: number): Ring => [[x, z], [x + s, z], [x + s, z - s], [x, z - s]];
const osm = (outer: Ring, tags = {}) => ({ tags: { building: 'yes', ...tags }, poly: { outer, holes: [] } });

describe('Stadtmodell (LOD2)', () => {
  it('liest Umriss, Dach und Wandkennzeichen', () => {
    const [b] = house();
    expect(b.base).toBe(150);
    expect(b.top).toBe(160);
    expect(b.outline[0].outer).toHaveLength(4);
    expect(b.roofs[0][0].p[0][0]).toBeCloseTo(0, 5);
    expect(b.roofs[0][0].p[2][1]).toBeCloseTo(-5.57, 1);
    expect([...b.roofs[0][0].wall]).toEqual([1, 1, 0, -200]);
  });
  it('ersetzt OSM-Umrisse am selben Ort, behält neue Häuser und lässt abgerissene weg', () => {
    const here = osm(box(0, 0, 5), { 'building:colour': 'red' }), other = osm(box(50, 0, 10));
    const m = mergeLod2(house(), [here, other]);
    expect(m.rest).toEqual([other]);
    expect(m.lod[0].tags['building:colour']).toBe('red');
    expect(mergeLod2(house(), [other]).lod).toHaveLength(0);
  });
  it('baut das Haus in der vermessenen Höhe', async () => {
    const hf = new HeightField(21, 50, new Float32Array(441).fill(150.5));
    const r = await buildBuildings([], hf, 40, 1, undefined, undefined, house());
    const all = [...r.walls.flatMap((w) => w.known), ...r.plainWalls.known, ...r.flatRoofs.known, ...r.roofs.known], box3 = new THREE.Box3();
    for (const g of all) { g.computeBoundingBox(); box3.union(g.boundingBox!); }
    expect(box3.max.y).toBeCloseTo(160, 1);
    expect(box3.min.y).toBeCloseTo(149.5, 1);
    expect(r.footprints).toHaveLength(1);
  });
  it('enthält den Stephansdom mit Südturm (rund 136 m)', () => {
    const f = 'public/lod2/wien/106082.bin';
    expect(existsSync(f)).toBe(true);
    const idx = JSON.parse(readFileSync('public/lod2/wien/index.json', 'utf8'));
    const l = decodeSheet(gunzipSync(readFileSync(f)), idx.sheets.find((s: { n: string }) => s.n === '106082'), idx.z0, new LocalFrame({ lat: 48.2085, lon: 16.373 }));
    const dom = l.reduce((a, b) => (b.top > a.top ? b : a));
    expect(dom.top - dom.base).toBeGreaterThan(125);
    expect(dom.top - dom.base).toBeLessThan(140);
  });
});
