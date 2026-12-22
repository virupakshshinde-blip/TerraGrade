import { describe, expect, it } from 'vitest';
import { applyPreset, changeUnit, DEFAULT_PAY, payback, payMissing, payText, validPay, type PaySettings } from '../src/core/payback';
import { validProject } from '../src/core/project';
import { ACRE } from '../src/core/units';

const corn: PaySettings = { ...DEFAULT_PAY, crops: [{ name: 'Corn', yieldNow: 180, gainPct: 10, price: 4, share: 100 }], years: 20, rate: 0 };
const area = 40 * ACRE; // 40 ac

describe('payback', () => {
  it('works out the yearly gain, payback and money by year', () => {
    const p = payback(corn, area, { grading: 14400, tile: 99999 }); // tile not ticked
    expect(p.cost).toBe(14400);
    expect(p.cropGain).toBeCloseTo(40 * 18 * 4, 6); // 2880 a year
    expect(p.years).toBeCloseTo(5, 6);
    expect(p.npv).toBeCloseTo(2880 * 20 - 14400, 6);
    expect(p.cash).toHaveLength(21);
    expect(p.cash[0]).toBe(-14400);
    expect(p.cash[5]).toBeCloseTo(0, 6);
    expect(p.breakEven).toBeCloseTo(0.25, 6);
  });
  it('agrees with a year-by-year discounted sum, and break-even really gives a present value of zero', () => {
    const s = { ...corn, rate: 7, upkeep: 5, waterHours: 2, waterCost: 3 };
    const p = payback(s, area, { grading: 14400, tile: 0 });
    let npv = -14400; for (let y = 1; y <= 20; y++) npv += p.yearly / 1.07 ** y;
    expect(p.npv).toBeCloseTo(npv, 4);
    expect(p.yearsWithInterest).toBeGreaterThan(p.years);
    const even = payback({ ...s, crops: [{ ...s.crops[0], gainPct: 10 * p.breakEven }] }, area, { grading: 14400, tile: 0 });
    expect(even.npv).toBeCloseTo(0, 4);
    expect(even.yearsWithInterest).toBeCloseTo(20, 4);
  });
  it('counts subsidy, both costs, a quote and crops grown on part of the field', () => {
    const s = { ...corn, useTile: true, otherCost: 1000, helpPct: 50, crops: [{ ...corn.crops[0], share: 50 }, { name: 'Soybean', yieldNow: 50, gainPct: 4, price: 10, share: 50 }] };
    const p = payback(s, area, { grading: 5000, tile: 4000 });
    expect(p.cost).toBe(5000);
    expect(p.cropGain).toBeCloseTo(40 * (18 * 4 * 0.5 + 2 * 10 * 0.5), 6);
  });
  it('says so when it never pays back', () => {
    const p = payback({ ...corn, upkeep: 200 }, area, { grading: 14400, tile: 0 });
    expect(p.years).toBe(Infinity);
    expect(p.yearsWithInterest).toBe(Infinity);
    expect(payText({ ...corn, upkeep: 200 }, p, '$')).toContain('does not pay off');
    // pays back in time, but the interest is more than the yearly gain
    expect(payback({ ...corn, rate: 50 }, area, { grading: 14400, tile: 0 }).yearsWithInterest).toBe(Infinity);
  });
  it('waits for the numbers it needs', () => {
    const at = (s: PaySettings, grading = 14400) => payMissing(s, payback(s, area, { grading, tile: 0 }));
    expect(at(corn)).toBe('');
    expect(at(corn, 0)).toMatch(/cost/);
    expect(at(applyPreset(corn, 'laser'))).toMatch(/yield now and the price/);
    expect(at({ ...corn, crops: [{ ...corn.crops[0], gainPct: 0 }] })).toMatch(/extra yield/);
    expect(at({ ...corn, crops: [{ ...corn.crops[0], gainPct: 0 }], waterHours: 5, waterCost: 2 })).toBe('');
    expect(payText(DEFAULT_PAY, payback(DEFAULT_PAY, area, { grading: 1, tile: 0 }), '$')).toBe('');
  });
  it('fills an example without inventing yields or prices, and keeps what was typed', () => {
    const s = applyPreset({ ...corn, yieldUnit: 'q/ac' }, 'laser');
    expect(s.crops.map((c) => [c.name, c.gainPct, c.yieldNow, c.price])).toEqual([['Rice', 7, 0, 0], ['Wheat', 7, 0, 0]]);
    expect(s.waterHours).toBeCloseTo(23.1, 1); // 57 h/ha
    const t = applyPreset(corn, 'tile');
    expect(t.crops[0]).toMatchObject({ yieldNow: 180, price: 4, gainPct: 10, share: 50 });
    expect([t.useGrading, t.useTile]).toEqual([false, true]);
  });
  it('gives the same answer after a change of unit', () => {
    const s: PaySettings = { ...corn, yieldUnit: 'q/ac', crops: [{ name: 'Rice', yieldNow: 26, gainPct: 7, price: 2400, share: 100 }], waterHours: 23, waterCost: 60, upkeep: 100 };
    const a = payback(s, area, { grading: 1e5, tile: 0 }), b = payback(changeUnit(s, 't/ha'), area, { grading: 1e5, tile: 0 });
    expect(b.yearly / a.yearly).toBeCloseTo(1, 2);
    expect(changeUnit(s, 't/ha').crops[0].yieldNow).toBeCloseTo(6.425, 2);
    expect(changeUnit(corn, 'q/ac').crops[0].yieldNow).toBe(180); // bushels are left as typed
  });
  it('keeps good settings with a saved field and drops damaged ones', () => {
    const pr = { name: 'A', savedAt: '', source: 'live', boundary: [[75, 29], [75.01, 29], [75.01, 29.01]], sections: [], ratio: 1.2, balance: 'field', slopeMode: 'best', fixE: 0, fixN: 0, units: 'us', stakeSpacing: 30 };
    expect(validProject({ ...pr, pay: corn })!.pay).toEqual(corn);
    expect(validProject(pr)!.pay).toBeUndefined();
    for (const bad of [{ ...corn, years: 0 }, { ...corn, rate: -1 }, { ...corn, yieldUnit: 'toString' }, { ...corn, crops: [] }, { ...corn, crops: [{ ...corn.crops[0], price: 'x' }] }]) expect(validPay(bad)).toBeUndefined();
  });
});
