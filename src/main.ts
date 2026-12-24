import './style.css';
import signUrl from './assets/zeichen.png';
import { RUN, WALK } from './controls';
import { lang, t } from './i18n';
import { buildMinimapBase, drawMinimap } from './minimap';
import { Params, Place, coordsText, readParams, recentPlaces, rememberPlace, store, validPlace, writeParams } from './params';
import { ARCS, clampRadius, pxToRadius, radiusToPx, stepRadius } from './scale';
import { daylight } from './sky';
import { ELEVATION_ATTRIBUTION, IMAGERY_SOURCES, OSM_ATTRIBUTION } from './sources';
import { Stage, openRenderer } from './stage';
import { VT_ATTRIBUTION } from './vectortiles';
import { LOD2_ATTRIBUTION } from './lod2';
import { LoadState, createWorld } from './world';

/*
 * Oberfläche im OneAppAhead-Design: Die Welt ist eine Insel im All. Der Leitstern ist das eine Bedienelement –
 * auf die Insel ziehen landet dort, in der Welt lenkt er. Beim Steuern liegt nichts über der Aussicht (A-03).
 */

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const two = (v: number) => String(v).padStart(2, '0');
const clockText = (h: number) => { const m = Math.round(h * 60); return `${two(Math.floor(m / 60))}:${two(m % 60)}`; };
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

document.documentElement.lang = lang;
document.title = t.appTitle;

const svg = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ICON = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  zoom: '<path d="M10.5 4a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM15.5 15.500L20 20M8 10.500h5"/>',
  info: '<path d="M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v5M12 7.600v.1"/>',
  place: '<path d="M12 21s-6.500-6.200-6.500-11a6.500 6.500 0 0113 0c0 4.800-6.500 11-6.500 11zM12 7.500a2.500 2.500 0 100 5 2.500 2.500 0 000-5z"/>',
  size: '<path d="M12 9.500a2.500 2.500 0 100 5 2.500 2.500 0 000-5zM5.600 5.600a9 9 0 000 12.800M18.400 5.600a9 9 0 010 12.800"/>',
  curtain: '<path d="M3 4h18M5 4v16c4-3 6-8 6-16M19 4v16c-4-3-6-8-6-16"/>',
  sun: '<path d="M12 8a4 4 0 100 8 4 4 0 000-8zM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400"/>',
  map: '<path d="M9 4L3.500 6v14L9 18l6 2 5.500-2V4L15 6zM9 4v14M15 6v14"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  search: '<path d="M10.500 4a6.500 6.500 0 100 13 6.500 6.500 0 000-13zM15.500 15.500L20 20"/>',
  locate: '<path d="M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v3.500M12 18.500V22M2 12h3.500M18.500 12H22"/>',
  split: '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>',
};
const STAR_ICON = {
  land: '<path d="M12 21l-7-8h4V3h6v10h4z"/>',
  walk: '<path d="M7 4l13 8-13 8z"/>',
  pause: '<path d="M6 4h4.500v16H6zM13.500 4H18v16h-4.500z"/>',
  done: '<path d="M9.500 19L3 12.500l2.400-2.400 4.100 4.100L18.600 5 21 7.400z"/>',
  cancel: '<path d="M18.600 3.200l2.200 2.200L14.200 12l6.600 6.600-2.200 2.200L12 14.200l-6.600 6.600-2.200-2.200L9.800 12 3.200 5.400l2.200-2.200L12 9.800z"/>',
  place: '<path d="M12 22S4.500 15 4.500 9.500a7.500 7.500 0 0115 0C19.500 15 12 22 12 22zM12 6.500a3 3 0 100 6 3 3 0 000-6z" fill-rule="evenodd"/>',
};
// Kleine Figur in der Ecke statt Wort und Bögen über der Welt (A-03)
const FIGURE = {
  stand: '<circle cx="12" cy="4.200" r="2.200"/><path d="M12 8.300v6.500M12 9l-3.200 5M12 9l3.200 5M12 14.800l-2 7M12 14.800l2 7"/>',
  walk: '<circle cx="13" cy="4" r="2.200"/><path d="M12.600 8.300l-1 6M12.500 8.800l-3.700 2-.8 3.200M12.500 8.800l2.300 3 2.800 1M11.600 14.300l2.700 3.200.6 4.300M11.600 14.300l-1.400 3.900-3 3.200"/>',
  run: '<circle cx="16" cy="4" r="2.200"/><path d="M14 8l-3 5.800M14 8H9.200l-2.200 3.400M14 8l1.700 3.300 3.800-.5M11 13.800l4.200 2-1.400 5.200M11 13.800L8.600 17.500H3.500"/>',
};

const round = (id: string, icon: string, tip: string, pressed = false) =>
  `<button class="ib round" id="${id}" type="button" data-tip="${esc(tip)}" aria-label="${esc(tip)}"${pressed ? ' aria-pressed="false"' : ''}>${svg(icon)}</button>`;
$('app').innerHTML = `
  <div id="curtain" role="slider" tabindex="0" aria-label="${t.curtainLabel}" aria-valuemin="0" aria-valuemax="100" hidden><span class="l">${t.real}<small>${t.estimated}</small></span><b>${svg(ICON.split)}</b><span class="r">${t.fantasy}</span></div>
  <header id="top">
    <button class="ib" id="up" type="button" data-tip="${t.takeOff}" aria-label="${t.takeOff}" hidden>${svg(ICON.back)}</button>
    <img id="sign" src="${signUrl}" alt="OneAppAhead">
    <div id="title"><h1></h1><p></p></div>
    <button class="ib" id="whole" type="button" data-tip="${t.wholeIsland}" aria-label="${t.wholeIsland}" hidden>${svg(ICON.zoom)}</button>
    <button class="ib" id="info" type="button" data-tip="${t.info}" aria-label="${t.info}">${svg(ICON.info)}</button>
  </header>
  <div id="notes"></div>
  <canvas id="mini" width="360" height="360" role="img" aria-label="${t.minimap}" hidden></canvas>
  <div id="figure" role="img" hidden></div>
  <div id="hint" role="status" hidden></div>
  <div id="load" hidden><p></p><div class="bar"><i></i></div></div>
  <div id="dim" class="fill" hidden></div><div id="arcs"></div><div id="value" hidden></div>
  <div id="sunbow" role="slider" tabindex="0" aria-label="${t.clock}" aria-valuemin="0" aria-valuemax="24" hidden></div>
  ${round('size', ICON.size, t.size)}${round('place', ICON.place, t.otherPlace)}${round('map', ICON.map, t.minimap, true)}${round('layer', ICON.curtain, t.curtain, true)}${round('time', ICON.sun, t.sun, true)}
  <button id="star" type="button"><svg viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#18e0f8"/><stop offset="1" stop-color="#7a5cff"/></linearGradient></defs><g class="ray"><path fill="url(#g)" d="M50 4C53 34 66 47 96 50 66 53 53 66 50 96 47 66 34 53 4 50 34 47 47 34 50 4Z"/><path fill="url(#g)" transform="rotate(45 50 50) scale(.62) translate(30.600 30.600)" d="M50 4C53 34 66 47 96 50 66 53 53 66 50 96 47 66 34 53 4 50 34 47 47 34 50 4Z"/></g><circle cx="50" cy="50" r="19" fill="#fff"/></svg><i></i></button>
  <p id="sources"></p>
  <div id="behind" class="fill" hidden></div><section id="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" hidden></section>
  <div id="tip" hidden></div><div id="toast" role="status" hidden></div>
  <div id="fail" class="fill" role="alert" hidden></div>`;

const cv = $<HTMLCanvasElement>('world'), over = $<HTMLCanvasElement>('over'), cx = over.getContext('2d')!;
const star = $('star'), value = $('value'), mini = $<HTMLCanvasElement>('mini'), bow = $('sunbow'), curtainEl = $('curtain');
cv.setAttribute('aria-label', t.worldLabel);

// ---------------------------------------------------------------- Zustand
type Mode = 'empty' | 'load' | 'island' | 'flight' | 'walk' | 'size';
let mode: Mode = 'empty';
const first = readParams();
let params: Params = first;
let stage: Stage | null = null;
let W = 1, H = 1, side = false, reach = 260;
let home: [number, number] = [0, 0], at: [number, number] = [0, 0], goal: [number, number] = [0, 0];
let w = 0; // 0 = Insel von außen, 1 = in der Welt
let flight: { t: number; down: boolean } | null = null;
const wish = { yaw: 0.6, pitch: 0.72, zoom: 1 };
let hours = parseInt(params.time) + parseInt(params.time.slice(3)) / 60;
let curtain = store.get('view') === 'real' ? 1 : 0, curtainGoal = curtain;
let target: { x: number; z: number; name: string } | null = null;
let landings: [number, number][] = [];
let sizeWish = params.r;
let auto = false, moving = false, bowOpen = false, days: [number, number][] = [];
const seen = { land: false, walk: false };
const keys = new Set<string>();
let grip: { x: number; y: number; id: number; lift: number } | null = null, drag: { spot: boolean } | null = null, noClick = 0;
let miniBase: HTMLCanvasElement | null = null, miniOn = store.get('minimap') === '1';
let abort: AbortController | null = null;

// ---------------------------------------------------------------- Anzeige
const write = (e: Element, s: string) => { if (e.textContent !== s) e.textContent = s; };
const nameAt = (x: number, z: number) => { const l = stage!.world!.labelAt(x, z); return l.name ?? t.kinds[l.kind]; };
const placeName = () => params.name || coordsText(params.lat, params.lon);

function layout() {
  // clientWidth statt innerWidth: Android-Chrome meldet dort zeitweise falsche Werte
  W = document.documentElement.clientWidth;
  H = document.documentElement.clientHeight;
  side = W > H && H < 560;
  const d = Math.min(devicePixelRatio, 2);
  over.width = W * d;
  over.height = H * d;
  cx.setTransform(d, 0, 0, d, 0, 0);
  stage?.resize(W, H, side);
  home = side ? [W - 58, H / 2 + 14] : [W / 2, H - 68];
  reach = side ? Math.min(W * 0.5, 300) : Math.min(H * 0.5, 300, W * 0.8);
  const slots: Record<string, number> = { size: -122, place: -68, map: -68, layer: 68, time: 122 };
  for (const [id, v] of Object.entries(slots)) {
    const low = H < 400 ? (Math.abs(v) > 100 ? 104 : 56) : Math.abs(v);
    $(id).style.left = (side ? home[0] : home[0] + v) + 'px';
    $(id).style.top = (side ? home[1] + Math.sign(v) * low : home[1]) + 'px';
  }
  bow.style.top = (side ? H - 112 : home[1] - 146) + 'px';
  bow.style.right = side ? '116px' : '0';
  $('sources').style.right = side ? '120px' : '0';
  if (!drag) goal = [...home];
  if (!at[0]) at = [...home];
  arcs();
  hint();
  wake(300);
}

function title() {
  const [h, p] = $('title').children;
  if (mode === 'walk' && stage?.world) {
    const me = stage.me;
    write(h, nameAt(me.x, me.z));
    write(p, `${t.dirs[((Math.round((-me.yaw / Math.PI) * 4) % 8) + 8) % 8]} · ${clockText(hours)} · ${t.rim(Math.max(0, Math.round(stage.world.radius - Math.hypot(me.x, me.z))))}`);
  } else if (mode === 'empty') {
    write(h, t.appTitle);
    write(p, '');
  } else {
    write(h, placeName());
    write(p, `${params.r} m · ${clockText(hours)}`);
  }
}

function setMode(m: Mode) {
  mode = m;
  const island = m === 'island', walk = m === 'walk';
  $('up').hidden = !walk;
  $('sign').hidden = walk;
  $('info').hidden = m === 'size';
  for (const id of ['place', 'size']) $(id).hidden = !island;
  for (const id of ['layer', 'time']) $(id).hidden = !(island || walk);
  $('map').hidden = !walk;
  $('dim').hidden = m !== 'size';
  $('load').hidden = m !== 'load';
  $('figure').hidden = !walk;
  $('whole').hidden = !(island && wish.zoom > 1.05);
  $('sources').hidden = m === 'empty' || m === 'size';
  mini.hidden = !(walk && miniOn);
  if (!(island || walk)) bowOpen = false;
  bow.hidden = !bowOpen;
  $('time').setAttribute('aria-pressed', String(bowOpen));
  star.classList.toggle('busy', m === 'load');
  star.classList.toggle('off', m === 'flight');
  if (!walk) { auto = false; keys.clear(); if (document.pointerLockElement === cv) document.exitPointerLock(); }
  setFigure('stand');
  symbol();
  arcs();
  hint();
  title();
  wake(400);
}

function symbol() {
  const k: keyof typeof STAR_ICON = mode === 'size' ? 'done' : mode === 'walk' ? (auto ? 'pause' : 'walk') : mode === 'load' ? 'cancel' : mode === 'empty' ? 'place' : 'land';
  const label = { land: t.land(target?.name ?? ''), walk: t.walk, pause: t.stop, done: t.sizeApply, cancel: t.cancelLoad, place: t.where }[k];
  if (star.dataset.k !== k) { star.dataset.k = k; star.querySelector('i')!.innerHTML = svg(STAR_ICON[k]); }
  star.setAttribute('aria-label', label);
  star.dataset.tip = label;
}

function setFigure(k: 'stand' | 'walk' | 'run' | 'back') {
  const e = $('figure');
  if (e.dataset.k === k) return;
  e.dataset.k = k;
  e.setAttribute('aria-label', t.poses[k]);
  e.innerHTML = svg(FIGURE[k === 'back' ? 'walk' : k]);
}

function hint() {
  $('figure').style.top = (side ? H - (bowOpen ? 150 : 48) : home[1]) + 'px';
  const e = $('hint');
  const s = drag || flight ? '' : mode === 'island' && !seen.land ? t.hintLand : mode === 'walk' && !seen.walk ? (side ? t.hintWalkSide : t.hintWalk) : '';
  e.hidden = !s;
  write(e, s);
  for (const el of [e, $('load')]) {
    el.style.left = side ? (W - 120) / 2 + 'px' : '50%';
    el.style.bottom = (side ? (bowOpen ? 118 : 28) : bowOpen ? 224 : 124) + 'px';
  }
}

function arcs() {
  const e = $('arcs');
  if (mode !== 'size') { e.innerHTML = ''; return; }
  if (!e.children.length)
    e.innerHTML = ARCS.map((r) => `<button type="button" data-r="${r}">${r} m</button>`).join('')
      + `<button type="button" class="step" data-d="-1" aria-label="${t.smaller}">−</button><button type="button" class="step" data-d="1" aria-label="${t.bigger}">+</button>`;
  for (const b of Array.from(e.children) as HTMLElement[]) {
    const r = b.dataset.r ? radiusToPx(+b.dataset.r, reach) : 0, d = +(b.dataset.d ?? 0);
    b.style.left = (side ? home[0] - r : home[0] + d * 88) + 'px';
    b.style.top = (side ? home[1] + d * 72 : home[1] - r) + 'px';
  }
}

let toastT = 0;
function toast(s: string, ms = 2600) {
  const e = $('toast');
  e.textContent = s;
  e.hidden = false;
  clearTimeout(toastT);
  toastT = window.setTimeout(() => (e.hidden = true), ms);
}
/** Meldung, die bleibt, bis man sie antippt (kurze wurden früher übersehen). */
function note(s: string) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = s;
  b.title = t.tapToClose;
  b.onclick = () => b.remove();
  $('notes').appendChild(b);
}
function showValue(s: string, x = at[0], y = at[1] - 48) {
  value.hidden = false;
  write(value, s);
  const b = value.offsetWidth / 2 + 8;
  value.style.left = clamp(x, b, Math.max(b, W - b)) + 'px';
  value.style.top = Math.max(100, y) + 'px';
}

// ---------------------------------------------------------------- Laden
function showLoad(s: LoadState, t0: number) {
  const sec = Math.round((performance.now() - t0) / 1000);
  const osm = `${t.osmLabel} ${s.vt === 'loading' || s.osmDone ? t.state[s.vt] : t.osmWaiting(s.osmHost ?? 'Overpass')}`;
  write($('load').firstElementChild!, s.building ? `${t.stepBuild} ${Math.round(s.built * 100)} %` : [`${t.stepElevation} ${s.elevation.join('/')}`, `${t.stepImagery} ${s.imagery.join('/')}`, osm, `${sec} s`].join('\n'));
  const k = s.building ? s.built : (s.elevation[0] / s.elevation[1] + s.imagery[0] / Math.max(1, s.imagery[1]) + (s.vt !== 'loading' ? 0.5 : 0) + (s.osmDone ? 0.5 : 0)) / 3;
  ($('load').querySelector('i') as HTMLElement).style.width = clamp(k) * 100 + '%';
}

/** Neue Welt laden. Die bisherige bleibt sichtbar, bis alle Daten da sind, und weicht vor dem Aufbau (Speicher). */
async function load(next: Params) {
  if (!stage) return;
  abort?.abort();
  const ctl = (abort = new AbortController());
  const before = params, hadWorld = !!stage.world;
  params = next;
  closeSheet();
  $('notes').innerHTML = '';
  setMode('load');
  const t0 = performance.now();
  let last: LoadState | null = null;
  const tick = setInterval(() => last && showLoad(last, t0), 1000);
  const src = IMAGERY_SOURCES.find((s) => s.id === next.src) ?? IMAGERY_SOURCES[0];
  try {
    const world = await createWorld(
      { center: { lat: next.lat, lon: next.lon }, radius: next.r, imagery: src, customUrl: next.url, maxTextureSize: stage.renderer.capabilities.maxTextureSize },
      (s) => {
        last = s;
        if (ctl !== abort) return;
        showLoad(s, t0);
        if (s.building && stage!.world) { stage!.setWorld(null); wake(100); }
      },
      ctl.signal,
    );
    if (ctl !== abort) return world.dispose();
    stage.setWorld(world);
    stage.setCollision(curtainGoal === 1);
    landings = [];
    seen.land = false;
    Object.assign(wish, { zoom: 1 });
    sizeWish = next.r;
    miniBase = null;
    writeParams(next);
    rememberPlace({ lat: next.lat, lon: next.lon, name: next.name });
    days = daylight(next.lat, next.lon);
    stage.setTime(hours, next.lat, next.lon);
    mark(0, 0);
    const own = next.url.replace(/^https?:\/\/([^/]+).*/, '$1');
    write($('sources'), [ELEVATION_ATTRIBUTION, OSM_ATTRIBUTION, world.stats.osmSource === 'openfreemap' ? VT_ATTRIBUTION : '', world.stats.lod2 ? LOD2_ATTRIBUTION : '', src.attribution || (next.src === 'custom' ? own : '')].filter(Boolean).join(' · '));
    if (world.stats.osmError) note(`${t.osmFailed} (${world.stats.osmError})`);
    if (world.stats.failedImageryTiles) note(t.tilesFailed(world.stats.failedImageryTiles));
    if (world.stats.failedElevationTiles) note(t.elevFailed(world.stats.failedElevationTiles));
    abort = null;
    setMode('island');
  } catch (e) {
    if (ctl !== abort) return;
    abort = null;
    sizeWish = before.r;
    const cancelled = (e as Error).name === 'AbortError';
    if (stage.world) { params = before; setMode('island'); }
    else { if (hadWorld || cancelled) params = before; setMode('empty'); }
    if (!cancelled) note(`${t.failed}: ${(e as Error).message ?? e}`);
  } finally {
    clearInterval(tick);
  }
}
const goTo = (p: Place) => load({ ...params, lat: p.lat, lon: p.lon, name: p.name });

// ---------------------------------------------------------------- Landen und Abheben
function mark(x: number, z: number) {
  const s = stage!, [a, b] = s.walker!.free(x, z);
  target = { x: a, z: b, name: nameAt(a, b) };
  s.ring.position.set(a, s.world!.surface(a, b) + 0.5, b);
}
function land() {
  if (!stage?.world || flight || !target) return;
  const me = stage.me;
  seen.land = true;
  me.x = target.x;
  me.z = target.z;
  me.y = stage.world.surface(me.x, me.z) + params.eye;
  me.yaw = stage.walker!.openView(me.x, me.z, stage.orbit.yaw);
  me.pitch = 0;
  landings.push([me.x, me.z]);
  stage.ring.visible = false;
  flight = { t: performance.now(), down: true };
  setMode('flight');
}
function takeOff() {
  if (!stage || flight || mode !== 'walk') return;
  const yaw = Math.atan2(Math.sin(stage.me.yaw), Math.cos(stage.me.yaw));
  stage.orbit.yaw = wish.yaw = yaw;
  flight = { t: performance.now(), down: false };
  setMode('flight');
}

// ---------------------------------------------------------------- Zeichnen: nur, wenn sich etwas tut
let awake = 0, frame = 0, lastT = 0, titleT = 0;
/** Hängen darf nichts: Ein verlorenes Bild wird nach kurzer Zeit neu angefordert. */
function wake(ms = 500) {
  const now = performance.now();
  if (frame && now - lastT > 1500) { cancelAnimationFrame(frame); frame = 0; }
  awake = Math.max(awake, now + ms);
  if (!frame && !document.hidden) { lastT = now; frame = requestAnimationFrame(tick); }
}
function tick(now: number) {
  frame = 0;
  try {
    if (!document.hidden && render(now)) frame = requestAnimationFrame(tick);
  } catch (e) {
    fail(t.broken, '', (e as Error).message);
  }
}
/** Ein Bild; gibt zurück, ob gleich noch eines nötig ist. */
function render(now: number): boolean {
  const dt = clamp((now - lastT) / 1000, 0.001, 0.1);
  lastT = now;
  const f = (a: number) => (calm ? 1 : 1 - (1 - a) ** (dt * 60)); // nach Zeit, nicht nach Bildern
  if (flight) {
    const k = clamp((now - flight.t) / (calm ? 1 : 2400));
    w = flight.down ? k : 1 - k;
    if (k >= 1) { const { down } = flight; flight = null; setMode(down ? 'walk' : 'island'); }
  }
  if (mode === 'walk') steer(dt);
  let busy = !!flight || auto || moving || !!drag;
  if (stage) {
    const o = stage.orbit;
    for (const k of ['yaw', 'pitch', 'zoom'] as const) {
      const d = wish[k] - o[k];
      if (Math.abs(d) > 0.0005) { o[k] += d * f(0.2); busy = true; } else o[k] = wish[k];
    }
    if (Math.abs(curtainGoal - curtain) > 0.002) { curtain += (curtainGoal - curtain) * f(0.22); busy = true; } else curtain = curtainGoal;
    stage.draw(w, curtain);
  }
  if (!drag) {
    if (Math.hypot(at[0] - goal[0], at[1] - goal[1]) > 0.3) { at = [at[0] + (goal[0] - at[0]) * f(0.2), at[1] + (goal[1] - at[1]) * f(0.2)]; busy = true; } else at = [...goal];
  }
  star.style.transform = `translate(${at[0]}px,${at[1]}px) scale(${mode === 'flight' ? 0.7 : 1})`;
  curtainEl.hidden = !stage?.world || mode === 'load' || (curtain < 0.001 && curtainGoal === 0);
  curtainEl.style.left = clamp(curtain * W, 24, W - 24) + 'px';
  curtainEl.classList.toggle('full', curtainGoal === 1);
  curtainEl.setAttribute('aria-valuenow', String(Math.round(curtain * 100)));
  drawOver();
  if (mode === 'walk') {
    if (now - titleT > 250) { titleT = now; title(); }
    if (!mini.hidden && stage?.world) drawMinimap(mini, (miniBase ??= buildMinimapBase(stage.world, mini.width)), stage.world.half, stage.me.x, stage.me.z, stage.me.yaw);
  }
  return busy || now < awake;
}

const bowPoint = (u: number): [number, number] => {
  const b = side ? W - 116 : W;
  return [28 + u * (b - 56), (side ? H - 40 : home[1] - 76) - (1 - (2 * u - 1) ** 2) * 26];
};
/** Bögen für Größe und Sonne sowie das Sternbild der eigenen Landungen. */
function drawOver() {
  cx.clearRect(0, 0, W, H);
  cx.lineCap = 'round';
  if (mode === 'size') {
    const c = side ? Math.PI : Math.PI * 1.5, spread = 1.15;
    for (const r of ARCS) {
      const px = radiusToPx(r, reach), gap = Math.asin(Math.min(0.9, 46 / px)), on = sizeWish >= r;
      const g = cx.createLinearGradient(0, 0, W, 0);
      g.addColorStop(0, '#18e0f8');
      g.addColorStop(1, '#9d86ff');
      cx.strokeStyle = on ? g : 'rgba(198,204,255,.8)';
      cx.lineWidth = on ? 5 : 2.5;
      for (const [a, b] of [[c - spread, c - gap], [c + gap, c + spread]]) { cx.beginPath(); cx.arc(home[0], home[1], px, a, b); cx.stroke(); }
    }
    const px = radiusToPx(sizeWish, reach);
    cx.fillStyle = '#ffd23f';
    for (const s of [-0.62, 0.62]) { cx.beginPath(); cx.arc(home[0] + Math.cos(c + s) * px, home[1] + Math.sin(c + s) * px, 7, 0, 7); cx.fill(); }
  }
  if (bowOpen) {
    const line = (a: number, b: number, color: string, width: number) => {
      cx.strokeStyle = color;
      cx.lineWidth = width;
      cx.beginPath();
      for (let i = 0; i <= 40; i++) cx.lineTo(...bowPoint((a + ((b - a) * i) / 40) / 24));
      cx.stroke();
    };
    line(0, 24, 'rgba(7,10,28,.75)', 13);
    line(0, 24, '#7d86d8', 5);
    for (const [a, b] of days) line(a, b, '#ffd23f', 5);
    const [x, y] = bowPoint(hours / 24), day = days.some(([a, b]) => hours >= a && hours <= b);
    cx.fillStyle = day ? '#ffd23f' : '#dfe4ff';
    cx.strokeStyle = '#070a1c';
    cx.lineWidth = 3;
    cx.beginPath(); cx.arc(x, y, 14, 0, 7); cx.fill(); cx.stroke();
    if (!day) { cx.fillStyle = '#7d86d8'; cx.beginPath(); cx.arc(x + 5, y - 3, 9, 0, 7); cx.fill(); }
  }
  if (mode === 'island' && landings.length) {
    // Form des Sternbilds = echte Lage der Landestellen zueinander, Norden oben
    const x0 = side ? 84 : W / 2, y0 = side ? 116 : 110, r = side ? 44 : 34, m = stage!.world!.radius;
    const P = landings.slice(-9).map((p): [number, number] => [x0 + (p[0] / m) * r * (side ? 1 : 2.6), y0 + (p[1] / m) * r]);
    cx.strokeStyle = 'rgba(255,226,130,.8)';
    cx.lineWidth = 1.5;
    cx.beginPath();
    for (const p of P) cx.lineTo(...p);
    cx.stroke();
    for (const [x, y] of P) {
      const g = cx.createRadialGradient(x, y, 0, x, y, 13);
      g.addColorStop(0, '#fff');
      g.addColorStop(0.2, 'rgb(255,226,130)');
      g.addColorStop(0.3, 'rgba(255,226,130,.35)');
      g.addColorStop(1, 'rgba(255,226,130,0)');
      cx.fillStyle = g;
      cx.beginPath(); cx.arc(x, y, 13, 0, 7); cx.fill();
    }
  }
}

// ---------------------------------------------------------------- Gehen
let edgeT = 0;
function steer(dt: number) {
  const s = stage!, me = s.me, K = (...k: string[]) => k.some((q) => keys.has(q));
  let v = 0, turn = 0, across = 0;
  if (K('KeyW', 'ArrowUp')) v = WALK;
  if (K('KeyS', 'ArrowDown')) v = -WALK * 0.75;
  if (K('KeyA')) across = -WALK * 0.9;
  if (K('KeyD')) across = WALK * 0.9;
  if (K('ShiftLeft', 'ShiftRight')) { v *= RUN / WALK; across *= 2; }
  if (K('ArrowLeft')) turn = 1.6;
  if (K('ArrowRight')) turn = -1.6;
  const stopAuto = () => { auto = false; symbol(); };
  if (v && auto) stopAuto();
  if (auto) v = WALK;
  if (drag) {
    // Stern als Lenkrad: nach oben (quer: nach links) gehen, weit ziehen rennen, seitlich abbiegen
    const x = at[0] - home[0], y = at[1] - home[1], r = Math.hypot(x, y);
    if (r > 22) {
      const ahead = side ? -x : -y, beside = side ? y : x, c = ahead / r;
      if (c > 0.15) v = r > 128 ? RUN : WALK * clamp(r / 62, 0.4, 1);
      else if (c < -0.6 && !side) v = -WALK * 0.75;
      turn = clamp((beside / 95) * 1.15 * (side ? 1 : -1), -1.7, 1.7);
      if (v) seen.walk = true;
    }
  }
  setFigure(v > 3 ? 'run' : v < 0 ? 'back' : v || across ? 'walk' : 'stand');
  me.yaw += turn * dt;
  moving = !!(v || turn || across);
  const goal = s.world!.surface(me.x, me.z, me.y - params.eye) + params.eye;
  if (!v && !across) { me.y = goal; return; }
  const went = s.walker!.walk(me, v, across, dt, params.eye);
  if (Math.hypot(me.x, me.z) > s.world!.radius - 1.2 && performance.now() > edgeT) {
    edgeT = performance.now() + 9000;
    toast(t.edge);
  }
  if (auto && !went) stopAuto();
}

// ---------------------------------------------------------------- Leitstern
function hold(el: Element, e: PointerEvent) {
  try { el.setPointerCapture(e.pointerId); } catch { /* Finger schon weg: ohne Festhalten weiter */ }
}
star.addEventListener('pointerdown', (e) => {
  if (mode === 'flight' || mode === 'load' || mode === 'empty') return;
  hold(star, e);
  grip = { x: e.clientX, y: e.clientY, id: e.pointerId, lift: mode === 'island' && e.pointerType === 'touch' ? 58 : 0 };
});
// Am Fenster hören, damit der Stern dem Finger auch ohne Festhalten folgt
addEventListener('pointermove', (e) => {
  if (!grip || grip.id !== e.pointerId || !stage) return;
  const far = Math.hypot(e.clientX - grip.x, e.clientY - grip.y);
  if (!drag) {
    if (far < 9) return;
    drag = { spot: false };
    if (mode === 'walk') auto = false;
    symbol();
    hideTip();
    hint();
  }
  at = [e.clientX, e.clientY];
  const away = Math.hypot(at[0] - home[0], at[1] - home[1]);
  if (mode === 'island') {
    at[1] -= grip.lift * clamp(far / 90); // über den Finger heben, damit die Landestelle zu sehen ist
    const p = away > 62 ? stage.pick(...at) : null;
    if (p) mark(...p);
    drag.spot = !!p;
    stage.ring.visible = !!p;
    showValue(p ? t.landHere(target!.name) : t.letGo);
  } else if (mode === 'size') {
    sizeWish = pxToRadius(away, reach);
    showValue(sizeText());
  }
  wake(200);
});
const sizeText = () => `${sizeWish} m${sizeWish >= 1000 ? ' · ' + t.sizeSlow : ''}`;
function release(e: PointerEvent, cancelled: boolean) {
  if (!grip || grip.id !== e.pointerId) return;
  grip = null;
  if (!drag) return;
  const { spot } = drag;
  drag = null;
  moving = false;
  value.hidden = true;
  noClick = performance.now() + 350;
  goal = [...home];
  if (stage) stage.ring.visible = false;
  if (mode === 'island' && spot && !cancelled) land();
  else if (mode === 'size') { if (cancelled) { sizeWish = params.r; setMode('island'); } else applySize(); }
  symbol();
  hint();
  wake(600);
}
addEventListener('pointerup', (e) => release(e, false));
addEventListener('pointercancel', (e) => release(e, true));
star.addEventListener('click', () => {
  if (performance.now() < noClick) return;
  if (mode === 'island') land();
  else if (mode === 'size') applySize();
  else if (mode === 'load') abort?.abort();
  else if (mode === 'empty') placeSheet();
  else if (mode === 'walk') { auto = !auto; if (auto) seen.walk = true; symbol(); hint(); wake(300); }
});

function applySize() {
  if (sizeWish === params.r) return setMode('island');
  load({ ...params, r: sizeWish });
}
$('size').onclick = () => { sizeWish = params.r; setMode('size'); };
$('dim').onclick = () => { sizeWish = params.r; setMode('island'); };
$('arcs').onclick = (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  if (b.dataset.r) { sizeWish = clampRadius(+b.dataset.r); applySize(); return; }
  sizeWish = stepRadius(sizeWish, +b.dataset.d! > 0 ? 1 : -1);
  toast(sizeText(), 1500);
  wake(200);
};
$('up').onclick = takeOff;

// ---------------------------------------------------------------- Gesten auf der Welt
const fingers = new Map<number, [number, number]>();
let swipe: { x: number; y: number; lx: number; ly: number; t: number; on: boolean } | null = null, pinch: { d: number; z: number } | null = null;
const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; };
const maxZoom = () => Math.max(3.2, params.r / 90);
function setZoom(z: number) {
  wish.zoom = clamp(z, 1, maxZoom());
  $('whole').hidden = wish.zoom < 1.05;
  wake(300);
}
$('whole').onclick = () => setZoom(1);
function look(dx: number, dy: number, k = 0.0052) {
  const me = stage!.me;
  me.yaw += dx * k;
  me.pitch = clamp(me.pitch + dy * k * 0.9, -1.4, 1.4);
}
cv.addEventListener('pointerdown', (e) => {
  if (!stage?.world || mode === 'flight') return;
  if (e.isPrimary) fingers.clear();
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
  hold(cv, e);
  if (fingers.size === 1) swipe = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, t: performance.now(), on: false };
  else if (fingers.size === 2) { swipe = null; pinch = { d: spread(), z: wish.zoom }; }
});
cv.addEventListener('pointermove', (e) => {
  if (document.pointerLockElement === cv) { look(-e.movementX, -e.movementY, 0.0022); wake(200); return; }
  if (!fingers.has(e.pointerId)) return;
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
  if (pinch && fingers.size > 1) { if (mode !== 'walk') setZoom((pinch.z * spread()) / pinch.d); return; }
  if (!swipe) return;
  if (!swipe.on) {
    // Ein wackliger Tipp darf die Ansicht nicht bewegen
    if (Math.hypot(e.clientX - swipe.x, e.clientY - swipe.y) < (mode === 'walk' ? 6 : 26)) return;
    swipe.on = true;
    swipe.lx = e.clientX;
    swipe.ly = e.clientY;
  }
  const dx = e.clientX - swipe.lx, dy = e.clientY - swipe.ly;
  swipe.lx = e.clientX;
  swipe.ly = e.clientY;
  if (mode === 'walk') look(dx, dy);
  else { wish.yaw -= dx * 0.008; wish.pitch = clamp(wish.pitch + dy * 0.006, 0.22, 1.35); }
  wake(200);
});
const lift = (e: PointerEvent) => {
  if (!fingers.delete(e.pointerId)) return;
  if (pinch) { pinch = null; fingers.clear(); return; }
  const g = swipe;
  swipe = null;
  if (!g || g.on || e.type !== 'pointerup' || performance.now() - g.t > 600) return;
  if (mode === 'walk' && e.pointerType === 'mouse') { cv.requestPointerLock?.(); return; }
  if (mode !== 'island') return;
  const p = stage!.pick(g.x, g.y);
  if (!p) return;
  mark(...p);
  stage!.ring.visible = true;
  symbol();
  toast(t.landMarked(target!.name));
  wake(300);
};
cv.addEventListener('pointerup', lift);
cv.addEventListener('pointercancel', lift);
cv.addEventListener('wheel', (e) => { e.preventDefault(); if (mode === 'island') setZoom(wish.zoom * Math.exp(-e.deltaY * 0.0012)); }, { passive: false });

addEventListener('keydown', (e) => {
  hideTip();
  const el = e.target as HTMLElement;
  if (e.key === 'Escape') {
    if (!$('sheet').hidden) return closeSheet();
    if (mode === 'size') return $('dim').click();
    if (mode === 'load') return abort?.abort();
    return takeOff();
  }
  if (el.matches?.('input,select,textarea,[role=slider]') || !$('sheet').hidden || e.ctrlKey || e.metaKey || e.altKey) return;
  const arrow = /^Arrow/.test(e.key);
  if (mode === 'walk') {
    keys.add(e.code);
    if (/^(Key[WASD]|Arrow)/.test(e.code)) seen.walk = true;
    if (arrow) e.preventDefault();
    hint();
    wake(200);
  } else if (mode === 'size' && arrow) {
    sizeWish = stepRadius(sizeWish, /Up|Right/.test(e.key) ? 1 : -1);
    toast(sizeText(), 1500);
    wake(200);
  } else if (mode === 'island' && arrow) {
    if (e.key === 'ArrowLeft') wish.yaw -= 0.2;
    if (e.key === 'ArrowRight') wish.yaw += 0.2;
    if (e.key === 'ArrowUp') wish.pitch = clamp(wish.pitch + 0.1, 0.22, 1.35);
    if (e.key === 'ArrowDown') wish.pitch = clamp(wish.pitch - 0.1, 0.22, 1.35);
    wake(300);
  }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

// ---------------------------------------------------------------- Vorhang (A-01)
function setCurtain(v: number) {
  curtainGoal = v;
  $('layer').setAttribute('aria-pressed', String(v > 0));
  stage?.setCollision(v === 1); // Erfundenes ist nur dort im Weg, wo man es sieht
  if (v === 1) { store.set('view', 'real'); toast(t.allReal); }
  if (v === 0) { store.set('view', 'fantasy'); toast(t.allFantasy, 1500); }
  wake(400);
}
$('layer').onclick = () => {
  if (curtainGoal > 0) return setCurtain(0);
  setCurtain(0.5);
};
let curtainHeld = false;
curtainEl.addEventListener('pointerdown', (e) => { hold(curtainEl, e); curtainHeld = true; });
addEventListener('pointermove', (e) => {
  if (!curtainHeld) return;
  const v = e.clientX / W;
  curtainGoal = curtain = v < 0.06 ? 0.0011 : v > 0.94 ? 1 : v;
  wake(200);
});
for (const n of ['pointerup', 'pointercancel'] as const)
  addEventListener(n, () => {
    if (!curtainHeld) return;
    curtainHeld = false;
    setCurtain(curtainGoal < 0.01 ? 0 : curtainGoal > 0.99 ? 1 : curtainGoal);
  });
curtainEl.addEventListener('keydown', (e) => {
  const d = { ArrowLeft: -0.05, ArrowRight: 0.05 }[e.key];
  if (d) setCurtain(clamp(Math.round((curtainGoal + d) * 20) / 20));
});

// ---------------------------------------------------------------- Uhrzeit
function setHours(h: number) {
  hours = clamp(Math.round(h * 12) / 12, 0, 24 - 1 / 12);
  bow.setAttribute('aria-valuenow', hours.toFixed(2));
  bow.setAttribute('aria-valuetext', clockText(hours));
  params.time = clockText(hours);
  stage?.setTime(hours, params.lat, params.lon);
  title();
  wake(200);
}
let bowHeld = false;
const bowMove = (e: PointerEvent) => {
  setHours(clamp((e.clientX - 28) / ((side ? W - 116 : W) - 56)) * 24);
  const [x, y] = bowPoint(hours / 24);
  showValue(clockText(hours), x, y - 24);
};
bow.addEventListener('pointerdown', (e) => { hold(bow, e); bowHeld = true; bowMove(e); });
addEventListener('pointermove', (e) => { if (bowHeld) bowMove(e); });
for (const n of ['pointerup', 'pointercancel'] as const)
  addEventListener(n, () => { if (!bowHeld) return; bowHeld = false; value.hidden = true; writeParams(params); });
bow.addEventListener('keydown', (e) => {
  const d = { ArrowLeft: -0.25, ArrowRight: 0.25 }[e.key];
  if (d) { setHours(hours + d); writeParams(params); }
});
$('time').onclick = () => {
  bowOpen = !bowOpen;
  bow.hidden = !bowOpen;
  $('time').setAttribute('aria-pressed', String(bowOpen));
  hint();
  wake(200);
};
const setMini = (on: boolean) => {
  miniOn = on;
  mini.hidden = !(on && mode === 'walk');
  $('map').setAttribute('aria-pressed', String(on));
  store.set('minimap', on ? '1' : '0');
  wake(200);
};
$('map').onclick = () => setMini(!miniOn);

// ---------------------------------------------------------------- Blätter von unten
let focusBack: HTMLElement | null = null;
function openSheet(head: string, html: string) {
  focusBack = document.activeElement as HTMLElement | null;
  const b = $('sheet');
  b.innerHTML = `<div class="head"><h2 id="sheet-title">${head}</h2><button class="ib" type="button" aria-label="${t.close}">${svg(ICON.close)}</button></div>${html}`;
  b.hidden = $('behind').hidden = false;
  b.style.transform = '';
  b.scrollTop = 0;
  const h = b.querySelector('.head') as HTMLElement, close = h.querySelector('button')!;
  close.onclick = closeSheet;
  let y: number | null = null;
  h.onpointerdown = (e) => { if (!(e.target as HTMLElement).closest('button')) { y = e.clientY; hold(h, e); } };
  h.onpointermove = (e) => { if (y !== null) b.style.transform = `translateY(${Math.max(0, e.clientY - y)}px)`; };
  h.onpointerup = h.onpointercancel = (e) => {
    if (y === null) return;
    if (e.clientY - y > 70) closeSheet(); else b.style.transform = '';
    y = null;
  };
  close.focus({ preventScroll: true });
}
function closeSheet() {
  if ($('sheet').hidden) return;
  $('sheet').hidden = $('behind').hidden = true;
  focusBack?.focus({ preventScroll: true });
}
$('behind').onclick = closeSheet;

function placeSheet() {
  openSheet(t.where, `
    <form id="search" class="row"><input name="q" type="search" placeholder="${t.searchPlaceholder}" aria-label="${t.where}" autocomplete="off" enterkeyhint="search"><button class="ib" type="submit" aria-label="${t.search}" data-tip="${t.search}">${svg(ICON.search)}</button></form>
    <p class="err" role="alert" hidden></p>
    <div id="results"></div>
    <button class="line" id="here" type="button">${svg(ICON.locate)}<b>${t.myLocation}</b></button>
    <details><summary>${t.coords}</summary><form id="coords" class="row"><label>${t.lat}<input name="lat" inputmode="decimal" value="${stage?.world ? params.lat : ''}"></label><label>${t.lon}<input name="lon" inputmode="decimal" value="${stage?.world ? params.lon : ''}"></label><button class="go" type="submit">${t.go}</button></form></details>`);
  const err = $('sheet').querySelector('.err') as HTMLElement, box = $('results');
  const say = (s: string) => { err.hidden = !s; err.textContent = s; };
  const list = (head: string, items: (Place & { sub: string })[]) => {
    box.innerHTML = head ? `<h3>${head}</h3>` : '';
    for (const p of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'place';
      b.innerHTML = `<b>${esc(p.name || coordsText(p.lat, p.lon))}</b><span>${esc(p.sub)}</span>`;
      b.onclick = () => goTo(p);
      box.appendChild(b);
    }
  };
  const recent = recentPlaces();
  if (recent.length) list(t.recent, recent.map((p) => ({ ...p, sub: p.name ? coordsText(p.lat, p.lon) : '' })));
  // Ortssuche über Nominatim (Nutzungsrichtlinie: nur auf ausdrückliche Anfrage, keine Autovervollständigung)
  $<HTMLFormElement>('search').onsubmit = async (e) => {
    e.preventDefault();
    const q = (new FormData(e.target as HTMLFormElement).get('q') as string).trim();
    if (!q) return;
    say('');
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=${lang}&q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new Error('Nominatim HTTP ' + res.status);
      const found = (await res.json()) as { lat: string; lon: string; name?: string; display_name: string }[];
      if (!box.isConnected) return;
      list('', found.map((r) => {
        const parts = r.display_name.split(', '), name = r.name || parts[0];
        return { lat: +r.lat, lon: +r.lon, name, sub: parts.filter((s) => s !== name).join(', ') };
      }));
      if (!found.length) say(t.noResults);
    } catch (x) {
      say((x as Error).message);
    }
  };
  $('here').onclick = () => {
    if (!navigator.geolocation) return say(t.locationDenied);
    navigator.geolocation.getCurrentPosition(
      (pos) => { if (box.isConnected && !$('sheet').hidden) goTo({ lat: +pos.coords.latitude.toFixed(6), lon: +pos.coords.longitude.toFixed(6), name: '' }); },
      () => say(t.locationDenied), // Design D-05: Verweigerung erklären
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };
  $<HTMLFormElement>('coords').onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement), n = (k: string) => parseFloat(String(f.get(k)).replace(',', '.'));
    if (!validPlace(n('lat'), n('lon'))) return say(t.invalidCoords);
    goTo({ lat: n('lat'), lon: n('lon'), name: '' });
  };
}
$('place').onclick = placeSheet;

$('info').onclick = () => {
  const st = stage?.world?.stats;
  openSheet(t.appTitle, `
    <dl>${t.help.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>
    <h3>${t.settings}</h3>
    <form id="settings">
      <label>${t.imagery}<select name="src">${IMAGERY_SOURCES.map((s) => `<option value="${s.id}"${s.id === params.src ? ' selected' : ''}>${esc(s.label[lang])}</option>`).join('')}</select></label>
      <label data-custom${params.src === 'custom' ? '' : ' hidden'}>${t.customUrl}<input name="url" type="url" value="${esc(params.url)}" placeholder="https://…/{z}/{x}/{y}.png"></label>
      <label>${t.eyeHeight}<input name="eye" type="number" min="0.3" max="50" step="0.1" value="${params.eye}" inputmode="decimal"></label>
      <button class="go" type="submit">${t.apply}</button>
    </form>
    <h3>${t.sources}</h3>
    ${st ? `<p>${t.stats(st.buildings, st.trees)}${st.osmSource ? ' · ' + t.osmSourceLabel(st.osmSource) : ''}</p>` : ''}
    <p>${[ELEVATION_ATTRIBUTION, OSM_ATTRIBUTION, VT_ATTRIBUTION, LOD2_ATTRIBUTION, 'Nominatim', ...IMAGERY_SOURCES.map((s) => s.attribution).filter(Boolean)].join(' · ')}</p>`);
  const form = $<HTMLFormElement>('settings'), src = form.elements.namedItem('src') as HTMLSelectElement;
  src.onchange = () => ((form.querySelector('[data-custom]') as HTMLElement).hidden = src.value !== 'custom');
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(form), next = { ...params, src: src.value, url: String(f.get('url')).trim(), eye: clamp(parseFloat(String(f.get('eye')).replace(',', '.')) || 1.5, 0.3, 50) };
    const ground = next.src !== params.src || (next.src === 'custom' && next.url !== params.url);
    closeSheet();
    if (!stage?.world) { params = next; return; }
    if (ground && (mode === 'island' || mode === 'walk')) { w = 0; load(next); return; }
    params = next;
    writeParams(params);
    wake(300);
  };
};

// ---------------------------------------------------------------- Tooltips: langes Drücken oder Zeigen (D-01)
let tipT = 0, tipShown = false;
function hideTip() { clearTimeout(tipT); $('tip').hidden = true; }
function showTip(b: HTMLElement) {
  const e = $('tip'), r = b.getBoundingClientRect();
  e.textContent = b.dataset.tip!;
  e.hidden = false;
  const q = e.offsetWidth / 2 + 8;
  e.style.left = clamp(r.left + r.width / 2, q, Math.max(q, W - q)) + 'px';
  e.style.top = (r.top < 90 ? r.bottom + 48 : r.top - 8) + 'px';
}
const tipOf = (e: Event) => (e.target as Element).closest?.<HTMLElement>('[data-tip]') ?? null;
addEventListener('pointerdown', (e) => {
  tipShown = false;
  hideTip();
  const b = tipOf(e);
  if (b) tipT = window.setTimeout(() => { if (!drag) { showTip(b); tipShown = true; } }, 480);
}, true);
for (const n of ['pointerup', 'pointercancel'] as const) addEventListener(n, hideTip, true);
addEventListener('click', (e) => {
  if (tipShown && e.detail && tipOf(e)) { e.stopPropagation(); e.preventDefault(); }
  tipShown = false;
}, true);
addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse') return;
  hideTip();
  const b = tipOf(e);
  if (b && !drag && !e.buttons) tipT = window.setTimeout(() => showTip(b), 450);
});
addEventListener('contextmenu', (e) => { if (!(e.target as Element).closest('input')) e.preventDefault(); });

// ---------------------------------------------------------------- Start, Rückkehr, Fehler
const LIGHT = 'worlds.light';
function lightWanted(set?: boolean): boolean {
  try { if (set) sessionStorage.setItem(LIGHT, '1'); return sessionStorage.getItem(LIGHT) === '1'; } catch { return false; }
}
function fail(head: string, text: string, why: string, again: () => void = () => location.reload()) {
  const e = $('fail');
  e.hidden = false;
  e.innerHTML = `<div><h2>${esc(head)}</h2><p>${esc(text)}</p><button class="go" type="button">${t.retry}</button>${why ? `<p class="why">${esc(t.reason(why))}</p>` : ''}</div>`;
  e.querySelector('button')!.onclick = () => { e.hidden = true; again(); };
}
function lost() {
  lightWanted(true);
  fail(t.lost, t.lostText, '');
}
function backAgain() {
  keys.clear();
  if (document.hidden) return;
  if (stage?.renderer.getContext().isContextLost()) return lost();
  cancelAnimationFrame(frame);
  frame = 0;
  wake(400);
}
document.addEventListener('visibilitychange', backAgain);
addEventListener('pageshow', backAgain);
addEventListener('focus', backAgain);
cv.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (stage) lost(); });
new ResizeObserver(layout).observe(document.documentElement);
// Ein anderer Link in derselben Seite: dessen Ort laden
addEventListener('hashchange', () => {
  const p = readParams();
  if (!p.known || !stage) return;
  w = 0;
  flight = null;
  setHours(parseInt(p.time) + parseInt(p.time.slice(3)) / 60);
  load(p);
});

async function start() {
  layout();
  setMode('empty');
  setMini(miniOn);
  $('layer').setAttribute('aria-pressed', String(curtainGoal > 0));
  try {
    const { renderer, light } = await openRenderer(cv, lightWanted());
    stage = new Stage(renderer, light, () => wake(200));
  } catch (e) {
    return fail(t.no3d, t.no3dText, (e as Error).message, start);
  }
  // Für automatische Tests/Fehlersuche erreichbar
  (window as unknown as { __worlds: unknown }).__worlds = { stage, state: () => ({ mode, w, hours, curtain, auto, running: !!frame, params, target }) };
  layout();
  setHours(hours);
  if (first.known) load(first); else placeSheet();
}
start();
