// One-page flood report: the flood map over the field, the dates used and the numbers.
import type { Grid } from '../core/grid';
import type { Units } from '../core/units';
import type { FloodResult, FloodStats, Scene } from '../core/flood';
import { type RadarScene, VH_WATER, VV_WATER } from '../core/radar';
import { floodColor } from './render';
import { put, textWidth } from '../core/pdfText';
import { dateText, tr } from '../core/i18n';

export interface FloodReportInput {
  g: Grid;
  mask: Uint8Array;
  result: FloodResult;
  stats: FloodStats;
  flood: Scene | RadarScene;
  dry: Scene | RadarScene | null;
  rise: number;
  ai: boolean; // water marked by the Prithvi model instead of the simple test
  fieldName: string;
  location: string;
  units: Units;
}

/** Flood classes over a grey hillshade, field only; long side about 600 px. */
export function floodMap(g: Grid, mask: Uint8Array, r: FloodResult | null): string {
  const { w, h, z, cell } = g;
  const scale = Math.max(1, Math.floor(600 / Math.max(w, h)));
  const small = document.createElement('canvas');
  small.width = w; small.height = h;
  const cx = small.getContext('2d')!;
  const img = cx.createImageData(w, h), o = img.data;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const k = j * w + i, q = k * 4;
      if (!mask[k] || Number.isNaN(z[k])) { o[q] = o[q + 1] = o[q + 2] = 255; o[q + 3] = 255; continue; }
      const zx = (z[Math.min(k + 1, j * w + w - 1)] - z[Math.max(k - 1, j * w)]) / (2 * cell);
      const zy = (z[Math.min(k + w, (h - 1) * w + i)] - z[Math.max(k - w, i)]) / (2 * cell);
      const sh = Math.max(0, Math.min(1, 0.75 + (-zx + zy) * 6)) || 0.75;
      const c = (r && floodColor(r.cls[k], r.depth[k], sh)) ?? [205 * sh + 30, 200 * sh + 30, 188 * sh + 30];
      o[q] = c[0]; o[q + 1] = c[1]; o[q + 2] = c[2]; o[q + 3] = 255;
    }
  cx.putImageData(img, 0, 0);
  const cv = document.createElement('canvas');
  cv.width = w * scale; cv.height = h * scale;
  const c2 = cv.getContext('2d')!;
  c2.imageSmoothingEnabled = false;
  c2.drawImage(small, 0, 0, w * scale, h * scale);
  return cv.toDataURL('image/png');
}

const pct = (v: number) => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : '-');
const day = (s: { date: string }) => dateText(new Date(`${s.date}T00:00:00Z`), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export async function floodReportPdf(inp: FloodReportInput): Promise<Blob> {
  const { g, mask, result, stats: s, units: U } = inp;
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const W = 210, M = 14;
  const NAVY: [number, number, number] = [18, 60, 120];
  const made = dateText(new Date(), { year: 'numeric', month: 'short', day: 'numeric' });
  doc.setFillColor(...NAVY); doc.rect(0, 0, W, 20, 'F');
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
  put(doc, tr('Flood map'), M, 13);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  put(doc, `${inp.fieldName}  ·  ${made}`, W - M, 9, { align: 'right' });
  doc.text(inp.location, W - M, 14, { align: 'right' });
  doc.setTextColor(20, 22, 26);

  const radar = 'vv' in inp.flood, sat = radar ? tr('Sentinel-1 radar') : 'Sentinel-2';
  let y = 28;
  doc.setFontSize(10);
  // radar picture names are long, so they are printed smaller to stay on the page
  if (radar) doc.setFontSize(7.5);
  put(doc, tr('Flood picture: {0}, {1} ({2}).', sat, day(inp.flood), inp.flood.id), M, y); y += 5;
  put(doc, inp.dry ? tr('Dry picture: {0}, {1} ({2}).', sat, day(inp.dry), inp.dry.id) : tr('No dry picture: all water seen counts as flood.'), M, y); y += 7;

  const mw = W - 2 * M, mh = Math.min(120, (mw * g.h) / g.w), mwUsed = (mh * g.w) / g.h;
  doc.addImage(floodMap(g, mask, result), 'PNG', M + (mw - mwUsed) / 2, y, mwUsed, mh);
  y += mh + 4;
  const key: [string, [number, number, number], boolean][] = [
    [tr('flood (darker = deeper)'), [40, 120, 235], true], [tr('river or pond'), [16, 44, 120], !!inp.dry],
    [tr('would flood if {0} higher', U.depth(inp.rise)), [245, 165, 40], inp.rise > 0], [tr('cloud'), [214, 216, 220], !radar],
  ];
  doc.setFontSize(8);
  let x = M;
  for (const [label, c, on] of key) {
    if (!on) continue;
    doc.setFillColor(...c); doc.rect(x, y - 2.6, 3.4, 3.4, 'F'); put(doc, label, x + 5, y); x += textWidth(doc, label) + 12;
  }
  y += 8;

  const rows: [string, string][] = [
    [tr('Field area'), `${U.area(s.fieldArea)} ${U.areaUnit}`],
    [radar ? tr('Seen by the radar') : tr('Seen by the satellite (not cloud)'), `${U.area(s.seenArea)} ${U.areaUnit} (${pct(s.fieldArea ? s.seenArea / s.fieldArea : NaN)})`],
    [tr('Flooded'), tr('{0} ({1} of what was seen)', `${U.area(s.floodArea)} ${U.areaUnit}`, pct(s.floodShare))],
  ];
  if (inp.dry) rows.push([tr('River or pond (water on both dates)'), `${U.area(s.permArea)} ${U.areaUnit}`]);
  rows.push([tr('Average water depth'), Number.isFinite(s.meanDepth) ? U.depth(s.meanDepth) : '-'], [tr('Deepest water'), Number.isFinite(s.maxDepth) ? U.depth(s.maxDepth) : '-']);
  if (inp.rise > 0) rows.push([tr('Would flood if the water were {0} higher', U.depth(inp.rise)), `${U.area(s.riskArea)} ${U.areaUnit}`]);
  if (Number.isFinite(s.lowSpotShare)) rows.push([tr('Flooded ground in low spots (Drainage tab)'), pct(s.lowSpotShare)], [tr('Low spots that flooded'), pct(s.pondCaught)]);
  doc.setFontSize(10);
  for (const [k, v] of rows) {
    doc.setDrawColor(225, 228, 232); doc.line(M, y + 1.8, W - M, y + 1.8);
    put(doc, k, M, y); doc.setFont('helvetica', 'bold'); put(doc, v, W - M, y, { align: 'right' }); doc.setFont('helvetica', 'normal');
    y += 6.5;
  }
  y += 4;
  doc.setFontSize(8); doc.setTextColor(90, 94, 100);
  const notes = [
    radar ? tr('How it works: radar echoes (10 m pixels, evened out over 50 m) are water where both channels are dark: VV below {0} dB and VH below {1} dB. Radar sees through cloud and at night.', VV_WATER, VH_WATER) : inp.ai ? tr('How it works: water is marked by an AI model, Prithvi-EO-2.0 (IBM and NASA) trained on the Sen1Floods11 flood maps, on 10 m pixels. Cloud and cloud shadow come from Sentinel-2\'s own scene classification and are left out.') : tr('How it works: each 20 m pixel is water when it reflects more green light than short-wave infrared (MNDWI above 0). Cloud and cloud shadow are left out.'),
    tr('Water level: for each flooded patch, the middle (median) ground height along its edge. Depth is that level minus the ground height of each cell.'),
    radar ? tr('Limits: edges are rough and narrow channels are missed. Smooth dry soil and flooded rice paddies can read as flood; wind on the water, standing crops and trees can hide it. Depth is only as good as the elevation data; satellite DEMs count trees and buildings as ground.') : tr('Limits: {0} m pixels make edges rough and miss narrow channels. Water under crops or trees can read as dry. Depth is only as good as the elevation data; satellite DEMs count trees and buildings as ground.', inp.ai ? 10 : 20),
    radar ? tr('Pictures: contains modified Copernicus Sentinel-1 data, terrain corrected (RTC) by Catalyst and served by Microsoft Planetary Computer.') : tr('Pictures: Copernicus Sentinel-2 data, processed to L2A by ESA, served from the AWS open data copy by Element 84.'),
  ];
  for (const t of notes) { y += put(doc, t, M, y, { maxW: W - 2 * M }) + 1.8; }
  return doc.output('blob');
}
