// Flood claim pack for crop insurance in India (PMFBY): the 72-hour clock, what the paddy flooding procedure asks for,
// photos with their place and time, and what the satellite saw. A supporting record only: the farmer still files in the official app.
// Procedure: "Report on defining modalities of crop loss by wild animal attack and inundation", section 8, pmfby.gov.in.
import type { Pt } from './grid';
import { pointInPolygon } from './grid';
import { tr } from './i18n';

export const REPORT_HOURS = 72;
/** Shortest time under water for a survey to be considered, days (section 8.2.2). */
export const MIN_DAYS = 7;
export const HELPLINE = '14447';

export type PhotoKind = 'crop' | 'wide' | 'depth' | 'place' | 'letter';
export const PHOTO_KINDS: { kind: PhotoKind; name: string; hint: string }[] = [
  { kind: 'crop', name: 'Crop under water', hint: 'Close up, showing plants under water or lying flat. The procedure asks for this one.' },
  { kind: 'wide', name: 'Whole field', hint: 'From the bund, with as much of the flooded field as you can.' },
  { kind: 'depth', name: 'Water depth', hint: 'A stick or tape standing in the water.' },
  { kind: 'place', name: 'Which field', hint: 'A tube well, road, tree or marker stone that shows where this is.' },
  { kind: 'letter', name: 'Official letter', hint: 'Only if a dam release, broken bund or blocked drain caused it: the notice from the local, district or state office.' },
];

export type PlaceSource = 'photo' | 'phone' | '';
export interface ClaimPhoto {
  id: string;
  kind: PhotoKind;
  /** shrunk JPEG kept with the claim */
  jpeg: Uint8Array;
  w: number;
  h: number;
  lat: number | null;
  lon: number | null;
  /** metres, when the phone gave it */
  acc: number | null;
  /** 'photo' = stored in the picture by the camera; 'phone' = the phone's position as the picture was taken */
  placeFrom: PlaceSource;
  /** local time, YYYY-MM-DDTHH:MM, '' when not known */
  at: string;
  timeFrom: PlaceSource;
}

export interface Claim {
  v: 1;
  id: string;
  field: string;
  /** field outline, lon/lat */
  boundary: Pt[];
  /** local time the water came in, YYYY-MM-DDTHH:MM */
  since: string;
  /** local date the water left, '' while it is still there */
  until: string;
  cause: 'natural' | 'manmade';
  farmer: string;
  village: string;
  survey: string; // survey / khasra numbers
  policy: string; // application or policy number
  crop: string;
  sown: string;
  notes: string;
  /** reported in the official app or by phone, and the docket number it gave */
  reported: boolean;
  docket: string;
  photos: ClaimPhoto[];
  updatedAt: string;
}

export const newClaim = (field: string, boundary: Pt[], id: string, now: Date): Claim => ({
  v: 1, id, field, boundary, since: '', until: '', cause: 'natural', farmer: '', village: '', survey: '', policy: '', crop: tr('Paddy'), sown: '', notes: '',
  reported: false, docket: '', photos: [], updatedAt: now.toISOString(),
});

const pad = (n: number) => String(n).padStart(2, '0');
export const localStamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export interface Clock { deadline: Date; hoursLeft: number; state: 'ok' | 'soon' | 'late' | 'future' }
/** Time left to report. Null until a start time is given. */
export function clock(since: string, now: Date): Clock | null {
  const t = new Date(since); // no zone in the text: read as local time
  if (!since || Number.isNaN(t.getTime())) return null;
  const deadline = new Date(t.getTime() + REPORT_HOURS * 3600e3), hoursLeft = (deadline.getTime() - now.getTime()) / 3600e3;
  return { deadline, hoursLeft, state: t.getTime() > now.getTime() ? 'future' : hoursLeft <= 0 ? 'late' : hoursLeft <= 24 ? 'soon' : 'ok' };
}

/** Days under water so far: to the end of the day it left, or to now. */
export function daysUnder(c: Pick<Claim, 'since' | 'until'>, now: Date): number {
  const a = new Date(c.since).getTime(), b = Math.min(now.getTime(), c.until ? new Date(`${c.until}T23:59`).getTime() : Infinity);
  return Number.isNaN(a) || Number.isNaN(b) || b < a ? NaN : (b - a) / 864e5;
}

/** Distance from a spot to the field, m; 0 inside. */
export function metresOff(lon: number, lat: number, ring: Pt[]): number {
  if (ring.length < 3) return NaN;
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110574;
  const p = ring.map(([x, y]) => [(x - lon) * kx, (y - lat) * ky] as Pt);
  if (pointInPolygon(0, 0, p)) return 0;
  let best = Infinity;
  for (let k = 0, l = p.length - 1; k < p.length; l = k++) {
    const [ax, ay] = p[l], dx = p[k][0] - ax, dy = p[k][1] - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/** A place vaguer than this proves little: a phone's first guess, from the mobile mast, can be kilometres out. */
export const WEAK_M = 100;

/** What is odd about a photo, in words the farmer can act on; '' when it is fine. */
export function photoProblem(p: ClaimPhoto, c: Claim): string {
  if (p.kind === 'letter') return '';
  if (p.lat == null || p.lon == null) return tr('No place stored. Turn location on for the camera, or use Take photo here.');
  const off = metresOff(p.lon, p.lat, c.boundary);
  if (off > 100 + (p.acc ?? 0)) return tr('Taken {0} from the field.', off >= 1000 ? `${(off / 1000).toFixed(1)} km` : `${Math.round(off)} m`);
  if ((p.acc ?? 0) > WEAK_M) return tr('Place only known to about {0} m. Take it again in the open, with location on.', p.acc!);
  if (!p.at) return tr('No time stored.');
  if (c.since && p.at < c.since) return tr('Taken before the water came in.');
  return '';
}

export interface Step { id: string; done: boolean; text: string }
/** What the procedure asks for, and what is ready. */
export function steps(c: Claim): Step[] {
  const has = (k: PhotoKind, clean = false) => c.photos.some((p) => p.kind === k && (!clean || !photoProblem(p, c)));
  const out: Step[] = [
    { id: 'since', done: !!clock(c.since, new Date(8.64e15)), text: 'When the water came in' },
    { id: 'crop', done: has('crop', true), text: 'Photo of the crop under water, with place and time' },
    { id: 'wide', done: has('wide', true), text: 'Photo of the whole field' },
  ];
  if (c.cause === 'manmade') out.push({ id: 'letter', done: has('letter'), text: 'Official letter confirming the cause' });
  out.push({ id: 'who', done: !!(c.farmer.trim() && c.survey.trim() && c.policy.trim()), text: 'Name, survey number and policy number' });
  out.push({ id: 'reported', done: c.reported, text: 'Reported in the Crop Insurance App (help: {0})' });
  return out;
}

export interface SatDate { date: string; clear: number; water: number }
/** Clear satellite dates that saw water on the field, during the flood. */
export function waterDates(rows: SatDate[], since: string, until: string): { wet: SatDate[]; dry: SatDate[] } {
  const from = since.slice(0, 10), use = rows.filter((r) => r.clear >= 0.5 && (!from || r.date >= from) && (!until || r.date <= until)).sort((a, b) => (a.date < b.date ? -1 : 1));
  return { wet: use.filter((r) => r.water >= 0.1), dry: use.filter((r) => r.water < 0.1) };
}

// ---- place and time stored in a JPEG by the camera (EXIF) ----

export interface ExifInfo { lat: number | null; lon: number | null; at: string }

export function readExif(buf: ArrayBuffer): ExifInfo {
  const none: ExifInfo = { lat: null, lon: null, at: '' };
  try {
    const d = new DataView(buf);
    if (d.byteLength < 4 || d.getUint16(0) !== 0xffd8) return none;
    for (let p = 2; p + 4 <= d.byteLength;) {
      const m = d.getUint16(p), len = d.getUint16(p + 2);
      if (m >> 8 !== 0xff || m === 0xffda || len < 2) return none;
      if (m === 0xffe1 && d.getUint32(p + 4) === 0x45786966) return tiff(d, p + 10);
      p += 2 + len;
    }
  } catch { /* cut short or damaged: treat as no information */ }
  return none;
}

function tiff(d: DataView, t: number): ExifInfo {
  const le = d.getUint16(t) === 0x4949, u16 = (o: number) => d.getUint16(o, le), u32 = (o: number) => d.getUint32(o, le);
  const SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8];
  const ifd = (o: number) => {
    const tags = new Map<number, { at: number; n: number }>();
    const n = u16(t + o);
    for (let k = 0; k < Math.min(n, 200); k++) {
      const e = t + o + 2 + 12 * k, cnt = u32(e + 4), bytes = (SIZE[u16(e + 2)] ?? 1) * cnt;
      tags.set(u16(e), { at: bytes <= 4 ? e + 8 : t + u32(e + 8), n: cnt });
    }
    return tags;
  };
  const text = (v?: { at: number; n: number }) => { let s = ''; if (v) for (let k = 0; k < Math.min(v.n, 40); k++) { const c = d.getUint8(v.at + k); if (!c) break; s += String.fromCharCode(c); } return s; };
  const main = ifd(u32(t + 4)), sub = main.get(0x8769), gps = main.get(0x8825);
  const when = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)/.exec(text(sub && ifd(u32(sub.at)).get(0x9003)) || text(main.get(0x0132)));
  let lat: number | null = null, lon: number | null = null;
  if (gps) {
    const g = ifd(u32(gps.at));
    const deg = (v?: { at: number; n: number }) => (v && v.n >= 3 ? [0, 1, 2].reduce((s, k) => s + u32(v.at + 8 * k) / (u32(v.at + 8 * k + 4) || NaN) / 60 ** k, 0) : NaN);
    const la = deg(g.get(2)) * (text(g.get(1)) === 'S' ? -1 : 1), lo = deg(g.get(4)) * (text(g.get(3)) === 'W' ? -1 : 1);
    // phones that strip the place for privacy often leave zeros behind
    if (Math.abs(la) <= 90 && Math.abs(lo) <= 180 && !(la === 0 && lo === 0)) { lat = la; lon = lo; }
  }
  return { lat, lon, at: when && when[1] !== '0000' ? `${when[1]}-${when[2]}-${when[3]}T${when[4]}:${when[5]}` : '' };
}

// ---- the phone's own place, for photos that carry none ----

/**
 * The best place the phone gives within `waitMs`. The first answer is often a rough one from the mobile network, so keep
 * listening until one is within `goodM` metres. Null when it gives none.
 */
export function bestPosition(geo: Pick<Geolocation, 'watchPosition' | 'clearWatch'> | undefined, waitMs = 20000, goodM = 25): Promise<GeolocationPosition | null> {
  return new Promise((ok) => {
    if (!geo) return ok(null);
    let best: GeolocationPosition | null = null, id: number | null = null, done = false;
    const end = () => { if (done) return; done = true; clearTimeout(t); if (id != null) geo.clearWatch(id); ok(best); };
    const t = setTimeout(end, waitMs);
    id = geo.watchPosition(
      (p) => { if (!best || p.coords.accuracy <= best.coords.accuracy) best = p; if (p.coords.accuracy <= goodM) end(); },
      (e) => { if (e.code === 1) end(); }, // refused; anything else may still come right
      { enableHighAccuracy: true, maximumAge: 10000, timeout: waitMs });
    if (done) geo.clearWatch(id); // answered before the watch had its number
  });
}

/**
 * Saves one version at a time and skips the ones overtaken while it was busy: a claim with its photos is many megabytes,
 * and typing a name must not queue a copy for every letter.
 */
export function lastWins<T extends { id: string }>(write: (v: T) => Promise<unknown>, failed: () => void) {
  const waiting = new Map<string, T>();
  let busy = false;
  const next = async () => {
    if (busy) return;
    busy = true;
    for (let v; (v = waiting.values().next().value); ) {
      waiting.delete(v.id);
      try { await write(v); } catch { failed(); }
    }
    busy = false;
  };
  return { put(v: T) { waiting.set(v.id, v); void next(); }, drop(id: string) { waiting.delete(id); } };
}

// ---- kept on this device only ----

const DB = 'terragrade-claims', STORE = 'claims';
function open(): Promise<IDBDatabase> {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
}
async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((ok, no) => {
      const t = db.transaction(STORE, mode), r = f(t.objectStore(STORE));
      t.oncomplete = () => ok(r.result);
      t.onerror = t.onabort = () => no(t.error ?? r.error);
    });
  } finally { db.close(); }
}
export const putClaim = (c: Claim) => run('readwrite', (s) => s.put(c));
export const dropClaim = (id: string) => run('readwrite', (s) => s.delete(id));
export async function listClaims(): Promise<Claim[]> {
  if (typeof indexedDB === 'undefined') return [];
  const all = (await run('readonly', (s) => s.getAll())) as Claim[];
  return all.filter((c) => c.v === 1).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
