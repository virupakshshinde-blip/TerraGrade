// Flood maps from free Sentinel-1 radar, which sees the ground through cloud and at night.
// Pictures: Sentinel-1 RTC (radiometrically terrain corrected, 10 m) on Microsoft Planetary Computer, which web pages
// can read directly with a free token that needs no login. Smooth open water sends the radar beam away from the
// satellite, so it is dark in both channels; soil, crops and buildings send part of it back.
import { fromUrl } from 'geotiff';
import { DRY, NODATA, WATER, type SceneWindow } from './flood';
import { tr } from './i18n';

export const PC_API = 'https://planetarycomputer.microsoft.com/api';
export const S1_HOST = 'https://sentinel1euwestrtc.blob.core.windows.net';
const COLLECTION = 'sentinel-1-rtc';

export interface RadarScene {
  id: string;
  date: string; // YYYY-MM-DD (UTC)
  time: string; // ISO
  cloud: number; // always 0: radar is not blocked by cloud
  epsg: number; // UTM of the picture
  vv: string;
  vh: string;
  orbit: number; // relative orbit: pictures with the same number look from the same angle
  pass: string; // ascending (evening in India) or descending (morning)
}

type Fetch = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
const webFetch: Fetch = (url, init) => fetch(url, init);

/** A STAC item cut down to what the flood map needs, or null when it lacks a channel. */
export function radarFromItem(it: Record<string, unknown>): RadarScene | null {
  const p = it.properties as Record<string, unknown>, a = it.assets as Record<string, { href: string } | undefined>;
  // only read from the known store: the token goes on this address
  if (!a.vv?.href.startsWith(`${S1_HOST}/`) || !a.vh?.href.startsWith(`${S1_HOST}/`)) return null;
  const time = String(p.datetime), epsg = Number(p['proj:epsg'] ?? String(p['proj:code'] ?? '').replace('EPSG:', ''));
  if (!(epsg > 32600 && epsg < 32761)) return null;
  return { id: String(it.id), time, date: time.slice(0, 10), cloud: 0, epsg, vv: a.vv.href, vh: a.vh.href, orbit: Number(p['sat:relative_orbit']), pass: String(p['sat:orbit_state'] ?? '') };
}

/** Every radar picture that covers the point, between two dates (YYYY-MM-DD), oldest first; one per pass. */
export async function listRadar(lon: number, lat: number, from: string, to: string, f: Fetch = webFetch): Promise<RadarScene[]> {
  if (from > to) throw new Error(tr('the start date is after the end date'));
  if (Date.parse(to) - Date.parse(from) > 366 * 864e5) throw new Error(tr('pick 12 months or fewer'));
  const r = await f(`${PC_API}/stac/v1/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ collections: [COLLECTION], intersects: { type: 'Point', coordinates: [lon, lat] }, datetime: `${from}T00:00:00Z/${to}T23:59:59Z`, limit: 500 }),
  });
  if (!r.ok) throw new Error(tr('the radar picture list answered {0}', r.status));
  const items = ((await r.json()) as { features?: Record<string, unknown>[] }).features ?? [];
  // two slices of one pass can both hold the point where they overlap
  const byPass = new Map<string, RadarScene>();
  for (const it of items) {
    const s = radarFromItem(it);
    if (s && !byPass.has(`${s.date}:${s.orbit}`)) byPass.set(`${s.date}:${s.orbit}`, s);
  }
  return [...byPass.values()].sort((a, b) => (a.time < b.time ? -1 : 1));
}

let token: { value: string; until: number } | null = null;
let asking: Promise<string> | null = null;

/** The free read token, asked for once and kept until a few minutes before it runs out. */
export async function radarToken(f: Fetch = webFetch, now = Date.now()): Promise<string> {
  if (token && token.until - now > 5 * 60e3) return token.value;
  asking ??= (async () => {
    try {
      const r = await f(`${PC_API}/sas/v1/token/${COLLECTION}`);
      if (!r.ok) throw new Error(r.status === 429 ? tr('the radar service is busy, try again in a minute') : tr('the radar service answered {0}', r.status));
      const j = (await r.json()) as { token: string; 'msft:expiry': string };
      token = { value: j.token, until: Date.parse(j['msft:expiry']) };
      return j.token;
    } finally { asking = null; }
  })();
  return asking;
}

/**
 * Darkest water limits, in decibels of gamma-0 after smoothing. Both channels must be dark: VV alone is also dark over
 * smooth dry soil, VH alone over bare ground. Set on the July 2023 Ghaggar flood at Moonak, Punjab, against cloud-free
 * Sentinel-2 pixels within 3 days: under 3% of dry ground reads as water, and 43-71% of what the camera calls clearly wet
 * (MNDWI above 0.2) is found; standing crops are likely to hide much of the rest. VH is kept loose because its noise floor is near -22 dB on some orbits.
 */
export const VV_WATER = -14, VH_WATER = -19;

const dB = (p: number) => 10 * Math.log10(p);

/** Mean of the valid pixels in a (2r+1)² box, which evens out radar speckle. Power, not decibels. NaN where the pixel has no data. */
export function boxMean(src: ArrayLike<number>, w: number, h: number, r = 2): Float32Array {
  // summed-area tables of value and count
  const S = new Float64Array((w + 1) * (h + 1)), N = new Uint32Array((w + 1) * (h + 1));
  const ok = (v: number) => v > 0 && Number.isFinite(v); // no-data is -32768; real power is positive
  for (let j = 0; j < h; j++) {
    let s = 0, n = 0;
    for (let i = 0; i < w; i++) {
      const v = src[j * w + i];
      if (ok(v)) { s += v; n++; }
      const q = (j + 1) * (w + 1) + i + 1;
      S[q] = S[q - w - 1] + s; N[q] = N[q - w - 1] + n;
    }
  }
  const out = new Float32Array(w * h).fill(NaN);
  for (let j = 0; j < h; j++) {
    const a = Math.max(0, j - r) * (w + 1), b = Math.min(h, j + r + 1) * (w + 1);
    for (let i = 0; i < w; i++) {
      if (!ok(src[j * w + i])) continue;
      const c = Math.max(0, i - r), d = Math.min(w, i + r + 1);
      out[j * w + i] = (S[b + d] - S[a + d] - S[b + c] + S[a + c]) / (N[b + d] - N[a + d] - N[b + c] + N[a + c]);
    }
  }
  return out;
}

/** Water where both smoothed channels are dark. */
export function classifyRadar(vv: ArrayLike<number>, vh: ArrayLike<number>, w: number, h: number, vvMax = VV_WATER, vhMax = VH_WATER): Uint8Array {
  const a = boxMean(vv, w, h), b = boxMean(vh, w, h), cls = new Uint8Array(w * h);
  for (let k = 0; k < cls.length; k++) cls[k] = Number.isNaN(a[k]) || Number.isNaN(b[k]) ? NODATA : dB(a[k]) < vvMax && dB(b[k]) < vhMax ? WATER : DRY;
  return cls;
}

const MAX_WINDOW = 4000; // px on a side at 10 m = 40 km

/** Read the water classes of one radar picture over a box in its own UTM (metres). */
export async function readRadar(sc: RadarScene, box: [number, number, number, number], signal?: AbortSignal): Promise<SceneWindow> {
  const tk = await radarToken();
  const open = async (url: string) => (await fromUrl(`${url}?${tk}`, {}, signal)).getImage();
  const [iV, iH] = await Promise.all([open(sc.vv), open(sc.vh)]);
  const [ox, oy] = iV.getOrigin(), res = iV.getResolution()[0];
  const c0 = Math.max(0, Math.floor((box[0] - ox) / res)), c1 = Math.min(iV.getWidth(), Math.ceil((box[2] - ox) / res));
  const r0 = Math.max(0, Math.floor((oy - box[3]) / res)), r1 = Math.min(iV.getHeight(), Math.ceil((oy - box[1]) / res));
  if (c1 <= c0 || r1 <= r0) throw new Error(tr('the field is outside this picture'));
  if (c1 - c0 > MAX_WINDOW || r1 - r0 > MAX_WINDOW) throw new Error(tr('the area is too big for one picture read'));
  const w = c1 - c0, h = r1 - r0;
  const read = async (img: typeof iV) => (await img.readRasters({ window: [c0, r0, c1, r1], samples: [0], interleave: true, signal })) as unknown as ArrayLike<number>;
  const [vv, vh] = await Promise.all([read(iV), read(iH)]);
  return { w, h, x0: ox + c0 * res, yTop: oy - r0 * res, cell: res, cls: classifyRadar(vv, vh, w, h), mndwi: new Float32Array(0) };
}
