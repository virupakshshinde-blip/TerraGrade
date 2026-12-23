// Flood prediction for the coming days, from free forecasts a web page can read directly:
// - river flow: GloFAS (Copernicus Emergency Management Service) via the Open-Meteo Flood API, 5 km grid,
//   daily, 1984 to ~30 days ahead (ensemble of 50 runs);
// - rain on the field: Open-Meteo weather forecast, 16 days.
// Danger levels come from the river's own history: 2-, 5- and 20-year floods from a Gumbel fit of yearly peaks.
import { tr } from './i18n.ts';

export const OM_FLOOD = 'https://flood-api.open-meteo.com/v1/flood';
export const OM_WEATHER = 'https://api.open-meteo.com/v1/forecast';

export type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
const doFetch: Fetch = (u) => fetch(u) as unknown as ReturnType<Fetch>;

export interface Daily { time: string[]; [k: string]: (number | null)[] | string[] }
interface OmPoint { latitude: number; longitude: number; daily?: Daily }

export async function getJson(url: string, f: Fetch = doFetch): Promise<unknown> {
  const r = await f(url);
  if (!r.ok) {
    let why = `answered ${r.status}`;
    try { const j = (await r.json()) as { reason?: string }; if (j?.reason) why = j.reason; } catch { /* keep status */ }
    throw new Error(why);
  }
  return r.json();
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

// ---------- which river cell ----------

/** The 3×3 GloFAS cells around a point, 0.05° apart (the GloFAS grid). */
export function nearbyPoints(lat: number, lon: number, step = 0.05): [number, number][] {
  const out: [number, number][] = [];
  for (const dy of [0, -1, 1]) for (const dx of [0, -1, 1]) out.push([+(lat + dy * step).toFixed(4), +(lon + dx * step).toFixed(4)]);
  return out;
}

export interface RiverForecast {
  lat: number; lon: number; // GloFAS cell used
  time: string[]; // past 30 days + forecast days
  flow: number[]; // control run (or reanalysis for past days), m³/s
  median: number[]; min: number[]; max: number[]; // ensemble spread, forecast days only (NaN before)
  today: string; // first forecast day
  candidates: { lat: number; lon: number; meanFlow: number }[];
}

/**
 * Forecast for the biggest river near the point: asks for all 9 cells in one call and keeps the one
 * with the most water (fields sit beside rivers, rarely on the cell centre).
 */
export async function fetchRiverForecast(lat: number, lon: number, f: Fetch = doFetch, days = 30): Promise<RiverForecast> {
  const pts = nearbyPoints(lat, lon);
  const url = `${OM_FLOOD}?latitude=${pts.map((p) => p[0]).join(',')}&longitude=${pts.map((p) => p[1]).join(',')}` +
    `&daily=river_discharge,river_discharge_median,river_discharge_min,river_discharge_max&past_days=30&forecast_days=${days}&cell_selection=nearest`;
  const raw = await getJson(url, f);
  const list = (Array.isArray(raw) ? raw : [raw]) as OmPoint[];
  const candidates = list.map((p) => {
    const q = ((p.daily?.river_discharge ?? []) as (number | null)[]).map(num).filter((v) => !Number.isNaN(v));
    return { lat: p.latitude, lon: p.longitude, meanFlow: q.length ? q.reduce((a, b) => a + b, 0) / q.length : NaN, p };
  });
  const best = candidates.filter((c) => !Number.isNaN(c.meanFlow)).sort((a, b) => b.meanFlow - a.meanFlow)[0];
  if (!best || !(best.meanFlow > 0)) throw new Error(tr('no river near this field in the GloFAS forecast'));
  const d = best.p.daily!;
  const col = (k: string) => ((d[k] ?? []) as (number | null)[]).map(num);
  const time = d.time as string[];
  const median = col('river_discharge_median');
  const first = median.findIndex((v) => !Number.isNaN(v));
  return {
    lat: best.lat, lon: best.lon, time, flow: col('river_discharge'), median, min: col('river_discharge_min'), max: col('river_discharge_max'),
    today: time[first >= 0 ? first : Math.max(0, time.length - days)],
    candidates: candidates.map(({ lat, lon, meanFlow }) => ({ lat, lon, meanFlow })),
  };
}

/** Daily river flow at one cell from 1984 to yesterday (GloFAS reanalysis). */
export async function fetchRiverHistory(lat: number, lon: number, f: Fetch = doFetch, end = isoDay(new Date(Date.now() - 864e5))): Promise<{ time: string[]; flow: number[] }> {
  const raw = (await getJson(`${OM_FLOOD}?latitude=${lat}&longitude=${lon}&daily=river_discharge&start_date=1984-01-01&end_date=${end}&cell_selection=nearest`, f)) as OmPoint;
  const d = raw.daily;
  if (!d) throw new Error(tr('no river history'));
  return { time: d.time as string[], flow: ((d.river_discharge ?? []) as (number | null)[]).map(num) };
}

/** Ensemble runs for one cell: chance each day of passing a flow. */
export async function fetchEnsemble(lat: number, lon: number, f: Fetch = doFetch, days = 30): Promise<{ time: string[]; members: number[][] }> {
  const raw = (await getJson(`${OM_FLOOD}?latitude=${lat}&longitude=${lon}&daily=river_discharge&forecast_days=${days}&ensemble=true&cell_selection=nearest`, f)) as OmPoint;
  const d = raw.daily;
  if (!d) throw new Error(tr('no ensemble'));
  const members = Object.keys(d).filter((k) => k.startsWith('river_discharge')).map((k) => (d[k] as (number | null)[]).map(num));
  return { time: d.time as string[], members };
}

// ---------- danger levels ----------

export interface ReturnLevels { years: number; q2: number; q5: number; q20: number; mean: number; sd: number }

/** Yearly peak flows (years with at least 300 days of data). */
export function annualMaxima(time: string[], flow: number[]): { year: number; peak: number; date: string }[] {
  const by = new Map<number, { n: number; peak: number; date: string }>();
  time.forEach((t, k) => {
    const v = flow[k];
    if (Number.isNaN(v)) return;
    const y = Number(t.slice(0, 4));
    const e = by.get(y) ?? { n: 0, peak: -Infinity, date: t };
    e.n++; if (v > e.peak) { e.peak = v; e.date = t; }
    by.set(y, e);
  });
  return [...by].filter(([, e]) => e.n >= 300).map(([year, e]) => ({ year, peak: e.peak, date: e.date }));
}

/** Gumbel (EV1) fit by moments: Q_T = μ − β·ln(−ln(1 − 1/T)). */
export function returnLevels(peaks: number[]): ReturnLevels {
  const n = peaks.length;
  if (n < 5) throw new Error(tr('fewer than 5 years of river history'));
  const mean = peaks.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(peaks.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  const beta = (sd * Math.sqrt(6)) / Math.PI, mu = mean - 0.5772156649 * beta;
  const q = (T: number) => mu - beta * Math.log(-Math.log(1 - 1 / T));
  return { years: n, q2: q(2), q5: q(5), q20: q(20), mean, sd };
}

export type Warn = 'none' | 'q2' | 'q5' | 'q20';
export const WARN_TEXT: Record<Warn, string> = {
  none: 'Below the 2-year flood',
  q2: 'Above the 2-year flood',
  q5: 'Above the 5-year flood',
  q20: 'Above the 20-year flood',
};
export function warnFor(q: number, rl: ReturnLevels): Warn {
  return q >= rl.q20 ? 'q20' : q >= rl.q5 ? 'q5' : q >= rl.q2 ? 'q2' : 'none';
}

/** Highest forecast flow (median of the runs, or the control run where no median), from `today` on. */
export function forecastPeak(fc: RiverForecast): { q: number; date: string; hi: number } {
  let best = { q: -Infinity, date: '', hi: NaN };
  fc.time.forEach((t, k) => {
    if (t < fc.today) return;
    const q = Number.isNaN(fc.median[k]) ? fc.flow[k] : fc.median[k];
    if (q > best.q) best = { q, date: t, hi: fc.max[k] };
  });
  return best;
}

/** Share of ensemble runs that pass `level` on at least one forecast day. */
export function chanceAbove(members: number[][], level: number): number {
  const ok = members.filter((m) => m.some((v) => !Number.isNaN(v)));
  if (!ok.length) return NaN;
  return ok.filter((m) => m.some((v) => v >= level)).length / ok.length;
}

/** River flow on a past day (for the satellite flood date); NaN when not in the history. */
export function flowOn(hist: { time: string[]; flow: number[] }, date: string): number {
  const k = hist.time.indexOf(date);
  if (k < 0) return NaN;
  // a satellite picture can lag the river peak: use the highest flow of that day and the 3 before it
  let m = -Infinity;
  for (let j = Math.max(0, k - 3); j <= k; j++) if (!Number.isNaN(hist.flow[j])) m = Math.max(m, hist.flow[j]);
  return Number.isFinite(m) ? m : NaN;
}

// ---------- rain on the field ----------

/** IMD daily rainfall classes (mm in 24 h). */
export type RainClass = '' | 'heavy' | 'very heavy' | 'extremely heavy';
export function imdClass(mm: number): RainClass {
  return mm >= 204.5 ? 'extremely heavy' : mm >= 115.6 ? 'very heavy' : mm >= 64.5 ? 'heavy' : '';
}

export interface RainForecast { time: string[]; mm: number[]; chance: number[] }
export async function fetchRain(lat: number, lon: number, f: Fetch = doFetch): Promise<RainForecast> {
  const raw = (await getJson(`${OM_WEATHER}?latitude=${lat}&longitude=${lon}&daily=precipitation_sum,precipitation_probability_max&forecast_days=16&timezone=auto`, f)) as OmPoint;
  const d = raw.daily;
  if (!d) throw new Error(tr('no rain forecast'));
  return { time: d.time as string[], mm: ((d.precipitation_sum ?? []) as (number | null)[]).map(num), chance: ((d.precipitation_probability_max ?? []) as (number | null)[]).map(num) };
}

/** Most rain in any run of `n` days, and when it starts. */
export function wettestSpell(r: RainForecast, n: number): { mm: number; start: string } {
  let best = { mm: 0, start: r.time[0] ?? '' };
  for (let k = 0; k + n <= r.mm.length; k++) {
    let s = 0;
    for (let j = k; j < k + n; j++) s += Number.isNaN(r.mm[j]) ? 0 : r.mm[j];
    if (s > best.mm) best = { mm: s, start: r.time[k] };
  }
  return best;
}

/** Water the field's hollows hold, as mm over the field (from the drainage check's ponding depth). */
export function hollowStorageMm(pond: Float32Array, mask: Uint8Array): number {
  let v = 0, n = 0;
  for (let k = 0; k < mask.length; k++) if (mask[k]) { n++; if (pond[k] > 0) v += pond[k]; }
  return n ? (v / n) * 1000 : NaN;
}
