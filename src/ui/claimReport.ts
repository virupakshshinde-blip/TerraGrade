// Flood claim pack PDF: summary and map first, then the photos with their place and time.
import type { Grid, Pt } from '../core/grid';
import { polygonArea } from '../core/grid';
import type { Units } from '../core/units';
import { F_DRY, F_RISK, type FloodResult, type FloodStats, type Scene } from '../core/flood';
import type { RadarScene } from '../core/radar';
import { Claim, clock, daysUnder, HELPLINE, localStamp, metresOff, photoProblem, PHOTO_KINDS, SatDate, waterDates } from '../core/claim';
import { lonLatToUtm } from '../core/utm';
import { put, textWidth } from '../core/pdfText';
import { dateText, tr } from '../core/i18n';
import { floodMap } from './floodReport';

export interface ClaimReportInput {
  claim: Claim;
  now: Date;
  units: Units;
  sat: SatDate[];
  /** the dates above come from radar, not the camera */
  radar: boolean;
  /** the water on the map was marked by the AI model */
  ai: boolean;
  /** the field's own ground and flood map, when this field is the one open */
  map: { g: Grid; mask: Uint8Array; zone: number; flood: { result: FloodResult; stats: FloodStats; scene: Scene | RadarScene } | null } | null;
  /** river flow around the start of the flood, with that river's usual floods */
  river: { flow: number; q2: number; q5: number; q20: number } | null;
}

const M = 14, W = 210, H = 297;
const day = (d: string) => (d ? dateText(new Date(`${d.slice(0, 10)}T00:00`), { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const stamp = (d: Date) => `${dateText(d, { day: 'numeric', month: 'short', year: 'numeric' })}, ${dateText(d, { hour: 'numeric', minute: '2-digit', hour12: true })}`;

export async function claimReportPdf(inp: ClaimReportInput): Promise<Blob> {
  const { claim: c, units: U, now } = inp;
  const { jsPDF: Pdf } = await import('jspdf');
  const doc = new Pdf({ unit: 'mm', format: 'a4', compress: true });
  const dark = () => doc.setTextColor(20, 22, 26);
  doc.setFillColor(18, 60, 120); doc.rect(0, 0, W, 20, 'F');
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
  put(doc, tr('Crop flood record'), M, 13);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  put(doc, tr('Made {0}', stamp(now)), W - M, 9, { align: 'right' });
  put(doc, tr('Supporting record for a PMFBY claim. Not a claim form.'), W - M, 14, { align: 'right' });
  dark();

  const mid = c.boundary.reduce(([a, b], p) => [a + p[0] / c.boundary.length, b + p[1] / c.boundary.length], [0, 0]) as Pt;
  const zone = Math.min(60, Math.floor((mid[0] + 180) / 6) + 1);
  const area = polygonArea(c.boundary.map(([x, y]) => lonLatToUtm(x, y, zone, mid[1] >= 0)));
  const cl = clock(c.since, now), d = daysUnder(c, now);
  let y = 28;
  const rows: [string, string][] = [
    [tr('Field'), c.field], [tr('Farmer'), c.farmer], [tr('Village, district'), c.village], [tr('Survey / khasra no.'), c.survey], [tr('Policy or application no.'), c.policy],
    [tr('Crop'), [c.crop, c.sown && tr('sown or planted {0}', day(c.sown))].filter(Boolean).join(', ')],
    [tr('Field area (drawn outline)'), `${U.area(area)} ${U.areaUnit}  (${(area / 1e4).toFixed(2)} ha)`],
    [tr('Middle of the field'), `${mid[1].toFixed(6)}, ${mid[0].toFixed(6)}  (${tr('latitude, longitude')})`],
    [tr('Water came in'), c.since ? stamp(new Date(c.since)) : ''],
    [tr('Water left'), c.until ? day(c.until) : c.since ? tr('Still there on {0}', day(localStamp(now))) : ''],
    [tr('Time under water'), Number.isFinite(d) ? d < 1 ? tr('about {0} hours', Math.max(1, Math.round(d * 24))) : tr('about {0} days', d.toFixed(d < 10 ? 1 : 0)) : ''],
    [tr('Cause'), c.cause === 'natural' ? tr('Natural (rain, river, cyclone or tide)') : tr('Dam release, broken bund or blocked drain')],
    [tr('Report by (72 hours)'), cl ? stamp(cl.deadline) : ''],
    [tr('Reported'), c.reported ? c.docket ? tr('Yes, docket no. {0}', c.docket) : tr('Yes') : tr('Not yet')],
  ];
  doc.setFontSize(10);
  for (const [k, v] of rows) {
    put(doc, k, M, y);
    doc.setFont('helvetica', 'bold');
    const used = put(doc, v.trim() || tr('not given'), W - M, y, { maxW: 118, align: 'right' });
    doc.setFont('helvetica', 'normal');
    y += Math.max(0, used - 4.2) + 2; doc.setDrawColor(225, 228, 232); doc.line(M, y, W - M, y); y += 4.4;
  }
  if (c.notes.trim()) { put(doc, tr('Notes'), M, y); y += put(doc, c.notes.trim(), M + 50, y, { maxW: W - 2 * M - 50 }) + 3; }

  // ---- satellite and river ----
  const need = (h: number) => { if (y + h > H - 18) { doc.addPage(); y = 20; } };
  const head = (t: string) => { need(14); y += 4; doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5); put(doc, t, M, y); doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); y += 5.5; };
  const say = (t: string) => { need(Math.ceil(textWidth(doc, t) / (W - 2 * M - 10)) * 4.5); y += put(doc, t, M, y, { maxW: W - 2 * M }) + 1.7; };
  head(tr('What the satellite saw'));
  const { wet, dry } = waterDates(inp.sat, c.since, c.until), pc = (v: number) => `${Math.round(v * 100)}%`;
  if (!wet.length && !dry.length) say(tr('No clear satellite picture of this field during the flood has been read into this record.'));
  if (wet.length) say(tr('Water on the field: {0}.', wet.map((r) => tr('{0} ({1} of the ground seen)', day(r.date), pc(r.water))).join('; ')));
  if (dry.length) say(tr(inp.radar ? 'Seen, with no or little open water: {0}. Water under a standing crop can be missed.' : 'Clear, with no or little open water: {0}. Water under a standing crop can be missed.', dry.map((r) => day(r.date)).join('; ')));
  const fl = inp.map?.flood && inp.map.flood.scene.date >= c.since.slice(0, 10) && (!c.until || inp.map.flood.scene.date <= c.until) ? inp.map.flood : null;
  if (fl) say(tr(inp.ai ? 'On {0}: {1} under water, {2} of the field area seen, as marked by an AI model (Prithvi-EO-2.0). Picture {3}.' : 'On {0}: {1} under water, {2} of the field area seen. Picture {3}.', day(fl.scene.date), `${U.area(fl.stats.floodArea)} ${U.areaUnit}`, pc(fl.stats.floodShare), fl.scene.id));
  if (inp.river) say(tr('River flow (GloFAS model, nearest large river, highest of the first day and the three before): {0} m³/s. This river\'s 2-year flood is about {1}, 5-year {2} and 20-year {3} m³/s.', ...[inp.river.flow, inp.river.q2, inp.river.q5, inp.river.q20].map(Math.round)));

  if (inp.map) {
    const { g, mask } = inp.map, mw = W - 2 * M, mh = Math.min(95, (mw * g.h) / g.w), s = mh / (g.h * g.cell);
    need(mh + 10);
    const x0 = M + (mw - g.w * g.cell * s) / 2;
    // a record of what was seen: leave out the "would flood if higher" ground
    const seen = fl && { ...fl.result, cls: fl.result.cls.map((q) => (q === F_RISK ? F_DRY : q)) };
    doc.addImage(floodMap(g, mask, seen), 'PNG', x0, y, g.w * g.cell * s, mh);
    const at = (lon: number, lat: number): Pt => { const [e, n] = lonLatToUtm(lon, lat, inp.map!.zone, lat >= 0); return [x0 + (e - g.x0) * s, y + (g.yTop - n) * s]; };
    doc.setDrawColor(200, 140, 0); doc.setLineWidth(0.5);
    c.boundary.forEach((p, k) => { const a = at(...p), b = at(...c.boundary[(k + 1) % c.boundary.length]); doc.line(a[0], a[1], b[0], b[1]); });
    doc.setLineWidth(0.2); doc.setFontSize(7);
    c.photos.forEach((p, k) => {
      if (p.lat == null || p.lon == null) return;
      const [px, py] = at(p.lon, p.lat);
      if (px < M || px > W - M || py < y - 2 || py > y + mh + 2) return; // taken away from the field
      doc.setFillColor(200, 30, 30); doc.circle(px, py, 2, 'F'); doc.setTextColor(255, 255, 255); doc.text(String(k + 1), px, py + 0.9, { align: 'center' });
    });
    dark(); y += mh + 4; doc.setFontSize(8);
    put(doc, `${fl ? `${tr('Blue: water seen by the satellite.')} ` : ''}${tr('Yellow: field outline. Red numbers: where photos were taken.')}`, M, y); y += 5;
  }

  // ---- photos, two to a page ----
  c.photos.forEach((p, k) => {
    if (k % 2 === 0) { doc.addPage(); y = 20; }
    const box = 104, s = Math.min((W - 2 * M) / p.w, box / p.h), name = PHOTO_KINDS.find((q) => q.kind === p.kind)!.name;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); put(doc, `${k + 1}. ${tr(name)}`, M, y); doc.setFont('helvetica', 'normal'); y += 3;
    doc.addImage(p.jpeg, 'JPEG', M, y, p.w * s, p.h * s, p.id, 'NONE'); y += p.h * s + 4.5;
    doc.setFontSize(9);
    const src = { photo: tr('stored in the photo'), phone: tr('from the phone as the photo was added'), '': '' };
    put(doc, p.at ? tr('Time: {0} ({1})', stamp(new Date(p.at)), src[p.timeFrom]) : tr('Time: not known'), M, y); y += 4.2;
    if (p.lat != null && p.lon != null) {
      const off = metresOff(p.lon, p.lat, c.boundary);
      put(doc, tr('Place: {0} ({1}), {2}', `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}${p.acc != null ? ` +/- ${p.acc} m` : ''}`, src[p.placeFrom], off > 0 ? tr('{0} m from the field', Math.round(off)) : tr('in the field')), M, y);
    } else put(doc, tr('Place: not known'), M, y);
    y += 4.2;
    const bad = photoProblem(p, c);
    if (bad && p.lat != null) { doc.setTextColor(170, 60, 0); put(doc, tr('Note: {0}', bad), M, y); dark(); y += 4.2; }
    y += 5;
  });

  const n = doc.getNumberOfPages();
  for (let k = 1; k <= n; k++) {
    doc.setPage(k); doc.setFontSize(7.5); doc.setTextColor(110, 116, 118);
    put(doc, [
      tr('Dates, details and photos were entered by the user and are not verified.'),
      inp.radar ? tr('Satellite: Copernicus Sentinel-1 radar, 10 m; smooth dry soil can read as water, and it cannot tell flood water from water let in for planting.') : tr('Satellite: Copernicus Sentinel-2, {0} m; it cannot tell flood water from water let in for planting.', inp.ai ? 10 : 20),
      tr('Report losses in the Crop Insurance App; helpline {0}.', HELPLINE),
    ].join(' '), M, H - 11, { maxW: W - 2 * M - 22 });
    put(doc, tr('Page {0} of {1}', k, n), W - M, H - 8, { align: 'right' });
  }
  return doc.output('blob');
}
