import { describe, expect, it } from 'vitest';
import {
  annualMaxima, chanceAbove, fetchEnsemble, fetchRain, fetchRiverForecast, fetchRiverHistory, flowOn, forecastPeak, hollowStorageMm,
  imdClass, nearbyPoints, returnLevels, warnFor, wettestSpell,
} from '../src/core/floodForecast';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

describe('river forecast', () => {
  it('asks for the 9 nearby GloFAS cells in one call and keeps the biggest river', async () => {
    let asked = '';
    const days = ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23'];
    const pt = (lat: number, lon: number, q: number) => ({
      latitude: lat, longitude: lon,
      daily: { time: days, river_discharge: [q, q, q * 2, q], river_discharge_median: [null, null, q * 2, q * 1.5], river_discharge_min: [null, null, q, q], river_discharge_max: [null, null, q * 3, q * 2] },
    });
    const f = async (u: string) => { asked = u; return ok(nearbyPoints(29.83, 75.88).map(([a, b], k) => pt(a, b, k === 4 ? 800 : 10 + k))); };
    const fc = await fetchRiverForecast(29.83, 75.88, f, 2);
    expect(asked).toContain('flood-api.open-meteo.com/v1/flood?latitude=29.83,29.83,29.83,29.78');
    expect(asked).toContain('past_days=30&forecast_days=2');
    expect([fc.lat, fc.lon]).toEqual(nearbyPoints(29.83, 75.88)[4]);
    expect(fc.today).toBe('2026-12-22');
    expect(forecastPeak(fc)).toEqual({ q: 1600, date: '2026-12-22', hi: 2400 });
  });
  it('says so when there is no river', async () => {
    const f = async () => ok([{ latitude: 1, longitude: 2, daily: { time: ['2026-12-22'], river_discharge: [null] } }]);
    await expect(fetchRiverForecast(1, 2, f)).rejects.toThrow(/no river/);
  });
  it('passes the API reason on', async () => {
    const f = async () => ({ ok: false, status: 400, json: async () => ({ error: true, reason: 'Latitude must be in range' }) });
    await expect(fetchRiverHistory(99, 2, f)).rejects.toThrow('Latitude must be in range');
  });
  it('reads every ensemble run', async () => {
    const f = async () => ok({ latitude: 1, longitude: 2, daily: { time: ['a', 'b'], river_discharge: [1, 2], river_discharge_member01: [3, 4], river_discharge_member02: [5, null] } });
    const e = await fetchEnsemble(1, 2, f);
    expect(e.members).toHaveLength(3);
    expect(chanceAbove(e.members, 4)).toBeCloseTo(2 / 3, 6);
  });
});

describe('danger levels', () => {
  it('takes yearly peaks from full years only', () => {
    const time: string[] = [], flow: number[] = [];
    for (let k = 0; k < 365 * 2 + 100; k++) { const d = new Date(Date.UTC(2000, 0, 1) + k * 864e5); time.push(d.toISOString().slice(0, 10)); flow.push(k % 365 === 200 ? 900 + k : 50); }
    const a = annualMaxima(time, flow);
    expect(a.map((x) => x.year)).toEqual([2000, 2001]);
    expect(a[0].peak).toBe(1100);
  });
  it('fits a Gumbel curve to the yearly peaks', () => {
    // Q2 = μ − β·ln(ln 2) with μ = mean − 0.5772·β
    const peaks = [700, 1300, 700, 1300, 1000, 1000, 1000, 700, 1300, 1000]; // mean 1000
    const rl = returnLevels(peaks);
    const sd = rl.sd, beta = (sd * Math.sqrt(6)) / Math.PI;
    expect(rl.q2).toBeCloseTo(1000 - 0.5772156649 * beta + 0.3665129 * beta, 3);
    expect(rl.q2).toBeLessThan(rl.q5);
    expect(rl.q5).toBeLessThan(rl.q20);
    expect(() => returnLevels([1, 2, 3])).toThrow(/5 years/);
    expect(warnFor(rl.q5 + 1, rl)).toBe('q5');
    expect(warnFor(0, rl)).toBe('none');
  });
  it('reads the river on the satellite date, allowing for a peak a few days before', () => {
    const h = { time: ['2023-07-08', '2023-07-09', '2023-07-10', '2023-07-11'], flow: [100, 900, 400, 300] };
    expect(flowOn(h, '2023-07-11')).toBe(900);
    expect(Number.isNaN(flowOn(h, '2024-01-01'))).toBe(true);
  });
});

describe('rain on the field', () => {
  it('uses the IMD classes', () => {
    expect(imdClass(64.4)).toBe('');
    expect(imdClass(64.5)).toBe('heavy');
    expect(imdClass(115.6)).toBe('very heavy');
    expect(imdClass(204.5)).toBe('extremely heavy');
  });
  it('finds the wettest 3 days', async () => {
    const r = await fetchRain(29.8, 75.9, async () => ok({ daily: { time: ['d1', 'd2', 'd3', 'd4', 'd5'], precipitation_sum: [0, 40, 70, 10, null], precipitation_probability_max: [5, 80, 90, 60, null] } }));
    expect(wettestSpell(r, 3)).toEqual({ mm: 120, start: 'd2' });
  });
  it('turns hollow depth into mm over the field', () => {
    expect(hollowStorageMm(Float32Array.from([0.1, 0, 0, 0.3]), Uint8Array.from([1, 1, 1, 1]))).toBeCloseTo(100, 4);
  });
});
