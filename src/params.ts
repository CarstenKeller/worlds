import { clampRadius } from './scale';

/** Speicher der App; Schlüssel wie in der bisherigen Oberfläche, damit Gemerktes weiter gilt. */
export const store = {
  get(k: string): string | null {
    try { return localStorage.getItem('worlds.' + k); } catch { return null; }
  },
  set(k: string, v: string) {
    try { localStorage.setItem('worlds.' + k, v); } catch { /* privat/gesperrt: ignorieren */ }
  },
};

export interface Params { lat: number; lon: number; r: number; src: string; url: string; eye: number; time: string; name: string }
export interface Place { lat: number; lon: number; name: string }

export const DEFAULT_R = 300;
export const validPlace = (lat: number, lon: number) => Math.abs(lat) <= 85 && Math.abs(lon) <= 180;

/** Stand aus dem Link, sonst aus dem Speicher. known = es gibt schon einen Ort. */
export function readParams(hash: string = location.hash): Params & { known: boolean } {
  const h = new URLSearchParams(hash.slice(1));
  const num = (k: string, d: number) => {
    const v = parseFloat(h.get(k) ?? store.get(k) ?? '');
    return Number.isFinite(v) ? v : d;
  };
  const linked = h.has('lat') && h.has('lon');
  const lat = num('lat', NaN), lon = num('lon', NaN), known = validPlace(lat, lon);
  const time = [h.get('t'), store.get('time')].find((v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v ?? ''));
  return {
    known, lat: known ? lat : 0, lon: known ? lon : 0, r: clampRadius(num('r', DEFAULT_R)),
    src: h.get('src') ?? store.get('src') ?? 'esri', url: store.get('url') ?? '',
    eye: Math.min(50, Math.max(0.3, num('eye', 1.5))),
    time: time ?? '14:00', // Standard 14:00 (Nutzervorgabe)
    name: (linked ? h.get('n') : store.get('name')) ?? '',
  };
}

export function writeParams(p: Params) {
  const h = new URLSearchParams({ lat: p.lat.toFixed(6), lon: p.lon.toFixed(6), r: String(p.r), src: p.src });
  if (p.eye !== 1.5) h.set('eye', String(p.eye));
  if (p.time !== '14:00') h.set('t', p.time);
  if (p.name) h.set('n', p.name);
  history.replaceState(null, '', '#' + h.toString());
  for (const k of ['lat', 'lon', 'r', 'src', 'url', 'eye', 'time', 'name'] as const) store.set(k, String(p[k]));
}

export const coordsText = (lat: number, lon: number) => `${lat.toFixed(4)}, ${lon.toFixed(4)}`;

/** Zuletzt besuchte Orte, neueste zuerst (nur auf dem Gerät). */
export function recentPlaces(): Place[] {
  try {
    const l = JSON.parse(store.get('recent') ?? '[]');
    return Array.isArray(l) ? l.filter((p) => p && validPlace(p.lat, p.lon) && typeof p.name === 'string') : [];
  } catch { return []; }
}
export function rememberPlace(p: Place) {
  const rest = recentPlaces().filter((q) => Math.abs(q.lat - p.lat) > 1e-4 || Math.abs(q.lon - p.lon) > 1e-4);
  store.set('recent', JSON.stringify([{ lat: p.lat, lon: p.lon, name: p.name }, ...rest].slice(0, 6)));
}
