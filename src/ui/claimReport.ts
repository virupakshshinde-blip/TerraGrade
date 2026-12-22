// Flood claim pack PDF: summary and map first, then the photos with their place and time.
import type { jsPDF } from 'jspdf';
import type { Grid, Pt } from '../core/grid';
import { polygonArea } from '../core/grid';
import type { Units } from '../core/units';
import { F_DRY, F_RISK, type FloodResult, type FloodStats, type Scene } from '../core/flood';
import type { RadarScene } from '../core/radar';
import { Claim, clock, daysUnder, HELPLINE, metresOff, photoProblem, PHOTO_KINDS, SatDate, waterDates } from '../core/claim';
import { lonLatToUtm } from '../core/utm';
import { pdfSafe } from '../core/report';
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
const day = (d: string) => (d ? new Date(`${d.slice(0, 10)}T00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const stamp = (d: Date) => `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true })}`;

/** Text in any script. The PDF's own fonts only know Latin letters, so Hindi, Punjabi and the rest go in as a sharp picture. */
function put(doc: jsPDF, t: string, x: number, y: number, maxW: number, right = false): number {
  const lh = doc.getFontSize() * 0.42;
  const safe = pdfSafe(t);
  if (!safe.includes('?') || safe === t) {
    const lines = doc.splitTextToSize(safe, maxW) as string[];
    doc.text(lines, x, y, right ? { align: 'right' } : undefined);
    return lines.length * lh;
  }
  const k = 12, px = (doc.getFontSize() * 25.4 / 72) * k; // 12 dots per mm
  const cv = document.createElement('canvas'), cx = cv.getContext('2d')!;
  const font = `${doc.getFont().fontStyle === 'bold' ? '600' : '400'} ${px}px "Noto Sans", "Noto Sans Devanagari", "Noto Sans Gurmukhi", system-ui, sans-serif`;
  cx.font = font;
  const lines: string[] = [];
  for (const para of t.split('\n')) {
    let line = '';
    for (const w of para.split(/\s+/)) { const q = line ? `${line} ${w}` : w; if (line && cx.measureText(q).width > maxW * k) { lines.push(line); line = w; } else line = q; }
    lines.push(line);
  }
  const w = Math.min(maxW * k, Math.max(...lines.map((l) => cx.measureText(l).width)));
  cv.width = Math.ceil(w) + 2; cv.height = Math.ceil(lines.length * lh * k + px * 0.5);
  cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
  cx.font = font; cx.fillStyle = '#14161a';
  lines.forEach((l, n) => cx.fillText(l, 0, px + n * lh * k, maxW * k));
  doc.addImage(cv.toDataURL('image/png'), 'PNG', right ? x - cv.width / k : x, y - px / k, cv.width / k, cv.height / k);
  return lines.length * lh;
}

export async function claimReportPdf(inp: ClaimReportInput): Promise<Blob> {
  const { claim: c, units: U, now } = inp;
  const { jsPDF: Pdf } = await import('jspdf');
  const doc = new Pdf({ unit: 'mm', format: 'a4', compress: true });
  const dark = () => doc.setTextColor(20, 22, 26);
  doc.setFillColor(18, 60, 120); doc.rect(0, 0, W, 20, 'F');
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
  doc.text('Crop flood record', M, 13);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  doc.text(`Made ${stamp(now)}`, W - M, 9, { align: 'right' });
  doc.text('Supporting record for a PMFBY claim. Not a claim form.', W - M, 14, { align: 'right' });
  dark();

  const mid = c.boundary.reduce(([a, b], p) => [a + p[0] / c.boundary.length, b + p[1] / c.boundary.length], [0, 0]) as Pt;
  const zone = Math.min(60, Math.floor((mid[0] + 180) / 6) + 1);
  const area = polygonArea(c.boundary.map(([x, y]) => lonLatToUtm(x, y, zone, mid[1] >= 0)));
  const cl = clock(c.since, now), d = daysUnder(c, now);
  let y = 28;
  const rows: [string, string][] = [
    ['Field', c.field], ['Farmer', c.farmer], ['Village, district', c.village], ['Survey / khasra no.', c.survey], ['Policy or application no.', c.policy],
    ['Crop', [c.crop, c.sown && `sown or planted ${day(c.sown)}`].filter(Boolean).join(', ')],
    ['Field area (drawn outline)', `${U.area(area)} ${U.areaUnit}  (${(area / 1e4).toFixed(2)} ha)`],
    ['Middle of the field', `${mid[1].toFixed(6)}, ${mid[0].toFixed(6)}  (latitude, longitude)`],
    ['Water came in', c.since ? stamp(new Date(c.since)) : ''],
    ['Water left', c.until ? day(c.until) : c.since ? `Still there on ${day(now.toISOString())}` : ''],
    ['Time under water', Number.isFinite(d) ? `about ${d < 1 ? `${Math.max(1, Math.round(d * 24))} hours` : `${d.toFixed(d < 10 ? 1 : 0)} days`}` : ''],
    ['Cause', c.cause === 'natural' ? 'Natural (rain, river, cyclone or tide)' : 'Dam release, broken bund or blocked drain'],
    ['Report by (72 hours)', cl ? stamp(cl.deadline) : ''],
    ['Reported', c.reported ? `Yes${c.docket ? `, docket no. ${c.docket}` : ''}` : 'Not yet'],
  ];
  doc.setFontSize(10);
  for (const [k, v] of rows) {
    doc.text(k, M, y);
    doc.setFont('helvetica', 'bold');
    const used = put(doc, v.trim() || 'not given', W - M, y, 118, true);
    doc.setFont('helvetica', 'normal');
    y += Math.max(0, used - 4.2) + 2; doc.setDrawColor(225, 228, 232); doc.line(M, y, W - M, y); y += 4.4;
  }
  if (c.notes.trim()) { doc.text('Notes', M, y); y += put(doc, c.notes.trim(), M + 50, y, W - 2 * M - 50) + 3; }

  // ---- satellite and river ----
  const need = (h: number) => { if (y + h > H - 18) { doc.addPage(); y = 20; } };
  const head = (t: string) => { need(14); y += 4; doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5); doc.text(t, M, y); doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); y += 5.5; };
  const say = (t: string) => { const l = doc.splitTextToSize(pdfSafe(t), W - 2 * M) as string[]; need(l.length * 4.2); doc.text(l, M, y); y += l.length * 4.2 + 1.5; };
  head('What the satellite saw');
  const { wet, dry } = waterDates(inp.sat, c.since, c.until), pc = (v: number) => `${Math.round(v * 100)}%`;
  if (!wet.length && !dry.length) say('No clear satellite picture of this field during the flood has been read into this record.');
  if (wet.length) say(`Water on the field: ${wet.map((r) => `${day(r.date)} (${pc(r.water)} of the ground seen)`).join('; ')}.`);
  if (dry.length) say(`${inp.radar ? 'Seen' : 'Clear'}, with no or little open water: ${dry.map((r) => day(r.date)).join('; ')}. Water under a standing crop can be missed.`);
  const fl = inp.map?.flood && inp.map.flood.scene.date >= c.since.slice(0, 10) && (!c.until || inp.map.flood.scene.date <= c.until) ? inp.map.flood : null;
  if (fl) say(`On ${day(fl.scene.date)}: ${U.area(fl.stats.floodArea)} ${U.areaUnit} under water, ${pc(fl.stats.floodShare)} of the field area seen${inp.ai ? ', as marked by an AI model (Prithvi-EO-2.0)' : ''}. Picture ${fl.scene.id}.`);
  if (inp.river) say(`River flow (GloFAS model, nearest large river, highest of the first day and the three before): ${Math.round(inp.river.flow)} m³/s. This river's 2-year flood is about ${Math.round(inp.river.q2)}, 5-year ${Math.round(inp.river.q5)} and 20-year ${Math.round(inp.river.q20)} m³/s.`);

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
    doc.text(`${fl ? 'Blue: water seen by the satellite. ' : ''}Yellow: field outline. Red numbers: where photos were taken.`, M, y); y += 5;
  }

  // ---- photos, two to a page ----
  c.photos.forEach((p, k) => {
    if (k % 2 === 0) { doc.addPage(); y = 20; }
    const box = 104, s = Math.min((W - 2 * M) / p.w, box / p.h), name = PHOTO_KINDS.find((q) => q.kind === p.kind)!.name;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text(`${k + 1}. ${name}`, M, y); doc.setFont('helvetica', 'normal'); y += 3;
    doc.addImage(p.jpeg, 'JPEG', M, y, p.w * s, p.h * s, p.id, 'NONE'); y += p.h * s + 4.5;
    doc.setFontSize(9);
    const src = { photo: 'stored in the photo', phone: 'from the phone as the photo was added', '': '' };
    doc.text(p.at ? `Time: ${stamp(new Date(p.at))} (${src[p.timeFrom]})` : 'Time: not known', M, y); y += 4.2;
    if (p.lat != null && p.lon != null) {
      const off = metresOff(p.lon, p.lat, c.boundary);
      doc.text(`Place: ${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}${p.acc != null ? ` +/- ${p.acc} m` : ''} (${src[p.placeFrom]}), ${off > 0 ? `${Math.round(off)} m from the field` : 'in the field'}`, M, y);
    } else doc.text('Place: not known', M, y);
    y += 4.2;
    const bad = photoProblem(p, c);
    if (bad && p.lat != null) { doc.setTextColor(170, 60, 0); doc.text(`Note: ${bad}`, M, y); dark(); y += 4.2; }
    y += 5;
  });

  const n = doc.getNumberOfPages();
  for (let k = 1; k <= n; k++) {
    doc.setPage(k); doc.setFontSize(7.5); doc.setTextColor(110, 116, 118);
    doc.text(`Dates, details and photos were entered by the user and are not verified. Satellite: ${inp.radar ? 'Copernicus Sentinel-1 radar, 10 m; smooth dry soil can read as water, and it' : `Copernicus Sentinel-2, ${inp.ai ? 10 : 20} m; it`} cannot tell flood water from water let in for planting. Report losses in the Crop Insurance App; helpline ${HELPLINE}.`, M, H - 11, { maxWidth: W - 2 * M - 22 });
    doc.text(`Page ${k} of ${n}`, W - M, H - 8, { align: 'right' });
  }
  return doc.output('blob');
}
