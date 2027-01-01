// Job finder: every field in a box, ranked by how much dirt levelling it would take. A first screen for contractors
// looking for work: field outlines from Fields of The World, heights from free lidar, one flat plane per field.
// It needs free lidar that can be read over a whole area, so it works in the US and Canada, and not in India.
import { type FtwField, type GetTile, ftwOutlines, GOOD_SCORE } from './fieldOutline';
import { cellCenter, type Grid, polygonArea, polygonMask, type Pt } from './grid';
import { balancePlane, fitPlane } from './plane';
import { fetchLidarInfo, type LidarInfo } from './lidarDate';
import { fetchHrdem, inCanada, inConus, inUsOther, type SourceId } from './sources';
import type { LonLat } from './project';
import { fetchThreeDep } from './threedep';
import { ACRE, FT, type Units, YD3 } from './units';
import { lonLatToUtm, utmEpsg, utmZoneFor } from './utm';
import { tr } from './i18n';

/** West, south, east, north. */
export type Box = [number, number, number, number];
/** Longest side of the box, metres: 16 requests to the lidar server, one to two minutes. */
export const MAX_SIDE = 10_000;
/** Cell size of the heights, metres: enough for a rough volume over a field of some acres. */
const CELL = 10;
/** Strip left out along the outline, metres: outlines are drawn from 10 m pictures, so ditches, roads and trees get in. */
const TRIM = 15;
/** Dirt cut for each unit filled, as on the Cut / Fill tab. */
const RATIO = 1.2;
/** m³/ha in one yd³ per acre. */
const YD3_AC = YD3 / (ACRE / 1e4);

export const lidarCountry = (lon: number, lat: number) => inConus(lon, lat) || inUsOther(lon, lat) || inCanada(lon, lat);

const metresPerDeg = (lat: number) => ({ x: 111_320 * Math.cos((lat * Math.PI) / 180), y: 110_950 });
export function sizeOf([w, s, e, n]: Box) {
  const m = metresPerDeg((s + n) / 2);
  return { w: (e - w) * m.x, h: (n - s) * m.y };
}
/** The box between two tapped corners. A box that is too big is cut back towards the first corner. */
export function boxFrom(a: LonLat, b: LonLat): Box {
  const my = MAX_SIDE / metresPerDeg(a[1]).y, lat = a[1] + Math.max(-my, Math.min(my, b[1] - a[1]));
  const mx = MAX_SIDE / metresPerDeg((a[1] + lat) / 2).x, lon = a[0] + Math.max(-mx, Math.min(mx, b[0] - a[0]));
  return [Math.min(a[0], lon), Math.min(a[1], lat), Math.max(a[0], lon), Math.max(a[1], lat)];
}

// ---------- one field ----------

export interface Need { /** m² */ area: number; /** m³ */ cut: number; /** m */ maxCut: number; /** slope of the best plane, m/m */ fall: number }

/** Is the point within d metres of the outline? */
function nearEdge(ring: Pt[], x: number, y: number, d: number): boolean {
  for (let k = 0, l = ring.length - 1; k < ring.length; l = k++) {
    const [ax, ay] = ring[l], ux = ring[k][0] - ax, uy = ring[k][1] - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * ux + (y - ay) * uy) / (ux * ux + uy * uy || 1)));
    if (Math.hypot(ax + t * ux - x, ay + t * uy - y) < d) return true;
  }
  return false;
}

/** Dirt to cut to bring the field to its own best-fit plane, or null when over a tenth of it has no height. */
export function levelNeed(g: Grid, ring: Pt[], ratio = RATIO, trim = TRIM): Need | null {
  const area = polygonArea(ring), xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  const i0 = Math.max(0, Math.floor((Math.min(...xs) - g.x0) / g.cell)), i1 = Math.min(g.w, Math.ceil((Math.max(...xs) - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((g.yTop - Math.max(...ys)) / g.cell)), j1 = Math.min(g.h, Math.ceil((g.yTop - Math.min(...ys)) / g.cell));
  if (i1 <= i0 || j1 <= j0) return null;
  const w = i1 - i0, h = j1 - j0, z = new Float32Array(w * h);
  for (let j = 0; j < h; j++) z.set(g.z.subarray((j0 + j) * g.w + i0, (j0 + j) * g.w + i1), j * w);
  const f: Grid = { w, h, cell: g.cell, x0: g.x0 + i0 * g.cell, yTop: g.yTop - j0 * g.cell, z };
  const mask = polygonMask(f, ring), n = mask.reduce((a, b) => a + b, 0);
  if (n < 10 || n * g.cell ** 2 < 0.9 * area) return null;
  for (let k = 0; k < mask.length; k++) if (mask[k] && nearEdge(ring, ...cellCenter(f, k % w, Math.floor(k / w)), trim)) mask[k] = 0;
  if (mask.reduce((a, b) => a + b, 0) < 10) return null; // too narrow to tell
  const p = fitPlane(f, mask), { work } = balancePlane(f, mask, p, ratio);
  return { area, cut: (work.cut * area) / work.area, maxCut: work.maxCut, fall: Math.hypot(p.sx, p.sy) };
}

// ---------- bands ----------

export type Band = 'level' | 'touch' | 'visit' | 'heavy';
/** Upper limits in yd³ per acre: rules of thumb from a trial over 347 fields at Osceola, Arkansas. */
export const BANDS: { id: Band; upTo: number; name: string; hint: string; colour: string }[] = [
  { id: 'level', upTo: 50, name: 'Already level', hint: 'Little to gain from levelling', colour: '#38c172' },
  { id: 'touch', upTo: 100, name: 'Touch-up', hint: 'Light work', colour: '#f6d860' },
  { id: 'visit', upTo: 400, name: 'Worth a visit', hint: 'Enough dirt to be a job', colour: '#f2853b' },
  { id: 'heavy', upTo: Infinity, name: 'Too much dirt', hint: 'Hilly, several fields in one outline, or too costly', colour: '#a06ad6' },
];
export const bandOf = (m3PerHa: number): Band => BANDS.find((b) => m3PerHa < b.upTo * YD3_AC)!.id;
/** Limit of a band in m³/ha. */
export const bandLimit = (b: Band) => BANDS.find((q) => q.id === b)!.upTo * YD3_AC;

// ---------- the search ----------

export interface Job extends Need {
  /** Number on the map and in the list. */
  id: number;
  ring: LonLat[];
  centre: LonLat;
  /** Outline score, 0-100. */
  score: number;
  /** Cut per hectare, m³/ha. */
  cutPerHa: number;
  band: Band;
  /** Lidar flight date near the field (ISO), or '' when not known. */
  flown: string;
}
export interface JobSearch {
  box: Box;
  jobs: Job[];
  /** Outlines left out: cut by the box, poorly drawn, and without lidar or too narrow. */
  left: { edge: number; poor: number; noHeights: number };
  source: SourceId;
}
type AreaHeights = (x0: number, y0: number, x1: number, y1: number, cell: number) => Promise<{ grid: Grid; source: SourceId }>;
export interface JobOpts {
  signal?: AbortSignal;
  say?: (text: string) => void;
  getTile?: GetTile;
  elevation?: AreaHeights;
  lidarAt?: (lon: number, lat: number) => Promise<LidarInfo | null>;
}

const centreOf = (ring: LonLat[]): LonLat => {
  const lo = ring.map((p) => p[0]), la = ring.map((p) => p[1]);
  return [(Math.min(...lo) + Math.max(...lo)) / 2, (Math.min(...la) + Math.max(...la)) / 2];
};

/** Means of 2 x 2 cells; a mean with a gap in it is a gap. */
function halve(g: Grid): Grid {
  const w = g.w >> 1, h = g.h >> 1, z = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const k = 2 * j * g.w + 2 * i; z[j * w + i] = (g.z[k] + g.z[k + 1] + g.z[k + g.w] + g.z[k + g.w + 1]) / 4; }
  return { w, h, cell: g.cell * 2, x0: g.x0, yTop: g.yTop, z };
}
const covered = (g: Grid) => { let n = 0; for (const v of g.z) if (!Number.isNaN(v)) n++; return n / g.z.length; };
const noLidar = () => new Error(tr('No lidar has been published for this area yet'));

/** Lidar heights over a whole area: USGS 1 m lidar read at half the cell size, or the Canadian mosaic. */
export const areaHeights = (lon: number, lat: number, zone: number, onProgress?: (done: number, total: number) => void): AreaHeights => async (x0, y0, x1, y1, cell) => {
  let why = noLidar();
  if (inConus(lon, lat) || inUsOther(lon, lat)) {
    try {
      const grid = halve(await fetchThreeDep(x0, y0, x1, y1, utmEpsg(zone), cell / 2, { lidarOnly: true, maxCells: 5_000_000, timeoutMs: 60_000, tries: 6, onProgress }));
      if (covered(grid) > 0.02) return { grid, source: '3dep' };
    } catch (e) { why = e as Error; }
  }
  if (!inCanada(lon, lat)) throw why;
  return { grid: await fetchHrdem(x0, y0, x1, y1, zone, true, cell), source: 'hrdem' };
};

/** Flight dates on a 3 x 3 grid over the box, '' where the index gives none (it also answers with nothing when it is down). */
async function lidarDates([w, s, e, n]: Box, lidarAt: NonNullable<JobOpts['lidarAt']>) {
  return Promise.all(Array.from({ length: 9 }, async (_, k) => {
    const lon = w + ((e - w) * ((k % 3) + 0.5)) / 3, lat = s + ((n - s) * (Math.floor(k / 3) + 0.5)) / 3;
    return { lon, lat, flown: (await lidarAt(lon, lat).catch(() => null))?.collectEnd ?? '' };
  }));
}

export async function findJobs(box: Box, o: JobOpts = {}): Promise<JobSearch> {
  const lon = (box[0] + box[2]) / 2, lat = (box[1] + box[3]) / 2, zone = utmZoneFor(lon);
  if (!lidarCountry(lon, lat)) throw new Error(tr('The job finder works in the US and Canada only'));
  const check = () => { if (o.signal?.aborted) throw new Error(tr('Stopped')); };
  const say = (t: string) => { check(); o.say?.(t); };
  const elevation = o.elevation ?? areaHeights(lon, lat, zone, (d, t) => { if (!o.signal?.aborted) o.say?.(tr('Reading lidar heights… {0} of {1}', d, t)); });

  say(tr('Loading field outlines…'));
  const found = await ftwOutlines(box, o.getTile);
  const good = found.fields.filter((f) => f.score >= GOOD_SCORE);
  const left = { edge: found.edge, poor: found.fields.length - good.length, noHeights: 0 };
  const out: JobSearch = { box, jobs: [], left, source: '3dep' };
  check();
  if (!good.length) return out;

  say(tr('Reading lidar heights…'));
  const utm = (r: LonLat[]) => r.map(([x, y]): Pt => lonLatToUtm(x, y, zone));
  const c = utm([[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]]), xs = c.map((p) => p[0]), ys = c.map((p) => p[1]);
  const snap = (v: number, up: boolean) => (up ? Math.ceil(v / CELL) + 1 : Math.floor(v / CELL) - 1) * CELL;
  const { grid, source } = await elevation(snap(Math.min(...xs), false), snap(Math.min(...ys), false), snap(Math.max(...xs), true), snap(Math.max(...ys), true), CELL);
  out.source = source;
  check();
  if (covered(grid) === 0) throw noLidar();
  say(tr('Checking lidar dates…'));
  const dates = source === '3dep' ? await lidarDates(box, o.lidarAt ?? fetchLidarInfo) : [];
  check();

  const k = metresPerDeg(lat);
  const rows: Omit<Job, 'id'>[] = [];
  const add = (f: FtwField) => {
    const centre = centreOf(f.ring);
    const near = [...dates].sort((a, b) => Math.hypot((a.lon - centre[0]) * k.x, (a.lat - centre[1]) * k.y) - Math.hypot((b.lon - centre[0]) * k.x, (b.lat - centre[1]) * k.y))[0];
    const need = levelNeed(grid, utm(f.ring));
    if (!need) { left.noHeights++; return; }
    const cutPerHa = need.cut / (need.area / 1e4);
    rows.push({ ...need, ring: f.ring, centre, score: f.score, cutPerHa, band: bandOf(cutPerHa), flown: near?.flown ?? '' });
  };
  for (let n = 0; n < good.length; n++) {
    if (n % 25 === 0) {
      say(tr('Checking field {0} of {1}…', n + 1, good.length));
      await new Promise((r) => setTimeout(r, 0)); // let the page breathe
    }
    add(good[n]);
  }
  check();
  // number 1 is the best lead: worth a visit, most dirt per area; the ones with too much dirt come last
  const over = (r: { band: Band }) => +(r.band === 'heavy');
  out.jobs = rows.sort((a, b) => over(a) - over(b) || b.cutPerHa - a.cutPerHa).map((r, n) => ({ ...r, id: n + 1 }));
  return out;
}

// ---------- the list and the files ----------

export type JobSort = 'need' | 'cut' | 'area';
export interface JobFilter { band: Band | 'all'; /** m² */ minArea: number; by: JobSort }
export function listJobs(jobs: Job[], f: JobFilter): Job[] {
  const v = (j: Job) => (f.by === 'need' ? j.cutPerHa : j[f.by]);
  return jobs.filter((j) => j.area >= f.minArea && (f.band === 'all' || j.band === f.band)).sort((a, b) => v(b) - v(a));
}

/** Cut per area in the units on screen. */
export const perArea = (m3PerHa: number, U: Units) => (U.sys === 'us' ? m3PerHa / YD3_AC : m3PerHa);
export const perAreaUnit = (U: Units) => (U.sys === 'us' ? 'yd³/ac' : 'm³/ha');

export function jobsCsv(jobs: Job[], U: Units): string {
  const us = U.sys === 'us';
  const head = ['Field', `Area (${U.areaUnit})`, `Cut (${perAreaUnit(U)})`, `Cut (${U.volUnit})`, `Deepest cut (${U.depthUnit})`, 'Fall (%)', 'Result', 'Lidar flown', 'Outline score', 'Latitude', 'Longitude'];
  return [head, ...jobs.map((j) => [
    j.id, U.area(j.area), Math.round(perArea(j.cutPerHa, U)), Math.round(us ? j.cut / YD3 : j.cut), (us ? j.maxCut / FT : j.maxCut * 100).toFixed(us ? 1 : 0), (j.fall * 100).toFixed(2),
    BANDS.find((b) => b.id === j.band)!.name, j.flown || 'unknown', Math.round(j.score), j.centre[1].toFixed(6), j.centre[0].toFixed(6),
  ])].map((r) => r.join(',')).join('\n') + '\n';
}

export function jobsGeoJson(jobs: Job[]): string {
  return JSON.stringify({
    type: 'FeatureCollection',
    features: jobs.map((j) => ({
      type: 'Feature',
      properties: { field: j.id, area_ha: +(j.area / 1e4).toFixed(2), cut_m3: Math.round(j.cut), cut_m3_per_ha: Math.round(j.cutPerHa), result: BANDS.find((b) => b.id === j.band)!.name, lidar_flown: j.flown || null, outline_score: Math.round(j.score) },
      geometry: { type: 'Polygon', coordinates: [[...j.ring, j.ring[0]]] },
    })),
  });
}
