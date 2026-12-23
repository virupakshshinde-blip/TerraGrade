// Trimble Field Level survey text file (the "multiplane.txt" layout written by Trimble
// Field Level displays and read by WM-Form, Farm Works Surface and OptiSurface, which turn it
// into the display's closed .gps design file).
//
// Layout, checked against a real Field Level export (tab separated, one point per line):
//   0001 <tab> 0.000 <tab> 0.000 <tab> <elev> <tab> MB S39:42:16.990 / E176:46:5.829 <tab> 0.000
//   2    <tab> <east> <tab> <north> <tab> <elev> <tab> B      (boundary points)
//   1113 <tab> <east> <tab> <north> <tab> <elev>             (interior points, no code)
// East/north are metres in a local true-north frame with the master benchmark (MB) at 0,0.
import proj4 from 'proj4';
import { Grid, Pt, cellCenter, sample } from './grid';
import { tr } from './i18n';

export interface FieldLevelBenchmark { x: number; y: number; lon: number; lat: number; z: number }

export interface FieldLevelResult {
  text: string;
  points: number; // all lines, benchmark included
  boundaryPoints: number;
  benchmark: FieldLevelBenchmark;
}

/** Local true-north metres around a point (transverse Mercator, scale 1, on WGS84). */
function localDef(lon: number, lat: number): string {
  return `+proj=tmerc +lat_0=${lat} +lon_0=${lon} +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs`;
}

/** "S39:42:16.990" style degrees:minutes:seconds, as Field Level writes the benchmark. */
export function fieldLevelDms(v: number, pos: string, neg: string): string {
  const sign = v < 0 ? neg : pos;
  let ms = Math.round(Math.abs(v) * 3600000); // milli-arcseconds
  const d = Math.floor(ms / 3600000); ms -= d * 3600000;
  const m = Math.floor(ms / 60000); ms -= m * 60000;
  return `${sign}${d}:${String(m).padStart(2, '0')}:${(ms / 1000).toFixed(3)}`;
}

function parseDms(s: string): number {
  const m = /^([NSEW])\s*(\d+):(\d+):(\d+(?:\.\d+)?)$/i.exec(s.trim());
  if (!m) return NaN;
  const v = +m[2] + +m[3] / 60 + +m[4] / 3600;
  return /[SW]/i.test(m[1]) ? -v : v;
}

/** Walk a closed ring and return points no more than `spacing` apart (vertices kept). */
function densify(ring: Pt[], spacing: number): Pt[] {
  const out: Pt[] = [];
  for (let k = 0; k < ring.length; k++) {
    const a = ring[k], b = ring[(k + 1) % ring.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / spacing));
    for (let t = 0; t < n; t++) out.push([a[0] + ((b[0] - a[0]) * t) / n, a[1] + ((b[1] - a[1]) * t) / n]);
  }
  return out;
}

/**
 * Write a surface (existing ground or design) as a Trimble Field Level survey file.
 * `values` is a per-cell elevation grid on `g`; `mask` limits interior points to the field.
 * Interior points are every `step` cells; the boundary is walked at the same spacing.
 * The master benchmark goes on the field point nearest the first boundary corner unless given.
 */
export function fieldLevelSurvey(
  g: Grid, values: Float32Array, mask: Uint8Array, boundary: Pt[], step: number,
  toLonLat: (x: number, y: number) => Pt, bench?: Pt,
): FieldLevelResult {
  const s = Math.max(1, Math.round(step));
  const vg: Grid = { ...g, z: values };
  const inner: Pt[] = [];
  const innerZ: number[] = [];
  for (let j = 0; j < g.h; j += s)
    for (let i = 0; i < g.w; i += s) {
      const k = j * g.w + i, z = values[k];
      if (!mask[k] || Number.isNaN(z)) continue;
      inner.push(cellCenter(g, i, j)); innerZ.push(z);
    }
  if (!inner.length) throw new Error(tr('No field cells with elevations to write'));

  // benchmark: a real field cell (so it has an elevation), nearest the requested spot
  const want = bench ?? boundary[0] ?? inner[0];
  let best = 0, bd = Infinity;
  for (let k = 0; k < inner.length; k++) {
    const d = (inner[k][0] - want[0]) ** 2 + (inner[k][1] - want[1]) ** 2;
    if (d < bd) { bd = d; best = k; }
  }
  const [bx, by] = inner[best], bz = innerZ[best];
  const [blon, blat] = toLonLat(bx, by);
  const local = proj4('EPSG:4326', localDef(blon, blat));
  const toLocal = (p: Pt): Pt => local.forward(toLonLat(p[0], p[1])) as Pt;

  const lines = [`0001\t0.000\t0.000\t${bz.toFixed(3)}\tMB ${fieldLevelDms(blat, 'N', 'S')} / ${fieldLevelDms(blon, 'E', 'W')}\t0.000`];
  let n = 1;
  const row = (p: Pt, z: number, code?: string) => {
    const [e, nn] = toLocal(p);
    lines.push(`${++n}\t${e.toFixed(2)}\t${nn.toFixed(2)}\t${z.toFixed(6)}${code ? `\t${code}` : ''}`);
  };
  let boundaryPoints = 0;
  if (boundary.length >= 3) {
    // a boundary drawn on or past the grid edge falls outside the cell centres: take the nearest field point's height
    const nearest = (p: Pt) => {
      let bk = 0, bd2 = Infinity;
      for (let k = 0; k < inner.length; k++) {
        const d = (inner[k][0] - p[0]) ** 2 + (inner[k][1] - p[1]) ** 2;
        if (d < bd2) { bd2 = d; bk = k; }
      }
      return bd2 <= (2 * s * g.cell) ** 2 ? innerZ[bk] : NaN;
    };
    for (const p of densify(boundary, s * g.cell)) {
      let z = sample(vg, p[0], p[1]);
      if (Number.isNaN(z)) z = nearest(p);
      if (Number.isNaN(z)) continue;
      row(p, z, 'B'); boundaryPoints++;
    }
  }
  inner.forEach((p, k) => { if (k !== best) row(p, innerZ[k]); });
  return { text: lines.join('\r\n') + '\r\n', points: n, boundaryPoints, benchmark: { x: bx, y: by, lon: blon, lat: blat, z: bz } };
}

export interface ParsedFieldLevel {
  benchmark: { lon: number; lat: number; z: number };
  /** All points (benchmark first) as lon, lat, elevation. */
  points: { lon: number; lat: number; z: number; code: string }[];
  boundary: { lon: number; lat: number }[];
}

/** True when text looks like a Field Level survey (first data line is the MB with lat/long). */
export function isFieldLevelSurvey(text: string): boolean {
  const first = text.split(/\r?\n/).find((l) => l.trim());
  return !!first && /\tMB\s+[NS]\d+:\d+:[\d.]+\s*\/\s*[EW]\d+:\d+:[\d.]+/i.test(first);
}

/** Read a Field Level survey back to geographic points (inverse of fieldLevelSurvey). */
export function parseFieldLevelSurvey(text: string): ParsedFieldLevel {
  const rows = text.split(/\r?\n/).map((l) => l.split('\t').map((c) => c.trim())).filter((c) => c.length >= 4);
  const mbRow = rows.find((c) => /^MB\b/i.test(c[4] ?? ''));
  if (!mbRow) throw new Error(tr('No master benchmark (MB) line'));
  const [latS, lonS] = mbRow[4].replace(/^MB\s*/i, '').split('/');
  const lat = parseDms(latS), lon = parseDms(lonS);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error(tr('Could not read the benchmark latitude/longitude'));
  const inv = proj4(localDef(lon, lat), 'EPSG:4326');
  const e0 = +mbRow[1], n0 = +mbRow[2];
  const points: ParsedFieldLevel['points'] = [];
  const boundary: ParsedFieldLevel['boundary'] = [];
  for (const c of rows) {
    const e = parseFloat(c[1]), n = parseFloat(c[2]), z = parseFloat(c[3]);
    if (![e, n, z].every(Number.isFinite)) continue;
    const [plon, plat] = inv.forward([e - e0, n - n0]) as Pt;
    const code = c === mbRow ? 'MB' : (c[4] ?? '').toUpperCase();
    points.push({ lon: plon, lat: plat, z, code });
    if (code === 'B') boundary.push({ lon: plon, lat: plat });
  }
  return { benchmark: { lon, lat, z: +mbRow[3] }, points, boundary };
}
