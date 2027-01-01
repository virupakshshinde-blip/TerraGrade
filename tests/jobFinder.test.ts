import { existsSync, readFileSync } from 'node:fs';
import { writeArrayBuffer } from 'geotiff';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ftwOutline, ftwOutlines, type GetTile, type LonLat } from '../src/core/fieldOutline';
import { polygonArea, type Grid, type Pt } from '../src/core/grid';
import { lonLatToUtm, utmToLonLat } from '../src/core/utm';
import type { LidarInfo } from '../src/core/lidarDate';
import { units } from '../src/core/units';
import { areaHeights, bandOf, boxFrom, findJobs, type Job, jobsCsv, jobsGeoJson, levelNeed, lidarCountry, listJobs, MAX_SIDE, sizeOf } from '../src/core/jobFinder';

// two real tiles of Fields of The World 2025 near Osceola, Arkansas (CC BY 4.0)
const osceola: GetTile = async (z, x, y) => {
  const u = new URL(`./fixtures/ftw-${z}-${x}-${y}.pbf`, import.meta.url);
  return existsSync(u) ? new Uint8Array(readFileSync(u)) : undefined;
};
const BOX: [number, number, number, number] = [-90.04, 35.668, -89.99, 35.69]; // west, south, east, north
const utm = (r: LonLat[]) => r.map(([x, y]) => lonLatToUtm(x, y, 15));
const area = (r: LonLat[]) => polygonArea(utm(r));

/** Ground over a UTM box, height from a formula. */
const ground = (x0: number, y0: number, x1: number, y1: number, cell: number, f: (x: number, y: number) => number): Grid => {
  const w = Math.round((x1 - x0) / cell), h = Math.round((y1 - y0) / cell), yTop = y0 + h * cell;
  return { w, h, cell, x0, yTop, z: Float32Array.from({ length: w * h }, (_, k) => f(x0 + ((k % w) + 0.5) * cell, yTop - (Math.floor(k / w) + 0.5) * cell)) };
};

describe('every outline in a box', () => {
  it('gives the same outline as a tap on the field, also where a map tile cuts it in two', async () => {
    const all = (await ftwOutlines(BOX, osceola)).fields;
    expect(all.length).toBeGreaterThan(5);
    for (const [lon, lat] of [[-90.03307, 35.67949], [-89.99995, 35.6813]]) {
      const tap = (await ftwOutline(lon, lat, osceola))!;
      expect(all.filter((f) => f.score === tap.score && Math.abs(area(f.ring) / area(tap.ring) - 1) < 0.02).length).toBe(1);
    }
  });
  it('leaves out the fields that run past the box, and counts them', async () => {
    const { fields, edge } = await ftwOutlines(BOX, osceola);
    expect(edge).toBeGreaterThan(0);
    for (const f of fields) for (const [x, y] of f.ring) {
      expect(x > BOX[0] - 1e-4 && x < BOX[2] + 1e-4 && y > BOX[1] - 1e-4 && y < BOX[3] + 1e-4).toBe(true);
    }
  });
});

describe('levelling need of one field', () => {
  const ring: Pt[] = [[1000, 1000], [1400, 1000], [1400, 1400], [1000, 1400]];
  it('is nothing on an even slope', () => {
    const n = levelNeed(ground(900, 900, 1500, 1500, 10, (x, y) => 50 + 0.002 * x - 0.001 * y), ring, 1.2)!;
    expect(n.cut).toBeLessThan(1);
    expect(n.fall).toBeCloseTo(Math.hypot(0.002, 0.001), 5);
    expect(n.area).toBe(160000);
  });
  it('is the known dirt of waves of a known height', () => {
    // waves of height A over whole periods: the cut to the middle plane is A/pi on average
    const A = 0.15;
    const n = levelNeed(ground(900, 900, 1500, 1500, 5, (x) => 50 + A * Math.cos((2 * Math.PI * (x - 1000)) / 100)), ring, 1)!;
    expect(n.cut / n.area / (A / Math.PI)).toBeCloseTo(1, 1);
    expect(n.maxCut).toBeCloseTo(A, 1);
  });
  it('leaves out the edge strip, where ditches, roads and a rough outline would look like dirt to move', () => {
    const ditch = (x: number, y: number) => (Math.min(x - 1000, 1400 - x, y - 1000, 1400 - y) < 10 ? 48.5 : 50);
    const n = levelNeed(ground(900, 900, 1500, 1500, 10, ditch), ring, 1.2)!;
    expect(n.cut).toBeLessThan(1);
    expect(n.area).toBe(160000); // the field is still its full size
  });
  it('gives no answer when heights are missing under much of the field', () => {
    expect(levelNeed(ground(900, 900, 1500, 1500, 10, (x) => (x > 1250 ? NaN : 50)), ring, 1.2)).toBeNull();
    expect(levelNeed(ground(0, 0, 500, 500, 10, () => 50), ring, 1.2)).toBeNull();
  });
});

describe('bands', () => {
  const yd3ac = 0.764554858 / 0.40468564224; // m³/ha in one yd³/ac
  it('follow the trial: level, touch-up, worth a visit, too much', () => {
    expect([49, 51, 99, 101, 399, 401].map((v) => bandOf(v * yd3ac))).toEqual(['level', 'touch', 'touch', 'visit', 'visit', 'heavy']);
  });
});

describe('the box', () => {
  it('is put the right way round and kept to the longest side', () => {
    const b = boxFrom([-90, 35.7], [-90.02, 35.68]);
    expect(b).toEqual([-90.02, 35.68, -90, 35.7]);
    const big = sizeOf(boxFrom([-90, 35], [-88, 36]));
    expect(big.w).toBeLessThanOrEqual(MAX_SIDE * 1.001);
    expect(big.h).toBeLessThanOrEqual(MAX_SIDE * 1.001);
    expect(boxFrom([-90, 35], [-88, 36])[0]).toBe(-90); // the first corner stays where it was tapped
    expect(boxFrom([-90, 35], [-92, 34])[2]).toBe(-90);
  });
  it('works in the US and Canada only', () => {
    expect(lidarCountry(-90, 35.7)).toBe(true);
    expect(lidarCountry(-97.1, 49.8)).toBe(true);
    expect(lidarCountry(75.9, 29.8)).toBe(false); // Moonak, India
    expect(lidarCountry(5.5, 52.3)).toBe(false); // the Netherlands: free lidar, but not read over whole areas
  });
});

const flown = (d: string): LidarInfo => ({ project: 'AR', collectStart: d, collectEnd: d, quality: 'QL 1', source: '' });
// waves that get higher to the east, so the eastern fields need more work
const bumpy = async (x0: number, y0: number, x1: number, y1: number, cell: number) => ({ grid: ground(x0, y0, x1, y1, cell, (x, y) => 70 + ((x - x0) / 4500) * 0.3 * Math.cos(x / 15) * Math.cos(y / 15)), source: '3dep' as const });

describe('heights over an area', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('asks USGS for its 1 m lidar only: at 10 m the server quietly answers with an older, coarser model', async () => {
    const asked: URLSearchParams[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      const q = new URL(u).searchParams, [w, h] = q.get('size')!.split(',').map(Number);
      asked.push(q);
      const z = Float32Array.from({ length: w * h }, (_, k) => 70 + (k % 2)); // alternate columns, so the mean is 70.5
      return new Response(await writeArrayBuffer(z, { width: w, height: h, BitsPerSample: [32], SampleFormat: [3] }) as ArrayBuffer);
    });
    const r = await areaHeights(-90, 35.7, 15)(760000, 3950000, 761000, 3951000, 10);
    expect(r.source).toBe('3dep');
    expect(asked.every((q) => JSON.parse(q.get('mosaicRule')!).where === 'LowPS<2')).toBe(true);
    const [x0, , x1] = asked[0].get('bbox')!.split(',').map(Number);
    expect((x1 - x0) / +asked[0].get('size')!.split(',')[0]).toBe(5);
    expect([r.grid.w, r.grid.h, r.grid.cell, r.grid.yTop]).toEqual([100, 100, 10, 3951000]);
    expect(r.grid.z[4321]).toBeCloseTo(70.5, 3);
  });
});

/** What USGS answers where it has no lidar: a GeoTIFF with all its tiles left out (real answer, geo keys cut off). */
const EMPTY = Uint8Array.from(atob('SUkqAAgAAAATAAABAwABAAAAAAEAAAEBAwABAAAAAAEAAAIBAwABAAAAIAAAAAMBAwABAAAAAQAAAAYBAwABAAAAAQAAABUBAwABAAAAAQAAABwBAwABAAAAAQAAAEIBAwABAAAAgAAAAEMBAwABAAAAgAAAAEQBBAAEAAAAAgEAAEUBBAAEAAAA8gAAAFMBAwABAAAAAwAAAA6DDAADAAAAkgEAAIKEDAAGAAAAqgEAAK+HAwBEAAAA2gEAALCHDAAEAAAAYgIAALGHAgAQAgAAggIAAICkAgB6AAAAEgEAAIGkAgAGAAAAjAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADxHREFMTWV0YWRhdGE+CiAgPEl0ZW0gbmFtZT0iRGF0YVR5cGUiPkdlbmVyaWM8L0l0ZW0+CiAgPEl0ZW0gbmFtZT0iU291cmNlQmFuZEluZGV4IiBzYW1wbGU9IjAiPjA8L0l0ZW0+CjwvR0RBTE1ldGFkYXRhPgoALTk5OTkAAAAAAAAAFEAAAAAAAAAUQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAICEHkEAAAAAcJlEQQAAAAAAAAAA'), (c) => c.charCodeAt(0));
describe('an area with no USGS lidar', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('is told apart from flat ground', async () => {
    const file = new Uint8Array(1170); file.set(EMPTY);
    vi.stubGlobal('fetch', async () => new Response(file));
    await expect(areaHeights(-99, 30, 14)(500000, 2698720, 501280, 2700000, 10)).rejects.toThrow(/No lidar/);
  });
});

describe('the search', () => {
  const run = (o: Partial<Parameters<typeof findJobs>[1]> = {}) => findJobs(BOX, { getTile: osceola, elevation: bumpy, lidarAt: async () => flown('2024-02-14'), ...o });
  it('works out every well drawn field wholly inside the box', async () => {
    const r = await run(), all = await ftwOutlines(BOX, osceola);
    expect(r.jobs.length).toBeGreaterThan(5);
    expect(r.jobs.length + r.left.edge + r.left.poor + r.left.noHeights).toBe(all.fields.length + all.edge);
    expect(r.jobs.every((j) => j.score >= 50 && j.flown === '2024-02-14' && j.area > 0 && j.cut > 0)).toBe(true);
    expect(new Set(r.jobs.map((j) => j.id)).size).toBe(r.jobs.length);
  });
  it('numbers the fields worth a visit first, and the ones with too much dirt last', async () => {
    const hill = async (...a: [number, number, number, number, number]) => ({ grid: (await bumpy(...a)).grid, source: '3dep' as const });
    const r = await run({ elevation: async (x0, y0, x1, y1, c) => { const e = await hill(x0, y0, x1, y1, c); e.grid.z.forEach((v, k) => { e.grid.z[k] = 70 + (v - 70) * 4; }); return e; } });
    const order = r.jobs.map((j) => j.band);
    expect(new Set(order).size).toBeGreaterThan(1);
    expect(order[0]).toBe('visit');
    expect(order.at(-1)).toBe('heavy');
    expect(r.jobs.map((j) => j.id)).toEqual(r.jobs.map((_, k) => k + 1));
  });
  it('leaves out fields without lidar under them, and says when the whole area has none', async () => {
    const half = async (...a: [number, number, number, number, number]) => { const e = await bumpy(...a); e.grid.z.forEach((_, k) => { if (k % e.grid.w < e.grid.w / 2) e.grid.z[k] = NaN; }); return e; };
    const r = await run({ elevation: half });
    expect(r.left.noHeights).toBeGreaterThan(0);
    expect(r.jobs.length).toBeGreaterThan(0);
    await expect(run({ elevation: async (...a) => { const e = await bumpy(...a); e.grid.z.fill(NaN); return e; } })).rejects.toThrow(/No lidar/);
  });
  it('still answers when the date index is down or empty, with the date unknown', async () => {
    for (const lidarAt of [async () => { throw new Error('HTTP 503'); }, async () => null]) {
      const r = await run({ lidarAt });
      expect(r.jobs.length).toBeGreaterThan(5);
      expect(r.jobs[0].flown).toBe('');
    }
  });
  it('will not run outside the lidar countries', async () => {
    await expect(findJobs([75.9, 29.8, 75.95, 29.85], { getTile: osceola, elevation: bumpy, lidarAt: async () => null })).rejects.toThrow(/US and Canada/);
  });
  it('stops when told to', async () => {
    const ac = new AbortController(); ac.abort();
    await expect(run({ signal: ac.signal })).rejects.toThrow(/stopped/i);
  });
});

const job = (id: number, cutPerHa: number, ha: number, x = 0): Job => ({
  id, score: 80, flown: '2024-02-14', area: ha * 1e4, cut: cutPerHa * ha, cutPerHa, maxCut: 0.3, fall: 0.001, band: bandOf(cutPerHa),
  centre: utmToLonLat(769000 + x, 3955000, 15), ring: [[769000 + x, 3955000], [769100 + x, 3955000], [769100 + x, 3955100]].map(([a, b]) => utmToLonLat(a, b, 15)),
});
describe('the list', () => {
  const jobs = [job(1, 30, 20), job(2, 300, 10), job(3, 500, 30), job(4, 2000, 40), job(5, 700, 2)];
  it('shows the fields worth a visit, most dirt per area first, and hides small ones', () => {
    expect(listJobs(jobs, { band: 'visit', minArea: 4e4, by: 'need' }).map((j) => j.id)).toEqual([3, 2]);
    expect(listJobs(jobs, { band: 'visit', minArea: 0, by: 'need' }).map((j) => j.id)).toEqual([5, 3, 2]);
    expect(listJobs(jobs, { band: 'visit', minArea: 0, by: 'cut' }).map((j) => j.id)).toEqual([3, 2, 5]);
    expect(listJobs(jobs, { band: 'all', minArea: 0, by: 'area' }).map((j) => j.id)).toEqual([4, 3, 1, 2, 5]);
  });
  it('exports a table with a place to drive to, in the units on screen', () => {
    const rows = jobsCsv([jobs[1]], units('us')).trim().split('\n');
    expect(rows[0]).toContain('Cut (yd³/ac)');
    const v = rows[1].split(',');
    expect(v[0]).toBe('2');
    expect(+v[1]).toBeCloseTo(24.7, 1);
    expect(+v[2]).toBe(159); // 300 m³/ha
    expect(+v[3]).toBe(3924); // 3,000 m³
    expect(v).toContain('2024-02-14');
    expect(v.some((q) => q.startsWith('35.'))).toBe(true);
  });
  it('exports closed outlines for a map', () => {
    const f = JSON.parse(jobsGeoJson([jobs[1]])).features[0];
    expect(f.geometry.coordinates[0][0]).toEqual(f.geometry.coordinates[0][3]);
    expect(f.properties.cut_m3_per_ha).toBe(300);
  });
});
