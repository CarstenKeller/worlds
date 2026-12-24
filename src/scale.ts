/** Größe der Welt auf den Bögen um den Leitstern (Bordsprache O-02): innen klein, außen groß, logarithmisch. */
export const R_MIN = 50, R_MAX = 2000;
/** Abstand des kleinsten Bogens vom Stern in Pixeln */
export const ARC_MIN = 92;
export const ARCS = [100, 500, 2000];

/** Sinnvolle Schrittweite: fein bei kleinen, grob bei großen Welten. */
export const stepFor = (r: number) => (r < 200 ? 10 : r < 1000 ? 50 : 100);

export function clampRadius(r: number): number {
  return Math.min(R_MAX, Math.max(R_MIN, Math.round(r)));
}
export function radiusToPx(r: number, max: number): number {
  return ARC_MIN + (Math.log(r / R_MIN) / Math.log(R_MAX / R_MIN)) * (max - ARC_MIN);
}
export function pxToRadius(px: number, max: number): number {
  const k = Math.min(1, Math.max(0, (px - ARC_MIN) / (max - ARC_MIN)));
  const r = R_MIN * (R_MAX / R_MIN) ** k, s = stepFor(r);
  return clampRadius(Math.round(r / s) * s);
}
/** Einen Schritt größer (dir = 1) oder kleiner (dir = -1), auf glatte Werte. */
export function stepRadius(r: number, dir: 1 | -1): number {
  const s = stepFor(dir < 0 ? r - 1 : r);
  return clampRadius(dir > 0 ? Math.floor(r / s) * s + s : Math.ceil(r / s) * s - s);
}
