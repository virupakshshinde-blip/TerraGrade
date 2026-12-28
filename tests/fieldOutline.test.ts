import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chooseOutline, ftwOutline, GOOD_SCORE, lonLatToPx, pxToLonLat, simplifyRing, snapField, type GetTile, type LonLat } from '../src/core/fieldOutline';
import { pointInPolygon, polygonArea, type Pt } from '../src/core/grid';
import { lonLatToUtm } from '../src/core/utm';

// two real tiles of Fields of The World 2025 near Osceola, Arkansas (CC BY 4.0)
const asked: string[] = [];
const osceola: GetTile = async (z, x, y) => {
  asked.push(`${z}/${x}/${y}`);
  const u = new URL(`./fixtures/ftw-${z}-${x}-${y}.pbf`, import.meta.url);
  return existsSync(u) ? new Uint8Array(readFileSync(u)) : undefined;
};
const area = (r: LonLat[]) => polygonArea(r.map(([x, y]) => lonLatToUtm(x, y, 15)));

describe('field outline from Fields of The World', () => {
  it('gives the outline, area and score of the field under the tap', async () => {
    asked.length = 0;
    const f = (await ftwOutline(-90.03307, 35.67949, osceola))!;
    expect(f.score).toBe(90);
    expect(pointInPolygon(-90.03307, 35.67949, f.ring)).toBe(true);
    expect(area(f.ring) / 239603).toBeCloseTo(1, 1); // the data set's own area for this field
    expect(f.ring.length).toBeLessThan(40); // few enough corners to drag by hand
    expect(asked.length).toBe(1);
  });
  it('joins a field that is cut by the edge of a map tile', async () => {
    for (const lon of [-90.0018, -89.99995]) {
      const f = (await ftwOutline(lon, 35.6813, osceola))!;
      expect(f.score).toBe(84);
      expect(area(f.ring) / 155625).toBeCloseTo(1, 1);
    }
  });
  it('gives nothing where there is no field or no tile', async () => {
    expect(await ftwOutline(-90.0601, 35.6601, osceola)).toBeNull();
    expect(await ftwOutline(75.9, 29.82, async () => undefined)).toBeNull();
  });
});

/** A made-up air photo: ground colour, one tilted field, thin bunds round it, noise. */
function photo(o: { gap?: number; noise?: number; bund?: boolean; inside?: number[]; outside?: number[]; size?: number } = {}) {
  const w = 400, h = 400, rgba = new Uint8ClampedArray(w * h * 4), a = 0.3, s = o.size ?? 100;
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = i + 0.5 - 200, y = j + 0.5 - 200, u = x * Math.cos(a) + y * Math.sin(a), v = -x * Math.sin(a) + y * Math.cos(a);
    const in_ = Math.abs(u) < s && Math.abs(v) < s * 0.6;
    const onBund = o.bund !== false && Math.abs(Math.max(Math.abs(u) - s, Math.abs(v) - s * 0.6)) < 2 && !(o.gap && Math.abs(v) < o.gap / 2 && u > 0);
    const c = onBund ? [190, 180, 150] : in_ ? o.inside ?? [90, 120, 70] : o.outside ?? [95, 115, 75];
    for (let k = 0; k < 3; k++) rgba[(j * w + i) * 4 + k] = c[k] + rnd() * (o.noise ?? 10);
    rgba[(j * w + i) * 4 + 3] = 255;
  }
  return { w, h, rgba, mPerPx: 1 };
}
const truth = 200 * 120;

describe('field outline from the air photo', () => {
  it('stops at the bunds between two fields that look the same', () => {
    const r = snapField(photo(), 200, 200)!;
    expect(polygonArea(r.ring) / truth).toBeGreaterThan(0.9);
    expect(polygonArea(r.ring) / truth).toBeLessThan(1.1);
    expect(r.ring.length).toBeLessThan(10);
  });
  it('gives the same field wherever in it the tap lands', () => {
    // the bund is 4 m wide, so its inner edge alone makes the field 5% smaller
    for (const [x, y] of [[130, 180], [270, 220], [200, 160]]) {
      const a = polygonArea(snapField(photo(), x, y)!.ring) / truth;
      expect(a).toBeGreaterThan(0.9);
      expect(a).toBeLessThan(1.1);
    }
  });
  it('does not leak through a small gap in the bund', () => {
    expect(polygonArea(snapField(photo({ gap: 4 }), 200, 200)!.ring) / truth).toBeLessThan(1.1);
  });
  it('follows a change of colour where there is no bund', () => {
    const r = snapField(photo({ bund: false, inside: [60, 110, 50], outside: [150, 130, 100] }), 200, 200)!;
    expect(polygonArea(r.ring) / truth).toBeCloseTo(1, 0.9);
  });
  it('says so when there is no edge to find', () => {
    expect(snapField(photo({ bund: false, inside: [95, 115, 75] }), 200, 200)).toBeNull();
    expect(snapField({ w: 300, h: 300, rgba: new Uint8ClampedArray(300 * 300 * 4).fill(204), mPerPx: 1 }, 150, 150)).toBeNull(); // Esri's grey "no picture here" tile
  });
  it('leaves out things too small to be a field', () => {
    expect(snapField(photo({ size: 12 }), 200, 200)).toBeNull();
  });
});

describe('which outline to use', () => {
  const ring: LonLat[] = [[0, 0], [1, 0], [1, 1]], snap = { ring };
  it('takes a well scored outline straight away', async () => {
    let looked = false;
    const c = await chooseOutline({ ring, score: GOOD_SCORE }, async () => { looked = true; return snap; });
    expect(c).toMatchObject({ from: 'ftw', sure: true });
    expect(looked).toBe(false);
  });
  it('looks at the air photo when the score is low, and asks for a check', async () => {
    expect(await chooseOutline({ ring, score: 13 }, async () => snap)).toMatchObject({ from: 'photo', sure: false });
    expect(await chooseOutline(null, async () => snap)).toMatchObject({ from: 'photo', sure: false });
  });
  it('keeps the low scored outline when the air photo does not help or does not load', async () => {
    expect(await chooseOutline({ ring, score: 13 }, async () => null)).toMatchObject({ from: 'ftw', sure: false, score: 13 });
    expect(await chooseOutline({ ring, score: 13 }, async () => { throw new Error('offline'); })).toMatchObject({ from: 'ftw', sure: false });
    expect(await chooseOutline(null, async () => null)).toBeNull();
  });
});

describe('helpers', () => {
  it('goes from degrees to map pixels and back', () => {
    const [x, y] = lonLatToPx(75.9, 29.82, 17), [lon, lat] = pxToLonLat(x, y, 17);
    expect(lon).toBeCloseTo(75.9, 9); expect(lat).toBeCloseTo(29.82, 9);
  });
  it('drops points along a straight side and keeps the corners, wherever the ring starts', () => {
    const sq: Pt[] = [];
    for (let k = 0; k < 10; k++) sq.push([k, 0]); for (let k = 0; k < 10; k++) sq.push([10, k]);
    for (let k = 10; k > 0; k--) sq.push([k, 10]); for (let k = 10; k > 0; k--) sq.push([0, k]);
    for (const n of [0, 5, 13]) expect(simplifyRing([...sq.slice(n), ...sq.slice(0, n)], 0.5).sort()).toEqual([[0, 0], [0, 10], [10, 0], [10, 10]]);
  });
});
