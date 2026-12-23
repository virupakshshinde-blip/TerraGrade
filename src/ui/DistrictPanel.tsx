// Whole-district flood view: pick a district, map its flood from Sentinel-2, and list the flooded area of each village.
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import L from 'leaflet';
import type { Units } from '../core/units';
import { defaultRanges, F_CLOUD, F_FLOOD, F_PERM } from '../core/flood';
import {
  addUp, bySubdistrict, DGrid, districtGrid, DistrictRun, esriState, HIDDEN_COLOUR, HIT_SHARE, INDIA_STATES, loadState, mapDistrict, paddyWeeks, SHARE_STEPS, shareColour,
  sortVillages, TOO_MANY, Village, VILLAGE_STATES, VillageBook, villageCells, VillageFlood, villagesFromFile, VillageSort, villageStats,
} from '../core/district';
import { dateText, tr } from '../core/i18n';

type Kind = 'flood' | 'dry';
export interface DistrictResult { run: DistrictRun; g: DGrid; rows: VillageFlood[]; ranges: Record<Kind, [string, string]>; useDry: boolean; stateName: string; outlines: string }

const RGBA: Record<number, [number, number, number, number]> = { [F_FLOOD]: [40, 120, 235, 235], [F_PERM]: [16, 44, 120, 235], [F_CLOUD]: [214, 216, 220, 150] };
/** The flood classes as a see-through picture, one pixel per cell. */
export function classCanvas(g: DGrid, cls: Uint8Array): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = g.w; c.height = g.h;
  const cx = c.getContext('2d')!, im = cx.createImageData(g.w, g.h);
  for (let k = 0; k < cls.length; k++) { const q = RGBA[cls[k]]; if (q) im.data.set(q, k * 4); }
  cx.putImageData(im, 0, 0);
  return c;
}

const OWN = 'own', OLD = 'old:'; // OLD marks the backup outlines
const stateName = (s: string) => (s === OWN ? '' : s.startsWith(OLD) ? VILLAGE_STATES.find((q) => OLD + q.code === s)?.name ?? '' : s);
const outlineCredit = (s: string) => (s === OWN ? tr('own file') : s.startsWith(OLD) ? tr('DataMeet Indian Village Boundaries (ODbL), census 2001') : tr('Esri India, Indo ArcGIS Living Atlas (2024)'));
const bookCache = new Map<string, VillageBook>();

export function useDistrict() {
  // August on: in June and July paddy planting covers whole districts in water
  const def = useMemo(() => { const r = defaultRanges(); return { flood: [`${r.flood[0].slice(0, 4)}-08-01`, r.flood[1]] as [string, string], dry: r.dry }; }, []);
  const [state, setState] = useState('');
  const [book, setBook] = useState<VillageBook | null>(null);
  const [name, setName] = useState('');
  const [villages, setVillages] = useState<Village[]>([]);
  const [ranges, setRanges] = useState<Record<Kind, [string, string]>>({ flood: def.flood, dry: def.dry });
  const [useDry, setUseDry] = useState(true);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [res, setRes] = useState<DistrictResult | null>(null);
  const [show, setShow] = useState<'water' | 'villages'>('water');
  const [picked, setPicked] = useState(-1);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);

  const reset = () => { job.current?.abort(); job.current = null; setBusy(''); setNote(''); setRes(null); setPicked(-1); };
  function useBook(b: VillageBook) { setBook(b); setBusy(''); if (b.districts.length === 1) void choose(b, b.districts[0].name); }

  async function chooseState(code: string) {
    reset(); setState(code); setBook(null); setName(''); setVillages([]);
    if (!code || code === OWN) return;
    const had = bookCache.get(code);
    if (had) { useBook(had); return; }
    const ac = new AbortController(); job.current = ac;
    const st = stateName(code), old = code.startsWith(OLD);
    setBusy(old ? tr('Loading the villages of {0}…', st) : tr('Loading the districts of {0}…', st));
    try {
      const b = old ? await loadState(code.slice(OLD.length), (mb) => { if (!ac.signal.aborted) setBusy(tr('Loading the villages of {0}… {1} MB unpacked', st, mb.toFixed(0))); }, ac.signal) : await esriState(code, ac.signal);
      if (ac.signal.aborted) return;
      bookCache.clear(); bookCache.set(code, b); // one state at a time: a big one takes about 100 MB of memory
      useBook(b);
    } catch (e) { if (!ac.signal.aborted) { setBusy(''); setNote(tr('Could not load the villages ({0}).{1}', (e as Error).message, old ? '' : tr(' If this keeps happening, use the backup outlines at the end of the state list, or your own file.'))); } }
  }
  async function chooseFile(f: File) {
    reset(); setState(OWN); setBook(null); setName(''); setVillages([]);
    const ac = new AbortController(); job.current = ac;
    setBusy(tr('Reading the file…'));
    try { const b = await villagesFromFile(f); if (ac.signal.aborted) return; useBook(b); }
    catch (e) { if (!ac.signal.aborted) { setBusy(''); setNote(tr('Could not read the villages ({0}).', (e as Error).message)); } }
  }
  async function choose(b: VillageBook, d: string) {
    reset(); setName(d); setVillages([]);
    if (!d) return;
    const ac = new AbortController(); job.current = ac;
    setBusy(tr('Loading the villages of {0}…', d));
    try { const v = await b.get(d, ac.signal); if (!ac.signal.aborted) { setVillages(v); setBusy(''); } }
    catch (e) { if (!ac.signal.aborted) { setBusy(''); setName(''); setNote(tr('Could not load the villages ({0}).', (e as Error).message)); } }
  }
  async function run() {
    if (!villages.length) return;
    job.current?.abort();
    const ac = new AbortController(); job.current = ac;
    setNote(''); setRes(null); setPicked(-1); setBusy(tr('Starting…'));
    // let the browser draw the message before the heavy part
    await new Promise((r) => setTimeout(r, 20));
    try {
      const g = districtGrid(villages), cells = villageCells(g, villages);
      const r = await mapDistrict(g, cells, ranges.flood, useDry ? ranges.dry : null, (t) => { if (!ac.signal.aborted) setBusy(t); }, ac.signal);
      if (ac.signal.aborted) return;
      setRes({ run: r, g, rows: villageStats(g, cells, r.cls, villages), ranges, useDry, stateName: stateName(state), outlines: outlineCredit(state) });
      setBusy('');
    } catch (e) { if (!ac.signal.aborted) { setBusy(''); setNote(tr('Could not map the district ({0}).', (e as Error).message)); } }
  }
  const stop = () => { job.current?.abort(); job.current = null; setBusy(''); };
  return { state, chooseState, chooseFile, book, name, choose: (d: string) => { if (book) void choose(book, d); }, villages, ranges, setRanges, useDry, setUseDry, busy, note, res, show, setShow, picked, setPicked, run, stop };
}
export type DistrictState = ReturnType<typeof useDistrict>;

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (v: number) => (!Number.isFinite(v) ? '—' : v > 0 && v < 0.01 ? '<1%' : `${Math.round(v * 100)}%`);
const fmtDate = (d: string) => dateText(new Date(`${d}T00:00:00Z`), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const dateList = (l: { date: string }[]) => [...new Set(l.map((s) => s.date))].sort().map(fmtDate).join(', ');
/** Districts run to thousands of hectares, where the field's two decimals are noise. */
export const bigArea = (m2: number, U: Units) => { const v = U.sys === 'us' ? m2 / 4046.8564224 : m2 / 1e4; return v > 0 && v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString('en-US'); };

/** Draws the district on the map while the view is on: outlines, then the water or each village's share. */
export function useDistrictLayer(d: DistrictState, on: boolean, mapRef: RefObject<L.Map | null>, clickable: boolean, U: Units, pad: () => { left: number; bottom: number }) {
  const shapes = useRef<L.Polygon[]>([]);
  const byId = useMemo(() => new Map(d.res?.rows.map((r) => [r.id, r]) ?? []), [d.res]);
  const latest = useRef(d); latest.current = d;
  // frame the district when it is chosen
  useEffect(() => {
    const m = mapRef.current;
    if (!on || !m || !d.villages.length) return;
    const g = districtGrid(d.villages);
    m.fitBounds([[g.bbox[1], g.bbox[0]], [g.bbox[3], g.bbox[2]]], { paddingTopLeft: [pad().left, 20], paddingBottomRight: [40, pad().bottom] });
  }, [on, d.villages]);
  useEffect(() => {
    const m = mapRef.current;
    if (!on || !m || !d.villages.length) return;
    const pane = m.getPane('districtPane') ?? m.createPane('districtPane');
    pane.style.zIndex = '260';
    let img: L.ImageOverlay | null = null, url = '', dead = false;
    const group = L.layerGroup().addTo(m), water = d.show === 'water';
    if (d.res && water) {
      const { g, run } = d.res;
      classCanvas(g, run.cls).toBlob((b) => {
        if (!b || dead) return;
        url = URL.createObjectURL(b);
        img = L.imageOverlay(url, [[g.bbox[1], g.bbox[0]], [g.bbox[3], g.bbox[2]]], { pane: 'districtPane', className: 'district-img', interactive: false }).addTo(m);
      });
    }
    shapes.current = d.villages.map((v, id) => {
      const r = byId.get(id);
      const p = L.polygon(v.polys.map((q) => q.map((ring) => ring.map(([x, y]) => [y, x] as L.LatLngTuple))), {
        color: '#ffffff', weight: 0.6, opacity: 0.55, fillColor: r ? shareColour(r) : '#ffffff', fillOpacity: r && !water ? 0.8 : 0, interactive: clickable, bubblingMouseEvents: false,
      });
      if (clickable) {
        p.bindTooltip(() => `<b>${esc(v.name)}</b>${v.sub ? `, ${esc(v.sub)}` : ''}${r ? `<br>${tr('{0} {1} flooded ({2})', bigArea(r.flood, U), U.areaUnit, pct(r.share))}${r.seenShare < 0.5 ? `<br>${tr('mostly under cloud')}` : ''}` : ''}`, { sticky: true });
        p.on('click', () => latest.current.setPicked(id));
      }
      return p.addTo(group);
    });
    return () => { dead = true; img?.remove(); if (url) URL.revokeObjectURL(url); group.remove(); shapes.current = []; };
  }, [on, d.villages, d.res, d.show, clickable, U]);
  useEffect(() => {
    const p = shapes.current[d.picked], m = mapRef.current;
    if (!on || !p || !m) return;
    p.setStyle({ color: '#ffd23f', weight: 3, opacity: 1 }).bringToFront();
    if (!m.getBounds().contains(p.getBounds())) m.panTo(p.getBounds().getCenter());
    return () => { p.setStyle({ color: '#ffffff', weight: 0.6, opacity: 0.55 }); };
  }, [d.picked, on, d.villages, d.res, d.show, clickable, U]);
}

const PAGE = 50;

export function DistrictPanel({ d, U, online, busyPdf, onPdf, onCsv, onGeoJson }: { d: DistrictState; U: Units; online: boolean; busyPdf: boolean; onPdf: () => void; onCsv: () => void; onGeoJson: () => void }) {
  const [by, setBy] = useState<VillageSort>('flood');
  const [sub, setSub] = useState('');
  const [find, setFind] = useState('');
  const [more, setMore] = useState(PAGE);
  const list = useRef<HTMLDivElement>(null);
  const res = d.res;
  useEffect(() => { setSub(''); setFind(''); setMore(PAGE); }, [res]);
  const total = useMemo(() => (res ? addUp(d.name, res.rows) : null), [res]);
  const subs = useMemo(() => (res ? bySubdistrict(res.rows) : []), [res]);
  const rows = useMemo(() => {
    if (!res) return [];
    const q = find.trim().toLowerCase();
    return sortVillages(res.rows.filter((r) => (!sub || (r.sub || '(none)') === sub) && (!q || r.name.toLowerCase().includes(q))), by);
  }, [res, by, sub, find]);
  // a village tapped on the map may be filtered out or far down the list: bring it into view, once per tap
  const shown = useRef(-1);
  useEffect(() => {
    if (d.picked < 0 || !res) { shown.current = -1; return; }
    if (shown.current === d.picked) return;
    const at = rows.findIndex((r) => r.id === d.picked);
    if (at < 0) { setSub(''); setFind(''); } else if (at >= more) setMore(at + 10);
    else { shown.current = d.picked; list.current?.querySelector('.dv-row.on')?.scrollIntoView?.({ block: 'nearest' }); }
  }, [d.picked, rows, more]);
  const range = (kind: Kind) => (
    <div className="row-sb small flood-dates">
      <input type="date" aria-label={kind === 'flood' ? tr('Flood dates, from') : tr('Dry dates, from')} value={d.ranges[kind][0]} onChange={(e) => d.setRanges((r) => ({ ...r, [kind]: [e.target.value, r[kind][1]] }))} />
      <span>{tr('to')}</span>
      <input type="date" aria-label={kind === 'flood' ? tr('Flood dates, to') : tr('Dry dates, to')} value={d.ranges[kind][1]} onChange={(e) => d.setRanges((r) => ({ ...r, [kind]: [r[kind][0], e.target.value] }))} />
    </div>
  );
  return (
    <div className="tabbody flood district">
      <p className="small muted">{tr('Flooded area of every village in a district, from free Sentinel-2 satellite pictures.')}</p>
      <div className="flood-step"><b>{tr('1. District')}</b><button className="info" title={tr('Village outlines come from Esri India\'s 2024 layer for the whole country. If it is down, the end of the state list has older 2001 outlines for six states. You can also load your own: GeoJSON or a zipped shapefile.')}>i</button></div>
      <select className="full" aria-label={tr('State')} value={d.state} disabled={!online && !d.book} onChange={(e) => d.chooseState(e.target.value)}>
        <option value="">{tr('Pick a state…')}</option>
        {INDIA_STATES.map((s) => <option key={s} value={s}>{s.replace(/ And /g, ' and ')}</option>)}
        <optgroup label={tr('Backup: 2001 outlines')}>{VILLAGE_STATES.map((s) => <option key={s.code} value={OLD + s.code}>{tr('{0}, 2001 ({1} MB)', s.name, s.mb < 1 ? tr('under 1') : s.mb)}</option>)}</optgroup>
        {d.state === OWN && <option value={OWN}>{tr('My own file')}</option>}
      </select>
      {d.book && d.book.districts.length > 1 && (
        <select className="full" aria-label={tr('District')} value={d.name} onChange={(e) => d.choose(e.target.value)}>
          <option value="">{tr('Pick a district…')}</option>
          {d.book.districts.map((q) => <option key={q.name} value={q.name}>{tr('{0} ({1} villages)', q.name, q.count.toLocaleString('en-US'))}</option>)}
        </select>
      )}
      <label className="tool-file small">{tr('Or load your own village outlines')}<input type="file" accept=".geojson,.json,.zip" aria-label={tr('Load village outlines')} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) d.chooseFile(f); }} /></label>

      <div className="flood-step"><b>{tr('2. Flood dates')}</b><button className="info" title={tr('A place counts as flooded if any of the pictures used shows water there. The clearest pictures in your dates are used, up to about four looks at each place. For one flood, pick the two to four weeks after it peaked.')}>i</button></div>
      {range('flood')}
      {paddyWeeks(d.ranges.flood) && <p className="small warn-text">{tr('These dates include paddy planting (June to late July). Planted fields stand in water and will count as flood. Start from about 28 July if you can.')}</p>}
      <div className="flood-step"><b>{tr('3. Dry dates')}</b>
        <label className="small"><input type="checkbox" checked={d.useDry} onChange={(e) => d.setUseDry(e.target.checked)} />{tr(' compare')}</label>
        <button className="info" title={tr('Places that are also water in the dry months are rivers and ponds, not flood.')}>i</button></div>
      {d.useDry && range('dry')}

      {d.busy ? <><div className="progress"><i /></div><div className="row-sb small"><span role="status">{d.busy}</span><button onClick={d.stop}>{tr('Stop')}</button></div></>
        : <button className="blue big" disabled={!d.villages.length || !online} onClick={d.run}>{d.name && d.state !== OWN ? tr('≈ Map the {0} flood', d.name) : tr('≈ Map the flood')}</button>}
      {!res && !d.busy && d.villages.length > 0 && <p className="small muted">{tr('Downloads about 100 MB of satellite pictures and takes a minute or more.')}</p>}
      {!online && <p className="small warn-text">{tr('No signal. The district view needs internet.')}</p>}
      {d.note && <p className="small warn-text" role="alert">{d.note}</p>}

      {res && total && (
        <div className="flood-stats">
          {total.hit > TOO_MANY * total.villages && <p className="small warn-text" role="alert">{tr('Water in most villages is usually paddy planting, not flood. Try dates after planting: from about 28 July in Punjab and Haryana, later in eastern states.')}</p>}
          <div className="row-sb"><span>{tr('Flooded')}</span><b className="mono">{bigArea(total.flood, U)} {U.areaUnit} · {pct(total.share)}</b></div>
          <div className="row-sb small"><span>{tr('Villages {0}% or more flooded', Math.round(HIT_SHARE * 100))}</span><span className="mono">{tr('{0} of {1}', total.hit.toLocaleString('en-US'), total.villages.toLocaleString('en-US'))}</span></div>
          {res.useDry && <div className="row-sb small"><span>{tr('River / pond (wet in both)')}</span><span className="mono">{bigArea(total.perm, U)} {U.areaUnit}</span></div>}
          <div className="row-sb small"><span>{tr('Never seen (cloud)')}</span><span className="mono">{pct(1 - total.seenShare)}</span></div>
          <p className="small muted">{tr('Flood pictures: {0}.{1} {2} m pixels.', dateList(res.run.flood), res.run.failed > 0 ? tr(' {0} more could not be read.', res.run.failed) : '', res.g.res)}</p>

          <div className="seg dv-seg" role="group" aria-label={tr('Show on the map')}>
            <button className={d.show === 'water' ? 'on' : ''} aria-pressed={d.show === 'water'} onClick={() => d.setShow('water')}>{tr('Water')}</button>
            <button className={d.show === 'villages' ? 'on' : ''} aria-pressed={d.show === 'villages'} onClick={() => d.setShow('villages')}>{tr('Share by village')}</button>
          </div>
          {d.show === 'water'
            ? <div className="small lg-keys"><i className="fsq" style={{ background: 'rgb(40,120,235)' }} />{tr(' flood')}{res.useDry && <> <i className="fsq" style={{ background: 'rgb(16,44,120)' }} />{tr(' river/pond')}</>} <i className="fsq" style={{ background: 'rgb(214,216,220)' }} />{tr(' cloud')}</div>
            : <div className="small lg-keys">{[...SHARE_STEPS].reverse().map((s) => <span key={s.label}><i className="fsq" style={{ background: s.colour }} />{tr(s.label)}</span>)}<span><i className="fsq" style={{ background: HIDDEN_COLOUR }} />{tr('mostly cloud')}</span></div>}

          <div className="dv-filter">
            <input aria-label={tr('Find a village')} placeholder={tr('Find a village')} maxLength={60} value={find} onChange={(e) => { setFind(e.target.value); setMore(PAGE); }} />
            <select aria-label={tr('Sort villages')} value={by} onChange={(e) => setBy(e.target.value as VillageSort)}><option value="flood">{tr('Most area')}</option><option value="share">{tr('Highest share')}</option><option value="name">{tr('Name')}</option></select>
          </div>
          {subs.length > 1 && <select className="full" aria-label={tr('Sub-district')} value={sub} onChange={(e) => { setSub(e.target.value); setMore(PAGE); }}>
            <option value="">{tr('All sub-districts')}</option>
            {subs.map((s) => <option key={s.name} value={s.name}>{s.name}: {bigArea(s.flood, U)} {U.areaUnit}, {pct(s.share)}</option>)}
          </select>}
          <div ref={list} className="flood-list dv-list" role="listbox" aria-label={tr('Villages')}>
            {rows.slice(0, more).map((r) => (
              <button key={r.id} role="option" aria-selected={d.picked === r.id} className={`flood-row dv-row ${d.picked === r.id ? 'on' : ''}`} onClick={() => d.setPicked(r.id)}
                title={tr('{0}, {1}: {2} {3} in all, {4} seen', r.name, r.sub, bigArea(r.area, U), U.areaUnit, pct(r.seenShare))}>
                <span className="nm">{r.name}<em>{r.sub}</em></span>
                <span className="mono">{r.seen > 0 ? `${bigArea(r.flood, U)} ${U.areaUnit}` : tr('cloud')}</span>
                <span className="mono">{pct(r.share)}{r.seen > 0 && r.seenShare < 0.5 ? '*' : ''}</span>
              </button>
            ))}
            {!rows.length && <p className="small muted">{tr('No village by that name.')}</p>}
            {rows.length > more && <button onClick={() => setMore(more + 200)}>{tr('Show more ({0} left)', (rows.length - more).toLocaleString('en-US'))}</button>}
          </div>
          <p className="small muted">{tr('% is of the ground the satellite saw.')}{rows.some((r) => r.seen > 0 && r.seenShare < 0.5) ? tr(' * more than half was under cloud.') : ''}</p>
          <div className="row2">
            <button className="green" disabled={busyPdf} onClick={onPdf}>{busyPdf ? tr('Working…') : tr('⇩ District report (PDF)')}</button>
            <button onClick={onCsv}>{tr('Village table (CSV)')}</button>
          </div>
          <button onClick={onGeoJson}>{tr('Export village map (GeoJSON)')}</button>
          <p className="small muted">{tr('Standing water in paddy fields, and ponds that dry out by spring, count as flood. Water under crops or trees can read as dry. A guide, not an official damage survey.')}</p>
        </div>
      )}
    </div>
  );
}
