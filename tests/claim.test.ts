import { describe, expect, it, vi } from 'vitest';
import { bestPosition, Claim, ClaimPhoto, clock, daysUnder, lastWins, localStamp, metresOff, newClaim, photoProblem, readExif, steps, waterDates } from '../src/core/claim';
import type { Pt } from '../src/core/grid';

const ring: Pt[] = [[75.86, 29.8], [75.864, 29.8], [75.864, 29.803], [75.86, 29.803]];
const now = new Date('2026-08-12T10:00');
const claim = (p: Partial<Claim> = {}): Claim => ({ ...newClaim('North field', ring, 'a', now), since: '2026-08-11T06:30', ...p });
const photo = (p: Partial<ClaimPhoto> = {}): ClaimPhoto => ({ id: 'p', kind: 'crop', jpeg: new Uint8Array(), w: 1, h: 1, lat: 29.801, lon: 75.862, acc: null, placeFrom: 'photo', at: '2026-08-11T09:00', timeFrom: 'photo', ...p });

/** A tiny JPEG with an EXIF block holding a place and a time, in either byte order. */
function jpegWithExif(le: boolean, opt: { zeros?: boolean; noGps?: boolean } = {}): ArrayBuffer {
  const b = new ArrayBuffer(400), d = new DataView(b), t = 12;
  d.setUint16(0, 0xffd8); d.setUint16(2, 0xffe1); d.setUint16(4, 360); d.setUint32(6, 0x45786966);
  d.setUint16(t, le ? 0x4949 : 0x4d4d); d.setUint16(t + 2, 42, le); d.setUint32(t + 4, 8, le);
  const entry = (o: number, tag: number, type: number, n: number, v: number | string) => {
    d.setUint16(t + o, tag, le); d.setUint16(t + o + 2, type, le); d.setUint32(t + o + 4, n, le);
    if (typeof v === 'string') d.setUint8(t + o + 8, v.charCodeAt(0)); else d.setUint32(t + o + 8, v, le);
  };
  d.setUint16(t + 8, opt.noGps ? 1 : 2, le); entry(10, 0x8769, 4, 1, 40); if (!opt.noGps) entry(22, 0x8825, 4, 1, 60);
  d.setUint16(t + 40, 1, le); entry(42, 0x9003, 2, 20, 200);
  [...'2026:08:11 09:05:33'].forEach((c, k) => d.setUint8(t + 200 + k, c.charCodeAt(0)));
  d.setUint16(t + 60, 4, le);
  entry(62, 1, 2, 2, 'S'); entry(74, 2, 5, 3, 240); entry(86, 3, 2, 2, 'E'); entry(98, 4, 5, 3, 270);
  const rat = (o: number, v: [number, number][]) => v.forEach(([a, c], k) => { d.setUint32(t + o + 8 * k, opt.zeros ? 0 : a, le); d.setUint32(t + o + 8 * k + 4, c, le); });
  rat(240, [[29, 1], [48, 1], [3600, 100]]); rat(270, [[75, 1], [51, 1], [4500, 100]]);
  return b;
}

describe('72-hour clock', () => {
  it('counts down from when the water came in', () => {
    const c = clock('2026-08-11T06:30', now)!;
    expect(localStamp(c.deadline)).toBe('2026-08-14T06:30');
    expect(c.hoursLeft).toBeCloseTo(44.5, 6);
    expect(c.state).toBe('ok');
  });
  it('knows soon, late, future and not given', () => {
    expect(clock('2026-08-09T20:00', now)!.state).toBe('soon');
    expect(clock('2026-08-09T10:00', now)!.state).toBe('late');
    expect(clock('2026-08-13T10:00', now)!.state).toBe('future');
    expect(clock('', now)).toBeNull();
  });
  it('counts days under water', () => {
    expect(daysUnder(claim(), now)).toBeCloseTo(27.5 / 24, 6);
    expect(daysUnder(claim({ until: '2026-08-19' }), new Date('2026-08-25T10:00'))).toBeCloseTo(8.73, 2);
    expect(daysUnder(claim({ until: '2026-08-01' }), now)).toBeNaN();
  });
});

describe('photo place and time', () => {
  it('reads them from the camera file, in both byte orders', () => {
    for (const le of [true, false]) {
      const e = readExif(jpegWithExif(le));
      expect(e.lat).toBeCloseTo(-29.81, 6); expect(e.lon).toBeCloseTo(75.8625, 6);
      expect(e.at).toBe('2026-08-11T09:05');
    }
  });
  it('treats blanked or missing places as not known', () => {
    expect(readExif(jpegWithExif(true, { zeros: true }))).toMatchObject({ lat: null, lon: null, at: '2026-08-11T09:05' });
    expect(readExif(jpegWithExif(true, { noGps: true })).lat).toBeNull();
  });
  it('survives other files and cut-off ones', () => {
    const none = { lat: null, lon: null, at: '' };
    expect(readExif(new ArrayBuffer(0))).toEqual(none);
    expect(readExif(new TextEncoder().encode('\x89PNG and more').buffer as ArrayBuffer)).toEqual(none);
    for (let n = 4; n < 330; n += 7) expect(() => readExif(jpegWithExif(true).slice(0, n))).not.toThrow();
  });
  it('measures how far from the field', () => {
    expect(metresOff(75.862, 29.801, ring)).toBe(0);
    expect(metresOff(75.862, 29.804, ring)).toBeCloseTo(110.6, 0);
    expect(metresOff(75.865, 29.801, ring)).toBeCloseTo(96.6, 0);
  });
  it('says what is wrong with a photo', () => {
    expect(photoProblem(photo(), claim())).toBe('');
    expect(photoProblem(photo({ lat: null, lon: null }), claim())).toMatch(/No place/);
    expect(photoProblem(photo({ lat: 29.9 }), claim())).toMatch(/10\.7 km from the field/);
    expect(photoProblem(photo({ at: '2026-08-10T09:00' }), claim())).toMatch(/before the water/);
    expect(photoProblem(photo({ at: '' }), claim())).toMatch(/No time/);
  });
});

describe("the phone's own place", () => {
  /** A phone that answers with these accuracies, one a second; a negative number is an error code. */
  const phone = (acc: number[]) => {
    const cleared: number[] = [];
    let on = true;
    return { cleared, geo: {
      watchPosition: (ok: PositionCallback, no?: PositionErrorCallback | null) => {
        acc.forEach((a, k) => setTimeout(() => { if (on) a < 0 ? no?.({ code: -a } as GeolocationPositionError) : ok({ coords: { accuracy: a } } as GeolocationPosition); }, 1000 * (k + 1)));
        return 7;
      },
      clearWatch: (id: number) => { on = false; cleared.push(id); },
    } };
  };
  const run = async (acc: number[]) => {
    vi.useFakeTimers();
    try { const p = phone(acc), r = bestPosition(p.geo); await vi.advanceTimersByTimeAsync(25000); return { acc: (await r)?.coords.accuracy ?? null, cleared: p.cleared }; } finally { vi.useRealTimers(); }
  };
  it('waits past the first rough answer for a good one', async () => expect(await run([2500, 900, 40, 8, 5])).toEqual({ acc: 8, cleared: [7] }));
  it('takes the best it got when time runs out', async () => expect(await run([2500, 60, 90])).toEqual({ acc: 60, cleared: [7] }));
  it('gives up at once when refused, but not on a passing failure', async () => {
    expect((await run([-1, 5])).acc).toBeNull();
    expect((await run([-2, 5])).acc).toBe(5);
    expect(await bestPosition(undefined)).toBeNull();
  });
  it('does not count a photo whose place is only a rough guess', () => {
    expect(photoProblem(photo({ acc: 1800, placeFrom: 'phone' }), claim())).toMatch(/about 1800 m/);
    expect(photoProblem(photo({ acc: 30, placeFrom: 'phone' }), claim())).toBe('');
  });
});

describe('saving a claim', () => {
  it('skips versions overtaken while busy and always ends on the newest', async () => {
    const wrote: string[] = [], save = lastWins<{ id: string; t: string }>(async (v) => { await new Promise((r) => setTimeout(r, 5)); wrote.push(v.id + v.t); }, () => {});
    for (const t of ['G', 'Gu', 'Gur', 'Gurp']) save.put({ id: 'a', t });
    save.put({ id: 'b', t: '1' });
    await vi.waitFor(() => expect(wrote).toEqual(['aG', 'aGurp', 'b1']));
    save.put({ id: 'a', t: 'x' }); save.put({ id: 'a', t: 'y' }); save.drop('a'); // deleted: must not come back
    await new Promise((r) => setTimeout(r, 30));
    expect(wrote).toEqual(['aG', 'aGurp', 'b1', 'ax']);
  });
  it('says so when a write fails, and carries on', async () => {
    let bad = 0; const ok: string[] = [];
    const save = lastWins<{ id: string }>(async (v) => { if (v.id === 'x') throw new Error('full'); ok.push(v.id); }, () => bad++);
    save.put({ id: 'x' }); save.put({ id: 'y' });
    await vi.waitFor(() => expect([bad, ok]).toEqual([1, ['y']]));
  });
});

describe('what is still needed', () => {
  const left = (c: Claim) => steps(c).filter((s) => !s.done).map((s) => s.id);
  it('starts with everything and ends with nothing', () => {
    expect(left(newClaim('f', ring, 'a', now))).toEqual(['since', 'crop', 'wide', 'who', 'reported']);
    expect(left(claim({ photos: [photo(), photo({ kind: 'wide' })], farmer: 'A', survey: '12/3', policy: '9', reported: true }))).toEqual([]);
  });
  it('does not accept a photo with no place', () => {
    expect(left(claim({ photos: [photo({ lat: null, lon: null })] }))).toContain('crop');
  });
  it('wants the letter when people caused the flood', () => {
    expect(left(claim({ cause: 'manmade' }))).toContain('letter');
    expect(left(claim({ cause: 'manmade', photos: [photo({ kind: 'letter', lat: null, at: '' })] }))).not.toContain('letter');
  });
});

it('keeps only clear satellite dates during the flood', () => {
  const r = (date: string, clear: number, water: number) => ({ date, clear, water });
  const w = waterDates([r('2026-08-20', 1, 0.02), r('2026-08-15', 0.9, 0.6), r('2026-08-13', 0.2, 1), r('2026-08-05', 1, 0.9), r('2026-08-30', 1, 0.5)], '2026-08-11T06:30', '2026-08-25');
  expect(w.wet.map((q) => q.date)).toEqual(['2026-08-15']);
  expect(w.dry.map((q) => q.date)).toEqual(['2026-08-20']);
});
