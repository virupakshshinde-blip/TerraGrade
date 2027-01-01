import { describe, expect, it } from 'vitest';
import type { Grid, Pt } from '../src/core/grid';
import { ringsFromGeoJson, saveProject, listProjects, type SavedProject } from '../src/core/project';
import { designZones, cutFillFromSurface, zoneIds } from '../src/core/zones';
import {
  BARE, caughtUp, DEFAULT_TOPSOIL, deepPatches, KEPT, LIGHT, plannedCut, rateCells, RATE_KG_M2, rateTotals, samplesCsv, samplesGeoJson, soilSamples,
  THIN, topsoilClasses, topsoilStats, validTopsoil,
} from '../src/core/topsoil';
import { gentlerDesigns, gentleTilt } from '../src/core/gentler';
import { rateShapefile } from '../src/core/shp';

const grid = (w: number, h: number, cell: number, f: (i: number, j: number) => number): Grid =>
  ({ w, h, cell, x0: 500000, yTop: 4000000, z: Float32Array.from({ length: w * h }, (_, k) => f(k % w, Math.floor(k / w))) });
const all = (g: Grid) => new Uint8Array(g.w * g.h).fill(1);
const ll = (p: Pt): Pt => [(p[0] - 500000) / 1e5, (p[1] - 4000000) / 1e5];

describe('how much good soil each cut leaves', () => {
  it('cut is design below ground: fill never counts as cut', () => {
    // design minus ground: -0.25 = a 25 cm cut, +0.25 = fill
    const cls = topsoilClasses(Float32Array.from([-0.25, -0.2, -0.15, -0.1, -0.05, -0.01, 0.25, NaN]), 0.2);
    expect([...cls]).toEqual([BARE, BARE, THIN, THIN, LIGHT, KEPT, KEPT, 0]);
    expect([...plannedCut(Float32Array.from([-0.25, -0.05, 0.25, NaN]))]).toEqual([1, 0, 0, 0]);
  });
  it('adds up area and the soil worth saving', () => {
    const g = grid(4, 1, 10, () => 0), cf = Float32Array.from([-0.3, -0.15, -0.05, 0.4]);
    const s = topsoilStats(g, cf, topsoilClasses(cf, 0.2), 0.2);
    expect(s.area).toEqual([0, 100, 100, 100, 100]);
    expect(s.field).toBe(400);
    expect(s.maxCut).toBeCloseTo(0.3);
    // topsoil to strip where half or more would go: 200 m2 x 0.2 m
    expect(s.save).toBeCloseTo(40);
  });
  it('lists the places that lose it all, biggest first, with the deepest cut', () => {
    const g = grid(20, 10, 5, () => 0), cf = new Float32Array(200).fill(0);
    for (let j = 1; j < 4; j++) for (let i = 1; i < 6; i++) cf[j * 20 + i] = -0.3;
    for (let j = 5; j < 9; j++) for (let i = 10; i < 18; i++) cf[j * 20 + i] = -0.25;
    cf[9 * 20] = -0.9; // one stray cell: too small to send someone to
    const p = deepPatches(g, cf, topsoilClasses(cf, 0.2), 100);
    expect(p.map((q) => q.area)).toEqual([800, 375]);
    expect(p[1].maxCut).toBeCloseTo(0.3);
    const [x, y] = p[0].at;
    expect(x).toBeGreaterThan(500050); expect(x).toBeLessThan(500090); expect(y).toBeLessThan(3999975); expect(y).toBeGreaterThan(3999955);
  });
});

describe('a plane that cuts less deep', () => {
  // a 1 in 500 fall with a long hump along one side
  const g = grid(60, 60, 5, (i, j) => 10 - 0.002 * j * 5 + (i < 12 ? 0.35 : 0));
  const mask = all(g), zone = new Int8Array(3600);
  const base = designZones(g, mask, zone, 1, 1.2);
  const bare = (surf: Float32Array) => topsoilStats(g, cutFillFromSurface(g, mask, surf), topsoilClasses(cutFillFromSurface(g, mask, surf), 0.15), 0.15).area[BARE];
  it('eases a fall that was set too steep, in the same direction', () => {
    const z = grid(60, 60, 5, (_, j) => 10 - 0.002 * j * 5), steep = designZones(z, mask, zone, 1, 1.2, { sx: 0, sy: 0.006 });
    const t = gentleTilt(z, mask, steep.planes[0], 1.2, 0.15)!, d = designZones(z, mask, zone, 1, 1.2, t);
    const n = (s: Float32Array) => topsoilClasses(cutFillFromSurface(z, mask, s), 0.15).filter((c) => c === BARE).length;
    expect(n(d.surface)).toBeLessThan(n(steep.surface));
    expect((Math.abs(Math.atan2(t.sx, t.sy)) * 180) / Math.PI).toBeLessThanOrEqual(30.1); // the steep plane falls due south
    expect(Math.hypot(t.sx, t.sy)).toBeGreaterThanOrEqual(0.00299); // never under half the fall asked for
  });
  it('offers nothing when the plane is already the gentlest', () => {
    expect(gentleTilt(grid(60, 60, 5, (_, j) => 10 - 0.002 * j * 5), mask, { a: 9.7, sx: 0, sy: 0.002, xc: 500150, yc: 3999850 }, 1.2, 0.15)).toBeNull();
  });
  it('lists designs that leave less ground bare, and their figures are what the choice then gives', () => {
    const o = gentlerDesigns(g, mask, base, 1.2, 0.15);
    expect(o.length).toBeGreaterThan(0);
    for (const q of o) expect(q.bare).toBeLessThanOrEqual(0.9 * bare(base.surface));
    const s = o.find((q) => q.how.kind === 'strips')!, h = s.how as { n: number; axis: 'ns' | 'ew' };
    expect(h.axis).toBe('ew'); // the hump runs north to south
    expect(bare(designZones(g, mask, zoneIds(g, mask, h.n, h.axis), h.n, 1.2, null, 40, 'section').surface)).toBe(s.bare);
  });
  it('offers nothing when no ground goes bare', () => {
    expect(gentlerDesigns(g, mask, base, 1.2, 1)).toEqual([]);
  });
  it('splitting off the hump clears the deep cut (the figure the offer is judged by)', () => {
    expect(bare(base.surface)).toBeGreaterThan(0);
    const two = designZones(g, mask, zone.map((_, k) => (k % 60 < 12 ? 0 : 1)), 2, 1.2, null, 40, 'section');
    expect(bare(two.surface)).toBe(0);
  });
});

describe('soil samples', () => {
  const g = grid(100, 60, 5, () => 0), cf = new Float32Array(6000).fill(0);
  for (let j = 0; j < 60; j++) for (let i = 0; i < 100; i++) cf[j * 100 + i] = i < 30 ? -0.3 : i < 45 ? -0.15 : i < 60 ? -0.05 : 0.1;
  const cls = topsoilClasses(cf, 0.2);
  const s = soilSamples(g, cls);
  it('never mixes ground with different cuts in one bag', () => {
    expect(new Set(s.map((q) => q.cls))).toEqual(new Set([BARE, THIN, LIGHT, KEPT]));
    for (const q of s) for (const [x, y] of q.cores) expect(cls[Math.floor((g.yTop - y) / 5) * 100 + Math.floor((x - g.x0) / 5)]).toBe(q.cls);
  });
  it('names the deepest cuts first, 12 spots a bag, spread out', () => {
    expect(s[0].id).toBe('A'); expect(s[0].cls).toBe(BARE);
    for (const q of s) {
      expect(q.cores).toHaveLength(12);
      for (let a = 0; a < 12; a++) for (let b = 0; b < a; b++) expect(Math.hypot(q.cores[a][0] - q.cores[b][0], q.cores[a][1] - q.cores[b][1])).toBeGreaterThan(10);
    }
  });
  it('splits big ground into several bags and skips slivers', () => {
    const big = grid(200, 200, 5, () => 0), bc = new Float32Array(40000).fill(0); // 100 ha
    bc[0] = -0.5;
    const q = soilSamples(big, topsoilClasses(bc, 0.2));
    expect(q.every((x) => x.cls === KEPT)).toBe(true);
    expect(q.length).toBeGreaterThan(1); expect(q.length).toBeLessThanOrEqual(4);
    expect(q.reduce((a, x) => a + x.area, 0)).toBeCloseTo((40000 - 1) * 25);
  });
  it('writes every spot with its place', () => {
    const csv = samplesCsv(s, ll).split('\n');
    expect(csv[0]).toBe('sample,spot,ground,lat,lon');
    expect(csv).toHaveLength(1 + s.length * 12);
    expect(csv[1]).toMatch(/^A,1,all_topsoil_cut,-0\.\d{7},0\.\d{7}$/);
    const gj = JSON.parse(samplesGeoJson(s, ll));
    expect(gj.features).toHaveLength(s.length * 12);
    expect(gj.features[0].properties).toEqual({ sample: 'A', spot: 1, ground: 'all_topsoil_cut' });
  });
});

describe('spreader file', () => {
  const g = grid(40, 20, 5, () => 0), cf = new Float32Array(800).fill(0.1);
  for (let j = 0; j < 20; j++) for (let i = 0; i < 20; i++) cf[j * 40 + i] = -0.3;
  const cls = topsoilClasses(cf, 0.2), rates = [0, 0, 0, 0, 2]; // 2 kg/m2 on bare ground only
  it('totals are area times the typed rate', () => {
    expect(rateTotals(g, cls, rates)).toEqual({ area: [0, 0, 0, 0, 10000], kg: 20000 });
  });
  it('blocks cover the ground to spread, and carry the same total', () => {
    const c = rateCells(g, cls, rates, 20);
    expect(c.reduce((t, q) => t + q.area * q.rate, 0)).toBeCloseTo(20000);
    expect(c.every((q) => q.rate > 0)).toBe(true);
    for (const q of c) for (const [x] of q.ring) expect(x).toBeLessThanOrEqual(500100);
  });
  it('a block across the line gets the mean of its ground', () => {
    const c = rateCells(g, cls, rates, 15); // blocks start every 15 m; the line is at 100 m
    const over = c.find((q) => Math.max(...q.ring.map((p) => p[0])) > 500100)!;
    expect(over.rate).toBeCloseTo((2 * 2) / 3);
    expect(c.reduce((t, q) => t + q.area * q.rate, 0)).toBeCloseTo(20000);
  });
  it('the shapefile reads back in lat/lon with the rate', async () => {
    const shp = (await import('shpjs')).default as (b: ArrayBuffer) => Promise<unknown>;
    const c = rateCells(g, cls, rates, 20);
    const zip = rateShapefile(c.map((q) => ({ ring: q.ring.map(ll), rate: q.rate * 10 })), 'x');
    const gj = (await shp(zip.buffer as ArrayBuffer)) as { features: { properties: { RATE: number } }[] };
    expect(gj.features).toHaveLength(c.length);
    expect(gj.features[0].properties.RATE).toBe(20);
    const r = ringsFromGeoJson(gj)[0];
    expect(r[0][0]).toBeCloseTo(ll(c[0].ring[0])[0], 7);
    expect(RATE_KG_M2.metric).toBe(0.1);
    expect(RATE_KG_M2.us).toBeCloseTo(907.18474 / 4046.8564, 6);
  });
});

describe('has the cut ground caught up', () => {
  const p = (date: string, on: number, rest: number) => ({ date, on, rest });
  it('judges on the greenest date after the work', () => {
    expect(caughtUp([p('2026-02-01', 0.2, 0.9), p('2026-06-01', 0.2, 0.3), p('2026-08-01', 0.6, 0.8), p('2026-10-01', 0.3, 0.3)], '2026-05-01'))
      .toEqual({ state: 'behind', date: '2026-08-01', on: 0.6, rest: 0.8 });
    expect(caughtUp([p('2026-08-01', 0.78, 0.8)], '2026-05-01')!.state).toBe('level');
  });
  it('says nothing without a crop standing or a picture after the work', () => {
    expect(caughtUp([p('2026-06-01', 0.1, 0.2)], '2026-05-01')).toBeNull();
    expect(caughtUp([p('2026-04-01', 0.6, 0.8)], '2026-05-01')).toBeNull();
    expect(caughtUp([p('2026-08-01', NaN, 0.8)], '2026-05-01')).toBeNull();
    expect(caughtUp([p('2026-08-01', 0.6, 0.8)], '')).toBeNull();
  });
});

describe('kept with the field', () => {
  const pr = { name: 'a', savedAt: '', source: 'sample', boundary: [[0, 0], [1, 0], [1, 1]], sections: [], ratio: 1.2, balance: 'field', slopeMode: 'best', fixE: 0, fixN: 0, units: 'us', stakeSpacing: 30 } as SavedProject;
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
  it('comes back from a save, and a bad one is dropped', () => {
    const st = store(), t = { ...DEFAULT_TOPSOIL, depth: 0.25, product: 'Compost', rates: [0, 0, 0, 1, 2], done: '2026-05-01' };
    saveProject({ ...pr, topsoil: t }, st);
    expect(listProjects(st)[0].topsoil).toEqual(t);
    const plan = { kind: 'plane' as const, strips: 3, stripAxis: 'ew' as const };
    saveProject({ ...pr, plan }, st);
    expect(listProjects(st)[0].plan).toEqual(plan); // a gentler design chosen here is still there when the field is opened again
    saveProject({ ...pr, plan: { ...plan, strips: 99 } }, st);
    expect(listProjects(st)[0].plan).toBeUndefined();
    expect(validTopsoil({ ...t, depth: -1 })).toBeUndefined();
    expect(validTopsoil({ ...t, rates: [1] })).toBeUndefined();
    expect(validTopsoil({ ...t, done: 'x' })!.done).toBe('');
    expect(validTopsoil(undefined)).toBeUndefined();
    expect(DEFAULT_TOPSOIL.rates.every((r) => r === 0)).toBe(true); // the app never suggests a dose
  });
});
