import { describe, expect, it } from 'vitest';
import type { Grid, Pt } from '../src/core/grid';
import { autoSets, calibrateSoak, highSide, inletCells, inletLine, limitHours, onGrid, runSets, runWater, simGrid, stripsOf, soilToGroup, type RunInput } from '../src/core/waterRun';

const MM_H = 1 / 1000 / 3600;
/** A strip or block of cells with the ground given by a function, water let in along the west side. */
function field(w: number, h: number, cell: number, z: (i: number, j: number) => number, o: Partial<RunInput> = {}): RunInput {
  const g = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) g[j * w + i] = z(i, j);
  return { z: g, w, h, cell, act: new Uint8Array(w * h).fill(1), inlet: Array.from({ length: h }, (_, j) => j * w), q: 0.05, soakMmH: 3.8, n: 0.1, open: false, targetM: 0, limitH: 24, ...o };
}
const bumps = (i: number, j: number) => 0.06 * Math.sin(i / 2.2) * Math.cos(j / 2.7);

describe('water run model', () => {
  it('accounts for every litre, with bunds and with an open low end', () => {
    for (const open of [false, true]) {
      const r = runWater(field(30, 10, 4, (i, j) => -i * 0.008 + bumps(i, j) / 3, { open, targetM: 0.05 }));
      expect(r.pumpS).not.toBeNull();
      expect(r.usedM3).toBeCloseTo(0.05 * r.pumpS!, 3);
      expect(Math.abs(r.usedM3 - r.soakedM3 - r.storedM3 - r.runoffM3)).toBeLessThan(0.002 * r.usedM3);
      if (open) expect(r.runoffM3).toBeGreaterThan(1); else expect(r.runoffM3).toBe(0);
    }
  });

  it('crosses an even slope at the speed Manning gives', () => {
    const slope = 0.002, n = 0.1, unit = 0.002; // m²/s per metre of width
    const r = runWater(field(50, 3, 4, (i) => -i * 4 * slope, { q: unit * 12, soakMmH: 0, n }));
    const depth = Math.pow((unit * n) / Math.sqrt(slope), 0.6), seconds = (0.95 * 200 * depth) / unit;
    expect(Math.abs(r.reachS! / seconds - 1)).toBeLessThan(0.1);
  });

  it('stops where the soil drinks all the water that comes in', () => {
    // 2 L/s soaking at 20 mm/h can keep 360 m² wet, out of 1,200
    const r = runWater(field(100, 3, 2, (i) => -i * 0.004, { q: 0.002, soakMmH: 20 }));
    expect(r.pumpS).toBeNull();
    expect(r.why).toBe('soak');
    expect(Math.abs((r.wetShare * 1200) / (0.002 / (20 * MM_H)) - 1)).toBeLessThan(0.15);
  });

  it('takes longer over uneven ground than over level ground', () => {
    const flat = runWater(field(30, 30, 4, () => 0)), rough = runWater(field(30, 30, 4, bumps));
    expect(rough.reachS!).toBeGreaterThan(1.5 * flat.reachS!);
  });

  it('shuts the pump off before the water arrives when what is on the field can finish the job', () => {
    const r = runWater(field(50, 5, 4, (i) => -i * 0.006, { q: 0.04 }));
    expect(r.pumpS!).toBeLessThan(0.97 * r.reachS!);
    expect(r.wetShare).toBeGreaterThanOrEqual(0.95);
  });

  it('keeps pumping until the wanted depth is on', () => {
    const r = runWater(field(20, 10, 4, () => 0, { targetM: 0.06 }));
    expect(r.pumpS! / ((0.06 * 20 * 10 * 16) / 0.05)).toBeCloseTo(1, 1);
    expect(r.evenness).toBeGreaterThan(0.8);
  });

  it('says when the wanted depth cannot be put on in the time', () => {
    const r = runWater(field(20, 10, 4, () => 0, { targetM: 0.5, limitH: 2 }));
    expect([r.pumpS, r.why]).toEqual([null, 'depth']);
  });

  it('marks ground that stays dry', () => {
    const r = runWater(field(20, 10, 4, (i) => (i >= 14 && i < 18 ? 3 : 0)));
    expect(r.pumpS).toBeNull();
    expect(Number.isNaN(r.arrival[5 * 20 + 15])).toBe(true);
    expect(r.arrival[5 * 20 + 2]).toBeGreaterThan(0);
    expect(r.bundM).toBeGreaterThan(0.5);
    expect(r.why).toBe('bund'); // no bund holds that, so the run is called off there
  });

  it('finds the soak-in rate from one timed watering', () => {
    const inp = field(30, 10, 4, (i, j) => -i * 0.004 + bumps(i, j) / 4, { q: 0.02, soakMmH: 9 });
    const hours = runWater(inp).reachS! / 3600;
    const c = calibrateSoak({ ...inp, soakMmH: 1 }, hours);
    expect(c.state).toBe('ok');
    expect(Math.abs(c.mmH / 9 - 1)).toBeLessThan(0.1);
    expect(calibrateSoak(inp, hours / 20).state).toBe('too-quick');
  });

  it('waters strip after strip, with a bund between them', () => {
    const inp = field(30, 24, 4, (i) => -i * 0.006), strips = Int16Array.from({ length: 30 * 24 }, (_, k) => Math.floor(k / 30 / 8));
    const all = runSets(inp, strips, 3), one = runWater(field(30, 8, 4, (i) => -i * 0.006));
    expect(all.pumpS! / (3 * one.pumpS!)).toBeCloseTo(1, 2);
    expect(all.usedM3).toBeCloseTo(0.05 * all.pumpS!, 2);
    expect(all.dryStrips).toBe(0);
    expect(all.wetShare).toBeGreaterThanOrEqual(0.95);
    // the second strip starts when the pump leaves the first
    expect(Math.min(...all.arrival.slice(8 * 30, 16 * 30).filter((v) => v === v))).toBeGreaterThan(one.pumpS!);
    expect(all.curve.every((p, n, a) => !n || p.t >= a[n - 1].t)).toBe(true);
    expect(all.curve[all.curve.length - 1].share).toBeCloseTo(all.wetShare, 2);
  });

  it('gives no pump hours when one strip is never covered', () => {
    const inp = field(20, 16, 4, (i, j) => (j < 8 && i > 12 ? 3 : 0)), strips = Int16Array.from({ length: 320 }, (_, k) => (k < 160 ? 0 : 1));
    const r = runSets(inp, strips, 2);
    expect([r.pumpS, r.dryStrips]).toEqual([null, 1]);
  });

  it('looks longer when the flow is small for the field, up to three days', () => {
    expect(limitHours(1e4, 0.05, 0.1)).toBe(24);
    expect(limitHours(4e5, 0.05, 0.126)).toBe(72);
  });
});

describe('water run setup', () => {
  const g: Grid = { w: 503, h: 210, cell: 1, x0: 1000, yTop: 5000, z: new Float32Array(503 * 210).fill(10) };
  const mask = new Uint8Array(g.w * g.h);
  for (let j = 5; j < 208; j++) for (let i = 2; i < 503; i++) mask[j * g.w + i] = 1;

  it('covers the whole field in at most 80 cells a side and ignores ground outside it', () => {
    g.z[0] = 500; // a tree outside the field
    const s = simGrid(g, mask, null);
    expect(Math.max(s.w, s.h)).toBeLessThanOrEqual(80);
    expect(Math.abs((s.act.reduce((a, b) => a + b, 0) * s.cell ** 2) / (501 * 203) - 1)).toBeLessThan(0.03);
    expect(Math.max(...s.today.filter((v) => !Number.isNaN(v)))).toBe(10);
    expect(s.design).toBeNull();
    expect(s.index(1502.5, 4900)).toBeGreaterThanOrEqual(0);
    expect(s.index(900, 4900)).toBe(-1);
  });

  it('lets water in at a spot or along the whole side of the field nearest the tap', () => {
    const s = simGrid(g, mask, null);
    const ring: Pt[] = [[1002, 4995], [1250, 4996], [1503, 4995], [1503, 4792], [1002, 4792]]; // the north side has a slight bend
    const line = inletLine(ring, [1100, 4980]);
    expect(Math.min(...line.map((p) => p[0]))).toBe(1002);
    expect(Math.max(...line.map((p) => p[0]))).toBe(1503);
    expect(line.every((p) => p[1] > 4990)).toBe(true);
    const side = inletCells(s, [1100, 4980], ring, 'side'), spot = inletCells(s, [1100, 4980], ring, 'spot');
    expect(side.length).toBe(s.w);
    expect(spot.length).toBeGreaterThan(0);
    expect(spot.length).toBeLessThan(10);
    expect([...side, ...spot].every((k) => s.act[k])).toBe(true);
    // a canal outlet tapped just outside the field still lets water into it
    expect(inletCells(s, [990, 4900], ring, 'spot').length).toBeGreaterThan(0);
  });

  it('starts from the high side of the levelled field and cuts strips that run away from it', () => {
    const d = Float32Array.from(g.z, (_, k) => 10 - (k % g.w) * 0.001), s = simGrid(g, mask, d);
    const ring: Pt[] = [[1002, 4995], [1503, 4995], [1503, 4792], [1002, 4792]];
    const at = highSide(s, ring);
    expect(at[0]).toBeCloseTo(1002, 0);
    const inl = inletCells(s, at, ring, 'side'), st = stripsOf(s, inletLine(ring, at), 4);
    const count = [0, 0, 0, 0];
    for (let k = 0; k < st.length; k++) if (s.act[k]) count[st[k]]++;
    expect(Math.max(...count) / Math.min(...count)).toBeLessThan(1.3);
    expect(new Set(inl.map((k) => st[k])).size).toBe(4);
    expect(st[0]).toBe(st[s.w - 1]); // one row, one strip: they run east, away from the water
  });

  it('does not show the thin rim the model leaves out as dry ground', () => {
    const rim = mask.map((m, k) => (m && k % g.w < 501 ? 1 : 0)), s = simGrid(g, rim, null), v = Float32Array.from(s.act, (a) => (a ? 60 : NaN)), out = onGrid(g, s, v);
    expect(s.act.some((a) => !a)).toBe(true);
    expect(rim.every((m, k) => !m || out[k] === 60)).toBe(true);
    v[s.w * 10 + 10] = NaN; // truly dry ground inside stays dry
    expect(onGrid(g, s, v).some((q, k) => rim[k] === 1 && Number.isNaN(q))).toBe(true);
  });

  it('suggests more strips when the flow is small for the field', () => {
    expect(autoSets(4e4, 0.126, 3.8)).toBe(1);
    expect(autoSets(55e4, 0.126, 3.8)).toBe(12);
  });

  it('starts from the soil group of the texture', () => {
    expect([soilToGroup('Loamy sand'), soilToGroup('Silt loam'), soilToGroup('Sandy clay loam'), soilToGroup('Clay'), soilToGroup('')]).toEqual(['A', 'B', 'C', 'D', null]);
  });
});
