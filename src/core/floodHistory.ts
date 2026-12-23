// Flood history of one field: every Sentinel-2 picture since 2017, read over the field on the picture's own
// 20 m grid, then turned into floods (how often, how long). Same water rule as flood.ts.
import { fromUrl } from 'geotiff';
import type { Grid, Pt } from './grid';
import {
  BandRef, classify, classifyWindow, CLOUD, covers, DRY, Fetch, fitAffine, latestPerDay, listMonth, mgrsTile, monthsBetween, NODATA,
  S2_BUCKET, Scene, sceneFromItem, SceneWindow, WATER, windowBox,
} from './flood';
import { tr } from './i18n';

export const HISTORY_START = '2017-01-01';
const PX = 20; // m
const MAX_PX = 160_000; // 8 km square; keeps ten years of pictures to about 40 MB
const MIN_WINDOW_CLEAR = 0.05; // below this only the cloud layer is read
/** Brighter than this in near infrared is not open water; brighter than this in green as well is fog or cloud. */
const NIR_MAX = 0.2, HAZE_GREEN = 0.12;
/** A picture counts when at least this share of the field could be seen. */
export const CLEAR_MIN = 0.5;
/** Water in at least this share of the clear pictures is a river, canal or pond, not a flood. */
export const PERM_SHARE = 0.7;
/** Two flooded pictures further apart than this are not assumed to be one flood. */
export const MAX_GAP_DAYS = 30;

// ---------- the piece of the picture tile that holds the field ----------

export interface HistWindow { key: string; tile: ReturnType<typeof mgrsTile>; epsg: number; x0: number; yTop: number; w: number; h: number }

/** All pictures of a tile share one 20 m grid, so one window serves every date. */
export function historyWindow(corners: [number, number][], centre: [number, number]): HistWindow {
  const tile = mgrsTile(centre[0], centre[1]);
  const epsg = (centre[1] >= 0 ? 32600 : 32700) + tile.zone;
  const [xa, ya, xb, yb] = windowBox(corners, epsg, PX);
  const x0 = Math.floor(xa / PX) * PX, yTop = Math.ceil(yb / PX) * PX;
  const w = Math.ceil((xb - x0) / PX), h = Math.ceil((yTop - ya) / PX);
  if (w * h > MAX_PX) throw new Error(tr('the area is over 8 km across; load a smaller area around the field'));
  return { key: `r${WATER_RULE}:${tile.id}:${x0}:${yTop}:${w}:${h}`, tile, epsg, x0, yTop, w, h };
}

/** How much of the field falls in each picture pixel, as [pixel, field cells] for the pixels it touches. */
export function fieldWeights(g: Grid, mask: Uint8Array, win: HistWindow, toPic: (x: number, y: number) => Pt): { px: Uint32Array; wt: Float32Array } {
  const [a, b, c, d, e, f] = fitAffine(g, toPic);
  const sum = new Float32Array(win.w * win.h);
  for (let j = 0; j < g.h; j++)
    for (let i = 0; i < g.w; i++) {
      if (!mask[j * g.w + i]) continue;
      const x = g.x0 + (i + 0.5) * g.cell, y = g.yTop - (j + 0.5) * g.cell;
      const ci = Math.floor((a * x + b * y + c - win.x0) / PX), cj = Math.floor((win.yTop - (d * x + e * y + f)) / PX);
      if (ci >= 0 && cj >= 0 && ci < win.w && cj < win.h) sum[cj * win.w + ci]++;
    }
  const px: number[] = [];
  sum.forEach((v, k) => { if (v > 0) px.push(k); });
  return { px: Uint32Array.from(px), wt: Float32Array.from(px, (k) => sum[k]) };
}

/** The four classes fit in 2 bits, so a year of pictures of a normal field is a few tens of kB. */
export function pack(cls: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(cls.length / 4));
  for (let k = 0; k < cls.length; k++) out[k >> 2] |= (cls[k] & 3) << ((k & 3) * 2);
  return out;
}
export const unpackAt = (p: Uint8Array, k: number) => (p[k >> 2] >> ((k & 3) * 2)) & 3;
export function unpack(p: Uint8Array, n: number): Uint8Array {
  return Uint8Array.from({ length: n }, (_, k) => unpackAt(p, k));
}

// ---------- reading ----------

/** One picture over the field. `cls` is null when the pass missed the field. */
export interface HistPic { id: string; scene: Scene | null; cls: Uint8Array | null }

/** Newest first, one folder per satellite and day. */
export async function listHistory(win: HistWindow, from: string, to: string, f: Fetch, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<string[]> {
  const months = monthsBetween(from, to);
  const out: string[] = [];
  let next = 0, done = 0;
  const worker = async () => {
    while (next < months.length && !signal?.aborted) {
      const [y, m] = months[next++];
      out.push(...await listMonth(win.tile, y, m, f));
      onProgress?.(++done, months.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const day = (s: string) => /_(\d{8})_\d+_L2A\/?$/.exec(s)?.[1] ?? '';
  const a = from.replaceAll('-', ''), b = to.replaceAll('-', '');
  return latestPerDay(out).filter((s) => day(s) >= a && day(s) <= b).sort((p, q) => day(q).localeCompare(day(p)));
}

export const folderId = (folder: string) => folder.replace(/\/$/, '').split('/').pop()!;

/** Read one picture over the window. The cloud layer comes first; fully clouded pictures stop there. */
export async function readHistoryPic(folder: string, win: HistWindow, centre: [number, number], f: Fetch, signal?: AbortSignal): Promise<HistPic> {
  const id = folderId(folder);
  const r = await f(`${S2_BUCKET}/${folder}${id}.json`);
  if (!r.ok) throw new Error(tr('picture details answered {0}', r.status));
  const sc = sceneFromItem((await r.json()) as Record<string, unknown>);
  if (!covers(sc, centre[0], centre[1])) return { id, scene: null, cls: null };
  // about 1 in 200 pictures is listed here but its files were never copied to the public bucket
  if (!sc.scl.startsWith('https:')) return { id, scene: null, cls: null };
  if (sc.epsg !== win.epsg) throw new Error(tr('picture is in another map zone'));
  const n = win.w * win.h;
  const band = async (url: string) => {
    const img = await (await fromUrl(url, {}, signal)).getImage();
    const [ox, oy] = img.getOrigin(), res = img.getResolution()[0], s = PX / res;
    const c0 = Math.round((win.x0 - ox) / PX), r0 = Math.round((oy - win.yTop) / PX);
    const W = Math.floor(img.getWidth() / s), H = Math.floor(img.getHeight() / s);
    const ca = Math.max(0, c0), cb = Math.min(W, c0 + win.w), ra = Math.max(0, r0), rb = Math.min(H, r0 + win.h);
    const out = new Uint16Array(n); // 0 = no data, also for the part beyond the tile edge
    if (cb <= ca || rb <= ra) return out;
    const w = cb - ca, h = rb - ra;
    const v = (await img.readRasters({ window: [ca * s, ra * s, cb * s, rb * s], width: w, height: h, samples: [0], interleave: true, resampleMethod: 'nearest', signal })) as unknown as ArrayLike<number>;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) out[(j + ra - r0) * win.w + i + ca - c0] = v[j * w + i];
    return out;
  };
  const scl = await band(sc.scl);
  const scene = { ...sc, footprint: undefined };
  let clear = 0;
  for (let k = 0; k < n; k++) { const c = classify(scl[k], -1); if (c === DRY || c === WATER) clear++; }
  if (clear < n * MIN_WINDOW_CLEAR) {
    return { id, scene, cls: pack(Uint8Array.from(scl, (v) => (classify(v, -1) === CLOUD ? CLOUD : NODATA))) };
  }
  const [green, swir] = await Promise.all([band(sc.green.url), band(sc.swir.url)]);
  const { cls } = classifyWindow(scl, green, swir, sc.green, sc.swir);
  // near infrared (B8A) sits beside B11 with the same scale; only needed where something looks wet
  if (cls.includes(WATER)) dropHaze(cls, green, await band(sc.swir.url.replace(/B11\.tif$/, 'B8A.tif')), sc.green, sc.swir);
  return { id, scene, cls: pack(cls) };
}

/**
 * Winter fog and thin cloud that the cloud layer missed also pass the water test. Water is dark in near infrared;
 * fog, cloud and leaves are bright. Bright "water" becomes cloud where green is bright too (fog), else dry (crop on wet soil).
 */
export function dropHaze(cls: Uint8Array, green: ArrayLike<number>, nir: ArrayLike<number>, g: BandRef, n: BandRef): void {
  for (let k = 0; k < cls.length; k++)
    if (cls[k] === WATER && nir[k] && nir[k] * n.scale + n.offset >= NIR_MAX) cls[k] = green[k] * g.scale + g.offset >= HAZE_GREEN ? CLOUD : DRY;
}

export function picWindow(pic: HistPic, win: HistWindow): SceneWindow {
  return { w: win.w, h: win.h, x0: win.x0, yTop: win.yTop, cell: PX, cls: unpack(pic.cls!, win.w * win.h), mndwi: new Float32Array(0) };
}

// ---------- how often and how long ----------

export interface HistDay {
  id: string; date: string;
  clear: number; // share of the field seen
  water: number; // flood water as a share of the land seen (rivers and ponds left out)
  flooded: boolean;
  regular: boolean; // inside the yearly water season the user chose to leave out
}
export interface FloodEvent {
  first: string; last: string; // first and last flooded picture
  minDays: number; // first to last flooded picture
  maxDays: number | null; // dry picture before to dry picture after; null when there is none close enough to tell
  worst: number; worstId: string; worstDate: string; pictures: number;
}
export interface YearRow { year: number; clear: number; flooded: number; events: number; worst: number }
export interface Season { from: string; to: string; years: number; ofYears: number } // MM-DD
export interface HistorySummary {
  days: HistDay[]; // clear pictures only, oldest first
  cloudy: number; // dates with a picture but too little of the field seen
  permShare: number; // river / pond share of the field
  events: FloodEvent[];
  years: YearRow[];
  yearsFlooded: number;
  floodedShare: number; // flooded clear pictures / clear pictures counted
  typical: { min: number; max: number | null } | null; // middle flood
  longest: FloodEvent | null;
  worst: FloodEvent | null;
  longestGap: { from: string; to: string; days: number } | null; // longest time with no clear picture
  season: Season | null; // water that comes back at the same weeks in most years
}

const dayNo = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };

/** Half-months (0-23) and their first and last days. */
const halfOf = (d: string) => (Number(d.slice(5, 7)) - 1) * 2 + (Number(d.slice(8)) > 15 ? 1 : 0);
const pad = (n: number) => String(n).padStart(2, '0');
const halfStart = (h: number) => `${pad((h >> 1) + 1)}-${h % 2 ? '16' : '01'}`;
const halfEnd = (h: number) => `${pad((h >> 1) + 1)}-${h % 2 ? pad([31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][h >> 1]) : '15'}`;
const inSeason = (d: string, s: Season) => d.slice(5) >= s.from && d.slice(5) <= s.to;

/**
 * Water seen in the same half-month in most years. In rice country that is usually planting water, which a satellite
 * cannot tell from a flood. Needs 4 years with a clear picture in the half-month and water in 60% of them.
 */
export function regularSeason(days: { date: string; flooded: boolean }[]): Season | null {
  const seen = Array.from({ length: 24 }, () => new Set<string>()), wet = Array.from({ length: 24 }, () => new Set<string>());
  for (const d of days) { const h = halfOf(d.date), y = d.date.slice(0, 4); seen[h].add(y); if (d.flooded) wet[h].add(y); }
  const on = seen.map((s, h) => s.size >= 4 && wet[h].size >= 0.6 * s.size);
  let best: [number, number] | null = null;
  for (let h = 0; h < 24; h++) {
    if (!on[h]) continue;
    let e = h; while (e < 23 && on[e + 1]) e++;
    if (!best || e - h > best[1] - best[0]) best = [h, e];
    h = e;
  }
  if (!best) return null;
  // planting starts early or runs late in some years: take in the half-months either side when they were wet in 1 year of 5
  const edge = (h: number) => h >= 0 && h < 24 && wet[h].size >= 2 && wet[h].size >= 0.2 * seen[h].size;
  best = [edge(best[0] - 1) ? best[0] - 1 : best[0], edge(best[1] + 1) ? best[1] + 1 : best[1]];
  const inside = days.filter((d) => halfOf(d.date) >= best![0] && halfOf(d.date) <= best![1]);
  const ys = (l: typeof inside) => new Set(l.map((d) => d.date.slice(0, 4))).size;
  return { from: halfStart(best[0]), to: halfEnd(best[1]), years: ys(inside.filter((d) => d.flooded)), ofYears: ys(inside) };
}

export function summarise(pics: HistPic[], field: { px: Uint32Array; wt: Float32Array }, opt: { minShare: number; skipSeason: boolean }): HistorySummary {
  const { px, wt } = field;
  const total = wt.reduce((a, b) => a + b, 0);
  // one picture per date: the one that saw most of the field
  const byDate = new Map<string, { p: HistPic; clear: number }>();
  for (const p of pics) {
    if (!p.cls || !p.scene) continue;
    let seen = 0, img = 0;
    for (let n = 0; n < px.length; n++) { const c = unpackAt(p.cls, px[n]); if (c !== NODATA) img += wt[n]; if (c === DRY || c === WATER) seen += wt[n]; }
    if (!img) continue; // the pass missed the field
    const clear = total ? seen / total : 0, old = byDate.get(p.scene.date);
    if (!old || clear > old.clear) byDate.set(p.scene.date, { p, clear });
  }
  const all = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const clearPics = all.filter(([, v]) => v.clear >= CLEAR_MIN);

  const seenN = new Uint16Array(px.length), wetN = new Uint16Array(px.length);
  for (const [, { p }] of clearPics)
    for (let n = 0; n < px.length; n++) { const c = unpackAt(p.cls!, px[n]); if (c === DRY) seenN[n]++; else if (c === WATER) { seenN[n]++; wetN[n]++; } }
  const perm = Array.from(px, (_, n) => seenN[n] >= 10 && wetN[n] >= PERM_SHARE * seenN[n]);
  const permShare = total ? perm.reduce((a, v, n) => a + (v ? wt[n] : 0), 0) / total : 0;

  const days: HistDay[] = clearPics.map(([date, { p, clear }]) => {
    let land = 0, wet = 0;
    for (let n = 0; n < px.length; n++) {
      if (perm[n]) continue;
      const c = unpackAt(p.cls!, px[n]);
      if (c === DRY || c === WATER) { land += wt[n]; if (c === WATER) wet += wt[n]; }
    }
    const water = land ? wet / land : 0;
    return { id: p.id, date, clear, water, flooded: water >= opt.minShare, regular: false };
  });
  const season = regularSeason(days);
  if (opt.skipSeason && season) for (const d of days) if (inSeason(d.date, season)) { d.regular = true; d.flooded = false; }

  const events: FloodEvent[] = [];
  let run: HistDay[] = [], before: HistDay | null = null, prev: HistDay | null = null;
  // `after` = the clear picture that ended the run, if it was dry
  const close = (after: HistDay | null) => {
    if (run.length) {
      const first = run[0].date, last = run[run.length - 1].date;
      const w = run.reduce((a, b) => (b.water > a.water ? b : a));
      events.push({
        first, last, minDays: dayNo(last) - dayNo(first) + 1,
        maxDays: before && after ? dayNo(after.date) - dayNo(before.date) - 1 : null,
        worst: w.water, worstId: w.id, worstDate: w.date, pictures: run.length,
      });
    }
    run = [];
  };
  for (const d of days) {
    const far = prev !== null && dayNo(d.date) - dayNo(prev.date) > MAX_GAP_DAYS;
    // after a long blind spell nothing is known about when the water went, or came
    if (far || d.regular) { close(null); before = null; }
    if (d.regular) { prev = d; continue; }
    if (d.flooded) {
      if (!run.length) before = !far && prev && !prev.regular && !prev.flooded ? prev : null;
      run.push(d);
    } else close(d);
    prev = d;
  }
  close(null);

  const counted = days.filter((d) => !d.regular);
  const ys = [...new Set(counted.map((d) => Number(d.date.slice(0, 4))))];
  const years = ys.map((year): YearRow => {
    const l = counted.filter((d) => Number(d.date.slice(0, 4)) === year), f = l.filter((d) => d.flooded);
    return { year, clear: l.length, flooded: f.length, events: events.filter((e) => Number(e.first.slice(0, 4)) === year).length, worst: Math.max(0, ...l.map((d) => d.water)) };
  });
  let gap: HistorySummary['longestGap'] = null;
  for (let k = 1; k < days.length; k++) {
    const n = dayNo(days[k].date) - dayNo(days[k - 1].date);
    if (!gap || n > gap.days) gap = { from: days[k - 1].date, to: days[k].date, days: n };
  }
  const caps = events.map((e) => e.maxDays).filter((v): v is number => v !== null);
  return {
    days, cloudy: all.length - clearPics.length, permShare, events, years,
    yearsFlooded: years.filter((y) => y.flooded > 0).length,
    floodedShare: counted.length ? counted.filter((d) => d.flooded).length / counted.length : NaN,
    typical: events.length ? { min: Math.round(median(events.map((e) => e.minDays))), max: caps.length * 2 > events.length ? Math.round(median(events.map((e) => e.maxDays ?? Infinity))) : null } : null,
    longest: events.length ? events.reduce((a, b) => (b.minDays > a.minDays ? b : a)) : null,
    worst: events.length ? events.reduce((a, b) => (b.worst > a.worst ? b : a)) : null,
    longestGap: gap, season,
  };
}

/** The dry picture to compare a flooded one with: the last clear, nearly dry one before it, else the first after. */
export function dryFor(days: HistDay[], date: string): HistDay | null {
  const ok = days.filter((d) => d.clear >= 0.9 && d.water < 0.05);
  return ok.filter((d) => d.date < date).pop() ?? ok.find((d) => d.date > date) ?? null;
}

export function historyCsv(s: HistorySummary): string {
  const p = (v: number) => (v * 100).toFixed(1);
  const state = (d: HistDay) => (d.regular ? 'left out (yearly water season)' : d.flooded ? 'flooded' : 'not flooded');
  return ['date,field_seen_pct,flood_water_pct,state,picture', ...s.days.map((d) => `${d.date},${p(d.clear)},${p(d.water)},${state(d)},${d.id}`)].join('\n') + '\n';
}

// ---------- kept in the browser, so the next visit only reads new pictures ----------

const DB = 'terragrade-flood-history', STORE = 'fields', KEEP = 6;
/** Raise this when the water test in flood.ts changes, so saved pictures are read again with the new test. */
export const WATER_RULE = 1;
interface Saved { key: string; savedAt: string; complete: boolean; pics: HistPic[] }

async function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'key' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  try {
    return await new Promise<T>((ok, no) => {
      const t = db.transaction(STORE, mode), q = run(t.objectStore(STORE));
      t.oncomplete = () => ok(q.result);
      t.onerror = t.onabort = () => no(t.error);
    });
  } finally { db.close(); }
}

export async function loadHistory(key: string): Promise<Saved | null> {
  try { return (await store<Saved | undefined>('readonly', (s) => s.get(key))) ?? null; } catch { return null; }
}

/** Best effort: private windows and full disks just mean reading the pictures again next time. */
export async function saveHistory(key: string, pics: HistPic[], complete: boolean): Promise<void> {
  try {
    await store('readwrite', (s) => s.put({ key, savedAt: new Date().toISOString(), complete, pics } satisfies Saved));
    const all = await store<Saved[]>('readonly', (s) => s.getAll());
    for (const old of all.sort((a, b) => b.savedAt.localeCompare(a.savedAt)).slice(KEEP)) await store('readwrite', (s) => s.delete(old.key));
  } catch { /* not saved */ }
}
