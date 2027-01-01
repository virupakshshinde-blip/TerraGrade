/**
 * Water run test: irrigation water let in at one spot or along one side, and how long it takes to cross the field on
 * today's ground and on the levelled ground. Same family of model as the rain view (flow.ts; local inertial, Bates,
 * Horritt & Fewtrell 2010), with an inlet, bunds round the field, and the friction term solved exactly so thin sheets
 * of water on rough ground stay steady. One fixed soak-in rate; furrows and cracks are not modelled.
 */
import { sample, type Grid, type Pt } from './grid';

const G = 9.81;
/** A cell counts as watered once it has had this much water, standing or soaked in, m. */
export const WET = 0.005;
/** The run is done when this share of the field is watered. */
export const DONE = 0.95;
const H = 3600;

/** How much the ground slows the water: Manning's n from the NRCS border irrigation tables (NEH 623, chapter 4). */
export const COVERS: Record<string, { name: string; n: number }> = {
  bare: { name: 'Bare, smooth soil', n: 0.04 },
  rows: { name: 'Crop drilled along the run', n: 0.1 },
  thick: { name: 'Thick or broadcast crop', n: 0.15 },
};

/** NRCS soil group (TR-55) for a texture class; null when the soil is not known. */
export function soilToGroup(texture: string): 'A' | 'B' | 'C' | 'D' | null {
  if (!texture) return null;
  if (['Sand', 'Loamy sand', 'Sandy loam'].includes(texture)) return 'A';
  if (['Loam', 'Silt loam', 'Silt'].includes(texture)) return 'B';
  return texture === 'Sandy clay loam' ? 'C' : 'D';
}

// ---------- the field as the model sees it ----------

export interface SimGrid {
  w: number; h: number; cell: number;
  x0: number; yTop: number;
  act: Uint8Array;
  today: Float32Array;
  design: Float32Array | null;
  area: number; // m², of the cells that take part
  /** Model cell under a UTM point, -1 outside. */
  index: (x: number, y: number) => number;
}

/** The field in cells of at least 3 m, at most `most` on the long side. Only ground inside the field is averaged in. */
export function simGrid(g: Grid, mask: Uint8Array, design: Float32Array | null, most = 80): SimGrid {
  let i0 = g.w, i1 = -1, j0 = g.h, j1 = -1;
  for (let k = 0; k < mask.length; k++) if (mask[k]) { const i = k % g.w, j = (k - i) / g.w; if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j; }
  const nx = Math.max(1, i1 - i0 + 1), ny = Math.max(1, j1 - j0 + 1);
  const f = Math.max(Math.ceil(Math.max(nx, ny) / most), Math.ceil(3 / g.cell));
  const w = Math.ceil(nx / f), h = Math.ceil(ny / f), N = w * h;
  const sum = new Float64Array(N), sumD = new Float64Array(N), cnt = new Uint32Array(N);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = j * g.w + i;
    if (!mask[k] || Number.isNaN(g.z[k])) continue;
    const q = Math.floor((j - j0) / f) * w + Math.floor((i - i0) / f);
    const d = design ? design[k] : NaN;
    sum[q] += g.z[k]; sumD[q] += Number.isNaN(d) ? g.z[k] : d; cnt[q]++;
  }
  const act = new Uint8Array(N), today = new Float32Array(N).fill(NaN), des = design ? new Float32Array(N).fill(NaN) : null;
  let n = 0;
  for (let q = 0; q < N; q++) {
    if (cnt[q] * 2 < f * f) continue;
    act[q] = 1; n++;
    today[q] = sum[q] / cnt[q];
    if (des) des[q] = sumD[q] / cnt[q];
  }
  const cell = f * g.cell, x0 = g.x0 + i0 * g.cell, yTop = g.yTop - j0 * g.cell;
  return {
    w, h, cell, x0, yTop, act, today, design: des, area: n * cell * cell,
    index: (x, y) => { const i = Math.floor((x - x0) / cell), j = Math.floor((yTop - y) / cell); return i < 0 || j < 0 || i >= w || j >= h ? -1 : j * w + i; },
  };
}

export type InletKind = 'spot' | 'side';
const SPOT_M = 6; // water from a pipe or a cut in the bund spreads about this far at once
const BEND = Math.cos((30 * Math.PI) / 180); // a side goes on round bends gentler than this

/** The whole side of the field nearest a tap: the nearest edge, carried on both ways until the outline turns a corner. */
export function inletLine(ring: Pt[], at: Pt): Pt[] {
  const n = ring.length, dir = (k: number): Pt => { const a = ring[k % n], b = ring[(k + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  let best = 0, bd = Infinity;
  for (let k = 0; k < n; k++) {
    const a = ring[k], b = ring[(k + 1) % n], d = dir(k), l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const t = Math.max(0, Math.min(l, (at[0] - a[0]) * d[0] + (at[1] - a[1]) * d[1]));
    const m = Math.hypot(at[0] - a[0] - t * d[0], at[1] - a[1] - t * d[1]);
    if (m < bd) { bd = m; best = k; }
  }
  const d0 = dir(best), along = (k: number) => { const d = dir(k); return d[0] * d0[0] + d[1] * d0[1] >= BEND; };
  let on = 0, back = 0; // edges taken after and before the nearest one
  while (on < n - 1 && along((best + on + 1) % n)) on++;
  while (on + back < n - 1 && along((best - back - 1 + n) % n)) back++;
  return Array.from({ length: on + back + 2 }, (_, k) => ring[(best - back + k + n) % n]);
}

/** Model cells the water comes in through. */
export function inletCells(s: SimGrid, at: Pt, ring: Pt[], kind: InletKind): number[] {
  const mid = (k: number): Pt => [s.x0 + ((k % s.w) + 0.5) * s.cell, s.yTop - (Math.floor(k / s.w) + 0.5) * s.cell];
  const nearest = (p: Pt) => {
    let b = -1, bd = Infinity;
    for (let k = 0; k < s.act.length; k++) if (s.act[k]) { const m = mid(k), d = (m[0] - p[0]) ** 2 + (m[1] - p[1]) ** 2; if (d < bd) { bd = d; b = k; } }
    return b;
  };
  const out = new Set<number>();
  if (kind === 'spot') {
    const k0 = nearest(at);
    if (k0 < 0) return [];
    const c = mid(k0);
    for (let k = 0; k < s.act.length; k++) if (s.act[k]) { const m = mid(k); if (Math.hypot(m[0] - c[0], m[1] - c[1]) <= SPOT_M) out.add(k); }
    return [...out];
  }
  const line = inletLine(ring, at);
  for (let n = 1; n < line.length; n++) {
    const [a, b] = [line[n - 1], line[n]], steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / s.cell));
    for (let t = 0; t <= steps; t++) { const k = nearest([a[0] + ((b[0] - a[0]) * t) / steps, a[1] + ((b[1] - a[1]) * t) / steps]); if (k >= 0) out.add(k); }
  }
  return [...out];
}

const heightOn = (s: SimGrid, cells: number[]) => { const z = s.design ?? s.today; return cells.reduce((a, k) => a + z[k], 0) / (cells.length || 1); };

/** Middle of the highest side of the levelled field (today's ground without a design): where water is best let in. */
export function highSide(s: SimGrid, ring: Pt[]): Pt {
  let best = ring[0], top = -Infinity;
  const seen = new Set<string>();
  for (let n = 0; n < ring.length; n++) {
    const a = ring[n], b = ring[(n + 1) % ring.length], mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], line = inletLine(ring, mid), key = String(line[0]);
    if (seen.has(key)) continue;
    seen.add(key);
    const cells = inletCells(s, mid, ring, 'side');
    if (cells.length < Math.min(s.w, s.h) / 4) continue; // a clipped corner is not a side
    const z = heightOn(s, cells);
    if (z > top) { top = z; best = mid; }
  }
  return best;
}

/** How far the inlet lies below the middle height of the levelled field, m: above 0 the water has to climb. */
export function inletBelow(s: SimGrid, cells: number[]): number {
  const all: number[] = [];
  for (let k = 0; k < s.act.length; k++) if (s.act[k]) all.push(k);
  return heightOn(s, all) - heightOn(s, cells);
}

export const MAX_SETS = 12;
/** Strips to water one after another, so that soaking in takes less than about half of the flow. */
export const autoSets = (area: number, q: number, soakMmH: number) => Math.max(1, Math.min(MAX_SETS, Math.ceil((area * (soakMmH / 1000 / H)) / (0.4 * q))));

/** Cuts the field into strips of about equal area that run away from the inlet side. -1 outside the field. */
export function stripsOf(s: SimGrid, line: Pt[], sets: number): Int16Array {
  const a = line[0], b = line[line.length - 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l;
  const along = (k: number) => (k % s.w) * s.cell * ux - Math.floor(k / s.w) * s.cell * uy;
  const all: number[] = [];
  for (let k = 0; k < s.act.length; k++) if (s.act[k]) all.push(along(k));
  all.sort((p, q) => p - q);
  const cuts = Array.from({ length: sets - 1 }, (_, n) => all[Math.floor(((n + 1) * all.length) / sets)] - s.cell / 1000);
  return Int16Array.from(s.act, (on, k) => { if (!on) return -1; const p = along(k); let n = 0; while (n < cuts.length && p >= cuts[n]) n++; return n; });
}

/** How long to go on trying, hours: a day, or longer where the flow is small for the field. */
export const limitHours = (area: number, targetM: number, q: number) => Math.max(24, Math.min(72, Math.ceil((3 * targetM * area) / q / H)));

// ---------- the run ----------

export interface RunInput {
  z: Float32Array; w: number; h: number; cell: number;
  act: Uint8Array;
  inlet: number[];
  q: number; // m³/s
  soakMmH: number;
  n: number;
  /** The lowest edges are open and water runs off there; otherwise bunds all round. */
  open: boolean;
  /** Average depth wanted on the field, m. */
  targetM: number;
  limitH: number;
}

export interface RunResult {
  /** Pump on until then: the field gets watered and has the wanted depth. Null when that does not happen in the time. */
  pumpS: number | null;
  /** When the water has covered the field if the pump is left on. */
  reachS: number | null;
  why: null | 'soak' | 'time' | 'depth' | 'bund';
  /** Seconds until each cell is watered, NaN = never. */
  arrival: Float32Array;
  wetShare: number;
  /** Share of the field watered, against time. */
  curve: { t: number; share: number }[];
  usedM3: number;
  soakedM3: number;
  storedM3: number;
  runoffM3: number;
  /** Average water in the driest quarter against the field average (the usual "low quarter" evenness), 0 to 1. */
  evenness: number;
  endS: number;
  /** Water each cell got (soaked in and standing), m. */
  got: Float32Array;
  /** Deepest water against a closed edge, m: more than a bund holds means it would spill. */
  bundM: number;
}

interface State { t: number; d: Float64Array; qx: Float64Array; qy: Float64Array; soak: Float64Array; arr: Float32Array; wet: number; used: number; off: number; bund: number; deep: number }
const copy = (s: State): State => ({ ...s, d: s.d.slice(), qx: s.qx.slice(), qy: s.qy.slice(), soak: s.soak.slice(), arr: s.arr.slice() });

// h^(7/3) for the friction term: this runs once a face a step, and Math.cbrt would take most of the time.
// A cube root from the bits of the float, then two Newton steps (good to a few parts in a million).
const F32 = new Float32Array(1), I32 = new Int32Array(F32.buffer);
function pow73(x: number): number {
  F32[0] = x; I32[0] = ((I32[0] / 3) | 0) + 709921077;
  let y = F32[0];
  y -= (y * y * y - x) / (3 * y * y);
  y -= (y * y * y - x) / (3 * y * y);
  return x * x * y;
}

function engine(inp: RunInput) {
  const { cell: dx, act } = inp, area = dx * dx, n2 = inp.n * inp.n, soak = inp.soakMmH / 1000 / H;
  // only the field's own cells are kept, in one list; cell M is a dry dummy that stands for "no neighbour"
  const at: number[] = [], id = new Int32Array(act.length).fill(-1);
  for (let k = 0; k < act.length; k++) if (act[k]) { id[k] = at.length; at.push(k); }
  const M = at.length, z = Float64Array.from([...at.map((k) => inp.z[k]), 0]);
  const east = new Int32Array(M).fill(M), south = new Int32Array(M).fill(M), west = new Int32Array(M).fill(M), north = new Int32Array(M).fill(M);
  at.forEach((k, c) => {
    if ((k + 1) % inp.w && act[k + 1]) { east[c] = id[k + 1]; west[id[k + 1]] = c; }
    if (act[k + inp.w]) { south[c] = id[k + inp.w]; north[id[k + inp.w]] = c; }
  });
  const inlet = Int32Array.from(inp.inlet.map((k) => id[k]).filter((c) => c >= 0));
  const edge = Array.from({ length: M }, (_, c) => c).filter((c) => east[c] === M || west[c] === M || south[c] === M || north[c] === M);
  // open end: the lowest quarter of the edge, away from where the water comes in
  const out = new Uint8Array(M), rim = new Uint8Array(M);
  if (inp.open) {
    const inl = new Set(inlet), low = edge.filter((c) => !inl.has(c)).sort((a, b) => z[a] - z[b]);
    for (const c of low.slice(0, Math.ceil(low.length / 4))) out[c] = 1;
  }
  for (const c of edge) rim[c] = out[c] ? 0 : 1;
  const rateIn = inlet.length ? inp.q / (inlet.length * area) : 0; // m/s on each inlet cell
  const ox = new Float64Array(M + 1);

  const start = (): State => ({ t: 0, d: new Float64Array(M + 1), qx: new Float64Array(M + 1), qy: new Float64Array(M + 1), soak: new Float64Array(M), arr: new Float32Array(M).fill(NaN), wet: 0, used: 0, off: 0, bund: 0, deep: 0.01 });

  const face = (q: number, za: number, zb: number, da: number, db: number, dt: number) => {
    const ea = za + da, eb = zb + db, hf = Math.max(ea, eb) - Math.max(za, zb);
    if (hf <= 1e-4) return 0;
    // q' + a·q'|q'| = b, solved exactly for the new flow
    const b = q - (G * hf * dt * (eb - ea)) / dx, a = (G * dt * n2) / pow73(hf);
    const v = a > 1e-12 ? (Math.sqrt(1 + 4 * a * Math.abs(b)) - 1) / (2 * a) : Math.abs(b);
    const cap = hf * Math.sqrt(G * hf);
    return (b < 0 ? -1 : 1) * Math.min(v, cap);
  };

  /** One step of at most `most` seconds. Returns the largest flow between cells, m²/s. */
  function step(s: State, pump: boolean, most: number): number {
    const { d, qx, qy, soak: sk, arr } = s;
    const dt = Math.min(10, (0.7 * dx) / Math.sqrt(G * s.deep), most);
    let top = 0;
    for (let k = 0; k < M; k++) {
      const e = east[k], so = south[k], dk = d[k];
      qx[k] = e < M && (dk > 0 || d[e] > 0) ? face(qx[k], z[k], z[e], dk, d[e], dt) : 0;
      qy[k] = so < M && (dk > 0 || d[so] > 0) ? face(qy[k], z[k], z[so], dk, d[so], dt) : 0;
      if (out[k]) ox[k] = dk > 1e-4 ? (Math.pow(dk, 5 / 3) * 0.0316) / inp.n : 0; // free fall-away on a 0.1% slope
    }
    for (let k = 0; k < M; k++) { // no cell gives more than it holds
      if (d[k] <= 0) continue;
      const a = west[k], b = north[k];
      let o = ox[k];
      if (qx[k] > 0) o += qx[k];
      if (qy[k] > 0) o += qy[k];
      if (qx[a] < 0) o -= qx[a];
      if (qy[b] < 0) o -= qy[b];
      if (o * dt > d[k] * dx) {
        const f = (d[k] * dx) / (o * dt);
        ox[k] *= f;
        if (qx[k] > 0) qx[k] *= f;
        if (qy[k] > 0) qy[k] *= f;
        if (qx[a] < 0) qx[a] *= f;
        if (qy[b] < 0) qy[b] *= f;
      }
    }
    if (pump) { for (let c = 0; c < inlet.length; c++) d[inlet[c]] += rateIn * dt; s.used += inp.q * dt; }
    s.t += dt;
    const take = soak * dt, per = dt / dx;
    let deep = 0.01;
    for (let k = 0; k < M; k++) {
      const x = qx[k], y = qy[k], xw = qx[west[k]], yn = qy[north[k]];
      let v = d[k];
      if (v === 0 && x === 0 && y === 0 && xw === 0 && yn === 0) continue;
      v += (xw + yn - x - y - ox[k]) * per;
      s.off += ox[k] * dx * dt;
      const m = Math.max(x < 0 ? -x : x, y < 0 ? -y : y);
      if (m > top) top = m;
      if (v <= 0) { d[k] = 0; continue; }
      if (arr[k] !== arr[k] && v + sk[k] >= WET) { arr[k] = s.t; s.wet++; }
      const l = v < take ? v : take;
      sk[k] += l;
      v -= l;
      d[k] = v;
      if (v > deep) deep = v;
      if (rim[k] && v > s.bund) s.bund = v;
    }
    s.deep = deep;
    return top;
  }
  const stored = (s: State) => s.d.reduce((a, v) => a + v, 0) * area;
  /** Values of the kept cells put back in the whole rectangle. */
  const spread = (v: Float32Array) => { const o = new Float32Array(act.length).fill(NaN); at.forEach((k, c) => { o[k] = v[c]; }); return o; };
  return { start, step, stored, spread, total: M, area };
}

const AFTER = 6 * H; // how long water is followed after the pump stops
/** No bund holds water this deep, m: the run is called off there. */
export const SPILL = 0.6;
const QUIET = 2 * H; // no new ground for this long: it is not going any further

export function runWater(inp: RunInput, onProgress?: (p: number) => void): RunResult {
  const e = engine(inp), A = e.total * e.area, limit = inp.limitH * H, need = Math.ceil(DONE * e.total);
  const net = (s: State) => (s.used - s.off) / A;
  const s = e.start(), every = Math.max(300, limit / 144), snaps: State[] = [];
  let curve: RunResult['curve'] = [{ t: 0, share: 0 }];
  let reach: number | null = null, why: RunResult['why'] = 'time';
  let nextSnap = every, nextPt = 0, wetWas = 0, newAt = 0, held = 0, heldAt = 0;

  while (s.t < limit) {
    e.step(s, true, limit - s.t);
    if (s.wet > wetWas) { wetWas = s.wet; newAt = s.t; }
    if (reach === null && s.wet >= need) reach = s.t;
    if (reach !== null && net(s) >= inp.targetM) { why = null; break; }
    if (s.bund > SPILL) { why = 'bund'; break; }
    if (s.t >= nextPt) { curve.push({ t: s.t, share: s.wet / e.total }); nextPt = s.t + 120; onProgress?.(Math.max(s.t / limit, (0.8 * s.wet) / need) * 0.8); }
    if (s.t >= nextSnap) { if (reach === null) snaps.push(copy(s)); nextSnap = s.t + every; }
    if (reach === null && s.t - heldAt >= H) { // all that comes in soaks away (or runs off) and no new ground is reached
      const v = e.stored(s);
      if (s.t - newAt > QUIET && v - held < 0.02 * inp.q * (s.t - heldAt)) { why = 'soak'; break; }
      held = v; heldAt = s.t;
    }
  }
  if (why === 'time' && reach !== null) why = 'depth';
  else if (why === 'time' && s.wet * e.area * (inp.soakMmH / 1000 / H) > 0.9 * inp.q) why = 'soak';

  /** Let the water run on with the pump off. `until95`: stop as soon as the field is covered, or clearly will not be. */
  const coast = (from: State, until95: boolean, pts?: RunResult['curve']): State => {
    const c = copy(from), end = c.t + AFTER;
    let was = c.wet, at = c.t, next = c.t;
    while (c.t < end) {
      const top = e.step(c, false, end - c.t);
      if (c.wet > was) { was = c.wet; at = c.t; }
      if (until95 && (c.wet >= need || c.t - at > H / 2)) break;
      if (pts && c.t >= next) { pts.push({ t: c.t, share: c.wet / e.total }); next = c.t + 120; }
      if (top * inp.cell < 1e-3 * inp.q) break; // still
    }
    return c;
  };

  let last = s;
  if (why === null) {
    // the earliest moment to stop: the water already on the field finishes the run, and enough has gone on
    const from = snaps.filter((q) => net(q) >= inp.targetM && q.t < s.t);
    let lo = 0, hi = from.length, n = 0;
    for (let back = 1; hi > 0; back *= 2) { // step back from the end first: on bumpy ground stopping early rarely works
      const m = Math.max(0, hi - back);
      if (coast(from[m], true).wet < need) { lo = m + 1; break; }
      hi = m;
      onProgress?.(0.8 + 0.02 * Math.min(8, ++n));
    }
    while (lo < hi) { const m = (lo + hi) >> 1; if (coast(from[m], true).wet >= need) hi = m; else lo = m + 1; onProgress?.(0.8 + 0.02 * Math.min(8, ++n)); }
    const stop = lo < from.length ? from[lo] : s;
    curve = curve.filter((p) => p.t <= stop.t);
    last = coast(stop, false, curve);
    curve.push({ t: last.t, share: last.wet / e.total });
    onProgress?.(1);
    return result(stop.t);
  }
  curve.push({ t: s.t, share: s.wet / e.total });
  return result(null);

  function result(pumpS: number | null): RunResult {
    const got = Float32Array.from(last.soak, (v, k) => v + last.d[k]);
    return {
      pumpS, reachS: reach, why, arrival: e.spread(last.arr), wetShare: last.wet / (e.total || 1), curve, usedM3: last.used, endS: last.t, bundM: last.bund, runoffM3: last.off,
      soakedM3: last.soak.reduce((a, v) => a + v, 0) * e.area, storedM3: e.stored(last), got: e.spread(got), evenness: lowQuarter(got),
    };
  }
}

/** Average of the driest quarter over the average of all. */
function lowQuarter(got: ArrayLike<number>): number {
  const a = Array.from(got).filter((v) => !Number.isNaN(v)).sort((x, y) => x - y), mean = (b: number[]) => b.reduce((x, y) => x + y, 0) / (b.length || 1);
  return mean(a) > 0 ? mean(a.slice(0, Math.ceil(a.length / 4))) / mean(a) : 0;
}

export interface SetsResult extends RunResult { sets: number; dryStrips: number }

/** Waters strip after strip with the whole flow. `limitH` holds for each strip. Strips that never get covered leave no pump hours. */
export function runSets(inp: RunInput, strips: ArrayLike<number>, sets: number, onProgress?: (p: number) => void): SetsResult {
  const N = inp.act.length, arrival = new Float32Array(N).fill(NaN), got = new Float32Array(N).fill(NaN);
  const out: SetsResult = { pumpS: 0, reachS: 0, why: null, arrival, got, wetShare: 0, curve: [], usedM3: 0, soakedM3: 0, storedM3: 0, runoffM3: 0, evenness: 0, bundM: 0, endS: 0, sets, dryStrips: 0 };
  const total = inp.act.reduce((a, v) => a + v, 0) || 1;
  let t0 = 0;
  for (let n = 0; n < sets; n++) {
    const act = inp.act.map((v, k) => (v && strips[k] === n ? 1 : 0)), cells = act.reduce((a, v) => a + v, 0);
    if (!cells) continue;
    let inlet = inp.inlet.filter((k) => act[k]);
    if (!inlet.length) { // an odd corner with no edge on the inlet side: water reaches it at the cell nearest the inlet
      let b = -1, bd = Infinity;
      for (let k = 0; k < N; k++) if (act[k]) for (const q of inp.inlet) { const d = ((k % inp.w) - (q % inp.w)) ** 2 + (Math.floor(k / inp.w) - Math.floor(q / inp.w)) ** 2; if (d < bd) { bd = d; b = k; } }
      inlet = [b];
    }
    const r = runWater({ ...inp, act, inlet }, (p) => onProgress?.((n + p) / sets));
    for (let k = 0; k < N; k++) if (act[k]) { arrival[k] = r.arrival[k] + t0; got[k] = r.got[k]; }
    out.reachS = out.reachS === null || r.reachS === null ? null : out.reachS + r.reachS;
    out.pumpS = out.pumpS === null || r.pumpS === null ? null : out.pumpS + r.pumpS;
    if (r.pumpS === null) { out.dryStrips++; out.why ??= r.why; }
    out.usedM3 += r.usedM3; out.soakedM3 += r.soakedM3; out.storedM3 += r.storedM3; out.runoffM3 += r.runoffM3;
    out.wetShare += (r.wetShare * cells) / total;
    out.bundM = Math.max(out.bundM, r.bundM);
    out.endS = t0 + r.endS;
    t0 += r.pumpS ?? r.endS;
  }
  out.evenness = lowQuarter(got);
  // water runs on in one strip while the next is being filled, so the curve comes from the arrival times of them all
  const at = Array.from(arrival).filter((v) => !Number.isNaN(v)).sort((a, b) => a - b);
  out.curve = [{ t: 0, share: 0 }];
  for (let m = 1, k = 0; m <= 120; m++) { const t = (out.endS * m) / 120; while (k < at.length && at[k] <= t) k++; out.curve.push({ t, share: k / total }); }
  return out;
}

/** When the water covers the field with the pump left on, seconds; null if not within `hours`. */
function covers(inp: RunInput, hours: number): number | null {
  const e = engine(inp), s = e.start(), need = Math.ceil(DONE * e.total);
  while (s.t < hours * H) { e.step(s, true, hours * H - s.t); if (s.wet >= need) return s.t; }
  return null;
}

export const SOAK_RANGE = [0.1, 100] as const; // mm/h
export interface Calibration { state: 'ok' | 'too-quick' | 'too-slow'; mmH: number }
/**
 * The soak-in rate that makes the run on this ground take as long as a real watering did. 'too-quick': the real water was
 * faster than the model even with almost nothing soaking in; 'too-slow': slower than even very open soil explains.
 */
export function calibrateSoak(inp: RunInput, hours: number, onProgress?: (p: number) => void): Calibration {
  const within = (mmH: number) => covers({ ...inp, soakMmH: mmH }, hours) !== null;
  let lo = Math.log(SOAK_RANGE[0]), hi = Math.log(SOAK_RANGE[1]);
  if (!within(SOAK_RANGE[0])) return { state: 'too-quick', mmH: SOAK_RANGE[0] };
  if (within(SOAK_RANGE[1])) return { state: 'too-slow', mmH: SOAK_RANGE[1] };
  for (let n = 0; n < 8; n++) { const m = (lo + hi) / 2; if (within(Math.exp(m))) lo = m; else hi = m; onProgress?.((n + 2) / 10); }
  return { state: 'ok', mmH: Math.exp((lo + hi) / 2) };
}

/** Model answers spread back over the field's own grid, for the map. */
export function onGrid(g: Grid, s: SimGrid, v: Float32Array): Float32Array {
  // blend between model cells, so the water's edge is a curve and not a staircase; never-watered ground stays out of it
  const m: Grid = { w: s.w, h: s.h, cell: s.cell, x0: s.x0, yTop: s.yTop, z: v };
  const out = new Float32Array(g.w * g.h);
  for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) {
    const x = g.x0 + (i + 0.5) * g.cell, y = g.yTop - (j + 0.5) * g.cell, k = s.index(x, y);
    let own = k < 0 ? NaN : v[k];
    if (k >= 0 && !s.act[k]) { // a sliver along the edge that the model left out: as its neighbour
      const ci = k % s.w, cj = (k - ci) / s.w;
      for (let b = Math.max(0, cj - 1); b <= Math.min(s.h - 1, cj + 1); b++) for (let a = Math.max(0, ci - 1); a <= Math.min(s.w - 1, ci + 1); a++) { const q = v[b * s.w + a]; if (!Number.isNaN(q) && !(own <= q)) own = q; }
    }
    const b = Number.isNaN(own) ? NaN : sample(m, x, y);
    out[j * g.w + i] = Number.isNaN(b) ? own : b;
  }
  return out;
}
