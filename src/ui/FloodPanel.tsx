// Flood tab: Sentinel-2 (camera) or Sentinel-1 (radar) water maps for the field, a dry date vs a flood date, and depth
// from the field's elevation.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Grid, Pt } from '../core/grid';
import type { Units } from '../core/units';
import {
  CLOUD, compare, defaultRanges, floodDepth, FloodResult, floodStats, FloodStats, listScenes, NODATA, readScene,
  sampleToGrid, Scene, WATER, windowBox,
} from '../core/flood';
import { aiDifference, FLOOD_AI_URL, keepCloud, readAiWater } from '../core/floodAi';
import { listRadar, RadarScene, readRadar } from '../core/radar';
import { lonLatToUtm, utmToLonLat } from '../core/utm';
import { dateText, tr } from '../core/i18n';
import { trx } from './trx';

export type Sensor = 'camera' | 'radar';
export const isRadar = (s: Scene | RadarScene): s is RadarScene => 'vv' in s;
export interface SceneRow { scene: Scene | RadarScene; state: 'wait' | 'reading' | 'ok' | 'err'; cls?: Uint8Array; clear?: number; water?: number; err?: string }
type Kind = 'flood' | 'dry';
export type WaterTest = 'simple' | 'ai';

/** Share of the field the picture could see, and the share of that which is water. */
function fieldShares(cls: Uint8Array, mask: Uint8Array) {
  let n = 0, seen = 0, wet = 0;
  for (let k = 0; k < cls.length; k++) {
    if (!mask[k]) continue;
    n++;
    if (cls[k] === NODATA || cls[k] === CLOUD) continue;
    seen++; if (cls[k] === WATER) wet++;
  }
  return { clear: n ? seen / n : 0, water: seen ? wet / seen : 0 };
}

/**
 * The picture most worth using: for the flood, the most water seen; for the dry date, the clearest with the least water.
 * Radar pictures compare best from the same orbit (same viewing angle), so the dry one follows the flood one's orbit if it can.
 */
export function autoPick(rows: SceneRow[], kind: Kind, orbit?: number): string {
  let ok = rows.filter((r) => r.state === 'ok' && (r.clear ?? 0) >= 0.5);
  const same = orbit === undefined ? [] : ok.filter((r) => isRadar(r.scene) && r.scene.orbit === orbit);
  if (same.length) ok = same;
  if (!ok.length) return '';
  const score = (r: SceneRow) => (kind === 'flood' ? (r.water ?? 0) * (r.clear ?? 0) : (r.clear ?? 0) - 2 * (r.water ?? 0));
  return ok.reduce((b, r) => (score(r) > score(b) ? r : b)).scene.id;
}

export function useFlood(g: Grid, mask: Uint8Array | null, zone: number, fieldKey: string, pond: Float32Array | null) {
  const def = useMemo(() => defaultRanges(), []);
  const [ranges, setRanges] = useState<Record<Kind, [string, string]>>({ flood: def.flood, dry: def.dry });
  const [raw, setRows] = useState<Record<Kind, SceneRow[]>>({ flood: [], dry: [] });
  // field shares follow the field outline, which can change after the pictures are read
  const rows = useMemo(() => {
    const view = (l: SceneRow[]) => l.map((r) => (r.cls && mask ? { ...r, ...fieldShares(r.cls, mask) } : r));
    return { flood: view(raw.flood), dry: view(raw.dry) };
  }, [raw, mask]);
  const latest = useRef(rows);
  latest.current = rows;
  const [pick, setPick] = useState<Record<Kind, string>>({ flood: '', dry: '' });
  const [busy, setBusy] = useState<Record<Kind, string>>({ flood: '', dry: '' });
  const [sensor, setSensorState] = useState<Sensor>('camera');
  const [rise, setRise] = useState(0.5);
  const [useDry, setUseDry] = useState(true);
  const [test, setTest] = useState<WaterTest>('simple');
  const [ai, setAi] = useState<Record<string, Uint8Array>>({}); // AI water per picture id, on the field grid
  const [aiErr, setAiErr] = useState('');
  const [aiTry, setAiTry] = useState(0);
  const aborts = useRef<Record<Kind, AbortController | null>>({ flood: null, dry: null });

  // pictures are read for one field; start again when the field changes
  function clear() {
    for (const k of ['flood', 'dry'] as Kind[]) aborts.current[k]?.abort();
    setRows({ flood: [], dry: [] }); setPick({ flood: '', dry: '' }); setBusy({ flood: '', dry: '' }); setAi({}); setAiErr('');
  }
  useEffect(clear, [fieldKey]);
  /** Camera and radar see water differently, so both dates always come from the same satellite. */
  function setSensor(v: Sensor) { if (v !== sensor) { clear(); setSensorState(v); } }

  async function search(kind: Kind) {
    if (!mask) return;
    aborts.current[kind]?.abort();
    const ac = new AbortController();
    aborts.current[kind] = ac;
    const set = (fn: (r: SceneRow[]) => SceneRow[]) => setRows((all) => ({ ...all, [kind]: fn(all[kind]) }));
    const say = (t: string) => setBusy((b) => ({ ...b, [kind]: t }));
    set(() => []); setPick((p) => ({ ...p, [kind]: '' }));
    const centre = toLL(g.x0 + (g.w * g.cell) / 2, g.yTop - (g.h * g.cell) / 2);
    try {
      say(tr('Looking for pictures…'));
      const scenes: (Scene | RadarScene)[] = sensor === 'radar'
        ? await listRadar(centre[0], centre[1], ranges[kind][0], ranges[kind][1])
        : await listScenes(centre[0], centre[1], ranges[kind][0], ranges[kind][1], undefined, (d, n) => { if (!ac.signal.aborted) say(tr('Looking for pictures… {0} of {1}', d, n)); });
      if (ac.signal.aborted) return;
      if (!scenes.length) { say(''); set(() => []); setBusy((b) => ({ ...b, [kind]: tr('No {0} pictures of this spot in those dates.', sensor === 'radar' ? tr('Sentinel-1 radar') : 'Sentinel-2') })); return; }
      let list: SceneRow[] = scenes.map((scene) => ({ scene, state: 'wait' }));
      set(() => list);
      // read every picture over the field (small windows), three at a time
      let next = 0, done = 0;
      const one = async () => {
        while (next < list.length && !ac.signal.aborted) {
          const n = next++;
          const sc = list[n].scene;
          list = list.map((r, k) => (k === n ? { ...r, state: 'reading' } : r)); set(() => list);
          try {
            const box = windowBox(corners(), sc.epsg);
            const win = await (isRadar(sc) ? readRadar(sc, box, ac.signal) : readScene(sc, box, ac.signal));
            const cls = sampleToGrid(g, win, toPicture(sc));
            list = list.map((r, k) => (k === n ? { ...r, state: 'ok', cls, ...fieldShares(cls, mask) } : r));
          } catch (e) {
            if (ac.signal.aborted) return;
            list = list.map((r, k) => (k === n ? { ...r, state: 'err', err: (e as Error).message } : r));
          }
          set(() => list);
          say(tr('Reading pictures over the field… {0} of {1}', ++done, list.length));
        }
      };
      await Promise.all([one(), one(), one()]);
      if (ac.signal.aborted) return;
      finished(kind, list);
      const clearN = list.filter((r) => r.state === 'ok' && (r.clear ?? 0) >= 0.5).length;
      say(clearN ? '' : list.every((r) => r.state === 'err') ? tr('Could not read the pictures ({0}).', list[0].err) : sensor === 'radar' ? tr('No radar picture in those dates covers enough of the field. Try other dates.') : tr('Every picture in those dates is mostly cloud over the field. Try radar, or other dates.'));
    } catch (e) {
      if (!ac.signal.aborted) say(tr('Could not get the pictures ({0}).', (e as Error).message));
    }
  }
  /** Put a picture from the flood history on the map, with a dry one to compare. */
  function show(flood: SceneRow, dry: SceneRow | null) {
    const add = (l: SceneRow[], r: SceneRow) => [...l.filter((o) => o.scene.id !== r.scene.id), r].sort((a, b) => (a.scene.time < b.scene.time ? -1 : 1));
    // a search still running would replace the list and the pick
    for (const k of ['flood', 'dry'] as Kind[]) aborts.current[k]?.abort();
    setBusy({ flood: '', dry: '' });
    // the history is made of camera pictures; the two satellites are never mixed
    if (sensor !== 'camera') { clear(); setSensorState('camera'); }
    setRows((all) => ({ flood: add(all.flood, flood), dry: dry ? add(all.dry, dry) : all.dry }));
    setPick((p) => ({ flood: flood.scene.id, dry: dry ? dry.scene.id : p.dry }));
  }
  /** Pick for the list just read. A radar dry picture is picked again when the flood picture, and so the orbit, is known. */
  function finished(kind: Kind, list: SceneRow[]) {
    const orbitOf = (l: SceneRow[], id: string) => { const s = l.find((r) => r.scene.id === id)?.scene; return s && isRadar(s) ? s.orbit : undefined; };
    const now = latest.current;
    if (kind === 'dry') { setPick((p) => ({ ...p, dry: autoPick(list, 'dry', orbitOf(now.flood, p.flood)) })); return; }
    const flood = autoPick(list, 'flood'), orbit = orbitOf(list, flood);
    setPick((p) => ({ flood, dry: orbit !== undefined && p.dry ? autoPick(now.dry, 'dry', orbit) : p.dry }));
  }
  function toLL(x: number, y: number): Pt {
    // field grid is WGS84 / NAD83 UTM north in `zone`; a metre or so between the two does not matter at 20 m pixels
    return utmToLonLat(x, y, zone) as Pt;
  }
  function corners(): [number, number][] {
    return [[0, 0], [1, 0], [0, 1], [1, 1]].map(([fx, fy]) => toLL(g.x0 + fx * g.w * g.cell, g.yTop - fy * g.h * g.cell));
  }
  function toPicture(sc: Scene | RadarScene) {
    const zoneP = sc.epsg % 100, north = sc.epsg < 32700;
    return (x: number, y: number) => { const [lon, lat] = toLL(x, y); return lonLatToUtm(lon, lat, zoneP, north); };
  }

  const floodRow = rows.flood.find((r) => r.scene.id === pick.flood && r.cls);
  const dryRow = useDry ? rows.dry.find((r) => r.scene.id === pick.dry && r.cls) : undefined;

  // the AI is slow, so it only reads the two picked pictures, one after the other
  const aiWant = test === 'ai' ? [floodRow, dryRow].flatMap((r) => (r && !isRadar(r.scene) ? [r.scene] : [])) : []; // camera pictures only
  const aiMissing = aiWant.filter((sc) => !ai[sc.id]);
  const aiKey = aiMissing.map((sc) => sc.id).join();
  useEffect(() => {
    setAiErr('');
    if (!aiKey) return;
    const ac = new AbortController();
    (async () => {
      try {
        for (const sc of aiMissing) {
          const win = await readAiWater(sc.id, windowBox(corners(), sc.epsg), ac.signal);
          if (ac.signal.aborted) return;
          setAi((m) => ({ ...m, [sc.id]: sampleToGrid(g, win, toPicture(sc)) }));
        }
      } catch (e) { if (!ac.signal.aborted) setAiErr((e as Error).message); }
    })();
    return () => ac.abort();
  }, [aiKey, aiTry, fieldKey]);

  // both dates must be read the same way, or the difference between the tests would show up as flood
  const aiReady = aiWant.length > 0 && !aiMissing.length;
  const used: WaterTest = aiReady ? 'ai' : 'simple';
  const [wet, dryWet] = useMemo(() => [floodRow, dryRow].map((r) => (!r?.cls ? null : aiReady ? keepCloud(ai[r.scene.id], r.cls) : r.cls)), [floodRow, dryRow, aiReady, ai]);
  const result = useMemo<FloodResult | null>(() => (wet ? floodDepth(g, compare(wet, dryWet), rise) : null), [g, wet, dryWet, rise]);
  const aiDiff = useMemo(() => {
    if (!aiReady || !wet || !floodRow?.cls || !mask) return null;
    const d = aiDifference(wet, floodRow.cls, mask), a = g.cell * g.cell;
    return { more: d.more * a, less: d.less * a };
  }, [aiReady, wet, floodRow, mask, g]);
  const stats = useMemo<FloodStats | null>(() => (result && mask ? floodStats(g, mask, result, pond) : null), [g, mask, result, pond]);
  return { ranges, setRanges, rows, pick, setPick, busy, search, show, rise, setRise, useDry, setUseDry, floodRow, dryRow, result, stats, sensor, setSensor, test, setTest, used, aiErr, aiDiff, retryAi: () => setAiTry((n) => n + 1) };
}
export type FloodState = ReturnType<typeof useFlood>;

const pct = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '—' : `${Math.round(v * 100)}%`);
const fmtDate = (d: string) => dateText(new Date(`${d}T00:00:00Z`), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function SceneList({ fl, kind }: { fl: FloodState; kind: Kind }) {
  const rows = fl.rows[kind];
  const box = useRef<HTMLDivElement>(null);
  // bring the picked picture into view (the automatic pick can be far down the list)
  useEffect(() => { box.current?.querySelector('.flood-row.on')?.scrollIntoView?.({ block: 'nearest' }); }, [fl.pick[kind]]);
  if (!rows.length) return null;
  return (<>
    <div className="small muted fl-key">{trx('{0} seen {1}{2} water, over the field', <i className="seen" />, fl.sensor === 'camera' && <>{trx('{0} cloud', <i className="cl" />)}{' '}</>, <i className="wet" />)}</div>
    <div ref={box} className="flood-list" role="listbox" aria-label={kind === 'flood' ? tr('Flood pictures') : tr('Dry pictures')}>
      {rows.map((r) => {
        const on = fl.pick[kind] === r.scene.id, usable = r.state === 'ok' && (r.clear ?? 0) > 0;
        return (
          <button key={r.scene.id} role="option" aria-selected={on} className={`flood-row ${on ? 'on' : ''}`} disabled={!usable}
            title={r.err ?? `${r.state === 'ok' ? tr('{0} of the field seen, {1} of that is water. ', pct(r.clear), pct(r.water)) : ''}${isRadar(r.scene) ? tr('Orbit {0}, {1}', r.scene.orbit, r.scene.pass) : tr('Tile cloud {0}%', Number.isFinite(r.scene.cloud) ? Math.round(r.scene.cloud) : '?')} · ${r.scene.id}`}
            onClick={() => fl.setPick((p) => ({ ...p, [kind]: r.scene.id }))}>
            <span className="mono">{fmtDate(r.scene.date)}</span>
            {r.state === 'ok' ? (<>
              <span className="fl-bar" aria-hidden><i className="seen" style={{ width: `${(r.clear ?? 0) * 100}%` }} /><i className="wet" style={{ width: `${(r.clear ?? 0) * (r.water ?? 0) * 100}%` }} /></span>
              <span className="small">{(r.clear ?? 0) < 0.05 ? (isRadar(r.scene) ? tr('not covered') : tr('cloud')) : tr('{0} water', pct(r.water))}</span>
            </>) : <span className="small muted">{r.state === 'err' ? tr('could not read') : r.state === 'reading' ? tr('reading…') : tr('waiting')}</span>}
          </button>
        );
      })}
    </div>
  </>);
}

export function FloodPanel({ fl, U, busyPdf, onPdf, onGeoJson }: { fl: FloodState; U: Units; busyPdf: boolean; onPdf: () => void; onGeoJson: () => void }) {
  const s = fl.stats, radar = fl.sensor === 'radar';
  const range = (kind: Kind) => (
    <div className="row-sb small flood-dates">
      <input type="date" aria-label={kind === 'flood' ? tr('Flood date from') : tr('Dry date from')} value={fl.ranges[kind][0]} onChange={(e) => fl.setRanges((r) => ({ ...r, [kind]: [e.target.value, r[kind][1]] }))} />
      <span>{tr('to')}</span>
      <input type="date" aria-label={kind === 'flood' ? tr('Flood date to') : tr('Dry date to')} value={fl.ranges[kind][1]} onChange={(e) => fl.setRanges((r) => ({ ...r, [kind]: [r[kind][0], e.target.value] }))} />
      <button className="blue" onClick={() => fl.search(kind)}>{tr('Find')}</button>
    </div>
  );
  const riseU = U.sys === 'us' ? [0.5, 1, 2, 3].map((f) => f * 0.3048) : [0.25, 0.5, 1];
  return (
    <div className="tabbody flood">
      <div className="seg2 wide" role="group" aria-label={tr('Satellite')}>
        <button className={radar ? '' : 'on'} aria-pressed={!radar} onClick={() => fl.setSensor('camera')}>{tr('Camera')}</button>
        <button className={radar ? 'on' : ''} aria-pressed={radar} onClick={() => fl.setSensor('radar')}>{tr('Radar (sees through cloud)')}</button>
      </div>
      <p className="small muted">{radar
        ? tr('Water seen by the free Sentinel-1 radar satellites, day or night and through monsoon cloud, at 10 m. Smooth water looks dark to radar.')
        : tr('Water seen by the free Sentinel-2 satellite, every 5 days or so at 20 m. Clouds hide the ground, so monsoon dates are often grey. If they are, use radar.')}</p>

      <div className="flood-step"><b>{tr('1. Flood date')}</b><button className="info" title={tr('Pick dates when the field was flooded. TerraGrade reads every picture over your field and picks the one showing the most water; tap another to use it instead.')}>i</button></div>
      {range('flood')}
      {fl.busy.flood && <p className="small muted">{fl.busy.flood}</p>}
      <SceneList fl={fl} kind="flood" />

      <div className="flood-step"><b>{tr('2. Dry date')}</b>
        <label className="small">{trx('{0} compare', <input type="checkbox" checked={fl.useDry} onChange={(e) => fl.setUseDry(e.target.checked)} />)}</label>
        <button className="info" title={tr('Water on both dates is a river, canal or pond. Water only on the flood date is the flood.')}>i</button></div>
      {fl.useDry && <>{range('dry')}{fl.busy.dry && <p className="small muted">{fl.busy.dry}</p>}<SceneList fl={fl} kind="dry" /></>}

      <div className="flood-step"><b>{tr('3. Depth from your elevation')}</b><button className="info" title={tr('The water level is taken from the ground height along the edge of each flooded patch. Depth = level − ground. Ground joined to the water and lower than level + rise is marked as \'would flood\'.')}>i</button></div>
      <div className="row-sb small"><span>{tr('If the water rose by')}</span>
        <select aria-label={tr('Water rise')} value={fl.rise} onChange={(e) => fl.setRise(Number(e.target.value))}>
          {[...new Set([0, ...riseU, fl.rise])].sort((a, b) => a - b).map((v) => <option key={v} value={v}>{v === 0 ? tr('none') : U.depth(v)}</option>)}
        </select></div>

      {FLOOD_AI_URL && !radar && (<>
        <div className="flood-step"><b>{tr('Water test')}</b><button className="info" title={tr('Simple compares green light with short-wave infrared, pixel by pixel. AI is the Prithvi flood model from IBM and NASA: it looks at the shapes around each spot too, so it is fooled far less often by wet soil, shadow and buildings. It can still miss shallow water and water under crops. It reads the two picked pictures and takes about a minute.')}>i</button></div>
        <div className="row-sb small"><span>{tr('Mark water with')}</span>
          <select aria-label={tr('Water test')} value={fl.test} onChange={(e) => fl.setTest(e.target.value as WaterTest)}>
            <option value="simple">{tr('Simple water test')}</option><option value="ai">{tr('AI (Prithvi)')}</option>
          </select></div>
        {fl.test === 'ai' && fl.floodRow && fl.used !== 'ai' && (fl.aiErr
          ? <p className="small muted" role="alert">{trx('AI water did not work: {0}. The map shows the simple water test. {1}', fl.aiErr, <button onClick={fl.retryAi}>{tr('Try again')}</button>)}</p>
          : <p className="small muted" role="status">{tr('The AI is reading the pictures. This can take a few minutes if its server was asleep. Until then the map shows the simple water test.')}</p>)}
        {fl.aiDiff && <p className="small muted">{tr('On the flood date the AI marks {0} {1} as water that the simple test calls dry, and leaves out {2} {3} that the simple test calls water.', U.area(fl.aiDiff.more), U.areaUnit, U.area(fl.aiDiff.less), U.areaUnit)}</p>}
      </>)}

      {!fl.floodRow && <p className="small muted">{tr('Find flood pictures and pick one to see the flood map.')}</p>}
      {s && (
        <div className="flood-stats">
          <div className="row-sb"><span>{tr('Flooded')}</span><b className="mono">{U.area(s.floodArea)} {U.areaUnit} · {pct(s.floodShare)}</b></div>
          {fl.dryRow && <div className="row-sb small"><span>{tr('River / pond (both dates)')}</span><span className="mono">{U.area(s.permArea)} {U.areaUnit}</span></div>}
          <div className="row-sb small"><span>{tr('Water depth')}</span><span className="mono">{Number.isFinite(s.meanDepth) ? tr('{0} avg · {1} deepest', U.depth(s.meanDepth), U.depth(s.maxDepth)) : '—'}</span></div>
          {fl.rise > 0 && <div className="row-sb small"><span>{tr('Would flood if {0} higher', U.depth(fl.rise))}</span><span className="mono">{U.area(s.riskArea)} {U.areaUnit}</span></div>}
          {s.cloudArea > 0 && <div className="row-sb small"><span>{tr('Hidden by cloud')}</span><span className="mono">{U.area(s.cloudArea)} {U.areaUnit}</span></div>}
          {Number.isFinite(s.lowSpotShare) && <p className="small muted">{tr('{0} of the flooded ground is in low spots the Drainage tab finds; {1} of those low spots flooded.', pct(s.lowSpotShare), pct(s.pondCaught))}</p>}
          <div className="small lg-keys">{trx('{0} flood {1} river/pond {2} would flood{3}', <i className="fsq" style={{ background: 'rgb(40,120,235)' }} />, <i className="fsq" style={{ background: 'rgb(16,44,120)' }} />, <i className="fsq" style={{ background: 'rgb(245,165,40)' }} />, !radar && <>{' '}{trx('{0} cloud', <i className="fsq" style={{ background: 'rgb(214,216,220)' }} />)}</>)}</div>
          <div className="row2">
            <button className="green" disabled={busyPdf} onClick={onPdf}>{busyPdf ? tr('Working…') : tr('⇩ Flood report (PDF)')}</button>
            <button onClick={onGeoJson}>{tr('Export flood map')}</button>
          </div>
          <p className="small muted">{tr('{0} Depth is only as good as your elevation data.', radar ? tr('Radar is smoothed over about 50 m, so edges are rough and thin channels are missed. Smooth dry soil, wet roads and flooded rice paddies can read as flood; wind-roughened water, standing crops and trees can hide it.') : tr('Satellite water at {0} m, so edges are rough and thin channels are missed. Flooded crops or water under trees can read as dry.', fl.used === 'ai' ? 10 : 20))}</p>
        </div>
      )}
    </div>
  );
}
