import { Grid, Pt } from './grid';
import { units, YD3, type UnitSystem } from './units';
import { tr } from './i18n';

export interface Haul {
  cut: number; // m³ to dig
  fill: number; // m³ to place
  /** Average haul distance (m) per m³ of cut, from a block-by-block nearest-first matching of cut to fill. */
  distance: number;
  /** Block size used, m. */
  block: number;
}

/**
 * Haul estimate for a design surface (z per cell). The field is split into square blocks;
 * cut and fill inside a block cancel and travel half a block. The rest is matched block to
 * block, closest pairs first (a greedy answer to the transport problem, close to the
 * shortest total haul for field levelling). Leftover cut (the ratio excess) is spread in place.
 */
export function haulEstimate(g: Grid, mask: Uint8Array, surf: Float32Array, block = 20): Haul {
  const ca = g.cell * g.cell;
  // keep to about 1,200 blocks: the pairing below grows with the square of the block count
  let n = 0;
  for (let k = 0; k < mask.length; k++) n += mask[k];
  block = Math.max(block, Math.sqrt((n * ca) / 1200));
  const b = Math.max(1, Math.round(block / g.cell));
  const bw = Math.ceil(g.w / b), bh = Math.ceil(g.h / b);
  const cutB = new Float64Array(bw * bh), fillB = new Float64Array(bw * bh);
  const sx = new Float64Array(bw * bh), sy = new Float64Array(bw * bh), sn = new Float64Array(bw * bh);
  let cut = 0, fill = 0;
  for (let j = 0; j < g.h; j++)
    for (let i = 0; i < g.w; i++) {
      const k = j * g.w + i;
      if (!mask[k]) continue;
      const d = (g.z[k] - surf[k]) * ca;
      const kb = Math.floor(j / b) * bw + Math.floor(i / b);
      sx[kb] += g.x0 + (i + 0.5) * g.cell; sy[kb] += g.yTop - (j + 0.5) * g.cell; sn[kb]++;
      if (d > 0) { cut += d; cutB[kb] += d; } else { fill -= d; fillB[kb] -= d; }
    }
  let work = 0; // m³·m
  const half = (b * g.cell) / 2;
  const src: number[] = [], dst: number[] = [];
  const net = new Float64Array(bw * bh);
  for (let kb = 0; kb < net.length; kb++) {
    if (!sn[kb]) continue;
    work += Math.min(cutB[kb], fillB[kb]) * half;
    net[kb] = cutB[kb] - fillB[kb];
    if (net[kb] > 0) src.push(kb); else if (net[kb] < 0) dst.push(kb);
  }
  const pos = (kb: number): Pt => [sx[kb] / sn[kb], sy[kb] / sn[kb]];
  const np = src.length * dst.length;
  const dist = new Float64Array(np), order = new Uint32Array(np);
  let p = 0;
  for (const a of src) { const pa = pos(a); for (const c of dst) { const pc = pos(c); dist[p] = Math.hypot(pa[0] - pc[0], pa[1] - pc[1]); order[p] = p; p++; } }
  order.sort((u, v) => dist[u] - dist[v]);
  const nd = dst.length;
  for (let q = 0; q < np; q++) {
    const o = order[q], a = src[Math.floor(o / nd)], c = dst[o % nd];
    const v = Math.min(net[a], -net[c]);
    if (v <= 0) continue;
    work += v * dist[o];
    net[a] -= v; net[c] += v;
  }
  return { cut, fill, distance: cut > 0 ? work / cut : 0, block: b * g.cell };
}

export interface HaulRates {
  /** Cost to dig, carry the first 100 m and spread, per m³ of cut. */
  perM3: number;
  /** Extra cost per m³ for every further 100 m of haul. */
  per100m: number;
  /** Machine output in m³ per hour, for a time estimate. */
  m3PerHour: number;
}

export function haulCost(h: Haul, r: HaulRates) {
  const extra = Math.max(0, h.distance - 100) / 100;
  const unit = r.perM3 + r.per100m * extra;
  return { unit, total: unit * h.cut, hours: r.m3PerHour > 0 ? h.cut / r.m3PerHour : NaN };
}

// ---- units for haul rates
// Rates are always kept in metric (per m³, per 100 m, m³/hour). The units only change how they are typed and shown.

/** Units for the haul cost inputs: 'auto' follows the app's display units (what saves made before this choice existed get). */
export type HaulUnits = 'auto' | UnitSystem;

export interface HaulSettings extends HaulRates {
  units: HaulUnits;
  currency: string;
}

export const HAUL_CURRENCIES = ['$', '₹', '€', '£'] as const;
export const DEFAULT_HAUL: HaulSettings = { units: 'auto', currency: '$', perM3: 2.5, per100m: 0.6, m3PerHour: 120 };

/** The unit system the haul inputs and result use. */
export const haulSystem = (u: HaulUnits, display: UnitSystem): UnitSystem => (u === 'auto' ? display : u);

/** Haul settings read back from a save or file, or undefined if missing or not valid (storage can be edited). */
export function validHaulSettings(x: unknown): HaulSettings | undefined {
  const q = x as HaulSettings;
  if (!q || typeof q !== 'object') return undefined;
  if (q.units !== 'auto' && q.units !== 'us' && q.units !== 'metric') return undefined;
  if (!(HAUL_CURRENCIES as readonly string[]).includes(q.currency)) return undefined;
  const ok = (v: unknown, min: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v < 1e9;
  if (!ok(q.perM3, 0) || !ok(q.per100m, 0) || !ok(q.m3PerHour, 1e-6)) return undefined;
  return { units: q.units, currency: q.currency, perM3: q.perM3, per100m: q.per100m, m3PerHour: q.m3PerHour };
}

export interface HaulField {
  key: keyof HaulRates;
  label: string;
  min: number;
  step: number;
  /** Stored metric value to the number shown in the box. */
  show: (metric: number) => number;
  /** Number typed in the box to the stored metric value. */
  store: (typed: number) => number;
}

/** The haul rate inputs for a unit system, with their conversions to and from the stored metric values. */
export function haulFields(sys: UnitSystem): HaulField[] {
  if (sys === 'us')
    return [
      { key: 'm3PerHour', label: tr('Machine yd³/hour'), min: 1, step: 1, show: (v) => Math.round(v / YD3), store: (t) => Math.max(1, t) * YD3 },
      { key: 'perM3', label: tr('Cost per yd³ (first 328 ft)'), min: 0, step: 0.05, show: (v) => +(v * YD3).toFixed(2), store: (t) => Math.max(0, t) / YD3 },
      { key: 'per100m', label: tr('Extra per yd³ per 328 ft'), min: 0, step: 0.05, show: (v) => +(v * YD3).toFixed(2), store: (t) => Math.max(0, t) / YD3 },
    ];
  return [
    { key: 'm3PerHour', label: tr('Machine m³/hour'), min: 1, step: 1, show: (v) => Math.round(v), store: (t) => Math.max(1, t) },
    { key: 'perM3', label: tr('Cost per m³ (first 100 m)'), min: 0, step: 0.1, show: (v) => +v.toFixed(2), store: (t) => Math.max(0, t) },
    { key: 'per100m', label: tr('Extra per m³ per 100 m'), min: 0, step: 0.1, show: (v) => +v.toFixed(2), store: (t) => Math.max(0, t) },
  ];
}

/** One line on the haul result, in the haul units, for the panel, the report and the summary export. */
export function haulText(h: Haul, s: HaulSettings, display: UnitSystem): string {
  const U = units(haulSystem(s.units, display));
  const c = haulCost(h, s);
  const n0 = (v: number) => Math.round(v).toLocaleString('en-US');
  const unit = c.unit * (U.sys === 'us' ? YD3 : 1);
  return tr('{0} {1} moved an average {2}; about {3}{4} at {5}{6}/{7}{8}', U.vol(h.cut), U.volUnit, U.dist(h.distance), s.currency, n0(c.total), s.currency, unit.toFixed(2), U.volUnit, Number.isFinite(c.hours) ? tr(', {0} machine hours', n0(c.hours)) : '');
}
