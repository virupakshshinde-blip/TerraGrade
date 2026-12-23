// District flood report: the flood map with village outlines, the totals, sub-districts, and the worst-hit villages.
import type { Units } from '../core/units';
import { addUp, bySubdistrict, DGrid, HIT_SHARE, mercX, mercY, paddyWeeks, sortVillages, TOO_MANY, Village } from '../core/district';
import { bigArea, classCanvas, dateList, DistrictResult } from './DistrictPanel';
import { put, textWidth } from '../core/pdfText';
import { dateText, tr } from '../core/i18n';

const TOP = 40;

function mapPicture(g: DGrid, cls: Uint8Array, vs: Village[]): string {
  const s = 1500 / Math.max(g.w, g.h), c = document.createElement('canvas');
  c.width = Math.round(g.w * s); c.height = Math.round(g.h * s);
  const cx = c.getContext('2d')!;
  cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, c.width, c.height);
  cx.beginPath();
  for (const v of vs) for (const p of v.polys) for (const ring of p) {
    ring.forEach(([lon, lat], n) => { const x = ((mercX(lon) - g.x0) / g.cell) * s, y = ((g.yTop - mercY(lat)) / g.cell) * s; if (n) cx.lineTo(x, y); else cx.moveTo(x, y); });
    cx.closePath();
  }
  cx.fillStyle = '#f1ede0'; cx.fill('evenodd');
  cx.imageSmoothingEnabled = s < 1;
  cx.drawImage(classCanvas(g, cls), 0, 0, c.width, c.height);
  cx.strokeStyle = 'rgba(70,70,70,0.45)'; cx.lineWidth = 0.8; cx.stroke();
  return c.toDataURL('image/jpeg', 0.9);
}

const pct = (v: number) => (!Number.isFinite(v) ? '-' : v > 0 && v < 0.01 ? '<1%' : `${Math.round(v * 100)}%`);

export async function districtReportPdf(r: DistrictResult, vs: Village[], name: string, U: Units): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const W = 210, H = 297, M = 14, g = r.g, t = addUp(name, r.rows);
  const day = (d: string) => dateText(new Date(`${d}T00:00:00Z`), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  doc.setFillColor(18, 60, 120); doc.rect(0, 0, W, 20, 'F');
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
  put(doc, tr('District flood map: {0}', name.slice(0, 32)), M, 13);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  put(doc, r.stateName, W - M, 9, { align: 'right' });
  put(doc, tr('{0} to {1}', day(r.ranges.flood[0]), day(r.ranges.flood[1])), W - M, 14, { align: 'right' });
  doc.setTextColor(20, 22, 26);
  let y = 26;
  const mw = W - 2 * M, mh = Math.min(135, (mw * g.h) / g.w), used = (mh * g.w) / g.h;
  doc.addImage(mapPicture(g, r.run.cls, vs), 'JPEG', M + (mw - used) / 2, y, used, mh);
  y += mh + 5;
  doc.setFontSize(8);
  let x = M;
  const key: [string, [number, number, number]][] = [[tr('flood'), [40, 120, 235]], ...(r.useDry ? [[tr('river or pond (also water in the dry dates)'), [16, 44, 120]] as [string, [number, number, number]]] : []), [tr('never seen (cloud)'), [225, 226, 228]]];
  for (const [label, c] of key) { doc.setFillColor(...c); doc.rect(x, y - 2.6, 3.4, 3.4, 'F'); put(doc, label, x + 5, y); x += textWidth(doc, label) + 12; }
  y += 8;
  const area = (m2: number) => `${bigArea(m2, U)} ${U.areaUnit}`;
  doc.setFontSize(10);
  const facts: [string, string][] = [
    [tr('Flooded'), tr('{0} ({1} of what was seen)', area(t.flood), pct(t.share))],
    [tr('Villages {0}% or more flooded', HIT_SHARE * 100), tr('{0} of {1}', t.hit, t.villages)],
    [tr('Area of all villages'), area(t.area)],
    [tr('Never seen, under cloud in every picture'), pct(1 - t.seenShare)],
  ];
  if (r.useDry) facts.splice(2, 0, [tr('River or pond'), area(t.perm)]);
  for (const [k, v] of facts) {
    doc.setDrawColor(225, 228, 232); doc.line(M, y + 1.8, W - M, y + 1.8);
    put(doc, k, M, y); doc.setFont('helvetica', 'bold'); put(doc, v, W - M, y, { align: 'right' }); doc.setFont('helvetica', 'normal');
    y += 6.5;
  }
  y += 2;
  const para = (s: string) => { const lines = Math.ceil(textWidth(doc, s) / (W - 2 * M) + 0.3); if (y + lines * doc.getFontSize() * 0.47 > H - 12) { doc.addPage(); y = 20; } y += put(doc, s, M, y, { maxW: W - 2 * M }) + 1.5; };
  doc.setFontSize(8);
  if (paddyWeeks(r.ranges.flood) || t.hit > TOO_MANY * t.villages) { doc.setTextColor(180, 60, 10); para(tr('Read with care: these dates or results point to paddy planting. Planted fields stand in water and are counted as flood here.')); }
  doc.setTextColor(90, 94, 100);
  para(tr('Flood pictures: Sentinel-2, {0}.', dateList(r.run.flood)));
  if (r.useDry) para(tr('Dry pictures: Sentinel-2, {0}.', dateList(r.run.dry)));
  para(tr('How it works: each {0} m pixel is water when it reflects more green light than short-wave infrared (MNDWI above 0) and is dark in near infrared (below 0.2, which rules out fog and thin cloud); cloud and cloud shadow are left out. Water in any flood picture counts as flood, unless the same place is water in at least half of the dry pictures.', g.res));
  para(tr('Limits: standing water in paddy fields and ponds that dry out by spring count as flood. Water under crops or trees can read as dry. A guide, not an official damage survey.'));
  para(tr('Contains modified Copernicus Sentinel-2 data, processed to L2A by ESA, served by Element 84 on AWS. Village outlines: {0}.', r.outlines));

  type Row = { name: string; sub: string; area: number; flood: number; share: number; seenShare: number };
  const table = (title: string, rows: Row[], second: string) => {
    const cols = [M, M + 66, M + 122, M + 150, M + 167, W - M];
    const head = () => {
      doc.setTextColor(20, 22, 26); doc.setFont('helvetica', 'bold'); doc.setFontSize(12); put(doc, title, M, y); y += 7; doc.setFontSize(8.5);
      put(doc, tr('Name'), cols[0], y); put(doc, second, cols[1], y); put(doc, tr('Area ({0})', U.areaUnit), cols[2], y, { align: 'right' }); put(doc, tr('Flooded ({0})', U.areaUnit), cols[3], y, { align: 'right' }); put(doc, tr('Share'), cols[4], y, { align: 'right' }); put(doc, tr('Seen'), cols[5], y, { align: 'right' });
      doc.setFont('helvetica', 'normal'); y += 1.8; doc.setDrawColor(150, 154, 160); doc.line(M, y, W - M, y); y += 4;
    };
    const all = rows.length * 4.7 + 13;
    if (y + (all < H - 34 ? all : 30) > H - 14) { doc.addPage(); y = 20; } // a table that fits on one page stays whole
    head();
    for (const q of rows) {
      if (y > H - 14) { doc.addPage(); y = 20; head(); }
      put(doc, q.name.slice(0, 36), cols[0], y, { maxW: 64, oneLine: true }); put(doc, q.sub.slice(0, 26), cols[1], y, { maxW: 40, oneLine: true });
      put(doc, bigArea(q.area, U), cols[2], y, { align: 'right' }); put(doc, bigArea(q.flood, U), cols[3], y, { align: 'right' });
      put(doc, pct(q.share), cols[4], y, { align: 'right' }); put(doc, pct(q.seenShare), cols[5], y, { align: 'right' });
      y += 4.7;
    }
    y += 6;
  };
  doc.addPage(); y = 20;
  const subs = bySubdistrict(r.rows);
  if (subs.length > 1) table(tr('By sub-district'), subs.map((s) => ({ ...s, sub: tr('{0} of {1}', s.hit, s.villages) })), tr('Villages {0}%+ flooded', HIT_SHARE * 100));
  const top = sortVillages(r.rows, 'flood').filter((q) => q.flood > 0).slice(0, TOP);
  if (top.length) table(tr('{0} villages with the most flooded ground', top.length), top, tr('Sub-district'));
  for (let k = 1, n = doc.getNumberOfPages(); k <= n; k++) { doc.setPage(k); doc.setFontSize(8); doc.setTextColor(120, 124, 130); put(doc, tr('TerraGrade · page {0} of {1}', k, n), W - M, H - 7, { align: 'right' }); }
  return doc.output('blob');
}
