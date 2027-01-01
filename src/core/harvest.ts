// Harvest window planner: a levelling machine can only work bare ground. Free Sentinel-2 pictures show when a booked field
// is bare: its greenness has dropped and its straw is gone. Greenness alone is not enough, because ripe wheat standing in
// the field is as pale as stubble. The jobs are then put in driving order and fitted into the days before the next sowing.
import { fromUrl } from 'geotiff';
import type { Pt } from './grid';
import { pointInPolygon } from './grid';
import { covers, mgrsTile, type Scene } from './flood';
import { pool, type TilePoints, tileScenes } from './district';
import { greenness } from './cropHealth';
import { lonLatToUtm } from './utm';
import { dayAdd, dayGap } from './irrigation';
import { farmCsvCell, type FarmRow } from './farm';
import { dateText, tr } from './i18n';

type LonLat = [number, number];

// ---------- greenness of each field, date by date ----------

/** One field on one date: middle greenness, straw index (only read once the green has gone), and share the satellite could see. */
export interface Reading { date: string; v: number; straw: number | null; clear: number }

/** Greenness at or over GREEN is a standing crop; under LOW the crop is ripe or off. */
export const GREEN = 0.5, LOW = 0.3;
/**
 * Straw index (NDTI, the two short-wave bands B11 and B12): dry crop and stubble hold it up, bare soil does not. On real
 * pictures of 2026 at Moonak (wheat and rice) and Osceola, Arkansas it fell from 0.11-0.20 to under 0.07 in one step,
 * two to five weeks after the green had gone. Results hardly change between 0.07 and 0.09.
 */
export const STRAW = 0.08;
/** A date counts only when at least this share of the field was free of cloud. */
const MIN_CLEAR = 0.5;
/** How far back to look: long enough to see the crop green before it ripened. */
export const LOOK_BACK = 120;

export interface FieldShape { name: string; ring: LonLat[]; centre: LonLat }

/** Picture pixels (10 m) of a field: those 10 m clear of the edge, or every one inside when the field is too narrow for that. */
export function fieldPixels(ring: Pt[], x0: number, yTop: number, cell: number, w: number, h: number): number[] {
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]), all: number[] = [], inner: number[] = [];
  const i0 = Math.max(0, Math.floor((Math.min(...xs) - x0) / cell)), i1 = Math.min(w - 1, Math.floor((Math.max(...xs) - x0) / cell));
  const j0 = Math.max(0, Math.floor((yTop - Math.max(...ys)) / cell)), j1 = Math.min(h - 1, Math.floor((yTop - Math.min(...ys)) / cell));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const x = x0 + (i + 0.5) * cell, y = yTop - (j + 0.5) * cell;
    if (!pointInPolygon(x, y, ring)) continue;
    all.push(j * w + i);
    if ([[10, 0], [-10, 0], [0, 10], [0, -10]].every(([a, b]) => pointInPolygon(x + a, y + b, ring))) inner.push(j * w + i);
  }
  return inner.length >= 0.3 * all.length ? inner : all;
}

const middle = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
/** The greenness of one field on one picture (NaN = cloud); null when too little of it was seen. */
export function readingOf(date: string, ndvi: Float32Array, px: number[]): Reading | null {
  const v = px.map((k) => ndvi[k]).filter((q) => !Number.isNaN(q));
  if (!px.length || v.length < MIN_CLEAR * px.length) return null;
  return { date, v: middle(v), straw: null, clear: v.length / px.length };
}
/** Straw index of the clear pixels of a field. Both bands are stored on one scale. */
export function strawOf(ndvi: Float32Array, b11: ArrayLike<number>, b12: ArrayLike<number>, px: number[], off = 0): number | null {
  const v = px.filter((k) => !Number.isNaN(ndvi[k]) && b11[k] && b12[k]).map((k) => (b11[k] - b12[k]) / (b11[k] + b12[k] + 2 * off));
  return v.length ? middle(v) : null;
}

/** Fields close enough together to be read in one go (box up to `span` metres across). */
export function clusters(boxes: [number, number, number, number][], span = 4000): number[][] {
  const out: { box: [number, number, number, number]; ids: number[] }[] = [];
  boxes.forEach((b, id) => {
    for (const c of out) {
      const u: typeof b = [Math.min(b[0], c.box[0]), Math.min(b[1], c.box[1]), Math.max(b[2], c.box[2]), Math.max(b[3], c.box[3])];
      if (u[2] - u[0] <= span && u[3] - u[1] <= span) { c.box = u; c.ids.push(id); return; }
    }
    out.push({ box: b, ids: [id] });
  });
  return out.map((c) => c.ids);
}

/** Every field's reading from one picture. The small cloud picture is read first, and the big bands only where it is clear. */
export async function readFields(sc: Scene, fields: FieldShape[], signal?: AbortSignal): Promise<Map<string, Reading>> {
  const out = new Map<string, Reading>();
  if (!sc.red || !sc.nir) return out;
  const zone = sc.epsg % 100, north = sc.epsg < 32700;
  const rings = fields.map((f) => f.ring.map(([lon, lat]) => lonLatToUtm(lon, lat, zone, north)));
  const boxes = rings.map((r) => [Math.min(...r.map((p) => p[0])), Math.min(...r.map((p) => p[1])), Math.max(...r.map((p) => p[0])), Math.max(...r.map((p) => p[1]))] as [number, number, number, number]);
  const open = async (url: string) => (await fromUrl(url, {}, signal)).getImage();
  const iS = await open(sc.scl), [ox, oy] = iS.getOrigin(), res = iS.getResolution()[0];
  type Two = Promise<[Awaited<ReturnType<typeof open>>, Awaited<ReturnType<typeof open>>]>;
  let bands: Two | null = null, swir: Two | null = null;
  for (const ids of clusters(boxes)) {
    const at = (k: number, f: (...v: number[]) => number) => f(...ids.map((id) => boxes[id][k]));
    const c0 = Math.max(0, Math.floor((at(0, Math.min) - ox) / res)), c1 = Math.min(iS.getWidth(), Math.ceil((at(2, Math.max) - ox) / res));
    const r0 = Math.max(0, Math.floor((oy - at(3, Math.max)) / res)), r1 = Math.min(iS.getHeight(), Math.ceil((oy - at(1, Math.min)) / res));
    if (c1 <= c0 || r1 <= r0 || c1 - c0 > 1500 || r1 - r0 > 1500) continue;
    const read = async (img: typeof iS, m: number, w: number, h: number) => (await img.readRasters({ window: [c0 * m, r0 * m, c1 * m, r1 * m], width: w, height: h, samples: [0], interleave: true, resampleMethod: 'nearest', signal })) as unknown as ArrayLike<number>;
    const w = (c1 - c0) * 2, h = (r1 - r0) * 2, x0 = ox + c0 * res, yTop = oy - r0 * res;
    const scl = await read(iS, 1, w, h), px = ids.map((id) => fieldPixels(rings[id], x0, yTop, res / 2, w, h));
    if (!px.some((p) => p.length && p.filter((k) => scl[k] >= 4 && scl[k] <= 7).length >= MIN_CLEAR * p.length)) continue;
    const [iR, iN] = await (bands ??= Promise.all([open(sc.red.url), open(sc.nir.url)]));
    const [red, nir] = await Promise.all([read(iR, 2, w, h), read(iN, 2, w, h)]), v = greenness(scl, red, nir, sc);
    const rs = px.map((p) => readingOf(sc.date, v, p));
    if (rs.some((r) => r && r.v < LOW)) {
      const [i1, i2] = await (swir ??= Promise.all([open(sc.swir.url), open(sc.scl.replace(/SCL\.tif$/, 'B12.tif'))]));
      const [b11, b12] = await Promise.all([read(i1, 1, w, h), read(i2, 1, w, h)]);
      rs.forEach((r, n) => { if (r && r.v < LOW) r.straw = strawOf(v, b11, b12, px[n], sc.swir.offset / sc.swir.scale); });
    }
    rs.forEach((r, n) => { if (r) out.set(fields[ids[n]].name, r); });
  }
  return out;
}

/**
 * The tile to read each field from. Tiles run about 9.8 km over into the next ones to the east and south, so a group of fields
 * on a tile border is read from one tile instead of two where that is possible.
 */
export function shareTiles(centres: LonLat[]): ReturnType<typeof mgrsTile>[] {
  const own = centres.map(([lon, lat]) => mgrsTile(lon, lat)), all = new Map<string, { t: ReturnType<typeof mgrsTile>; e: number; n: number; north: boolean }>();
  const xy = centres.map(([lon, lat], k) => lonLatToUtm(lon, lat, own[k].zone, lat >= 0));
  own.forEach((t, k) => all.set(t.id, { t, e: Math.floor(xy[k][0] / 1e5) * 1e5, n: Math.floor(xy[k][1] / 1e5) * 1e5 + 1e5, north: centres[k][1] >= 0 }));
  const SPAN = 109000;
  const fits = centres.map((c, k) => [...all.values()].filter((q) => q.t.zone === own[k].zone && (q.t.id === own[k].id || (c[1] >= 0 === q.north
    && xy[k][0] >= q.e && xy[k][0] <= q.e + SPAN && xy[k][1] <= q.n && xy[k][1] >= q.n - SPAN))));
  const votes = new Map<string, number>();
  for (const f of fits) for (const q of f) votes.set(q.t.id, (votes.get(q.t.id) ?? 0) + 1);
  return fits.map((f) => f.reduce((a, b) => (votes.get(b.t.id)! > votes.get(a.t.id)! ? b : a)).t);
}

/** Every picture of the last 30 days, and before that the two least cloudy of every 10 days: enough to see the season. */
export function thinOut<T extends { date: string; cloud: number }>(pics: T[], to: string): T[] {
  const bins = new Map<number, T[]>();
  for (const p of pics) { const age = dayGap(p.date, to), k = age <= 30 ? -1 : Math.floor(age / 10); bins.set(k, [...(bins.get(k) ?? []), p]); }
  return [...bins].flatMap(([k, v]) => (k < 0 ? v : v.sort((a, b) => (a.cloud || 0) - (b.cloud || 0)).slice(0, 2)));
}

/** Readings of every field between two dates. `fromFor` lets a field that was read before start from its last look. */
export async function watchFields(fields: FieldShape[], fromFor: (name: string) => string, to: string, say: (done: number, total: number) => void, signal?: AbortSignal): Promise<{ got: Map<string, Reading[]>; failed: number; pictures: number }> {
  const tiles = new Map<string, TilePoints & { fields: FieldShape[] }>();
  shareTiles(fields.map((f) => f.centre)).forEach((tile, k) => {
    const f = fields[k], t = tiles.get(tile.id);
    if (t) { t.fields.push(f); t.pts.push(f.centre); } else tiles.set(tile.id, { id: tile.id, tile, pts: [f.centre], fields: [f] });
  });
  const got = new Map<string, Reading[]>(fields.map((f) => [f.name, []])), jobs: { sc: Scene; fields: FieldShape[] }[] = [];
  for (const t of tiles.values()) {
    const from = t.fields.map((f) => fromFor(f.name)).reduce((a, b) => (a < b ? a : b));
    for (const sc of thinOut((await tileScenes(t, from, to, signal)).filter((q) => !(q.cloud > 95) && t.pts.some((p) => covers(q, p[0], p[1]))), to)) {
      const on = t.fields.filter((f) => sc.date >= fromFor(f.name) && covers(sc, f.centre[0], f.centre[1]));
      if (on.length) jobs.push({ sc, fields: on });
    }
  }
  let done = 0, failed = 0;
  say(0, jobs.length);
  await pool(jobs, 4, async (j) => {
    signal?.throwIfAborted();
    try { for (const [name, r] of await readFields(j.sc, j.fields, signal)) got.get(name)!.push(r); } catch (e) { if (signal?.aborted) throw e; failed++; }
    say(++done, jobs.length);
  });
  if (jobs.length && failed === jobs.length) throw new Error(tr('none of the satellite pictures could be read'));
  return { got, failed, pictures: jobs.length };
}

/** Old and new readings together, one a date, oldest first, without those from before `from`. */
export function mergeReadings(a: Reading[], b: Reading[], from: string): Reading[] {
  const m = new Map<string, Reading>();
  for (const r of [...a, ...b]) { const q = m.get(r.date); if (r.date >= from && (!q || r.clear >= q.clear)) m.set(r.date, r); }
  return [...m.values()].sort((x, y) => (x.date < y.date ? -1 : 1));
}

// ---------- is the ground bare? ----------

export type CropState = 'unseen' | 'standing' | 'turning' | 'straw' | 'check' | 'bare' | 'again';
export interface CropLook {
  state: CropState;
  /** date of the last clear look */
  seen: string;
  /** the change that made the state (green gone, or ground bare) came after `last` and by `first`; '' when not seen to happen */
  last: string;
  first: string;
}
const bareSoil = (r: Reading) => r.v < LOW && r.straw !== null && r.straw < STRAW;

/**
 * straw = the green has gone but straw still covers the ground: ripe, or cut and not cleared. bare = no crop and no straw on
 * two dates in a row; check = on the last date only, which thin cloud can do. turning = well below its best. again = the
 * green went and came back, so the gap between crops is over.
 */
export function cropLook(rs: Reading[]): CropLook {
  const n = rs.length, seen = n ? rs[n - 1].date : '';
  const at = (state: CropState, k: number): CropLook => ({ state, seen, last: k > 0 ? rs[k - 1].date : '', first: k >= 0 ? rs[k].date : '' });
  if (!n) return at('unseen', -1);
  const now = rs[n - 1];
  // last date with the green gone, and the start of that stretch
  let e = n - 1;
  while (e >= 0 && rs[e].v >= LOW) e--;
  let b = e;
  while (b > 0 && rs[b - 1].v < LOW) b--;
  const lows = rs.slice(Math.max(b, e - 3), e + 1);
  if (e >= 0 && (e === n - 1 || (lows.length >= 2 && now.v < Math.min(...lows.map((r) => r.v)) + 0.1))) {
    for (let k = b; k < e; k++) if (bareSoil(rs[k]) && bareSoil(rs[k + 1])) return at('bare', k);
    return bareSoil(rs[e]) ? at('check', e) : at('straw', b);
  }
  if (lows.length >= 2 && rs.slice(0, b).some((r) => r.v >= GREEN)) return at('again', e + 1);
  const best = Math.max(...rs.map((r) => r.v));
  return at(best >= GREEN && n > 1 && now.v < 0.7 * best && rs[n - 2].v < 0.85 * best ? 'turning' : 'standing', -1);
}

// ---------- bookings, kept on the device ----------

export interface Booking {
  /** first day the field is free, as the farmer says; '' = go by the satellite */
  free: string;
  /** machine hours typed by the user; null = worked out */
  hours: number | null;
  /** finish by, when this field differs from the rest */
  by: string;
  /** day the job was finished */
  done: string;
  /** the outline the readings belong to */
  shape: string;
  checked: string;
  looks: Reading[];
}
export interface HarvestSettings {
  start: string; // first working day; '' or past = today
  by: string; // finish levelling by
  dayHours: number;
  kmh: number;
  /** hours a hectare, for fields with no saved cut volume */
  perHa: number;
  /** days from the green going to bare ground, used only to guess a date */
  clearing: number;
  base: LonLat | null; // where the machine starts from
}
export interface HarvestBook { settings: HarvestSettings; jobs: Record<string, Booking> }

export const DEFAULT_SETTINGS: HarvestSettings = { start: '', by: '', dayHours: 8, kmh: 15, perHa: 5, clearing: 21, base: null };
export const LIMITS = { dayHours: [1, 24], kmh: [1, 90], perHa: [0.1, 100], clearing: [0, 90] } as const;
export const MAX_HOURS = 1000;
export const shapeKey = (ring: LonLat[]) => `${ring.length}:${ring.map((p) => p.map((v) => v.toFixed(5)).join()).join(';')}`;
export const newBooking = (ring: LonLat[]): Booking => ({ free: '', hours: null, by: '', done: '', shape: shapeKey(ring), checked: '', looks: [] });

const KEY = 'tg.harvest.v1';
const isDay = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`));
const day = (x: unknown) => (isDay(x) ? x : '');
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** The bookings read back from storage; anything damaged is dropped. */
export function loadBook(store: Pick<Storage, 'getItem'> = localStorage): HarvestBook {
  let raw: { settings?: Partial<HarvestSettings>; jobs?: Record<string, Partial<Booking>> } | null = null;
  try { raw = JSON.parse(store.getItem(KEY) || 'null'); } catch { /* damaged: start again */ }
  const s = raw?.settings ?? {}, lim = (k: keyof typeof LIMITS) => { const v = s[k]; return num(v) && v >= LIMITS[k][0] && v <= LIMITS[k][1] ? v : DEFAULT_SETTINGS[k]; };
  const base = Array.isArray(s.base) && num(s.base[0]) && num(s.base[1]) && Math.abs(s.base[0]) <= 180 && Math.abs(s.base[1]) <= 90 ? [s.base[0], s.base[1]] as LonLat : null;
  const jobs: HarvestBook['jobs'] = {};
  for (const [name, j] of Object.entries(raw?.jobs ?? {})) {
    if (!j || typeof j !== 'object') continue;
    jobs[name] = {
      free: day(j.free), by: day(j.by), done: day(j.done), checked: day(j.checked), shape: typeof j.shape === 'string' ? j.shape : '',
      hours: num(j.hours) && j.hours > 0 && j.hours <= MAX_HOURS ? j.hours : null,
      looks: Array.isArray(j.looks) ? j.looks.filter((r) => r && isDay(r.date) && num(r.v) && num(r.clear) && (r.straw === null || num(r.straw))) : [],
    };
  }
  return { settings: { start: day(s.start), by: day(s.by), dayHours: lim('dayHours'), kmh: lim('kmh'), perHa: lim('perHa'), clearing: lim('clearing'), base }, jobs };
}
export function saveBook(b: HarvestBook, store: Pick<Storage, 'setItem'> = localStorage): void {
  const jobs = Object.fromEntries(Object.entries(b.jobs).map(([k, j]) => [k, { ...j, looks: j.looks.map((r) => ({ date: r.date, v: +r.v.toFixed(3), straw: r.straw === null ? null : +r.straw.toFixed(3), clear: +r.clear.toFixed(2) })) }]));
  store.setItem(KEY, JSON.stringify({ settings: b.settings, jobs }));
}

// ---------- when is each field free, and how long does it take ----------

export type FreeFrom = 'user' | 'seen' | 'guess' | 'none';
/** First day the machine could work a field: what the farmer says, else bare ground seen, else a guess from when the green went. */
export function freeFrom(b: Booking, look: CropLook, clearing: number, today: string): { date: string; how: FreeFrom } {
  if (look.state === 'bare' && !(b.free > today && b.free > look.seen)) return { date: look.first, how: 'seen' };
  if (b.free) return { date: b.free, how: 'user' };
  if (look.state === 'check') return { date: look.first, how: 'guess' };
  if (look.state === 'straw') {
    const d = dayAdd(look.first, clearing), next = dayAdd(today, 1);
    return { date: d > next ? d : next, how: 'guess' };
  }
  return { date: '', how: 'none' };
}

/** Machine hours: typed in, else from the saved cut volume and the field's own machine rate, else from its size. */
export function jobHours(b: Booking, area: number, cut: number | undefined, m3PerHour: number, perHa: number): { hours: number; how: 'user' | 'cut' | 'area' } {
  if (b.hours) return { hours: b.hours, how: 'user' };
  if (cut && cut > 0 && m3PerHour > 0) return { hours: Math.min(MAX_HOURS, Math.max(0.5, cut / m3PerHour)), how: 'cut' };
  return { hours: Math.min(MAX_HOURS, Math.max(0.5, (area / 1e4) * perHa)), how: 'area' };
}

// ---------- the route ----------

export interface Job { name: string; at: LonLat; hours: number; free: string; by: string }
export interface Stop {
  name: string;
  km: number; // road from the stop before
  from: string; // first day on the field
  to: string; // last day
  hours: number;
  wait: number; // working hours stood idle before the field was free
  late: number; // days past its finish-by date
}
export interface Route { stops: Stop[]; end: string; km: number; hours: number; late: number }

/** Roads are longer than a straight line; about 1.3 times is usual. */
export const ROAD = 1.3;
export function roadKm(a: LonLat, b: LonLat): number {
  const r = Math.PI / 180, dy = (b[1] - a[1]) * r, dx = (b[0] - a[0]) * r;
  const h = Math.sin(dy / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dx / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h))) * ROAD;
}

export interface RouteInput { jobs: Job[]; start: string; dayHours: number; kmh: number; base: LonLat | null }

/**
 * Best driving order for one machine. In order of weight: fewest fields past their finish-by date, fewest days late, then the
 * earliest finish with short roads, and work done early rather than waiting about. The clock counts working hours from the first morning, and the machine stays where it
 * stopped overnight. Good starting orders are improved by moving and turning round parts of the route until nothing helps;
 * that finds a good order, not always the very best one.
 */
export function planRoute(q: RouteInput): Route {
  const { jobs, dayHours: H } = q, n = jobs.length, first = (d: string) => Math.max(0, dayGap(q.start, d)) * H;
  const free = jobs.map((j) => first(j.free)), due = jobs.map((j) => (j.by ? (dayGap(q.start, j.by) + 1) * H : Infinity));
  const km = jobs.map((a) => jobs.map((b) => roadKm(a.at, b.at))), km0 = jobs.map((j) => (q.base ? roadKm(q.base, j.at) : 0));
  const E = 1e-6;
  const cost = (o: number[]) => {
    let t = 0, road = 0, missed = 0, late = 0, ends = 0;
    for (let k = 0; k < o.length; k++) {
      const j = o[k], d = k ? km[o[k - 1]][j] : km0[j];
      road += d;
      t = Math.max(t + d / q.kmh, free[j]) + jobs[j].hours;
      ends += t;
      if (t > due[j] + E) { missed++; late += (t - due[j]) / H; }
    }
    return missed * 1e7 + late * 1e3 + t + 0.1 * road + (0.2 * ends) / n;
  };
  const better = (o: number[]) => {
    let best = o, c = cost(o);
    for (let again = true, pass = 0; again && pass < 30; pass++) {
      again = false;
      const tryIt = (p: number[]) => { const v = cost(p); if (v < c - E) { best = p; c = v; again = true; } };
      for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (a !== b) { const p = [...best], [j] = p.splice(a, 1); p.splice(b, 0, j); tryIt(p); }
      for (let a = 0; a < n - 1; a++) for (let b = a + 1; b < n; b++) tryIt([...best.slice(0, a), ...best.slice(a, b + 1).reverse(), ...best.slice(b + 1)]);
    }
    return { best, c };
  };
  const ids = jobs.map((_, k) => k);
  const nearest = () => { // always the field that can be started soonest
    const left = new Set(ids), o: number[] = [];
    let t = 0;
    while (left.size) {
      const prev = o[o.length - 1], go = (j: number) => Math.max(t + (o.length ? km[prev][j] : km0[j]) / q.kmh, free[j]);
      const j = [...left].reduce((a, b) => (go(b) < go(a) - E ? b : a));
      t = go(j) + jobs[j].hours; left.delete(j); o.push(j);
    }
    return o;
  };
  const starts = [[...ids].sort((a, b) => free[a] - free[b]), [...ids].sort((a, b) => due[a] - due[b] || free[a] - free[b]), nearest()];
  const o = n ? starts.map(better).reduce((a, b) => (b.c < a.c - E ? b : a)).best : [];

  const stops: Stop[] = [];
  let t = 0;
  for (let k = 0; k < o.length; k++) {
    const j = jobs[o[k]], d = k ? km[o[k - 1]][o[k]] : km0[o[k]], there = t + d / q.kmh, on = Math.max(there, free[o[k]]);
    t = on + j.hours;
    const to = dayAdd(q.start, Math.ceil(t / H - E) - 1);
    stops.push({ name: j.name, km: d, from: dayAdd(q.start, Math.floor(on / H + E)), to, hours: j.hours, wait: on - there, late: j.by ? Math.max(0, dayGap(j.by, to)) : 0 });
  }
  return { stops, end: stops.length ? stops[stops.length - 1].to : '', km: stops.reduce((s, q) => s + q.km, 0), hours: stops.reduce((s, q) => s + q.hours, 0), late: stops.filter((q) => q.late > 0).length };
}

/** Shortest working day (whole hours, up to 16) that gets every field done in time; null when none does. */
export function hoursToFit(q: RouteInput): number | null {
  for (let h = Math.floor(q.dayHours) + 1; h <= 16; h++) if (planRoute({ ...q, dayHours: h }).late === 0) return h;
  return null;
}

/** The plan as a spreadsheet. English, like the other data exports. */
export function routeCsv(r: Route, rows: FarmRow[]): string {
  const head = ['Stop', 'Field', 'From', 'To', 'Machine hours', 'Road km', 'Days late', 'Latitude', 'Longitude'];
  return [head, ...r.stops.map((s, k) => {
    const c = rows.find((f) => f.name === s.name)?.centre;
    return [k + 1, s.name, s.from, s.to, +s.hours.toFixed(1), +s.km.toFixed(1), s.late, c ? c[1].toFixed(6) : '', c ? c[0].toFixed(6) : ''];
  })].map((l) => l.map(farmCsvCell).join(',')).join('\n') + '\n';
}
export const shortDay = (d: string) => dateText(new Date(`${d}T00:00:00Z`), { day: 'numeric', month: 'short', timeZone: 'UTC' });
