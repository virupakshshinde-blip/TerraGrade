import { describe, expect, it } from 'vitest';
import { BM, dropLevelJob, levelCsv, LevelJob, levelPoints, levelSurface, listLevelJobs, measured, parseReading, putLevelJob, Reading, reduceBook, skipPoint, surfaceMisfit, undoStep, suspects, validLevelJob } from '../src/core/levelSurvey';
import { Pt, polygonMask, sample } from '../src/core/grid';
import { parseSurveyCsv } from '../src/core/survey';

const X = 500000, Y = 3300000;
const rect: Pt[] = [[X, Y], [X + 100, Y], [X + 100, Y + 60], [X, Y + 60]];
const rot = (p: Pt[], deg: number): Pt[] => { const a = (deg * Math.PI) / 180; return p.map(([x, y]) => [X + (x - X) * Math.cos(a) - (y - Y) * Math.sin(a), Y + (x - X) * Math.sin(a) + (y - Y) * Math.cos(a)]); };
const job = (book: Reading[]): LevelJob => ({ v: 1, id: 'a', name: 'North field', zone: 43, boundary: rect, spacing: 20, bm: 100, feet: false, book, skipped: [], updatedAt: '2026-12-22T00:00:00Z' });

describe('level survey grid', () => {
  it('starts half a spacing in from the edges and walks the rows back and forth', () => {
    const p = levelPoints(rect, 20);
    expect(p.length).toBe(15);
    expect(p.slice(0, 6).map((q) => q.id)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'B5']);
    expect([p[0].x - X, p[0].y - Y].map((v) => +v.toFixed(6))).toEqual([10, 10]);
    for (let k = 1; k < p.length; k++) expect(Math.hypot(p[k].x - p[k - 1].x, p[k].y - p[k - 1].y)).toBeCloseTo(20, 6);
  });
  it('follows the longest side of a turned field, either way round', () => {
    for (const b of [rot(rect, 27), [...rot(rect, 27)].reverse()]) {
      const p = levelPoints(b, 20);
      expect(p.length).toBe(15);
      expect(Math.abs(Math.atan2(p[1].y - p[0].y, p[1].x - p[0].x) * 180 / Math.PI + 360) % 180).toBeCloseTo(27, 4);
    }
  });
  it('refuses a spacing that gives far too many points', () => { expect(() => levelPoints(rect, 1)).toThrow(/wider spacing/); });
});

describe('staff readings', () => {
  it('takes metres, millimetres and feet', () => {
    expect(parseReading('1.425', false)).toBe(1.425);
    expect(parseReading('1425', false)).toBe(1.425);
    expect(parseReading('1,425', false)).toBe(1.425);
    expect(parseReading('0850', false)).toBe(0.85);
    expect(parseReading('5', true)).toBeCloseTo(1.524, 9);
  });
  it('refuses nonsense', () => { for (const t of ['', 'abc', '-1', '12.5', '1.2.3', '1e2']) expect(parseReading(t, false)).toBeNull(); });
});

describe('level book', () => {
  it('reduces a textbook run by height of instrument', () => {
    const r = reduceBook([{ at: BM, kind: 'BS', r: 1.5 }, { at: 'A1', kind: 'IS', r: 1.2 }, { at: 'TP1', kind: 'FS', r: 0.9 }, { at: 'TP1', kind: 'BS', r: 1.8 }, { at: 'A2', kind: 'IS', r: 1.4 }], 100);
    expect(r.heights.get('A1')).toBeCloseTo(100.3, 9);
    expect(r.heights.get('A2')).toBeCloseTo(101.0, 9); // 100.6 + 1.8 - 1.4
    expect(r.setups).toBe(2);
    expect(r.misclosure).toBeNull();
    expect(r.heights.has('TP1')).toBe(false);
  });
  it('asks for the right next step', () => {
    expect(reduceBook([], 100).need).toBe(BM);
    const moved = reduceBook([{ at: BM, kind: 'BS', r: 1 }, { at: 'TP1', kind: 'FS', r: 1 }], 100);
    expect([moved.hi, moved.need]).toEqual([null, 'TP1']);
  });
  it('shares the closing error over the moves, none on the first position', () => {
    // true: everything at 100. A 4 mm error creeps in at each of two moves.
    const r = reduceBook([
      { at: BM, kind: 'BS', r: 1 }, { at: 'A1', kind: 'IS', r: 1 }, { at: 'TP1', kind: 'FS', r: 1 },
      { at: 'TP1', kind: 'BS', r: 1.004 }, { at: 'A2', kind: 'IS', r: 1 }, { at: 'TP2', kind: 'FS', r: 1 },
      { at: 'TP2', kind: 'BS', r: 1.004 }, { at: 'A3', kind: 'IS', r: 1 }, { at: BM, kind: 'FS', r: 1 }], 100);
    expect(r.misclosure).toBeCloseTo(0.008, 9);
    expect(r.adjusted).toBe(true);
    for (const id of ['A1', 'A2', 'A3']) expect(r.heights.get(id)).toBeCloseTo(100, 9);
    expect(r.allow).toBeCloseTo(0.005 * Math.sqrt(3), 9);
  });
  it('does not spread a big mistake over good readings', () => {
    const r = reduceBook([{ at: BM, kind: 'BS', r: 1 }, { at: 'TP1', kind: 'FS', r: 1 }, { at: 'TP1', kind: 'BS', r: 1.5 }, { at: 'A1', kind: 'IS', r: 1 }, { at: BM, kind: 'FS', r: 1 }], 100);
    expect(r.misclosure).toBeCloseTo(0.5, 9);
    expect(r.adjusted).toBe(false);
    expect(r.heights.get('A1')).toBeCloseTo(100.5, 9);
  });
  it('leaves heights alone when the check is from the only position', () => {
    const r = reduceBook([{ at: BM, kind: 'BS', r: 1 }, { at: 'A1', kind: 'IS', r: 1.1 }, { at: BM, kind: 'IS', r: 0.99 }], 100);
    expect(r.misclosure).toBeCloseTo(0.01, 9);
    expect(r.adjusted).toBe(false);
    expect(r.heights.get('A1')).toBeCloseTo(99.9, 9);
    expect(r.hi).not.toBeNull();
  });
  it('a fresh start on the benchmark does not inherit the last loop\'s error', () => {
    const r = reduceBook([
      { at: BM, kind: 'BS', r: 1 }, { at: 'TP1', kind: 'FS', r: 1 }, { at: 'TP1', kind: 'BS', r: 1.05 }, { at: BM, kind: 'FS', r: 1 },
      { at: BM, kind: 'BS', r: 1 }, { at: 'A1', kind: 'IS', r: 1 }], 100);
    expect(r.heights.get('A1')).toBeCloseTo(100, 9);
    expect(r.sinceCheck).toBe(1);
  });
  it('a second reading of a point replaces the first', () => {
    expect(reduceBook([{ at: BM, kind: 'BS', r: 1 }, { at: 'A1', kind: 'IS', r: 3 }, { at: 'A1', kind: 'IS', r: 1.3 }], 100).heights.get('A1')).toBeCloseTo(99.7, 9);
  });
});

describe('surface from the readings', () => {
  const truth = (x: number, y: number) => 100 + 0.004 * (x - X) - 0.002 * (y - Y) + 0.12 * Math.sin((x - X) / 25) * Math.cos((y - Y) / 20);
  const pts = levelPoints(rot(rect, 15), 10).map((p) => ({ ...p, z: truth(p.x, p.y) }));
  const b = rot(rect, 15);
  it('goes through the readings and covers the whole field to its corners', () => {
    const g = levelSurface(pts, b, 10);
    expect(surfaceMisfit(g, pts)).toBeLessThan(0.01);
    const m = polygonMask({ ...g, z: new Float32Array(g.z.length) }, b);
    let missing = 0, worst = 0;
    for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) {
      const k = j * g.w + i; if (!m[k]) continue;
      if (Number.isNaN(g.z[k])) missing++; else worst = Math.max(worst, Math.abs(g.z[k] - truth(g.x0 + (i + 0.5) * g.cell, g.yTop - (j + 0.5) * g.cell)));
    }
    expect(missing).toBe(0);
    expect(worst).toBeLessThan(0.06);
  });
  it('gives a perfect plane back exactly, edges included', () => {
    const flat = pts.map((p) => ({ ...p, z: 50 + 0.01 * (p.x - X) + 0.003 * (p.y - Y) }));
    const g = levelSurface(flat, b, 10);
    const [cx, cy] = b[1];
    expect(sample(g, cx - 1, cy + 1)).toBeCloseTo(50 + 0.01 * (cx - 1 - X) + 0.003 * (cy + 1 - Y), 3);
  });
  it('bridges one skipped point but leaves ground far from any reading empty', () => {
    const g = levelSurface(pts.filter((p) => p.id !== 'C4'), b, 10), q = pts.find((p) => p.id === 'C4')!;
    expect(Math.abs(sample(g, q.x, q.y) - q.z)).toBeLessThan(0.05);
    const west = levelSurface(pts.filter((p) => p.col < 4), b, 10), far = pts.find((p) => p.col === 9)!;
    expect(sample(west, far.x, far.y)).toBeNaN();
  });
  it('flags a misread staff and nothing else', () => {
    expect(suspects(pts)).toEqual([]);
    expect(suspects(pts.map((p) => (p.id === 'C4' ? { ...p, z: p.z + 1 } : p))).map((s) => s.id)).toEqual(['C4']);
  });
  it('needs a few points', () => { expect(() => levelSurface(pts.slice(0, 2), b, 10)).toThrow(/at least 4/); });
});

describe('level book storage and export', () => {
  const j = job([{ at: BM, kind: 'BS', r: 1.5 }, { at: 'A1', kind: 'IS', r: 1.2 }, { at: 'A2', kind: 'IS', r: 1.3 }]);
  it('the CSV reads back in as a survey', () => {
    const csv = levelCsv(j, levelPoints(rect, 20), (x, y) => [75 + (x - X) / 1e5, 29 + (y - Y) / 1e5]);
    const s = parseSurveyCsv(csv);
    expect(s.geographic).toBe(true);
    expect(s.points.map((p) => p.z)).toEqual([100.3, 100.2]);
  });
  it('keeps, replaces and drops jobs, and ignores junk', () => {
    const m = new Map<string, string>(), st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
    putLevelJob(j, st); putLevelJob({ ...j, name: 'New name' }, st); putLevelJob({ ...j, id: 'b' }, st);
    expect(listLevelJobs(st).map((q) => q.id).sort()).toEqual(['a', 'b']);
    dropLevelJob('b', st);
    expect(listLevelJobs(st).map((q) => q.name)).toEqual(['New name']);
    m.set('tg.level.jobs', '{bad'); expect(listLevelJobs(st)).toEqual([]);
    expect(validLevelJob({ ...j, boundary: [[1, 2]] })).toBeNull();
    expect(validLevelJob({ ...j, book: [{ at: 'A1', kind: 'XX', r: 1 }] })).toBeNull();
  });
  it('measured points keep their grid place', () => { expect(measured(levelPoints(rect, 20), new Map([['A2', 5]]))[0]).toMatchObject({ id: 'A2', row: 0, col: 1, z: 5 }); });
});

describe('in the field', () => {
  it('a row on the field edge is left out, whichever way the field lies', () => {
    const b: Pt[] = [[X, Y], [X + 100, Y], [X + 100, Y + 50], [X, Y + 50]]; // third row of a 20 m grid would be on the far edge
    for (const deg of [0, 7, 27, 63, 120]) expect(levelPoints(rot(b, deg), 20).length).toBe(10);
  });
  it('takes four figures as millimetres, even below 100', () => {
    expect(parseReading('0085', false)).toBe(0.085);
    expect(parseReading('85', false)).toBeNull();
  });
  it('Undo after a skip brings the point back and keeps the last reading', () => {
    const start = job([{ at: BM, kind: 'BS', r: 1 }, { at: 'A1', kind: 'IS', r: 1.2 }]);
    const s = skipPoint(start, 'A2');
    expect(undoStep(s)).toMatchObject({ skipped: [], book: start.book });
    const read = { ...s, book: [...s.book, { at: 'A3', kind: 'IS' as const, r: 1.1 }] };
    const back = undoStep(read);
    expect(back).toMatchObject({ skipped: ['A2'], book: start.book });
    expect(undoStep(back).skipped).toEqual([]);
    expect(undoStep(undoStep(back)).book).toEqual(start.book.slice(0, 1));
    expect(undoStep(validLevelJob(JSON.parse(JSON.stringify(s)))!).book).toEqual(start.book); // kept through a closed page
  });
  it('can start again from the benchmark when the level was knocked before a last reading', () => {
    const r = reduceBook([
      { at: BM, kind: 'BS', r: 1.5 }, { at: 'A1', kind: 'IS', r: 1.2 },
      { at: BM, kind: 'BS', r: 1.7 }, { at: 'A2', kind: 'IS', r: 1.2 }, { at: BM, kind: 'IS', r: 1.7 }], 100);
    expect(r.heights.get('A1')).toBeCloseTo(100.3, 9);
    expect(r.heights.get('A2')).toBeCloseTo(100.5, 9);
    expect([r.setups, +r.misclosure!.toFixed(9)]).toEqual([2, 0]);
  });
  it('and when the turning point was lost', () => {
    const r = reduceBook([{ at: BM, kind: 'BS', r: 1 }, { at: 'TP1', kind: 'FS', r: 1 }, { at: BM, kind: 'BS', r: 2 }, { at: 'A1', kind: 'IS', r: 1 }], 100);
    expect(r.heights.get('A1')).toBeCloseTo(101, 9);
    expect(r.need).toBeNull();
  });
  it('a whole survey with four level positions gives the true ground back', () => {
    // staff read to the millimetre, from a level set up afresh every 12 points
    const ground = (x: number, y: number) => 100 + 0.003 * (x - X) - 0.004 * (y - Y) + 0.05 * Math.sin((x - X) / 15);
    const pts = levelPoints(rect, 10), book: Reading[] = [], mm = (v: number) => Math.round(v * 1000) / 1000;
    let hi = 101.4321, tpZ = 100;
    book.push({ at: BM, kind: 'BS', r: mm(hi - 100) });
    pts.forEach((p, k) => {
      if (k && k % 15 === 0) {
        tpZ = ground(p.x, p.y) + 0.03;
        const at = `TP${k / 15}`;
        book.push({ at, kind: 'FS', r: mm(hi - tpZ) });
        hi = tpZ + 1.35 + 0.0123 * k;
        book.push({ at, kind: 'BS', r: mm(hi - tpZ) });
      }
      book.push({ at: p.id, kind: 'IS', r: mm(hi - ground(p.x, p.y)) });
    });
    book.push({ at: BM, kind: 'IS', r: mm(hi - 100) });
    const r = reduceBook(book, 100);
    expect([pts.length, r.setups, r.heights.size]).toEqual([60, 4, 60]);
    expect(Math.abs(r.misclosure!)).toBeLessThan(0.004);
    for (const p of pts) expect(Math.abs(r.heights.get(p.id)! - ground(p.x, p.y))).toBeLessThan(0.004);
  });
});
