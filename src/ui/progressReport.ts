// Progress check PDF: how much of the planned cut and fill is done, a map of what is left, and every measured point.
import type { Units } from '../core/units';
import type { ProgressResult } from '../core/progress';
import { STATUS_TEXT } from '../core/progress';
import { put, textWidth } from '../core/pdfText';
import { dateText, tr } from '../core/i18n';

export interface ProgressReportInput {
  fieldName: string;
  location: string;
  epsg: number;
  units: Units;
  designLabel: string;
  source: string;
  result: ProgressResult;
  datumNote: string;
  heightNote: string | null;
  mapJpg: string | null;
}

const TEAL: [number, number, number] = [11, 93, 99];
const CUT: [number, number, number] = [143, 42, 24];
const FILL: [number, number, number] = [23, 78, 140];
const OK: [number, number, number] = [35, 120, 60];
const OVER: [number, number, number] = [190, 110, 0];
export const STATUS_RGB: Record<string, [number, number, number]> = { ongrade: OK, cut: CUT, fill: FILL, overcut: OVER, overfill: OVER, outside: [120, 124, 128] };

export async function progressPdf(r: ProgressReportInput): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'letter', compress: true });
  const U = r.units, s = r.result.stats;
  const W = 215.9, M = 14;
  const date = dateText(new Date(), { year: 'numeric', month: 'short', day: 'numeric' }, 'en-US');
  const header = (title: string) => {
    doc.setFillColor(...TEAL); doc.rect(0, 0, W, 20, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(15); put(doc, title, M, 13);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    put(doc, `${r.fieldName}  ·  ${date}`, W - M, 9, { align: 'right' });
    put(doc, `${r.location}  ·  EPSG:${r.epsg}  ·  ${U.sys === 'us' ? tr('US units (ft, yd³, ac)') : tr('Metric (cm, m³, ha)')}`, W - M, 14, { align: 'right' });
    doc.setTextColor(20, 22, 26);
  };
  const pct = (v: number) => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : 'n/a');

  header(tr('Progress check'));
  let y = 30;
  // three big numbers
  const boxW = (W - 2 * M - 8) / 3;
  const big: [string, string, string, [number, number, number]][] = [
    [tr('Done overall'), pct(s.pctAll), tr('{0} of the field checked', pct(s.coverage)), TEAL],
    [tr('Cut left'), `${U.vol(s.remCut)} ${U.volUnit}`, tr('of {0} planned here · {1} done', U.vol(s.plannedCut), pct(s.pctCut)), CUT],
    [tr('Fill left'), `${U.vol(s.remFill)} ${U.volUnit}`, tr('of {0} planned here · {1} done', U.vol(s.plannedFill), pct(s.pctFill)), FILL],
  ];
  big.forEach(([label, val, sub, col], n) => {
    const x = M + n * (boxW + 4);
    doc.setDrawColor(210, 214, 214); doc.setLineWidth(0.3); doc.roundedRect(x, y, boxW, 24, 2, 2);
    doc.setFontSize(8.5); doc.setTextColor(90, 96, 98); put(doc, label.toUpperCase(), x + 4, y + 6);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.setTextColor(...col); put(doc, val, x + 4, y + 15);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(90, 96, 98); put(doc, sub, x + 4, y + 21);
  });
  doc.setTextColor(20, 22, 26);
  y += 31;

  const rows: [string, string][] = [
    [tr('Design'), r.designLabel],
    [tr('Before-work ground'), r.source],
    [tr('As-built points'), tr('{0} measured, {1} in the field: {2} on grade, {3} with cut left, {4} with fill left{5}', s.n, s.inField, s.onGrade, s.cutLeft, s.fillLeft, s.over ? tr(', {0} past grade', s.over) : '')],
    [tr('On grade means'), tr('within ±{0} of the design', U.depth(s.tol))],
    [tr('Most left'), tr('cut {0}, fill {1}', U.depth(s.maxCutLeft), U.depth(s.maxFillLeft))],
    [tr('Checked area'), tr('{0} {1}: within {2} of a measured point. The rest of the field is not judged.', U.area(s.checkedArea), U.areaUnit, U.dist(s.radius))],
    [tr('Heights'), r.datumNote],
  ];
  if (r.heightNote) rows.push([tr('Warning'), r.heightNote]);
  doc.setFontSize(9);
  for (const [k, v] of rows) {
    doc.setFont('helvetica', 'bold'); put(doc, k, M, y);
    doc.setFont('helvetica', 'normal'); y += put(doc, v, M + 42, y, { maxW: W - 2 * M - 42 }) + 1.8;
  }
  y += 2;
  if (r.mapJpg) {
    const img = doc.getImageProperties(r.mapJpg);
    const maxW = W - 2 * M, maxH = 262 - y - 14;
    let w = maxW, h = (img.height / img.width) * w;
    if (h > maxH) { h = maxH; w = (img.width / img.height) * h; }
    doc.addImage(r.mapJpg, 'JPEG', M + (maxW - w) / 2, y, w, h);
    y += h + 4;
  }
  // legend
  doc.setFontSize(8);
  let lx = M;
  const key = (rgb: [number, number, number], t: string, dot = true) => {
    doc.setFillColor(...rgb);
    if (dot) doc.circle(lx + 1.6, y - 1, 1.6, 'F'); else doc.rect(lx, y - 2.6, 3.2, 3.2, 'F');
    doc.setTextColor(20, 22, 26); put(doc, t, lx + 4.5, y); lx += textWidth(doc, t) + 10;
  };
  key([178, 58, 38], tr('Cut left'), false); key([32, 102, 178], tr('Fill left'), false); key([150, 150, 150], tr('Not checked'), false);
  key(OK, tr('On grade')); key(CUT, tr('Cut left')); key(FILL, tr('Fill left')); key(OVER, tr('Past grade'));

  // point table
  const pts = r.result.points;
  if (pts.length) {
    doc.addPage(); header(tr('Measured points'));
    const cols: [string, number, 'left' | 'right'][] = [[tr('Point'), 16, 'left'], [tr('As-built'), 26, 'right'], [tr('Before'), 26, 'right'], [tr('Design'), 26, 'right'], [tr('Left to move'), 30, 'right'], [tr('Done'), 16, 'right'], [tr('Status'), 40, 'left']];
    let ty = 30;
    const head = () => {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
      let x = M;
      for (const [t, w, al] of cols) { put(doc, t, al === 'right' ? x + w - 2 : x, ty, { align: al }); x += w; }
      doc.setDrawColor(180, 184, 184); doc.line(M, ty + 1.5, W - M, ty + 1.5);
      doc.setFont('helvetica', 'normal'); ty += 5.5;
    };
    head();
    pts.forEach((p, n) => {
      if (ty > 262) { doc.addPage(); header(tr('Measured points')); ty = 30; head(); }
      const left = !Number.isFinite(p.remaining) ? '' : Math.abs(p.remaining) <= s.tol ? tr('on grade') : `${p.remaining > 0 ? tr('fill') : tr('cut')} ${U.depth(Math.abs(p.remaining))}`;
      const cells = [p.id ?? String(n + 1), U.elev(p.z), Number.isFinite(p.original) ? U.elev(p.original) : '', Number.isFinite(p.design) ? U.elev(p.design) : '', left,
        Number.isFinite(p.done) ? `${Math.round(Math.max(0, Math.min(1.5, p.done)) * 100)}%` : '', tr(STATUS_TEXT[p.status])];
      let x = M;
      cols.forEach(([, w, al], c) => {
        if (c === 6) { doc.setTextColor(...STATUS_RGB[p.status]); doc.setFont('helvetica', 'bold'); }
        put(doc, cells[c], al === 'right' ? x + w - 2 : x, ty, { align: al });
        doc.setTextColor(20, 22, 26); doc.setFont('helvetica', 'normal');
        x += w;
      });
      ty += 4.6;
    });
  }
  const n = doc.getNumberOfPages();
  for (let k = 1; k <= n; k++) {
    doc.setPage(k);
    doc.setFontSize(7.5); doc.setTextColor(110, 116, 118);
    put(doc, tr('TerraGrade progress check. Compares measured heights with the design; only as good as the receiver and the before-work lidar.'), M, 272);
    put(doc, tr('Page {0} of {1}', k, n), W - M, 272, { align: 'right' });
  }
  return doc.output('blob');
}
