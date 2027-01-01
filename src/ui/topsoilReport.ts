// The topsoil plan on paper: the map with the sampling spots, what each colour means, the bags, and room for the lab's answers.
import type { Units } from '../core/units';
import { CORES, GROUND, groundName, RATE_KG_M2, rateTotals, type SoilSample, type TopsoilSettings, type TopsoilStats } from '../core/topsoil';
import type { Grid, Pt } from '../core/grid';
import { put } from '../core/pdfText';
import { dateText, tr } from '../core/i18n';
import { TOPSOIL_COLOR } from './render';
import { cutRange, loadText, rateUnit } from './TopsoilPanel';

export interface TopsoilReportInput {
  g: Grid; cls: Uint8Array; stats: TopsoilStats; samples: SoilSample[]; s: TopsoilSettings;
  fieldName: string; location: string; units: Units; mapJpg: string | null; toLonLat: (p: Pt) => Pt; source: string;
}

export async function topsoilPdf(r: TopsoilReportInput): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'letter', compress: true });
  const U = r.units, W = 215.9, M = 14, ac = (v: number) => `${U.area(v)} ${U.areaUnit}`, product = r.s.product.trim();
  const ink = () => doc.setTextColor(20, 22, 26), bold = (b: boolean) => doc.setFont('helvetica', b ? 'bold' : 'normal');
  const header = (title: string) => {
    doc.setFillColor(11, 93, 99); doc.rect(0, 0, W, 20, 'F'); doc.setTextColor(255, 255, 255);
    bold(true); doc.setFontSize(15); put(doc, title, M, 13);
    bold(false); doc.setFontSize(9);
    put(doc, `${r.fieldName}  ·  ${dateText(new Date(), { year: 'numeric', month: 'short', day: 'numeric' }, 'en-US')}`, W - M, 9, { align: 'right' });
    put(doc, r.location, W - M, 14, { align: 'right' });
    ink();
  };
  header(tr('Topsoil rescue map'));
  let y = 27;
  // what each colour is, how much of it, and the rate if the user typed one
  const any = r.s.rates.some((v) => v > 0), k = RATE_KG_M2[U.sys];
  const cols = [M, M + 62, M + 118, M + 146, W - M];
  doc.setFontSize(8.5); bold(true);
  put(doc, tr('Ground'), cols[0] + 6, y); put(doc, tr('Cut'), cols[1], y); put(doc, tr('Area'), cols[3] - 8, y, { align: 'right' });
  if (any) put(doc, product || tr('To spread'), cols[4], y, { align: 'right', maxW: 48, oneLine: true });
  doc.setDrawColor(180, 184, 184); doc.line(M, y + 1.6, W - M, y + 1.6); bold(false); y += 6.5;
  for (const c of GROUND) {
    const [R, G, B] = TOPSOIL_COLOR[c];
    doc.setFillColor(R, G, B); doc.rect(cols[0], y - 3, 4, 4, 'F');
    put(doc, groundName(c), cols[0] + 6, y); put(doc, cutRange(c, r.s.depth, U), cols[1], y); put(doc, ac(r.stats.area[c]), cols[3] - 8, y, { align: 'right' });
    if (any) put(doc, `${+(r.s.rates[c] / k).toPrecision(4)} ${rateUnit(U)}`, cols[4], y, { align: 'right' });
    y += 6;
  }
  if (any) { bold(true); put(doc, tr('To bring: {0}', loadText(rateTotals(r.g, r.cls, r.s.rates).kg, U)), cols[4], y, { align: 'right' }); bold(false); y += 5; }
  y += 1;
  if (r.mapJpg) {
    const im = doc.getImageProperties(r.mapJpg), maxW = W - 2 * M, maxH = 212 - y;
    let w = maxW, h = (im.height / im.width) * w;
    if (h > maxH) { h = maxH; w = (im.width / im.height) * h; }
    doc.addImage(r.mapJpg, 'JPEG', M + (maxW - w) / 2, y, w, h); y += h + 6;
  }
  doc.setFontSize(9);
  const say = (t: string) => { y += put(doc, t, M, y, { maxW: W - 2 * M }) + 1.5; };
  say(tr('Topsoil taken as {0} deep everywhere: check with a spade. Deepest cut {1}.', U.depth(r.s.depth), U.depth(r.stats.maxCut)));
  if (r.stats.save > 0) say(tr('To save the topsoil, strip {0} {1} from the red and orange ground before cutting, cut that ground deeper by the same depth, then spread it back.', U.vol(r.stats.save), U.volUnit));
  say(any ? tr('Rates were typed by the user. The app does not work out a dose.') : tr('No rates are set yet. Take them from the soil test and your extension office or Krishi Vigyan Kendra.'));
  say(tr('Ground heights: {0}.', r.source));

  if (r.samples.length) {
    doc.addPage(); header(tr('Soil samples')); y = 28; doc.setFontSize(9);
    say(tr('{0} bags. For each bag, take a little soil at {1} spots, mix it in a clean bucket and fill the bag from that. Ask the lab how deep to sample.', r.samples.length, CORES));
    say(tr('Lettered dots on the map are where each bag starts. Sample after the levelling is finished, before anything is spread. Write the lab\'s answers here.'));
    y += 4;
    const heads = [tr('Bag'), tr('Ground'), tr('Area'), tr('First spot (lat, lon)'), 'pH', tr('Organic matter'), tr('Phosphorus'), tr('Potassium'), tr('Zinc')];
    const ws = [9, 43, 19, 34, 12, 19, 18, 17, 16.9];
    const line = (cells: string[], h: number, b: boolean) => {
      let x = M; bold(b);
      cells.forEach((t, n) => { doc.setDrawColor(180, 184, 184); doc.rect(x, y, ws[n], h); if (t) put(doc, t, x + 1.2, y + (b ? 3.6 : h / 2 + 1), { maxW: ws[n] - 2, oneLine: !b }); x += ws[n]; });
      y += h;
    };
    doc.setFontSize(7.5); line(heads, 9.5, true);
    for (const q of r.samples) { const [lon, lat] = r.toLonLat(q.cores[0]); line([q.id, groundName(q.cls), ac(q.area), `${lat.toFixed(5)}, ${lon.toFixed(5)}`, '', '', '', '', ''], 9, false); }
  }
  const n = doc.getNumberOfPages();
  for (let p = 1; p <= n; p++) {
    doc.setPage(p); doc.setFontSize(7.5); doc.setTextColor(110, 116, 118);
    put(doc, tr('TerraGrade topsoil plan. A guide to where to dig and test, not a soil survey.'), M, 272);
    put(doc, tr('Page {0} of {1}', p, n), W - M, 272, { align: 'right' });
  }
  return doc.output('blob');
}
