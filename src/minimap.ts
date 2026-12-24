import { World } from './world';

/** Grundbild der Minikarte: Bodentextur verkleinert, Gebäude dunkel. */
export function buildMinimapBase(world: World, size: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.drawImage(world.groundCanvas, 0, 0, size, size);
  const s = size / (2 * world.half);
  g.fillStyle = 'rgba(40,40,45,0.85)';
  for (const f of world.footprints) {
    g.beginPath();
    for (const ring of [f.outer, ...f.holes]) {
      ring.forEach(([x, z], i) => (i ? g.lineTo : g.moveTo).call(g, (x + world.half) * s, (z + world.half) * s));
      g.closePath();
    }
    g.fill('evenodd');
  }
  return c;
}

/** Draufsicht, Norden oben, mit Pfeil in Blickrichtung (yaw = 0 ist Norden). */
export function drawMinimap(c: HTMLCanvasElement, base: HTMLCanvasElement, half: number, x: number, z: number, yaw: number) {
  const g = c.getContext('2d')!;
  const n = c.width, s = n / (2 * half);
  const circle = () => { g.beginPath(); g.arc(n / 2, n / 2, n / 2 - 2, 0, Math.PI * 2); };
  g.clearRect(0, 0, n, n);
  g.save();
  circle();
  g.clip();
  g.drawImage(base, 0, 0);
  g.restore();
  g.lineWidth = 3;
  g.strokeStyle = 'rgba(246,242,255,0.9)';
  circle();
  g.stroke();
  g.save();
  g.translate((x + half) * s, (z + half) * s);
  g.rotate(-yaw);
  g.beginPath();
  g.moveTo(0, -20);
  g.lineTo(13, 14);
  g.lineTo(0, 7);
  g.lineTo(-13, 14);
  g.closePath();
  g.fillStyle = '#ffd23f';
  g.strokeStyle = '#070a1c';
  g.lineWidth = 4;
  g.stroke();
  g.fill();
  g.restore();
}
