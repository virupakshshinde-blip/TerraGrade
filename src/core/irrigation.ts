// When to water next: a daily water balance of the root zone (FAO Irrigation and Drainage Paper 56, single crop
// coefficient) from past and forecast rain and reference crop water demand (Open-Meteo). Paddy has its own balance
// of standing water, with the Punjab Agricultural University rules for when to refill.
import { getJson, OM_WEATHER, type Daily, type Fetch } from './floodForecast';
import { tr } from './i18n';

// ---------- weather ----------

export interface Weather {
  time: string[]; // one entry a day: up to 92 past days, today, then the forecast
  rain: number[]; // mm
  et0: number[]; // reference crop water demand, mm
  today: number; // index of today at the field
  offset: number; // the field's clock ahead of UTC, seconds
}

export const PAST_DAYS = 92; // the most the forecast API gives
export const AHEAD_DAYS = 16;

const dayAt = (time: string[], offset: number, now: number) => time.indexOf(new Date(now + offset * 1000).toISOString().slice(0, 10));

/** The same weather with "today" moved on, for a page left open over midnight. Null once it no longer covers today. */
export function weatherOn(w: Weather, now = Date.now()): Weather | null {
  const today = dayAt(w.time, w.offset, now);
  return today < 0 ? null : today === w.today ? w : { ...w, today };
}

export async function fetchWeather(lat: number, lon: number, f?: Fetch, now = Date.now()): Promise<Weather> {
  const raw = (await getJson(`${OM_WEATHER}?latitude=${lat}&longitude=${lon}&daily=precipitation_sum,et0_fao_evapotranspiration&past_days=${PAST_DAYS}&forecast_days=${AHEAD_DAYS}&timezone=auto`, f)) as { utc_offset_seconds?: number; daily?: Daily };
  const d = raw.daily;
  const time = (d?.time ?? []) as string[];
  if (!d || !time.length) throw new Error(tr('no weather for this place'));
  // "today" where the field is, not where the phone is
  const offset = raw.utc_offset_seconds ?? 0, today = dayAt(time, offset, now);
  if (today < 0) throw new Error(tr('the weather does not cover today: check the date on this device'));
  const col = (k: string) => ((d[k] ?? []) as (number | null)[]);
  const et = col('et0_fao_evapotranspiration');
  if (!et.some((v) => typeof v === 'number')) throw new Error(tr('no crop water demand for this place'));
  let last = et.find((v): v is number => typeof v === 'number')!;
  return {
    time, today, offset,
    rain: time.map((_, k) => Math.max(0, col('precipitation_sum')[k] ?? 0)),
    et0: time.map((_, k) => (last = Math.max(0, et[k] ?? last))), // a missing day takes the day before
  };
}

// ---------- crops and soils ----------

export interface Crop {
  name: string;
  stages: [number, number, number, number]; // days: start, growing, full cover, ripening
  kc: [number, number, number]; // start, full cover, harvest
  p: number; // share of the soil's water the crop can use before it goes thirsty
  root: [number, number]; // rooting depth at sowing and full grown, m
  /** False where FAO 56 has no stage lengths for the crop and ours are an estimate. */
  fao?: false;
  paddy?: true;
  /** First watering is due in these days after sowing, whatever the balance says. */
  first?: [number, number];
}

/**
 * FAO 56 tables 11 (stages, the nearest climate to north India), 12 (Kc) and 22 (roots, p). The shallow end of each rooting
 * range is used: it waters a little early rather than late. Wheat's first watering at 3 to 4 weeks is PAU's advice.
 */
export const CROPS: Record<string, Crop> = {
  wheat: { name: 'Wheat', stages: [25, 35, 65, 40], kc: [0.7, 1.15, 0.33], p: 0.55, root: [0.3, 1.0], first: [21, 28] },
  rice: { name: 'Rice (paddy)', stages: [30, 30, 60, 30], kc: [1.05, 1.2, 0.75], p: 0.2, root: [0.3, 0.5], paddy: true },
  maize: { name: 'Maize (corn)', stages: [20, 35, 40, 30], kc: [0.3, 1.2, 0.35], p: 0.55, root: [0.3, 1.0] },
  cotton: { name: 'Cotton', stages: [30, 50, 60, 55], kc: [0.35, 1.18, 0.6], p: 0.65, root: [0.3, 1.0] },
  sugarcane: { name: 'Sugarcane', stages: [35, 60, 190, 120], kc: [0.4, 1.25, 0.75], p: 0.65, root: [0.3, 1.2] },
  mustard: { name: 'Mustard (rapeseed)', stages: [25, 35, 50, 30], kc: [0.35, 1.08, 0.35], p: 0.6, root: [0.3, 1.0], fao: false },
  chickpea: { name: 'Chickpea (gram)', stages: [25, 35, 60, 30], kc: [0.4, 1.0, 0.35], p: 0.5, root: [0.3, 0.6], fao: false },
  potato: { name: 'Potato', stages: [25, 30, 30, 30], kc: [0.5, 1.15, 0.75], p: 0.35, root: [0.3, 0.4] },
  soybean: { name: 'Soybeans', stages: [20, 25, 75, 30], kc: [0.4, 1.15, 0.5], p: 0.5, root: [0.3, 0.6] },
  groundnut: { name: 'Groundnut', stages: [35, 45, 35, 25], kc: [0.4, 1.15, 0.6], p: 0.5, root: [0.3, 0.5] },
  sorghum: { name: 'Sorghum', stages: [20, 35, 40, 30], kc: [0.3, 1.05, 0.55], p: 0.55, root: [0.3, 1.0] },
  sunflower: { name: 'Sunflower', stages: [25, 35, 45, 25], kc: [0.35, 1.08, 0.35], p: 0.45, root: [0.3, 0.8] },
};

/** Days from sowing (paddy: transplanting) to harvest used until the farmer says otherwise. */
export const seasonDays = (c: Crop) => (c.paddy ? 110 : c.stages.reduce((a, b) => a + b, 0));

/** Water a metre of soil holds for a crop, mm: middle of FAO 56 table 19. The three classes FAO leaves out take a neighbour's value. */
export const SOIL_MM: Record<string, number> = {
  Sand: 80, 'Loamy sand': 90, 'Sandy loam': 130, Loam: 155, 'Silt loam': 160, Silt: 180, 'Sandy clay loam': 140, 'Clay loam': 155, 'Silty clay loam': 155,
  'Sandy clay': 140, 'Silty clay': 160, Clay: 160,
};

/** Water a flooded paddy loses downwards, mm a day: 4 in heavy clay to 8 in sand (FAO training manual 3). */
export function percolation(soil: string): number {
  if (soil === 'Clay' || soil === 'Silty clay' || soil === 'Sandy clay') return 4;
  return soil === 'Sand' || soil === 'Loamy sand' || soil === 'Sandy loam' ? 8 : 6;
}

/** Share of the water let in that reaches the roots (FAO). */
export const METHODS: Record<string, { name: string; eff: number }> = {
  flood: { name: 'Flood or furrow', eff: 0.6 },
  sprinkler: { name: 'Sprinkler', eff: 0.75 },
  drip: { name: 'Drip', eff: 0.9 },
};

/** Stage lengths stretched to the season the farmer gives; returns the day each stage ends. */
function stageEnds(c: Crop, season: number): [number, number, number, number] {
  const f = season / c.stages.reduce((a, b) => a + b, 0);
  let s = 0;
  return c.stages.map((d) => (s += d * f)) as [number, number, number, number];
}

/** Crop coefficient `age` days after sowing. */
export function kcAt(c: Crop, age: number, season: number): number {
  const [a, b, m, e] = stageEnds(c, season), [k0, k1, k2] = c.kc;
  if (age <= a) return k0;
  if (age < b) return k0 + ((k1 - k0) * (age - a)) / (b - a);
  if (age <= m) return k1;
  return k1 + (k2 - k1) * Math.min(1, (age - m) / (e - m));
}

/** Roots grow from sowing until the crop covers the ground. */
export function rootAt(c: Crop, age: number, season: number): number {
  return c.root[0] + (c.root[1] - c.root[0]) * Math.max(0, Math.min(1, age / stageEnds(c, season)[1]));
}

// ---------- settings a farmer gives, kept on this device ----------

/** mm = what was let in, before losses; null: a full watering */
export interface Watering { date: string; mm: number | null }
export interface WaterPlan { crop: string; sown: string; season: number; soil: string; method: string; log: Watering[] }

export const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const dayGap = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

export const emptyPlan = (): WaterPlan => ({ crop: 'wheat', sown: '', season: seasonDays(CROPS.wheat), soil: '', method: 'flood', log: [] });

function validPlan(x: unknown): WaterPlan | null {
  const p = x as WaterPlan;
  if (!p || typeof p !== 'object' || !Object.hasOwn(CROPS, p.crop) || !Object.hasOwn(METHODS, p.method)) return null;
  return {
    crop: p.crop, method: p.method, sown: isDay(p.sown) ? p.sown : '',
    season: Number.isFinite(p.season) && p.season >= 30 && p.season <= 730 ? p.season : seasonDays(CROPS[p.crop]),
    soil: typeof p.soil === 'string' && Object.hasOwn(SOIL_MM, p.soil) ? p.soil : '',
    log: (Array.isArray(p.log) ? p.log : []).filter((w) => w && isDay(w.date)).slice(0, 100).map((w) => ({ date: w.date, mm: Number.isFinite(w.mm) && w.mm! > 0 ? w.mm : null })),
  };
}

const KEY = 'tg.water.v1';
const SAME_M = 25; // a saved field opened again has the same middle
interface Kept { lat: number; lon: number; plan: WaterPlan }

function readAll(store: Pick<Storage, 'getItem'>): Kept[] {
  try {
    const a: unknown = JSON.parse(store.getItem(KEY) || '[]');
    return Array.isArray(a) ? a.flatMap((k: Kept) => { const plan = validPlan(k?.plan); return plan && Number.isFinite(k.lat) && Number.isFinite(k.lon) ? [{ lat: k.lat, lon: k.lon, plan }] : []; }) : [];
  } catch { return []; }
}
const metres = (k: Kept, lat: number, lon: number) => Math.hypot((k.lat - lat) * 111_320, (k.lon - lon) * 111_320 * Math.cos((lat * Math.PI) / 180));

/** The plan kept for this field: same middle, or (after its outline was edited) a kept middle that still lies inside it. */
export function loadPlan(lat: number, lon: number, inside: (lon: number, lat: number) => boolean = () => false, store: Pick<Storage, 'getItem'> = localStorage): WaterPlan | null {
  const near = readAll(store).map((k) => ({ k, d: metres(k, lat, lon) })).filter((o) => o.d < SAME_M || inside(o.k.lon, o.k.lat)).sort((a, b) => a.d - b.d)[0];
  return near?.k.plan ?? null;
}
export function savePlan(lat: number, lon: number, plan: WaterPlan, store: Pick<Storage, 'getItem' | 'setItem'> = localStorage): void {
  const rest = readAll(store).filter((k) => metres(k, lat, lon) >= SAME_M);
  store.setItem(KEY, JSON.stringify([{ lat, lon, plan }, ...rest].slice(0, 200)));
}

// ---------- the balance ----------

export interface DayState {
  date: string;
  rain: number;
  use: number; // what the crop (and paddy seepage) took, mm
  left: number; // paddy: standing water, mm (below 0 once gone). Others: water left before the crop goes thirsty, mm
  full: number; // `left` when full, mm
  need: number; // mm to fill up again
  watered: boolean;
}

export type Advice =
  | { state: 'early' } // not sown yet
  | { state: 'over' } // past harvest
  | { state: 'stop'; harvest: string } // ripening: no more water
  | { state: 'none'; until: string } // nothing due in the forecast
  | { state: 'water'; days: number; date: string; need: number; why: 'dry' | 'first' };

export interface Outlook {
  days: DayState[];
  today: number; // index in `days`
  advice: Advice;
  /** The date if the forecast rain does not come, when that is sooner. */
  dryDate: string | null;
  rainSoon: number; // mm forecast over the next 3 days, today included
  /** The start had to be guessed: sown before the weather record begins, and no full watering noted since. */
  guess: boolean;
}

export const STOP_DAYS = 14; // last watering about a fortnight before harvest (PAU, paddy); a rule of thumb for the rest
export const PADDY_FILL = 50; // mm of standing water after a watering
const PADDY_MAX = 100; // PAU: standing water should not pass 10 cm; the rest runs off
const PADDY_FLOOR = -60; // how far below the surface the balance follows
const PADDY_WET = 14; // days after transplanting with water always standing
const PADDY_WAIT = 2; // then water two days after it has soaked in
const FIRST_RAIN = 25; // rain in the days before that stands in for wheat's first watering, mm

/**
 * One day of the root zone balance (FAO 56 equations 81 to 88): depletion at the end of the day, and what the crop took.
 * Rain and watering count as early in the day, as in FAO's example 38, and what the soil cannot hold drains away.
 */
export function rootDay(dr: number, taw: number, raw: number, etc: number, water: number): { dr: number; use: number } {
  const start = Math.max(0, dr - water);
  const use = start > raw ? etc * Math.max(0, (taw - start) / (taw - raw)) : etc; // a thirsty crop drinks less
  return { dr: Math.min(taw, start + use), use };
}

function run(w: Weather, plan: WaterPlan, c: Crop, from: number, start: number | null, rainAhead: boolean): DayState[] {
  const perc = percolation(plan.soil), hold = SOIL_MM[plan.soil] ?? SOIL_MM.Loam;
  const out: DayState[] = [];
  let pond = PADDY_FILL, dr = start ?? 0;
  for (let k = from; k < w.time.length; k++) {
    const date = w.time[k], age = dayGap(plan.sown, date), et0 = w.et0[k];
    const rain = k >= w.today && !rainAhead ? 0 : w.rain[k];
    const log = plan.log.filter((e) => e.date === date);
    const full = log.some((e) => e.mm === null), added = log.reduce((s, e) => s + (e.mm ?? 0), 0);
    let use = kcAt(c, age, plan.season) * et0;
    if (c.paddy) {
      if (full) pond = Math.max(pond, PADDY_FILL);
      use += perc;
      pond = Math.max(PADDY_FLOOR, Math.min(PADDY_MAX, pond + rain + added) - use);
      out.push({ date, rain, use, left: pond, full: PADDY_FILL, need: Math.max(0, PADDY_FILL - pond), watered: log.length > 0 });
      continue;
    }
    const taw = hold * rootAt(c, age, plan.season);
    const raw = taw * Math.max(0.1, Math.min(0.8, c.p + 0.04 * (5 - use)));
    if (full) dr = 0;
    const soak = rain < 0.2 * et0 ? 0 : rain; // a sprinkle dries off before it soaks in
    // only part of the water let in reaches the roots; the advice asks for that much more, so the notes must take it off again
    ({ dr, use } = rootDay(dr, taw, raw, use, soak + added * METHODS[plan.method].eff));
    out.push({ date, rain, use, left: raw - dr, full: raw, need: dr, watered: log.length > 0 });
  }
  return out;
}

/** First day from today that needs water, as an index into `days`, or -1. */
function firstDue(days: DayState[], today: number, plan: WaterPlan, c: Crop): { k: number; why: 'dry' | 'first' } | null {
  let dry = -1;
  for (let k = today; k < days.length && dry < 0; k++) {
    if (!c.paddy) { if (days[k].left <= 0) dry = k; continue; }
    if (days[k].left > 0) continue;
    if (dayGap(plan.sown, days[k].date) <= PADDY_WET) { dry = k; continue; }
    let gone = k; // the day the standing water went
    while (gone > 0 && days[gone - 1].left <= 0) gone--;
    dry = Math.max(k, gone + PADDY_WAIT);
    if (dry >= days.length) return null;
    for (let j = k; j <= dry; j++) if (days[j].left > 0) { k = j; dry = -1; break; } // rain filled it again
  }
  if (c.first && !plan.log.some((e) => e.date > plan.sown)) {
    const [a, b] = c.first, d0 = dayAdd(plan.sown, a);
    for (let k = today; k < days.length && (dry < 0 || k < dry); k++) {
      const age = dayGap(plan.sown, days[k].date);
      if (age < a || age > b + 7) continue;
      const wet = days.slice(0, k + 1).filter((d) => dayGap(d.date, d0) <= 7).reduce((s, d) => s + d.rain, 0);
      if (wet < FIRST_RAIN) return { k, why: 'first' };
    }
  }
  return dry < 0 ? null : { k: dry, why: 'dry' };
}

/** Everything the screen needs, or null until sowing date and soil are given. */
export function outlook(w: Weather, plan: WaterPlan): Outlook | null {
  const c = CROPS[plan.crop];
  if (!c || !isDay(plan.sown) || !plan.soil) return null;
  const now = w.time[w.today], harvest = dayAdd(plan.sown, plan.season);
  const rainSoon = w.rain.slice(w.today, w.today + 3).reduce((a, b) => a + b, 0);
  const none = (advice: Advice): Outlook => ({ days: [], today: 0, advice, dryDate: null, rainSoon, guess: false });
  if (plan.sown > now) return none({ state: 'early' });
  if (now >= harvest) return none({ state: 'over' });

  const from = Math.max(0, w.time.indexOf(plan.sown));
  const guess = plan.sown < w.time[0] && !plan.log.some((e) => e.mm === null && e.date >= w.time[0] && e.date <= now);
  // older crops with nothing noted start half way to thirsty
  const age0 = dayGap(plan.sown, w.time[from]);
  const start = guess && !c.paddy ? 0.5 * c.p * SOIL_MM[plan.soil] * rootAt(c, age0, plan.season) : null;
  const days = run(w, plan, c, from, start, true), today = w.today - from;
  const due = firstDue(days, today, plan, c), dry = firstDue(run(w, plan, c, from, start, false), today, plan, c);
  const stopFrom = dayAdd(harvest, -STOP_DAYS);
  const last = days[days.length - 1].date;

  let advice: Advice;
  if (now >= stopFrom || (due && days[due.k].date >= stopFrom)) advice = { state: 'stop', harvest };
  else if (due) {
    // what has to go in: everything used up to the evening before
    const need = due.k > 0 ? days[due.k - 1].need : days[due.k].need;
    advice = { state: 'water', days: due.k - today, date: days[due.k].date, need: Math.max(need, 0), why: due.why };
  } else advice = { state: 'none', until: last };
  const dryDay = dry ? days[dry.k].date : null;
  const dryDate = dryDay && dryDay < stopFrom && (advice.state === 'none' || (advice.state === 'water' && dryDay < advice.date)) ? dryDay : null;
  return { days, today, advice, dryDate, rainSoon, guess };
}
