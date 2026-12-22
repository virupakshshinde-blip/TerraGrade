import { describe, expect, it } from 'vitest';
import { C_NONE, C_OK, C_POOR, C_WEAK, greenness, greenStats, greenToGrid, innerMask, ndvi, recovery, versus, weakClasses, weakPatches } from '../src/core/cropHealth';
import { surfaceBand } from '../src/core/flood';
import type { Grid } from '../src/core/grid';

const grid = (w: number, h: number, cell = 10): Grid => ({ w, h, cell, x0: 500000, yTop: 3300000, z: new Float32Array(w * h).fill(100) });
const full = (g: Grid) => new Uint8Array(g.w * g.h).fill(1);

describe('greenness', () => {
  it('is the usual ratio, and safe on empty pixels', () => {
    expect(ndvi(0.05, 0.45)).toBeCloseTo(0.8, 9);
    expect(ndvi(0, 0)).toBeNaN();
    expect(ndvi(-0.01, 0.3)).toBe(1); // haze correction can push red just under zero
  });
  it('takes the 1000 offset off only when the picture still has it', () => {
    const item = (applied: boolean) => ({ properties: { 'earthsearch:boa_offset_applied': applied }, assets: { red: { href: 'r', 'raster:bands': [{ scale: 0.0001, offset: -0.1 }] } } });
    expect(surfaceBand(item(true), 'red')!.offset).toBe(0);
    expect(surfaceBand(item(false), 'red')!.offset).toBe(-0.1);
    expect(surfaceBand(item(true), 'nir')).toBeUndefined();
  });
  it('hides cloud, shadow, snow and empty pixels', () => {
    const b = { url: '', scale: 0.0001, offset: 0 };
    const v = greenness([4, 5, 3, 8, 9, 10, 11, 0, 4], [500, 500, 500, 500, 500, 500, 500, 500, 0], Array(9).fill(4500), { red: b, nir: b });
    expect(Array.from(v).map((x) => (Number.isNaN(x) ? null : +x.toFixed(2)))).toEqual([0.8, 0.8, null, null, null, null, null, null, null]);
  });
  it('puts picture pixels on the right field cells', () => {
    const g = grid(4, 4, 10);
    const win = { w: 6, h: 6, x0: 499990, yTop: 3300010, cell: 10, ndvi: Float32Array.from({ length: 36 }, (_, k) => k) };
    const v = greenToGrid(g, win, (x, y) => [x, y]);
    expect([v[0], v[3], v[12]]).toEqual([7, 10, 25]);
  });
});

describe('field edge', () => {
  it('drops the outer 10 m', () => {
    const g = grid(20, 10), { mask, trimmed } = innerMask(g, full(g));
    expect(trimmed).toBe(true);
    expect(mask.reduce((a, b) => a + b, 0)).toBe(18 * 8);
    expect([mask[0], mask[21]]).toEqual([0, 1]);
  });
  it('keeps a strip field whole', () => {
    const g = grid(30, 2), m = full(g);
    expect(innerMask(g, m)).toEqual({ mask: m, trimmed: false });
  });
});

describe('weak patches', () => {
  const g = grid(20, 20), mask = full(g);
  const v = new Float32Array(400).fill(0.8);
  for (let j = 2; j < 5; j++) for (let i = 2; i < 6; i++) v[j * 20 + i] = 0.4; // 12 cells, very weak
  for (let i = 10; i < 14; i++) v[15 * 20 + i] = 0.6; // 4 cells, weak
  v[19 * 20 + 19] = 0.3; // one pixel: noise
  v[0] = NaN;
  const s = greenStats(v, mask), cls = weakClasses(v, mask, s)!;
  it('marks ground against the field\'s own good part', () => {
    expect(s.good).toBeCloseTo(0.8, 5);
    expect([cls[0], cls[1], cls[2 * 20 + 2], cls[15 * 20 + 10]]).toEqual([C_NONE, C_OK, C_POOR, C_WEAK]);
  });
  it('lists patches by size with what they share, and drops single pixels', () => {
    const low = new Uint8Array(400); for (let j = 2; j < 5; j++) for (let i = 2; i < 6; i++) low[j * 20 + i] = 1;
    const fine = new Uint8Array(400).fill(C_OK);
    const p = weakPatches(g, { v, cls, all: [cls, cls, fine], low });
    expect(p.map((q) => q.area)).toEqual([1200, 400]);
    expect(p[0]).toMatchObject({ low: 1, poorShare: 1, weakOn: 2, seenOn: 3 });
    expect(p[0].cut).toBeNaN();
    expect(p[1].low).toBe(0);
    expect(p[0].at[0]).toBeGreaterThan(g.x0 + 20); expect(p[0].at[0]).toBeLessThan(g.x0 + 60);
  });
  it('says nothing about a bare field', () => {
    const bare = new Float32Array(400).fill(0.18); bare[5] = 0.1;
    expect(weakClasses(bare, mask, greenStats(bare, mask))).toBeNull();
  });
  it('compares marked ground with the rest, if there is enough of both', () => {
    const on = new Uint8Array(400); for (let j = 2; j < 5; j++) for (let i = 2; i < 6; i++) on[j * 20 + i] = 1;
    const r = versus(g, v, mask, on)!;
    expect(r.on).toBeCloseTo(0.4, 5); expect(r.rest).toBeCloseTo(0.8, 5);
    expect(versus(g, v, mask, new Uint8Array(400))).toBeNull();
  });
});

describe('recovery after a flood', () => {
  // Moonak, Punjab, 2023: middle greenness of 20 m squares seen under water, and of the rest
  const moonak = [{ date: '2023-08-02', on: 0.07, rest: 0.4 }, { date: '2023-08-12', on: 0.24, rest: 0.4 }, { date: '2023-08-25', on: 0.58, rest: 0.57 }, { date: '2023-09-11', on: 0.85, rest: 0.66 }];
  it('sees the crop come back, and when', () => {
    expect(recovery(moonak, '2023-07-31')).toMatchObject({ state: 'back', backOn: '2023-08-25', days: 42 });
  });
  it('does not call damage too early', () => {
    expect(recovery(moonak.slice(0, 2), '2023-07-31')).toMatchObject({ state: 'early', days: 12 });
  });
  it('calls it behind once the crop has had time', () => {
    expect(recovery([{ date: '2023-09-05', on: 0.3, rest: 0.7 }], '2023-07-31')).toMatchObject({ state: 'behind', days: 36 });
  });
  it('counts a relapse from the last time it caught up', () => {
    expect(recovery([{ date: '2023-08-10', on: 0.6, rest: 0.6 }, { date: '2023-08-20', on: 0.3, rest: 0.6 }, { date: '2023-09-10', on: 0.6, rest: 0.6 }], '2023-07-31')!.backOn).toBe('2023-09-10');
  });
  it('ignores pictures from after the rest is ripe or cut', () => {
    const late = [...moonak.slice(0, 2), { date: '2023-09-11', on: 0.4, rest: 0.75 }, { date: '2023-10-14', on: 0.76, rest: 0.24 }];
    expect(recovery(late, '2023-07-31')).toMatchObject({ state: 'behind', date: '2023-09-11' });
  });
  it('waits for a crop to compare with, and for a picture after the flood', () => {
    expect(recovery([{ date: '2023-10-30', on: 0.15, rest: 0.18 }], '2023-07-31')!.state).toBe('bare');
    expect(recovery(moonak, '2023-12-01')).toBeNull();
  });
});
