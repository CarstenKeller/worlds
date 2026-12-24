import { Polygon, pointInPolygon, ringBounds } from './util';

export interface Post { x: number; z: number; r: number }
/** Standort und Blick; yaw = 0 ist Norden, wächst nach Westen. */
export interface Pose { x: number; y: number; z: number; yaw: number; pitch: number }
export const WALK = 1.6; // m/s
export const RUN = 6.4;

const CELL = 10;
const key = (x: number, z: number) => Math.floor(x / CELL) + ',' + Math.floor(z / CELL);

/** Gehen mit Kollision: Gebäude, Baumstämme, Hindernisse der Fantasie-Ebene und der Rand der Welt. */
export class Walker {
  private houses = new Map<string, Polygon[]>();
  private posts = new Map<string, Post[]>();

  constructor(
    readonly ground: (x: number, z: number, from: number) => number,
    readonly radius: number,
    buildings: Polygon[],
    /** Runde Hindernisse: Mittelpunkt und Radius inkl. Körperbreite */
    posts: Post[] = [],
  ) {
    this.setPosts(posts);
    for (const p of buildings) {
      const b = ringBounds(p.outer);
      for (let i = Math.floor(b.minX / CELL); i <= Math.floor(b.maxX / CELL); i++)
        for (let j = Math.floor(b.minZ / CELL); j <= Math.floor(b.maxZ / CELL); j++) {
          const k = i + ',' + j;
          (this.houses.get(k) ?? this.houses.set(k, []).get(k)!).push(p);
        }
    }
  }

  /** Runde Hindernisse neu setzen (z. B. beim Wechsel Echt/Fantasie). */
  setPosts(posts: Post[]) {
    this.posts.clear();
    for (const c of posts) {
      const k = key(c.x, c.z);
      (this.posts.get(k) ?? this.posts.set(k, []).get(k)!).push(c);
    }
  }

  blocked(x: number, z: number, margin = 0): boolean {
    if (Math.hypot(x, z) > this.radius - 0.5 - margin) return true;
    if (this.houses.get(key(x, z))?.some((p) => pointInPolygon(x, z, p))) return true;
    // Auch Nachbarzellen prüfen (Radius kann über die Zellgrenze reichen)
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const c of this.posts.get(key(x + i * CELL, z + j * CELL)) ?? [])
          if (Math.hypot(x - c.x, z - c.z) < c.r + margin) return true;
    return false;
  }

  /** Nächste freie Stelle zu (x, z) mit etwas Platz ringsum. */
  free(x: number, z: number): [number, number] {
    const d = Math.hypot(x, z), lim = Math.max(0, this.radius - 3);
    if (d > lim) { x *= lim / d; z *= lim / d; }
    const ok = (a: number, b: number) => ![[0, 0], [0.8, 0], [-0.8, 0], [0, 0.8], [0, -0.8]].some(([u, v]) => this.blocked(a + u, b + v, 0.6));
    for (let r = 0; r < this.radius; r += r < 30 ? 1.5 : 6)
      for (let i = 0, n = r ? 16 : 1; i < n; i++) {
        const a = x + Math.cos((i / n) * Math.PI * 2) * r, b = z + Math.sin((i / n) * Math.PI * 2) * r;
        if (ok(a, b)) return [a, b];
      }
    return [0, 0];
  }

  /** Blickrichtung mit der weitesten freien Sicht, möglichst nahe an der gewünschten. */
  openView(x: number, z: number, want: number): number {
    let yaw = want, best = -1;
    for (let i = 0; i < 16; i++) {
      const a = want + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (Math.PI / 8);
      let d = 0;
      while (d < 45 && !this.blocked(x - Math.sin(a) * d, z - Math.cos(a) * d)) d += 1.5;
      const v = d - Math.ceil(i / 2) * 3.5;
      if (v > best) { best = v; yaw = a; }
    }
    return yaw;
  }

  /** Einen Zeitschritt gehen: v vorwärts, side seitwärts (m/s). Gibt zurück, ob es voranging. */
  walk(me: Pose, v: number, side: number, dt: number, eye: number): boolean {
    const s = Math.sin(me.yaw), c = Math.cos(me.yaw);
    // In kleinen Schritten, damit Rennen bei wenigen Bildern je Sekunde nicht durch dünne Wände springt
    const n = Math.max(1, Math.ceil((Math.hypot(v, side) * dt) / 0.25));
    const dx = ((-s * v + c * side) * dt) / n, dz = ((-c * v - s * side) * dt) / n;
    let moved = false;
    for (let i = 0; i < n; i++) {
      // Achsenweise prüfen: an Wänden entlanggleiten statt hängenbleiben
      if (dx && !this.blocked(me.x + dx, me.z)) { me.x += dx; moved = true; }
      if (dz && !this.blocked(me.x, me.z + dz)) { me.z += dz; moved = true; }
    }
    // Sanft nachführen, damit Stufen im Gelände nicht ruckeln
    me.y += (this.ground(me.x, me.z, me.y - eye) + eye - me.y) * Math.min(1, dt * 12);
    return moved;
  }
}
