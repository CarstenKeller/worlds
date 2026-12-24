import { describe, expect, it } from 'vitest';
import { MeshBuilder } from '../src/builders';
import { createPace } from '../src/pace';
import { PolyIndex, Polygon, pointInPolygon, rng } from '../src/util';
import * as THREE from 'three';

describe('Große Welten', () => {
  const r = rng(1);
  const polys: Polygon[] = Array.from({ length: 400 }, () => {
    const x = (r() - 0.5) * 800, z = (r() - 0.5) * 800, w = 5 + r() * 60;
    return { outer: [[x, z], [x + w, z], [x + w, z + w], [x, z + w]], holes: w > 40 ? [[[x + 10, z + 10], [x + 20, z + 10], [x + 20, z + 20]]] : [] };
  });
  it('Index findet dieselben Umrisse wie die Suche über alle', () => {
    const idx = new PolyIndex(polys);
    for (let i = 0; i < 3000; i++) {
      const x = (r() - 0.5) * 1000, z = (r() - 0.5) * 1000;
      expect(idx.hit(x, z)).toBe(polys.some((p) => pointInPolygon(x, z, p)));
    }
  });
  it('Abbrechen beendet den Aufbau mitten in der Rechnung', async () => {
    const ctl = new AbortController(), seen: number[] = [];
    const pace = createPace((k) => seen.push(k), ctl.signal, 0);
    pace.stage(0.5, 1);
    await pace.tick(0.5);
    expect(seen.at(-1)).toBeCloseTo(0.75);
    ctl.abort();
    await expect(pace.tick(0.6)).rejects.toThrow('aborted');
  });
  it('Dreiecke zeigen zur gewünschten Seite, auch über Puffergrenzen hinweg', () => {
    const mb = new MeshBuilder(), up = new THREE.Vector3(0, 1, 0), c = new THREE.Color(0.5, 0.25, 1);
    const V = (x: number, z: number) => new THREE.Vector3(x, 0, z);
    for (let i = 0; i < 500; i++) mb.tri(V(i, 0), V(i + 1, 0), V(i, 1), c, up);
    const g = mb.build(), p = g.getAttribute('position');
    expect(p.count).toBe(1500);
    const at = (i: number) => new THREE.Vector3().fromBufferAttribute(p, i);
    const n = at(1498).sub(at(1497)).cross(at(1499).sub(at(1497)));
    expect(n.y).toBeGreaterThan(0);
    expect(g.getAttribute('normal').getY(1499)).toBeCloseTo(1);
    expect(g.getAttribute('color').getY(1499)).toBeCloseTo(0.25, 3);
  });
});
