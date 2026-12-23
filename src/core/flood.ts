// Flood maps from free Sentinel-2 pictures, joined with the field's own elevation.
// Pictures come from the public, browser-readable copy on AWS (sentinel-cogs, Element 84),
// so no server or login is needed. Water = a positive
// MNDWI (green vs short-wave infrared). Clouds and cloud shadow are kept apart as "couldn't see".
import { fromUrl } from 'geotiff';
import type { Grid, Pt } from './grid';
import { lonLatToUtm } from './utm';
import { tr } from './i18n';

export const S2_BUCKET = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com';
const S2_PREFIX = 'sentinel-s2-l2a-cogs';

// ---------- finding the pictures ----------

const BANDS = 'CDEFGHJKLMNPQRSTUVWX';
const COLS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const ROWS = 'ABCDEFGHJKLMNPQRSTUV';

/** Sentinel-2 / MGRS tile (100 km square) that holds a point, e.g. 43REQ. */
export function mgrsTile(lon: number, lat: number): { zone: number; band: string; square: string; id: string } {
  if (!(lat >= -80 && lat <= 84)) throw new Error(tr('Sentinel-2 tiles stop at 80°S and 84°N'));
  let zone = Math.min(60, Math.floor((lon + 180) / 6) + 1);
  // Norway and Svalbard exceptions
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) zone = 32;
  if (lat >= 72) {
    if (lon >= 0 && lon < 9) zone = 31; else if (lon >= 9 && lon < 21) zone = 33;
    else if (lon >= 21 && lon < 33) zone = 35; else if (lon >= 33 && lon < 42) zone = 37;
  }
  const band = BANDS[Math.min(19, Math.floor((lat + 80) / 8))];
  const [e, n] = lonLatToUtm(lon, lat, zone, lat >= 0);
  const col = COLS[(zone - 1) % 3][Math.floor(e / 100000) - 1];
  const row = ROWS[(Math.floor(n / 100000) + (zone % 2 === 0 ? 5 : 0)) % 20];
  const square = `${col}${row}`;
  return { zone, band, square, id: `${zone}${band}${square}` };
}

export interface BandRef { url: string; scale: number; offset: number }
export interface Scene {
  id: string;
  date: string; // YYYY-MM-DD (UTC)
  time: string; // ISO
  cloud: number; // % of the whole 110 km tile
  epsg: number; // UTM of the picture
  scl: string; // scene classification, 20 m
  green: BandRef; // B03, 10 m
  swir: BandRef; // B11, 20 m
  preview?: string;
  footprint?: [number, number][]; // lon/lat outline of the part of the tile this pass imaged
  red?: BandRef; // B04, 10 m (crop greenness)
  nir?: BandRef; // B08, 10 m
}

export type Fetch = (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string>; json(): Promise<unknown> }>;

/** Months from `from` to `to` as [year, month 1-12]. */
export function monthsBetween(from: string, to: string): [number, number][] {
  const [y0, m0] = from.split('-').map(Number), [y1, m1] = to.split('-').map(Number);
  const out: [number, number][] = [];
  for (let y = y0, m = m0; y < y1 || (y === y1 && m <= m1); m === 12 ? (y++, (m = 1)) : m++) out.push([y, m]);
  return out;
}

/** Folder names in one month of a tile (S3 list with delimiter). */
export async function listMonth(tile: ReturnType<typeof mgrsTile>, y: number, m: number, f: Fetch): Promise<string[]> {
  const prefix = `${S2_PREFIX}/${tile.zone}/${tile.band}/${tile.square}/${y}/${m}/`;
  const out: string[] = [];
  let token = '';
  for (let page = 0; page < 5; page++) {
    const r = await f(`${S2_BUCKET}/?list-type=2&delimiter=/&prefix=${encodeURIComponent(prefix)}${token ? `&continuation-token=${encodeURIComponent(token)}` : ''}`);
    if (!r.ok) throw new Error(tr('the picture list answered {0}', r.status));
    const xml = await r.text();
    for (const mm of xml.matchAll(/<Prefix>([^<]+)<\/Prefix>/g)) if (mm[1] !== prefix) out.push(mm[1]);
    const t = /<NextContinuationToken>([^<]+)</.exec(xml);
    if (!t || !/<IsTruncated>true/.test(xml)) break;
    token = t[1];
  }
  return out;
}

/** Keep one folder per day: the highest processing number (S2A_43REQ_20250907_1_L2A beats _0_). */
export function latestPerDay(folders: string[]): string[] {
  const best = new Map<string, { f: string; n: number }>();
  for (const f of folders) {
    const m = /(S2[ABC])_([0-9A-Z]{5})_(\d{8})_(\d+)_L2A\/?$/.exec(f);
    if (!m) continue;
    const key = `${m[1]}${m[3]}`, n = Number(m[4]);
    const b = best.get(key);
    if (!b || n > b.n) best.set(key, { f, n });
  }
  return [...best.values()].map((b) => b.f);
}

/** A STAC item from the bucket, cut down to what the flood map needs. */
export function sceneFromItem(it: Record<string, unknown>): Scene {
  const p = it.properties as Record<string, unknown>;
  const a = it.assets as Record<string, { href: string; 'raster:bands'?: { scale?: number; offset?: number }[] }>;
  const band = (k: string): BandRef => {
    const rb = a[k]?.['raster:bands']?.[0];
    if (!a[k]) throw new Error(tr('picture has no {0} band', k));
    // since 2022 ESA adds 1000 to every value; this copy has mostly taken it off already but still lists the offset
    return { url: a[k].href, scale: rb?.scale ?? 0.0001, offset: p['earthsearch:boa_offset_applied'] === true ? 0 : rb?.offset ?? 0 };
  };
  const time = String(p.datetime);
  return {
    id: String(it.id), time, date: time.slice(0, 10), cloud: Number(p['eo:cloud_cover'] ?? NaN),
    epsg: Number(p['proj:epsg']), scl: a.scl.href, green: band('green'), swir: band('swir16'), preview: a.thumbnail?.href,
    footprint: outerRing(it.geometry),
    red: surfaceBand(it, 'red'), nir: surfaceBand(it, 'nir'),
  };
}

/** Scale and offset that turn a band's stored numbers into reflectance. Since 2022 ESA adds 1000 to every value; this copy has mostly
 * taken it off already but still lists the offset, so it only counts when the picture does not say it has been applied. */
export function surfaceBand(it: Record<string, unknown>, k: string): BandRef | undefined {
  const a = (it.assets as Record<string, { href: string; 'raster:bands'?: { scale?: number; offset?: number }[] }>)[k];
  if (!a) return undefined;
  const rb = a['raster:bands']?.[0], done = (it.properties as Record<string, unknown>)['earthsearch:boa_offset_applied'] === true;
  return { url: a.href, scale: rb?.scale ?? 0.0001, offset: done ? 0 : rb?.offset ?? 0 };
}

function outerRing(geom: unknown): [number, number][] | undefined {
  const gm = geom as { type?: string; coordinates?: unknown } | null;
  if (gm?.type === 'Polygon') return (gm.coordinates as [number, number][][])[0];
  if (gm?.type === 'MultiPolygon') return (gm.coordinates as [number, number][][][]).flatMap((p) => p[0]);
  return undefined;
}

/** True when the pass imaged the point (a tile is often only partly covered by one pass). */
export function covers(s: Scene, lon: number, lat: number): boolean {
  if (!s.footprint || s.footprint.length < 3) return true;
  let inside = false;
  const f = s.footprint;
  for (let k = 0, l = f.length - 1; k < f.length; l = k++) {
    const [xi, yi] = f[k], [xj, yj] = f[l];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Every Sentinel-2 picture that imaged the point, between two dates (YYYY-MM-DD), oldest first. */
export async function listScenes(lon: number, lat: number, from: string, to: string, f: Fetch = fetch as unknown as Fetch, onProgress?: (done: number, total: number) => void): Promise<Scene[]> {
  if (from > to) throw new Error(tr('the start date is after the end date'));
  const months = monthsBetween(from, to);
  if (months.length > 12) throw new Error(tr('pick 12 months or fewer'));
  const tile = mgrsTile(lon, lat);
  const folders = latestPerDay((await Promise.all(months.map(([y, m]) => listMonth(tile, y, m, f)))).flat());
  const scenes: Scene[] = [];
  let done = 0;
  const queue = [...folders];
  const worker = async () => {
    for (let folder = queue.shift(); folder; folder = queue.shift()) {
      const id = folder.replace(/\/$/, '').split('/').pop()!;
      try {
        const r = await f(`${S2_BUCKET}/${folder}${id}.json`);
        if (r.ok) {
          const s = sceneFromItem((await r.json()) as Record<string, unknown>);
          if (s.date >= from && s.date <= to && covers(s, lon, lat)) scenes.push(s);
        }
      } catch { /* skip a broken picture */ }
      onProgress?.(++done, folders.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return scenes.sort((x, y) => (x.time < y.time ? -1 : 1));
}

// ---------- reading water from one picture ----------

/** Per-cell classes of one picture. */
export const NODATA = 0, DRY = 1, WATER = 2, CLOUD = 3;

/**
 * Sentinel-2 scene classes: 3 cloud shadow, 8/9 cloud, 10 thin cirrus. 0/1 no data or saturated.
 * Its water class (6) is only used where MNDWI is missing: over wetlands it marks dry fields as water
 * (Darbhanga, 13 Dec 2023: five in six of those pixels are bright in short-wave infrared, which water never is).
 */
export function classify(scl: number, mndwi: number, threshold = 0): number {
  if (scl === 0 || scl === 1) return NODATA;
  if (scl === 3 || scl === 8 || scl === 9 || scl === 10) return CLOUD;
  if (scl === 11) return DRY; // snow or ice
  if (Number.isNaN(mndwi)) return scl === 6 ? WATER : DRY;
  return mndwi > threshold ? WATER : DRY;
}

export function mndwi(green: number, swir: number): number {
  const s = green + swir;
  return s > 0 ? (green - swir) / s : NaN;
}

/** A window of the picture on its own 20 m grid. */
export interface SceneWindow { w: number; h: number; x0: number; yTop: number; cell: number; cls: Uint8Array; mndwi: Float32Array }

/** Build the class window from raw bands (green already on the 20 m grid). */
export function classifyWindow(scl: ArrayLike<number>, green: ArrayLike<number>, swir: ArrayLike<number>, g: BandRef, s: BandRef, threshold = 0) {
  const n = scl.length, cls = new Uint8Array(n), nd = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const G = green[k] ? green[k] * g.scale + g.offset : NaN, S = swir[k] ? swir[k] * s.scale + s.offset : NaN;
    nd[k] = mndwi(G, S);
    cls[k] = Number.isNaN(nd[k]) && scl[k] !== 6 && !(scl[k] >= 8 && scl[k] <= 10) && scl[k] !== 3 ? NODATA : classify(scl[k], nd[k], threshold);
  }
  return { cls, mndwi: nd };
}

/** Field outline box in the picture's UTM, with a margin. */
export function windowBox(corners: [number, number][], epsg: number, margin = 60): [number, number, number, number] {
  const zone = epsg % 100, north = epsg < 32700;
  const pts = corners.map(([lon, lat]) => lonLatToUtm(lon, lat, zone, north));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin];
}

const MAX_WINDOW = 3000; // px on a side at 20 m = 60 km

/** Read the water classes of one picture over a box in its own UTM (metres). */
export async function readScene(sc: Scene, box: [number, number, number, number], signal?: AbortSignal): Promise<SceneWindow> {
  const open = async (url: string) => (await fromUrl(url, {}, signal)).getImage();
  const [iS, iG, iW] = await Promise.all([open(sc.scl), open(sc.green.url), open(sc.swir.url)]);
  const [ox, oy] = iS.getOrigin(), res = iS.getResolution()[0];
  const c0 = Math.max(0, Math.floor((box[0] - ox) / res)), c1 = Math.min(iS.getWidth(), Math.ceil((box[2] - ox) / res));
  const r0 = Math.max(0, Math.floor((oy - box[3]) / res)), r1 = Math.min(iS.getHeight(), Math.ceil((oy - box[1]) / res));
  if (c1 <= c0 || r1 <= r0) throw new Error(tr('the field is outside this picture'));
  if (c1 - c0 > MAX_WINDOW || r1 - r0 > MAX_WINDOW) throw new Error(tr('the area is too big for one picture read'));
  const w = c1 - c0, h = r1 - r0;
  const read = async (img: typeof iS, scale: number) => (await img.readRasters({ window: [c0 * scale, r0 * scale, c1 * scale, r1 * scale], width: w, height: h, samples: [0], interleave: true, resampleMethod: 'nearest', signal })) as unknown as ArrayLike<number>;
  const gRes = iG.getResolution()[0], wRes = iW.getResolution()[0];
  const [scl, green, swir] = await Promise.all([read(iS, 1), read(iG, Math.round(res / gRes)), read(iW, Math.round(res / wRes))]);
  const { cls, mndwi: nd } = classifyWindow(scl, green, swir, sc.green, sc.swir);
  return { w, h, x0: ox + c0 * res, yTop: oy - r0 * res, cell: res, cls, mndwi: nd };
}

/** Least-squares affine map from field UTM to picture UTM, fitted on a 3×3 lattice of the grid. */
export function fitAffine(g: Grid, toPic: (x: number, y: number) => Pt): [number, number, number, number, number, number] {
  const src: Pt[] = [], dst: Pt[] = [];
  for (const fy of [0, 0.5, 1]) for (const fx of [0, 0.5, 1]) {
    const x = g.x0 + fx * g.w * g.cell, y = g.yTop - fy * g.h * g.cell;
    src.push([x, y]); dst.push(toPic(x, y));
  }
  // solve [x y 1] · [a b c]ᵀ = X (and Y) by normal equations, centred for stability
  const mx = src.reduce((s, p) => s + p[0], 0) / src.length, my = src.reduce((s, p) => s + p[1], 0) / src.length;
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of src) { const u = x - mx, v = y - my; sxx += u * u; sxy += u * v; syy += v * v; }
  const det = sxx * syy - sxy * sxy;
  const solve = (k: 0 | 1) => {
    const mt = dst.reduce((s, p) => s + p[k], 0) / dst.length;
    let su = 0, sv = 0;
    src.forEach(([x, y], n) => { const t = dst[n][k] - mt; su += (x - mx) * t; sv += (y - my) * t; });
    const a = (su * syy - sv * sxy) / det, b = (sv * sxx - su * sxy) / det;
    return [a, b, mt - a * mx - b * my] as const;
  };
  const [a, b, c] = solve(0), [d, e, f] = solve(1);
  return [a, b, c, d, e, f];
}

/** Picture classes on the field grid (nearest picture pixel to each cell centre). */
export function sampleToGrid(g: Grid, win: SceneWindow, toPic: (x: number, y: number) => Pt): Uint8Array {
  const [a, b, c, d, e, f] = fitAffine(g, toPic);
  const out = new Uint8Array(g.w * g.h);
  for (let j = 0; j < g.h; j++) {
    const y = g.yTop - (j + 0.5) * g.cell;
    for (let i = 0; i < g.w; i++) {
      const k = j * g.w + i;
      if (Number.isNaN(g.z[k])) continue;
      const x = g.x0 + (i + 0.5) * g.cell;
      const X = a * x + b * y + c, Y = d * x + e * y + f;
      const ci = Math.floor((X - win.x0) / win.cell), cj = Math.floor((win.yTop - Y) / win.cell);
      if (ci < 0 || cj < 0 || ci >= win.w || cj >= win.h) continue;
      out[k] = win.cls[cj * win.w + ci];
    }
  }
  return out;
}

// ---------- before / after and depth ----------

/** Map classes after comparing the flood picture with a dry one. */
export const F_NONE = 0, F_DRY = 1, F_PERM = 2, F_FLOOD = 3, F_CLOUD = 4, F_RISK = 5;

/** Water on both dates = river or pond; only on the flood date = flood. No dry picture: all water counts as flood. */
export function compare(after: Uint8Array, before: Uint8Array | null): Uint8Array {
  const out = new Uint8Array(after.length);
  for (let k = 0; k < after.length; k++) {
    const a = after[k];
    if (a === NODATA) out[k] = F_NONE;
    else if (a === CLOUD) out[k] = F_CLOUD;
    else if (a === DRY) out[k] = F_DRY;
    else out[k] = before && before[k] === WATER ? F_PERM : F_FLOOD;
  }
  return out;
}

export interface FloodPatch { id: number; cells: number; level: number; edgeCells: number; perm: boolean }
export interface FloodResult {
  cls: Uint8Array; // F_* per cell, with F_RISK added
  depth: Float32Array; // water depth (flood/river) or would-be depth (risk), NaN elsewhere
  level: Float32Array; // estimated water surface per cell, NaN where none
  patches: FloodPatch[];
}

/**
 * Water level from the heights along the water's edge, then depth below it.
 * Each connected patch of water gets one level: the median ground height of its edge cells
 * (water cells that touch dry ground). Patches with too few edge cells keep NaN depth.
 * Ground connected to a patch and lower than level + rise becomes "would flood".
 */
export function floodDepth(g: Grid, cls0: Uint8Array, rise = 0.5, minEdge = 3): FloodResult {
  const { w, h, z } = g, n = w * h;
  const cls = Uint8Array.from(cls0);
  const isWater = (k: number) => cls[k] === F_FLOOD || cls[k] === F_PERM;
  const comp = new Int32Array(n).fill(-1);
  const patches: FloodPatch[] = [];
  const stack: number[] = [];
  const nb = (k: number, fn: (q: number) => void) => {
    const i = k % w;
    if (i > 0) fn(k - 1); if (i < w - 1) fn(k + 1); if (k >= w) fn(k - w); if (k < n - w) fn(k + w);
  };
  for (let s = 0; s < n; s++) {
    if (!isWater(s) || comp[s] >= 0) continue;
    const id = patches.length, edge: number[] = [];
    let cells = 0, perm = 0;
    comp[s] = id; stack.push(s);
    while (stack.length) {
      const k = stack.pop()!;
      cells++; if (cls[k] === F_PERM) perm++;
      let touchesDry = false;
      nb(k, (q) => {
        if (isWater(q)) { if (comp[q] < 0) { comp[q] = id; stack.push(q); } }
        else if (cls[q] === F_DRY) touchesDry = true;
      });
      if (touchesDry && !Number.isNaN(z[k])) edge.push(z[k]);
    }
    edge.sort((a, b) => a - b);
    const level = edge.length >= minEdge ? edge[Math.floor(edge.length / 2)] : NaN;
    patches.push({ id, cells, level, edgeCells: edge.length, perm: perm * 2 > cells });
  }
  const depth = new Float32Array(n).fill(NaN), level = new Float32Array(n).fill(NaN);
  for (let k = 0; k < n; k++) {
    if (comp[k] < 0) continue;
    const L = patches[comp[k]].level;
    if (Number.isNaN(L) || Number.isNaN(z[k])) continue;
    level[k] = L; depth[k] = Math.max(0, L - z[k]);
  }
  // would flood if the water rose: grow each patch over lower dry ground, highest level first
  if (rise > 0) {
    const order = patches.filter((p) => !Number.isNaN(p.level)).sort((a, b) => b.level - a.level);
    const seeds: number[][] = patches.map(() => []);
    for (let k = 0; k < n; k++) if (comp[k] >= 0) seeds[comp[k]].push(k);
    for (const p of order) {
      const top = p.level + rise, q = seeds[p.id].slice();
      while (q.length) {
        const k = q.pop()!;
        nb(k, (m) => {
          if (cls[m] !== F_DRY || !(z[m] < top)) return;
          cls[m] = F_RISK; level[m] = top; depth[m] = top - z[m]; q.push(m);
        });
      }
    }
  }
  return { cls, depth, level, patches };
}

export interface FloodStats {
  fieldArea: number; seenArea: number; cloudArea: number; floodArea: number; permArea: number; riskArea: number;
  floodShare: number; // flooded / seen part of the field
  meanDepth: number; maxDepth: number; // over flooded cells with a level
  lowSpotShare: number; // flooded cells that the drainage check also marks as standing water
  pondCaught: number; // standing-water cells that were flooded
}

/** Numbers inside the field. `pond` = depression depth from the drainage check (m), optional. */
export function floodStats(g: Grid, mask: Uint8Array, r: FloodResult, pond?: Float32Array | null): FloodStats {
  const a = g.cell * g.cell;
  let field = 0, cloud = 0, flood = 0, perm = 0, risk = 0, none = 0, dSum = 0, dN = 0, dMax = 0, inPond = 0, pondN = 0, pondHit = 0;
  for (let k = 0; k < mask.length; k++) {
    if (!mask[k]) continue;
    field++;
    const c = r.cls[k];
    if (c === F_NONE) none++;
    else if (c === F_CLOUD) cloud++;
    else if (c === F_PERM) perm++;
    else if (c === F_RISK) risk++;
    if (c === F_FLOOD) {
      flood++;
      const d = r.depth[k];
      if (!Number.isNaN(d)) { dSum += d; dN++; dMax = Math.max(dMax, d); }
      if (pond && pond[k] > 0.03) inPond++;
    }
    if (pond && pond[k] > 0.03) { pondN++; if (c === F_FLOOD || c === F_PERM) pondHit++; }
  }
  const seen = field - cloud - none;
  return {
    fieldArea: field * a, seenArea: seen * a, cloudArea: cloud * a, floodArea: flood * a, permArea: perm * a, riskArea: risk * a,
    floodShare: seen ? flood / seen : NaN, meanDepth: dN ? dSum / dN : NaN, maxDepth: dN ? dMax : NaN,
    lowSpotShare: pond && flood ? inPond / flood : NaN, pondCaught: pond && pondN ? pondHit / pondN : NaN,
  };
}

/** Default date ranges for India: last finished monsoon (Jul–Sep) and the dry months before it (Mar–May). */
export function defaultRanges(today = new Date()): { flood: [string, string]; dry: [string, string] } {
  const y = today.getUTCMonth() >= 9 ? today.getUTCFullYear() : today.getUTCFullYear() - 1;
  return { flood: [`${y}-07-01`, `${y}-09-30`], dry: [`${y}-03-01`, `${y}-05-31`] };
}

const CLASS_NAME: Record<number, string> = { [F_FLOOD]: 'flood', [F_PERM]: 'river_or_pond', [F_RISK]: 'would_flood', [F_CLOUD]: 'cloud' };

/**
 * Flood map as GeoJSON rectangles (cells of one class merged along rows, then equal runs merged down columns).
 * Grids finer than 20 m are grouped first so the file stays small: the satellite only sees 20 m anyway.
 */
export function floodGeoJson(g: Grid, mask: Uint8Array, r: FloodResult, toLonLat: (p: Pt) => Pt, meta: Record<string, string | number> = {}): string {
  const f = Math.max(1, Math.floor(10 / g.cell));
  const W = Math.ceil(g.w / f), H = Math.ceil(g.h / f), cs = g.cell * f;
  const cls = new Uint8Array(W * H), dep = new Float32Array(W * H).fill(NaN);
  for (let J = 0; J < H; J++)
    for (let I = 0; I < W; I++) {
      const count = new Map<number, number>();
      let dSum = 0, dN = 0;
      for (let j = J * f; j < Math.min(g.h, (J + 1) * f); j++)
        for (let i = I * f; i < Math.min(g.w, (I + 1) * f); i++) {
          const k = j * g.w + i;
          if (!mask[k] || !CLASS_NAME[r.cls[k]]) continue;
          count.set(r.cls[k], (count.get(r.cls[k]) ?? 0) + 1);
          if (!Number.isNaN(r.depth[k])) { dSum += r.depth[k]; dN++; }
        }
      let best = 0, bn = 0;
      for (const [c, n] of count) if (n > bn) { best = c; bn = n; }
      if (bn * 2 >= f * f) { cls[J * W + I] = best; dep[J * W + I] = dN ? dSum / dN : NaN; }
    }
  type Rect = { c: number; i0: number; i1: number; j0: number; j1: number; d: number; n: number };
  const open = new Map<string, Rect>(), rects: Rect[] = [];
  for (let J = 0; J <= H; J++) {
    const runs: Rect[] = [];
    if (J < H)
      for (let I = 0; I < W;) {
        const c = cls[J * W + I];
        if (!c) { I++; continue; }
        let I1 = I, d = 0, n = 0;
        while (I1 < W && cls[J * W + I1] === c) { const v = dep[J * W + I1]; if (!Number.isNaN(v)) { d += v; n++; } I1++; }
        runs.push({ c, i0: I, i1: I1, j0: J, j1: J + 1, d, n });
        I = I1;
      }
    const still = new Map<string, Rect>();
    for (const run of runs) {
      const key = `${run.c}:${run.i0}:${run.i1}`, prev = open.get(key);
      if (prev) { prev.j1 = J + 1; prev.d += run.d; prev.n += run.n; still.set(key, prev); open.delete(key); }
      else still.set(key, run);
    }
    for (const r0 of open.values()) rects.push(r0);
    open.clear();
    for (const [k, v] of still) open.set(k, v);
  }
  for (const r0 of open.values()) rects.push(r0);
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const features = rects.map((q) => {
    const x0 = g.x0 + q.i0 * cs, x1 = g.x0 + q.i1 * cs, y0 = g.yTop - q.j0 * cs, y1 = g.yTop - q.j1 * cs;
    const ring = ([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] as Pt[]).map((p) => toLonLat(p).map(r6));
    const props: Record<string, string | number | null> = { class: CLASS_NAME[q.c], area_m2: Math.round((q.i1 - q.i0) * (q.j1 - q.j0) * cs * cs) };
    if (q.c !== F_CLOUD) props.depth_m = q.n ? Math.round((q.d / q.n) * 100) / 100 : null;
    return { type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [ring] } };
  });
  return JSON.stringify({ type: 'FeatureCollection', properties: meta, features });
}
