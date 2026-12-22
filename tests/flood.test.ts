import { describe, expect, it } from 'vitest';
import {
  classify, CLOUD, compare, covers, defaultRanges, DRY, F_CLOUD, F_DRY, F_FLOOD, F_NONE, F_PERM, F_RISK, floodDepth, floodGeoJson,
  floodStats, latestPerDay, listScenes, mgrsTile, monthsBetween, NODATA, sampleToGrid, Scene, sceneFromItem, WATER,
} from '../src/core/flood';
import { autoPick, SceneRow } from '../src/ui/FloodPanel';
import type { Grid, Pt } from '../src/core/grid';

describe('Sentinel-2 tiles', () => {
  it('names the tile that holds a point (checked against the AWS bucket)', () => {
    expect(mgrsTile(75.708, 30.942).id).toBe('43REQ'); // Ludhiana
    expect(mgrsTile(74.95, 31.16).id).toBe('43RDQ'); // Harike wetland
    expect(mgrsTile(75.88, 29.83).id).toBe('43REP'); // Moonak, Ghaggar 2023 flood
    expect(mgrsTile(86.3, 26.25).id).toBe('45RVK'); // Kosi, Bihar
    expect(mgrsTile(85.5, 26.55).id).toBe('45RUK'); // Sitamarhi
    expect(mgrsTile(151.2, -33.87).id).toBe('56HLH'); // Sydney, southern hemisphere
  });
  it('lists months across a year end', () => {
    expect(monthsBetween('2025-11-10', '2026-02-01')).toEqual([[2025, 11], [2025, 12], [2026, 1], [2026, 2]]);
  });
  it('keeps the latest processing of each day', () => {
    const f = ['p/S2A_43RFQ_20260727_0_L2A/', 'p/S2A_43RFQ_20260727_2_L2A/', 'p/S2B_43RFQ_20260727_0_L2A/', 'p/S2A_43RFQ_20260714_0_L2A/'];
    expect(latestPerDay(f).sort()).toEqual(['p/S2A_43RFQ_20260714_0_L2A/', 'p/S2A_43RFQ_20260727_2_L2A/', 'p/S2B_43RFQ_20260727_0_L2A/']);
  });
  it('defaults to the last finished monsoon', () => {
    expect(defaultRanges(new Date('2026-12-21')).flood).toEqual(['2026-07-01', '2026-09-30']);
    expect(defaultRanges(new Date('2026-08-01')).flood).toEqual(['2025-07-01', '2025-09-30']);
    expect(defaultRanges(new Date('2026-12-21')).dry).toEqual(['2026-03-01', '2026-05-31']);
  });
});

const item = (id: string, date: string, cloud: number, ring: [number, number][]) => ({
  id, geometry: { type: 'Polygon', coordinates: [ring] },
  properties: { datetime: `${date}T05:40:00Z`, 'eo:cloud_cover': cloud, 'proj:epsg': 32643 },
  assets: {
    scl: { href: `https://x/${id}/SCL.tif` }, thumbnail: { href: `https://x/${id}/preview.jpg` },
    green: { href: `https://x/${id}/B03.tif`, 'raster:bands': [{ scale: 0.0001, offset: -0.1 }] },
    swir16: { href: `https://x/${id}/B11.tif`, 'raster:bands': [{ scale: 0.0001, offset: -0.1 }] },
  },
});
const BIG: [number, number][] = [[74, 30], [77, 30], [77, 32], [74, 32], [74, 30]];
const EAST_ONLY: [number, number][] = [[76.5, 30], [77, 30], [77, 32], [76.5, 32], [76.5, 30]];

describe('finding pictures', () => {
  it('reads band scale and offset from the item', () => {
    const s = sceneFromItem(item('S2A_43REQ_20250907_0_L2A', '2025-09-07', 12, BIG));
    expect(s.date).toBe('2025-09-07');
    expect(s.green).toEqual({ url: 'https://x/S2A_43REQ_20250907_0_L2A/B03.tif', scale: 0.0001, offset: -0.1 });
    expect(s.epsg).toBe(32643);
  });
  it('does not take the offset off twice when the copy already has', () => {
    const it0 = item('S2A_43REQ_20230711_0_L2A', '2023-07-11', 12, BIG);
    const s = sceneFromItem({ ...it0, properties: { ...it0.properties, 'earthsearch:boa_offset_applied': true } });
    expect([s.green.offset, s.swir.offset]).toEqual([0, 0]);
  });
  it('lists pictures, drops ones whose pass missed the point, and sorts by date', async () => {
    const urls: string[] = [];
    const fake = async (url: string) => {
      urls.push(url);
      const res = (body: string | object) => ({ ok: true, status: 200, text: async () => String(body), json: async () => body });
      if (url.includes('list-type=2')) {
        const m = /prefix=([^&]+)/.exec(url)!;
        const p = decodeURIComponent(m[1]);
        if (p.endsWith('/2025/9/')) return res(`<ListBucketResult><Prefix>${p}</Prefix><CommonPrefixes><Prefix>${p}S2A_43REQ_20250918_0_L2A/</Prefix></CommonPrefixes><CommonPrefixes><Prefix>${p}S2B_43REQ_20250903_0_L2A/</Prefix></CommonPrefixes><CommonPrefixes><Prefix>${p}S2B_43REQ_20250905_0_L2A/</Prefix></CommonPrefixes><IsTruncated>false</IsTruncated></ListBucketResult>`);
        return res(`<ListBucketResult><Prefix>${p}</Prefix><IsTruncated>false</IsTruncated></ListBucketResult>`);
      }
      const id = /\/([^/]+)\.json$/.exec(url)![1];
      const date = `${id.slice(10, 14)}-${id.slice(14, 16)}-${id.slice(16, 18)}`;
      return res(item(id, date, 5, id.includes('0905') ? EAST_ONLY : BIG));
    };
    const s = await listScenes(75.708, 30.942, '2025-08-20', '2025-09-30', fake);
    expect(s.map((x) => x.date)).toEqual(['2025-09-03', '2025-09-18']);
    expect(urls[0]).toContain('sentinel-cogs.s3.us-west-2.amazonaws.com/?list-type=2');
    expect(urls.some((u) => u.includes(encodeURIComponent('sentinel-s2-l2a-cogs/43/R/EQ/2025/8/')))).toBe(true);
  });
  it('refuses a range over a year', async () => {
    await expect(listScenes(75, 30, '2024-01-01', '2025-06-01', async () => { throw new Error('no'); })).rejects.toThrow(/12 months/);
  });
  it('checks the footprint', () => {
    const s = sceneFromItem(item('a', '2025-01-01', 0, EAST_ONLY));
    expect(covers(s, 75.7, 30.9)).toBe(false);
    expect(covers(s, 76.7, 30.9)).toBe(true);
  });
});

describe('water from one picture', () => {
  it('leaves out cloud, then goes by MNDWI', () => {
    expect(classify(6, 0.3)).toBe(WATER);
    expect(classify(6, -0.5)).toBe(DRY); // the picture's own water class covers dry fields in wetlands
    expect(classify(6, NaN)).toBe(WATER); // no bands to check it with
    expect(classify(9, 0.4)).toBe(CLOUD);
    expect(classify(3, 0.4)).toBe(CLOUD);
    expect(classify(4, 0.2)).toBe(WATER); // flooded field the classifier called vegetation
    expect(classify(4, -0.3)).toBe(DRY);
    expect(classify(0, 0.5)).toBe(NODATA);
  });
  it('places picture pixels on the field grid', () => {
    const g: Grid = { w: 4, h: 2, cell: 10, x0: 1000, yTop: 2000, z: new Float32Array(8) };
    // picture: 20 m pixels, two columns, water on the east one
    const win = { w: 2, h: 1, x0: 1000, yTop: 2000, cell: 20, cls: Uint8Array.from([DRY, WATER]), mndwi: new Float32Array(2) };
    const out = sampleToGrid(g, win, (x, y) => [x, y] as Pt);
    expect([...out]).toEqual([DRY, DRY, WATER, WATER, DRY, DRY, WATER, WATER]);
  });
});

/** A valley sloping down to the east: z = 10 − 0.1·i (m), 1 m cells. */
function valley(w = 40, h = 10): Grid {
  const z = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) z[j * w + i] = 10 - 0.1 * i;
  return { w, h, cell: 1, x0: 0, yTop: h, z };
}

describe('flood depth from elevation', () => {
  it('compares a flood date with a dry date', () => {
    const after = Uint8Array.from([WATER, WATER, DRY, CLOUD, NODATA]);
    const before = Uint8Array.from([WATER, DRY, DRY, DRY, DRY]);
    expect([...compare(after, before)]).toEqual([F_PERM, F_FLOOD, F_DRY, F_CLOUD, F_NONE]);
    expect([...compare(after, null)]).toEqual([F_FLOOD, F_FLOOD, F_DRY, F_CLOUD, F_NONE]);
  });
  it('takes the level from the water edge and finds depth and would-flood ground', () => {
    const g = valley();
    const cls = new Uint8Array(g.w * g.h);
    for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) cls[j * g.w + i] = i >= 30 ? F_FLOOD : F_DRY;
    const r = floodDepth(g, cls, 0.5);
    expect(r.patches).toHaveLength(1);
    expect(r.patches[0].level).toBeCloseTo(7.0, 5); // edge column i = 30
    expect(r.depth[39]).toBeCloseTo(0.9, 5); // z = 6.1
    // 0.5 m higher reaches z < 7.5: columns 26..29
    const riskCols = new Set<number>();
    for (let k = 0; k < r.cls.length; k++) if (r.cls[k] === F_RISK) riskCols.add(k % g.w);
    expect([...riskCols].sort((a, b) => a - b)).toEqual([26, 27, 28, 29]);
    expect(r.depth[26]).toBeCloseTo(0.1, 5);
    // no rise: nothing extra
    expect(floodDepth(g, cls, 0).cls.some((c) => c === F_RISK)).toBe(false);
  });
  it('does not guess a level for water with no dry edge', () => {
    const g = valley(6, 3);
    const r = floodDepth(g, new Uint8Array(18).fill(F_FLOOD), 0.5);
    expect(Number.isNaN(r.patches[0].level)).toBe(true);
    expect(Number.isNaN(r.depth[0])).toBe(true);
  });
  it('counts areas inside the field only', () => {
    const g = valley();
    const cls = new Uint8Array(g.w * g.h);
    for (let k = 0; k < cls.length; k++) { const i = k % g.w; cls[k] = i >= 30 ? F_FLOOD : i < 5 ? F_CLOUD : F_DRY; }
    const r = floodDepth(g, cls, 0);
    const mask = new Uint8Array(g.w * g.h);
    for (let k = 0; k < mask.length; k++) if (k % g.w >= 2) mask[k] = 1; // leave out the two west columns
    const pond = new Float32Array(g.w * g.h);
    for (let k = 0; k < pond.length; k++) if (k % g.w >= 35) pond[k] = 0.2;
    const s = floodStats(g, mask, r, pond);
    expect(s.fieldArea).toBe(380);
    expect(s.cloudArea).toBe(30);
    expect(s.floodArea).toBe(100);
    expect(s.floodShare).toBeCloseTo(100 / 350, 6);
    expect(s.maxDepth).toBeCloseTo(0.9, 5);
    expect(s.lowSpotShare).toBeCloseTo(0.5, 6);
    expect(s.pondCaught).toBe(1);
  });
  it('writes the flood map as merged rectangles', () => {
    const g = { ...valley(), cell: 20 };
    const cls = new Uint8Array(g.w * g.h);
    for (let k = 0; k < cls.length; k++) cls[k] = k % g.w >= 30 ? F_FLOOD : F_DRY;
    const r = floodDepth(g, cls, 0);
    const fc = JSON.parse(floodGeoJson(g, new Uint8Array(g.w * g.h).fill(1), r, (p) => [p[0] / 1e5, p[1] / 1e5] as Pt, { flood_date: '2023-07-11' }));
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].properties.class).toBe('flood');
    expect(fc.features[0].properties.area_m2).toBe(10 * 10 * 400);
    expect(fc.properties.flood_date).toBe('2023-07-11');
  });
});

describe('picking pictures', () => {
  const sc = (id: string) => ({ id } as Scene);
  const rows: SceneRow[] = [
    { scene: sc('a'), state: 'ok', clear: 0.3, water: 0.9 }, // mostly cloud
    { scene: sc('b'), state: 'ok', clear: 0.9, water: 0.2 },
    { scene: sc('c'), state: 'ok', clear: 0.6, water: 0.5 },
    { scene: sc('d'), state: 'ok', clear: 1, water: 0.02 },
    { scene: sc('e'), state: 'err' },
  ];
  it('takes the most water seen for the flood and the clearest, driest for the dry date', () => {
    expect(autoPick(rows, 'flood')).toBe('c');
    expect(autoPick(rows, 'dry')).toBe('d');
    expect(autoPick([rows[0]], 'flood')).toBe('');
  });
});
