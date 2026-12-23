// Before/after progress check: as-built heights from field mode or a survey CSV, compared with the design.
import { useEffect, useMemo, useState } from 'react';
import type { Grid, Pt } from '../core/grid';
import type { Units } from '../core/units';
import type { Shot } from '../core/fieldMode';
import { AsBuilt, autoOffset, checkProgress, progressCsv, ProgressResult } from '../core/progress';
import { parseSurveyCsv } from '../core/survey';
import { lonLatToUtm } from '../core/utm';
import { tr } from '../core/i18n';

export interface AsBuiltSet { pts: AsBuilt[]; label: string; phone: boolean }
type Datum = 'auto' | 'none' | 'manual';

/** Colour of a checked point on the map and in the PDF. */
export const STATUS_COLOR: Record<string, string> = { ongrade: '#2f9e44', cut: '#c23a22', fill: '#2a6fc0', overcut: '#f08c00', overfill: '#f08c00', outside: '#8a8f93' };

export function useProgressCheck(g: Grid, mask: Uint8Array | null, surface: Float32Array | null, fieldKey: string) {
  const [set, setSet] = useState<AsBuiltSet | null>(null);
  const [tol, setTol] = useState(0.03);
  const [datum, setDatum] = useState<Datum>('none');
  const [manual, setManual] = useState(0);
  const [show, setShow] = useState(true);
  // as-built points belong to the field they were measured on
  useEffect(() => { setSet(null); }, [fieldKey]);
  const auto = useMemo(() => (set && mask && surface ? autoOffset(g, mask, surface, set.pts, tol) : null), [set, g, mask, surface, tol]);
  const offset = datum === 'auto' ? auto?.offset ?? 0 : datum === 'manual' ? manual : 0;
  const result = useMemo<ProgressResult | null>(() => (set && mask && surface ? checkProgress(g, mask, surface, set.pts, { tol, offset }) : null), [set, g, mask, surface, tol, offset]);
  const load = (s: AsBuiltSet) => { setSet(s); setDatum(s.phone ? 'auto' : 'none'); setShow(true); };
  const mapPts = useMemo(() => (result && show ? result.points.map((p) => ({ pt: [p.x, p.y] as Pt, color: STATUS_COLOR[p.status], remaining: p.remaining, id: p.id })) : []), [result, show]);
  return { set, load, clear: () => setSet(null), tol, setTol, datum, setDatum, manual, setManual, show, setShow, auto, offset, result, mapPts };
}
export type ProgressCheck = ReturnType<typeof useProgressCheck>;

/** Tolerance choices in display units, keeping the current value even when it reads the same as a listed one. */
function tolOptions(base: number[], cur: number, U: Units): [number, string][] {
  const out = new Map<string, number>();
  for (const v of base) out.set(U.depth(v), v);
  out.set(U.depth(cur), cur);
  return [...out].map(([t, v]) => [v, t] as [number, string]).sort((a, b) => a[0] - b[0]);
}

const MAX_BYTES = 50 * 1024 * 1024, MAX_POINTS = 200_000;

/** Shots recorded in field mode that carry a measured height. */
export function shotsAsBuilt(shots: Shot[]): AsBuilt[] {
  return shots.filter((s) => Number.isFinite(s.z)).map((s) => ({ x: s.x, y: s.y, z: s.z!, zAcc: s.zAcc, id: String(s.n) }));
}

export function ProgressPanel({ pc, shots, U, zone, epsg, onMsg, onSave, onPdf, toLonLat, fileBase, busy }: {
  pc: ProgressCheck; shots: Shot[]; U: Units; zone: number; epsg: number; fileBase: string; busy: boolean;
  onMsg: (m: string) => void; onSave: (name: string, data: string, type: string) => void; onPdf: () => void;
  toLonLat: (x: number, y: number) => [number, number];
}) {
  const [feet, setFeet] = useState(false);
  const withZ = shotsAsBuilt(shots);
  const r = pc.result, s = r?.stats;
  const pct = (v: number) => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—');
  const zAccs = pc.set?.pts.map((p) => p.zAcc).filter((v): v is number => Number.isFinite(v)).sort((a, b) => a - b) ?? [];
  const zAccMed = zAccs.length ? zAccs[Math.floor(zAccs.length / 2)] : NaN;

  async function onFile(f: File) {
    if (f.size > MAX_BYTES) { onMsg(tr('That file is {0} MB; as-built files over {1} MB are not read.', (f.size / 1048576).toFixed(0), MAX_BYTES / 1048576)); return; }
    try {
      const parsed = parseSurveyCsv(await f.text(), feet ? 0.3048 : 1);
      if (!parsed.points.length) { onMsg(tr('No x,y,z rows found in that file.')); return; }
      if (parsed.points.length > MAX_POINTS) { onMsg(tr('That file has {0} points; the progress check reads up to {1}. Thin it first.', parsed.points.length.toLocaleString(), MAX_POINTS.toLocaleString())); return; }
      const pts = parsed.points.map((p, n) => {
        const [x, y] = parsed.geographic ? lonLatToUtm(p.x, p.y, zone) : feet ? [p.x * 0.3048, p.y * 0.3048] : [p.x, p.y];
        return { x, y, z: p.z, id: String(n + 1) };
      });
      pc.load({ pts, label: f.name, phone: false });
      onMsg(tr('Read {0} as-built points from {1}{2}.', pts.length, f.name, parsed.skipped ? tr(' ({0} rows skipped)', parsed.skipped) : ''));
    } catch (e) { onMsg(tr('Could not read {0} ({1}).', f.name, (e as Error).message)); }
  }

  return (
    <div className="prog">
      <p className="small muted">{tr('After the machines have been through, measure heights across the field and see what is still left to cut or fill.')}</p>
      <div className="row2">
        <button disabled={!withZ.length} title={withZ.length ? tr('Points recorded in field mode that have a measured height') : tr('Record points in field mode first. Each needs a height from the GPS.')}
          onClick={() => { pc.load({ pts: withZ, label: tr('{0} field-mode point{1}', withZ.length, withZ.length > 1 ? 's' : ''), phone: true }); }}>
          {tr('📍 Use {0} field point{1}', withZ.length || '', withZ.length === 1 ? '' : 's')}
        </button>
        <label className="tool-file btn-like" title={tr('CSV of x,y,z (UTM metres, US feet, or lat/lon) from a rover, total station or TerraGrade\'s own field-points CSV')}>{tr('⇪ Import as-built CSV')}
          <input type="file" accept=".csv,.txt,.xyz,.tsv" aria-label={tr('Import as-built CSV')} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} /></label>
      </div>
      <label className="small"><input type="checkbox" checked={feet} onChange={(e) => setFeet(e.target.checked)} />{tr(' CSV values are in US feet')}</label>
      {shots.length > 0 && !withZ.length && <p className="small warn-text">{tr('Recorded field points without a height: {0}. This phone\'s GPS gave none. Use a GPS receiver or import a survey.', shots.length)}</p>}
      {pc.set && r && s && (<>
        <div className="row-sb small"><b>{pc.set.label}</b><button className="link" onClick={pc.clear}>{tr('Clear')}</button></div>
        <div className="prog-big"><b className="mono">{pct(s.pctAll)}</b><span>{tr('done where checked')}</span></div>
        <div className="cf2">
          <div><span>{tr('Cut left')}</span><b className="cut mono">{U.vol(s.remCut)}</b><em>{tr('{0} · {1} done', U.volUnit, pct(s.pctCut))}</em></div>
          <div><span>{tr('Fill left')}</span><b className="fill mono">{U.vol(s.remFill)}</b><em>{tr('{0} · {1} done', U.volUnit, pct(s.pctFill))}</em></div>
        </div>
        <table className="kv"><tbody>
          <tr><th>{tr('Points')}</th><td className="mono">{tr('{0} on grade · {1} cut · {2} fill', s.onGrade, s.cutLeft, s.fillLeft)}{s.over ? tr(' · {0} past grade', s.over) : ''}</td></tr>
          {s.n > s.inField && <tr><th>{tr('Off the field')}</th><td className="mono">{s.n - s.inField}</td></tr>}
          <tr><th>{tr('Checked')}</th><td className="mono">{tr('{0} of the field ({1} {2})', pct(s.coverage), U.area(s.checkedArea), U.areaUnit)}</td></tr>
          <tr><th>{tr('Most left')}</th><td className="mono">{tr('cut {0} · fill {1}', U.depth(s.maxCutLeft), U.depth(s.maxFillLeft))}</td></tr>
        </tbody></table>
        {s.coverage < 0.6 && s.inField > 0 && <p className="small warn-text">{tr('Only {0} of the field is near a measured point; the volumes cover that part only. Walk a grid every {1} or so for the whole field.', pct(s.coverage), U.dist(Math.max(10, s.radius)))}</p>}
        {s.inField === 0 && <p className="small warn-text">{tr('None of these points are inside the field. Check the coordinate system (UTM metres in this field\'s zone, or lat/lon).')}</p>}
        <div className="row-sb"><span className="small">{tr('On grade within')}</span>
          <select value={pc.tol} onChange={(e) => pc.setTol(+e.target.value)} aria-label={tr('On-grade tolerance')}>
            {tolOptions(U.sys === 'us' ? [0.05, 0.1, 0.15, 0.2].map((f) => f * 0.3048) : [0.02, 0.03, 0.05, 0.1], pc.tol, U).map(([v, t]) => <option key={v} value={v}>±{t}</option>)}
          </select></div>
        <div className="row-sb"><span className="small">{tr('Heights')}</span>
          <select value={pc.datum} onChange={(e) => pc.setDatum(e.target.value as Datum)} aria-label={tr('Height reference')}>
            <option value="none">{tr('Use as measured')}</option>
            <option value="auto">{tr('Match lidar on untouched ground')}</option>
            <option value="manual">{tr('Shift by…')}</option>
          </select>
          <button className="info" title={tr('Phone and many GPS receivers give heights above the WGS84 ellipsoid, which can be 30 m off lidar heights. \'Match lidar\' shifts all points so ground outside the field (or ground the plan does not touch) agrees with the before-work lidar. A survey on the same datum as the lidar needs no shift.')}>i</button></div>
        {pc.datum === 'manual' && <div className="row-sb"><span className="small">{tr('Add to every height ({0})', U.sys === 'us' ? 'ft' : 'm')}</span>
          <input type="number" step={0.01} value={+(U.sys === 'us' ? pc.manual / 0.3048 : pc.manual).toFixed(3)} onChange={(e) => pc.setManual((+e.target.value || 0) * (U.sys === 'us' ? 0.3048 : 1))} /></div>}
        {pc.datum === 'auto' && (pc.auto
          ? <p className="small muted">{tr('Shifted {0} to match the lidar at {1} point{2} {3}.', U.depth(pc.auto.offset, true), pc.auto.n, pc.auto.n > 1 ? 's' : '', pc.auto.from === 'outside' ? tr('outside the field') : tr('where the plan moves no dirt'))}</p>
          : <p className="small warn-text">{tr('No untouched ground to match against. Record a point or two just outside the field, on ground the machines did not move.')}</p>)}
        {pc.set.phone && Number.isFinite(zAccMed) && zAccMed > 0.1 && <p className="small warn-text">{tr('GPS heights are only good to about ±{0}. That is fine to see which areas are untouched, not to judge grade. Use an RTK receiver or a survey for that.', U.depth(zAccMed))}</p>}
        <label className="small"><input type="checkbox" checked={pc.show} onChange={(e) => pc.setShow(e.target.checked)} />{tr(' Show what is left on the map')}</label>
        <div className="row2">
          <button className="green" disabled={busy} onClick={onPdf}>{busy ? tr('Working…') : tr('⇩ Progress report (PDF)')}</button>
          <button onClick={() => onSave(`${fileBase}-progress.csv`, progressCsv(r, epsg, toLonLat), 'text/csv')}>CSV</button>
        </div>
      </>)}
    </div>
  );
}
