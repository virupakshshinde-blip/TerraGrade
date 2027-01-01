import { fromArrayBuffer } from 'geotiff';
import type { Grid } from './grid';
import { fetchWithProxyFallback } from './proxy';
import { tr } from './i18n';

export const THREEDEP_URL = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage';

/** Largest piece asked of the USGS server at once: 512 px answers in about 3 s, 1024 px takes 14 s or times out. */
export const THREEDEP_BLOCK = 512;

/**
 * fetch with a time limit, so a stalled server turns into a retry instead of a page that waits forever. If the
 * service refuses the browser outright (CORS) and TerraGrade's terrain proxy is set up, it is asked instead.
 */
export async function fetchWithTimeout(url: string, ms: number): Promise<Response> {
  return fetchWithProxyFallback(url, async (u) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try { return await fetch(u, { signal: ctl.signal }); }
    catch (e) { throw (e as Error).name === 'AbortError' ? new Error(tr('no answer in {0} s', Math.round(ms / 1000))) : e; }
    finally { clearTimeout(t); }
  });
}

/** Run jobs with at most `n` in flight. */
async function pool<T>(jobs: (() => Promise<T>)[], n: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => { while (next < jobs.length) { const k = next++; out[k] = await jobs[k](); } };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
  return out;
}

/** The pieces a w×h request is cut into: column/row offset and size of each, at most `block` px a side. */
export function blockPlan(w: number, h: number, block = THREEDEP_BLOCK) {
  const out: { c: number; r: number; w: number; h: number }[] = [];
  for (let r = 0; r < h; r += block) for (let c = 0; c < w; c += block) out.push({ c, r, w: Math.min(block, w - c), h: Math.min(block, h - r) });
  return out;
}

export interface FetchOpts {
  /** Called as pieces arrive: done, total. */
  onProgress?: (done: number, total: number) => void;
  /** Tries per piece (default 3). */
  tries?: number;
  /** Time limit per try, ms (default 30 s). */
  timeoutMs?: number;
  /** Only the 1 m lidar terrain, and nothing where there is none. Without it the server picks an older 10 m model for cells of about 4 m and up. */
  lidarOnly?: boolean;
  /** Most cells to ask for in all. */
  maxCells?: number;
}

const LIDAR_ONLY = JSON.stringify({ mosaicMethod: 'esriMosaicAttribute', sortField: 'Best', sortValue: '0', ascending: true, where: 'LowPS<2', mosaicOperation: 'MT_FIRST' });

/**
 * Fetch USGS 3DEP elevation for a UTM box, already projected to that UTM zone (metres).
 * Big fields are cut into pieces of at most 512 px, fetched four at a time, each retried
 * with a time limit, so one slow answer from the server does not lose the whole field.
 */
export async function fetchThreeDep(x0: number, y0: number, x1: number, y1: number, epsg: number, cell: number, opts: FetchOpts = {}): Promise<Grid> {
  const w = Math.round((x1 - x0) / cell), h = Math.round((y1 - y0) / cell);
  if (w * h > (opts.maxCells ?? 1_600_000)) throw new Error(tr('Area too large: draw a smaller field'));
  const yTop = y0 + h * cell;
  const z = new Float32Array(w * h).fill(NaN);
  const plan = blockPlan(w, h);
  const tries = opts.tries ?? 3, timeoutMs = opts.timeoutMs ?? 30_000;
  let done = 0, failed = false;
  opts.onProgress?.(0, plan.length);
  await pool(plan.map((b) => async () => {
    const bx0 = x0 + b.c * cell, byTop = yTop - b.r * cell;
    const q = new URLSearchParams({
      bbox: `${bx0},${byTop - b.h * cell},${bx0 + b.w * cell},${byTop}`, bboxSR: String(epsg), imageSR: String(epsg), size: `${b.w},${b.h}`,
      format: 'tiff', pixelType: 'F32', noData: '-9999', interpolation: 'RSP_BilinearInterpolation', f: 'image',
      ...(opts.lidarOnly ? { mosaicRule: LIDAR_ONLY } : {}),
    });
    let err: Error | null = null;
    for (let t = 0; t < tries && !failed; t++) {
      if (t) {
        await new Promise((r) => setTimeout(r, 1500 * t));
        if (failed) return;
        q.set('try', String(t + 1)); // a new address: a failed answer seems to be kept for a while under the old one
      }
      try {
        const r = await fetchWithTimeout(`${THREEDEP_URL}?${q}`, timeoutMs);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const tif = await fromArrayBuffer(await r.arrayBuffer());
        const img = await tif.getImage();
        const band = (await img.readRasters())[0] as unknown as ArrayLike<number>;
        if (img.getWidth() !== b.w || img.getHeight() !== b.h) throw new Error(tr('wrong image size'));
        for (let j = 0; j < b.h; j++) for (let i = 0; i < b.w; i++) {
          const v = band[j * b.w + i];
          z[(b.r + j) * w + b.c + i] = v < -1000 || v > 9000 ? NaN : v;
        }
        err = null;
        break;
      } catch (e) { err = e as Error; }
    }
    if (err) { failed = true; throw err; }
    if (failed) return;
    opts.onProgress?.(++done, plan.length);
  }), 4);
  return { w, h, cell, x0, yTop, z };
}
