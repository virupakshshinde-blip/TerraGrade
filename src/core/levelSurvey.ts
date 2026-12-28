// Level survey pad: grid points to walk, the level book (height-of-instrument method, as in any surveying text),
// the benchmark check, and a ground surface from the reduced heights. No lidar needed.
import { Grid, Pt, pointInPolygon, polygonArea, sample } from './grid';
import { letters } from './stakes';
import { templateFor } from './survey';
import { tr } from './i18n';

/** BS = first reading from a new instrument position, on a spot of known height. FS = last reading before moving it. IS = everything between. */
export type ReadingKind = 'BS' | 'IS' | 'FS';
export interface Reading { at: string; kind: ReadingKind; /** staff reading, m */ r: number }

/** The benchmark's name in the level book. */
export const BM = 'BM';
export const isTurn = (at: string) => /^TP\d+$/.test(at);

export interface GridPoint { id: string; row: number; col: number; x: number; y: number }

export interface LevelJob {
  v: 1;
  id: string;
  name: string;
  /** UTM zone the outline is in */
  zone: number;
  boundary: Pt[];
  /** grid spacing, m */
  spacing: number;
  /** benchmark height, m (any figure: 100 is usual when the true height is not known) */
  bm: number;
  /** the staff is marked in feet. Fixed for the whole survey, so changing the app's units part way cannot misread it. */
  feet: boolean;
  book: Reading[];
  skipped: string[];
  /** how many readings the book held when each point was skipped, so Undo can tell which came last */
  skipAt?: Record<string, number>;
  updatedAt: string;
}

export const MAX_LEVEL_POINTS = 800;

/** Leave a point out for now. */
export const skipPoint = (j: LevelJob, id: string): LevelJob => ({ ...j, skipped: [...j.skipped.filter((s) => s !== id), id], skipAt: { ...j.skipAt, [id]: j.book.length } });

/** Take back the last step: a skip made after the last reading, else that reading. */
export function undoStep(j: LevelJob): LevelJob {
  const s = j.skipped[j.skipped.length - 1];
  return s != null && j.skipAt?.[s] === j.book.length ? { ...j, skipped: j.skipped.slice(0, -1) } : { ...j, book: j.book.slice(0, -1) };
}

interface Frame { ox: number; oy: number; ux: number; uy: number; vx: number; vy: number }

/** The grid lies along the field's longest side, so rows can be taped off from that edge. */
function frame(boundary: Pt[]): Frame {
  let best = 0, bl = -1;
  for (let k = 0; k < boundary.length; k++) {
    const a = boundary[k], b = boundary[(k + 1) % boundary.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > bl) { bl = l; best = k; }
  }
  const a = boundary[best], b = boundary[(best + 1) % boundary.length];
  const ux = (b[0] - a[0]) / bl, uy = (b[1] - a[1]) / bl;
  let vx = -uy, vy = ux;
  // v points into the field: the side most of the outline is on
  const side = boundary.reduce((s, p) => s + (p[0] - a[0]) * vx + (p[1] - a[1]) * vy, 0);
  if (side < 0) { vx = -vx; vy = -vy; }
  // u runs from the end of the edge where the outline starts, so column 1 is at a corner
  const minU = Math.min(...boundary.map((p) => (p[0] - a[0]) * ux + (p[1] - a[1]) * uy));
  const minV = Math.min(...boundary.map((p) => (p[0] - a[0]) * vx + (p[1] - a[1]) * vy));
  return { ox: a[0] + ux * minU + vx * minV, oy: a[1] + uy * minU + vy * minV, ux, uy, vx, vy };
}

/** Distance from a spot to the outline, m. */
function edgeGap(x: number, y: number, ring: Pt[]): number {
  let best = Infinity;
  for (let k = 0, l = ring.length - 1; k < ring.length; l = k++) {
    const ax = ring[l][0] - x, ay = ring[l][1] - y, dx = ring[k][0] - ring[l][0], dy = ring[k][1] - ring[l][1], len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/**
 * Survey points every `spacing` metres, the first half a spacing in from the edges (FAO Irrigation and Drainage 45,
 * land levelling), in walking order: along row A, back along row B, and so on.
 */
export function levelPoints(boundary: Pt[], spacing: number): GridPoint[] {
  if (boundary.length < 3 || !(spacing > 0)) return [];
  if (polygonArea(boundary) / spacing ** 2 > MAX_LEVEL_POINTS * 1.5) throw new Error(tr('too many points: use a wider spacing or a smaller field'));
  const f = frame(boundary);
  const us = boundary.map((p) => (p[0] - f.ox) * f.ux + (p[1] - f.oy) * f.uy), vs = boundary.map((p) => (p[0] - f.ox) * f.vx + (p[1] - f.oy) * f.vy);
  const nu = Math.ceil(Math.max(...us) / spacing), nv = Math.ceil(Math.max(...vs) / spacing);
  const out: GridPoint[] = [];
  for (let r = 0; r < nv; r++)
    for (let q = 0; q < nu; q++) {
      const c = r % 2 ? nu - 1 - q : q;
      const u = (c + 0.5) * spacing, v = (r + 0.5) * spacing;
      const x = f.ox + f.ux * u + f.vx * v, y = f.oy + f.uy * u + f.vy * v;
      // a row that falls on the edge itself would be in or out by rounding, point by point: leave it out
      if (pointInPolygon(x, y, boundary) && edgeGap(x, y, boundary) > 0.05 * spacing) out.push({ id: `${letters(r)}${c + 1}`, row: r, col: c, x, y });
    }
  if (out.length > MAX_LEVEL_POINTS) throw new Error(tr('too many points: use a wider spacing or a smaller field'));
  return out;
}

/** A typed staff reading in metres, or null. Metric: 1.425 or 1425 (mm). Feet: 4.68. */
export function parseReading(text: string, feet: boolean): number | null {
  const t = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(t)) return null;
  let v = parseFloat(t);
  if (feet) v *= 0.3048;
  else if (/^\d{4}$/.test(t) || (!t.includes('.') && v >= 100)) v /= 1000; // four figures, as on the staff: 0085 is 85 mm
  return v >= 0 && v <= 7.7 ? v : null; // the longest common staff is 7.6 m (25 ft)
}

export interface BookRow extends Reading { setup: number; /** height of instrument for this reading, m */ hi: number; /** height of the spot before the closing correction, m */ rl: number }

export interface Reduced {
  rows: BookRow[];
  /** corrected height of every grid point read, m (a point read twice keeps the later one) */
  heights: Map<string, number>;
  /** current height of instrument; null = a BS is needed next */
  hi: number | null;
  /** where that BS has to be taken */
  need: string | null;
  /** instrument positions used */
  setups: number;
  /** last check back on the benchmark: read height minus true height, m; null until one is taken */
  misclosure: number | null;
  /** usual allowance for site levelling: 5 mm × √setups */
  allow: number;
  /** the misclosure has been shared out over the instrument moves */
  adjusted: boolean;
  /** readings in the book after the last benchmark check */
  sinceCheck: number;
}

/** Work the level book through: HI = known height + BS, height = HI − reading. */
export function reduceBook(book: Reading[], bm: number): Reduced {
  const known = new Map<string, number>([[BM, bm]]);
  const rows: BookRow[] = [];
  let hi: number | null = null, need: string | null = BM, setup = -1, sinceCheck = 0;
  // a loop runs from one start on the benchmark to the next; each carries its own error
  const loops: { start: number; check: number; mis: number | null }[] = [];
  const loopOf: number[] = [];
  for (const q of book) {
    if (q.kind === 'BS') {
      const h = known.get(q.at);
      // a new start on the benchmark is always allowed: the level may have been knocked or packed away before a last reading
      if (h == null || (hi != null && q.at !== BM)) continue;
      setup++;
      if (q.at === BM) loops.push({ start: setup, check: setup, mis: null });
      hi = h + q.r; need = null;
      rows.push({ ...q, setup, hi, rl: h }); loopOf.push(loops.length - 1);
      continue;
    }
    if (hi == null) continue;
    const rl = hi - q.r, loop = loops[loops.length - 1];
    rows.push({ ...q, setup, hi, rl }); loopOf.push(loops.length - 1);
    if (q.at === BM) { loop.mis = rl - bm; loop.check = setup; sinceCheck = 0; } else { known.set(q.at, rl); sinceCheck++; }
    if (q.kind === 'FS') { hi = null; need = q.at; }
  }
  // The error builds up at each move of the instrument, so position k of a loop takes k shares of it.
  // Checked from the loop's first position there was no move: nothing to share out. An error past the allowance is a mistake
  // to find, not one to spread over good readings.
  const allowed = (l: { start: number; check: number }) => 0.005 * Math.sqrt(l.check - l.start + 1);
  const shared = (l: { start: number; check: number; mis: number | null }) => l.mis != null && l.check > l.start && Math.abs(l.mis) <= allowed(l) + 1e-9;
  const heights = new Map<string, number>();
  rows.forEach((w, k) => {
    if (w.kind === 'BS' || w.at === BM || isTurn(w.at)) return;
    const l = loops[loopOf[k]], moves = l.check - l.start;
    heights.set(w.at, w.rl - (shared(l) ? l.mis! * Math.min(1, (w.setup - l.start) / moves) : 0));
  });
  const last = loops.filter((l) => l.mis != null).pop();
  return {
    rows, heights, hi, need, setups: setup + 1, misclosure: last?.mis ?? null,
    allow: last ? allowed(last) : 0.005, adjusted: !!last && shared(last), sinceCheck,
  };
}

export interface Measured extends GridPoint { z: number }

export const measured = (pts: GridPoint[], heights: Map<string, number>): Measured[] =>
  pts.flatMap((p) => { const z = heights.get(p.id); return z == null ? [] : [{ ...p, z }]; });

/** Least-squares plane z = a + b(x−mx) + c(y−my) through the points. */
function fit(pts: Measured[]): (x: number, y: number) => number {
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p.x, 0) / n, my = pts.reduce((s, p) => s + p.y, 0) / n, mz = pts.reduce((s, p) => s + p.z, 0) / n;
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (const p of pts) { const x = p.x - mx, y = p.y - my, z = p.z - mz; xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z; }
  const det = xx * yy - xy * xy;
  if (!(det > 1e-6 * Math.max(1, xx * yy))) return () => mz; // points in one line
  const b = (xz * yy - yz * xy) / det, c = (yz * xx - xz * xy) / det;
  return (x, y) => mz + b * (x - mx) + c * (y - my);
}

const NB = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Points that stand out from the ones round them by more than `limit` m once the field's slope is taken off: often a misread staff. Worst first. */
export function suspects(pts: Measured[], limit = 0.2): { id: string; off: number }[] {
  if (pts.length < 6) return [];
  const plane = fit(pts), at = new Map(pts.map((p) => [`${p.row},${p.col}`, p.z - plane(p.x, p.y)]));
  return pts.flatMap((p) => {
    const near = NB.flatMap(([r, c]) => { const v = at.get(`${p.row + r},${p.col + c}`); return v == null ? [] : [v]; });
    if (near.length < 3) return [];
    const off = at.get(`${p.row},${p.col}`)! - median(near);
    return Math.abs(off) > limit ? [{ id: p.id, off }] : [];
  }).sort((a, b) => Math.abs(b.off) - Math.abs(a.off));
}

/**
 * Ground surface from the measured grid: the field's overall plane plus the leftover humps and hollows,
 * read between the four grid points round each spot. Grid positions with no reading (edges, skipped points) take the average of
 * their neighbours' leftovers, up to two spacings from a real reading; further out is left empty.
 */
export function levelSurface(pts: Measured[], boundary: Pt[], spacing: number): Grid {
  if (pts.length < 4) throw new Error(tr('read at least 4 points first'));
  const plane = fit(pts), f = frame(boundary);
  const left = new Map<string, number>(pts.map((p) => [`${p.row},${p.col}`, p.z - plane(p.x, p.y)]));
  const rows = Math.max(...pts.map((p) => p.row)) + 3, cols = Math.max(...pts.map((p) => p.col)) + 3;
  for (let ring = 0; ring < 2; ring++) {
    const add: [string, number][] = [];
    for (let r = -2; r < rows; r++) for (let c = -2; c < cols; c++) {
      if (left.has(`${r},${c}`)) continue;
      let s = 0, n = 0;
      for (const [dr, dc] of NB) { const v = left.get(`${r + dr},${c + dc}`); if (v != null) { s += v; n++; } }
      if (n) add.push([`${r},${c}`, s / n]);
    }
    for (const [k, v] of add) left.set(k, v);
  }
  const cell = Math.max(1, Math.min(5, Math.round(spacing / 5)));
  const t = templateFor(boundary, cell, 5);
  const z = new Float32Array(t.w * t.h).fill(NaN);
  for (let j = 0; j < t.h; j++)
    for (let i = 0; i < t.w; i++) {
      const x = t.x0 + (i + 0.5) * cell, y = t.yTop - (j + 0.5) * cell;
      const c = ((x - f.ox) * f.ux + (y - f.oy) * f.uy) / spacing - 0.5, r = ((x - f.ox) * f.vx + (y - f.oy) * f.vy) / spacing - 0.5;
      const c0 = Math.floor(c), r0 = Math.floor(r), tc = c - c0, tr = r - r0;
      const a = left.get(`${r0},${c0}`), b = left.get(`${r0},${c0 + 1}`), d = left.get(`${r0 + 1},${c0}`), e = left.get(`${r0 + 1},${c0 + 1}`);
      if (a == null || b == null || d == null || e == null) continue;
      z[j * t.w + i] = plane(x, y) + a * (1 - tc) * (1 - tr) + b * tc * (1 - tr) + d * (1 - tc) * tr + e * tc * tr;
    }
  return { ...t, z };
}

/** The level book and reduced heights. The first block reads back in as a survey (point, lat, lon, elevation). */
export function levelCsv(job: LevelJob, pts: GridPoint[], toLonLat: (x: number, y: number) => [number, number]): string {
  const red = reduceBook(job.book, job.bm);
  const out = ['point,lat,lon,elevation_m'];
  for (const p of measured(pts, red.heights)) { const [lon, lat] = toLonLat(p.x, p.y); out.push([p.id, lat.toFixed(8), lon.toFixed(8), p.z.toFixed(3)].join(',')); }
  out.push(`# Level book. Benchmark ${job.bm.toFixed(3)} m, grid ${job.spacing.toFixed(2)} m`);
  if (red.misclosure != null) out.push(`# Benchmark check: ${(red.misclosure * 1000).toFixed(0)} mm out over ${red.setups} instrument position(s)${red.adjusted ? ', shared out over the moves' : ', heights not corrected'}`);
  out.push('# position,point,type,reading_m,instrument_height_m,height_before_correction_m');
  for (const w of red.rows) out.push(`# ${[w.setup + 1, w.at, w.kind, w.r.toFixed(3), w.hi.toFixed(3), w.rl.toFixed(3)].join(',')}`);
  return out.join('\n');
}

// ---- kept in the browser, so a survey survives a closed tab or a flat battery ----

const KEY = 'tg.level.jobs';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A stored job read back, or null if it is not one TerraGrade wrote. */
export function validLevelJob(x: unknown): LevelJob | null {
  const j = x as LevelJob;
  if (!j || typeof j !== 'object' || j.v !== 1 || typeof j.id !== 'string' || typeof j.name !== 'string') return null;
  if (!Number.isInteger(j.zone) || j.zone < 1 || j.zone > 60 || !num(j.spacing) || j.spacing <= 0 || !num(j.bm) || typeof j.feet !== 'boolean') return null;
  if (!Array.isArray(j.boundary) || j.boundary.length < 3 || !j.boundary.every((p) => Array.isArray(p) && p.length === 2 && num(p[0]) && num(p[1]))) return null;
  if (!Array.isArray(j.book) || !j.book.every((q) => q && typeof q.at === 'string' && ['BS', 'IS', 'FS'].includes(q.kind) && num(q.r))) return null;
  return { ...j, skipped: Array.isArray(j.skipped) ? j.skipped.filter((s) => typeof s === 'string') : [], skipAt: j.skipAt && typeof j.skipAt === 'object' ? j.skipAt : undefined, updatedAt: typeof j.updatedAt === 'string' ? j.updatedAt : '' };
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

export function listLevelJobs(s: Store = localStorage): LevelJob[] {
  try {
    const a = JSON.parse(s.getItem(KEY) ?? '[]') as unknown;
    return (Array.isArray(a) ? a : []).map(validLevelJob).filter((j): j is LevelJob => !!j).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch { return []; }
}
export function putLevelJob(j: LevelJob, s: Store = localStorage): void {
  s.setItem(KEY, JSON.stringify([j, ...listLevelJobs(s).filter((q) => q.id !== j.id)]));
}
export function dropLevelJob(id: string, s: Store = localStorage): void {
  s.setItem(KEY, JSON.stringify(listLevelJobs(s).filter((q) => q.id !== id)));
}

/** Mean absolute difference between a surface and points, m (used to check the surface goes through the readings). */
export function surfaceMisfit(g: Grid, pts: Measured[]): number {
  const d = pts.map((p) => Math.abs(sample(g, p.x, p.y) - p.z)).filter(Number.isFinite);
  return d.length ? d.reduce((a, b) => a + b, 0) / d.length : NaN;
}
