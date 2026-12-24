import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { MeshBuilder, buildLines } from '../src/builders';
import { buildCarsAndLamps } from '../src/details';
import { Surface, drape, planDecks } from '../src/decks';
import { roofInset } from '../src/roof';
import { HeightField } from '../src/terrain';
import { Pt, PolyIndex } from '../src/util';
import { clipLine } from '../src/vectortiles';

const field = (f: (x: number, z: number) => number, n = 101, half = 100) =>
  new HeightField(n, half, Float32Array.from({ length: n * n }, (_, k) => f(-half + (k % n) * ((2 * half) / (n - 1)), -half + Math.floor(k / n) * ((2 * half) / (n - 1)))));

describe('Brücken', () => {
  // Kanal längs z: 20 m breit, 8 m tief; die Brücke ist in zwei Stücke geteilt wie an Kachelgrenzen
  const hf = field((x) => (Math.abs(x) < 14 ? 0 : 8));
  const line = (l: Pt[], bridge = false) => ({ line: l, tags: { highway: 'residential', ...(bridge ? { bridge: 'yes' } : {}) } as Record<string, string> });
  const plan = planDecks([line([[-90, 0], [-16, 0]]), line([[-16, 0], [0, 0]], true), line([[0.3, 0.2], [16, 0]], true), line([[16, 0], [90, 0]])], hf, hf);
  const s = new Surface(hf, plan.decks);
  it('führt die Fahrbahn über das Wasser, auch über den Stoß in der Mitte', () => {
    for (let x = -15; x <= 15; x += 1) expect(s.height(x, 0)).toBeGreaterThan(7.9);
  });
  it('lässt darunter durchgehen und endet neben der Fahrbahn', () => {
    expect(s.height(0, 0, 0)).toBe(0);
    expect(s.height(0, 20)).toBe(0);
  });
  it('verkraftet eine kurze Straße, die ganz zur Rampe wird', () => {
    const low = field((x) => (Math.abs(x) < 24 ? 0 : 8));
    const p = planDecks([line([[-16, 0], [16, 0]], true), line([[16, 0], [20, 0]]), line([[-90, 0], [-16, 0]])], low, low);
    expect(p.decks.filter((d) => !d.bridge).length).toBeGreaterThan(0);
    expect(p.rest.every((l) => l.line.length > 1)).toBe(true);
  });
  it('lässt Linien ohne Brücke unverändert', () => expect(plan.rest).toHaveLength(2));
});

it('Straßen liegen überall knapp über dem Gelände', () => {
  const hf = field((x, z) => Math.sin(x / 5) * 3 + Math.cos(z / 4) * 2), mb = new MeshBuilder();
  const poly: Pt[] = [[-30, -10], [30, 5], [28, 11], [-32, -4]];
  drape(poly, hf, 0.1, new THREE.Color(1, 1, 1), mb);
  const p = mb.build().getAttribute('position');
  let area = 0;
  for (let i = 0; i < p.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, i + k));
    const m = a.clone().add(b).add(c).divideScalar(3);
    expect(m.y - hf.height(m.x, m.z)).toBeCloseTo(0.1, 2);
    area += Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) / 2;
  }
  let want = 0;
  poly.forEach(([x, z], i) => { const q = poly[(i + 1) % 4]; want += (x * q[1] - q[0] * z) / 2; });
  expect(area).toBeCloseTo(Math.abs(want), 0);
});

describe('Dächer rundum', () => {
  it('rückt verwinkelte Häuser und Innenhöfe ins Gebäude ein', () => {
    const L: Pt[] = [[0, 0], [30, 0], [30, 12], [12, 12], [12, 30], [0, 30]];
    for (const r of [L, L.slice().reverse()]) {
      const q = roofInset(r, [])!;
      expect(q.rings[0].to.every(([x, z]) => x > 0 && z > 0 && x < 30 && z < 30)).toBe(true);
    }
    const yard = roofInset([[0, 0], [40, 0], [40, 40], [0, 40]], [[[14, 14], [26, 14], [26, 26], [14, 26]]])!;
    expect(Math.min(...yard.rings[1].to.map((p) => p[0]))).toBeLessThan(14);
  });
  it('gibt bei zu schmalen Häusern auf', () => expect(roofInset([[0, 0], [30, 0], [30, 2.5], [0, 2.5]], [])).toBeNull());
});

it('beschneidet Linien an der Kachelgrenze', () => {
  expect(clipLine([{ x: -10, y: 5 }, { x: 10, y: 5 }, { x: 30, y: 5 }], 20)).toEqual([[{ x: 0, y: 5 }, { x: 10, y: 5 }, { x: 20, y: 5 }]]);
  expect(clipLine([{ x: 5, y: 5 }, { x: 25, y: 5 }, { x: 25, y: 9 }, { x: 5, y: 9 }], 20)).toHaveLength(2);
});

it('stellt Autos nicht ineinander und Laternen nicht auf Straßen', async () => {
  const hf = field(() => 0, 41, 210);
  // Straßennetz mit Kreuzungen, dazu doppelt gelieferte und dicht parallele Linien
  const lines = [-120, -60, 0, 60, 120].flatMap((k) => [
    { tags: { highway: 'residential' }, line: [[-190, k], [190, k]] as Pt[] },
    { tags: { highway: 'residential' }, line: [[k, -190], [k + 20, 190]] as Pt[] },
  ]);
  lines.push({ tags: { highway: 'residential' }, line: [[-190, 0], [190, 0]] }, { tags: { highway: 'secondary' }, line: [[-190, 65], [190, 68]] });
  const { segments } = await buildLines(lines, [], hf, new Surface(hf, []), 200);
  const none = new PolyIndex([]);
  const r = await buildCarsAndLamps(lines, [], segments, none, none, hf, 200, 5);
  expect(r.cars).toBeGreaterThan(20);
  expect(r.lamps).toBeGreaterThan(20);
  const cars: Pt[] = [], m = new THREE.Matrix4(), v = new THREE.Vector3(), mesh = r.group.children[0] as THREE.InstancedMesh;
  for (let i = 0; i < mesh.count; i++) { mesh.getMatrixAt(i, m); v.setFromMatrixPosition(m); cars.push([v.x, v.z]); }
  let near = Infinity;
  cars.forEach((a, i) => cars.slice(i + 1).forEach((b) => { near = Math.min(near, Math.hypot(a[0] - b[0], a[1] - b[1])); }));
  expect(near).toBeGreaterThan(2.2);
  for (const p of r.posts.filter((p) => p.r < 1)) // größere Kreise sind Autos
    for (const s of segments) {
      const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1], t = Math.max(0, Math.min(1, ((p.x - s.a[0]) * dx + (p.z - s.a[1]) * dz) / (dx * dx + dz * dz)));
      expect(Math.hypot(s.a[0] + dx * t - p.x, s.a[1] + dz * t - p.z)).toBeGreaterThan(s.half + 0.25);
    }
});
