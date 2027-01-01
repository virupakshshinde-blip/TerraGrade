// One-tap field outline. First choice: Fields of The World 2025 (CC BY 4.0), field outlines drawn worldwide by AI from
// satellite pictures, each with a confidence score. They are good over large fields (US, Europe) and poor over small
// ones (India), so where the score is low the field is traced on the sharper air photo instead: the ground around the
// tap that can be reached without crossing a bund, road or change of colour.
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { Pt } from './grid';
import type { LonLat } from './project';
import { convexHull } from './survey';
import { polygonArea } from './grid';
import { simplify } from './levees';
export type { LonLat };

export const FTW_URL = 'https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop/ftw/global-data-2e/vector/2025/fields-2025.pmtiles';
const FTW_ZOOM = 13;
/** Outlines scored this high are used as they are. Median score near Osceola, Arkansas 84; Ludhiana, Punjab 13. */
export const GOOD_SCORE = 50;
/** Smaller than this (m²) is a tree, a pond or a house, not a field. */
const MIN_FIELD = 800;
/** Corners closer than this (m) to a straight side are dropped. */
const CORNER_TOL = 3;
/** The same on the air photo, whose traced edge is rougher. */
const PHOTO_TOL = 5;

export type GetTile = (z: number, x: number, y: number) => Promise<Uint8Array | undefined>;

let archive: PMTiles | null = null;
export const ftwTile: GetTile = async (z, x, y) => {
  archive ??= new PMTiles(FTW_URL);
  const r = await archive.getZxy(z, x, y);
  return r && new Uint8Array(r.data);
};

/** Web map pixels (256 to a tile) at a zoom level. */
export function lonLatToPx(lon: number, lat: number, z: number): Pt {
  const n = 256 * 2 ** z, s = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}
export function pxToLonLat(x: number, y: number, z: number): LonLat {
  const n = 256 * 2 ** z;
  return [(x / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI];
}
export const metresPerPx = (lat: number, z: number) => (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;

/** Straight sides with only their corners left. The ring is cut at two far-apart points, which are corners themselves. */
export function simplifyRing(ring: Pt[], tol: number): Pt[] {
  if (ring.length < 4) return ring;
  const far = (p: Pt) => ring.reduce((b, q, k) => (Math.hypot(q[0] - p[0], q[1] - p[1]) > Math.hypot(ring[b][0] - p[0], ring[b][1] - p[1]) ? k : b), 0);
  const a = far(ring[0]), turned = [...ring.slice(a), ...ring.slice(0, a)];
  const b = (far(ring[a]) - a + ring.length) % ring.length;
  return [...simplify(turned.slice(0, b + 1), tol).slice(0, -1), ...simplify([...turned.slice(b), turned[0]], tol).slice(0, -1)];
}

/** Outer edge of the blob holding cell `start`, along cell edges. */
function traceMask(m: Uint8Array, w: number, h: number, start: number): Pt[] {
  // keep only the blob, so its topmost cell is on the outer edge
  const blob = new Uint8Array(w * h), st = [start];
  let top = start;
  blob[start] = 1;
  while (st.length) {
    const k = st.pop()!, i = k % w;
    if (k < top) top = k;
    for (const n of [i > 0 ? k - 1 : -1, i < w - 1 ? k + 1 : -1, k - w, k + w]) if (n >= 0 && n < w * h && m[n] && !blob[n]) { blob[n] = 1; st.push(n); }
  }
  const at = (i: number, j: number) => i >= 0 && j >= 0 && i < w && j < h && blob[j * w + i] === 1;
  // walk the corners with the blob on the right hand
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  const x0 = top % w, y0 = Math.floor(top / w), ring: Pt[] = [];
  let x = x0, y = y0, d = 0;
  do {
    ring.push([x, y]);
    x += DX[d]; y += DY[d];
    // cells ahead of the corner (x, y): to the left and right of the way we are going
    const [lx, ly, rx, ry] = [[x, y - 1, x, y], [x, y, x - 1, y], [x - 1, y, x - 1, y - 1], [x - 1, y - 1, x, y - 1]][d];
    if (!at(rx, ry)) d = (d + 1) % 4;
    else if (at(lx, ly)) d = (d + 3) % 4;
  } while (x !== x0 || y !== y0 || d !== 0);
  return ring;
}

/** Marks the cells whose centre is inside the rings (even-odd, so holes stay out). */
function fillRings(rings: Pt[][], w: number, h: number, inside: (i: number, j: number) => boolean, out: Uint8Array) {
  for (let j = 0; j < h; j++) {
    const y = j + 0.5, xs: number[] = [];
    for (const r of rings)
      for (let k = 0, l = r.length - 1; k < r.length; l = k++) {
        const [ax, ay] = r[l], [bx, by] = r[k];
        if (ay > y !== by > y) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2)
      for (let i = Math.max(0, Math.ceil(xs[k] - 0.5)); i < Math.min(w, xs[k + 1] - 0.5); i++) if (inside(i, j)) out[j * w + i] = 1;
  }
}

interface Piece { id: string; score: number; rings: Pt[][]; tx: number; ty: number; ext: number }
export interface FtwField { ring: LonLat[]; score: number }

/** The fields in one map tile. A field cut by the tile's edge is only there in part. */
async function readPieces(getTile: GetTile, tx: number, ty: number): Promise<Piece[]> {
  const n = 2 ** FTW_ZOOM;
  if (ty < 0 || ty >= n) return [];
  const data = await getTile(FTW_ZOOM, ((tx % n) + n) % n, ty);
  const l = data && new VectorTile(new PbfReader(data)).layers.fields;
  if (!l) return [];
  return Array.from({ length: l.length }, (_, k) => {
    const f = l.feature(k), score = Number(f.properties.score);
    return { id: String(f.properties.id), score: Number.isFinite(score) ? score : 0, rings: f.loadGeometry().map((r) => r.map((q): Pt => [q.x, q.y])), tx, ty, ext: l.extent };
  });
}

/** The outline of one field from its pieces. `at` (in tiles) is a point on the field; without it the largest part is outlined. */
function joinPieces(pieces: Piece[], lat: number, at?: Pt): LonLat[] | null {
  // draw every piece, each only inside its own tile, on one sheet of about 1 m cells and trace the edge
  const { tx: tx0, ty: ty0, ext } = pieces[0], all = pieces.flatMap((p) => p.rings.flat().map((q): Pt => [(p.tx - tx0) * ext + q[0], (p.ty - ty0) * ext + q[1]]));
  const x0 = Math.min(...all.map((q) => q[0])) - 1, y0 = Math.min(...all.map((q) => q[1])) - 1;
  const span = Math.max(Math.max(...all.map((q) => q[0])) - x0, Math.max(...all.map((q) => q[1])) - y0) + 2, step = Math.max(1, span / 2000);
  const w = Math.ceil(span / step), m = new Uint8Array(w * w);
  for (const p of pieces) {
    const ox = (p.tx - tx0) * ext, oy = (p.ty - ty0) * ext;
    fillRings(p.rings.map((r) => r.map(([x, y]): Pt => [(ox + x - x0) / step, (oy + y - y0) / step])), w, w, (i, j) => {
      const x = x0 + (i + 0.5) * step - ox, y = y0 + (j + 0.5) * step - oy;
      return x >= 0 && y >= 0 && x < ext && y < ext;
    }, m);
  }
  const start = at ? nearestSet(m, w, w, Math.floor(((at[0] - tx0) * ext - x0) / step), Math.floor(((at[1] - ty0) * ext - y0) / step), 3) : biggestPart(m, w, w);
  if (start < 0) return null;
  const unit = (metresPerPx(lat, FTW_ZOOM) * 256) / ext; // metres
  const ring = simplifyRing(traceMask(m, w, w, start), CORNER_TOL / unit / step);
  return ring.length < 3 ? null : ring.map(([x, y]) => pxToLonLat((tx0 + (x0 + x * step) / ext) * 256, (ty0 + (y0 + y * step) / ext) * 256, FTW_ZOOM));
}

/** A cell of the largest blob in the mask, or -1. */
function biggestPart(m: Uint8Array, w: number, h: number): number {
  const seen = new Uint8Array(w * h);
  let best = -1, most = 0;
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || seen[s]) continue;
    const st = [s];
    let n = 0;
    seen[s] = 1;
    while (st.length) {
      const k = st.pop()!, i = k % w;
      n++;
      for (const q of [i > 0 ? k - 1 : -1, i < w - 1 ? k + 1 : -1, k - w, k + w]) if (q >= 0 && q < w * h && m[q] && !seen[q]) { seen[q] = 1; st.push(q); }
    }
    if (n > most) { most = n; best = s; }
  }
  return best;
}

/** The Fields of The World outline under a point, or null. Pieces of a field cut by tile edges are joined. */
export async function ftwOutline(lon: number, lat: number, getTile: GetTile = ftwTile): Promise<FtwField | null> {
  const [px, py] = lonLatToPx(lon, lat, FTW_ZOOM), ux = px / 256, uy = py / 256;
  const tx0 = Math.floor(ux), ty0 = Math.floor(uy);
  const holds = (p: Piece) => {
    const x = (ux - p.tx) * p.ext, y = (uy - p.ty) * p.ext;
    let c = false;
    for (const r of p.rings) for (let k = 0, l = r.length - 1; k < r.length; l = k++)
      if (r[k][1] > y !== r[l][1] > y && x < ((r[l][0] - r[k][0]) * (y - r[k][1])) / (r[l][1] - r[k][1]) + r[k][0]) c = !c;
    return c;
  };
  const hit = (await readPieces(getTile, tx0, ty0)).filter(holds).sort((a, b) => b.score - a.score)[0];
  if (!hit) return null;

  // the rest of the field in the tiles it runs into
  const pieces = [hit], seen = new Set([`${tx0},${ty0}`]);
  for (let k = 0; k < pieces.length && seen.size < 12; k++) {
    const p = pieces[k], pts = p.rings.flat();
    for (const [dx, dy, over] of [[-1, 0, pts.some((q) => q[0] < 0)], [1, 0, pts.some((q) => q[0] > p.ext)], [0, -1, pts.some((q) => q[1] < 0)], [0, 1, pts.some((q) => q[1] > p.ext)]] as const) {
      const key = `${p.tx + dx},${p.ty + dy}`;
      if (!over || seen.has(key)) continue;
      seen.add(key);
      pieces.push(...(await readPieces(getTile, p.tx + dx, p.ty + dy)).filter((q) => q.id === p.id));
    }
  }
  const ring = joinPieces(pieces, lat, [ux, uy]);
  return ring && { score: hit.score, ring };
}

/** Every Fields of The World outline lying wholly inside a box (west, south, east, north), and how many more the box cuts. */
export async function ftwOutlines([west, south, east, north]: [number, number, number, number], getTile: GetTile = ftwTile): Promise<{ fields: FtwField[]; edge: number }> {
  const [x0, y0] = lonLatToPx(west, north, FTW_ZOOM).map((v) => v / 256), [x1, y1] = lonLatToPx(east, south, FTW_ZOOM).map((v) => v / 256);
  const tiles: Pt[] = [];
  for (let ty = Math.floor(y0); ty <= Math.floor(y1); ty++) for (let tx = Math.floor(x0); tx <= Math.floor(x1); tx++) tiles.push([tx, ty]);
  const byId = new Map<string, Piece[]>();
  for (const p of (await Promise.all(tiles.map(([tx, ty]) => readPieces(getTile, tx, ty)))).flat()) byId.set(p.id, [...(byId.get(p.id) ?? []), p]);
  const out = { fields: [] as FtwField[], edge: 0 };
  for (const pieces of byId.values()) {
    // tiles hold a little of their neighbours' ground too, so a field beside the tile can show up in it: count it once
    const pts = pieces.flatMap((p) => p.rings.flat().map(([x, y]): Pt => [p.tx + x / p.ext, p.ty + y / p.ext]));
    const ins = pts.filter(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1).length;
    if (!ins) continue;
    const ring = ins === pts.length ? joinPieces(pieces, (south + north) / 2) : null;
    if (ring) out.fields.push({ ring, score: Math.max(...pieces.map((p) => p.score)) }); else out.edge++;
  }
  return out;
}

function nearestSet(m: Uint8Array, w: number, h: number, ci: number, cj: number, r: number): number {
  let best = -1, bd = Infinity;
  for (let j = Math.max(0, cj - r); j <= Math.min(h - 1, cj + r); j++)
    for (let i = Math.max(0, ci - r); i <= Math.min(w - 1, ci + r); i++) {
      const d = (i - ci) ** 2 + (j - cj) ** 2;
      if (m[j * w + i] && d < bd) { bd = d; best = j * w + i; }
    }
  return best;
}

export interface Photo { w: number; h: number; rgba: Uint8ClampedArray; mPerPx: number }

/** Running mean (or maximum) over a (2r+1)² box. */
function box(src: Float32Array, w: number, h: number, r: number, max = false): Float32Array {
  const pass = (a: Float32Array, lines: number, len: number, sl: number, sk: number) => {
    const o = new Float32Array(a.length);
    for (let l = 0; l < lines; l++) for (let k = 0; k < len; k++) {
      let s = max ? -Infinity : 0, n = 0;
      for (let q = Math.max(0, k - r); q <= Math.min(len - 1, k + r); q++) { const v = a[l * sl + q * sk]; if (max) { if (v > s) s = v; } else s += v; n++; }
      o[l * sl + k * sk] = max ? s : s / n;
    }
    return o;
  };
  return pass(pass(src, h, w, w, 1), w, h, 1, w);
}

/**
 * The field round a tap on an air photo, as a ring in photo pixels; null when no clear edge closes round it.
 * Water-level idea: every pixel is as high as the sharpest edge near it. Raise the level from the tap and the flooded
 * patch grows; at a real field edge it stops growing for many levels, then spills. See snapField for the choice between patches.
 */
export function snapField(p: Photo, sx: number, sy: number): Snap | null {
  // looked at sharp and blurred: thin bunds show best sharp, fields with crop rows or clods only hold together blurred
  const px = (m: number) => Math.max(1, Math.round(m / p.mPerPx));
  const all = LOOKS.flatMap(([blur, gap]) => holdPatches(p, sx, sy, px(blur), px(gap)));
  // a block of fields between roads can hold longer than the field itself, so take the smallest that holds well
  const good = (q: Snap) => q.hold * q.solid ** 3, top = Math.max(0, ...all.map(good));
  return all.filter((q) => good(q) >= 0.5 * top).sort((a, b) => a.area - b.area)[0] ?? null;
}

export interface Snap { ring: Pt[]; /** levels the patch held for */ hold: number; /** share of its convex hull it fills */ solid: number; /** square pixels */ area: number }
/** Blur and the half width of gaps to close, in metres. */
const LOOKS = [[1, 1], [1, 2], [2, 1], [3, 1]];
/** 32 levels to a doubling of edge strength: a real edge is at least this many levels sharper than the ground inside it. */
const MIN_HOLD = 6;

function holdPatches(p: Photo, sx: number, sy: number, blur: number, gap: number): Snap[] {
  const { w, h } = p, N = w * h;
  const edge = new Float32Array(N);
  for (let c = 0; c < 3; c++) {
    let v: Float32Array = new Float32Array(N);
    for (let k = 0; k < N; k++) v[k] = p.rgba[k * 4 + c];
    v = box(box(v, w, h, blur), w, h, blur);
    for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) {
      const k = j * w + i, g = Math.hypot(v[k + 1] - v[k - 1], v[k + w] - v[k - w]);
      if (g > edge[k]) edge[k] = g;
    }
  }
  const wide = box(edge, w, h, gap, true), LEVELS = 256;
  // even steps in ratio, so a faint bund in a dim photo counts as much as a sharp one in a bright photo
  const px8 = Math.ceil(8 / p.mPerPx); // the outline must hold the tap, give or take a finger on the edge
  const lev = Uint8Array.from(wide, (e) => Math.min(LEVELS - 1, Math.max(0, Math.round(32 * Math.log2(1 + e)))));

  // start from the calmest pixel by the finger
  let s = -1;
  const reach = Math.round(6 / p.mPerPx), ci = Math.round(sx), cj = Math.round(sy);
  for (let j = Math.max(0, cj - reach); j <= Math.min(h - 1, cj + reach); j++) for (let i = Math.max(0, ci - reach); i <= Math.min(w - 1, ci + reach); i++) if (s < 0 || lev[j * w + i] < lev[s]) s = j * w + i;
  if (s < 0) return [];

  const when = new Int16Array(N).fill(-1), buckets: number[][] = Array.from({ length: LEVELS }, () => []);
  const size = new Float64Array(LEVELS);
  let n = 0, spill = LEVELS; // level at which the patch runs out of the photo
  when[s] = lev[s]; buckets[lev[s]].push(s);
  for (let l = 0; l < LEVELS && spill === LEVELS; l++) {
    const b = buckets[l];
    while (b.length) {
      const k = b.pop()!, i = k % w, j = (k - i) / w;
      n++;
      if (i <= gap || j <= gap || i >= w - 1 - gap || j >= h - 1 - gap) { spill = l; break; }
      for (const q of [k - 1, k + 1, k - w, k + w]) if (when[q] < 0) { when[q] = Math.max(l, lev[q]); buckets[when[q]].push(q); }
    }
    size[l] = n;
  }
  const a0 = MIN_FIELD / p.mPerPx ** 2;
  const found: Snap[] = [];
  for (let l = 0; l < spill; l++) {
    if (size[l] < a0) continue;
    let top = l;
    while (top + 1 < spill && size[top + 1] < size[l] * 1.1) top++;
    const hold = top - l + 1;
    if (hold < MIN_HOLD) continue;
    // the patch stops short of the edge by the reach of the blur, the slope and the gap closing: grow it back
    const m = new Float32Array(N);
    for (let k = 0; k < N; k++) if (when[k] >= 0 && when[k] <= top) m[k] = 1;
    const grown = Uint8Array.from(box(m, w, h, gap + blur + 1, true));
    // rub out spurs along tracks and bunds up to about 10 m wide
    const spur = Math.max(1, Math.round(5 / p.mPerPx)), core = box(Float32Array.from(grown, (v) => 1 - v), w, h, spur, true);
    const clean = Uint8Array.from(box(core.map((v) => 1 - v), w, h, spur, true)), at = nearestSet(clean, w, h, ci, cj, px8);
    l = top;
    if (at < 0) continue;
    const raw = traceMask(clean, w, h, at), area = polygonArea(raw), solid = area / polygonArea(convexHull(raw)), ring = simplifyRing(raw, PHOTO_TOL / p.mPerPx);
    if (area >= a0 && solid >= 0.8 && ring.length >= 3) found.push({ ring, hold, solid, area });
  }
  return found;
}

export interface Outline { ring: LonLat[]; from: 'ftw' | 'photo'; /** false: the user should check the corners */ sure: boolean; score?: number }

/** A well scored outline as it is; else the air photo; else the poor outline, marked as unsure. */
export async function chooseOutline(ftw: FtwField | null, photo: () => Promise<{ ring: LonLat[] } | null>): Promise<Outline | null> {
  if (ftw && ftw.score >= GOOD_SCORE) return { ring: ftw.ring, from: 'ftw', sure: true, score: ftw.score };
  const p = await photo().catch(() => null);
  if (p) return { ring: p.ring, from: 'photo', sure: false };
  return ftw && { ring: ftw.ring, from: 'ftw', sure: false, score: ftw.score };
}
