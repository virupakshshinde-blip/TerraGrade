import { describe, it, expect } from 'vitest';
import { haulCost, haulFields, haulSystem, haulText, validHaulSettings, DEFAULT_HAUL, type Haul, type HaulSettings } from '../src/core/haul';
import { validProject, saveProject, listProjects, type SavedProject } from '../src/core/project';
import { YD3, FT } from '../src/core/units';

class Mem { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } }

const proj = (extra: Partial<SavedProject> = {}): SavedProject => ({
  name: 'North 40', savedAt: '2026-12-21T10:00:00.000Z', source: 'live', boundary: [[-90, 35.7], [-89.99, 35.7], [-89.99, 35.71]], sections: [],
  ratio: 1.3, balance: 'field', slopeMode: 'best', fixE: 0, fixN: 0, units: 'us', stakeSpacing: 30, ...extra,
});
const haul: Haul = { cut: 1000, fill: 800, distance: 300, block: 20 };

describe('haul units', () => {
  it('follows the map units on auto and keeps an explicit choice', () => {
    expect(haulSystem('auto', 'us')).toBe('us');
    expect(haulSystem('auto', 'metric')).toBe('metric');
    expect(haulSystem('metric', 'us')).toBe('metric');
    expect(haulSystem('us', 'metric')).toBe('us');
  });

  it('converts typed imperial rates to stored metric and back', () => {
    const f = Object.fromEntries(haulFields('us').map((x) => [x.key, x]));
    expect(f.perM3.store(3)).toBeCloseTo(3 / YD3, 9); // $3/yd³ is about $3.92/m³
    expect(f.perM3.show(f.perM3.store(3))).toBe(3);
    expect(f.per100m.show(f.per100m.store(0.45))).toBe(0.45);
    expect(f.m3PerHour.store(150)).toBeCloseTo(150 * YD3, 9);
    expect(f.m3PerHour.show(f.m3PerHour.store(150))).toBe(150);
    // no negative rates, and machines move something
    expect(f.perM3.store(-2)).toBe(0);
    expect(f.m3PerHour.store(0)).toBeCloseTo(YD3, 9);
  });

  it('shows metric rates as stored', () => {
    const f = Object.fromEntries(haulFields('metric').map((x) => [x.key, x]));
    expect(f.perM3.store(4.2)).toBe(4.2);
    expect(f.perM3.show(4.2)).toBe(4.2);
    expect(f.m3PerHour.show(120.4)).toBe(120);
  });

  it('gives the same cost whichever units the rates were typed in', () => {
    const us = Object.fromEntries(haulFields('us').map((x) => [x.key, x]));
    const metric: HaulSettings = { units: 'metric', currency: '$', perM3: 2.5, per100m: 0.6, m3PerHour: 120 };
    const typedUs: HaulSettings = { units: 'us', currency: '$', perM3: us.perM3.store(2.5 * YD3), per100m: us.per100m.store(0.6 * YD3), m3PerHour: us.m3PerHour.store(120 / YD3) };
    expect(haulCost(haul, typedUs).total).toBeCloseTo(haulCost(haul, metric).total, 6);
  });

  it('writes the result in the haul units, not the map units', () => {
    const s: HaulSettings = { units: 'metric', currency: '€', perM3: 2.5, per100m: 0.6, m3PerHour: 100 };
    // 1,000 m³ over 300 m: 2.5 + 0.6 × 2 = 3.70/m³, 3,700 total, 10 hours
    expect(haulText(haul, s, 'us')).toBe('1,000 m³ moved an average 300 m; about €3,700 at €3.70/m³, 10 machine hours');
    const t = haulText(haul, { ...s, units: 'us' }, 'metric');
    expect(t).toContain(`${Math.round(1000 / YD3).toLocaleString('en-US')} yd³`);
    expect(t).toContain(`${Math.round(300 / FT)} ft`);
    expect(t).toContain(`€${(3.7 * YD3).toFixed(2)}/yd³`);
    expect(t).toContain('about €3,700');
    // auto follows the map
    expect(haulText(haul, { ...s, units: 'auto' }, 'metric')).toContain('m³');
  });

  it('rejects edited or broken haul settings', () => {
    expect(validHaulSettings(DEFAULT_HAUL)).toEqual(DEFAULT_HAUL);
    expect(validHaulSettings(undefined)).toBeUndefined();
    expect(validHaulSettings({ ...DEFAULT_HAUL, units: 'cubits' })).toBeUndefined();
    expect(validHaulSettings({ ...DEFAULT_HAUL, currency: '<b>' })).toBeUndefined();
    expect(validHaulSettings({ ...DEFAULT_HAUL, perM3: -1 })).toBeUndefined();
    expect(validHaulSettings({ ...DEFAULT_HAUL, per100m: 'cheap' })).toBeUndefined();
    expect(validHaulSettings({ ...DEFAULT_HAUL, m3PerHour: 0 })).toBeUndefined();
    expect(validHaulSettings({ ...DEFAULT_HAUL, perM3: Infinity })).toBeUndefined();
    // extra keys are dropped
    expect(validHaulSettings({ ...DEFAULT_HAUL, junk: 1 })).toEqual(DEFAULT_HAUL);
  });
});

describe('haul settings saved per job', () => {
  it('saves and reads back each job with its own units and rates', () => {
    const store = new Mem();
    const a: HaulSettings = { units: 'metric', currency: '₹', perM3: 180, per100m: 40, m3PerHour: 90 };
    const b: HaulSettings = { units: 'us', currency: '$', perM3: 3 / YD3, per100m: 0.5 / YD3, m3PerHour: 150 * YD3 };
    saveProject(proj({ name: 'A', haul: a }), store);
    saveProject(proj({ name: 'B', haul: b }), store);
    const all = listProjects(store);
    expect(all.find((p) => p.name === 'A')?.haul).toEqual(a);
    expect(all.find((p) => p.name === 'B')?.haul).toEqual(b);
  });

  it('still opens projects saved before haul settings were kept', () => {
    const store = new Mem();
    // exactly what an older version wrote: no haul key at all
    store.setItem('p2.projects.v1', JSON.stringify([proj()]));
    const [p] = listProjects(store);
    expect(p.name).toBe('North 40');
    expect(p.haul).toBeUndefined();
  });

  it('opens a project with broken haul settings, just without them', () => {
    const p = validProject({ ...proj(), haul: { units: 'metric', currency: '$', perM3: 'x' } });
    expect(p).not.toBeNull();
    expect(p?.haul).toBeUndefined();
  });
});
