import { Pt, Ring, pointInRing, signedArea } from './util';

/** Punkte weglassen, die näher als 0,5 m liegen oder kaum von der Geraden abweichen (sie stören das Einrücken). */
export function simplify(r: Ring): Ring {
  let out = r.filter((p, i) => { const q = r[(i || r.length) - 1]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.5; });
  for (let changed = true; changed && out.length > 4; ) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i || out.length) - 1], p = out[i], b = out[(i + 1) % out.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      if (Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / L < 0.25) { out = out.filter((_, k) => k !== i); changed = true; break; }
    }
  }
  return out;
}

/** Ring um d ins Gebäude einrücken; null, wenn er dabei umklappt oder sich schneidet. */
function shrink(r: Ring, d: number, inward: number): Ring | null {
  const n = r.length;
  const nrm = r.map((p, i): Pt => { const q = r[(i + 1) % n], L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [(-(q[1] - p[1]) / L) * inward, ((q[0] - p[0]) / L) * inward]; });
  const out: Ring = [];
  for (let i = 0; i < n; i++) {
    const a = nrm[(i || n) - 1], b = nrm[i], k = 1 + a[0] * b[0] + a[1] * b[1];
    if (k < 0.12) return null; // sehr spitze Ecke
    out.push([r[i][0] + ((a[0] + b[0]) / k) * d, r[i][1] + ((a[1] + b[1]) / k) * d]);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if ((out[j][0] - out[i][0]) * (r[j][0] - r[i][0]) + (out[j][1] - out[i][1]) * (r[j][1] - r[i][1]) <= 0) return null;
  }
  return out;
}

const crosses = (a: Pt, b: Pt, c: Pt, d: Pt) => {
  const o = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(a, b, c) > 0 !== o(a, b, d) > 0 && o(c, d, a) > 0 !== o(c, d, b) > 0;
};

/** Umlaufende Dachfläche: jeder Ring (außen und Innenhöfe) mit seinem eingerückten Gegenstück. */
export function roofInset(outer: Ring, holes: Ring[]): { d: number; rings: { from: Ring; to: Ring }[] } | null {
  const src = [outer, ...holes].map(simplify);
  if (src[0].length > 60 || src.some((r) => r.length < 3)) return null;
  for (const d of [4.5, 3.2, 2.2, 1.4]) {
    const to = src.map((r, i) => shrink(r, d, signedArea(r) > 0 === (i === 0) ? 1 : -1));
    if (to.some((r) => !r)) continue;
    const R = to as Ring[];
    if (!R[0].every(([x, z]) => pointInRing(x, z, src[0]))) continue;
    const E: [Pt, Pt, number, number][] = R.flatMap((r, q) => r.map((p, i): [Pt, Pt, number, number] => [p, r[(i + 1) % r.length], q, i]));
    if (E.length > 120) return null;
    let bad = false;
    for (let i = 0; i < E.length && !bad; i++)
      for (let j = i + 1; j < E.length && !bad; j++) {
        const near = E[i][2] === E[j][2] && (Math.abs(E[i][3] - E[j][3]) <= 1 || Math.abs(E[i][3] - E[j][3]) === R[E[i][2]].length - 1);
        if (!near && crosses(E[i][0], E[i][1], E[j][0], E[j][1])) bad = true;
      }
    if (bad || R.slice(1).some((r) => !pointInRing(r[0][0], r[0][1], R[0]))) continue;
    return { d, rings: src.map((from, i) => ({ from, to: R[i] })) };
  }
  return null;
}
