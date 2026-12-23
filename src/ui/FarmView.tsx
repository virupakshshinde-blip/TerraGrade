import { useMemo, useState } from 'react';
import type { Units } from '../core/units';
import { FarmRow, FarmSort, farmTotals, sortFarm } from '../core/farm';
import { tr } from '../core/i18n';
import { trx } from './trx';

/** Outline colour on the map for a field's cut per hectare (m³/ha): light work green, heavy red, no results grey. */
export function farmColour(cutPerHa: number): string {
  if (!Number.isFinite(cutPerHa)) return '#9aa6ab';
  return cutPerHa < 150 ? '#38c172' : cutPerHa < 400 ? '#f2a93b' : '#ef5b4c';
}

interface Props {
  rows: FarmRow[];
  U: Units;
  /** Name of the field open now, if it is a saved one. */
  current: string;
  hover: string;
  onHover: (name: string) => void;
  onZoom: (name: string) => void;
  onFitAll: () => void;
  onOpen: (name: string) => void;
  onDelete: (name: string) => void;
  onCsv: () => void;
  onClose: () => void;
  /** Save the field on screen; null when there is no closed field to save. */
  onSave: ((name: string) => void) | null;
  defaultName: string;
}

const COLS: [FarmSort, string, string][] = [
  ['name', 'Field', ''],
  ['area', 'Area', 'Field area'],
  ['cut', 'Cut', 'Dirt to cut for the saved design'],
  ['fill', 'Fill', 'Dirt to fill for the saved design'],
  ['cutPerHa', 'Cut / area', 'Cut for each acre or hectare: how heavy the dirt work is'],
  ['maxCut', 'Deepest cut', 'Deepest single cut in the field'],
  ['relief', 'Relief', 'Highest minus lowest ground'],
  ['wet', 'Standing water', 'Share of the field where water stands after rain, before any work'],
  ['savedAt', 'Saved', ''],
];

/** All saved fields in one table, next to the map that shows them all. */
export function FarmView(p: Props) {
  const [by, setBy] = useState<FarmSort>('cutPerHa');
  const [desc, setDesc] = useState(true);
  const [name, setName] = useState('');
  const rows = useMemo(() => sortFarm(p.rows, by, desc), [p.rows, by, desc]);
  const t = useMemo(() => farmTotals(p.rows), [p.rows]);
  const U = p.U, us = U.sys === 'us';
  const perArea = (m3ha: number) => (us ? m3ha / 0.764554858 / 2.4710538 : m3ha);
  const maxPer = Math.max(0, ...p.rows.map((r) => (Number.isFinite(r.cutPerHa) ? r.cutPerHa : 0)));
  const missing = t.fields - t.withResults;

  const sortBy = (c: FarmSort) => { if (c === by) setDesc(!desc); else { setBy(c); setDesc(c !== 'name'); } };
  const saveName = (name || p.defaultName).trim();

  return (
    <section className="farm" aria-label={tr('Farm view')}>
      <header className="farm-head">
        <div>
          <b>{tr('Farm')}</b>
          <span className="muted small"> {tr('{0} field{1} · {2} {3}', t.fields, t.fields === 1 ? '' : 's', U.area(t.area), U.areaUnit)}</span>
        </div>
        <div className="row">
          <button disabled={!t.fields} onClick={p.onFitAll} title={tr('Fit the map to every saved field')}>{tr('Show all')}</button>
          <button disabled={!t.fields} onClick={p.onCsv} title={tr('Download this table as a spreadsheet (CSV)')}>CSV</button>
          <button className="icon" aria-label={tr('Close farm view')} onClick={p.onClose}>×</button>
        </div>
      </header>

      {p.onSave && (
        <div className="farm-save row">
          <input aria-label={tr('Field name')} maxLength={100} placeholder={p.defaultName || tr('Field name')} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="primary" disabled={!saveName} onClick={() => { p.onSave!(saveName); setName(''); }}>{tr('Save this field')}</button>
        </div>
      )}

      {t.fields > 0 && (
        <div className="farm-tot">
          <div><span>{tr('Fields')}</span><b className="mono">{t.fields}</b></div>
          <div><span>{tr('Area')}</span><b className="mono">{U.area(t.area)}</b><em>{U.areaUnit}</em></div>
          <div><span>{tr('Cut')}</span><b className="mono cut">{t.withResults ? U.vol(t.cut) : '—'}</b><em>{U.volUnit}</em></div>
          <div><span>{tr('Fill')}</span><b className="mono fill">{t.withResults ? U.vol(t.fill) : '—'}</b><em>{U.volUnit}</em></div>
        </div>
      )}
      {missing > 0 && t.fields > 0 && (
        <p className="small muted farm-note">{missing === t.fields ? tr('No field has saved results yet: open each one and save again to fill in cut, fill and water.') : tr('Fields with no saved results yet: {0}. Open each one and save again to fill in cut, fill and water.', missing)}{t.withResults ? tr(' Totals count only the fields with results.') : ''}</p>
      )}

      {t.fields === 0 ? (
        <p className="small muted farm-empty">{tr('No saved fields yet. Draw or import a field, let the elevation load, then save it here. Every field you save shows up on the map and in this table.')}</p>
      ) : (
        <div className="farm-scroll">
          <table className="farm-table">
            <thead>
              <tr>{COLS.map(([c, label, tip]) => (
                <th key={c} aria-sort={by === c ? (desc ? 'descending' : 'ascending') : 'none'}>
                  <button title={tip ? tr(tip) : undefined} onClick={() => sortBy(c)}>{tr(label)}{by === c ? (desc ? ' ▾' : ' ▴') : ''}</button>
                </th>
              ))}<th><span className="sr">{tr('Actions')}</span></th></tr>
              <tr className="units">
                <th /><th>{U.areaUnit}</th><th>{U.volUnit}</th><th>{U.volUnit}</th><th>{us ? 'yd³/ac' : 'm³/ha'}</th><th>{U.depthUnit}</th><th>{U.depthUnit}</th><th>%</th><th /><th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const s = r.summary;
                return (
                  <tr key={r.name} className={`${p.hover === r.name ? 'hi' : ''} ${p.current === r.name ? 'cur' : ''}`}
                    onMouseEnter={() => p.onHover(r.name)} onMouseLeave={() => p.onHover('')}>
                    <td className="nm"><span>
                      <i className="dot" style={{ background: farmColour(r.cutPerHa) }} />
                      <button className="link plain" title={tr('Zoom the map to this field')} onClick={() => p.onZoom(r.name)}>{r.name}</button>
                      {p.current === r.name && <span className="tag">{tr('open')}</span>}
                    </span></td>
                    <td className="mono">{U.area(r.area)}</td>
                    <td className="mono cut">{s ? U.vol(s.cut) : '—'}</td>
                    <td className="mono fill">{s ? U.vol(s.fill) : '—'}</td>
                    <td className="mono">
                      {Number.isFinite(r.cutPerHa) ? (
                        <span className="bar-cell"><i style={{ width: `${maxPer ? (50 * r.cutPerHa) / maxPer : 0}px`, background: farmColour(r.cutPerHa) }} /><span>{Math.round(perArea(r.cutPerHa)).toLocaleString('en-US')}</span></span>
                      ) : '—'}
                    </td>
                    <td className="mono">{s ? U.depthValue(s.maxCut).toFixed(us ? 2 : 0) : '—'}</td>
                    <td className="mono">{s ? U.depthValue(s.relief).toFixed(us ? 1 : 0) : '—'}</td>
                    <td className="mono">{Number.isFinite(r.wetShare) ? `${(r.wetShare * 100).toFixed(1)}` : '—'}</td>
                    <td className="muted small">{r.savedAt ? new Date(r.savedAt).toLocaleDateString() : ''}</td>
                    <td className="act"><span>
                      <button className="primary sm" disabled={p.current === r.name} onClick={() => p.onOpen(r.name)}>{tr('Open')}</button>
                      <button className="icon" title={tr('Delete {0}', r.name)} aria-label={tr('Delete {0}', r.name)} onClick={() => { if (window.confirm(tr('Delete the saved field "{0}"? This can\'t be undone.', r.name))) p.onDelete(r.name); }}>🗑</button>
                    </span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {t.fields > 0 && (
        <p className="small muted farm-legend">
          {trx('Map outline: {0} light work {1} medium {2} heavy cut per {3} {4} no results', <i className="dot" style={{ background: farmColour(0) }} />, <i className="dot" style={{ background: farmColour(200) }} />, <i className="dot" style={{ background: farmColour(1000) }} />, U.areaUnit === 'ac' ? tr('acre') : tr('hectare'), <i className="dot" style={{ background: farmColour(NaN) }} />)}
        </p>
      )}
    </section>
  );
}
