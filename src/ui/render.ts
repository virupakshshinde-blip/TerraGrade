import type { Grid } from '../core/grid';

export type Layer = 'elevation' | 'elevshade' | 'slope' | 'cutfill' | 'ponding' | 'hillshade' | 'watershed' | 'wet' | 'flood' | 'crop' | 'run' | 'topsoil';
/** The Rendering choices in the left panel. Contour modes draw flat colour plus USGS-style contour lines. */
export type Rendering = 'relief' | 'elevshade' | 'elevflat' | 'slope' | 'contour2' | 'contour5';
export const RENDERINGS: [Rendering, string][] = [
  ['relief', 'Shaded relief (gray)'], ['elevshade', 'Color elevation + shading'], ['elevflat', 'Color elevation (flat)'],
  ['slope', 'Slope (shaded)'], ['contour2', 'Contours, 2 ft (USGS)'], ['contour5', 'Contours, 5 ft (USGS)'],
];
export const renderingLayer = (r: Rendering): Layer => (r === 'relief' ? 'hillshade' : r === 'elevshade' ? 'elevshade' : r === 'slope' ? 'slope' : 'elevation');

export interface Sun { azimuth: number; altitude: number; exaggerate: number }
export const DEFAULT_SUN: Sun = { azimuth: 315, altitude: 45, exaggerate: 3 };

/** Hillshade (0..1) and slope (%) of a raw height array with pixel size `cell` metres. */
export function shadeArray(z: ArrayLike<number>, w: number, h: number, cell: number, sun: Sun = DEFAULT_SUN) {
  const sh = new Float32Array(w * h), sl = new Float32Array(w * h);
  const az = (sun.azimuth * Math.PI) / 180, alt = (sun.altitude * Math.PI) / 180;
  const lx = Math.sin(az) * Math.cos(alt), ly = Math.cos(az) * Math.cos(alt), lz = Math.sin(alt);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const k = j * w + i, c = z[k];
      const g = (ii: number, jj: number) => { const v = z[Math.min(h - 1, Math.max(0, jj)) * w + Math.min(w - 1, Math.max(0, ii))]; return Number.isFinite(v) ? v : c; };
      const dzdx = (g(i + 1, j) - g(i - 1, j)) / (2 * cell), dzdy = (g(i, j - 1) - g(i, j + 1)) / (2 * cell);
      sl[k] = Math.hypot(dzdx, dzdy) * 100;
      const nx = -dzdx * sun.exaggerate, ny = -dzdy * sun.exaggerate;
      const v = (nx * lx + ny * ly + lz) / Math.hypot(nx, ny, 1);
      sh[k] = Number.isFinite(v) ? Math.max(0, v) : 0.5;
    }
  return { shade: sh, slope: sl };
}

/** Blue → cyan → green → yellow → orange → red, the usual lidar ramp. */
export const LIDAR_STOPS: [number, number, number][] = [[44, 62, 150], [38, 128, 196], [80, 196, 178], [168, 220, 120], [250, 222, 112], [242, 132, 60], [196, 28, 52]];
export function lidarColor(t: number): [number, number, number] {
  t = Math.min(1, Math.max(0, t)) * (LIDAR_STOPS.length - 1);
  const i = Math.min(LIDAR_STOPS.length - 2, Math.floor(t)), f = t - i, a = LIDAR_STOPS[i], b = LIDAR_STOPS[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}
/** One pixel for a rendering mode; low/high are the colour range in metres. */
export function pixel(mode: Rendering, z: number, shade: number, slopePct: number, low: number, high: number): [number, number, number] {
  if (mode === 'relief') { const v = 40 + 205 * shade; return [v, v, v]; }
  if (mode === 'slope') { const t = Math.min(1, slopePct / 6); const c = lidarColor(t); const s = 0.55 + 0.45 * shade; return [c[0] * s, c[1] * s, c[2] * s]; }
  const c = lidarColor((z - low) / Math.max(1e-6, high - low));
  if (mode === 'elevshade') { const s = 0.45 + 0.65 * shade; return [Math.min(255, c[0] * s), Math.min(255, c[1] * s), Math.min(255, c[2] * s)]; }
  return c;
}

export function hillshade(g: Grid, exaggerate = 30): Float32Array {
  const { w, h, z, cell } = g;
  const out = new Float32Array(w * h);
  // light from the north-west, 45° up
  const az = (315 * Math.PI) / 180, alt = Math.PI / 4;
  const lx = Math.sin(az) * Math.cos(alt), ly = Math.cos(az) * Math.cos(alt), lz = Math.sin(alt);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const k = j * w + i;
      const zl = z[j * w + Math.max(0, i - 1)], zr = z[j * w + Math.min(w - 1, i + 1)];
      const zu = z[Math.max(0, j - 1) * w + i], zd = z[Math.min(h - 1, j + 1) * w + i];
      const dzdx = ((zr - zl) / (2 * cell)) * exaggerate, dzdy = ((zu - zd) / (2 * cell)) * exaggerate;
      const nx = -dzdx, ny = -dzdy, nz = 1;
      const len = Math.hypot(nx, ny, nz);
      const v = (nx * lx + ny * ly + nz * lz) / len;
      out[k] = Number.isNaN(v) ? 0.5 : Math.max(0, v);
    }
  return out;
}

type RGB = [number, number, number];
// fill (positive design − existing) blue, cut red
export const CUT: RGB = [178, 58, 38];
export const FILL: RGB = [32, 102, 178];

export function elevColor(t: number): RGB { return lidarColor(t); }

export function cutFillColor(d: number, range: number): RGB {
  const t = Math.min(1, Math.abs(d) / range);
  const c = d > 0 ? FILL : CUT;
  const white: RGB = [246, 244, 238];
  return [white[0] + (c[0] - white[0]) * t, white[1] + (c[1] - white[1]) * t, white[2] + (c[2] - white[2]) * t];
}

export interface RenderInput {
  g: Grid;
  layer: Layer;
  shade: Float32Array;
  mask: Uint8Array | null;
  zmin: number;
  zmax: number;
  cutfill: Float32Array | null;
  cfRange: number;
  depth: Float32Array | null;
  slope?: Float32Array;
  basins?: Int32Array | null;
  /** 'wet': hours until each cell dries after a big rain, and the hour shown. */
  dryT?: Float32Array | null;
  wetHour?: number;
  /** 'flood': map classes (F_* from core/flood) and water depth per cell. */
  flood?: Uint8Array | null;
  floodDepth?: Float32Array | null;
  /** 'crop': greenness (NDVI, NaN = not seen) and, when weak spots are shown, the class of each cell (C_* from core/cropHealth). */
  crop?: Float32Array | null;
  cropCls?: Uint8Array | null;
  /** 'topsoil': what the cut leaves (classes from core/topsoil). */
  topsoil?: Uint8Array | null;
  /** 'run': seconds until irrigation water reaches each cell (NaN = never), and the moment shown. */
  runT?: Float32Array | null;
  runSec?: number;
}

/** Greenness on the map: one hue, pale (bare) to deep green (dense crop). */
export function greenColor(ndvi: number): RGB {
  const t = Math.max(0, Math.min(1, (ndvi - 0.1) / 0.75));
  return [244 - 236 * t, 240 - 158 * t, 214 - 176 * t];
}
export const CROP_CLASS_COLOR: Record<number, RGB> = { 1: [8, 110, 62], 2: [245, 165, 40], 3: [208, 59, 59] };
/** Topsoil map: pale where nothing is lost, darker the more goes (1 kept … 4 all cut off). */
export const TOPSOIL_COLOR: Record<number, RGB> = { 1: [196, 214, 200], 2: [250, 222, 112], 3: [238, 124, 48], 4: [150, 20, 38] };

/** Flood map colours: flood (deeper is darker), river/pond, would flood, cloud. */
export function floodColor(cls: number, depth: number, shade: number): RGB | null {
  if (cls === 3) { const t = Number.isNaN(depth) ? 0.4 : Math.min(1, depth / 1.5); return [70 - 50 * t, 150 - 60 * t, 250 - 25 * t]; }
  if (cls === 2) return [16, 44, 120];
  if (cls === 5) return [245, 165 - 40 * Math.min(1, (depth || 0) / 0.5), 40];
  if (cls === 4) { const v = 200 + 25 * shade; return [v, v + 2, v + 6]; }
  return null;
}

/** Water run test: watered, water still to come, never watered. */
export const RUN_WET: RGB = [40, 120, 235], RUN_WAIT: RGB = [226, 220, 206], RUN_DRY: RGB = [235, 130, 45];

export function renderImage(r: RenderInput): ImageData {
  const { g, layer, shade } = r;
  const img = new ImageData(g.w, g.h);
  const d = img.data;
  for (let k = 0; k < g.w * g.h; k++) {
    let c: RGB;
    const inside = !r.mask || r.mask[k];
    if (Number.isNaN(g.z[k])) { d[k * 4 + 3] = 0; continue; }
    if (layer === 'hillshade') {
      const v = 70 + 170 * shade[k];
      c = [v, v * 0.98, v * 0.94];
    } else if (layer === 'elevation') {
      c = pixel('elevflat', g.z[k], shade[k], 0, r.zmin, r.zmax);
    } else if (layer === 'elevshade') {
      c = pixel('elevshade', g.z[k], shade[k], 0, r.zmin, r.zmax);
    } else if (layer === 'slope') {
      c = pixel('slope', g.z[k], shade[k], r.slope ? r.slope[k] : 0, r.zmin, r.zmax);
    } else if (layer === 'watershed' && r.basins) {
      const b = r.basins[k];
      const hue = ((b * 137.508) % 360) / 360;
      const q = (n: number) => { const t = (n + hue * 12) % 12; return 0.5 - 0.4 * Math.max(-1, Math.min(t - 3, 9 - t, 1)); };
      const v = 0.65 + 0.35 * shade[k];
      c = b < 0 ? [90, 90, 90] : [q(0) * 255 * v, q(8) * 255 * v, q(4) * 255 * v];
    } else if (layer === 'cutfill' && r.cutfill && !Number.isNaN(r.cutfill[k])) {
      c = cutFillColor(r.cutfill[k], r.cfRange).map((v) => v * (0.8 + 0.2 * shade[k])) as RGB;
    } else if (layer === 'ponding' && r.depth) {
      // elevation colours, with standing water in pale cyan on top (deeper is more solid)
      c = pixel('elevflat', g.z[k], shade[k], 0, r.zmin, r.zmax);
      const dep = r.depth[k];
      if (dep > 0.03 && inside) {
        const a = 0.6 + 0.35 * Math.min(1, dep / 0.3);
        c = [c[0] * (1 - a) + 125 * a, c[1] * (1 - a) + 222 * a, c[2] * (1 - a) + 255 * a];
      }
    } else {
      const v = 70 + 170 * shade[k];
      c = [v, v, v];
    }
    if (layer === 'wet' && r.dryT) {
      // still-wet ground in blue, fading out as it dries; dry ground lets the imagery through
      const t = r.dryT[k], hr = r.wetHour ?? 0;
      const a = Number.isNaN(t) || !inside ? 0 : Math.max(0, Math.min(1, (t - hr) / Math.max(1, 0.25 * t)));
      d[k * 4] = 52 + 30 * shade[k]; d[k * 4 + 1] = 116 + 40 * shade[k]; d[k * 4 + 2] = 232; d[k * 4 + 3] = Math.round(225 * a);
      continue;
    }
    if (layer === 'flood' && r.flood) {
      const v = 70 + 170 * shade[k];
      const f = floodColor(r.flood[k], r.floodDepth ? r.floodDepth[k] : NaN, shade[k]);
      c = f ? (f.map((x) => x * (0.82 + 0.18 * shade[k])) as RGB) : [v, v * 0.98, v * 0.94];
    }
    if (layer === 'crop' && r.crop) {
      const v = r.crop[k], cc = r.cropCls ? CROP_CLASS_COLOR[r.cropCls[k]] : undefined;
      c = Number.isNaN(v) ? [200, 202, 206] : cc ?? greenColor(v);
    }
    if (layer === 'topsoil' && r.topsoil?.[k]) c = TOPSOIL_COLOR[r.topsoil[k]].map((x) => x * (0.85 + 0.15 * shade[k])) as RGB;
    if (layer === 'run' && r.runT) {
      const t = r.runT[k], v = 0.8 + 0.2 * shade[k];
      c = (Number.isNaN(t) ? RUN_DRY : t <= (r.runSec ?? 0) ? RUN_WET : RUN_WAIT).map((x) => x * v) as RGB;
    }
    if (!inside && layer !== 'hillshade') c = c.map((v) => v * 0.55 + 40) as RGB;
    d[k * 4] = c[0]; d[k * 4 + 1] = c[1]; d[k * 4 + 2] = c[2]; d[k * 4 + 3] = 255;
  }
  return img;
}
