import { describe, expect, it } from 'vitest';
import {
  clusters, shareTiles, thinOut, cropLook, DEFAULT_SETTINGS, fieldPixels, freeFrom, hoursToFit, jobHours, loadBook, mergeReadings, newBooking, planRoute, type Reading, readingOf, roadKm,
  type RouteInput, routeCsv, saveBook, strawOf,
} from '../src/core/harvest';

/** "MM-DD:greenness[:straw]" in hundredths, as read from real pictures of 2026. */
const look = (s: string, y = 2026): Reading[] => s.split(' ').map((q) => { const [d, v, w] = q.split(':'); return { date: `${y}-${d}`, v: +v / 100, straw: w === undefined ? null : +w / 100, clear: 1 }; });

describe('is the ground bare', () => {
  // wheat square 5,5 at Moonak: pale from 5 April, straw until 26 April, bare by 1 May
  const wheat = look('03-16:80 03-29:31 04-05:20:16 04-06:21:17 04-13:20:15 04-18:18:14 04-21:15:11 04-23:14:13 04-25:11:12 04-26:13:13 05-01:14:-1 05-03:11:3 05-06:8:1');
  it('ripe wheat is not called bare, though it is no longer green', () => {
    const l = cropLook(wheat.filter((r) => r.date <= '2026-04-26'));
    expect(l).toMatchObject({ state: 'straw', last: '2026-03-29', first: '2026-04-05', seen: '2026-04-26' });
  });
  it('one bare date needs a second look, two settle it', () => {
    expect(cropLook(wheat.filter((r) => r.date <= '2026-05-01')).state).toBe('check');
    expect(cropLook(wheat)).toMatchObject({ state: 'bare', last: '2026-04-26', first: '2026-05-01' });
  });
  it('stays bare when a damp day lifts the straw index again', () => {
    expect(cropLook([...wheat, ...look('05-11:10:10')])).toMatchObject({ state: 'bare', first: '2026-05-01' });
  });
  it('standing, turning, and a hazy day in a green crop', () => {
    expect(cropLook(look('09-01:82 09-10:85 09-20:80')).state).toBe('standing');
    expect(cropLook(look('09-10:90 10-10:60 10-20:45')).state).toBe('turning');
    expect(cropLook(look('09-01:82 09-10:85 09-15:45')).state).toBe('standing');
    expect(cropLook(look('09-01:82 09-10:25:20 09-15:85')).state).toBe('standing');
  });
  it('says when the next crop is already up', () => {
    const rice = look('10-20:52 11-04:19:12 11-07:18:9 11-09:9:5 11-11:11:4 11-17:13:3 11-29:33');
    expect(cropLook(rice)).toMatchObject({ state: 'again', first: '2026-11-29' });
    expect(cropLook(look('11-09:15:5 11-11:14:4 11-17:13:3 11-29:20:4')).state).toBe('bare'); // no crop seen at all
    expect(cropLook(look('10-20:60 11-09:26:5 11-11:25:4 11-17:27:3 11-29:31'))).toMatchObject({ state: 'bare' }); // a few weeds
    expect(cropLook([]).state).toBe('unseen');
  });
});

describe('reading a field', () => {
  it('leaves out the edge, unless the field is too narrow', () => {
    const sq = (w: number, h: number): [number, number][] => [[0, 0], [w, 0], [w, h], [0, h]];
    expect(fieldPixels(sq(100, 100), 0, 100, 10, 10, 10)).toHaveLength(64);
    expect(fieldPixels(sq(100, 20), 0, 100, 10, 10, 10)).toHaveLength(20);
  });
  it('takes the middle value, and nothing when mostly cloud', () => {
    const v = Float32Array.from([0.2, 0.3, 0.9, NaN]);
    expect(readingOf('2026-10-01', v, [0, 1, 2, 3])).toMatchObject({ v: expect.closeTo(0.3), clear: 0.75 });
    expect(readingOf('2026-10-01', Float32Array.from([NaN, NaN, 0.5]), [0, 1, 2])).toBeNull();
  });
  it('straw index, with the offset some pictures still carry', () => {
    const g = Float32Array.from([0.2]);
    expect(strawOf(g, [3000], [2400], [0])).toBeCloseTo(600 / 5400);
    expect(strawOf(g, [4000], [3400], [0], -1000)).toBeCloseTo(600 / 5400);
    expect(strawOf(Float32Array.from([NaN]), [1], [1], [0])).toBeNull();
  });
  it('reads neighbours together and far fields apart', () => {
    expect(clusters([[0, 0, 100, 100], [500, 0, 600, 100], [9000, 0, 9100, 100]])).toEqual([[0, 1], [2]]);
  });
  it('reads fields on a tile border from one tile', () => {
    // Moonak lies on the border of 43REP and 43RFP/43RDP: both sides can be read from the western one
    const ids = shareTiles([[75.97, 29.82], [75.99, 29.82], [76.01, 29.82], [76.03, 29.82], [77.5, 29.82]]).map((t) => t.id);
    expect(new Set(ids.slice(0, 4)).size).toBe(1);
    expect(ids[4]).not.toBe(ids[0]);
  });
  it('reads every new picture and only the clearest old ones', () => {
    const pics = Array.from({ length: 60 }, (_, k) => ({ date: new Date(Date.UTC(2026, 8, 1 + k * 2)).toISOString().slice(0, 10), cloud: (k * 7) % 50 }));
    const t = thinOut(pics, pics[59].date);
    expect(t.filter((p) => p.date >= '2026-11-28')).toHaveLength(16);
    expect(t.length).toBe(16 + 18);
  });
  it('joins old and new looks, one a date', () => {
    const m = mergeReadings(look('09-01:80 10-01:70'), look('10-01:72 10-05:60'), '2026-09-15');
    expect(m.map((r) => r.date)).toEqual(['2026-10-01', '2026-10-05']);
    expect(m[0].v).toBeCloseTo(0.72);
  });
});

describe('when a field is free and how long it takes', () => {
  const b = newBooking([[0, 0], [1, 0], [1, 1]]), none = { seen: '2026-11-10', last: '', first: '' };
  it('bare ground seen, the farmer\'s word, or a guess', () => {
    const bare = { ...none, state: 'bare' as const, first: '2026-11-05' };
    expect(freeFrom(b, bare, 21, '2026-11-12')).toEqual({ date: '2026-11-05', how: 'seen' });
    expect(freeFrom({ ...b, free: '2026-11-20' }, bare, 21, '2026-11-12')).toEqual({ date: '2026-11-20', how: 'user' });
    expect(freeFrom({ ...b, free: '2026-11-01' }, { ...none, state: 'standing' }, 21, '2026-11-12')).toEqual({ date: '2026-11-01', how: 'user' });
    expect(freeFrom(b, { ...none, state: 'straw', first: '2026-11-01' }, 21, '2026-11-12')).toEqual({ date: '2026-11-22', how: 'guess' });
    expect(freeFrom(b, { ...none, state: 'straw', first: '2026-10-01' }, 21, '2026-11-12')).toEqual({ date: '2026-11-13', how: 'guess' });
    expect(freeFrom(b, { ...none, state: 'standing' }, 21, '2026-11-12').how).toBe('none');
  });
  it('hours from the cut, the size, or typed', () => {
    expect(jobHours(b, 2e4, 600, 120, 5)).toEqual({ hours: 5, how: 'cut' });
    expect(jobHours(b, 2e4, undefined, 120, 5)).toEqual({ hours: 10, how: 'area' });
    expect(jobHours({ ...b, hours: 3 }, 2e4, 600, 120, 5)).toEqual({ hours: 3, how: 'user' });
  });
});

describe('the route', () => {
  const at = (km: number): [number, number] => [75 + km / (111.195 * 1.3), 0]; // on the equator, `km` by road
  const job = (name: string, km: number, o: Partial<RouteInput['jobs'][0]> = {}) => ({ name, at: at(km), hours: 8, free: '2026-11-01', by: '', ...o });
  const q = (jobs: RouteInput['jobs'], o: Partial<RouteInput> = {}): RouteInput => ({ jobs, start: '2026-11-10', dayHours: 8, kmh: 20, base: at(0), ...o });
  const order = (r: ReturnType<typeof planRoute>) => r.stops.map((s) => s.name).join('');

  it('road distance', () => expect(roadKm(at(0), at(10))).toBeCloseTo(10, 1));
  it('goes along the road, not back and forth', () => {
    const r = planRoute(q([job('c', 30), job('a', 10), job('d', 40), job('b', 20)]));
    expect(order(r)).toBe('abcd');
    expect(r.km).toBeCloseTo(40, 0);
  });
  it('a job that fills the day ends that day, and hours spill into the next', () => {
    const r = planRoute(q([job('a', 0), job('b', 0, { hours: 12 })]));
    expect(r.stops.map((s) => [s.from, s.to])).toEqual(order(r) === 'ab' ? [['2026-11-10', '2026-11-10'], ['2026-11-11', '2026-11-12']] : [['2026-11-10', '2026-11-11'], ['2026-11-11', '2026-11-12']]);
    expect(r.end).toBe('2026-11-12');
  });
  it('works elsewhere while a near field still has its crop', () => {
    const r = planRoute(q([job('a', 1, { free: '2026-11-12' }), job('b', 30)]));
    expect(order(r)).toBe('ba');
    expect(r.stops[1].from >= '2026-11-12').toBe(true);
  });
  it('does not wait about for a field when others are free, even if the end date is the same', () => {
    const r = planRoute(q([job('a', 1, { free: '2026-11-12' }), job('b', 2), job('c', 5, { free: '2026-11-25' })]));
    expect(order(r)).toBe('bac');
    expect(r.stops[0].from).toBe('2026-11-10');
  });
  it('a finish-by date beats the shorter road', () => {
    const r = planRoute(q([job('a', 1), job('b', 2), job('c', 30, { by: '2026-11-11' })]));
    expect(r.late).toBe(0);
    expect(r.stops.findIndex((s) => s.name === 'c')).toBeLessThan(2);
  });
  it('counts late fields, and the longer day that would fit them', () => {
    const input = q([job('a', 0, { by: '2026-11-11' }), job('b', 0, { by: '2026-11-11' }), job('c', 0, { by: '2026-11-11' })]), r = planRoute(input);
    expect(r.late).toBe(1);
    expect(r.stops.find((s) => s.late)!.late).toBe(1);
    expect(hoursToFit(input)).toBe(12);
    expect(hoursToFit(q([job('a', 0, { hours: 100, by: '2026-11-10' })]))).toBeNull();
  });
  it('is as good as trying every order, on small random cases', () => {
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const perms = (a: number[]): number[][] => (a.length < 2 ? [a] : a.flatMap((x, k) => perms([...a.slice(0, k), ...a.slice(k + 1)]).map((p) => [x, ...p])));
    let same = 0;
    for (let c = 0; c < 20; c++) {
      const jobs = Array.from({ length: 6 }, (_, k) => job(String(k), rnd() * 40, { hours: 2 + rnd() * 10, free: `2026-11-${10 + Math.floor(rnd() * 6)}`, by: `2026-11-${13 + Math.floor(rnd() * 8)}` }));
      const input = q(jobs), r = planRoute(input), t0 = Date.parse('2026-11-10') / 864e5;
      const late = Math.min(...perms([0, 1, 2, 3, 4, 5]).map((o) => {
        let t = 0, n = 0;
        o.forEach((j, k) => { t = Math.max(t + roadKm(k ? jobs[o[k - 1]].at : at(0), jobs[j].at) / 20, (Date.parse(jobs[j].free) / 864e5 - t0) * 8) + jobs[j].hours; if (t > (Date.parse(jobs[j].by) / 864e5 - t0 + 1) * 8 + 1e-6) n++; });
        return n;
      }));
      expect(r.late).toBeGreaterThanOrEqual(late);
      if (r.late === late) same++;
    }
    expect(same).toBeGreaterThanOrEqual(19);
  });
  it('fifty fields in well under a second or two', () => {
    const t = performance.now();
    expect(planRoute(q(Array.from({ length: 50 }, (_, k) => job(String(k), (k * 37) % 50)))).stops).toHaveLength(50);
    expect(performance.now() - t).toBeLessThan(3000);
  });
  it('nothing booked', () => expect(planRoute(q([]))).toMatchObject({ stops: [], end: '', late: 0 }));
  it('exports the order, with names that cannot run as formulas', () => {
    const r = planRoute(q([job('=x', 3)]));
    expect(routeCsv(r, [])).toBe("Stop,Field,From,To,Machine hours,Road km,Days late,Latitude,Longitude\n1,'=x,2026-11-10,2026-11-11,8,3,0,,\n");
  });
});

describe('bookings on the device', () => {
  const store = (v: string | null) => { let s = v; return { getItem: () => s, setItem: (_: string, x: string) => { s = x; } }; };
  it('come back as saved', () => {
    const st = store(null), b = { settings: { ...DEFAULT_SETTINGS, by: '2026-11-25', base: [75.9, 29.8] as [number, number] }, jobs: { A: { ...newBooking([[0, 0], [1, 0], [1, 1]]), hours: 4, looks: look('10-01:80 11-01:20:12') } } };
    saveBook(b, st);
    expect(loadBook(st)).toEqual(b);
  });
  it('damaged storage falls back', () => {
    expect(loadBook(store('{oops'))).toEqual({ settings: DEFAULT_SETTINGS, jobs: {} });
    const b = loadBook(store('{"settings":{"dayHours":-3,"by":"soon","base":["x",1]},"jobs":{"A":{"hours":"9","looks":[{"date":"2026-01-01","v":null}]},"B":null}}'));
    expect(b.settings).toEqual(DEFAULT_SETTINGS);
    expect(b.jobs.A).toMatchObject({ hours: null, looks: [] });
    expect(b.jobs.B).toBeUndefined();
  });
});
