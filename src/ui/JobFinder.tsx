// Job finder: draw a box, and every field in it is ranked by how much dirt levelling would take.
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import L from 'leaflet';
import { ACRE, type Units } from '../core/units';
import type { LonLat } from '../core/project';
import type { DrawMode } from './MapView';
import { type Band, bandLimit, BANDS, type Box, boxFrom, findJobs, type Job, type JobFilter, type JobSearch, type JobSort, lidarCountry, listJobs, MAX_SIDE, perArea, perAreaUnit, sizeOf } from '../core/jobFinder';
import { dateText, tr } from '../core/i18n';

const colourOf = (b: Band) => BANDS.find((q) => q.id === b)!.colour;
const day = (d: string) => dateText(new Date(`${d}T00:00:00Z`), { month: 'short', year: 'numeric', timeZone: 'UTC' });
const whole = (v: number) => Math.round(v).toLocaleString('en-US');
/** Rough figures: two digits are as much as a first screen can promise. */
const rough = (v: number) => { const p = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, v))) - 1); return whole(Math.round(v / p) * p); };
const km = (m: number, U: Units) => (U.sys === 'us' ? `${(m / 1609.344).toFixed(1)} mi` : `${(m / 1000).toFixed(1)} km`);

export function useJobFinder(mode: DrawMode, setMode: (m: DrawMode) => void) {
  const [on, setOn] = useState(false);
  const [box, setBox] = useState<Box | null>(null);
  const [res, setRes] = useState<JobSearch | null>(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState(0);
  const [filter, setFilter] = useState<JobFilter>({ band: 'visit', minArea: 10 * ACRE, by: 'need' });
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  const list = useMemo(() => (res ? listJobs(res.jobs, filter) : []), [res, filter]);

  async function search(b: Box) {
    job.current?.abort();
    setBox(b); setRes(null); setPicked(0); setNote('');
    if (!lidarCountry((b[0] + b[2]) / 2, (b[1] + b[3]) / 2)) { setBusy(''); setNote(tr('That box is outside the US and Canada, so there is no free lidar to check it with. India has none.')); return; }
    const ac = new AbortController(); job.current = ac;
    setBusy(tr('Loading field outlines…'));
    try {
      const r = await findJobs(b, { signal: ac.signal, say: (t) => { if (!ac.signal.aborted) setBusy(t); } });
      if (ac.signal.aborted) return;
      setRes(r);
      if (!r.jobs.length) setNote(tr('No field could be checked here. Draw a bigger box over farmland.'));
    } catch (e) {
      if (!ac.signal.aborted) setNote(tr('The search did not finish ({0}). Try again, or draw a smaller box.', (e as Error).message));
    }
    if (job.current === ac) setBusy('');
  }
  const stop = () => { job.current?.abort(); job.current = null; setBusy(''); };
  const draw = () => { stop(); setNote(''); setMode('box'); };
  const toggle = (v: boolean) => { setOn(v); if (!v && mode === 'box') setMode('none'); };
  return { on, setOn: toggle, box, res, busy, note, picked, setPicked, filter, setFilter, list, search, stop, draw, drawing: mode === 'box' };
}
export type JobFinderState = ReturnType<typeof useJobFinder>;

/** Draws the box and the fields on the map, and takes the two taps that make a box. */
export function useJobLayer(s: JobFinderState, shown: boolean, clickable: boolean, mapRef: RefObject<L.Map | null>, U: Units, pad: () => { left: number; bottom: number }, onBox: () => void) {
  const shapes = useRef(new Map<number, L.Polygon>());
  const latest = useRef({ s, onBox }); latest.current = { s, onBox };
  const unitsRef = useRef(U); unitsRef.current = U;

  useEffect(() => {
    const m = mapRef.current;
    if (!s.drawing || !m) return;
    let first: LonLat | null = null, rect: L.Rectangle | null = null, dot: L.CircleMarker | null = null;
    const at = (e: L.LeafletMouseEvent): LonLat => { const p = e.latlng.wrap(); return [p.lng, p.lat]; };
    const edges = ([w, so, e, n]: Box) => [[so, w], [n, e]] as L.LatLngBoundsLiteral;
    const move = (e: L.LeafletMouseEvent) => {
      if (!first) return;
      const b = boxFrom(first, at(e)), z = sizeOf(b);
      if (!rect) rect = L.rectangle(edges(b), { color: '#ffd23f', weight: 2, fillOpacity: 0.08, interactive: false }).addTo(m).bindTooltip('', { permanent: true, direction: 'center', className: 'job-size' });
      rect.setBounds(edges(b)).setTooltipContent(`${km(z.w, unitsRef.current)} × ${km(z.h, unitsRef.current)}`);
    };
    const click = (e: L.LeafletMouseEvent) => {
      if (!first) { first = at(e); dot = L.circleMarker(e.latlng, { radius: 5, color: '#ffd23f', fillOpacity: 1, interactive: false }).addTo(m); return; }
      const b = boxFrom(first, at(e)), z = sizeOf(b);
      if (Math.min(z.w, z.h) < 200) return; // the second click of a double-click, or a slip of the finger
      latest.current.onBox();
      void latest.current.s.search(b);
    };
    m.on('click', click); m.on('mousemove', move);
    return () => { m.off('click', click); m.off('mousemove', move); rect?.remove(); dot?.remove(); };
  }, [s.drawing]);

  // the panel comes back over the map once the box is drawn: bring the box out from under it
  useEffect(() => {
    const m = mapRef.current;
    if (!shown || !m || !s.box) return;
    const [w, so, e, n] = s.box, p = pad(), a = m.latLngToContainerPoint([n, w]), b = m.latLngToContainerPoint([so, e]), size = m.getSize();
    if (a.x >= p.left && a.y >= 0 && b.x <= size.x && b.y <= size.y - p.bottom) return;
    m.fitBounds([[so, w], [n, e]], { paddingTopLeft: [p.left, 20], paddingBottomRight: [60, p.bottom] });
  }, [s.box]);

  useEffect(() => {
    const m = mapRef.current;
    if (!shown || !m || !s.box || s.drawing) return;
    const [w, so, e, n] = s.box, group = L.layerGroup().addTo(m), listed = new Set(s.list.map((j) => j.id));
    L.rectangle([[so, w], [n, e]], { color: '#ffd23f', weight: 2, dashArray: '6 5', fill: false, interactive: false }).addTo(group);
    for (const j of s.res?.jobs ?? []) {
      const hit = listed.has(j.id), c = colourOf(j.band);
      const p = L.polygon(j.ring.map(([x, y]) => [y, x] as L.LatLngTuple), hit ? { color: c, weight: 2, fillColor: c, fillOpacity: 0.45, interactive: clickable, bubblingMouseEvents: false } : { color: '#ffffff', weight: 0.7, opacity: 0.6, fill: false, interactive: false });
      if (hit && clickable) {
        p.bindTooltip(() => `<b>${tr('Field {0}', j.id)}</b><br>${U.area(j.area)} ${U.areaUnit} · ${rough(perArea(j.cutPerHa, U))} ${perAreaUnit(U)}`, { sticky: true });
        p.on('click', () => latest.current.s.setPicked(j.id));
      }
      shapes.current.set(j.id, p.addTo(group));
    }
    return () => { group.remove(); shapes.current.clear(); };
  }, [shown, s.box, s.res, s.list, s.drawing, clickable, U]);

  useEffect(() => {
    const p = shapes.current.get(s.picked), m = mapRef.current, j = s.list.find((q) => q.id === s.picked);
    if (!shown || !p || !m || !j) return;
    p.setStyle({ color: '#ffffff', weight: 4 }).bringToFront();
    if (!m.getBounds().contains(p.getBounds())) m.panTo(p.getBounds().getCenter());
    return () => { p.setStyle({ color: colourOf(j.band), weight: 2 }); };
  }, [s.picked, shown, s.res, s.list, s.drawing, clickable, U]);
}

/** What to tap next, over the map. */
export function JobBoxHint({ onCancel }: { onCancel: () => void }) {
  return (
    <div className="draw-hint box" role="status">
      <span>{tr('Tap one corner of the area, then the opposite corner')}</span>
      <button onClick={onCancel}>{tr('Cancel')}</button>
    </div>
  );
}

const PAGE = 50;

export function JobPanel({ s, U, online, onOpen, onCsv, onGeoJson }: { s: JobFinderState; U: Units; online: boolean; onOpen: (j: Job) => void; onCsv: () => void; onGeoJson: () => void }) {
  const [more, setMore] = useState(PAGE);
  const listEl = useRef<HTMLDivElement>(null);
  const { res, filter, list } = s;
  useEffect(() => setMore(PAGE), [res, filter]);
  const unitArea = U.sys === 'us' ? ACRE : 1e4;
  const at = list.findIndex((j) => j.id === s.picked), pick = list[at];
  // a field tapped on the map may be far down the list: bring it into view
  useEffect(() => {
    if (at >= more) setMore(at + 10);
    else if (at >= 0) listEl.current?.querySelector('.job-row.on')?.scrollIntoView?.({ block: 'nearest' });
  }, [at, more]);
  const counts = useMemo(() => new Map(BANDS.map((b) => { const q = res?.jobs.filter((j) => j.band === b.id && j.area >= filter.minArea) ?? []; return [b.id, { n: q.length, area: q.reduce((a, j) => a + j.area, 0) }]; })), [res, filter.minArea]);
  const flown = useMemo(() => [...new Set(res?.jobs.map((j) => j.flown).filter(Boolean))].sort(), [res]);
  const limit = (b: Band) => { const v = perArea(bandLimit(b), U); return U.sys === 'us' ? Math.round(v) : Math.round(v / 5) * 5; };
  const range = (k: number) => (k === 0 ? `< ${limit(BANDS[0].id)}` : k === BANDS.length - 1 ? `> ${limit(BANDS[k - 1].id)}` : `${limit(BANDS[k - 1].id)}–${limit(BANDS[k].id)}`);
  const left = res?.left;
  return (
    <div className="tabbody flood jobs">
      <p className="small muted">{tr('Checks every field in an area and lists the ones worth levelling, with a rough cut for each.')}</p>
      <p className="small warn-text">{tr('US and Canada only. It needs free lidar, and India has none.')}</p>
      {s.busy ? <><div className="progress"><i /></div><div className="row-sb small"><span role="status">{s.busy}</span><button onClick={s.stop}>{tr('Stop')}</button></div></>
        : <button className="blue big" disabled={!online || s.drawing} onClick={s.draw}>{res ? tr('⬚ Draw another box') : tr('⬚ Draw a box on the map')}</button>}
      {!res && !s.busy && <p className="small muted">{tr('Zoom to farmland first. A box can be up to {0} a side. A full box takes a minute or two.', U.sys === 'us' ? '6.2 mi' : `${MAX_SIDE / 1000} km`)}</p>}
      {!online && <p className="small warn-text">{tr('No signal. The job finder needs internet.')}</p>}
      {s.note && <p className="small warn-text" role="alert">{s.note}</p>}

      {res && left && res.jobs.length > 0 && (
        <div className="flood-stats">
          <div className="job-bands" role="group" aria-label={tr('Show fields by result')}>
            {BANDS.map((b, k) => { const c = counts.get(b.id)!, on = filter.band === b.id; return (
              <button key={b.id} className={on ? 'on' : ''} aria-pressed={on} title={tr(b.hint)} onClick={() => s.setFilter({ ...filter, band: on ? 'all' : b.id })}>
                <i className="fsq" style={{ background: b.colour }} /><span className="nm">{tr(b.name)}<em>{range(k)}</em></span><span className="mono">{c.n}</span><span className="mono">{whole(c.area / unitArea)} {U.areaUnit}</span>
              </button>
            ); })}
          </div>
          <p className="small muted">{tr('Dirt to cut, {0}. Tap a line to show only those fields, tap it again for all.', perAreaUnit(U))}</p>
          <div className="dv-filter">
            <label className="small job-min">{tr('Smallest field, {0}', U.areaUnit)}<input type="number" min={0} step={1} value={Math.round(filter.minArea / unitArea)} onChange={(e) => s.setFilter({ ...filter, minArea: Math.max(0, +e.target.value || 0) * unitArea })} /></label>
            <select aria-label={tr('Sort fields')} value={filter.by} onChange={(e) => s.setFilter({ ...filter, by: e.target.value as JobSort })}>
              <option value="need">{tr('Most cut per area')}</option><option value="cut">{tr('Most cut in all')}</option><option value="area">{tr('Biggest field')}</option>
            </select>
          </div>
          <div ref={listEl} className="flood-list dv-list" role="listbox" aria-label={tr('Fields')}>
            {list.slice(0, more).map((j) => (
              <button key={j.id} role="option" aria-selected={j.id === s.picked} className={`flood-row job-row ${j.id === s.picked ? 'on' : ''}`} onClick={() => s.setPicked(j.id)}>
                <span><i className="fsq" style={{ background: colourOf(j.band) }} />{j.id}</span>
                <span className="mono">{U.area(j.area)} {U.areaUnit}</span>
                <span className="mono">{rough(perArea(j.cutPerHa, U))} {perAreaUnit(U)}</span>
              </button>
            ))}
            {!list.length && <p className="small muted">{tr('No field matches. Pick another line above, or a smaller field size.')}</p>}
            {list.length > more && <button onClick={() => setMore(more + 200)}>{tr('Show more ({0} left)', whole(list.length - more))}</button>}
          </div>
          {pick && (
            <div className="job-card">
              <b>{tr('Field {0}', pick.id)}</b>
              <div className="row-sb small"><span>{tr('Rough cut')}</span><span className="mono">{rough(pick.cut / (U.sys === 'us' ? 0.764554858 : 1))} {U.volUnit}</span></div>
              <div className="row-sb small"><span>{tr('Deepest cut')}</span><span className="mono">{U.depth(pick.maxCut)}</span></div>
              <div className="row-sb small"><span>{tr('Lidar flown')}</span><span className="mono">{pick.flown ? day(pick.flown) : tr('unknown')}</span></div>
              <div className="row-sb small"><span>{tr('Outline score')}</span><span className="mono">{tr('{0} of {1}', Math.round(pick.score), 100)}</span></div>
              <button className="green" disabled={!online} onClick={() => onOpen(pick)}>{tr('Open this field')}</button>
              <p className="small muted">{tr('Loads fine lidar and the full design. The cut there includes the field edges, so it is often higher.')}</p>
            </div>
          )}
          <div className="row2">
            <button disabled={!list.length} onClick={onCsv}>{tr('This list (CSV)')}</button>
            <button disabled={!list.length} onClick={onGeoJson}>{tr('Map file (GeoJSON)')}</button>
          </div>
          {!flown.length && <p className="small warn-text">{tr('Lidar flight dates are not available here, so the heights may be many years old.')}</p>}
          {flown.length > 0 && <p className="small muted">{flown.length > 1 ? tr('Lidar flown {0} to {1}. A field levelled since then still shows its old ground.', day(flown[0]), day(flown[flown.length - 1])) : tr('Lidar flown {0}. A field levelled since then still shows its old ground.', day(flown[0]))}</p>}
          <p className="small muted">{tr('Left out: {0} cut by the box, {1} with a poor outline, {2} with no lidar or too narrow.', left.edge, left.poor, left.noHeights)}</p>
          <p className="small muted">{tr('A first screen, not a quote: each field is compared with one flat plane, and some outlines join several fields. It does not know who owns the land. The results stay on this device.')}</p>
        </div>
      )}
    </div>
  );
}
