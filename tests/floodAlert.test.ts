import { describe, expect, it } from 'vitest';
import {
  alertList, checkField, CLEAR_DAYS, emailFor, isDue, noteCheck, parseAlertList, whatsappBody, whatsappParams,
  type FieldState, type LevelStore,
} from '../src/core/floodAlert';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const DAYS = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];

/** 10 years of river history whose yearly peaks average 1000 m³/s (2-year flood a little under that). */
function history() {
  const time: string[] = [], river_discharge: number[] = [];
  for (let y = 2000; y < 2010; y++) for (let k = 0; k < 365; k++) {
    time.push(new Date(Date.UTC(y, 0, 1) + k * 864e5).toISOString().slice(0, 10));
    river_discharge.push(k === 200 ? (y % 2 ? 1300 : 700) : 50);
  }
  return { latitude: 29.83, longitude: 75.88, daily: { time, river_discharge } };
}
/** Mock Open-Meteo: `median` is the forecast from 22 Dec on. */
function meteo(median: number[], opts: { noHistory?: boolean } = {}) {
  const asked: string[] = [];
  const f = async (u: string) => {
    asked.push(u);
    if (u.includes('start_date=1984')) return opts.noHistory ? { ok: false, status: 500, json: async () => ({}) } : ok(history());
    if (u.includes('ensemble=true')) return ok({ daily: { time: DAYS.slice(1), river_discharge: median, river_discharge_member01: [1, 1, 1] } });
    return ok([{ latitude: 29.83, longitude: 75.88, daily: { time: DAYS, river_discharge: [60, ...median], river_discharge_median: [null, ...median], river_discharge_min: [null, ...median], river_discharge_max: [null, ...median] } }]);
  };
  return { f, asked };
}
const field = { name: 'North field', lat: 29.83, lon: 75.88 };

describe('field list', () => {
  const p = { name: 'North\r\nBcc: x', boundary: [[75, 29], [75.01, 29], [75.01, 29.01], [75, 29.01]] as [number, number][] };
  it('goes from the app to the daily job, with names on one line', () => {
    expect(parseAlertList(alertList([p]))).toEqual([{ name: 'North Bcc: x', lat: 29.005, lon: 75.005 }]);
    expect(parseAlertList('[{"name":"A\\nB","lat":1,"lon":2}]')[0].name).toBe('A B');
  });
  it('says what is wrong with a bad list', () => {
    expect(() => parseAlertList('[{"name":')).toThrow(/copy it again/);
    expect(() => parseAlertList('[]')).toThrow(/empty/);
    expect(() => parseAlertList('[null]')).toThrow(/field 1/);
    expect(() => parseAlertList('[{"name":"A","lat":1,"lon":2},{"name":"B","lat":95,"lon":2}]')).toThrow(/field 2/);
  });
});

describe('daily check', () => {
  it('finds a forecast above the 2-year flood, the day it passes and the chance', async () => {
    const c = await checkField(field, {}, '2026-12-22', meteo([100, 1000, 1100]).f);
    expect(c.warn).toBe('q2');
    expect(c.from).toBe('2026-12-23');
    expect(c.peak).toEqual({ q: 1100, date: '2026-12-24' });
    expect(c.chance).toBeCloseTo(0.5, 6);
  });
  it('stays quiet below it, and does not ask for the 50 runs', async () => {
    const m = meteo([100, 200, 300]);
    const c = await checkField(field, {}, '2026-12-22', m.f);
    expect([c.warn, c.from]).toEqual(['none', '']);
    expect(m.asked.some((u) => u.includes('ensemble'))).toBe(false);
  });
  it('keeps danger levels between days, and falls back on old ones', async () => {
    const store: LevelStore = {};
    await checkField(field, store, '2026-09-01', meteo([1, 1, 1]).f);
    const soon = meteo([1, 1, 1]);
    await checkField(field, store, '2026-09-30', soon.f);
    expect(soon.asked).toHaveLength(1);
    const late = meteo([100, 1000, 1100], { noHistory: true });
    expect((await checkField(field, store, '2026-12-22', late.f)).warn).toBe('q2');
    expect(late.asked.some((u) => u.includes('start_date=1984'))).toBe(true);
    await expect(checkField(field, {}, '2026-12-22', late.f)).rejects.toThrow('500');
  });
});

describe('when to send', () => {
  it('sends once, again when it gets worse, not when it eases', () => {
    let s: FieldState = noteCheck(undefined, 'q2', 'd1');
    expect(isDue(s, 'email', 'q2')).toBe(true);
    s.sent.email = 'q2';
    s = noteCheck(s, 'q2', 'd2');
    expect(isDue(s, 'email', 'q2')).toBe(false);
    expect(isDue(s, 'whatsapp:91', 'q2')).toBe(true); // a receiver whose message failed, or was added later
    expect(isDue(s, 'email', 'q5')).toBe(true);
    s.sent.email = 'q5';
    expect(isDue(noteCheck(s, 'q2', 'd3'), 'email', 'q2')).toBe(false);
    expect(isDue(undefined, 'email', 'none')).toBe(false);
  });
  it('alerts again only after the river has been down for days in a row', () => {
    let s: FieldState = { sent: { email: 'q2' }, below: 0, day: 'd0' };
    s = noteCheck(s, 'none', 'd1');
    s = noteCheck(s, 'none', 'd1'); // run twice in one day
    expect(s.below).toBe(1);
    expect(isDue(noteCheck(s, 'q2', 'd2'), 'email', 'q2')).toBe(false);
    for (let k = 2; k <= CLEAR_DAYS; k++) s = noteCheck(s, 'none', `d${k}`);
    expect(isDue(noteCheck(s, 'q2', 'd9'), 'email', 'q2')).toBe(true);
  });
});

describe('messages', () => {
  it('writes the email and the WhatsApp template blanks', async () => {
    const c = await checkField(field, {}, '2026-12-22', meteo([100, 1000, 1100]).f);
    const m = emailFor([c], 'https://example.org/');
    expect(m.subject).toBe('Flood alert: North field, above the 2-year flood');
    expect(m.text).toContain('Forecast to pass the 2-year flood on 23 Dec 2026.');
    expect(m.text).toContain('Highest flow 1,100 m³/s on 24 Dec 2026.');
    expect(m.text).toContain('50% of the forecast runs');
    expect(m.text).toContain('not an official warning');
    expect(emailFor([c, { ...c, warn: 'q20', chance: NaN }], '').subject).toBe('Flood alert: 2 fields, above the 20-year flood');
    expect(whatsappParams(c)).toEqual(['North field', 'above the 2-year flood', '1,100', '24 Dec 2026']);
    expect(whatsappBody('919812345678', 'flood_alert', 'en', ['a']).template.components[0].parameters).toEqual([{ type: 'text', text: 'a' }]);
  });
});
