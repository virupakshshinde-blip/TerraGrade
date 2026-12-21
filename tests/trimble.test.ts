import { describe, it, expect } from 'vitest';
import { Grid, Pt, polygonMask } from '../src/core/grid';
import { lonLatToUtm, utmToLonLat } from '../src/core/utm';
import { fieldLevelSurvey, fieldLevelDms, isFieldLevelSurvey, parseFieldLevelSurvey } from '../src/core/trimble';

// 200 m x 150 m field at 2 m near Osceola, Arkansas (UTM 15N), tilted plane
const g: Grid = (() => {
  const w = 100, h = 75, cell = 2, x0 = 769100, yTop = 3955300;
  const z = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) z[j * w + i] = 70 + 0.001 * i * cell - 0.002 * j * cell;
  return { w, h, cell, x0, yTop, z };
})();
const boundary: Pt[] = [[769110, 3955290], [769290, 3955290], [769290, 3955160], [769110, 3955160]];
const mask = polygonMask(g, boundary);
const toLL = (x: number, y: number) => utmToLonLat(x, y, 15) as Pt;

describe('Trimble Field Level survey file', () => {
  const r = fieldLevelSurvey(g, g.z, mask, boundary, 5, toLL);
  const lines = r.text.split('\r\n').filter(Boolean);

  it('starts with the master benchmark at 0,0 with its lat/long, like a Field Level export', () => {
    expect(lines[0]).toMatch(/^0001\t0\.000\t0\.000\t\d+\.\d{3}\tMB N35:\d{2}:\d+\.\d{3} \/ W90:\d{2}:\d+\.\d{3}\t0\.000$/);
    expect(isFieldLevelSurvey(r.text)).toBe(true);
    expect(r.points).toBe(lines.length);
  });

  it('writes boundary points with code B, then interior points with no code', () => {
    const codes = lines.slice(1).map((l) => l.split('\t')[4] ?? '');
    expect(r.boundaryPoints).toBeGreaterThan(20);
    expect(codes.slice(0, r.boundaryPoints).every((c) => c === 'B')).toBe(true);
    expect(codes.slice(r.boundaryPoints).every((c) => c === '')).toBe(true);
    // numbering runs 2, 3, 4 ... after 0001
    lines.slice(1).forEach((l, k) => expect(l.split('\t')[0]).toBe(String(k + 2)));
  });

  it('puts the benchmark on the field cell nearest the first corner', () => {
    expect(Math.hypot(r.benchmark.x - boundary[0][0], r.benchmark.y - boundary[0][1])).toBeLessThan(g.cell * 5 * 1.5);
    expect(+lines[0].split('\t')[3]).toBeCloseTo(r.benchmark.z, 3);
  });

  it('uses a true-north local frame, not the UTM grid', () => {
    // far interior point: its local east/north must match lon/lat offsets, not UTM offsets
    const last = lines[lines.length - 1].split('\t').map(Number);
    const [e, n] = [last[1], last[2]];
    const p = parseFieldLevelSurvey(r.text).points.at(-1)!;
    const lat0 = (r.benchmark.lat * Math.PI) / 180;
    const mE = 111412.84 * Math.cos(lat0) - 93.5 * Math.cos(3 * lat0), mN = 111132.92 - 559.82 * Math.cos(2 * lat0);
    expect(e).toBeCloseTo((p.lon - r.benchmark.lon) * mE, 0);
    expect(n).toBeCloseTo((p.lat - r.benchmark.lat) * mN, 0);
    // the UTM offsets differ by metres here (grid north is ~1.6 degrees off true north)
    const [ux, uy] = lonLatToUtm(p.lon, p.lat, 15);
    expect(Math.hypot(ux - r.benchmark.x - e, uy - r.benchmark.y - n)).toBeGreaterThan(2);
    // and the point lands back on its grid cell centre within 1 cm
    const ci = Math.round((ux - g.x0) / g.cell - 0.5), cj = Math.round((g.yTop - uy) / g.cell - 0.5);
    expect(Math.hypot(ux - (g.x0 + (ci + 0.5) * g.cell), uy - (g.yTop - (cj + 0.5) * g.cell))).toBeLessThan(0.01);
  });

  it('round trips every point back to its elevation and place', () => {
    const p = parseFieldLevelSurvey(r.text);
    expect(p.points.length).toBe(r.points);
    expect(p.boundary.length).toBe(r.boundaryPoints);
    for (const q of p.points.slice(r.boundaryPoints + 1, r.boundaryPoints + 40)) {
      const [x, y] = lonLatToUtm(q.lon, q.lat, 15);
      const expected = 70 + 0.001 * (x - g.x0 - 1) - 0.002 * (g.yTop - y - 1);
      expect(q.z).toBeCloseTo(expected, 3);
    }
  });

  it('writes a design surface the same way, only the heights change', () => {
    const design = new Float32Array(g.z.length).fill(71.5);
    const d = fieldLevelSurvey(g, design, mask, boundary, 5, toLL);
    const dl = d.text.split('\r\n').filter(Boolean);
    expect(dl.length).toBe(lines.length);
    expect(dl.slice(1).every((l) => l.split('\t')[3] === '71.500000')).toBe(true);
    expect(dl[5].split('\t').slice(0, 3)).toEqual(lines[5].split('\t').slice(0, 3));
  });

  it('formats degrees, minutes, seconds the way Field Level does', () => {
    expect(fieldLevelDms(-(39 + 42 / 60 + 16.99 / 3600), 'N', 'S')).toBe('S39:42:16.990');
    expect(fieldLevelDms(176 + 46 / 60 + 5.829 / 3600, 'E', 'W')).toBe('E176:46:5.829');
    expect(fieldLevelDms(10.99999999999, 'N', 'S')).toBe('N11:00:0.000');
  });

  it('reads a real Field Level export (southern hemisphere)', () => {
    const real = '0001\t0.000\t0.000\t10.000\tMB S39:42:16.990 / E176:46:5.829\t0.000\r\n2\t-7.76\t-20.75\t6.386850\tB\r\n3\t-8.60\t-22.45\t6.407350\tB\r\n1113\t-8.54\t-10.60\t6.180800\r\n';
    expect(isFieldLevelSurvey(real)).toBe(true);
    const p = parseFieldLevelSurvey(real);
    expect(p.benchmark.lat).toBeCloseTo(-(39 + 42 / 60 + 16.99 / 3600), 8);
    expect(p.benchmark.z).toBe(10);
    expect(p.points).toHaveLength(4);
    expect(p.boundary).toHaveLength(2);
    // point 2 is 7.76 m west and 20.75 m south of the benchmark
    const m = 111320 * Math.cos((p.benchmark.lat * Math.PI) / 180);
    expect((p.points[1].lon - p.benchmark.lon) * m).toBeCloseTo(-7.76, 1);
    expect((p.points[1].lat - p.benchmark.lat) * 110950).toBeCloseTo(-20.75, 0);
    expect(isFieldLevelSurvey('x,y,z\n1,2,3\n')).toBe(false);
  });

  it('refuses an empty field', () => {
    expect(() => fieldLevelSurvey(g, g.z, new Uint8Array(g.w * g.h), boundary, 5, toLL)).toThrow();
  });
});

describe('Field Level boundary on the grid edge', () => {
  it('still writes boundary points when the boundary runs along the outer cell edges', () => {
    const edge: Pt[] = [[g.x0, g.yTop], [g.x0 + g.w * g.cell, g.yTop], [g.x0 + g.w * g.cell, g.yTop - g.h * g.cell], [g.x0, g.yTop - g.h * g.cell]];
    const r = fieldLevelSurvey(g, g.z, polygonMask(g, edge), edge, 5, toLL);
    expect(r.boundaryPoints).toBeGreaterThan(50);
    const z = r.text.split('\r\n').filter((l) => l.endsWith('\tB')).map((l) => +l.split('\t')[3]);
    expect(z.every((v) => v > 69 && v < 71)).toBe(true);
  });
});
