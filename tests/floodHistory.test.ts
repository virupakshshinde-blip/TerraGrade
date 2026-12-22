import { describe, expect, it } from 'vitest';
import { DRY, WATER, CLOUD, NODATA, Scene } from '../src/core/flood';
import { dropHaze, dryFor, fieldWeights, historyCsv, HistPic, historyWindow, listHistory, pack, readHistoryPic, regularSeason, summarise, unpack } from '../src/core/floodHistory';
import { span } from '../src/ui/FloodHistory';
import type { Grid, Pt } from '../src/core/grid';

const N = 20;
const field = { px: Uint32Array.from({ length: N }, (_, k) => k), wt: new Float32Array(N).fill(1) };
/** A picture with the first `wet` pixels under water and the last `cloud` hidden. */
const pic = (date: string, wet = 0, cloud = 0, sat = 'A'): HistPic => ({
  id: `S2${sat}_${date}`, scene: { id: `S2${sat}_${date}`, date, time: `${date}T05:00:00Z` } as Scene,
  cls: pack(Uint8Array.from({ length: N }, (_, k) => (k >= N - cloud ? CLOUD : k < wet ? WATER : DRY))),
});
const opt = { minShare: 0.1, skipSeason: false };

describe('flood history: reading', () => {
  it('packs four classes in a byte and back', () => {
    const c = Uint8Array.from([NODATA, DRY, WATER, CLOUD, WATER, DRY]);
    expect(pack(c)).toHaveLength(2);
    expect([...unpack(pack(c), 6)]).toEqual([...c]);
  });
  it('uses one window on the 20 m picture grid for every date', () => {
    const w = historyWindow([[75.862, 29.812], [75.898, 29.812], [75.862, 29.848], [75.898, 29.848]], [75.88, 29.83]);
    expect(w.tile.id).toBe('43REP');
    expect(w.epsg).toBe(32643);
    expect(w.x0 % 20).toBe(0); expect(w.yTop % 20).toBe(0);
    expect(w.w).toBeGreaterThan(170); expect(w.w).toBeLessThan(190);
    expect(() => historyWindow([[75, 29], [76, 30]], [75.5, 29.5])).toThrow(/8 km/);
  });
  it('weights picture pixels by how much of the field they hold', () => {
    const g: Grid = { w: 4, h: 2, cell: 10, x0: 1000, yTop: 2000, z: new Float32Array(8) };
    const win = { key: '', tile: {} as never, epsg: 32643, x0: 1000, yTop: 2000, w: 2, h: 1 };
    const r = fieldWeights(g, Uint8Array.from([1, 1, 1, 0, 1, 1, 0, 0]), win, (x, y) => [x, y] as Pt);
    expect([...r.px]).toEqual([0, 1]); expect([...r.wt]).toEqual([4, 1]);
  });
  it('does not take winter fog or wet crops for water', () => {
    // values from Ludhiana: rice field 11 Jul 2020, fog 7 Jan 2023, crop on wet soil
    const cls = Uint8Array.from([WATER, WATER, WATER, DRY]), b = { url: '', scale: 1e-4, offset: 0 };
    dropHaze(cls, [1005, 4828, 1052, 900], [1088, 5504, 2316, 3000], b, b);
    expect([...cls]).toEqual([WATER, CLOUD, DRY, DRY]);
  });
  it('passes over pictures whose files are not in the public copy', async () => {
    const win = historyWindow([[75.87, 29.82], [75.88, 29.83]], [75.875, 29.825]);
    const href = 's3://sentinel-s2-l2a/x.jp2';
    const item = { id: 'x', properties: { datetime: '2022-11-03T05:00:00Z', 'proj:epsg': 32643 }, assets: { scl: { href }, green: { href }, swir16: { href } } };
    const r = await readHistoryPic('a/x/', win, [75.875, 29.825], async () => ({ ok: true, status: 200, text: async () => '', json: async () => item }));
    expect(r).toEqual({ id: 'x', scene: null, cls: null });
  });
  it('lists every month newest first and drops dates outside the range', async () => {
    const f = async (url: string) => {
      const p = decodeURIComponent(/prefix=([^&]+)/.exec(url)![1]), [y, m] = p.split('/').slice(-3).map(Number);
      const x = [5, 25].map((d) => `<Prefix>${p}S2A_43REP_${y}${String(m).padStart(2, '0')}${String(d).padStart(2, '0')}_0_L2A/</Prefix>`).join('');
      return { ok: true, status: 200, text: async () => x, json: async () => ({}) };
    };
    const win = historyWindow([[75.87, 29.82], [75.88, 29.83]], [75.875, 29.825]);
    const l = await listHistory(win, '2017-01-01', '2018-02-10', f);
    expect(l).toHaveLength(27);
    expect(l[0]).toContain('20180205'); expect(l[26]).toContain('20170105');
  });
});

describe('flood history: how often and how long', () => {
  it('joins flooded pictures into one flood and bounds how long it lasted', () => {
    const s = summarise([pic('2023-07-01'), pic('2023-07-11', 10), pic('2023-07-16', 0, 20), pic('2023-07-21', 14), pic('2023-07-31'), pic('2024-07-01')], field, opt);
    expect(s.events).toHaveLength(1);
    expect(s.events[0]).toMatchObject({ first: '2023-07-11', last: '2023-07-21', minDays: 11, maxDays: 29, worstDate: '2023-07-21', pictures: 2 });
    expect(s.events[0].worst).toBeCloseTo(0.7);
    expect(s.cloudy).toBe(1);
    expect([s.yearsFlooded, s.years.length]).toEqual([1, 2]);
    expect(s.floodedShare).toBeCloseTo(2 / 5);
  });
  it('a dry picture between splits floods; the threshold decides what counts', () => {
    const p = [pic('2023-07-01'), pic('2023-07-06', 3), pic('2023-07-11'), pic('2023-07-16', 12), pic('2023-07-21')];
    expect(summarise(p, field, opt).events.map((e) => [e.minDays, e.maxDays])).toEqual([[1, 9], [1, 9]]);
    expect(summarise(p, field, { ...opt, minShare: 0.25 }).events).toHaveLength(1);
  });
  it('does not claim a length it could not see', () => {
    // dry picture 60 days before, next flooded picture 50 days on, and no picture after
    const s = summarise([pic('2023-05-01'), pic('2023-07-01', 10), pic('2023-08-20', 10)], field, opt);
    expect(s.events.map((e) => [e.minDays, e.maxDays])).toEqual([[1, null], [1, null]]);
    expect(s.typical).toEqual({ min: 1, max: null });
    expect(s.longestGap).toEqual({ from: '2023-05-01', to: '2023-07-01', days: 61 });
  });
  it('a flood that starts before a blind spell keeps an open end', () => {
    const s = summarise([pic('2023-07-01'), pic('2023-07-06', 10), pic('2023-09-10')], field, opt);
    expect(s.events[0].maxDays).toBeNull();
  });
  it('leaves rivers and ponds out', () => {
    const dates = Array.from({ length: 12 }, (_, k) => `2023-${String(k + 1).padStart(2, '0')}-05`);
    const s = summarise(dates.map((d, k) => pic(d, k === 6 ? 12 : 4)), field, opt);
    expect(s.permShare).toBeCloseTo(0.2);
    expect(s.events).toHaveLength(1);
    expect(s.events[0].worst).toBeCloseTo(0.5); // 8 of the 16 land pixels
  });
  it('keeps the clearer of two pictures on one date and skips passes that missed the field', () => {
    const missed: HistPic = { id: 'm', scene: null, cls: null };
    const s = summarise([pic('2023-07-01', 0, 15), pic('2023-07-01', 10, 0, 'B'), missed], field, opt);
    expect(s.days.map((d) => d.id)).toEqual(['S2B_2023-07-01']);
    expect(s.cloudy).toBe(0);
  });
  it('spots water that returns at the same weeks and can leave it out', () => {
    const p: HistPic[] = [];
    for (let y = 2018; y <= 2023; y++) p.push(pic(`${y}-06-05`), pic(`${y}-07-05`, 12), pic(`${y}-07-20`, 12), pic(`${y}-08-05`), pic(`${y}-09-05`, y === 2022 ? 9 : 0));
    const s = summarise(p, field, opt);
    expect(s.season).toEqual({ from: '07-01', to: '07-31', years: 6, ofYears: 6 });
    expect(s.yearsFlooded).toBe(6);
    const t = summarise(p, field, { ...opt, skipSeason: true });
    expect(t.events.map((e) => e.first)).toEqual(['2022-09-05']);
    expect(t.yearsFlooded).toBe(1);
    expect(t.days.filter((d) => d.regular)).toHaveLength(12);
    expect(historyCsv(t).split('\n')[2]).toBe('2018-07-05,100.0,60.0,left out (yearly water season),S2A_2018-07-05');
    expect(regularSeason(p.slice(0, 10).map((x) => ({ date: x.scene!.date, flooded: true })))).toBeNull(); // two years is no pattern
  });
  it('widens the yearly season to weeks that are sometimes wet', () => {
    const d: { date: string; flooded: boolean }[] = [];
    for (let y = 2017; y <= 2026; y++) d.push({ date: `${y}-06-20`, flooded: y % 4 === 0 }, { date: `${y}-07-05`, flooded: true }, { date: `${y}-07-25`, flooded: y === 2023 });
    expect(regularSeason(d)).toMatchObject({ from: '06-16', to: '07-15', years: 10, ofYears: 10 });
  });
  it('finds a dry picture to compare with', () => {
    const s = summarise([pic('2023-05-01'), pic('2023-06-20'), pic('2023-07-06', 10), pic('2023-08-10')], field, opt);
    expect(dryFor(s.days, '2023-07-06')?.date).toBe('2023-06-20');
    expect(dryFor(s.days, '2023-04-01')?.date).toBe('2023-05-01');
  });
  it('handles a field with no clear picture', () => {
    const s = summarise([pic('2023-07-01', 0, 20)], field, opt);
    expect(s.days).toHaveLength(0); expect(s.typical).toBeNull(); expect(Number.isNaN(s.floodedShare)).toBe(true);
  });
  it('words the length plainly', () => {
    expect([span(1, 9), span(5, null), span(1, 1)]).toEqual(['1 to 9 days', '5 days or more', '1 day']);
  });
});
