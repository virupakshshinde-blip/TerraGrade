// Flood tab, part 5: every clear satellite picture of the field since 2017 on one timeline,
// with how often the field flooded and for how long.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Grid, Pt } from '../core/grid';
import { Fetch, sampleToGrid } from '../core/flood';
import {
  dryFor, fieldWeights, FloodEvent, folderId, HistDay, HISTORY_START, HistorySummary, HistPic, historyWindow, HistWindow, listHistory,
  loadHistory, picWindow, readHistoryPic, saveHistory, summarise,
} from '../core/floodHistory';
import { lonLatToUtm, utmToLonLat } from '../core/utm';
import type { SceneRow } from './FloodPanel';
import { dateText, tr } from '../core/i18n';
import { trx } from './trx';

const PARALLEL = 6; // browsers open six connections to one host

export function useHistory(g: Grid, mask: Uint8Array | null, zone: number, fieldKey: string, active: boolean) {
  const [pics, setPics] = useState<HistPic[]>([]);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [complete, setComplete] = useState(false); // every listed picture has been read
  const [minShare, setMinShare] = useState(0.1);
  const [skipSeason, setSkipSeason] = useState(false);
  const run = useRef<AbortController | null>(null);

  const place = useMemo(() => {
    if (!active) return null;
    const ll = (fx: number, fy: number) => utmToLonLat(g.x0 + fx * g.w * g.cell, g.yTop - fy * g.h * g.cell, zone) as [number, number];
    const centre = ll(0.5, 0.5);
    try { return { win: historyWindow([ll(0, 0), ll(1, 0), ll(0, 1), ll(1, 1)], centre), centre, err: '' }; } catch (e) { return { win: null, centre, err: (e as Error).message }; }
  }, [g, zone, active]);
  const win = place?.win ?? null;
  const toPic = (w: HistWindow) => (x: number, y: number): Pt => {
    const [lon, lat] = utmToLonLat(x, y, zone);
    return lonLatToUtm(lon, lat, w.epsg % 100, w.epsg < 32700);
  };

  // another field: stop reading and forget this one
  useEffect(() => () => { run.current?.abort(); run.current = null; }, [fieldKey]);
  useEffect(() => {
    setPics([]); setBusy(''); setNote(''); setComplete(false); setSkipSeason(false);
  }, [fieldKey]);
  // show what an earlier visit already read
  useEffect(() => {
    if (!win) return;
    let live = true;
    loadHistory(win.key).then((s) => { if (live && s && !run.current) { setPics(s.pics); setComplete(s.complete); } });
    return () => { live = false; };
  }, [win?.key, fieldKey]);

  async function read() {
    if (!win || !place) return;
    run.current?.abort();
    const ac = new AbortController();
    run.current = ac;
    const f: Fetch = (url) => fetch(url, { signal: ac.signal });
    setNote(''); setComplete(false); setBusy(tr('Listing pictures since 2017…'));
    try {
      const folders = await listHistory(win, HISTORY_START, new Date().toISOString().slice(0, 10), f, (d, n) => { if (!ac.signal.aborted) setBusy(tr('Listing pictures since 2017… {0}%', Math.round((d / n) * 100))); }, ac.signal);
      if (ac.signal.aborted) return;
      const ids = new Set(folders.map(folderId));
      const have = (pics.length ? pics : (await loadHistory(win.key))?.pics ?? []).filter((p) => ids.has(p.id)); // a reprocessed picture replaces the old one
      const got = new Map(have.map((p) => [p.id, p]));
      const todo = folders.filter((x) => !got.has(folderId(x)));
      const t0 = Date.now();
      let next = 0, done = 0, failed = 0, last = t0, saved = t0;
      const worker = async () => {
        while (next < todo.length && !ac.signal.aborted) {
          const folder = todo[next++];
          try { const p = await readHistoryPic(folder, win, place.centre, f, ac.signal); got.set(p.id, p); } catch { if (ac.signal.aborted) return; failed++; }
          done++;
          const now = Date.now();
          if (now - last > 1000 || done === todo.length) {
            last = now;
            const left = done >= 12 ? ((now - t0) / done) * (todo.length - done) / 60000 : NaN;
            setBusy(tr('Reading pictures, newest first… {0} of {1}{2}', done, todo.length, left > 0 ? tr(', about {0} left', left < 1 ? tr('a minute') : tr('{0} min', Math.ceil(left))) : ''));
            setPics([...got.values()]);
          }
          if (now - saved > 20000) { saved = now; void saveHistory(win.key, [...got.values()], false); }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      if (ac.signal.aborted) return;
      setPics([...got.values()]);
      setComplete(!failed);
      await saveHistory(win.key, [...got.values()], !failed);
      if (ac.signal.aborted) return;
      setBusy('');
      setNote(!folders.length ? tr('No Sentinel-2 pictures of this spot.') : failed ? failed === 1 ? tr('1 picture could not be read. Press the button to try it again.') : tr('{0} pictures could not be read. Press the button to try them again.', failed) : todo.length ? '' : tr('No new pictures.'));
    } catch (e) {
      if (!ac.signal.aborted) { setBusy(''); setNote(tr('Could not get the pictures ({0}).', (e as Error).message)); }
    }
  }
  function stop() {
    run.current?.abort();
    setBusy('');
    if (win) void saveHistory(win.key, pics, false);
  }

  const field = useMemo(() => (win && mask ? fieldWeights(g, mask, win, toPic(win)) : null), [g, mask, win]);
  const sum = useMemo(() => (field && field.px.length && pics.length ? summarise(pics, field, { minShare, skipSeason }) : null), [pics, field, minShare, skipSeason]);

  /** A picture as a row the flood map can use. */
  function row(d: HistDay): SceneRow | null {
    const p = pics.find((o) => o.id === d.id);
    if (!p?.scene || !win) return null;
    return { scene: p.scene, state: 'ok', cls: sampleToGrid(g, picWindow(p, win), toPic(win)) };
  }
  return { sum, busy, note: place?.err ? tr('Flood history is off: {0}.', place.err) : note, read, stop, minShare, setMinShare, skipSeason, setSkipSeason, row, canRead: !!win && !!mask, started: pics.length > 0, complete };
}
export type HistoryState = ReturnType<typeof useHistory>;

const pct = (v: number) => (Number.isFinite(v) ? `${v > 0 && v < 0.01 ? '<1' : Math.round(v * 100)}%` : '—');
const fmt = (d: string, o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }) => dateText(new Date(`${d}T00:00:00Z`), { ...o, timeZone: 'UTC' });
const md = (s: string) => fmt(`2024-${s}`, { day: 'numeric', month: 'short' });
/** "5 to 14 days"; "5 days or more" when no dry picture closes it off. */
export const span = (min: number, max: number | null) => (max === null ? (min === 1 ? tr('1 day or more') : tr('{0} days or more', min)) : max <= min ? (min === 1 ? tr('1 day') : tr('{0} days', min)) : tr('{0} to {1} days', min, max));

const MONTHS = 'JFMAMJJASOND';
const W = 264, X0 = 28, ROW = 17, TOP = 12;
const doy = (d: string) => (Date.parse(`${d}T00:00:00Z`) - Date.UTC(Number(d.slice(0, 4)), 0, 1)) / 86_400_000;
const xOf = (d: string) => X0 + (doy(d) / 366) * (W - X0 - 2);
const shade = (w: number) => (w >= 0.5 ? 'w3' : w >= 0.25 ? 'w2' : 'w1');

/** One row per year, one tick per clear picture: short grey = no flood, tall blue = flooded, lighter = more water. */
function Timeline({ s, skip, shown, onPick }: { s: HistorySummary; skip: boolean; shown: string; onPick: (d: HistDay) => void }) {
  const [hover, setHover] = useState<HistDay | null>(null);
  const y0 = Number(HISTORY_START.slice(0, 4)), y1 = Math.max(y0, ...s.days.map((d) => Number(d.date.slice(0, 4))));
  const years = Array.from({ length: y1 - y0 + 1 }, (_, k) => y0 + k);
  const H = TOP + years.length * ROW + 2;
  const top = (d: string) => TOP + (Number(d.slice(0, 4)) - y0) * ROW;
  const nearest = (e: React.PointerEvent<SVGSVGElement> | React.MouseEvent<SVGSVGElement>): HistDay | null => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W, yr = y0 + Math.floor((((e.clientY - r.top) / r.height) * H - TOP) / ROW);
    let best: HistDay | null = null, bd = 8;
    for (const d of s.days) if (Number(d.date.slice(0, 4)) === yr) { const q = Math.abs(xOf(d.date) - x); if (q < bd) { bd = q; best = d; } }
    return best;
  };
  const mark = hover ?? s.days.find((d) => d.id === shown) ?? null;
  return (
    <div className="fh-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={tr('Timeline of {0} clear pictures, one row per year; floods are listed below', s.days.length)}
        onPointerMove={(e) => setHover(nearest(e))} onPointerLeave={() => setHover(null)} onClick={(e) => { const d = nearest(e); if (d) onPick(d); }}>
        {[...MONTHS].map((m, k) => <text key={k} x={X0 + ((k + 0.5) / 12) * (W - X0 - 2)} y={8} textAnchor="middle" className="ff-lbl">{m}</text>)}
        {s.season && skip && <rect x={xOf(`2024-${s.season.from}`)} y={TOP} width={xOf(`2024-${s.season.to}`) - xOf(`2024-${s.season.from}`)} height={years.length * ROW} className="fh-season" />}
        {years.map((y, k) => (<g key={y}>
          <text x={0} y={TOP + k * ROW + 12} className="ff-lbl">{y}</text>
          <line x1={X0} x2={W - 2} y1={TOP + k * ROW + ROW - 2} y2={TOP + k * ROW + ROW - 2} className="fh-base" />
        </g>))}
        {s.days.map((d) => {
          const h = d.flooded ? 13 : 4;
          return <rect key={d.id} x={xOf(d.date) - 1} y={top(d.date) + ROW - 2 - h} width={2} height={h} className={d.flooded ? shade(d.water) : 'dry'} />;
        })}
        {mark && <rect x={xOf(mark.date) - 3} y={top(mark.date)} width={6} height={ROW - 1} rx={2} className="fh-mark" />}
      </svg>
      <div className="ff-tip small">{hover
        ? tr('{0}: water on {1}{2}, {3} of field seen', fmt(hover.date), pct(hover.water), hover.regular ? tr(' (left out)') : '', pct(hover.clear))
        : tr('Each tick is a clear picture. Tap one to see it on the map.')}</div>
      <div className="small muted fh-key">{trx('{0} no flood {1} under 25% {2} 25–50% {3} over 50% under water', <i className="dry" />, <i className="w1" />, <i className="w2" />, <i className="w3" />)}</div>
    </div>
  );
}

export function HistorySection({ fh, shown, onShow, onCsv }: { fh: HistoryState; shown: string; onShow: (flood: SceneRow, dry: SceneRow | null) => void; onCsv: (s: HistorySummary) => void }) {
  const s = fh.sum;
  const [all, setAll] = useState(false);
  const pick = (d: HistDay) => {
    const flood = fh.row(d), dryDay = s ? dryFor(s.days, d.date) : null;
    if (flood) onShow(flood, dryDay ? fh.row(dryDay) : null);
  };
  const pickEvent = (e: FloodEvent) => { const d = s?.days.find((o) => o.id === e.worstId); if (d) pick(d); };
  const list = s ? [...s.events].reverse() : [];
  return (
    <div className="ff fh">
      <div className="flood-step"><b>{tr('5. Flood history')}</b><button className="info" title={tr('Reads every Sentinel-2 picture of the field since 2017 and keeps the ones where at least half the field could be seen. Water in 7 of 10 clear pictures is a river or pond and is left out. A flood runs from the first flooded picture to the last with no dry picture between; pictures more than 30 days apart are not joined.')}>i</button></div>
      {!fh.started && !fh.busy && <p className="small muted">{tr('How often has this field flooded, and for how long? The first read takes several minutes and is kept in this browser.')}</p>}
      {fh.busy
        ? <button onClick={fh.stop}>{tr('Stop')}</button>
        : <button className="blue" disabled={!fh.canRead} onClick={fh.read}>{!fh.started ? tr('Read all pictures since 2017') : fh.complete ? tr('↻ Check for new pictures') : tr('Carry on reading')}</button>}
      {fh.busy && <p className="small muted">{fh.busy}</p>}
      {fh.started && !fh.busy && !fh.complete && <p className="small warn-text">{tr('Not every picture has been read, so the numbers below are not final.')}</p>}
      {fh.note && <p className="small muted">{fh.note}</p>}
      {s && s.days.length === 0 && !fh.busy && <p className="small muted">{tr('No clear picture of this field yet.')}</p>}
      {s && s.days.length > 0 && (<>
        <div className="row-sb small"><span>{tr('Share of field under water to count as a flood')}</span>
          <select aria-label={tr('Flood threshold')} value={fh.minShare} onChange={(e) => fh.setMinShare(Number(e.target.value))}>
            {[0.05, 0.1, 0.25, 0.5].map((v) => <option key={v} value={v}>{pct(v)}</option>)}
          </select></div>
        <div className="fh-head">
          <div><b>{tr('{0} of {1}', s.yearsFlooded, s.years.length)}</b><span className="small muted">{tr('years flooded{0}', !fh.complete ? tr(' so far') : '')}</span></div>
          <div><b>{s.events.length}</b><span className="small muted">{tr('flood{0} seen', s.events.length === 1 ? '' : 's')}</span></div>
          <div><b>{pct(s.floodedShare)}</b><span className="small muted">{tr('of clear pictures')}</span></div>
        </div>
        {s.typical && s.longest && s.worst && (<>
          <p className="small">{trx('A usual flood lasts {0}. The longest was {1}, from {2}.', <b>{span(s.typical.min, s.typical.max)}</b>, span(s.longest.minDays, s.longest.maxDays), fmt(s.longest.first))}</p>
          <p className="small">{trx('The widest covered {0} of the field on {1}.', <b>{pct(s.worst.worst)}</b>, fmt(s.worst.worstDate))}</p>
        </>)}
        {s.season && (
          <div className="fh-note small">
            <p>{tr('Water shows up here between {0} and {1} in {2} of {3} years. If you grow rice, that is likely planting water, which the satellite cannot tell from a flood.', md(s.season.from), md(s.season.to), s.season.years, s.season.ofYears)}</p>
            <label>{trx('{0} Leave those weeks out', <input type="checkbox" checked={fh.skipSeason} onChange={(e) => fh.setSkipSeason(e.target.checked)} />)}</label>
          </div>
        )}
        <Timeline s={s} skip={fh.skipSeason} shown={shown} onPick={pick} />
        {list.length > 0 && (
          <div className="flood-list" role="list" aria-label={tr('Floods, newest first')}>
            {(all ? list : list.slice(0, 5)).map((e) => (
              <button key={e.first} role="listitem" className={`flood-row fh-row ${shown === e.worstId ? 'on' : ''}`} title={tr('Show {0} on the map', fmt(e.worstDate))} onClick={() => pickEvent(e)}>
                <span className="mono">{fmt(e.first)}</span><span className="small">{span(e.minDays, e.maxDays)}</span><span className="small">{tr('{0} wet', pct(e.worst))}</span>
              </button>
            ))}
            {list.length > 5 && <button className="small" onClick={() => setAll(!all)}>{all ? tr('Show fewer') : tr('Show all {0}', list.length)}</button>}
          </div>
        )}
        <p className="small muted">{trx('{0} clear pictures; {1} more were too cloudy.{2}{3}', s.days.length, s.cloudy, s.longestGap && s.longestGap.days > 20 ? tr(' Longest blind spell: {0} days from {1}, so floods under monsoon cloud can be missed.', s.longestGap.days, fmt(s.longestGap.from)) : '', s.permShare >= 0.01 ? tr(' River or pond, not counted: {0} of the field.', pct(s.permShare)) : '')}</p>
        <button onClick={() => onCsv(s)}>{tr('⇩ All dates (CSV)')}</button>
      </>)}
    </div>
  );
}
