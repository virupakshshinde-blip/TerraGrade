import { describe, expect, it } from 'vitest';
import {
  CROPS, dayAdd, emptyPlan, fetchWeather, kcAt, loadPlan, METHODS, outlook, PADDY_FILL, rootAt, rootDay, savePlan, seasonDays, SOIL_MM, WaterPlan, Weather, weatherOn,
} from '../src/core/irrigation';
import { TEXTURE_CLASSES } from '../src/core/soil';

const T0 = '2026-09-21', TODAY = 92; // 92 past days, then 16 with today
const wx = (et0: number, rain: Record<number, number> = {}): Weather => ({
  time: Array.from({ length: 108 }, (_, k) => dayAdd(T0, k)), today: TODAY, offset: 0,
  et0: Array(108).fill(et0), rain: Array.from({ length: 108 }, (_, k) => rain[k] ?? 0),
});
const now = dayAdd(T0, TODAY);
const plan = (p: Partial<WaterPlan>): WaterPlan => ({ ...emptyPlan(), soil: 'Loam', ...p });
const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

describe('crop figures', () => {
  it('follow FAO 56 through the season', () => {
    const w = CROPS.wheat, s = seasonDays(w);
    expect(s).toBe(165);
    expect([kcAt(w, 0, s), kcAt(w, 25, s), kcAt(w, 100, s), +kcAt(w, 165, s).toFixed(6)]).toEqual([0.7, 0.7, 1.15, 0.33]);
    expect(kcAt(w, 42.5, s)).toBeCloseTo(0.925, 6);
    expect(kcAt(w, 50, 2 * s)).toBe(0.7); // a longer season stretches every stage
    expect([rootAt(w, 0, s), rootAt(w, 60, s), rootAt(w, 150, s)]).toEqual([0.3, 1, 1]);
  });
  it('cover every soil class the app can look up', () => expect(TEXTURE_CLASSES.filter((t) => !(SOIL_MM[t] > 0))).toEqual([]));
});

describe('FAO 56 worked examples (chapter 8)', () => {
  it('example 37: tomato drying out, depletion and stress day by day', () => {
    const end = [61.0, 67.0, 72.8, 78.3, 83.4, 88.2, 92.6, 96.9, 100.8, 104.5];
    let dr = 55;
    for (const e of end) { dr = rootDay(dr, 160, 64, 6, 0).dr; expect(Math.abs(dr - e)).toBeLessThan(0.11); } // FAO rounds each line to 0.1
  });
  it('example 38: scheduling with rain, two waterings and growing roots', () => {
    const use = [5.5, 6.1, 4.0, 2.9, 2.5, 2.7, 4.7, 2.8, 2.2, 6.3], root = [0.3, 0.31, 0.31, 0.32, 0.32, 0.33, 0.33, 0.34, 0.34, 0.35];
    const water: Record<number, number> = { 0: 40, 5: 6, 9: 27.4 }, end = [5, 12, 16, 18, 21, 18, 22, 25, 27, 6];
    let dr = 23;
    use.forEach((u, k) => {
      const taw = 130 * root[k];
      if (k === 9) expect(dr).toBeGreaterThan(0.6 * taw - 0.2); // FAO waters on day 10, once the easy water is used
      const d = rootDay(dr, taw, 0.6 * taw, u, water[k] ?? 0);
      expect(d.use).toBeGreaterThan(0.95 * u);
      dr = d.dr;
      expect(Math.abs(dr - end[k])).toBeLessThan(0.7); // FAO prints whole millimetres
    });
  });
  it('a watered crop drinks freely again the same day, and soil never holds less than nothing', () => {
    expect(rootDay(120, 160, 64, 6, 100)).toEqual({ dr: 26, use: 6 });
    expect(rootDay(160, 160, 64, 6, 0)).toEqual({ dr: 160, use: 0 });
  });
});

describe('when to water', () => {
  // full-cover maize on loam: holds 155 mm, 3.6 mm a day, so thirsty past 155 x (0.55 + 0.04 x 1.4) = 93.9 mm: day 27 of use
  const maize = plan({ crop: 'maize', sown: dayAdd(now, -80), season: 125 });
  it('counts the days from the last full watering', () => {
    const o = outlook(wx(3), { ...maize, log: [{ date: dayAdd(now, -20), mm: null }] })!;
    expect(o.advice).toMatchObject({ state: 'water', why: 'dry', days: 6 });
    expect((o.advice as { need: number }).need).toBeCloseTo(26 * 3.6, 6);
    expect(o.guess).toBe(false);
  });
  it('gives the same day whatever happened before a full watering', () => {
    const log = [{ date: dayAdd(now, -20), mm: null }];
    expect(outlook(wx(3, { 40: 60 }), { ...maize, log })!.advice).toEqual(outlook(wx(3), { ...maize, log })!.advice);
  });
  it('puts it off for forecast rain, and says when if the rain fails', () => {
    const o = outlook(wx(3, { [TODAY + 2]: 18 }), { ...maize, log: [{ date: dayAdd(now, -20), mm: null }] })!;
    expect(o.advice).toMatchObject({ days: 11 });
    expect(o.dryDate).toBe(dayAdd(now, 6));
    expect(o.rainSoon).toBe(18);
  });
  it('ignores a sprinkle and lets the soil hold no more than full', () => {
    const log = [{ date: dayAdd(now, -20), mm: null }];
    expect(outlook(wx(3, { 80: 0.5, 85: 0.5 }), { ...maize, log })!.advice).toMatchObject({ days: 6 });
    expect(outlook(wx(3, { [TODAY - 20]: 300 }), { ...maize, log })!.advice).toMatchObject({ days: 6 });
  });
  it('counts a part watering for what it was', () => {
    const o = outlook(wx(3), { ...maize, log: [{ date: dayAdd(now, -20), mm: null }, { date: dayAdd(now, -5), mm: 30 }] })!;
    expect(o.advice).toMatchObject({ days: 11 }); // 30 mm by flood: 18 reach the roots, five days' use
    const drip = outlook(wx(3), { ...maize, method: 'drip', log: [{ date: dayAdd(now, -20), mm: null }, { date: dayAdd(now, -5), mm: 20 }] })!;
    expect(drip.advice).toMatchObject({ days: 11 });
  });
  it('noting the depth it advised fills the soil, and no more', () => {
    const full = [{ date: dayAdd(now, -30), mm: null }], a = outlook(wx(3), { ...maize, log: full })!;
    const put = (a.advice as { need: number }).need / METHODS.flood.eff;
    const by = (mm: number | null) => outlook(wx(3), { ...maize, log: [...full, { date: now, mm }] })!.days[a.today].need;
    expect(by(put)).toBeCloseTo(by(null), 6);
    expect(by(put / 2)).toBeGreaterThan(by(null) + 40);
  });
  it('sand runs out sooner than loam', () => {
    const d = (soil: string) => (outlook(wx(3), { ...maize, soil, log: [{ date: dayAdd(now, -14), mm: null }] })!.advice as { days: number }).days;
    expect(d('Sand')).toBeLessThan(d('Loam'));
  });
  it('says water now once the crop is thirsty, and slows its drinking', () => {
    const o = outlook(wx(5), { ...maize, log: [{ date: dayAdd(now, -40), mm: null }] })!;
    expect(o.advice).toMatchObject({ state: 'water', days: 0 });
    expect(o.days[o.today].use).toBeLessThan(6);
    expect(Math.max(...o.days.map((d) => d.need))).toBeLessThanOrEqual(155);
  });
  it('says so when the start is a guess', () => {
    const cane = plan({ crop: 'sugarcane', sown: '2026-03-01', season: 405 });
    expect(outlook(wx(3), cane)!.guess).toBe(true);
    expect(outlook(wx(3), { ...cane, log: [{ date: dayAdd(now, -9), mm: null }] })!.guess).toBe(false);
  });
  it('knows before sowing, near harvest and after it', () => {
    expect(outlook(wx(3), plan({ sown: dayAdd(now, 5) }))!.advice.state).toBe('early');
    expect(outlook(wx(3), { ...maize, sown: dayAdd(now, -115) })!.advice.state).toBe('stop');
    expect(outlook(wx(3), { ...maize, sown: dayAdd(now, -125) })!.advice.state).toBe('over');
    expect(outlook(wx(3), plan({ soil: '', sown: T0 }))).toBeNull();
    expect(outlook(wx(3), plan({}))).toBeNull();
  });
});

describe("wheat's first watering", () => {
  const w = (ago: number, p: Partial<WaterPlan> = {}) => plan({ sown: dayAdd(now, -ago), ...p });
  it('is due 3 weeks after sowing', () => {
    expect(outlook(wx(2), w(15))!.advice).toMatchObject({ state: 'water', why: 'first', days: 6 });
    expect(outlook(wx(2), w(25))!.advice).toMatchObject({ why: 'first', days: 0 });
  });
  it('is not asked for after a watering or good rain', () => {
    expect(outlook(wx(2), w(25, { log: [{ date: dayAdd(now, -3), mm: null }] }))!.advice.state).toBe('none');
    expect(outlook(wx(2, { [TODAY - 4]: 30 }), w(25))!.advice.state).toBe('none');
  });
});

describe('paddy', () => {
  const rice = (ago: number, wateredAgo: number) => plan({ crop: 'rice', soil: 'Clay', season: 110, sown: dayAdd(now, -ago), log: [{ date: dayAdd(now, -wateredAgo), mm: null }] });
  // 50 mm goes at 1.05 x 5 + 4 = 9.25 mm a day at the start: gone on the 6th day
  it('keeps water standing for the first two weeks', () => expect(outlook(wx(5), rice(7, 2))!.advice).toMatchObject({ state: 'water', days: 3 }));
  it('then waits two days after it has soaked in', () => {
    const o = outlook(wx(5), rice(40, 0))!; // Kc 1.2 by then: 10 mm a day, gone at the end of the 5th day
    const gone = o.days.findIndex((d, k) => k >= o.today && d.left <= 0) - o.today;
    expect(o.advice).toMatchObject({ state: 'water', days: gone + 2 });
  });
  it('starts the wait again when rain refills it', () => {
    const o = outlook(wx(5, { [TODAY + 6]: 60 }), rice(40, 0))!;
    expect((o.advice as { days: number }).days).toBeGreaterThan(10);
    expect(o.dryDate).not.toBeNull();
  });
  it('does not hold more than 10 cm', () => {
    const o = outlook(wx(5, { [TODAY - 1]: 400 }), rice(40, 1))!;
    expect(o.days[o.today - 1].left).toBeLessThan(100);
    expect(PADDY_FILL).toBe(50);
  });
});

describe('weather', () => {
  const body = (n = 3) => ({ utc_offset_seconds: 19800, daily: { time: ['2026-12-21', '2026-12-22', '2026-12-23'].slice(0, n), precipitation_sum: [1, null, 15], et0_fao_evapotranspiration: [1.9, null, 2] } });
  const f = (b: unknown) => async () => ({ ok: true, status: 200, json: async () => b });
  it("uses the field's own date and fills gaps", async () => {
    let url = '';
    const w = await fetchWeather(29.83, 75.95, async (u) => { url = u; return f(body())(); }, Date.parse('2026-12-21T20:00:00Z')); // already the 22nd in India
    expect(url).toContain('et0_fao_evapotranspiration&past_days=92&forecast_days=16&timezone=auto');
    expect(w).toEqual({ time: ['2026-12-21', '2026-12-22', '2026-12-23'], today: 1, offset: 19800, rain: [1, 0, 15], et0: [1.9, 1.9, 2] });
  });
  it('moves today on when the page stays open, and stops when the forecast runs out', () => {
    const w = { ...wx(3), offset: 19800 }, at = (d: number, h: string) => Date.parse(`${dayAdd(now, d)}T${h}:00Z`);
    expect(weatherOn(w, at(0, '10:00'))).toBe(w);
    expect(weatherOn(w, at(0, '19:00'))!.today).toBe(TODAY + 1); // past midnight in India
    expect(weatherOn(w, at(40, '10:00'))).toBeNull();
  });
  it('fails plainly', async () => {
    await expect(fetchWeather(1, 2, f({}))).rejects.toThrow(/no weather/);
    await expect(fetchWeather(1, 2, f(body(1)), Date.parse('2026-12-25'))).rejects.toThrow(/today/);
  });
});

describe('kept plans', () => {
  const none = () => false;
  it('come back for the same field only', () => {
    const s = store(), p = plan({ sown: '2026-11-10', log: [{ date: '2026-12-05', mm: null }, { date: '2026-12-15', mm: 40 }] });
    savePlan(29.83, 75.95, p, s);
    savePlan(29.8306, 75.95, plan({ crop: 'mustard' }), s); // the next field, 67 m on
    expect(loadPlan(29.83001, 75.95, none, s)).toEqual(p);
    expect(loadPlan(29.8306, 75.95, none, s)!.crop).toBe('mustard');
    expect(loadPlan(29.8303, 75.95, none, s)).toBeNull();
    expect(loadPlan(29.8303, 75.95, (_, lat) => lat < 29.8304, s)).toEqual(p); // outline edited: the old middle is still inside
    savePlan(29.83, 75.95, { ...p, crop: 'potato' }, s);
    expect(loadPlan(29.83, 75.95, none, s)!.crop).toBe('potato');
  });
  it('survive damaged storage', () => {
    const s = store();
    for (const bad of ['{', '{}', '[null,1,{"lat":1}]', '[{"lat":1,"lon":2,"plan":{"crop":"constructor","method":"flood"}}]']) { s.setItem('tg.water.v1', bad); expect(loadPlan(1, 2, none, s)).toBeNull(); }
    s.setItem('tg.water.v1', JSON.stringify([{ lat: 1, lon: 2, plan: { crop: 'maize', method: 'drip', sown: 'x', season: 9, soil: 'mud', log: [{ date: 'x' }, { date: '2026-12-01', mm: -4 }] } }]));
    expect(loadPlan(1, 2, none, s)).toEqual({ crop: 'maize', method: 'drip', sown: '', season: 125, soil: '', log: [{ date: '2026-12-01', mm: null }] });
  });
});
