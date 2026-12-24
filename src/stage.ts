import * as THREE from 'three';
import { Pose, Walker } from './controls';
import { Sky } from './sky';
import { World } from './world';

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const smooth = (a: number, b: number, v: number) => { const k = clamp((v - a) / (b - a)); return k * k * (3 - 2 * k); };

/**
 * WebGL in mehreren Anläufen holen, von schön nach genügsam. In manchen Ansichten (z. B. eingebettet in andere Apps)
 * gibt es keinen Kontext; dann nennt der Fehler den Grund, den der Browser angibt.
 */
export async function openRenderer(canvas: HTMLCanvasElement, light: boolean): Promise<{ renderer: THREE.WebGLRenderer; light: boolean }> {
  const why = new Set<string>();
  canvas.addEventListener('webglcontextcreationerror', (e) => { const m = (e as WebGLContextEvent).statusMessage; if (m) why.add(m); });
  for (const wait of [0, 400, 1200]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    for (const antialias of light ? [false] : [true, false]) {
      const gl = canvas.getContext('webgl2', { alpha: true, antialias, depth: true, stencil: false, premultipliedAlpha: true });
      if (gl && !gl.isContextLost()) return { renderer: new THREE.WebGLRenderer({ canvas, context: gl }), light: light || !antialias };
    }
  }
  throw new Error([...why].join(' · ') || 'WebGL 2');
}

/** Die Szene: Insel im All, Flug hinunter, Gehen auf Augenhöhe, Vorhang zwischen Echt und Fantasie. */
export class Stage {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(42, 1, 1, 5000);
  readonly me: Pose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  /** Blick auf die Insel: Drehung, Neigung, Vergrößerung */
  readonly orbit = { yaw: 0.6, pitch: 0.72, zoom: 1 };
  world: World | null = null;
  walker: Walker | null = null;
  readonly sky: Sky;
  readonly ring: THREE.Group;
  /** Hindernisse der Fantasie zählen nur, solange sie zu sehen sind */
  private realPosts = false;
  private hemi = new THREE.HemisphereLight('#dfeeff', '#4a5a3a', 0.85);
  private sun = new THREE.DirectionalLight('#ffffff', 3);
  private fog = new THREE.Fog('#ffffff', 1e5, 2e5);
  private W = 1;
  private H = 1;
  private side = false;
  private shadowKey = '';
  private readonly mapSize: number;
  private q1 = new THREE.Quaternion();
  private q2 = new THREE.Quaternion();
  private helper = new THREE.PerspectiveCamera();

  constructor(readonly renderer: THREE.WebGLRenderer, light: boolean, onChange: () => void) {
    const touch = matchMedia('(pointer: coarse)').matches;
    renderer.setPixelRatio(Math.min(devicePixelRatio, light ? 1 : touch ? 1.5 : 2));
    renderer.setClearColor(0, 0);
    renderer.shadowMap.enabled = !light;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    this.mapSize = 2048;
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(this.mapSize, this.mapSize);
    this.sun.shadow.bias = -0.0004;
    this.scene.fog = this.fog;
    this.scene.add(this.hemi, this.sun, this.sun.target);
    this.sky = new Sky(this.hemi, this.sun, onChange);
    this.scene.add(this.sky.mesh);
    // Landestelle: Ring und Lichtsäule
    const m = (opacity: number) => new THREE.MeshBasicMaterial({ color: '#18e0f8', transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, depthTest: false, fog: false });
    this.ring = new THREE.Group();
    this.ring.add(
      new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 48).rotateX(-Math.PI / 2), m(0.95)),
      new THREE.Mesh(new THREE.CircleGeometry(0.8, 48).rotateX(-Math.PI / 2), m(0.25)),
      new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 8, 12, 1, true).translate(0, 4, 0), m(0.5)),
    );
    this.ring.visible = false;
    this.scene.add(this.ring);
  }

  resize(w: number, h: number, side: boolean) {
    this.W = w; this.H = h; this.side = side;
    this.renderer.setSize(w, h, false);
  }

  setWorld(world: World | null) {
    if (this.world) { this.scene.remove(this.world.group); this.world.dispose(); }
    this.world = world;
    this.walker = null;
    this.ring.visible = false;
    this.shadowKey = '';
    if (!world) return;
    this.scene.add(world.group);
    this.walker = new Walker((x, z, from) => world.surface(x, z, from), world.radius, world.footprints, [...world.trunks, ...world.fantasyPosts]);
    this.realPosts = false;
    world.setNight(this.sky.night);
    this.ring.scale.setScalar(world.radius * 0.035);
  }

  setTime(hours: number, lat: number, lon: number) {
    this.sky.set(hours, lat, lon);
    this.fog.color.copy(this.sky.horizon);
    this.world?.setNight(this.sky.night);
    this.shadowKey = '';
  }

  /** Höhe, bei der die Insel für den Blick von außen als Mitte gilt */
  private get mid() {
    const s = this.world!.stats;
    return (s.minHeight + s.maxHeight) / 2;
  }

  private orbitPose() {
    const w = this.world!, r = w.radius, relief = w.stats.maxHeight - w.stats.minHeight;
    const narrow = Math.max(0.4, Math.min(1, (this.W / this.H) * (this.side ? 0.8 : 1)));
    const d = ((r + relief * 0.35) * (this.side ? 2.9 : 2.25 / narrow + 0.5)) / this.orbit.zoom;
    const t = new THREE.Vector3(0, this.mid - r * 0.05, 0), { yaw, pitch } = this.orbit;
    return { t, p: new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch) * d, t.y + Math.sin(pitch) * d, Math.cos(yaw) * Math.cos(pitch) * d) };
  }

  /** Kamera stellen; w: 0 = Blick auf die Insel, 1 = in der Welt, dazwischen Flug. */
  private place(w: number) {
    const cam = this.camera, world = this.world!, me = this.me, r = world.radius;
    const o = this.orbitPose(), k = w * w * (3 - 2 * w);
    this.helper.position.copy(o.p);
    this.helper.lookAt(o.t);
    this.q1.copy(this.helper.quaternion);
    this.q2.setFromEuler(new THREE.Euler(me.pitch, me.yaw, 0, 'YXZ'));
    const kx = 1 - (1 - k) ** 2.2, ky = 1 - (1 - k) ** 1.7;
    cam.position.set(mix(o.p.x, me.x, kx), mix(o.p.y, me.y, ky), mix(o.p.z, me.z, kx));
    const inside = Math.hypot(cam.position.x, cam.position.z) < r + 5;
    const ground = inside ? world.surface(cam.position.x, cam.position.z, cam.position.y) : world.stats.minHeight;
    if (w > 0 && w < 1) cam.position.y = Math.max(cam.position.y, ground + 1.5);
    cam.quaternion.copy(this.q1).slerp(this.q2, k);
    cam.fov = mix(42, this.W < this.H ? 74 : this.side ? 66 : 62, k);
    cam.near = clamp((cam.position.y - ground) * 0.1, 0.1, 12);
    cam.far = Math.max(5000, r * 12);
    cam.aspect = this.W / this.H;
    // Die Insel rückt etwas aus der Mitte, damit Stern und Knöpfe sie nicht verdecken
    if (w < 1) cam.setViewOffset(this.W, this.H, (this.side ? 56 : 0) * (1 - k), this.H * (this.side ? 0.02 : 0.055) * (1 - k), this.W, this.H);
    else cam.clearViewOffset();
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    this.sky.mesh.position.copy(cam.position);
    this.sky.setAir(smooth(0.35, 1, k));
    const f = smooth(0.6, 1, k);
    this.fog.near = mix(r * 40, Math.max(150, r * 0.8), f);
    this.fog.far = mix(r * 80, Math.max(900, r * 3.5), f);
  }

  /** Schatten nur neu berechnen, wenn sich Sonne, Ansicht oder Standort merklich geändert haben. */
  private shadows(w: number, view: string): boolean {
    const near = w > 0.5, half = near ? 90 : this.world!.radius * 1.03, step = near ? 10 : 1;
    const x = near ? Math.round(this.me.x / step) * step : 0, z = near ? Math.round(this.me.z / step) * step : 0;
    const key = [near, x, z, view].join();
    if (key === this.shadowKey) return false;
    this.shadowKey = key;
    const c = this.sun.shadow.camera, dist = half * 2.5 + 200, texel = (2 * half) / this.mapSize;
    c.left = c.bottom = -half;
    c.right = c.top = half;
    c.near = 1;
    c.far = dist * 2;
    c.updateProjectionMatrix();
    this.sun.shadow.normalBias = Math.max(0.04, texel * 1.2);
    this.sun.target.position.set(x, near ? this.world!.heightField.height(x, z) : this.mid, z);
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sky.dir, dist);
    return true;
  }

  private pass(real: boolean, x: number, width: number, shadow: boolean) {
    this.world!.setMode(real ? 'real' : 'fantasy');
    if (shadow) this.renderer.shadowMap.needsUpdate = true;
    this.renderer.setScissor(x, 0, width, this.H);
    this.renderer.render(this.scene, this.camera);
  }

  /** curtain: Lage des Vorhangs, 0 = alles Fantasie, 1 = alles Echt; links davon ist Echt. */
  draw(w: number, curtain: number) {
    const r = this.renderer, x = Math.round(curtain * this.W);
    r.setScissorTest(false);
    if (!this.world) { r.clear(); return; }
    this.place(w);
    if (w > 0.3) this.world.update(this.me.x, this.me.z);
    else this.world.overview();
    if (x <= 0 || x >= this.W) return this.pass(x >= this.W, 0, this.W, this.shadows(w, x > 0 ? 'real' : 'fantasy'));
    // Beide Ansichten in einem Bild; jede braucht ihre eigenen Schatten (erfundene Autos werfen links keinen)
    this.shadows(w, 'both' + x);
    r.setScissorTest(true);
    this.pass(true, 0, x, true);
    this.pass(false, x, this.W - x, true);
    r.setScissorTest(false);
  }

  setCollision(real: boolean) {
    if (!this.world || !this.walker || real === this.realPosts) return;
    this.realPosts = real;
    this.walker.setPosts(real ? this.world.trunks : [...this.world.trunks, ...this.world.fantasyPosts]);
  }

  /** Stelle der Insel unter einem Bildpunkt oder null. */
  pick(sx: number, sy: number): [number, number] | null {
    const w = this.world;
    if (!w) return null;
    const o = this.camera.position;
    const d = new THREE.Vector3((sx / this.W) * 2 - 1, 1 - (sy / this.H) * 2, 0.5).unproject(this.camera).sub(o).normalize();
    if (d.y >= 0) return null;
    const step = w.radius / 150;
    for (let q = Math.max(0, (o.y - w.stats.maxHeight) / -d.y); q < (o.y - w.stats.minHeight) / -d.y + step * 2; q += step) {
      const x = o.x + d.x * q, z = o.z + d.z * q;
      if (Math.hypot(x, z) < w.radius && o.y + d.y * q <= w.heightField.height(x, z)) return [x, z];
    }
    return null;
  }
}
