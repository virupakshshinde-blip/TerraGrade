// Harvest planner: which booked fields are bare, and the order and days to level them in. A drawer over the map, like the farm view.
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import L from 'leaflet';
import type { Units } from '../core/units';
import type { SavedProject } from '../core/project';
import type { FarmRow } from '../core/farm';
import { DEFAULT_HAUL } from '../core/haul';
import { dayAdd, dayGap } from '../core/irrigation';
import {
  type Booking, type CropLook, cropLook, type CropState, freeFrom, type FreeFrom, type HarvestBook, type HarvestSettings, hoursToFit, jobHours, LIMITS, loadBook, LOOK_BACK, MAX_HOURS, mergeReadings,
  newBooking, planRoute, type Route, saveBook, shapeKey, shortDay, type Stop, watchFields,
} from '../core/harvest';
import { tr } from '../core/i18n';
import { trx } from './trx';

const localDay = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
/** Newest pictures can arrive some days late, so each check goes back over the last few. */
const OVERLAP = 10;
/** With no clear look for this long, the state may be out of date. */
const STALE = 15;

export interface HarvestRow { row: FarmRow; b: Booking | null; look: CropLook; free: { date: string; how: FreeFrom }; hours: number; hoursHow: 'user' | 'cut' | 'area'; by: string; stop: Stop | null; order: number }

export function useHarvest(rows: FarmRow[], projects: SavedProject[], open: boolean) {
  const [book, setBook] = useState<HarvestBook>(() => loadBook());
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  const today = localDay(), s = book.settings;

  function change(f: (b: HarvestBook) => HarvestBook) {
    setBook((old) => {
      const b = f(old);
      try { saveBook(b); } catch { /* storage full or blocked: still works until the page closes */ }
      return b;
    });
  }
  const setSettings = (p: Partial<HarvestSettings>) => change((b) => ({ ...b, settings: { ...b.settings, ...p } }));
  const setJob = (name: string, p: Partial<Booking>) => change((b) => (b.jobs[name] ? { ...b, jobs: { ...b.jobs, [name]: { ...b.jobs[name], ...p } } } : b));
  const book1 = (r: FarmRow, on: boolean) => change((b) => {
    const jobs = { ...b.jobs };
    if (on) jobs[r.name] ??= newBooking(r.ring); else delete jobs[r.name];
    return { ...b, jobs };
  });
  const bookAll = () => change((b) => ({ ...b, jobs: { ...Object.fromEntries(rows.map((r) => [r.name, newBooking(r.ring)])), ...b.jobs } }));

  const table = useMemo(() => {
    if (!open) return { list: [] as HarvestRow[], route: null as Route | null, longer: null as number | null };
    const list: HarvestRow[] = rows.map((row) => {
      const b = Object.hasOwn(book.jobs, row.name) ? book.jobs[row.name] : null, pr = projects.find((q) => q.name === row.name);
      // a field drawn again elsewhere keeps its booking but not the old ground's readings
      const look = cropLook(b && b.shape === shapeKey(row.ring) ? b.looks.filter((r) => r.date >= dayAdd(today, -LOOK_BACK - OVERLAP)) : []);
      const free = b ? freeFrom(b, look, s.clearing, today) : { date: '', how: 'none' as const };
      const h = jobHours(b ?? newBooking([]), row.area, row.summary?.cut, pr?.haul?.m3PerHour ?? DEFAULT_HAUL.m3PerHour, s.perHa);
      return { row, b, look, free, hours: h.hours, hoursHow: h.how, by: b?.by || s.by, stop: null, order: 0 };
    });
    const done = list.filter((r) => r.b?.done).sort((a, b) => (a.b!.done < b.b!.done ? 1 : -1));
    const input = {
      jobs: list.filter((r) => r.b && !r.b.done && r.free.date).map((r) => ({ name: r.row.name, at: r.row.centre, hours: r.hours, free: r.free.date, by: r.by })),
      start: s.start > today ? s.start : today, dayHours: s.dayHours, kmh: s.kmh, base: s.base ?? done[0]?.row.centre ?? null,
    };
    const route = planRoute(input), at = new Map(route.stops.map((q, k) => [q.name, k]));
    for (const r of list) { const k = r.b ? at.get(r.row.name) : undefined; if (k !== undefined) { r.stop = route.stops[k]; r.order = k + 1; } }
    // the route first, then booked fields with no date yet, then finished ones, then the rest
    const rank = (r: HarvestRow) => (r.order ? r.order : r.b && !r.b.done ? 1e4 : r.b ? 1e5 : 1e6);
    list.sort((a, b) => rank(a) - rank(b) || a.row.name.localeCompare(b.row.name));
    return { list, route, longer: route.late ? hoursToFit(input) : null };
  }, [open, rows, projects, book, today]);

  async function check() {
    const todo = table.list.filter((r) => r.b && !r.b.done);
    if (!todo.length) return;
    job.current?.abort();
    const ac = new AbortController(); job.current = ac;
    setNote(''); setBusy(tr('Looking for pictures…'));
    const start = dayAdd(today, -LOOK_BACK), from = new Map(todo.map((r) => {
      const b = r.b!, last = b.looks[b.looks.length - 1]?.date, again = b.checked && last && b.shape === shapeKey(r.row.ring) ? dayAdd(last, -OVERLAP) : start;
      return [r.row.name, again > start ? again : start];
    }));
    try {
      const { got, failed, pictures } = await watchFields(todo.map((r) => ({ name: r.row.name, ring: r.row.ring, centre: r.row.centre })), (n) => from.get(n)!, today,
        (d, n) => { if (!ac.signal.aborted) setBusy(tr('Reading picture {0} of {1}…', Math.min(d + 1, n), n)); }, ac.signal);
      if (ac.signal.aborted) return;
      change((b) => {
        const jobs = { ...b.jobs };
        for (const r of todo) {
          const j = jobs[r.row.name], shape = shapeKey(r.row.ring);
          // with pictures missing, the next check reads the whole season again
          if (j) jobs[r.row.name] = { ...j, shape, checked: failed ? '' : today, looks: mergeReadings(j.shape === shape ? j.looks : [], got.get(r.row.name) ?? [], start) };
        }
        return { ...b, jobs };
      });
      setNote(failed ? tr('{0} of {1} pictures could not be read. Check again later to fill the gaps.', failed, pictures) : '');
    } catch (e) { if (!ac.signal.aborted) setNote(tr('Could not read the satellite pictures ({0}).', (e as Error).message)); }
    if (job.current === ac) { setBusy(''); job.current = null; }
  }
  const stop = () => { job.current?.abort(); job.current = null; setBusy(''); };
  return { ...table, settings: s, setSettings, setJob, book: book1, bookAll, busy, note, setNote, check, stop, today };
}
export type HarvestPlan = ReturnType<typeof useHarvest>;

export const STATE_COLOUR: Record<CropState, string> = { bare: '#38c172', check: '#b5cf4a', straw: '#f2a93b', turning: '#e8d36a', standing: '#5aa8ff', again: '#ef5b4c', unseen: '#9aa6ab' };
export function stateText(s: CropState): string {
  return s === 'bare' ? tr('Bare') : s === 'check' ? tr('Looks bare') : s === 'straw' ? tr('Ripe or cut') : s === 'turning' ? tr('Turning') : s === 'standing' ? tr('Crop standing') : s === 'again' ? tr('Green again') : tr('Not checked');
}
function stateHint(l: CropLook): string {
  const between = l.last ? tr('between {0} and {1}', shortDay(l.last), shortDay(l.first)) : l.first ? tr('by {0}', shortDay(l.first)) : '';
  switch (l.state) {
    case 'bare': return l.last ? tr('The ground came bare {0}: no crop and no straw in two pictures.', between) : tr('No crop and no straw seen on any date.');
    case 'check': return tr('Bare in one picture only. The next clear one will settle it.');
    case 'straw': return tr('The green went {0}, but straw still covers the ground. Ripe wheat looks like this too: ask the farmer.', between);
    case 'turning': return tr('The crop is losing its green.');
    case 'standing': return tr('A crop, or something green, covers the field.');
    case 'again': return tr('The field was bare and is green again: the next crop, or weeds.');
    default: return tr('Press Check satellite.');
  }
}
const hrs = (h: number) => (h < 100 ? +h.toFixed(1) : Math.round(h));

/** The route as a line on the map, in driving order. The fields and their numbers are drawn by the farm layer. */
export function useRouteLayer(h: HarvestPlan, on: boolean, mapRef: RefObject<L.Map | null>) {
  const pts = on && h.route ? h.route.stops.map((s) => h.list.find((r) => r.row.name === s.name)!.row.centre) : [];
  const key = pts.map((p) => p.join()).join(';') + (h.settings.base?.join() ?? '');
  useEffect(() => {
    const m = mapRef.current;
    if (!on || !m || !pts.length) return;
    const g = L.layerGroup().addTo(m), all = h.settings.base ? [h.settings.base, ...pts] : pts;
    const ll = all.map(([x, y]) => [y, x] as L.LatLngTuple);
    L.polyline(ll, { color: '#000', weight: 6, opacity: 0.35, interactive: false }).addTo(g);
    L.polyline(ll, { color: '#fff', weight: 2.5, opacity: 0.95, dashArray: '7 6', interactive: false }).addTo(g);
    if (h.settings.base) L.circleMarker(ll[0], { radius: 6, color: '#fff', weight: 2, fillColor: '#f2a93b', fillOpacity: 1 }).bindTooltip(tr('Machine starts here')).addTo(g);
    return () => { g.remove(); };
  }, [on, key]);
}

interface Props {
  h: HarvestPlan;
  U: Units;
  online: boolean;
  hover: string;
  onHover: (name: string) => void;
  onZoom: (name: string) => void;
  onFitAll: () => void;
  onCsv: () => void;
  onClose: () => void;
  onSave: ((name: string) => void) | null;
  defaultName: string;
  mapCentre: () => [number, number] | null;
}

/** A number box that keeps what is typed until it is left, then takes it if it makes sense. */
function Num({ value, hint, min, max, label, onSet }: { value: number | null; hint?: string; min: number; max: number; label: string; onSet: (v: number | null) => void }) {
  const shown = value === null ? '' : String(+value.toFixed(2));
  return <input key={shown} type="number" inputMode="decimal" step="any" min={min} max={max} aria-label={label} defaultValue={shown} placeholder={hint}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    onBlur={(e) => { const t = e.target.value, v = +t; if (t === shown) return; if (t === '' && hint !== undefined) onSet(null); else if (t !== '' && v >= min && v <= max) onSet(v); else e.target.value = shown; }} />;
}

export function HarvestPlanner({ h, U, online, hover, onHover, onZoom, onFitAll, onCsv, onClose, onSave, defaultName, mapCentre }: Props) {
  const [name, setName] = useState('');
  const { list, route, settings: s, today } = h, us = U.sys === 'us';
  const mine = list.filter((r) => r.b && !r.b.done), ready = mine.filter((r) => r.look.state === 'bare').length, undated = mine.filter((r) => !r.free.date).length;
  const dist = (km: number) => (us ? `${(km / 1.609344).toFixed(1)} mi` : `${km.toFixed(1)} km`);
  const MI = us ? 1.609344 : 1, AC = us ? 2.4710538 : 1; // an hour a hectare is less for an acre
  const checked = mine.reduce((a, r) => (r.b!.checked && (!a || r.b!.checked < a) ? r.b!.checked : a), '');
  const saveName = (name || defaultName).trim();

  // the days shown beside the table: today to the last job or finish-by date
  const t0 = today, t1 = [route?.end ?? '', ...mine.map((r) => r.by), ...mine.map((r) => r.free.date), dayAdd(today, 6)].reduce((a, b) => (a > b ? a : b));
  const days = Math.min(120, dayGap(t0, t1) + 1), pos = (d: string, end = false) => Math.max(0, Math.min(100, ((dayGap(t0, d) + (end ? 1 : 0)) / days) * 100));
  const bar = (r: HarvestRow) => {
    if (!r.b || r.b.done) return null;
    const q = r.stop, tip = q ? tr('{0}: {1} to {2}', r.row.name, shortDay(q.from), shortDay(q.to)) : r.row.name;
    return (
      <div className="hv-days" title={tip}>
        {r.free.date && <i className={`open ${r.free.how === 'guess' ? 'guess' : ''}`} style={{ left: `${pos(r.free.date)}%`, right: `${100 - (r.by ? pos(r.by, true) : 100)}%` }} />}
        {q && <i className={`work ${q.late ? 'late' : ''}`} style={{ left: `${pos(q.from)}%`, right: `${100 - pos(q.to, true)}%` }} />}
        {r.by && <i className="due" style={{ left: `${pos(r.by, true)}%` }} />}
      </div>
    );
  };

  return (
    <section className="farm hv" aria-label={tr('Harvest planner')}>
      <header className="farm-head">
        <div><b>{tr('Harvest planner')}</b><span className="muted small"> {mine.length ? tr('{0} booked, {1} bare now', mine.length, ready) : tr('finds bare fields and plans the route')}</span></div>
        <div className="row">
          {h.busy ? <><span className="small" role="status">{h.busy}</span><button onClick={h.stop}>{tr('Stop')}</button></>
            : <button className="primary" disabled={!mine.length || !online} onClick={h.check} title={tr('Reads the free Sentinel-2 pictures of your booked fields. The first check covers four months and can take a minute or two.')}>{tr('Check satellite')}</button>}
          <button disabled={!list.length} onClick={onFitAll} title={tr('Fit the map to every saved field')}>{tr('Show all')}</button>
          <button disabled={!route?.stops.length} onClick={onCsv} title={tr('Download the plan as a spreadsheet (CSV)')}>CSV</button>
          <button className="icon" aria-label={tr('Close harvest planner')} onClick={onClose}>×</button>
        </div>
      </header>

      <div className="hv-body">
        {onSave && (
          <div className="farm-save row">
            <input aria-label={tr('Field name')} maxLength={100} placeholder={defaultName || tr('Field name')} value={name} onChange={(e) => setName(e.target.value)} />
            <button disabled={!saveName} onClick={() => { onSave(saveName); setName(''); }}>{tr('Save this field')}</button>
          </div>
        )}
        {!online && <p className="small warn-text farm-note">{tr('No signal. The plan still works; checking the satellite needs internet.')}</p>}
        {h.note && <p className="small warn-text farm-note" role="alert">{h.note} <button className="link" onClick={() => h.setNote('')}>{tr('OK')}</button></p>}

        {list.length === 0 ? <p className="small muted farm-empty">{tr('No saved fields yet. Outline each field you have booked (⌖ and tap it, or draw it), then save it here.')}</p> : (<>
          <div className="hv-set small">
            <label>{tr('Finish levelling by')}<input type="date" value={s.by} min={today} onChange={(e) => h.setSettings({ by: e.target.value })} /></label>
            <label>{tr('Hours a day')}<Num value={s.dayHours} min={LIMITS.dayHours[0]} max={LIMITS.dayHours[1]} label={tr('Hours a day')} onSet={(v) => v && h.setSettings({ dayHours: v })} /></label>
            <details>
              <summary>{tr('More settings')}</summary>
              <div className="hv-set">
                <label>{tr('First working day')}<input type="date" value={s.start} min={today} onChange={(e) => h.setSettings({ start: e.target.value })} /></label>
                <label>{us ? tr('Road speed, mph') : tr('Road speed, km/h')}<Num value={s.kmh / MI} min={LIMITS.kmh[0] / MI} max={LIMITS.kmh[1] / MI} label={tr('Road speed')} onSet={(v) => v && h.setSettings({ kmh: v * MI })} /></label>
                <label title={tr('Used for fields saved with no cut volume. Put in your own machine\'s pace.')}>{us ? tr('Hours an acre') : tr('Hours a hectare')}<Num value={s.perHa / AC} min={LIMITS.perHa[0] / AC} max={LIMITS.perHa[1] / AC} label={tr('Work pace')} onSet={(v) => v && h.setSettings({ perHa: v * AC })} /></label>
                <label title={tr('Used to guess a date for fields that are ripe or cut but still have straw on them.')}>{tr('Days from ripe to bare')}<Num value={s.clearing} min={LIMITS.clearing[0]} max={LIMITS.clearing[1]} label={tr('Days from ripe to bare')} onSet={(v) => v !== null && h.setSettings({ clearing: v })} /></label>
                <span className="hv-base">{s.base ? trx('Machine starts at {0}', <span className="mono">{s.base[1].toFixed(4)}, {s.base[0].toFixed(4)}</span>) : tr('Machine starts at the first field, or the last one finished')}
                  <button className="sm" onClick={() => { const c = mapCentre(); if (c) h.setSettings({ base: c }); }}>{tr('Use map centre')}</button>
                  <button className="sm" onClick={() => navigator.geolocation?.getCurrentPosition((p) => h.setSettings({ base: [p.coords.longitude, p.coords.latitude] }), () => h.setNote(tr('The phone did not give its location.')), { enableHighAccuracy: true, timeout: 15000 })}>{tr('Use my location')}</button>
                  {s.base && <button className="link" onClick={() => h.setSettings({ base: null })}>{tr('Clear')}</button>}</span>
              </div>
            </details>
            {list.some((r) => !r.b) && <button className="sm" onClick={h.bookAll}>{tr('Book all fields')}</button>}
          </div>

          {route && route.stops.length > 0 && (
            <p className={`farm-note hv-sum ${route.late ? 'late' : ''}`} role="status">
              <b>{tr('Done by {0}. Fields: {1}. Machine hours: {2}.', shortDay(route.end), route.stops.length, hrs(route.hours))}</b> {tr('{0} on the road.', dist(route.km))}
              {route.late > 0 && <> <span className="warn-text">{tr('Fields that miss their date: {0}.', route.late)} {h.longer ? tr('Working {0} hours a day would fit them all.', h.longer) : tr('Longer days alone will not fit them all.')}</span></>}
              {!s.by && !mine.some((r) => r.by) && <> <span className="muted">{tr('Set a finish date to see what will not fit.')}</span></>}
            </p>
          )}
          {undated > 0 && <p className="small muted farm-note">{tr('Not in the route yet, no date: {0}. Type the day the farmer expects each field to be free, or wait for the satellite.', undated)}</p>}

          <div className="farm-scroll">
            <table className="farm-table hv-table">
              <thead><tr>
                <th>{tr('Booked')}</th><th>{tr('Field')}</th><th>{tr('Satellite')}</th><th title={tr('First day the machine can work there. Type the farmer\'s date to overrule the satellite.')}>{tr('Free from')}</th>
                <th>{tr('Hours')}</th><th>{tr('Work days')}</th><th className="hv-cal">{shortDay(t0)}<span>{shortDay(dayAdd(t0, days - 1))}</span></th><th>{tr('Finish by')}</th><th>{tr('Done')}</th><th><span className="sr">{tr('Actions')}</span></th>
              </tr></thead>
              <tbody>{list.map((r) => {
                const { row, b, look, free, stop: q } = r, n = row.name, old = look.seen && dayGap(look.seen, today) > STALE;
                const clash = b && !b.done && free.how === 'user' && free.date <= look.seen && (look.state === 'standing' || look.state === 'turning');
                return (
                  <tr key={n} className={`${hover === n ? 'hi' : ''} ${b ? '' : 'off'} ${b?.done ? 'done' : ''}`} onMouseEnter={() => onHover(n)} onMouseLeave={() => onHover('')}>
                    <td><input type="checkbox" aria-label={tr('Book {0}', n)} checked={!!b} onChange={(e) => {
                      if (!e.target.checked && b && (b.free || b.hours || b.by || b.looks.length) && !window.confirm(tr('Take {0} off the plan? Its dates and satellite readings are removed.', n))) return;
                      h.book(row, e.target.checked);
                    }} /></td>
                    <td className="nm"><span>{r.order > 0 && <b className="hv-no">{r.order}</b>}<button className="link plain" title={tr('Zoom the map to this field')} onClick={() => onZoom(n)}>{n}</button><em className="muted small">{U.area(row.area)} {U.areaUnit}</em></span></td>
                    {b && !b.done ? (<>
                      <td className="hv-state" title={stateHint(look)}><span><i className="dot" style={{ background: STATE_COLOUR[look.state] }} />{stateText(look.state)}</span>
                        <em className={`small ${old ? 'warn-text' : 'muted'}`}>{look.seen ? tr('seen {0}', shortDay(look.seen)) : b.checked ? tr('cloud, no clear look') : ''}</em>
                        {clash && <em className="small warn-text">{tr('still green on {0}', shortDay(look.seen))}</em>}</td>
                      <td className="hv-free"><input type="date" aria-label={tr('{0}: free from', n)} value={b.free} onChange={(e) => h.setJob(n, { free: e.target.value })} />
                        <em className="small muted">{free.how === 'seen' ? tr('bare by {0}', shortDay(free.date)) : free.how === 'guess' ? tr('guess: {0}', shortDay(free.date)) : free.how === 'none' ? tr('no date yet') : ''}</em></td>
                      <td title={r.hoursHow === 'cut' ? tr('From the saved cut volume and the machine rate on the Cut / Fill tab. Type to change.') : tr('From the field\'s size and your hours setting. Type to change.')}><Num value={b.hours} hint={String(hrs(r.hours))} min={0.1} max={MAX_HOURS} label={tr('{0}: machine hours', n)} onSet={(v) => h.setJob(n, { hours: v })} /></td>
                      <td className="mono">{q ? <>{shortDay(q.from)}{q.to !== q.from && ` – ${shortDay(q.to)}`}{q.late > 0 && <em className="small warn-text">{tr('days late: {0}', q.late)}</em>}</> : '—'}</td>
                      <td className="hv-cal">{bar(r)}</td>
                      <td><input type="date" aria-label={tr('{0}: finish by', n)} className={b.by ? '' : 'same'} value={r.by} onChange={(e) => h.setJob(n, { by: e.target.value === s.by ? '' : e.target.value })} /></td>
                    </>) : <td colSpan={6} className="muted small hv-state">{b?.done ? tr('finished {0}', shortDay(b.done)) : tr('not booked')}</td>}
                    <td>{b && <input type="checkbox" aria-label={tr('{0}: done', n)} checked={!!b.done} onChange={(e) => h.setJob(n, { done: e.target.checked ? today : '' })} />}</td>
                    <td><a className="link" href={`https://www.google.com/maps/dir/?api=1&destination=${row.centre[1].toFixed(6)},${row.centre[0].toFixed(6)}`} target="_blank" rel="noopener noreferrer" title={tr('Opens Google Maps with the way to this field')}>{tr('Directions')}</a></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          <p className="small muted farm-note">{checked ? tr('Satellite last checked {0}. ', shortDay(checked)) : ''}{tr('Pictures come every few days and cloud can hide a field for weeks, so call the farmer before you drive. Soil too wet to work is not seen. Road distance is the straight line times 1.3. The machine stays at the field overnight.')}</p>
        </>)}
      </div>
    </section>
  );
}
