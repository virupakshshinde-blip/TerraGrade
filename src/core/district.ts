// District flood view: water over a whole Indian district from Sentinel-2, added up for each village.
// Same water test as the field's flood map (core/flood), but read from the pictures' own small copies (40, 80 or
// 160 m pixels) so a district is a few tens of MB, and joined over many pictures: monsoon clouds rarely leave a
// whole district clear on one day.
import { fromUrl } from 'geotiff';
import type { Pt } from './grid';
import {
  classifyWindow, CLOUD, covers, DRY, F_CLOUD, F_DRY, F_FLOOD, F_NONE, F_PERM, latestPerDay, listMonth, mgrsTile, monthsBetween,
  NODATA, S2_BUCKET, Scene, sceneFromItem, SceneWindow, WATER,
} from './flood';
import { lonLatToUtm } from './utm';
import { tr } from './i18n';

// ---------- villages ----------

export type LonLat = [number, number];
export interface Village {
  name: string;
  sub: string; // tehsil, taluk or block
  code: string; // census or LGD code
  polys: LonLat[][][]; // polygons, each an outer ring and its holes
}

/** States in Esri India's village layer, spelled as it spells them. */
export const INDIA_STATES = ['Andaman And Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh', 'Delhi', 'Goa', 'Gujarat', 'Haryana',
  'Himachal Pradesh', 'Jammu And Kashmir', 'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha',
  'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'The Dadra And Nagar Haveli And Daman And Diu', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'];
export const ESRI_VILLAGES = 'https://livingatlas.esri.in/server/rest/services/IAB2024/IAB_Village_2024/MapServer/0/query';

/** Backup: states with older open outlines (DataMeet, ODbL; census 2001 villages). mb = download size. */
export const VILLAGE_STATES: { code: string; name: string; mb: number }[] = [
  { code: 'br', name: 'Bihar', mb: 12 }, { code: 'ga', name: 'Goa', mb: 0.3 }, { code: 'gj', name: 'Gujarat', mb: 7 },
  { code: 'ka', name: 'Karnataka', mb: 22 }, { code: 'kl', name: 'Kerala', mb: 3 }, { code: 'sk', name: 'Sikkim', mb: 1 },
];
export const villageUrl = (code: string) => `https://raw.githubusercontent.com/datameet/indian_village_boundaries/master/${code}/${code}.geojson`;

const FIELDS: Record<'name' | 'sub' | 'district' | 'code', string[]> = {
  name: ['NAME', 'VILLAGE', 'VILLNAME', 'VILNAME', 'VILNAM', 'VILLAGENAME', 'VILNAMESOI', 'LGDVILLAGENAME', 'VNAME'],
  sub: ['SUBDIST', 'SUBDISTRICT', 'TALUK', 'TALUKA', 'TEHSIL', 'TAHSIL', 'SUBDISTRICTNAME', 'SDTNAME', 'BLOCK', 'BLOCKNAME'],
  district: ['DISTRICT', 'DISTRICTNAME', 'DISTNAME', 'DTNAME', 'DIST'],
  code: ['CEN2001', 'CENSUSCODE2001', 'LOCCODE', 'LGDVILLAGECODE', 'CENSUSCODE2011', 'VILLCODE', 'VILLAGECODE', 'VILLGD', 'CODE'],
};
/** First of the usual column names a file has; case, spaces and underscores don't matter. */
function pick(props: Record<string, unknown>, what: keyof typeof FIELDS): string {
  const byKey = new Map(Object.keys(props).map((k) => [k.toUpperCase().replace(/[^A-Z0-9]/g, ''), k]));
  for (const f of FIELDS[what]) {
    const v = byKey.has(f) ? props[byKey.get(f)!] : undefined;
    if (v !== undefined && v !== null && String(v).trim()) return String(v).trim().slice(0, 120);
  }
  return '';
}

interface Feature { properties?: Record<string, unknown> | null; geometry?: { type?: string; coordinates?: unknown } | null }

function polysOf(geom: Feature['geometry']): LonLat[][][] {
  const list = geom?.type === 'Polygon' ? [geom.coordinates] : geom?.type === 'MultiPolygon' ? geom.coordinates : [];
  if (!Array.isArray(list)) return [];
  const out: LonLat[][][] = [];
  for (const poly of list as unknown[]) {
    if (!Array.isArray(poly)) continue;
    const rings = (poly as unknown[]).filter(Array.isArray).map((r) => (r as unknown[]).filter(Array.isArray).map((p) => [Number((p as unknown[])[0]), Number((p as unknown[])[1])] as LonLat).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))).filter((r) => r.length >= 3);
    if (rings.length) out.push(rings);
  }
  return out;
}

function villageOf(f: Feature): Village | null {
  const p = f.properties ?? {}, polys = polysOf(f.geometry);
  if (!polys.length) return null;
  if (polys.some((q) => q.some((r) => r.some(([x, y]) => Math.abs(x) > 180 || Math.abs(y) > 90)))) throw new Error(tr('the outlines are not in latitude/longitude (WGS 84)'));
  return { name: pick(p, 'name') || 'No name', sub: pick(p, 'sub'), code: pick(p, 'code'), polys };
}

/** Villages of a state or file, by district. A district is only unpacked when it is asked for. */
export interface VillageBook { districts: { name: string; count: number }[]; get(district: string, signal?: AbortSignal): Village[] | Promise<Village[]> }

const NO_DISTRICT = 'All villages in the file';

type FileBook = VillageBook & { get(district: string): Village[] };
function book(groups: Map<string, (string | Feature)[]>): FileBook {
  const districts = [...groups].map(([name, l]) => ({ name, count: l.length })).sort((a, b) => a.name.localeCompare(b.name));
  return {
    districts,
    get: (d) => (groups.get(d) ?? []).flatMap((q) => villageOf(typeof q === 'string' ? (JSON.parse(q) as Feature) : q) ?? []),
  };
}
const push = <T,>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };

/**
 * GeoJSON text to villages. The state files hold one village per line and run to 87 MB, so lines are sorted by
 * district as text and only the chosen district is parsed. Any other layout is parsed whole.
 */
export function readVillages(text: string): FileBook {
  const groups = new Map<string, (string | Feature)[]>();
  const first = text.indexOf('\n');
  if (first > 0 && first < 300 && /"features"\s*:\s*\[\s*$/.test(text.slice(0, first))) {
    let ok = true;
    for (let a = first + 1; a < text.length;) {
      let b = text.indexOf('\n', a);
      if (b < 0) b = text.length;
      const line = text.slice(a, b).trim().replace(/,$/, '');
      a = b + 1;
      if (!line.startsWith('{')) continue;
      const m = /"DISTRICT"\s*:\s*"([^"\\]*)"/.exec(line);
      if (!line.endsWith('}')) { ok = false; break; }
      push(groups, m?.[1].trim() || NO_DISTRICT, line);
    }
    if (ok && groups.size) return book(groups);
    groups.clear();
  }
  return villagesFromGeoJson(JSON.parse(text));
}

export function villagesFromGeoJson(j: unknown): FileBook {
  const groups = new Map<string, Feature[]>();
  // a zip with several shapefiles comes as a list of collections
  for (const c of Array.isArray(j) ? j : [j]) {
    const fs = (c as { features?: unknown })?.features;
    if (!Array.isArray(fs)) continue;
    for (const f of fs as Feature[]) if (f && /Polygon$/.test(f.geometry?.type ?? '')) push(groups, pick(f.properties ?? {}, 'district') || NO_DISTRICT, f);
  }
  if (!groups.size) throw new Error(tr('no village outlines (polygons) in the file'));
  return book(groups);
}

export const MAX_VILLAGE_FILE = 100 * 1048576;
/** The user's own village outlines: GeoJSON, or a zipped shapefile with its .prj. */
export async function villagesFromFile(f: File): Promise<VillageBook> {
  if (f.size > MAX_VILLAGE_FILE) throw new Error(tr('the file is {0} MB; files over {1} MB are not read', (f.size / 1048576).toFixed(0), MAX_VILLAGE_FILE / 1048576));
  if (!f.name.toLowerCase().endsWith('.zip')) return readVillages(await f.text());
  const shp = (await import('shpjs')).default as (b: ArrayBuffer) => Promise<unknown>;
  return villagesFromGeoJson(await shp(await f.arrayBuffer()));
}

/** Download one state's villages; `onMb` hears the unpacked MB so far. */
export async function loadState(code: string, onMb?: (mb: number) => void, signal?: AbortSignal): Promise<VillageBook> {
  const r = await fetch(villageUrl(code), { signal });
  if (!r.ok || !r.body) throw new Error(tr('the village file answered {0}', r.status));
  const rd = r.body.getReader(), dec = new TextDecoder(), parts: string[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    parts.push(dec.decode(value, { stream: true }));
    n += value.length; onMb?.(n / 1048576);
  }
  parts.push(dec.decode());
  return readVillages(parts.join(''));
}

/** Ask Esri India's layer. It reports errors inside a normal answer. */
async function esri(q: Record<string, string>, signal?: AbortSignal): Promise<{ features: unknown[] }> {
  const r = await fetch(`${ESRI_VILLAGES}?${new URLSearchParams(q)}`, { signal });
  if (!r.ok) throw new Error(tr('the village service answered {0}', r.status));
  const j = (await r.json()) as { features?: unknown; error?: { message?: unknown } };
  if (j.error || !Array.isArray(j.features)) throw new Error(tr('the village service said: {0}', String(j.error?.message ?? tr('no data')).slice(0, 120)));
  return { features: j.features };
}
const sql = (t: string) => `'${t.replace(/'/g, "''")}'`;
const ESRI_PAGE = 500; // the most the layer gives in one answer

/** Districts of a state from Esri India's village layer; villages are fetched when a district is picked. */
export async function esriState(state: string, signal?: AbortSignal): Promise<VillageBook> {
  const { features } = await esri({
    where: `state=${sql(state)}`, groupByFieldsForStatistics: 'district', f: 'json',
    outStatistics: JSON.stringify([{ statisticType: 'count', onStatisticField: 'objectid', outStatisticFieldName: 'n' }]),
  }, signal);
  const districts = (features as { attributes?: { district?: unknown; n?: unknown } }[]).flatMap((f) => {
    const name = typeof f.attributes?.district === 'string' ? f.attributes.district : '', count = Number(f.attributes?.n);
    return name.trim() && count > 0 ? [{ name, count }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
  if (!districts.length) throw new Error(tr('the village service lists no districts there'));
  return {
    districts,
    async get(d, sig) {
      const total = districts.find((q) => q.name === d)?.count ?? 0, pages: unknown[][] = [];
      await pool(Array.from({ length: Math.ceil(total / ESRI_PAGE) }, (_, n) => n), 3, async (n) => {
        pages[n] = (await esri({
          where: `state=${sql(state)} AND district=${sql(d)}`, outFields: 'name,subdistrict,lgd_villagecode', orderByFields: 'objectid',
          resultOffset: String(n * ESRI_PAGE), resultRecordCount: String(ESRI_PAGE), outSR: '4326', geometryPrecision: '5', maxAllowableOffset: '0.0001', f: 'geojson',
        }, sig)).features;
      });
      const all = pages.flat() as Feature[];
      // a short answer would leave holes in the district and make its totals wrong
      if (all.length !== total) throw new Error(tr('only {0} of {1} villages arrived; try again', all.length, total));
      return all.flatMap((f) => villageOf(f) ?? []);
    },
  };
}

// ---------- the district grid ----------

const R = 6378137;
export const mercX = (lon: number) => (R * lon * Math.PI) / 180;
export const mercY = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const lonOf = (x: number) => ((x / R) * 180) / Math.PI;
const latOf = (y: number) => ((2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180) / Math.PI;

/** Cells in web-map (Mercator) metres, so the picture lies straight on the map. `res` = ground size of a cell mid-district. */
export interface DGrid { w: number; h: number; x0: number; yTop: number; cell: number; res: number; bbox: [number, number, number, number]; area: Float64Array }

const MAX_CELLS = 3e6;
/** Grid round the villages at the finest of 40, 80 or 160 m that stays under 3 million cells. */
export function districtGrid(vs: Village[]): DGrid {
  let w0 = Infinity, s0 = Infinity, e0 = -Infinity, n0 = -Infinity;
  for (const v of vs) for (const p of v.polys) for (const [x, y] of p[0]) { w0 = Math.min(w0, x); e0 = Math.max(e0, x); s0 = Math.min(s0, y); n0 = Math.max(n0, y); }
  if (!(e0 > w0 && n0 > s0)) throw new Error(tr('no village outlines'));
  const cos = Math.cos((((s0 + n0) / 2) * Math.PI) / 180);
  const X0 = mercX(w0), X1 = mercX(e0), Y0 = mercY(s0), Y1 = mercY(n0);
  for (const res of [40, 80, 160]) {
    const cell = res / cos, w = Math.ceil((X1 - X0) / cell), h = Math.ceil((Y1 - Y0) / cell);
    if (w * h > MAX_CELLS) continue;
    const area = new Float64Array(h);
    for (let j = 0; j < h; j++) area[j] = (cell * Math.cos((latOf(Y1 - (j + 0.5) * cell) * Math.PI) / 180)) ** 2;
    return { w, h, x0: X0, yTop: Y1, cell, res, area, bbox: [w0, latOf(Y1 - h * cell), lonOf(X0 + w * cell), n0] };
  }
  throw new Error(tr('the area is bigger than a district; pick fewer villages'));
}

/** Village number of each cell (-1 = outside). Cell centres, even-odd rule, so holes stay out. */
export function villageCells(g: DGrid, vs: Village[]): Int32Array {
  const out = new Int32Array(g.w * g.h).fill(-1);
  vs.forEach((v, id) => {
    for (const poly of v.polys) {
      const rings = poly.map((r) => r.map(([lon, lat]) => [(mercX(lon) - g.x0) / g.cell - 0.5, (g.yTop - mercY(lat)) / g.cell - 0.5] as Pt));
      const cross = new Map<number, number[]>();
      for (const r of rings)
        for (let a = r.length - 1, b = 0; b < r.length; a = b++) {
          const [xa, ya] = r[a], [xb, yb] = r[b];
          if (ya === yb) continue;
          const j0 = Math.max(0, Math.ceil(Math.min(ya, yb))), j1 = Math.min(g.h - 1, Math.ceil(Math.max(ya, yb)) - 1);
          for (let j = j0; j <= j1; j++) {
            const x = xa + ((j - ya) * (xb - xa)) / (yb - ya), l = cross.get(j);
            if (l) l.push(x); else cross.set(j, [x]);
          }
        }
      for (const [j, xs] of cross) {
        xs.sort((p, q) => p - q);
        for (let n = 0; n + 1 < xs.length; n += 2)
          for (let i = Math.max(0, Math.ceil(xs[n])); i < Math.min(g.w, Math.ceil(xs[n + 1])); i++) if (out[j * g.w + i] < 0) out[j * g.w + i] = id;
      }
    }
  });
  return out;
}

// ---------- which pictures ----------

export interface TilePoints { id: string; tile: ReturnType<typeof mgrsTile>; pts: LonLat[] }
/** Sentinel-2 tiles under the district, each with sample points (about every 5 km) used to check cover. */
export function districtTiles(g: DGrid, cells: Int32Array): TilePoints[] {
  const step = Math.max(1, Math.round(5000 / g.res)), m = new Map<string, TilePoints>();
  const add = (i: number, j: number) => {
    const lon = lonOf(g.x0 + (i + 0.5) * g.cell), lat = latOf(g.yTop - (j + 0.5) * g.cell), tile = mgrsTile(lon, lat);
    const t = m.get(tile.id);
    if (t) t.pts.push([lon, lat]); else m.set(tile.id, { id: tile.id, tile, pts: [[lon, lat]] });
  };
  // the first village cell of each block, so a thin corner of the district still gets its tile
  for (let J = 0; J < g.h; J += step) for (let I = 0; I < g.w; I += step) {
    let hit = false;
    for (let j = J; j < Math.min(g.h, J + step) && !hit; j++) for (let i = I; i < Math.min(g.w, I + step); i++) if (cells[j * g.w + i] >= 0) { add(i, j); hit = true; break; }
  }
  return [...m.values()];
}

/** Clearest pictures first, until every sample point has been imaged `looks` times. Nearly all-cloud pictures are left out. */
export function choosePictures(scenes: Scene[], pts: LonLat[], looks: number): Scene[] {
  const seen = new Array<number>(pts.length).fill(0), out: Scene[] = [];
  for (const s of [...scenes].filter((q) => !(q.cloud > 90)).sort((a, b) => (a.cloud || 0) - (b.cloud || 0))) {
    if (seen.every((n) => n >= looks)) break;
    const hit = pts.map((p) => covers(s, p[0], p[1]));
    if (!hit.some((h, k) => h && seen[k] < looks)) continue;
    hit.forEach((h, k) => { if (h) seen[k]++; });
    out.push(s);
  }
  return out;
}

/** Every picture of one tile between two dates. */
export async function tileScenes(t: TilePoints, from: string, to: string, signal?: AbortSignal): Promise<Scene[]> {
  const f = (url: string) => fetch(url, { signal });
  const folders = latestPerDay((await Promise.all(monthsBetween(from, to).map(([y, m]) => listMonth(t.tile, y, m, f)))).flat())
    .filter((q) => { const d = /_(\d{4})(\d\d)(\d\d)_\d+_L2A/.exec(q); return !!d && `${d[1]}-${d[2]}-${d[3]}` >= from && `${d[1]}-${d[2]}-${d[3]}` <= to; });
  const out: Scene[] = [];
  let bad = 0;
  await pool(folders, 6, async (folder) => {
    const id = folder.replace(/\/$/, '').split('/').pop()!;
    try {
      const r = await f(`${S2_BUCKET}/${folder}${id}.json`);
      if (!r.ok) throw new Error(String(r.status));
      out.push(sceneFromItem((await r.json()) as Record<string, unknown>));
    } catch (e) { if (signal?.aborted) throw e; bad++; }
  });
  if (folders.length && bad === folders.length) throw new Error(tr('the picture details could not be read'));
  return out;
}

export async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
}

// ---------- reading ----------

/** Water classes of a picture over a box in its own UTM, from the small copy with `res` metre pixels. */
export async function readCoarse(sc: Scene, box: [number, number, number, number], res: number, signal?: AbortSignal): Promise<SceneWindow | null> {
  const open = async (url: string) => {
    const t = await fromUrl(url, {}, signal), full = await t.getImage(), n = await t.getImageCount(), fr = full.getResolution()[0];
    let best = full, br = fr;
    for (let k = 1; k < n; k++) { const im = await t.getImage(k), r = fr * Math.round(full.getWidth() / im.getWidth()); if (r <= res && r > br) { best = im; br = r; } }
    return { im: best, res: br, o: full.getOrigin(), span: full.getWidth() * fr };
  };
  // near infrared (B8A) sits next to the class picture, on the same scale as the short-wave band
  const [S, G, W, N] = await Promise.all([open(sc.scl), open(sc.green.url), open(sc.swir.url), open(sc.scl.replace(/SCL\.tif$/, 'B8A.tif'))]);
  const [ox, oy] = S.o, side = Math.floor(S.span / res);
  const c0 = Math.max(0, Math.floor((box[0] - ox) / res)), c1 = Math.min(side, Math.ceil((box[2] - ox) / res));
  const r0 = Math.max(0, Math.floor((oy - box[3]) / res)), r1 = Math.min(side, Math.ceil((oy - box[1]) / res));
  if (c1 <= c0 || r1 <= r0) return null;
  const w = c1 - c0, h = r1 - r0;
  const read = async (b: typeof S) => {
    const f = res / b.res;
    return (await b.im.readRasters({ window: [c0 * f, r0 * f, c1 * f, r1 * f], width: w, height: h, samples: [0], interleave: true, resampleMethod: 'nearest', signal })) as unknown as ArrayLike<number>;
  };
  const [scl, green, swir, nir] = await Promise.all([read(S), read(G), read(W), read(N)]);
  const { cls, mndwi } = classifyWindow(scl, green, swir, sc.green, sc.swir);
  dropHaze(cls, green, nir, sc.green, sc.swir);
  return { w, h, x0: ox + c0 * res, yTop: oy - r0 * res, cell: res, cls, mndwi };
}

/**
 * Winter fog and thin cloud can pass the water test, but they are bright in near infrared and water is not
 * (checked near Ludhiana: false floods above 0.2, real water and flooded rice below 0.19). Bright green too = cloud.
 */
export function dropHaze(cls: Uint8Array, green: ArrayLike<number>, nir: ArrayLike<number>, g: Scene['green'], n: Scene['green']): void {
  for (let k = 0; k < cls.length; k++) {
    if (cls[k] !== WATER || !nir[k] || nir[k] * n.scale + n.offset < 0.2) continue;
    cls[k] = green[k] * g.scale + g.offset >= 0.12 ? CLOUD : DRY;
  }
}

const BLOCK = 32;
/** Picture UTM of the grid's block corners; between them positions are blended, which is good to about a metre. */
export function warp(g: DGrid, epsg: number): { nx: number; ny: number; X: Float64Array; Y: Float64Array } {
  const nx = Math.ceil(g.w / BLOCK) + 1, ny = Math.ceil(g.h / BLOCK) + 1, X = new Float64Array(nx * ny), Y = new Float64Array(nx * ny);
  for (let b = 0; b < ny; b++) for (let a = 0; a < nx; a++) {
    const p = lonLatToUtm(lonOf(g.x0 + a * BLOCK * g.cell), latOf(g.yTop - b * BLOCK * g.cell), epsg % 100, epsg < 32700);
    X[b * nx + a] = p[0]; Y[b * nx + a] = p[1];
  }
  return { nx, ny, X, Y };
}

/** Clear looks and wet looks per cell, over all pictures of one season. */
export interface Tally { looks: Uint8Array; wet: Uint8Array }
export const newTally = (g: DGrid): Tally => ({ looks: new Uint8Array(g.w * g.h), wet: new Uint8Array(g.w * g.h) });

export function addPicture(g: DGrid, cells: Int32Array, win: SceneWindow, wp: ReturnType<typeof warp>, t: Tally): void {
  const { nx, X, Y } = wp;
  for (let J = 0; J * BLOCK < g.h; J++) for (let I = 0; I * BLOCK < g.w; I++) {
    const q = J * nx + I;
    const x00 = X[q], x10 = X[q + 1], x01 = X[q + nx], x11 = X[q + nx + 1], y00 = Y[q], y10 = Y[q + 1], y01 = Y[q + nx], y11 = Y[q + nx + 1];
    if (Math.max(x00, x10, x01, x11) < win.x0 || Math.min(x00, x10, x01, x11) > win.x0 + win.w * win.cell
      || Math.min(y00, y10, y01, y11) > win.yTop || Math.max(y00, y10, y01, y11) < win.yTop - win.h * win.cell) continue;
    for (let j = J * BLOCK; j < Math.min(g.h, (J + 1) * BLOCK); j++) {
      const v = (j + 0.5) / BLOCK - J;
      const xa = x00 + (x01 - x00) * v, xb = x10 + (x11 - x10) * v, ya = y00 + (y01 - y00) * v, yb = y10 + (y11 - y10) * v;
      for (let i = I * BLOCK; i < Math.min(g.w, (I + 1) * BLOCK); i++) {
        const k = j * g.w + i;
        if (cells[k] < 0) continue;
        const u = (i + 0.5) / BLOCK - I;
        const ci = Math.floor((xa + (xb - xa) * u - win.x0) / win.cell), cj = Math.floor((win.yTop - ya - (yb - ya) * u) / win.cell);
        if (ci < 0 || cj < 0 || ci >= win.w || cj >= win.h) continue;
        const c = win.cls[cj * win.w + ci];
        if (c === NODATA || c === CLOUD || t.looks[k] === 255) continue;
        t.looks[k]++;
        if (c === WATER) t.wet[k]++;
      }
    }
  }
}

/** Water in any flood-season look is flood, unless the same spot is water in at least half of the dry-season looks. */
export function districtClasses(cells: Int32Array, flood: Tally, dry: Tally | null): Uint8Array {
  const out = new Uint8Array(cells.length);
  for (let k = 0; k < cells.length; k++) {
    if (cells[k] < 0) out[k] = F_NONE;
    else if (!flood.looks[k]) out[k] = F_CLOUD;
    else if (!flood.wet[k]) out[k] = F_DRY;
    else out[k] = dry && dry.looks[k] && dry.wet[k] * 2 >= dry.looks[k] ? F_PERM : F_FLOOD;
  }
  return out;
}

export interface DistrictRun {
  cls: Uint8Array;
  flood: Scene[]; dry: Scene[]; // pictures used
  failed: number; // pictures that could not be read
}

/** The whole job: list pictures, pick the clearest, read them, and class every cell. */
export async function mapDistrict(g: DGrid, cells: Int32Array, floodDates: [string, string], dryDates: [string, string] | null, say: (t: string) => void, signal?: AbortSignal): Promise<DistrictRun> {
  for (const r of [floodDates, dryDates]) {
    if (!r) continue;
    if (!/^\d{4}-\d\d-\d\d$/.test(r[0]) || !/^\d{4}-\d\d-\d\d$/.test(r[1])) throw new Error(tr('fill in both dates'));
    if (r[0] > r[1]) throw new Error(tr('the start date is after the end date'));
    if (monthsBetween(r[0], r[1]).length > 12) throw new Error(tr('pick 12 months or fewer'));
  }
  say(tr('Looking for pictures…'));
  const tiles = districtTiles(g, cells);
  const find = async (d: [string, string], looks: number) => (await Promise.all(tiles.map(async (t) => choosePictures(await tileScenes(t, d[0], d[1], signal), t.pts, looks)))).flat();
  const [fs, ds] = await Promise.all([find(floodDates, 4), dryDates ? find(dryDates, 3) : Promise.resolve([])]);
  if (!fs.length) throw new Error(tr('no usable Sentinel-2 pictures of the district in the flood dates'));
  const tF = newTally(g), tD = newTally(g), warps = new Map<number, ReturnType<typeof warp>>(), used: Record<'f' | 'd', Scene[]> = { f: [], d: [] };
  let done = 0, failed = 0;
  const jobs = [...fs.map((s) => ({ s, k: 'f' as const })), ...ds.map((s) => ({ s, k: 'd' as const }))];
  say(tr('Reading pictures… {0} of {1}', 0, jobs.length));
  await pool(jobs, 3, async ({ s, k }) => {
    signal?.throwIfAborted();
    let wp = warps.get(s.epsg);
    if (!wp) warps.set(s.epsg, (wp = warp(g, s.epsg)));
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let n = 0; n < wp.X.length; n++) { x0 = Math.min(x0, wp.X[n]); x1 = Math.max(x1, wp.X[n]); y0 = Math.min(y0, wp.Y[n]); y1 = Math.max(y1, wp.Y[n]); }
    try {
      const win = await readCoarse(s, [x0, y0, x1, y1], g.res, signal);
      if (win) { addPicture(g, cells, win, wp, k === 'f' ? tF : tD); used[k].push(s); }
    } catch (e) { if (signal?.aborted) throw e; failed++; }
    say(tr('Reading pictures… {0} of {1}', ++done, jobs.length));
  });
  if (!used.f.length) throw new Error(tr('none of the flood pictures could be read'));
  if (dryDates && !used.d.length) throw new Error(tr('no dry-season picture could be read; try other dry dates or turn the comparison off'));
  const byDate = (a: Scene, b: Scene) => (a.time < b.time ? -1 : 1);
  return { cls: districtClasses(cells, tF, dryDates ? tD : null), flood: used.f.sort(byDate), dry: used.d.sort(byDate), failed };
}

// ---------- numbers ----------

export interface VillageFlood { id: number; name: string; sub: string; code: string; area: number; seen: number; flood: number; perm: number; share: number; seenShare: number }

const finish = <T extends { area: number; seen: number; flood: number }>(r: T) => ({ ...r, share: r.seen > 0 ? r.flood / r.seen : NaN, seenShare: r.area > 0 ? r.seen / r.area : 0 });

/** Flooded area of every village, m². Share = flooded part of what the satellite could see. */
export function villageStats(g: DGrid, cells: Int32Array, cls: Uint8Array, vs: Village[]): VillageFlood[] {
  const n = vs.length, area = new Float64Array(n), seen = new Float64Array(n), flood = new Float64Array(n), perm = new Float64Array(n);
  for (let k = 0; k < cells.length; k++) {
    const v = cells[k];
    if (v < 0) continue;
    const a = g.area[Math.floor(k / g.w)], c = cls[k];
    area[v] += a;
    if (c === F_CLOUD || c === F_NONE) continue;
    seen[v] += a;
    if (c === F_FLOOD) flood[v] += a; else if (c === F_PERM) perm[v] += a;
  }
  return vs.map((v, id) => finish({ id, name: v.name, sub: v.sub, code: v.code, area: area[id], seen: seen[id], flood: flood[id], perm: perm[id] }));
}

export interface AreaFlood { name: string; villages: number; hit: number; area: number; seen: number; flood: number; perm: number; share: number; seenShare: number }
/** A village counts as hit when a tenth or more of what was seen of it is flooded. */
export const HIT_SHARE = 0.1;
export function addUp(name: string, rows: VillageFlood[]): AreaFlood {
  const t = { name, villages: rows.length, hit: 0, area: 0, seen: 0, flood: 0, perm: 0 };
  for (const r of rows) { t.area += r.area; t.seen += r.seen; t.flood += r.flood; t.perm += r.perm; if (r.share >= HIT_SHARE) t.hit++; }
  return finish(t);
}
export function bySubdistrict(rows: VillageFlood[]): AreaFlood[] {
  const m = new Map<string, VillageFlood[]>();
  for (const r of rows) push(m, r.sub || '(none)', r);
  return [...m].map(([k, l]) => addUp(k, l)).sort((a, b) => b.flood - a.flood);
}

export type VillageSort = 'flood' | 'share' | 'name';
export function sortVillages(rows: VillageFlood[], by: VillageSort): VillageFlood[] {
  const num = (v: number) => (Number.isFinite(v) ? v : -1);
  return [...rows].sort((a, b) => (by === 'name' ? a.name.localeCompare(b.name) : num(b[by]) - num(a[by]) || b.flood - a.flood));
}

/** One cell of a CSV; text that a spreadsheet would run as a formula is made plain. */
const csvCell = (t: string) => { const s = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const ha = (m2: number) => (m2 / 1e4).toFixed(1);
const pc = (v: number) => (Number.isFinite(v) ? (v * 100).toFixed(1) : '');

export function districtCsv(rows: VillageFlood[]): string {
  const head = ['Village', 'Sub-district', 'Code', 'Area (ha)', 'Seen by satellite (%)', 'Flooded (ha)', 'Flooded (% of seen)', 'River or pond (ha)'];
  // codes are long digit strings: the # keeps spreadsheets from rounding them
  return [head.join(','), ...rows.map((r) => [csvCell(r.name), csvCell(r.sub), r.code ? csvCell(`#${r.code}`) : '', ha(r.area), pc(r.seenShare), ha(r.flood), pc(r.share), ha(r.perm)].join(','))].join('\r\n') + '\r\n';
}

export function districtGeoJson(rows: VillageFlood[], vs: Village[], meta: Record<string, string | number>): string {
  const n1 = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
  return JSON.stringify({
    type: 'FeatureCollection', properties: meta,
    features: rows.map((r) => ({
      type: 'Feature',
      properties: { village: r.name, subdistrict: r.sub, code: r.code, area_ha: n1(r.area / 1e4), seen_pct: n1(r.seenShare * 100), flooded_ha: n1(r.flood / 1e4), flooded_pct: n1(r.share * 100), river_pond_ha: n1(r.perm / 1e4) },
      geometry: { type: 'MultiPolygon', coordinates: vs[r.id].polys },
    })),
  });
}

/**
 * True when the dates touch the main paddy planting weeks (1 June to 25 July), when fields stand full of water on purpose.
 * Sangrur, Punjab, 2021 to 2023: 8-31 July reads 9 to 38% water, most in 2022, which had no big flood; 28 July - 15 August
 * reads 1% or less in 2021 and 2022 and 5% in 2023, the Ghaggar flood round Moonak.
 */
export function paddyWeeks([from, to]: [string, string]): boolean {
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) if (from <= `${y}-07-25` && to >= `${y}-06-01`) return true;
  return false;
}
/** Share of villages hit above which "flood" is more likely paddy water or a wrong date than a flood. */
export const TOO_MANY = 0.6;

/** Colour steps for a village's flooded share. */
export const SHARE_STEPS: { min: number; colour: string; label: string }[] = [
  { min: 0.5, colour: '#08306b', label: '50%+' }, { min: 0.25, colour: '#2171b5', label: '25-50%' },
  { min: 0.1, colour: '#6baed6', label: '10-25%' }, { min: 0.02, colour: '#c6dbef', label: '2-10%' }, { min: 0, colour: '#f3efe2', label: 'under 2%' },
];
/** Grey when less than half of the village was seen. */
export const HIDDEN_COLOUR = '#9aa0a6';
export function shareColour(r: { share: number; seenShare: number }): string {
  if (!(r.seenShare >= 0.5) || !Number.isFinite(r.share)) return HIDDEN_COLOUR;
  return SHARE_STEPS.find((s) => r.share >= s.min)!.colour;
}
