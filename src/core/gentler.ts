// Designs that take less good soil off than the one on screen: one plane tilted, strips that each get their own plane, or the
// optimised surface. Each is built with the same code as the Cut / Fill tab, so choosing one gives the figures shown.
import { cellCenter, type Grid } from './grid';
import { planeAt, type Plane } from './plane';
import { cutFillFromSurface, designZones, zoneIds, type SplitAxis, type ZonedDesign } from './zones';
import { BARE, THIN, topsoilClasses, topsoilStats } from './topsoil';

const hyp = Math.hypot;

/**
 * Slopes for one plane that cut less into the lower half of the topsoil, balanced at the same cut : fill ratio. It stays
 * within 30° of the way the field falls now and between half and twice the fall, so water still runs much the same way.
 * Null when nothing better is found.
 */
export function gentleTilt(g: Grid, mask: Uint8Array, now: Plane, ratio: number, depth: number): { sx: number; sy: number } | null {
  const cells: number[] = [];
  for (let k = 0; k < mask.length; k++) if (mask[k]) cells.push(k);
  const step = Math.max(1, Math.floor(cells.length / 8000)), X: number[] = [], Y: number[] = [], Z: number[] = [];
  for (let n = 0; n < cells.length; n += step) {
    const k = cells[n], [x, y] = cellCenter(g, k % g.w, Math.floor(k / g.w));
    X.push(x - now.xc); Y.push(y - now.yc); Z.push(g.z[k] - planeAt(now, x, y));
  }
  const fall = hyp(now.sx, now.sy), flat = fall < 2e-4;
  const allowed = (sx: number, sy: number) => {
    const f = hyp(sx, sy);
    if (flat) return f <= 1e-3;
    return f >= fall / 2 && f <= fall * 2 && sx * now.sx + sy * now.sy >= Math.cos(Math.PI / 6) * f * fall;
  };
  const harm = (sx: number, sy: number) => {
    const d = Z.map((z, n) => z - (sx - now.sx) * X[n] - (sy - now.sy) * Y[n]);
    let lo = -5, hi = 5;
    for (let it = 0; it < 24; it++) {
      const o = (lo + hi) / 2;
      let bal = 0;
      for (const v of d) bal += v > o ? v - o : ratio * (v - o);
      if (bal > 0) lo = o; else hi = o;
    }
    // from nothing at half the topsoil to 1 when all of it is gone; how much deeper than that makes no odds
    let s = 0;
    gone = 0;
    for (const v of d) { const t = (v - lo) / (depth / 2) - 1; if (t >= 1) gone++; if (t > 0) s += Math.min(1, t); }
    return s;
  };
  let gone = 0;
  const start = harm(now.sx, now.sy), goneNow = gone;
  let best = start, sx = now.sx, sy = now.sy;
  for (let st = Math.max(fall / 2, 2.5e-4); st >= 1e-5; ) {
    let moved = false;
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const u = sx + a * st, v = sy + b * st;
      if (!allowed(u, v)) continue;
      const h = harm(u, v);
      if (h < best * 0.999) { best = h; sx = u; sy = v; moved = true; }
    }
    if (!moved) st /= 2;
  }
  // the slope boxes hold thousandths of a percent
  sx = Math.round(sx * 1e5) / 1e5; sy = Math.round(sy * 1e5) / 1e5;
  return harm(sx, sy) < 0.95 * start && gone <= goneNow ? { sx, sy } : null;
}

export type GentleHow = { kind: 'tilt'; sx: number; sy: number } | { kind: 'strips'; n: number; axis: SplitAxis } | { kind: 'optimised' };
export interface Gentler { how: GentleHow; /** m² that loses all its topsoil, and half or more */ bare: number; thin: number; cut: number; maxCut: number; maxStep: number }

/** Strips offered: more than four is hard to farm across. */
const STRIPS = [2, 3, 4];

/**
 * What else would do, least bare ground first. Only designs that leave at least a tenth less ground bare are listed, and a
 * strip count only if it beats the smaller one by a tenth too. `surface` builds the optimised design, when it is not the one in use.
 */
export function gentlerDesigns(g: Grid, mask: Uint8Array, now: ZonedDesign, ratio: number, depth: number, surface?: () => { surface: Float32Array; work: { cut: number } }): Gentler[] {
  const look = (s: Float32Array) => { const cf = cutFillFromSurface(g, mask, s); return topsoilStats(g, cf, topsoilClasses(cf, depth), depth); };
  const row = (how: GentleHow, d: { surface: Float32Array; work: { cut: number } }, maxStep: number): Gentler => {
    const s = look(d.surface);
    return { how, bare: s.area[BARE], thin: s.area[THIN], cut: d.work.cut, maxCut: s.maxCut, maxStep };
  };
  const bare = look(now.surface).area[BARE];
  if (!bare) return [];
  const out: Gentler[] = [], good = (o: Gentler, than: number) => o.bare <= 0.9 * than;
  if (now.planes.length === 1) {
    const t = gentleTilt(g, mask, now.planes[0], ratio, depth);
    if (t) { const o = row({ kind: 'tilt', ...t }, designZones(g, mask, zoneIds(g, mask, 1, 'ns'), 1, ratio, t), 0); if (good(o, bare)) out.push(o); }
  }
  let than = bare;
  for (const n of STRIPS) {
    const two = (['ns', 'ew'] as const).flatMap((axis) => {
      try { const d = designZones(g, mask, zoneIds(g, mask, n, axis), n, ratio, null, 40, 'section'); return [row({ kind: 'strips', n, axis }, d, d.maxStep)]; } catch { return []; }
    }).sort((a, b) => a.bare - b.bare)[0];
    if (two && good(two, than)) { out.push(two); than = two.bare; }
  }
  if (surface) { try { const o = row({ kind: 'optimised' }, surface(), 0); if (good(o, bare)) out.push(o); } catch { /* no such surface for this field */ } }
  return out.sort((a, b) => a.bare - b.bare || a.cut - b.cut);
}
