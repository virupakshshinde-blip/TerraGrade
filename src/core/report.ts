// The cut sheet PDF: summary page with map, section table, and the stake-by-stake cut/fill grid.
import type { Stake } from './stakes';
import type { Units } from './units';
import type { Plane } from './plane';
import type { Earthwork } from './plane';
import { slopeSummary, compassName } from './plane';
import { put } from './pdfText';
import { dateText, tr } from './i18n';

export { pdfSafe } from './pdfText';

export interface ReportInput {
  fieldName: string;
  location: string; // "35.7051, -90.0215"
  epsg: number;
  units: Units;
  ratio: number;
  balance: 'section' | 'field';
  work: Earthwork;
  area: number;
  band: { cutP05: number; cutP95: number; sigma: number; runs: number } | null;
  sections: { plane: Plane; work: Earthwork }[];
  maxStep: number;
  stakes: Stake[];
  stakeRows: number;
  stakeCols: number;
  stakeSpacing: number;
  mapPng: string | null;
  notes: [string, string][]; // lidar, soil, haul, ponding...
  /** QR code of the shareable job link, printed so the operator can scan the sheet and land in field mode. */
  jobQr?: boolean[][] | null;
}

const TEAL: [number, number, number] = [11, 93, 99];
const CUT: [number, number, number] = [143, 42, 24];
const FILL: [number, number, number] = [23, 78, 140];
const letters = (r: number) => { let s = ''; r += 1; while (r > 0) { const m = (r - 1) % 26; s = String.fromCharCode(65 + m) + s; r = Math.floor((r - 1) / 26); } return s; };

export async function cutSheetPdf(r: ReportInput): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'letter', compress: true });
  const U = r.units;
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
  const footer = () => {
    const n = doc.getNumberOfPages();
    for (let k = 1; k <= n; k++) {
      doc.setPage(k);
      doc.setFontSize(7.5); doc.setTextColor(110, 116, 118);
      put(doc, tr('TerraGrade field grading planner. Planning estimate from public lidar, not a survey or engineering document. Verify before grading.'), M, 272, { maxW: 165, oneLine: true });
      put(doc, tr('Page {0} of {1}', k, n), W - M, 272, { align: 'right' });
    }
  };
  const ratioNow = r.work.cut / Math.max(r.work.fill, 1e-9);

  // ---- page 1: summary + map
  header(tr('Cut sheet'));
  const kpis: [string, string, string][] = [
    [tr('Cut'), U.vol(r.work.cut), U.volUnit],
    [tr('Fill'), U.vol(r.work.fill), U.volUnit],
    [tr('Cut / fill'), ratioNow.toFixed(2), tr('target {0}', r.ratio.toFixed(2))],
    [tr('Area'), U.area(r.area), U.areaUnit],
    [tr('Avg cut depth'), U.depth(r.work.cut / Math.max(r.work.area, 1)), tr('over the field')],
    [tr('Cut, 90% range'), r.band ? `${U.vol(r.band.cutP05)}–${U.vol(r.band.cutP95)}` : '—', r.band ? tr('{0}, lidar ±{1}', U.volUnit, U.depth(r.band.sigma)) : ''],
  ];
  const bw = (W - 2 * M - 5 * 3) / 6;
  kpis.forEach(([k, v, u], n) => {
    const x = M + n * (bw + 3), y = 26;
    doc.setFillColor(244, 246, 245); doc.roundedRect(x, y, bw, 22, 2, 2, 'F');
    doc.setFontSize(7.5); doc.setTextColor(91, 100, 102); put(doc, k, x + 2.5, y + 5, { maxW: bw - 4, oneLine: true });
    doc.setFontSize(v.length > 12 ? 9 : 13); doc.setFont('helvetica', 'bold'); doc.setTextColor(20, 22, 26); doc.text(v, x + 2.5, y + 13);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(91, 100, 102); put(doc, u, x + 2.5, y + 18.5, { maxW: bw - 4, oneLine: true });
  });
  let y = 53;
  if (r.mapPng) {
    const pr = doc.getImageProperties(r.mapPng);
    let w = W - 2 * M, h = (w * pr.height) / pr.width;
    const maxH = r.jobQr ? 140 : 165; // leave room for the job QR code under the map
    if (h > maxH) { h = maxH; w = (h * pr.width) / pr.height; }
    doc.addImage(r.mapPng, 'JPEG', M + (W - 2 * M - w) / 2, y, w, h);
    y += h + 4;
  }
  doc.setFontSize(8.5); doc.setTextColor(20, 22, 26);
  doc.setFillColor(...CUT); doc.rect(M, y, 4, 4, 'F'); put(doc, tr('Cut (C): lower the ground'), M + 6, y + 3.3, { maxW: 44, oneLine: true });
  doc.setFillColor(...FILL); doc.rect(M + 52, y, 4, 4, 'F'); put(doc, tr('Fill (F): raise the ground'), M + 58, y + 3.3);
  put(doc, `${r.sections.length > 1 ? `${tr('White lines: section edges.')} ` : ''}${tr('Stakes every {0}, rows A, B, C… from north, columns 1, 2, 3… from west.', U.dist(r.stakeSpacing))}`, M, y + 9);
  y += 15;
  // the job link as a QR code, to the right of the notes: scan the sheet, land in field mode on the phone
  let noteW = W - 2 * M - 34;
  if (r.jobQr && r.jobQr.length) {
    const n = r.jobQr.length, size = Math.min(42, 266 - (y - 4) - 5), cell = size / (n + 2);
    if (cell >= 0.38) { // smaller modules than this are hard for a phone camera to read off paper
      const x0 = W - M - size, y0 = y - 4;
      doc.setFillColor(255, 255, 255); doc.rect(x0, y0, size, size, 'F');
      doc.setFillColor(0, 0, 0);
      r.jobQr.forEach((row, i) => row.forEach((on, j) => { if (on) doc.rect(x0 + (j + 1) * cell, y0 + (i + 1) * cell, cell + 0.01, cell + 0.01, 'F'); }));
      doc.setFontSize(7); doc.setTextColor(91, 100, 102);
      put(doc, tr('Scan to open this job in field mode'), x0 + size / 2, y0 + size + 3, { align: 'center' });
      doc.setTextColor(20, 22, 26);
      noteW -= size + 4;
    }
  }
  doc.setFontSize(9);
  for (const [k, v] of r.notes) {
    if (y > 262) break;
    doc.setFont('helvetica', 'bold'); put(doc, k, M, y, { maxW: 32, oneLine: true });
    doc.setFont('helvetica', 'normal');
    y += put(doc, v, M + 34, y, { maxW: noteW }) + 1.8;
  }

  // ---- page 2: sections
  doc.addPage(); header(r.sections.length ? tr('Sections and design planes') : tr('Design surface'));
  const cols = [tr('Sec'), tr('Area'), tr('Cut'), tr('Fill'), 'C/F', tr('Fall'), tr('E-W grade'), tr('N-S grade'), tr('Ref. height'), tr('Max cut'), tr('Max fill')];
  const cw = [10, 16, 20, 20, 12, 26, 18, 18, 22, 17, 17];
  y = 30;
  const row = (cells: string[], bold = false, shade = false) => {
    if (shade) { doc.setFillColor(244, 246, 245); doc.rect(M, y - 4.2, cw.reduce((a, b) => a + b, 0), 6.2, 'F'); }
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    let x = M;
    cells.forEach((c, n) => { put(doc, c, x + 1, y, { maxW: cw[n] - 1.5, oneLine: true }); x += cw[n]; });
    y += 6.2;
  };
  doc.setFontSize(8);
  row(cols, true, true);
  r.sections.forEach((s, n) => {
    const sl = slopeSummary(s.plane);
    row([
      String(n + 1), `${U.area(s.work.area)}`, U.vol(s.work.cut), U.vol(s.work.fill), (s.work.cut / Math.max(s.work.fill, 1e-9)).toFixed(2),
      `${sl.fallPct.toFixed(3)}% ${tr(compassName(sl.fallDir))}`, `${sl.eastPct.toFixed(3)}%`, `${sl.northPct.toFixed(3)}%`, U.elev(s.plane.a), U.depth(s.work.maxCut), U.depth(s.work.maxFill),
    ], false, n % 2 === 1);
  });
  row([tr('All'), U.area(r.work.area), U.vol(r.work.cut), U.vol(r.work.fill), ratioNow.toFixed(2), '', '', '', '', U.depth(r.work.maxCut), U.depth(r.work.maxFill)], true, true);
  y += 2;
  doc.setFontSize(8); doc.setTextColor(91, 100, 102);
  put(doc, [
    tr('Area in {0}, volumes in {1}.', U.areaUnit, U.volUnit),
    r.sections.length ? tr('Grades: + rises to the east or north. Ref. height is the design height at each section\'s centre (see the laser sheet export for coordinates).') : tr('Optimised custom surface, not a plane: load the LandXML or DXF design surface into the machine instead of a laser setup.'),
    ...(r.sections.length > 1 ? [r.balance === 'section' ? tr('Each section balances its own cut and fill.') : tr('Sections were shifted together so the whole field balances.'), tr('Largest step between sections: {0}.', U.depth(r.maxStep))] : []),
  ].join(' '), M, y, { maxW: W - 2 * M });
  doc.setTextColor(20, 22, 26);

  // ---- stake pages: grid of C/F values, chunked by columns
  if (r.stakes.length) {
    const byRC = new Map(r.stakes.map((s) => [`${s.row},${s.col}`, s]));
    const usedCols = [...new Set(r.stakes.map((s) => s.col))].sort((a, b) => a - b);
    const usedRows = [...new Set(r.stakes.map((s) => s.row))].sort((a, b) => a - b);
    const perPage = 13, rowH = 5.6, maxRows = Math.floor((262 - 36) / rowH);
    for (let c0 = 0; c0 < usedCols.length; c0 += perPage)
      for (let r0 = 0; r0 < usedRows.length; r0 += maxRows) {
        doc.addPage(); header(tr('Stake cut/fill ({0})', U.depthUnit));
        const cs = usedCols.slice(c0, c0 + perPage), rs = usedRows.slice(r0, r0 + maxRows);
        const cellW = (W - 2 * M - 10) / perPage;
        y = 30;
        doc.setFontSize(7.5); doc.setFont('helvetica', 'bold');
        cs.forEach((c, n) => doc.text(String(c + 1), M + 10 + n * cellW + cellW / 2, y, { align: 'center' }));
        y += 5;
        for (const rr of rs) {
          doc.setFont('helvetica', 'bold'); doc.setTextColor(20, 22, 26); doc.text(letters(rr), M + 1, y);
          doc.setFont('helvetica', 'normal');
          cs.forEach((c, n) => {
            const s = byRC.get(`${rr},${c}`);
            if (!s) return;
            const v = Math.abs(U.depthValue(s.cut));
            doc.setTextColor(...(s.cut > 0 ? CUT : FILL));
            doc.text(`${s.cut > 0 ? 'C' : 'F'}${U.sys === 'us' ? v.toFixed(2) : v.toFixed(0)}`, M + 10 + n * cellW + cellW / 2, y, { align: 'center' });
          });
          y += rowH;
        }
        doc.setTextColor(91, 100, 102); doc.setFontSize(7.5);
        put(doc, tr('C = cut, F = fill, in {0}. Stakes every {1}. Coordinates of every stake are in the stake CSV export.', U.depthUnit === 'ft' ? tr('feet') : tr('centimetres'), U.dist(r.stakeSpacing)), M, 266);
        doc.setTextColor(20, 22, 26);
      }
  }
  footer();
  return doc.output('blob');
}

