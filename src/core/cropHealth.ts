// Crop health from the same free Sentinel-2 pictures as the flood maps: greenness (NDVI) over the field, weak patches,
// what those patches share (low spots, planned cut), and how ground that was flooded comes back.
import { fromUrl } from 'geotiff';
import type { Grid, Pt } from './grid';
import { fitAffine, F_FLOOD, Scene } from './flood';
import { tr } from './i18n';

/** NDVI = (near infrared − red) / (near infrared + red). Bare soil about 0.1 to 0.2, dense crop 0.8 and up, water below 0.1. */
export function ndvi(red: number, nir: number): number {
  const r = Math.max(0, red), n = Math.max(0, nir);
  return r + n > 0 ? (n - r) / (n + r) : NaN;
}

/** Scene classes that show the ground: plants, bare soil, water, unclassified. Everything else is cloud, shadow, snow or no data. */
const clearClass = (scl: number) => scl >= 4 && scl <= 7;

export interface GreenWindow { w: number; h: number; x0: number; yTop: number; cell: number; ndvi: Float32Array }

/** Greenness of one picture over a box in its own UTM (metres), 10 m pixels, NaN where cloud hides the ground. */
export async function readGreen(sc: Scene, box: [number, number, number, number], signal?: AbortSignal): Promise<GreenWindow> {
  if (!sc.red || !sc.nir) throw new Error(tr('this picture has no red or near-infrared band'));
  const open = async (url: string) => (await fromUrl(url, {}, signal)).getImage();
  const [iS, iR, iN] = await Promise.all([open(sc.scl), open(sc.red.url), open(sc.nir.url)]);
  const [ox, oy] = iS.getOrigin(), res = iS.getResolution()[0]; // 20 m
  const c0 = Math.max(0, Math.floor((box[0] - ox) / res)), c1 = Math.min(iS.getWidth(), Math.ceil((box[2] - ox) / res));
  const r0 = Math.max(0, Math.floor((oy - box[3]) / res)), r1 = Math.min(iS.getHeight(), Math.ceil((oy - box[1]) / res));
  if (c1 <= c0 || r1 <= r0) throw new Error(tr('the field is outside this picture'));
  if (c1 - c0 > 1500 || r1 - r0 > 1500) throw new Error(tr('the area is too big for one picture read'));
  const f = Math.round(res / iR.getResolution()[0]), w = (c1 - c0) * f, h = (r1 - r0) * f;
  const read = async (img: typeof iS, m: number) => (await img.readRasters({ window: [c0 * m, r0 * m, c1 * m, r1 * m], width: w, height: h, samples: [0], interleave: true, resampleMethod: 'nearest', signal })) as unknown as ArrayLike<number>;
  const [scl, red, nir] = await Promise.all([read(iS, 1), read(iR, f), read(iN, f)]);
  return { w, h, x0: ox + c0 * res, yTop: oy - r0 * res, cell: res / f, ndvi: greenness(scl, red, nir, sc) };
}

export function greenness(scl: ArrayLike<number>, red: ArrayLike<number>, nir: ArrayLike<number>, sc: Pick<Scene, 'red' | 'nir'>): Float32Array {
  const out = new Float32Array(scl.length).fill(NaN), R = sc.red!, N = sc.nir!;
  for (let k = 0; k < out.length; k++)
    if (clearClass(scl[k]) && red[k] && nir[k]) out[k] = ndvi(red[k] * R.scale + R.offset, nir[k] * N.scale + N.offset);
  return out;
}

/** Greenness on the field grid (the picture pixel each cell centre falls in). */
export function greenToGrid(g: Grid, win: GreenWindow, toPic: (x: number, y: number) => Pt): Float32Array {
  const [a, b, c, d, e, f] = fitAffine(g, toPic);
  const out = new Float32Array(g.w * g.h).fill(NaN);
  for (let j = 0; j < g.h; j++) {
    const y = g.yTop - (j + 0.5) * g.cell;
    for (let i = 0; i < g.w; i++) {
      const x = g.x0 + (i + 0.5) * g.cell;
      const ci = Math.floor((a * x + b * y + c - win.x0) / win.cell), cj = Math.floor((win.yTop - (d * x + e * y + f)) / win.cell);
      if (ci >= 0 && cj >= 0 && ci < win.w && cj < win.h) out[j * g.w + i] = win.ndvi[cj * win.w + ci];
    }
  }
  return out;
}

/**
 * The field without its outer 10 m: a satellite pixel on the edge is part road, bund or neighbour. A field too narrow
 * for that (less than 30% left) is used whole.
 */
export function innerMask(g: Grid, mask: Uint8Array, edge = 10): { mask: Uint8Array; trimmed: boolean } {
  const r = Math.round(edge / g.cell), { w, h } = g;
  if (r < 1) return { mask, trimmed: false };
  const across = new Uint8Array(w * h), out = new Uint8Array(w * h);
  const pass = (src: Uint8Array, dst: Uint8Array, lines: number, len: number, at: (l: number, k: number) => number) => {
    for (let l = 0; l < lines; l++) {
      let run = 0; // cells in a row that are inside, ending at k
      for (let k = 0; k < len; k++) {
        run = src[at(l, k)] ? run + 1 : 0;
        if (run >= 2 * r + 1) dst[at(l, k - r)] = 1;
      }
    }
  };
  pass(mask, across, h, w, (l, k) => l * w + k);
  pass(across, out, w, h, (l, k) => k * w + l);
  let n = 0, m = 0;
  for (let k = 0; k < out.length; k++) { n += out[k]; m += mask[k]; }
  return n >= 0.3 * m ? { mask: out, trimmed: true } : { mask, trimmed: false };
}

const quantile = (s: Float32Array, q: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN);
function sorted(v: Float32Array, keep: (k: number) => boolean): Float32Array {
  const a: number[] = [];
  for (let k = 0; k < v.length; k++) if (!Number.isNaN(v[k]) && keep(k)) a.push(v[k]);
  return Float32Array.from(a).sort();
}
export const medianWhere = (v: Float32Array, keep: (k: number) => boolean) => quantile(sorted(v, keep), 0.5);

export interface GreenStats { clear: number; median: number; p10: number; p90: number; /** where the greenest quarter of the field starts */ good: number }

export function greenStats(v: Float32Array, mask: Uint8Array): GreenStats {
  const s = sorted(v, (k) => !!mask[k]);
  let n = 0;
  for (let k = 0; k < mask.length; k++) n += mask[k];
  return { clear: n ? s.length / n : 0, median: quantile(s, 0.5), p10: quantile(s, 0.1), p90: quantile(s, 0.9), good: quantile(s, 0.75) };
}

export const C_NONE = 0, C_OK = 1, C_WEAK = 2, C_POOR = 3;
/** Below this the field is bare, just sown or under water all over, and patches mean little. */
export const MIN_CROP = 0.35;

/**
 * Weak = under 80% of the field's own good part, poor = under 60%. Measured against the same field on the same day, so the crop,
 * its age and the haze cancel out. Null when even the good part is hardly green.
 */
export function weakClasses(v: Float32Array, mask: Uint8Array, s: GreenStats): Uint8Array | null {
  if (!(s.good >= MIN_CROP)) return null;
  const out = new Uint8Array(v.length);
  for (let k = 0; k < v.length; k++) if (mask[k] && !Number.isNaN(v[k])) out[k] = v[k] < 0.6 * s.good ? C_POOR : v[k] < 0.8 * s.good ? C_WEAK : C_OK;
  return out;
}

export interface WeakPatch {
  area: number; // m²
  at: Pt; // a spot inside the patch, near its middle
  median: number;
  poorShare: number;
  /** share of the patch in low spots, and in ground the plan cuts; NaN when not known */
  low: number;
  cut: number;
  /** pictures in which most of the patch was weak, out of those that saw it with a crop standing */
  weakOn: number;
  seenOn: number;
}

export interface PatchInput {
  v: Float32Array;
  cls: Uint8Array;
  /** weak classes of the other usable pictures (this one included) */
  all: Uint8Array[];
  low?: Uint8Array | null;
  cut?: Uint8Array | null;
}

/** Joined-up weak ground, biggest first. Under 300 m² (three pixels) is left out as noise. */
export function weakPatches(g: Grid, p: PatchInput, minArea = 300): WeakPatch[] {
  const { w, h } = g, n = w * h, a = g.cell * g.cell, seen = new Uint8Array(n), out: WeakPatch[] = [];
  const weak = (c: number) => c === C_WEAK || c === C_POOR;
  for (let s = 0; s < n; s++) {
    if (seen[s] || !weak(p.cls[s])) continue;
    const cells = [s]; seen[s] = 1;
    for (let q = 0; q < cells.length; q++) {
      const k = cells[q], i = k % w;
      for (const m of [i > 0 ? k - 1 : -1, i < w - 1 ? k + 1 : -1, k - w, k + w < n ? k + w : -1])
        if (m >= 0 && !seen[m] && weak(p.cls[m])) { seen[m] = 1; cells.push(m); }
    }
    if (cells.length * a < minArea) continue;
    let si = 0, sj = 0;
    for (const k of cells) { si += k % w; sj += Math.floor(k / w); }
    si /= cells.length; sj /= cells.length;
    const d2 = (k: number) => (k % w - si) ** 2 + (Math.floor(k / w) - sj) ** 2;
    const mid = cells.reduce((b, k) => (d2(k) < d2(b) ? k : b));
    const share = (m?: Uint8Array | null) => (m ? cells.filter((k) => m[k]).length / cells.length : NaN);
    let weakOn = 0, seenOn = 0;
    for (const c of p.all) {
      let sn = 0, wk = 0;
      for (const k of cells) if (c[k]) { sn++; if (weak(c[k])) wk++; }
      if (sn * 2 >= cells.length) { seenOn++; if (wk * 2 > sn) weakOn++; }
    }
    const vals = Float32Array.from(cells, (k) => p.v[k]).sort();
    out.push({
      area: cells.length * a, at: [g.x0 + (mid % w + 0.5) * g.cell, g.yTop - (Math.floor(mid / w) + 0.5) * g.cell], median: quantile(vals, 0.5),
      poorShare: cells.filter((k) => p.cls[k] === C_POOR).length / cells.length, low: share(p.low), cut: share(p.cut), weakOn, seenOn,
    });
  }
  return out.sort((x, y) => y.area - x.area);
}

/** Middle greenness on marked ground against the rest of the field. Null when either side is under 300 m². */
export function versus(g: Grid, v: Float32Array, mask: Uint8Array, on: Uint8Array): { on: number; rest: number } | null {
  let a = 0, b = 0;
  for (let k = 0; k < v.length; k++) if (mask[k] && !Number.isNaN(v[k])) { if (on[k]) a++; else b++; }
  const min = 300 / (g.cell * g.cell);
  if (a < min || b < min) return null;
  return { on: medianWhere(v, (k) => !!mask[k] && !!on[k]), rest: medianWhere(v, (k) => !!mask[k] && !on[k]) };
}

export const floodedMask = (cls: Uint8Array) => Uint8Array.from(cls, (c) => (c === F_FLOOD ? 1 : 0));

const DAY = 86400000;
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

export interface RecoveryPoint { date: string; on: number; rest: number }
export type RecoveryState = 'early' | 'back' | 'behind' | 'bare';
export interface Recovery { state: RecoveryState; floodDate: string; date: string; days: number; ratio: number; /** first date it had caught up and stayed so */ backOn: string }

/** Greenness under this share of the season's best means the crop is ripening, cut or gone. */
export const RIPE = 0.75;
/** Days after the flood before "still behind" is taken as damage: a crop that lives greens up again in a few weeks. */
export const WAIT_DAYS = 28;

/**
 * How the flooded ground compares with the rest of the field on the latest picture after the flood. Pictures from when the rest is
 * ripening or cut are left out: flooded ground sown again stays green later, which would read as a full recovery.
 */
export function recovery(points: RecoveryPoint[], floodDate: string): Recovery | null {
  const after = points.filter((p) => p.date > floodDate).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!after.length) return null;
  const peak = after.reduce((b, p, k) => (p.rest > after[b].rest ? k : b), 0);
  if (after[peak].rest >= MIN_CROP) while (after.length > peak + 1 && after[after.length - 1].rest < RIPE * after[peak].rest) after.pop();
  const last = after[after.length - 1], days = daysBetween(floodDate, last.date), ratio = last.on / last.rest;
  const ok = (p: RecoveryPoint) => p.rest >= MIN_CROP && p.on >= 0.9 * p.rest;
  let first = after.length;
  while (first > 0 && ok(after[first - 1])) first--;
  const state: RecoveryState = last.rest < MIN_CROP ? 'bare' : ok(last) ? 'back' : days < WAIT_DAYS ? 'early' : 'behind';
  return { state, floodDate, date: last.date, days, ratio, backOn: state === 'back' ? after[first].date : '' };
}

/** Last four months: about one crop so far, and most of a season's pictures. */
export function defaultCropRange(today = new Date()): [string, string] {
  const from = new Date(today.getTime() - 120 * DAY);
  return [from.toISOString().slice(0, 10), today.toISOString().slice(0, 10)];
}
