import { lonLatToPx, metresPerPx, pxToLonLat, snapField, type LonLat } from '../core/fieldOutline';
import { BASEMAPS } from './MapView';

const HALF = 400; // photo half width in pixels: about 400 m in India

/** Traces the field under a tap on the Esri air photo. Fields wider than the photo are not found. */
export async function photoOutline(lon: number, lat: number, signal?: AbortSignal): Promise<{ ring: LonLat[] } | null> {
  const z = 17;
  const [px, py] = lonLatToPx(lon, lat, z), x0 = Math.round(px) - HALF, y0 = Math.round(py) - HALF, n = 2 ** z;
  const c = document.createElement('canvas');
  c.width = c.height = 2 * HALF;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const jobs: Promise<void>[] = [];
  for (let ty = Math.floor(y0 / 256); ty * 256 < y0 + 2 * HALF; ty++)
    for (let tx = Math.floor(x0 / 256); tx * 256 < x0 + 2 * HALF; tx++)
      jobs.push((async () => {
        const r = await fetch(BASEMAPS.esri.url.replace('{z}', String(z)).replace('{y}', String(ty)).replace('{x}', String(((tx % n) + n) % n)), { signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        ctx.drawImage(await createImageBitmap(await r.blob()), tx * 256 - x0, ty * 256 - y0);
      })());
  await Promise.all(jobs);
  const hit = snapField({ w: 2 * HALF, h: 2 * HALF, rgba: ctx.getImageData(0, 0, 2 * HALF, 2 * HALF).data, mPerPx: metresPerPx(lat, z) }, px - x0, py - y0);
  return hit && { ring: hit.ring.map(([x, y]) => pxToLonLat(x0 + x, y0 + y, z)) };
}
