import * as THREE from 'three';
import himmelUrl from './assets/himmel.jpg';
import { sunDirection, sunPosition } from './details';

/**
 * Himmel und Licht nach dem Sonnenstand. Außen herum ist immer das Weltall (Bordsprache O-06); erst in der Welt
 * legt sich tagsüber blaue Luft darüber. Unter dem Horizont bleibt das All sichtbar, denn die Welt ist eine Insel.
 */
type Stop = [alt: number, zenith: string, horizon: string, sun: string, sunI: number, sky: string, skyI: number];
const STOPS: Stop[] = [
  [-10, '#0a0e2a', '#1b2250', '#93a6ff', 0.8, '#8791d6', 1.2],
  [-3, '#23296a', '#8a5a86', '#b79cff', 0.5, '#a9a4dc', 1.2],
  [2, '#4a5cae', '#f3a07a', '#ff9d5c', 1.7, '#d6c8e4', 1.6],
  [12, '#4c86d6', '#d9e6f6', '#ffe0b4', 2.7, '#dfe8fa', 1.9],
  [60, '#4a86d8', '#cfe2f5', '#fff4e0', 3.3, '#dfeeff', 1.8],
];

export function lightAt(alt: number) {
  let i = 0;
  while (i < STOPS.length - 2 && STOPS[i + 1][0] < alt) i++;
  const a = STOPS[i], b = STOPS[i + 1];
  const f = Math.max(0, Math.min(1, (alt - a[0]) / (b[0] - a[0])));
  const c = (k: 1 | 2 | 3 | 5) => new THREE.Color(a[k]).lerp(new THREE.Color(b[k]), f);
  const n = (k: 4 | 6) => a[k] + (b[k] - a[k]) * f;
  const n0 = Math.max(0, Math.min(1, (3 - alt) / 9));
  return { zenith: c(1), horizon: c(2), sun: c(3), sunI: n(4), sky: c(5), skyI: n(6), night: n0 * n0 * (3 - 2 * n0) };
}

/** Datum von heute mit der Uhrzeit in Stunden (Zeitzone des Geräts). */
export function todayAt(hours: number): Date {
  const d = new Date();
  d.setHours(0, Math.round(hours * 60), 0, 0);
  return d;
}

/** Abschnitte des Tages mit Sonne über dem Horizont, in Stunden – für den Sonnenbogen. */
export function daylight(lat: number, lon: number): [number, number][] {
  const out: [number, number][] = [];
  let from = -1;
  for (let m = 0; m <= 1440; m += 5) {
    const up = m < 1440 && sunPosition(todayAt(m / 60), lat, lon).elevation > 0;
    if (up && from < 0) from = m / 60;
    if (!up && from >= 0) { out.push([from, m / 60]); from = -1; }
  }
  return out;
}

export class Sky {
  readonly mesh: THREE.Mesh;
  readonly dir = new THREE.Vector3(0, 1, 0);
  readonly horizon = new THREE.Color();
  night = 0;
  private u = {
    space: { value: null as THREE.Texture | null }, zenith: { value: new THREE.Color() }, horizon: { value: this.horizon },
    air: { value: 0 }, light: { value: this.dir }, glow: { value: new THREE.Color() },
  };
  constructor(private hemi: THREE.HemisphereLight, private sun: THREE.DirectionalLight, onReady: () => void) {
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(100, 48, 32), new THREE.ShaderMaterial({
      uniforms: this.u, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
      vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec3 d; uniform sampler2D space; uniform vec3 zenith, horizon, light, glow; uniform float air;
        void main(){
          vec3 n = normalize(d);
          float a = atan(n.x, n.z) / 3.14159;
          vec3 s = texture2D(space, vec2(abs(a), 1.0 - abs(mod(asin(n.y) * 0.63662 + 0.42, 2.0) - 1.0))).rgb * 0.45;
          float l = max(dot(n, light), 0.0);
          vec3 t = mix(horizon, zenith, pow(max(n.y, 0.0), 0.55)) + glow * (pow(l, 900.0) * 3.0 + pow(l, 24.0) * 0.25);
          gl_FragColor = vec4(mix(s, t, air * smoothstep(-0.16, 0.01, n.y)), 1.0);
          #include <colorspace_fragment>
        }`,
    }));
    this.mesh.renderOrder = -10;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    new THREE.TextureLoader().load(himmelUrl, (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.minFilter = THREE.LinearFilter;
      t.generateMipmaps = false;
      this.u.space.value = t;
      this.mesh.visible = true;
      onReady();
    });
  }
  /** Sonne auf Uhrzeit und Ort stellen. */
  set(hours: number, lat: number, lon: number) {
    const p = sunPosition(todayAt(hours), lat, lon);
    const L = lightAt(p.elevation);
    this.night = L.night;
    this.u.zenith.value.copy(L.zenith);
    this.horizon.copy(L.horizon);
    this.sun.color.copy(L.sun);
    this.sun.intensity = L.sunI;
    this.hemi.color.copy(L.sky);
    this.hemi.intensity = L.skyI;
    this.u.glow.value.copy(L.sun).multiplyScalar(1 - L.night);
    // Nachts kommt das wenige Licht von oben links (Mond, vereinfacht: nicht seine wahre Stellung)
    const moon = p.elevation < -3;
    this.dir.copy(moon ? sunDirection(140, 42) : sunDirection(p.azimuth, Math.max(4, p.elevation)));
  }
  /** k: 0 = Blick auf die Insel im All, 1 = in der Welt */
  setAir(k: number) {
    this.u.air.value = k * (1 - this.night * 0.82);
  }
}
