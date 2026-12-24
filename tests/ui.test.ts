import { describe, expect, it } from 'vitest';
import { Walker } from '../src/controls';
import { createLabels } from '../src/labels';
import { readParams } from '../src/params';
import { ARCS, R_MAX, R_MIN, pxToRadius, radiusToPx, stepRadius } from '../src/scale';
import { daylight, lightAt } from '../src/sky';

describe('Größe auf den Bögen', () => {
  it('Radius und Abstand passen zusammen', () => {
    for (const r of [R_MIN, ...ARCS, 300, 1500]) expect(pxToRadius(radiusToPx(r, 300), 300)).toBe(r);
    expect(pxToRadius(0, 300)).toBe(R_MIN);
    expect(pxToRadius(999, 300)).toBe(R_MAX);
  });
  it('Schritte landen auf glatten Werten und bleiben in den Grenzen', () => {
    expect(stepRadius(300, 1)).toBe(350);
    expect(stepRadius(313, -1)).toBe(300);
    expect(stepRadius(200, -1)).toBe(190);
    expect(stepRadius(R_MAX, 1)).toBe(R_MAX);
    expect(stepRadius(R_MIN, -1)).toBe(R_MIN);
  });
});

describe('Licht', () => {
  it('ist nachts dunkel und mittags hell', () => {
    expect(lightAt(-20).night).toBe(1);
    expect(lightAt(40).night).toBe(0);
    expect(lightAt(40).sunI).toBeGreaterThan(lightAt(-20).sunI);
  });
  it('kennt am Äquator einen Tag von etwa zwölf Stunden', () => {
    const h = daylight(0, 0).reduce((s, [a, b]) => s + b - a, 0);
    expect(h).toBeGreaterThan(11.5);
    expect(h).toBeLessThan(12.6);
  });
});

describe('Ortsnamen in der Welt', () => {
  const sq = (x: number, z: number, r: number): [number, number][] => [[x - r, z - r], [x + r, z - r], [x + r, z + r], [x - r, z + r]];
  const at = createLabels({
    buildings: [], points: [],
    lines: [{ line: [[-100, 0], [100, 0]], tags: { highway: 'residential', name: 'Lange Gasse' } }, { line: [[0, 50], [0, 200]], tags: { highway: 'footway' } }],
    areas: [{ poly: { outer: sq(300, 300, 40), holes: [] }, tags: { landuse: 'forest' } }],
  } as unknown as Parameters<typeof createLabels>[0]);
  it('nennt Straße, Weg, Fläche und sonst nur Gelände', () => {
    expect(at(10, 1)).toEqual({ name: 'Lange Gasse', kind: 'street' });
    expect(at(0, 120)).toEqual({ name: undefined, kind: 'path' });
    expect(at(300, 300).kind).toBe('wood');
    expect(at(-400, 400)).toEqual({ kind: 'ground' });
  });
});

describe('Gehen', () => {
  const house = { outer: [[-5, -20], [5, -20], [5, -10], [-5, -10]] as [number, number][], holes: [] };
  const w = new Walker(() => 0, 100, [house]);
  it('stoppt an der Wand und findet daneben Platz', () => {
    const me = { x: 0, y: 1.5, z: 0, yaw: 0, pitch: 0 };
    for (let i = 0; i < 200; i++) w.walk(me, 6.4, 0, 0.1, 1.5);
    expect(me.z).toBeGreaterThan(-10.01);
    const [x, z] = w.free(0, -15);
    expect(w.blocked(x, z)).toBe(false);
  });
  it('verlässt die Welt nicht', () => {
    const me = { x: 0, y: 1.5, z: 0, yaw: Math.PI, pitch: 0 };
    for (let i = 0; i < 400; i++) w.walk(me, 6.4, 0, 0.1, 1.5);
    expect(Math.hypot(me.x, me.z)).toBeLessThan(100);
  });
});

describe('Links', () => {
  it('liest alte Links ohne Namen und verwirft Unsinn', () => {
    expect(readParams('#lat=48.5&lon=9.05&r=300&src=esri')).toMatchObject({ known: true, lat: 48.5, r: 300, time: '14:00', name: '' });
    expect(readParams('#lat=999&lon=9').known).toBe(false);
    expect(readParams('#lat=1&lon=1&r=99999&t=99:99')).toMatchObject({ r: 2000, time: '14:00' });
    expect(readParams('').known).toBe(false);
  });
});
