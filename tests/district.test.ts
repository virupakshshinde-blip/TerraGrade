import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addPicture, addUp, bySubdistrict, choosePictures, DGrid, districtClasses, districtCsv, districtGeoJson, districtGrid, districtTiles, dropHaze, esriState, HIDDEN_COLOUR,
  newTally, paddyWeeks, readVillages, shareColour, sortVillages, Village, villageCells, villagesFromGeoJson, villageStats, warp,
} from '../src/core/district';
import { CLOUD, DRY, F_CLOUD, F_DRY, F_FLOOD, F_NONE, F_PERM, Scene, WATER } from '../src/core/flood';
import { lonLatToUtm } from '../src/core/utm';

const box = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const feat = (name: string, district: string, ring: [number, number][], sub = 'S') => ({ type: 'Feature', properties: { NAME: name, DISTRICT: district, SUB_DIST: sub, CEN_2001: '1001000100000200' }, geometry: { type: 'Polygon', coordinates: [ring] } });
const vill = (name: string, polys: [number, number][][][], sub = 'S'): Village => ({ name, sub, code: '1', polys });
const LON = 86, LAT = 26;
/** Two villages side by side, about 2 km square each. */
const TWO = [vill('West', [[box(LON, LAT, LON + 0.02, LAT + 0.02)]]), vill('East', [[box(LON + 0.02, LAT, LON + 0.04, LAT + 0.02)]], 'T')];

describe('village outlines', () => {
  it('sorts a one-village-per-line file by district and unpacks only what is asked for', () => {
    const lines = [feat('A', 'Darbhanga', box(86, 26, 86.1, 26.1)), feat('B', 'Supaul', box(86.6, 26, 86.7, 26.1)), feat('C', 'Darbhanga', box(86.1, 26, 86.2, 26.1))].map((f) => JSON.stringify(f));
    const b = readVillages(`{"type":"FeatureCollection","features":[\n${lines.join(',\n')}\n]}`);
    expect(b.districts).toEqual([{ name: 'Darbhanga', count: 2 }, { name: 'Supaul', count: 1 }]);
    expect(b.get('Darbhanga').map((v) => [v.name, v.sub, v.code])).toEqual([['A', 'S', '1001000100000200'], ['C', 'S', '1001000100000200']]);
    expect(b.get('Nowhere')).toEqual([]);
  });
  it('reads any other layout and other column names', () => {
    const f = { type: 'Feature', properties: { vilname11: 'x', Village_Name: 'Moonak', Dist_Name: 'Sangrur', Tehsil: 'Moonak' }, geometry: { type: 'MultiPolygon', coordinates: [[box(75, 29, 75.1, 29.1)]] } };
    const b = readVillages(JSON.stringify({ type: 'FeatureCollection', features: [f] }, null, 1));
    expect(b.districts[0].name).toBe('Sangrur');
    expect(b.get('Sangrur')[0]).toMatchObject({ name: 'Moonak', sub: 'Moonak' });
  });
  it('says what is wrong with a file that has no outlines or is not in degrees', () => {
    expect(() => villagesFromGeoJson({ type: 'FeatureCollection', features: [] })).toThrow(/no village outlines/);
    const b = villagesFromGeoJson({ type: 'FeatureCollection', features: [feat('A', 'D', box(500000, 2800000, 501000, 2801000))] });
    expect(() => b.get('D')).toThrow(/latitude\/longitude/);
  });
});

describe('Esri India village layer', () => {
  afterEach(() => vi.unstubAllGlobals());
  /** 700 villages in one district; `drop` leaves some out of the second page. */
  const serve = (drop = 0) => {
    const asked: URLSearchParams[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      const q = new URL(u).searchParams; asked.push(q);
      const at = Number(q.get('resultOffset')), n = Math.min(500, 700 - at) - (at ? drop : 0);
      const features = q.get('f') === 'json' ? [{ attributes: { district: "Dist'A", n: 700 } }, { attributes: { district: null, n: 3 } }]
        : Array.from({ length: n }, (_, k) => ({ type: 'Feature', properties: { name: `V${at + k}`, subdistrict: 'T', lgd_villagecode: at + k }, geometry: { type: 'Polygon', coordinates: [box(75, 29, 75.1, 29.1)] } }));
      return { ok: true, status: 200, json: async () => ({ features }) };
    });
    return asked;
  };
  it('lists districts, then fetches every page of the one picked', async () => {
    const asked = serve(), b = await esriState('Punjab');
    expect(b.districts).toEqual([{ name: "Dist'A", count: 700 }]);
    const v = await b.get("Dist'A");
    expect([v.length, v[699].name, v[699].code]).toEqual([700, 'V699', '699']);
    expect(asked[1].get('where')).toBe("state='Punjab' AND district='Dist''A'");
  });
  it('refuses a short answer rather than map a district with holes', async () => {
    serve(5);
    await expect((await esriState('Punjab')).get("Dist'A")).rejects.toThrow(/695 of 700/);
  });
  it('passes on an error hidden in a normal answer', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ error: { code: 499, message: 'Token Required' } }) }));
    await expect(esriState('Punjab')).rejects.toThrow(/Token Required/);
  });
});

describe('district grid', () => {
  it('adds up to the true village area', () => {
    const g = districtGrid(TWO), rows = villageStats(g, villageCells(g, TWO), new Uint8Array(g.w * g.h).fill(F_DRY), TWO);
    const true_ = 0.02 * 111320 * Math.cos((26.01 * Math.PI) / 180) * 0.02 * 111320; // sphere, close enough
    expect(g.res).toBe(40);
    for (const r of rows) expect(Math.abs(r.area / true_ - 1)).toBeLessThan(0.03);
  });
  it('keeps holes and the outside out, and gives a shared edge to one village', () => {
    const vs = [vill('Ring', [[box(LON, LAT, LON + 0.04, LAT + 0.04), box(LON + 0.01, LAT + 0.01, LON + 0.03, LAT + 0.03)]])];
    const g = districtGrid(vs), c = villageCells(g, vs);
    expect(c[Math.floor(g.h / 2) * g.w + Math.floor(g.w / 2)]).toBe(-1);
    expect(Math.abs(c.filter((v) => v === 0).length / c.length - 0.75)).toBeLessThan(0.02);
    const g2 = districtGrid(TWO), c2 = villageCells(g2, TWO), mid = Math.floor(g2.h / 2) * g2.w;
    expect([...c2.slice(mid + 1, mid + g2.w - 1)].every((v) => v >= 0)).toBe(true);
  });
  it('uses bigger pixels for a big district and refuses a country', () => {
    expect(districtGrid([vill('Big', [[box(80, 25, 81, 26)]])]).res).toBe(80);
    expect(() => districtGrid([vill('Huge', [[box(70, 10, 90, 30)]])])).toThrow(/bigger than a district/);
  });
  it('finds every satellite tile under the district', () => {
    const vs = [vill('Wide', [[box(85.7, 25.9, 86.4, 26.4)]])], g = districtGrid(vs);
    const ids = districtTiles(g, villageCells(g, vs)).map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining(['45RUJ', '45RVJ']));
  });
});

const scene = (id: string, cloud: number, x0: number, x1: number): Scene => ({ id, date: '2024-10-08', time: id, cloud, epsg: 32645, scl: '', green: { url: '', scale: 1, offset: 0 }, swir: { url: '', scale: 1, offset: 0 }, footprint: box(x0, 25, x1, 27) });

describe('choosing pictures', () => {
  it('takes the clearest first and keeps going until every part has been imaged', () => {
    const all = [scene('west-clear', 1, 85, 86), scene('west-ok', 5, 85, 86), scene('west-3', 6, 85, 86), scene('east-cloudy', 70, 86, 87), scene('east-hopeless', 97, 86, 87)];
    expect(choosePictures(all, [[85.5, 26], [86.5, 26]], 2).map((s) => s.id)).toEqual(['west-clear', 'west-ok', 'east-cloudy']);
  });
});

describe('reading a picture onto the district', () => {
  const g = districtGrid(TWO), cells = villageCells(g, TWO), wp = warp(g, 32645);
  const [x0, y0] = lonLatToUtm(LON - 0.01, LAT - 0.01, 45), split = lonLatToUtm(LON + 0.02, LAT + 0.01, 45)[0];
  /** 40 m picture over both villages: `west` left of the shared edge, `east` right of it. */
  const pic = (west: number, east: number) => {
    const w = 160, h = 110, X0 = Math.floor(x0), yTop = Math.ceil(y0) + h * 40, cls = new Uint8Array(w * h);
    for (let k = 0; k < cls.length; k++) cls[k] = X0 + ((k % w) + 0.5) * 40 < split ? west : east;
    return { w, h, x0: X0, yTop, cell: 40, cls, mndwi: new Float32Array(0) };
  };
  it('puts the water in the right village, next to its neighbour', () => {
    const t = newTally(g);
    addPicture(g, cells, pic(DRY, WATER), wp, t);
    const [w, e] = villageStats(g, cells, districtClasses(cells, t, null), TWO);
    expect(w.share).toBeLessThan(0.03); expect(e.share).toBeGreaterThan(0.97);
  });
  it('blended positions stay within a metre or two of the exact ones, also from the next UTM zone', () => {
    for (const epsg of [32644, 32645]) {
      const q = warp(g, epsg), a = 0, u = 0.5;
      const bx = (q.X[a] + q.X[a + 1] + q.X[a + q.nx] + q.X[a + q.nx + 1]) / 4, by = (q.Y[a] + q.Y[a + 1] + q.Y[a + q.nx] + q.Y[a + q.nx + 1]) / 4;
      const mx = g.x0 + u * 32 * g.cell, my = g.yTop - u * 32 * g.cell;
      const lon = ((mx / 6378137) * 180) / Math.PI, lat = ((2 * Math.atan(Math.exp(my / 6378137)) - Math.PI / 2) * 180) / Math.PI;
      const [ex, ey] = lonLatToUtm(lon, lat, epsg % 100, true);
      expect(Math.hypot(bx - ex, by - ey)).toBeLessThan(2);
    }
  });
  it('joins looks: water once is flood, water in the dry months is a river, cloud every time is unseen', () => {
    const c = Int32Array.from([0, 0, 0, 0, 0, -1]);
    const flood = { looks: Uint8Array.from([3, 3, 3, 0, 2, 0]), wet: Uint8Array.from([1, 0, 3, 0, 2, 0]) };
    const dry = { looks: Uint8Array.from([3, 3, 3, 3, 0, 0]), wet: Uint8Array.from([1, 0, 2, 0, 0, 0]) };
    expect([...districtClasses(c, flood, dry)]).toEqual([F_FLOOD, F_DRY, F_PERM, F_CLOUD, F_FLOOD, F_NONE]);
    expect(districtClasses(c, flood, null)[2]).toBe(F_FLOOD);
  });
  it('skips cloud when counting looks', () => {
    const t = newTally(g);
    addPicture(g, cells, pic(CLOUD, DRY), wp, t);
    const [w, e] = villageStats(g, cells, districtClasses(cells, t, null), TWO);
    expect(w.seenShare).toBeLessThan(0.03); expect(e.seenShare).toBeGreaterThan(0.97);
  });
});

describe('fog and thin cloud', () => {
  it('takes back water that is bright in near infrared: cloud if green is bright too, else dry', () => {
    const b = { url: '', scale: 0.0001, offset: 0 }, cls = Uint8Array.from([WATER, WATER, WATER, DRY, WATER]);
    //          real water, fog, wet crop, dry land, no infrared value
    dropHaze(cls, [900, 2500, 800, 900, 900], [1200, 3000, 2600, 3000, 0], b, b);
    expect([...cls]).toEqual([WATER, CLOUD, DRY, DRY, WATER]);
  });
});

describe('paddy planting weeks', () => {
  it('spots dates that touch June to 25 July of any year', () => {
    expect(paddyWeeks(['2023-07-08', '2023-07-31'])).toBe(true);
    expect(paddyWeeks(['2023-07-28', '2023-08-15'])).toBe(false);
    expect(paddyWeeks(['2023-03-01', '2023-05-31'])).toBe(false);
    expect(paddyWeeks(['2022-09-01', '2023-06-10'])).toBe(true);
  });
});

describe('village numbers', () => {
  const g: DGrid = { w: 4, h: 1, x0: 0, yTop: 0, cell: 100, res: 100, bbox: [0, 0, 1, 1], area: Float64Array.from([10000]) };
  const vs = [vill('A', []), vill('=SUM(1)', [], 'T')];
  const rows = villageStats(g, Int32Array.from([0, 0, 0, 1]), Uint8Array.from([F_FLOOD, F_DRY, F_CLOUD, F_CLOUD]), vs);
  it('gives the share of what was seen, and no share for a village never seen', () => {
    expect(rows[0]).toMatchObject({ area: 30000, seen: 20000, flood: 10000, share: 0.5 });
    expect(rows[1].share).toBeNaN();
    expect(addUp('all', rows)).toMatchObject({ villages: 2, hit: 1, flood: 10000, share: 0.5 });
    expect(bySubdistrict(rows).map((s) => s.name)).toEqual(['S', 'T']);
    expect(sortVillages(rows, 'share')[0].name).toBe('A');
  });
  it('greys villages mostly under cloud', () => {
    expect(shareColour({ share: 0.9, seenShare: 0.3 })).toBe(HIDDEN_COLOUR);
    expect(shareColour({ share: 0.6, seenShare: 1 })).not.toBe(HIDDEN_COLOUR);
  });
  it('writes a CSV that cannot run a formula, and valid GeoJSON', () => {
    const csv = districtCsv(rows).split('\r\n');
    expect(csv[1]).toBe('A,S,#1,3.0,66.7,1.0,50.0,0.0');
    expect(csv[2].startsWith("'=SUM(1),T")).toBe(true);
    const j = JSON.parse(districtGeoJson(rows, vs, { district: 'D' }));
    expect(j.features[1].properties).toMatchObject({ village: '=SUM(1)', flooded_pct: null });
  });
});
