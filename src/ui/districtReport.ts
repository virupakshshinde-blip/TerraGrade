// District flood report: the flood map with village outlines, the totals, sub-districts, and the worst-hit villages.
import type { Units } from '../core/units';
import { pdfSafe } from '../core/report';
import { addUp, bySubdistrict, DGrid, HIT_SHARE, mercX, mercY, paddyWeeks, sortVillages, TOO_MANY, Village } from '../core/district';
import { bigArea, classCanvas, dateList, DistrictResult } from './DistrictPanel';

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
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, H = 297, M = 14, g = r.g, t = addUp(name, r.rows);
  const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  doc.setFillColor(18, 60, 120); doc.rect(0, 0, W, 20, 'F');
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
  doc.text(pdfSafe(`District flood map: ${name}`).slice(0, 52), M, 13);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  doc.text(pdfSafe(r.stateName), W - M, 9, { align: 'right' });
  doc.text(`${day(r.ranges.flood[0])} to ${day(r.ranges.flood[1])}`, W - M, 14, { align: 'right' });
  doc.setTextColor(20, 22, 26);
  let y = 26;
  const mw = W - 2 * M, mh = Math.min(135, (mw * g.h) / g.w), used = (mh * g.w) / g.h;
  doc.addImage(mapPicture(g, r.run.cls, vs), 'JPEG', M + (mw - used) / 2, y, used, mh);
  y += mh + 5;
  doc.setFontSize(8);
  let x = M;
  const key: [string, [number, number, number]][] = [['flood', [40, 120, 235]], ...(r.useDry ? [['river or pond (also water in the dry dates)', [16, 44, 120]] as [string, [number, number, number]]] : []), ['never seen (cloud)', [225, 226, 228]]];
  for (const [label, c] of key) { doc.setFillColor(...c); doc.rect(x, y - 2.6, 3.4, 3.4, 'F'); doc.text(label, x + 5, y); x += doc.getTextWidth(label) + 12; }
  y += 8;
  const area = (m2: number) => `${bigArea(m2, U)} ${U.areaUnit}`;
  doc.setFontSize(10);
  const facts: [string, string][] = [
    ['Flooded', `${area(t.flood)} (${pct(t.share)} of what was seen)`],
    [`Villages ${HIT_SHARE * 100}% or more flooded`, `${t.hit} of ${t.villages}`],
    ['Area of all villages', area(t.area)],
    ['Never seen, under cloud in every picture', pct(1 - t.seenShare)],
  ];
  if (r.useDry) facts.splice(2, 0, ['River or pond', area(t.perm)]);
  for (const [k, v] of facts) {
    doc.setDrawColor(225, 228, 232); doc.line(M, y + 1.8, W - M, y + 1.8);
    doc.text(k, M, y); doc.setFont('helvetica', 'bold'); doc.text(pdfSafe(v), W - M, y, { align: 'right' }); doc.setFont('helvetica', 'normal');
    y += 6.5;
  }
  y += 2;
  const para = (s: string) => { const l = doc.splitTextToSize(pdfSafe(s), W - 2 * M); if (y + l.length * 3.6 > H - 12) { doc.addPage(); y = 20; } doc.text(l, M, y); y += l.length * 3.6 + 1.5; };
  doc.setFontSize(8);
  if (paddyWeeks(r.ranges.flood) || t.hit > TOO_MANY * t.villages) { doc.setTextColor(180, 60, 10); para('Read with care: these dates or results point to paddy planting. Planted fields stand in water and are counted as flood here.'); }
  doc.setTextColor(90, 94, 100);
  para(`Flood pictures: Sentinel-2, ${dateList(r.run.flood)}.`);
  if (r.useDry) para(`Dry pictures: Sentinel-2, ${dateList(r.run.dry)}.`);
  para(`How it works: each ${g.res} m pixel is water when it reflects more green light than short-wave infrared (MNDWI above 0) and is dark in near infrared (below 0.2, which rules out fog and thin cloud); cloud and cloud shadow are left out. Water in any flood picture counts as flood, unless the same place is water in at least half of the dry pictures.`);
  para('Limits: standing water in paddy fields and ponds that dry out by spring count as flood. Water under crops or trees can read as dry. A guide, not an official damage survey.');
  para(`Contains modified Copernicus Sentinel-2 data, processed to L2A by ESA, served by Element 84 on AWS. Village outlines: ${r.outlines}.`);

  type Row = { name: string; sub: string; area: number; flood: number; share: number; seenShare: number };
  const table = (title: string, rows: Row[], second: string) => {
    const cols = [M, M + 66, M + 122, M + 150, M + 167, W - M];
    const head = () => {
      doc.setTextColor(20, 22, 26); doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.text(title, M, y); y += 7; doc.setFontSize(8.5);
      doc.text('Name', cols[0], y); doc.text(second, cols[1], y); doc.text(`Area (${U.areaUnit})`, cols[2], y, { align: 'right' }); doc.text(`Flooded (${U.areaUnit})`, cols[3], y, { align: 'right' }); doc.text('Share', cols[4], y, { align: 'right' }); doc.text('Seen', cols[5], y, { align: 'right' });
      doc.setFont('helvetica', 'normal'); y += 1.8; doc.setDrawColor(150, 154, 160); doc.line(M, y, W - M, y); y += 4;
    };
    const all = rows.length * 4.7 + 13;
    if (y + (all < H - 34 ? all : 30) > H - 14) { doc.addPage(); y = 20; } // a table that fits on one page stays whole
    head();
    for (const q of rows) {
      if (y > H - 14) { doc.addPage(); y = 20; head(); }
      doc.text(pdfSafe(q.name).slice(0, 36), cols[0], y); doc.text(pdfSafe(q.sub).slice(0, 26), cols[1], y);
      doc.text(bigArea(q.area, U), cols[2], y, { align: 'right' }); doc.text(bigArea(q.flood, U), cols[3], y, { align: 'right' });
      doc.text(pct(q.share), cols[4], y, { align: 'right' }); doc.text(pct(q.seenShare), cols[5], y, { align: 'right' });
      y += 4.7;
    }
    y += 6;
  };
  doc.addPage(); y = 20;
  const subs = bySubdistrict(r.rows);
  if (subs.length > 1) table('By sub-district', subs.map((s) => ({ ...s, sub: `${s.hit} of ${s.villages}` })), `Villages ${HIT_SHARE * 100}%+ flooded`);
  const top = sortVillages(r.rows, 'flood').filter((q) => q.flood > 0).slice(0, TOP);
  if (top.length) table(`${top.length} villages with the most flooded ground`, top, 'Sub-district');
  for (let k = 1, n = doc.getNumberOfPages(); k <= n; k++) { doc.setPage(k); doc.setFontSize(8); doc.setTextColor(120, 124, 130); doc.text(`TerraGrade · page ${k} of ${n}`, W - M, H - 7, { align: 'right' }); }
  return doc.output('blob');
}
