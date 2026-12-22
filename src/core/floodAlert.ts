// Daily flood alerts: the rules, with no network, mail or storage of their own, so the Flood tab, the daily job
// (scripts/flood-alerts.ts) and the tests share them. The forecast and danger levels come from floodForecast.ts.
// Imports keep their .ts ending because the daily job runs these files straight in Node, without a build.
import {
  annualMaxima, chanceAbove, fetchEnsemble, fetchRiverForecast, fetchRiverHistory, forecastPeak, returnLevels, warnFor, WARN_TEXT,
  type ReturnLevels, type RiverForecast, type Warn,
} from './floodForecast.ts';

type Fetch = Parameters<typeof fetchRiverHistory>[2];

export interface AlertField { name: string; lat: number; lon: number }
export const MAX_ALERT_FIELDS = 50;
/** Danger levels barely move from month to month, and 40 years of flow is a heavy request: keep them this long. */
export const LEVELS_KEEP_DAYS = 90;
/** Days in a row a river must be back under its 2-year flood before a new alert can go out (stops a river near the line from alerting every other day). */
export const CLEAR_DAYS = 3;

// ---------- the field list ----------

// one line of plain text: names go into email subjects and WhatsApp messages, which allow no line breaks
const cleanName = (s: string) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

/** Middle of the field outline, to about 10 m (the river grid is 5 km). */
export function alertField(p: { name: string; boundary: [number, number][] }): AlertField {
  const n = p.boundary.length;
  const mean = (k: 0 | 1) => +(p.boundary.reduce((s, q) => s + q[k], 0) / n).toFixed(4);
  return { name: cleanName(p.name) || 'Field', lat: mean(1), lon: mean(0) };
}

/** The text the app gives and the daily job reads. */
export const alertList = (ps: { name: string; boundary: [number, number][] }[]) => JSON.stringify(ps.map(alertField));

export function parseAlertList(text: string): AlertField[] {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('the field list is not valid: copy it again from the Flood tab'); }
  if (!Array.isArray(raw) || !raw.length) throw new Error('the field list is empty: copy it again from the Flood tab');
  if (raw.length > MAX_ALERT_FIELDS) throw new Error(`the field list has more than ${MAX_ALERT_FIELDS} fields`);
  return raw.map((x, k) => {
    const f = x as AlertField | null;
    const name = typeof f?.name === 'string' ? cleanName(f.name) : '';
    if (!f || !name || !Number.isFinite(f.lat) || !Number.isFinite(f.lon) || Math.abs(f.lat) > 90 || Math.abs(f.lon) > 180) {
      throw new Error(`field ${k + 1} in the list is not valid: copy the list again from the Flood tab`);
    }
    return { name, lat: f.lat, lon: f.lon };
  });
}

// ---------- the check ----------

export interface RiverCheck {
  field: AlertField;
  warn: Warn;
  peak: { q: number; date: string };
  /** First forecast day at or above the 2-year flood; '' when none. */
  from: string;
  levels: ReturnLevels;
  /** Share of forecast runs passing the 2-year flood; NaN when not known. */
  chance: number;
}

/** First forecast day whose flow reaches `level`; '' when none does. */
export function firstAbove(fc: RiverForecast, level: number): string {
  const k = fc.time.findIndex((t, i) => t >= fc.today && (Number.isNaN(fc.median[i]) ? fc.flow[i] : fc.median[i]) >= level);
  return k < 0 ? '' : fc.time[k];
}

export type LevelStore = Record<string, { at: string; levels: ReturnLevels }>;
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 864e5;

/** The Flood tab's forecast for one field. Danger levels are read from and written to `store`, by river cell. */
export async function checkField(field: AlertField, store: LevelStore, today: string, f?: Fetch): Promise<RiverCheck> {
  const river = await fetchRiverForecast(field.lat, field.lon, f);
  const key = `${river.lat},${river.lon}`;
  const kept = store[key];
  if (!kept || !(daysBetween(kept.at, today) < LEVELS_KEEP_DAYS)) {
    try {
      const h = await fetchRiverHistory(river.lat, river.lon, f);
      store[key] = { at: today, levels: returnLevels(annualMaxima(h.time, h.flow).map((a) => a.peak)) };
    } catch (e) { if (!kept) throw e; } // old levels are better than no alert
  }
  const { levels } = store[key];
  const { q, date } = forecastPeak(river);
  if (!Number.isFinite(q)) throw new Error('the river forecast has no flow for the coming days');
  const warn = warnFor(q, levels);
  let chance = NaN;
  if (warn !== 'none') {
    try { chance = chanceAbove((await fetchEnsemble(river.lat, river.lon, f)).members, levels.q2); } catch { /* the alert goes out without it */ }
  }
  return { field, warn, peak: { q, date }, from: firstAbove(river, levels.q2), levels, chance };
}

// ---------- who has been told what ----------

/** One field: the highest level each receiver was told about, and days in a row back under the 2-year flood. */
export interface FieldState { sent: Record<string, Warn>; below: number; day: string }
export interface AlertState { fields: Record<string, FieldState>; levels: LevelStore }
export const emptyState = (): AlertState => ({ fields: {}, levels: {} });
export const fieldId = (f: AlertField) => `${f.name}|${f.lat}|${f.lon}`;

const RANK: Record<Warn, number> = { none: 0, q2: 1, q5: 2, q20: 3 };

/** Alert when the river passes the 2-year flood, and again only if the forecast gets worse. */
export const isDue = (s: FieldState | undefined, receiver: string, warn: Warn) => RANK[warn] > RANK[s?.sent[receiver] ?? 'none'];

/** State after today's check, before anything is sent. A second run on the same day does not count as another day. */
export function noteCheck(s: FieldState | undefined, warn: Warn, today: string): FieldState {
  if (warn !== 'none') return { sent: { ...s?.sent }, below: 0, day: today };
  const below = s?.day === today && s.below > 0 ? s.below : (s?.below ?? 0) + 1;
  return { sent: below >= CLEAR_DAYS ? {} : { ...s?.sent }, below, day: today };
}

// ---------- the messages ----------

const flow = (q: number) => (q >= 10 ? Math.round(q).toLocaleString('en-US') : q.toFixed(1));
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const lower = (s: string) => s[0].toLowerCase() + s.slice(1);

export function emailFor(cs: RiverCheck[], link: string): { subject: string; text: string } {
  const worst = cs.reduce((a, b) => (RANK[b.warn] > RANK[a.warn] ? b : a));
  const where = cs.length === 1 ? cs[0].field.name : `${cs.length} fields`;
  const parts = cs.map((c) => [
    `${c.field.name}: ${lower(WARN_TEXT[c.warn])}`,
    `  Forecast to pass the 2-year flood on ${day(c.from)}.`,
    `  Highest flow ${flow(c.peak.q)} m³/s on ${day(c.peak.date)}.`,
    `  This river's floods: 2-year ${flow(c.levels.q2)}, 5-year ${flow(c.levels.q5)}, 20-year ${flow(c.levels.q20)} m³/s.`,
    ...(Number.isFinite(c.chance) ? [`  Chance of passing the 2-year flood in the next 30 days: ${Math.round(c.chance * 100)}% of the forecast runs.`] : []),
  ].join('\n'));
  return {
    subject: `Flood alert: ${where}, ${lower(WARN_TEXT[worst.warn])}`,
    text: `The river near ${cs.length === 1 ? 'this field' : 'these fields'} is forecast to flood.\n\n${parts.join('\n\n')}\n\n` +
      `See the forecast: open the field in TerraGrade, Flood tab. ${link}\n\n` +
      'You get another message only if the forecast gets worse, or if the river drops and then rises again.\n\n' +
      'From the GloFAS river model (Copernicus Emergency Management Service, via Open-Meteo), 5 km grid. Small streams, canals and dam releases are not in it. ' +
      'A guide, not an official warning: follow CWC and IMD alerts.\n',
  };
}

/** The four blanks of the WhatsApp template in docs/flood-alerts.md: field, level, highest flow, its date. */
export const whatsappParams = (c: RiverCheck): string[] => [c.field.name, lower(WARN_TEXT[c.warn]), flow(c.peak.q), day(c.peak.date)];

/** Request for Meta's WhatsApp Cloud API. A business can only start a chat with an approved template. */
export function whatsappBody(to: string, template: string, lang: string, params: string[]) {
  return {
    messaging_product: 'whatsapp', to, type: 'template',
    template: { name: template, language: { code: lang }, components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] },
  };
}
