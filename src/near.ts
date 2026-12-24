import * as THREE from 'three';

/** Bis zu diesem Radius ist immer alles zu sehen; darüber werden Kleinteile nur in der Nähe gezeichnet. */
export const SMALL_WORLD = 400;
const RANGE = 260;

/** Autos, Türen, Zäune usw. großer Welten: gezeichnet wird nur, was im Umkreis liegt. Aus der Ferne sieht man sie nicht. */
export class Near {
  private inst: { mesh: THREE.InstancedMesh; mats: Float32Array; cols: Float32Array | null; n: number }[] = [];
  private tiles: { mesh: THREE.Object3D; s: THREE.Sphere }[] = [];
  private swaps: { s: THREE.Sphere; set: (near: boolean) => void }[] = [];
  private at: [number, number] | null | undefined = undefined;
  private readonly active: boolean;
  constructor(radius: number) {
    this.active = radius > SMALL_WORLD;
  }
  instances(root: THREE.Object3D) {
    if (!this.active) return;
    root.traverse((o) => {
      const mesh = o as THREE.InstancedMesh;
      if (!mesh.isInstancedMesh) return;
      const n = mesh.count;
      this.inst.push({ mesh, n, mats: (mesh.instanceMatrix.array as Float32Array).slice(0, n * 16), cols: mesh.instanceColor ? (mesh.instanceColor.array as Float32Array).slice(0, n * 3) : null });
    });
  }
  tile(mesh: THREE.Mesh) {
    if (this.active) this.tiles.push({ mesh, s: mesh.geometry.boundingSphere! });
  }
  /** Genaue Form in der Nähe, einfache in der Ferne */
  swap(s: THREE.Sphere, set: (near: boolean) => void) {
    if (this.active) this.swaps.push({ s, set });
  }
  /** Standort in der Welt oder null für den Blick auf die ganze Insel. */
  update(p: [number, number] | null) {
    if (!this.active) return;
    if (this.at !== undefined && (p && this.at ? Math.hypot(p[0] - this.at[0], p[1] - this.at[1]) < RANGE * 0.12 : p === this.at)) return;
    this.at = p;
    const close = (s: THREE.Sphere, d: number) => !!p && Math.hypot(s.center.x - p[0], s.center.z - p[1]) < s.radius + d;
    for (const t of this.tiles) t.mesh.visible = close(t.s, RANGE);
    for (const t of this.swaps) t.set(close(t.s, 120));
    for (const { mesh, mats, cols, n } of this.inst) {
      let k = 0;
      if (p) {
        const M = mesh.instanceMatrix.array as Float32Array, C = mesh.instanceColor?.array as Float32Array | undefined;
        for (let i = 0; i < n; i++) {
          const dx = mats[i * 16 + 12] - p[0], dz = mats[i * 16 + 14] - p[1];
          if (dx * dx + dz * dz > RANGE * RANGE) continue;
          for (let j = 0; j < 16; j++) M[k * 16 + j] = mats[i * 16 + j];
          if (cols && C) for (let j = 0; j < 3; j++) C[k * 3 + j] = cols[i * 3 + j];
          k++;
        }
      }
      mesh.count = k;
      mesh.visible = k > 0;
      if (!k) continue;
      for (const [a, size] of [[mesh.instanceMatrix, 16], [mesh.instanceColor, 3]] as [THREE.InstancedBufferAttribute | null, number][]) {
        if (!a) continue;
        a.clearUpdateRanges();
        a.addUpdateRange(0, k * size);
        a.needsUpdate = true;
      }
      mesh.computeBoundingSphere();
    }
  }
}
