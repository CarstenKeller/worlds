/**
 * Lange Rechnungen in Häppchen: Nach je 25 ms kommt der Browser zum Zug. So bleibt die Oberfläche bedienbar,
 * der Fortschritt sichtbar und Abbrechen möglich – auch bei großen Welten.
 */
export interface Pace {
  /** Aufruf in der Schleife: `const p = pace.tick(i / n); if (p) await p;` */
  tick(fraction: number): Promise<void> | null;
  /** Anteil des nächsten Abschnitts am Ganzen (0…1) */
  stage(from: number, to: number): Promise<void> | null;
}
export const NO_PACE: Pace = { tick: () => null, stage: () => null };

export function createPace(onProgress: (k: number) => void, signal?: AbortSignal, slice = 25): Pace {
  // MessageChannel statt setTimeout: Timer laufen in Hintergrund-Tabs nur einmal je Sekunde
  const ch = new MessageChannel();
  let wake: (() => void) | null = null;
  ch.port1.onmessage = () => wake?.();
  let last = performance.now(), a = 0, b = 1;
  const tick = (f: number) => {
    if (performance.now() - last < slice) return null;
    onProgress(a + (b - a) * Math.min(1, f));
    return new Promise<void>((ok, no) => {
      wake = () => {
        last = performance.now();
        if (signal?.aborted) no(new DOMException('aborted', 'AbortError'));
        else ok();
      };
      ch.port2.postMessage(0);
    });
  };
  return { tick, stage: (from, to) => { a = from; b = to; return tick(0); } };
}
