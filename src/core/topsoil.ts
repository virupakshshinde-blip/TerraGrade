// Topsoil rescue map: where the planned cut takes off the good soil, a flatter cut there, and what to test and spread afterwards.
// The app never suggests a dose: rates are typed by the user, from a soil test.
import { cellCenter, type Grid, type Pt } from './grid';
import { MIN_CROP } from './cropHealth';
import { tr } from './i18n';
import { ACRE } from './units';

// ---------- classes ----------

/** What the cut does to the topsoil. 0 is outside the field. */
export const KEPT = 1, LIGHT = 2, THIN = 3, BARE = 4;
export const GROUND = [BARE, THIN, LIGHT, KEPT] as const;
/** Cuts up to this are within what any grader leaves, so they count as not cut. */
export const NO_CUT = 0.02;

const KEY: Record<number, string> = { [KEPT]: 'fill_or_no_cut', [LIGHT]: 'light_cut', [THIN]: 'half_or_more_topsoil_cut', [BARE]: 'all_topsoil_cut' };
export const groundName = (c: number) => (c === BARE ? tr('All topsoil cut off') : c === THIN ? tr('Half or more cut off') : c === LIGHT ? tr('Light cut') : tr('Fill or no cut'));

/** Class of every cell from design minus ground (positive = fill) and how deep the topsoil goes, m. */
export function topsoilClasses(cutfill: Float32Array, depth: number): Uint8Array {
  const e = 1e-6;
  return Uint8Array.from(cutfill, (d) => (Number.isNaN(d) ? 0 : -d >= depth - e ? BARE : -d >= depth / 2 - e ? THIN : -d > NO_CUT ? LIGHT : KEPT));
}

/** 1 where the design cuts more than 5 cm. Takes design minus ground, as above. */
export const plannedCut = (cutfill: Float32Array): Uint8Array => Uint8Array.from(cutfill, (d) => (d < -0.0501 ? 1 : 0));

/** area: m² by class. save: m³ of topsoil lying where half or more of it would go. */
export interface TopsoilStats { area: number[]; field: number; maxCut: number; save: number }

export function topsoilStats(g: Grid, cutfill: Float32Array, cls: Uint8Array, depth: number): TopsoilStats {
  const area = [0, 0, 0, 0, 0], a = g.cell * g.cell;
  let maxCut = 0;
  for (let k = 0; k < cls.length; k++) if (cls[k]) { area[cls[k]] += a; if (-cutfill[k] > maxCut) maxCut = -cutfill[k]; }
  return { area, field: area[1] + area[2] + area[3] + area[4], maxCut, save: (area[THIN] + area[BARE]) * depth };
}

export interface DeepPatch { at: Pt; area: number; maxCut: number }

/** Joined-up ground that loses all its topsoil, biggest first. `at` is where the cut is deepest. */
export function deepPatches(g: Grid, cutfill: Float32Array, cls: Uint8Array, minArea = 200): DeepPatch[] {
  const seen = new Uint8Array(cls.length), out: DeepPatch[] = [];
  for (let s = 0; s < cls.length; s++) {
    if (cls[s] !== BARE || seen[s]) continue;
    const q = [s];
    seen[s] = 1;
    let deep = s;
    for (let n = 0; n < q.length; n++) {
      const k = q[n], i = k % g.w, j = (k - i) / g.w;
      if (cutfill[k] < cutfill[deep]) deep = k;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const ii = i + di, jj = j + dj, m = jj * g.w + ii;
        if (ii >= 0 && jj >= 0 && ii < g.w && jj < g.h && cls[m] === BARE && !seen[m]) { seen[m] = 1; q.push(m); }
      }
    }
    const area = q.length * g.cell * g.cell;
    if (area >= minArea) out.push({ at: cellCenter(g, deep % g.w, Math.floor(deep / g.w)), area, maxCut: -cutfill[deep] });
  }
  return out.sort((a, b) => b.area - a.area);
}

// ---------- soil samples ----------

/** One bag for the lab: `cores` are the spots to mix together, in walking order. */
export interface SoilSample { id: string; cls: number; area: number; cores: Pt[] }

export const CORES = 12;
const BAG_AREA = 8e4; // one bag for about 8 ha (20 ac) at most, three bags to a class
const MIN_AREA = 400;
const hyp = Math.hypot;

/** Group points into n compact bunches (k-means from far-apart starts, so the same field always gives the same answer). */
function bunches(pts: Pt[], n: number): Pt[] {
  const few = pts.filter((_, k) => k % Math.ceil(pts.length / 3000) === 0), c: Pt[] = [few[0]];
  const d = few.map(() => Infinity);
  while (c.length < Math.min(n, few.length)) {
    const last = c[c.length - 1];
    let far = 0;
    few.forEach((p, k) => { d[k] = Math.min(d[k], hyp(p[0] - last[0], p[1] - last[1])); if (d[k] > d[far]) far = k; });
    c.push(few[far]);
  }
  for (let it = 0; it < 12; it++) {
    const s = c.map(() => [0, 0, 0]);
    for (const p of few) { const q = s[nearest(p, c)]; q[0] += p[0]; q[1] += p[1]; q[2]++; }
    s.forEach((q, k) => { if (q[2]) c[k] = [q[0] / q[2], q[1] / q[2]]; });
  }
  return c;
}
function nearest(p: Pt, list: Pt[]): number {
  let b = 0, bd = Infinity;
  for (let k = 0; k < list.length; k++) { const d = (p[0] - list[k][0]) ** 2 + (p[1] - list[k][1]) ** 2; if (d < bd) { bd = d; b = k; } }
  return b;
}

/** Where to take soil, deepest cuts first. Ground with a different cut never goes in the same bag. */
export function soilSamples(g: Grid, cls: Uint8Array): SoilSample[] {
  const out: SoilSample[] = [], a = g.cell * g.cell;
  for (const c of GROUND) {
    const all: Pt[] = [], inner: Pt[] = [];
    for (let k = 0; k < cls.length; k++) {
      if (cls[k] !== c) continue;
      const i = k % g.w, j = Math.floor(k / g.w), p = cellCenter(g, i, j);
      all.push(p);
      // keep off the line between two kinds of ground where there is room to
      if (i > 0 && j > 0 && i < g.w - 1 && j < g.h - 1 && cls[k - 1] === c && cls[k + 1] === c && cls[k - g.w] === c && cls[k + g.w] === c) inner.push(p);
    }
    if (all.length * a < MIN_AREA) continue;
    const mid = bunches(all, Math.min(3, Math.ceil((all.length * a) / BAG_AREA)));
    const mine = mid.map(() => ({ n: 0, in: [] as Pt[], all: [] as Pt[] }));
    for (const p of all) { const q = mine[nearest(p, mid)]; q.n++; q.all.push(p); }
    for (const p of inner) mine[nearest(p, mid)].in.push(p);
    for (const m of mine) {
      if (!m.n) continue;
      const from = m.in.length >= 4 * CORES ? m.in : m.all, left = new Set(from), cores: Pt[] = [];
      for (const q of bunches(from, CORES)) { const l = [...left]; if (!l.length) break; const p = l[nearest(q, l)]; left.delete(p); cores.push(p); }
      // walk to the nearest spot not yet visited
      const walk: Pt[] = [cores.shift()!];
      while (cores.length) walk.push(cores.splice(nearest(walk[walk.length - 1], cores), 1)[0]);
      out.push({ id: String.fromCharCode(65 + out.length), cls: c, area: m.n * a, cores: walk });
    }
  }
  return out;
}

type ToLonLat = (p: Pt) => Pt;
export const samplesCsv = (s: SoilSample[], ll: ToLonLat) => ['sample,spot,ground,lat,lon',
  ...s.flatMap((q) => q.cores.map((p, n) => { const [lon, lat] = ll(p); return [q.id, n + 1, KEY[q.cls], lat.toFixed(7), lon.toFixed(7)].join(','); }))].join('\n');
export const samplesGeoJson = (s: SoilSample[], ll: ToLonLat) => JSON.stringify({
  type: 'FeatureCollection',
  features: s.flatMap((q) => q.cores.map((p, n) => ({ type: 'Feature', properties: { sample: q.id, spot: n + 1, ground: KEY[q.cls] }, geometry: { type: 'Point', coordinates: ll(p).map((v) => +v.toFixed(7)) } }))),
});

// ---------- spreading ----------

/** kg/m² in one typed unit: tonnes a hectare, or short tons an acre. */
export const RATE_KG_M2 = { metric: 0.1, us: 907.18474 / ACRE };

/** Area spread (m², by class) and the whole load in kg. Rates are kg/m² by class. */
export function rateTotals(g: Grid, cls: Uint8Array, rates: number[]): { area: number[]; kg: number } {
  const area = [0, 0, 0, 0, 0];
  for (const c of cls) if (c && rates[c] > 0) area[c] += g.cell * g.cell;
  return { area, kg: area.reduce((t, m2, c) => t + m2 * rates[c], 0) };
}

export interface RateCell { ring: Pt[]; rate: number; /** field ground inside, m² */ area: number }

/** The rates as blocks as wide as the spreader, each the mean of the field ground in it. Blocks side by side with one rate are joined. */
export function rateCells(g: Grid, cls: Uint8Array, rates: number[], width: number): RateCell[] {
  const s = Math.max(1, Math.round(width / g.cell)), out: RateCell[] = [];
  for (let j = 0; j < g.h; j += s) {
    let run: { i0: number; i1: number; rate: number; area: number } | null = null;
    const j1 = Math.min(g.h, j + s), y0 = g.yTop - j * g.cell, y1 = g.yTop - j1 * g.cell;
    const flush = () => {
      if (run && run.rate > 0) { const a = g.x0 + run.i0 * g.cell, b = g.x0 + run.i1 * g.cell; out.push({ ring: [[a, y0], [b, y0], [b, y1], [a, y1]], rate: run.rate, area: run.area }); }
      run = null;
    };
    for (let i = 0; i < g.w; i += s) {
      const i1 = Math.min(g.w, i + s);
      let n = 0, sum = 0;
      for (let jj = j; jj < j1; jj++) for (let ii = i; ii < i1; ii++) { const c = cls[jj * g.w + ii]; if (c) { n++; sum += rates[c]; } }
      const rate = n ? sum / n : 0, area = n * g.cell * g.cell;
      const r = run as { i0: number; i1: number; rate: number; area: number } | null;
      if (r && n && Math.abs(r.rate - rate) < 1e-9) { r.i1 = i1; r.area += area; } else { flush(); run = n ? { i0: i, i1, rate, area } : null; }
    }
    flush();
  }
  return out;
}

// ---------- afterwards ----------

export interface CutPoint { date: string; /** greenness of the ground that lost topsoil, and of the rest */ on: number; rest: number }
export interface CaughtUp { state: 'level' | 'behind'; date: string; on: number; rest: number }

/** Cut ground against the rest on the greenest clear date after the work, when a weak crop shows best. Null with nothing to judge. */
export function caughtUp(points: CutPoint[], done: string): CaughtUp | null {
  if (!done) return null;
  const p = points.filter((q) => q.date > done && q.on >= 0 && q.rest >= MIN_CROP).reduce<CutPoint | null>((b, q) => (!b || q.rest > b.rest ? q : b), null);
  return p && { state: p.on >= 0.93 * p.rest ? 'level' : 'behind', date: p.date, on: p.on, rest: p.rest };
}

// ---------- kept with the field ----------

export interface TopsoilSettings {
  /** How deep the good soil goes, m. */
  depth: number;
  product: string;
  /** kg/m² by class, 0 until the user types one. */
  rates: number[];
  /** Spreader width, m. */
  width: number;
  /** Day the levelling was finished, or ''. */
  done: string;
}
export const DEFAULT_TOPSOIL: TopsoilSettings = { depth: 0.1524, product: '', rates: [0, 0, 0, 0, 0], width: 12.192, done: '' };

/** Settings read back from a save, or undefined if missing or not valid (storage can be edited). */
export function validTopsoil(x: unknown): TopsoilSettings | undefined {
  const q = x as TopsoilSettings;
  const ok = (v: unknown, lo: number, hi: number) => typeof v === 'number' && v >= lo && v <= hi;
  if (!q || typeof q !== 'object' || !ok(q.depth, 0.03, 2) || !ok(q.width, 1, 100) || typeof q.product !== 'string') return undefined;
  if (!Array.isArray(q.rates) || q.rates.length !== 5 || !q.rates.every((r) => ok(r, 0, 1000))) return undefined;
  const done = typeof q.done === 'string' && /^\d{4}-\d\d-\d\d$/.test(q.done) && !Number.isNaN(Date.parse(q.done)) ? q.done : '';
  return { depth: q.depth, product: q.product.slice(0, 40), rates: [...q.rates], width: q.width, done };
}
