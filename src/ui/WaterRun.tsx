// Water run test, on the Irrigate tab: let water in at one side and see how it crosses the field today and once levelled.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Grid, Pt } from '../core/grid';
import { SOIL_GROUPS } from '../core/flow';
import type { Units } from '../core/units';
import {
  autoSets, type Calibration, COVERS, DONE, highSide, inletBelow, inletCells, type InletKind, inletLine, limitHours, MAX_SETS, onGrid,
  type RunInput, type SetsResult, simGrid, soilToGroup, stripsOf,
} from '../core/waterRun';
import { tr } from '../core/i18n';
import { trx } from './trx';
import RunWorker from './waterRunWorker?worker&inline';
import type { RunJob } from './waterRunWorker';

const H = 3600, GPM = 15850.323; // US gallons a minute in 1 m³/s
const BUND_M = 0.25; // most field bunds hold less than this
export type Ground = 'today' | 'design';

interface Settings { q: number; kind: InletKind; sets: number; cover: string; soil: string; mmH: number; open: boolean; targetM: number; waterings: number }
/** soil '' = follow the field's soil; 'own' = the rate in mmH. sets 0 = chosen by the app. */
const DEFAULTS: Settings = { q: 0, kind: 'side', sets: 0, cover: 'rows', soil: '', mmH: 0, open: false, targetM: 0.05, waterings: 0 };
const KEY = 'tg.waterrun.v1';
function readSettings(): Settings {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Settings>, num = (v: unknown, a: number, b: number, d: number) => (typeof v === 'number' && v >= a && v <= b ? v : d);
    return {
      q: num(p.q, 1e-4, 10, 0), kind: p.kind === 'spot' ? 'spot' : 'side', sets: Math.round(num(p.sets, 0, MAX_SETS, 0)), cover: Object.hasOwn(COVERS, p.cover ?? '') ? p.cover! : 'rows',
      soil: p.soil === 'own' && num(p.mmH, 0.01, 500, 0) ? 'own' : Object.hasOwn(SOIL_GROUPS, p.soil ?? '') ? p.soil! : '', mmH: num(p.mmH, 0.01, 500, 0),
      open: p.open === true, targetM: num(p.targetM, 0.005, 0.5, 0.05), waterings: num(p.waterings, 0, 200, 0),
    };
  } catch { return DEFAULTS; }
}

function work<T>(job: RunJob, live: Worker[], onProgress: (p: number) => void): Promise<T> {
  return new Promise((ok, bad) => {
    const wk = new RunWorker();
    live.push(wk);
    wk.onmessage = (e: MessageEvent<{ progress?: number; result?: T }>) => { if (e.data.result) { ok(e.data.result); wk.terminate(); } else onProgress(e.data.progress ?? 0); };
    wk.onerror = (e) => { bad(new Error(e.message)); wk.terminate(); };
    wk.postMessage(job);
  });
}

export function useWaterRun(g: Grid, mask: Uint8Array | null, design: Float32Array | null, ring: Pt[], soilName: string, us: boolean, shown: boolean) {
  const [s, setS] = useState(readSettings);
  const [tap, setTap] = useState<Pt | null>(null);
  const [res, setRes] = useState<{ today: SetsResult; design: SetsResult | null } | null>(null);
  const [view, setView] = useState<Ground>('design');
  const [sec, setSec] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [err, setErr] = useState('');
  const [timed, setTimed] = useState<Calibration | null>(null);
  const live = useRef<Worker[]>([]);

  const sim = useMemo(() => (shown && mask ? simGrid(g, mask, design) : null), [shown, g, mask, design]);
  const fieldKey = `${g.x0} ${g.yTop} ${ring.join(' ')}`;
  useEffect(() => setTap(null), [fieldKey]);
  const at = useMemo(() => (sim && ring.length > 2 ? tap ?? highSide(sim, ring) : null), [sim, tap, fieldKey]);
  const q = s.q || (us ? 2000 / GPM : 0.02);
  const guess = soilToGroup(soilName), group = s.soil && s.soil !== 'own' ? s.soil : guess ?? 'B';
  const soak = s.soil === 'own' ? s.mmH : SOIL_GROUPS[group].mmH;
  const most = s.kind === 'spot' ? 1 : MAX_SETS, auto = sim ? Math.min(most, autoSets(sim.area, q, soak)) : 1;
  const sets = Math.min(most, s.sets || auto);

  const setup = useMemo(() => {
    if (!sim || !at) return null;
    const line = inletLine(ring, at), inlet = inletCells(sim, at, ring, s.kind), strips = stripsOf(sim, line, sets);
    const base = { w: sim.w, h: sim.h, cell: sim.cell, act: sim.act, inlet, q, soakMmH: soak, n: COVERS[s.cover].n, open: s.open, targetM: s.targetM, limitH: limitHours(sim.area / sets, s.targetM, q) };
    return { line, inlet, strips, base, below: inletBelow(sim, inlet) };
  }, [sim, at, s.kind, s.cover, s.open, s.targetM, q, soak, sets]);

  const stop = () => { live.current.forEach((w) => w.terminate()); live.current = []; setProgress(null); };
  // an answer belongs to the ground and settings it was worked out from (leaving the tab keeps it)
  const was = useRef(setup);
  useEffect(() => { if (!setup || was.current === setup) return; was.current = setup; stop(); setRes(null); setPlaying(false); setSec(0); setErr(''); }, [setup]);
  useEffect(() => { setRes(null); stop(); }, [fieldKey]);
  useEffect(() => stop, []);

  function set(p: Partial<Settings>) {
    const n = { ...s, ...p };
    setS(n);
    if (!('soil' in p)) setTimed(null);
    try { localStorage.setItem(KEY, JSON.stringify(n)); } catch { /* storage blocked: works until the page closes */ }
  }
  const input = (z: Float32Array): RunInput => ({ ...setup!.base, z });

  async function run() {
    if (!sim || !setup) return;
    stop(); setErr(''); setProgress(0); setRes(null); setPlaying(false);
    const part = [0, 0], mine: Worker[] = (live.current = []), n = sim.design ? 2 : 1;
    const go = (z: Float32Array, k: number) => work<SetsResult>({ kind: 'run', input: input(z), strips: setup.strips, sets }, mine, (p) => { part[k] = p; if (live.current === mine) setProgress((part[0] + part[1]) / n); });
    try {
      const [today, des] = await Promise.all([go(sim.today, 0), sim.design ? go(sim.design, 1) : null]);
      if (live.current !== mine) return;
      setRes({ today, design: des }); setView(des ? 'design' : 'today'); setSec(0); setPlaying(true);
    } catch (e) { if (live.current === mine) setErr((e as Error).message); } finally { if (live.current === mine) setProgress(null); }
  }

  /** Sets the soak-in rate from the hours a real watering took to cover one strip (or the whole field). */
  async function fromTime(hours: number) {
    if (!sim || !setup) return;
    stop(); setErr(''); setProgress(0);
    const mine: Worker[] = (live.current = []), mid = Math.floor(sets / 2), act = sim.act.map((v, k) => (v && setup.strips[k] === mid ? 1 : 0));
    try {
      const c = await work<Calibration>({ kind: 'soak', hours, input: { ...input(sim.today), act, inlet: setup.inlet.filter((k) => act[k]) } }, mine, setProgress);
      if (live.current !== mine) return;
      // keep the number of strips the hours were given for
      if (c.state === 'ok') set({ soil: 'own', mmH: +c.mmH.toPrecision(2), sets });
      setTimed(c);
    } catch (e) { if (live.current === mine) setErr((e as Error).message); } finally { if (live.current === mine) setProgress(null); }
  }

  const shownRes = res && (view === 'design' && res.design ? res.design : res.today);
  const end = res ? Math.max(res.today.endS, res.design?.endS ?? 0) : 0;
  useEffect(() => {
    if (!playing || !end) return;
    const t = setInterval(() => setSec((v) => { if (v >= end) { setPlaying(false); return end; } return Math.min(end, v + end / 120); }), 70);
    return () => clearInterval(t);
  }, [playing, end]);
  const arrival = useMemo(() => (shown && sim && shownRes ? onGrid(g, sim, shownRes.arrival) : null), [shown, sim, shownRes, g]);
  const inlet = useMemo<Pt[]>(() => (!shown || !setup || !at ? [] : s.kind === 'side' ? setup.line : [at]), [shown, setup, at, s.kind]);

  return { s, set, q, soak, group, guess, sets, auto, area: sim?.area ?? 0, hasDesign: !!sim?.design, ready: !!setup, below: setup?.below ?? 0, limitH: setup?.base.limitH ?? 24, tap, setTap, res, view, setView, sec, setSec, playing, setPlaying, progress, stop, err, timed, run, fromTime, arrival, end, inlet };
}
export type WaterRunState = ReturnType<typeof useWaterRun>;

/** A number box that is read when the person leaves it, so "0." on the way to "0.5" is not lost. */
function Num({ v, on, min, max, name }: { v: number; on: (v: number) => void; min: number; max: number; name: string }) {
  return <input key={v} type="number" inputMode="decimal" step="any" min={min} max={max} aria-label={name} defaultValue={v || ''} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    onBlur={(e) => { const n = +e.target.value; if (n >= min && n <= max && e.target.value) { if (n !== v) on(n); } else e.target.value = v ? String(v) : ''; }} />;
}

const hrs = (sec: number) => tr('{0} h', (sec / H).toFixed(1));
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Share of the field watered against time, today and levelled. */
function RunChart({ today, design, sec, end, onPick }: { today: SetsResult; design: SetsResult | null; sec: number; end: number; onPick: (s: number) => void }) {
  const W = 260, HT = 116, L = 26, R = 8, T = 8, B = 16;
  const x = (t: number) => L + (t / end) * (W - L - R), y = (v: number) => T + (1 - v) * (HT - T - B);
  const path = (r: SetsResult) => [...r.curve, { t: end, share: r.wetShare }].map((p, k) => `${k ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.share).toFixed(1)}`).join('');
  const at = (r: SetsResult) => { let v = 0; for (const p of r.curve) if (p.t <= sec) v = p.share; return v; };
  const pick = (e: React.PointerEvent<SVGSVGElement>) => { const b = e.currentTarget.getBoundingClientRect(); onPick(Math.max(0, Math.min(end, ((((e.clientX - b.left) / b.width) * W - L) / (W - L - R)) * end))); };
  return (
    <div className="ff-chart">
      <div className="small muted wr-key"><i className="today" /> {tr('today')}{design && <> <i className="design" /> {tr('levelled')}</>}</div>
      <svg viewBox={`0 0 ${W} ${HT}`} role="img" aria-label={tr('Share of the field watered, hour by hour')} onPointerDown={pick} onPointerMove={(e) => { if (e.buttons) pick(e); }}>
        {[0, 0.5, 1].map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="cr-grid" /><text x={L - 3} y={y(v) + 3} className="ff-lbl" textAnchor="end">{pct(v)}</text></g>)}
        <path d={path(today)} className="wr-line today" />
        {design && <path d={path(design)} className="wr-line design" />}
        <line x1={x(sec)} x2={x(sec)} y1={T} y2={HT - B} className="ff-cross" />
        <text x={L} y={HT - 3} className="ff-lbl">0</text><text x={W - R} y={HT - 3} className="ff-lbl" textAnchor="end">{hrs(end)}</text>
      </svg>
      <div className="ff-tip small mono">{design ? tr('After {0}: {1} watered today, {2} levelled', hrs(sec), pct(at(today)), pct(at(design))) : tr('After {0}: {1} watered', hrs(sec), pct(at(today)))}</div>
    </div>
  );
}

export function WaterRunPanel({ wr, U, rough, picking, onPick, onPay, onSurvey }: {
  wr: WaterRunState; U: Units; picking: boolean; onPick: () => void;
  /** Heights are the worldwide 30 m model: far too coarse for water a few centimetres deep. */
  rough: boolean;
  onPay: (hoursAYear: number) => void; onSurvey: () => void;
}) {
  const [own, setOwn] = useState(''), [sent, setSent] = useState(false);
  const { s, set, res } = wr, us = U.sys === 'us';
  useEffect(() => setSent(false), [res, s.waterings]);
  if (rough) return (
    <div className="tabbody flood">
      <p className="small warn-text">{tr('This field only has worldwide 30 m heights. They are off by metres, and irrigation water is a few centimetres deep, so any answer here would be made up.')}</p>
      <p className="small">{trx('Measure the field with the {0} or load your own heights, then run the test.', <button className="link" onClick={onSurvey}>{tr('Level survey')}</button>)}</p>
    </div>
  );
  const flow = (q: number) => (us ? Math.round(q * GPM) : +(q * 1000).toPrecision(3)), flowUnit = us ? tr('gal/min') : tr('L/s');
  const deep = (m: number) => (us ? `${(m / 0.0254).toFixed(1)} in` : `${Math.round(m * 1000)} mm`);
  const soakText = us ? `${(wr.soak / 25.4).toFixed(2)} in/h` : `${+wr.soak.toPrecision(2)} mm/h`;
  const a = res?.today, d = res?.design ?? null, main = d ?? a;
  const saved = a?.pumpS != null && d?.pumpS != null ? a.pumpS - d.pumpS : null;
  const wetNow = (wr.q / (wr.soak / 1000 / H)); // m² the flow can keep wet
  const pump = (r: SetsResult) => (r.pumpS === null ? tr('not fully wet') : hrs(r.pumpS));
  const row = (name: string, f: (r: SetsResult) => string) => <tr><th scope="row">{name}</th><td className="mono">{f(a!)}</td>{d && <td className="mono">{f(d)}</td>}</tr>;
  const why = (r: SetsResult) => (r.why === 'depth' ? tr('The water gets across, but the depth you want does not stay on. Ask for less depth or close the low end.')
    : r.why === 'bund' ? tr('Some ground is too high: the water spills over the bund before it gets there.')
    : r.why === 'soak' ? tr('The soil drinks the water as fast as it comes in. This flow can keep about {0} {1} wet at a time.', U.area(wetNow), U.areaUnit)
      : tr('The water is still spreading after {0} hours.', wr.limitH));

  return (
    <div className="tabbody flood ir wr">
      <p className="small muted">{tr('Let water in and watch it cross the field, on today\'s ground and on the levelled ground.')}</p>
      <div className="ir-form small">
        <label>{tr('Flow')} ({flowUnit})<Num v={flow(wr.q)} min={us ? 5 : 0.3} max={us ? 100000 : 6000} name={tr('Flow')} on={(v) => set({ q: us ? v / GPM : v / 1000 })} /></label>
        <label>{tr('Water comes in')}<select value={s.kind} onChange={(e) => set({ kind: e.target.value as InletKind })}><option value="side">{tr('along one side')}</option><option value="spot">{tr('at one spot')}</option></select></label>
        <button className={picking ? 'on-out' : ''} onClick={onPick}>{picking ? tr('Tap the map where the water comes in') : s.kind === 'side' ? tr('✎ Pick the side on the map') : tr('✎ Pick the spot on the map')}</button>
        {s.kind === 'side' && <label>{tr('Watered in')}<select value={s.sets} onChange={(e) => set({ sets: +e.target.value })}>
          <option value={0}>{wr.auto === 1 ? tr('one go (suggested)') : tr('{0} strips (suggested)', wr.auto)}</option>{Array.from({ length: MAX_SETS }, (_, k) => <option key={k} value={k + 1}>{k ? tr('{0} strips', k + 1) : tr('one go')}</option>)}</select></label>}
        <label>{tr('Depth to put on')} ({us ? 'in' : 'mm'})<Num v={us ? +(s.targetM / 0.0254).toFixed(1) : Math.round(s.targetM * 1000)} min={us ? 0.2 : 5} max={us ? 19 : 500} name={tr('Depth to put on')} on={(v) => set({ targetM: us ? v * 0.0254 : v / 1000 })} /></label>
        <label>{tr('Soil')}<select value={s.soil === 'own' ? 'own' : wr.group} onChange={(e) => set({ soil: e.target.value })}>{Object.entries(SOIL_GROUPS).map(([k, v]) => <option key={k} value={k}>{tr(v.label)}</option>)}{s.mmH > 0 && <option value="own">{tr('from your own watering')}</option>}</select></label>
        <label>{tr('On the ground')}<select value={s.cover} onChange={(e) => set({ cover: e.target.value })}>{Object.entries(COVERS).map(([k, c]) => <option key={k} value={k}>{tr(c.name)}</option>)}</select></label>
        <label>{tr('Low end')}<select value={s.open ? 'open' : 'shut'} onChange={(e) => set({ open: e.target.value === 'open' })}><option value="shut">{tr('closed by a bund')}</option><option value="open">{tr('open, water runs off')}</option></select></label>
      </div>
      <details className="small"><summary>{tr('Do not know the flow or the soil?')}</summary>
        <p className="muted">{tr('Flow: time how long the pump takes to fill a drum. A 200 litre drum in 10 seconds is 20 L/s, or 317 gal/min.')}</p>
        <p className="muted">{wr.sets > 1 ? tr('Soil: give the hours your water took to cover one of the {0} strips on today\'s ground, at this flow.', wr.sets) : tr('Soil: give the hours your water took to cover the field on today\'s ground, at this flow.')}</p>
        <div className="ir-add"><input type="number" inputMode="decimal" min={0} step="any" aria-label={tr('Hours it took')} placeholder={tr('hours')} value={own} onChange={(e) => setOwn(e.target.value)} />
          <button disabled={!(+own > 0 && +own <= 72) || !wr.ready || wr.progress !== null} onClick={() => wr.fromTime(+own)}>{tr('Work out my soil')}</button></div>
      </details>
      {wr.timed && <p className={`small ${wr.timed.state === 'ok' ? '' : 'warn-text'}`} role="status">{wr.timed.state === 'ok' ? tr('Your soil takes in about {0}. The test now uses that.', soakText)
        : wr.timed.state === 'too-quick' ? tr('Your water was faster than the model allows even if nothing soaked in. Check the flow, the side it comes in and what is on the ground.')
          : tr('Your water was slower than even open sand explains. Check the flow and the hours.')}</p>}
      {wr.below > 0.03 && <p className="small warn-text">{trx('This is the low side of the levelled field, so the water has to climb. {0}', <button className="link" onClick={() => wr.setTap(null)}>{tr('Use the high side')}</button>)}</p>}

      {wr.progress === null ? <button className="blue big" disabled={!wr.ready} onClick={wr.run}>{tr('▶ Run the water')}</button>
        : <div role="status"><div className="wr-prog"><i style={{ width: pct(wr.progress) }} /></div><div className="row-sb small"><span>{tr('Running the water… {0}', pct(wr.progress))}</span><button className="link" onClick={wr.stop}>{tr('Stop')}</button></div></div>}
      {wr.err && <p className="small warn-text">{tr('The test failed: {0}', wr.err)}</p>}

      {a && main && (<>
        {d && <div className={`ff-warn ${d.pumpS === null ? 'w-q2' : 'w-none'}`} role="status"><b aria-hidden>{d.pumpS === null ? '!' : '✓'}</b> <span>{
          d.pumpS === null ? tr('The water does not cover the levelled field')
            : a.pumpS === null ? tr('Levelled: {0} of pumping. Today the water does not cover the field.', hrs(d.pumpS))
              : saved! >= 0.05 * a.pumpS && saved! >= 0.1 * H ? tr('Levelling saves about {0} of pumping each watering', hrs(saved!))
                : saved! <= -0.05 * a.pumpS ? tr('Levelling does not save pumping here: it takes {0} more', hrs(-saved!)) : tr('Levelling makes little difference to pumping here')
        }</span></div>}
        {a.bundM > BUND_M && <p className="small warn-text">{tr('Today the water has to stand {0} deep or more against the edge to reach the high spots. Most bunds spill before that.', U.depth(a.bundM))}</p>}
        {!d && <p className="small muted">{tr('There is no levelling design yet, so this is today\'s ground only.')}</p>}
        <table className="wr-table small"><thead><tr><td /><th scope="col">{tr('Today')}</th>{d && <th scope="col">{tr('Levelled')}</th>}</tr></thead><tbody>
          {row(tr('Pump on'), pump)}
          {wr.sets > 1 && row(tr('For each strip'), (r) => (r.pumpS === null ? tr('{0} of {1} dry', r.dryStrips, r.sets) : hrs(r.pumpS / r.sets)))}
          {row(tr('Water used'), (r) => (r.pumpS === null ? '—' : us ? tr('{0} ac-in', (r.usedM3 / 102.79).toFixed(0)) : `${U.vol(r.usedM3)} m³`))}
          {row(tr('Average depth'), (r) => (r.pumpS === null ? '—' : deep((r.usedM3 - r.runoffM3) / wr.area)))}
          {row(tr('Driest quarter gets'), (r) => (r.pumpS === null ? '—' : tr('{0} of average', pct(r.evenness))))}
          {row(tr('Stays dry'), (r) => `${U.area((1 - r.wetShare) * wr.area)} ${U.areaUnit}`)}
          {s.open && row(tr('Runs off'), (r) => (r.pumpS === null ? '—' : pct(r.runoffM3 / r.usedM3)))}
        </tbody></table>
        {main.pumpS === null && <p className="small warn-text">{why(main)} {main.why !== 'depth' && main.why !== 'bund' && (s.kind === 'spot' ? tr('Try a bigger flow, or let it in along one side in strips.') : wr.sets < MAX_SETS ? tr('Try more strips or a bigger flow.') : tr('Try a bigger flow.'))}</p>}
        {main.pumpS !== null && main.reachS !== null && main.reachS - main.pumpS > 0.1 * H * wr.sets && <p className="small"><b>{wr.sets > 1 ? tr('Move the water on after {0} a strip.', hrs(main.pumpS / wr.sets)) : tr('Shut the pump off after {0}.', hrs(main.pumpS))}</b> {tr('The water already on the field finishes the job.')}</p>}
        {main.pumpS !== null && main.evenness < 0.5 && <p className="small warn-text">{d ? tr('Even levelled, most of the water ends up at the low end and the driest quarter gets little. A flatter design or a smaller flow spreads it better.') : tr('Most of the water ends up in the low parts and the driest quarter gets little.')}</p>}
        {d && d.bundM > BUND_M && <p className="small warn-text">{tr('Even levelled, water would stand {0} deep against the edge. Use less depth or open the low end.', U.depth(d.bundM))}</p>}

        {d && <div className="seg small"><button className={wr.view === 'today' ? 'on' : ''} aria-pressed={wr.view === 'today'} onClick={() => wr.setView('today')}>{tr('Today')}</button><button className={wr.view === 'design' ? 'on' : ''} aria-pressed={wr.view === 'design'} onClick={() => wr.setView('design')}>{tr('Levelled')}</button></div>}
        <div className="wr-play"><button aria-label={wr.playing ? tr('Pause') : tr('Play')} onClick={() => { if (!wr.playing && wr.sec >= wr.end) wr.setSec(0); wr.setPlaying(!wr.playing); }}>{wr.playing ? '❚❚' : '▶'}</button>
          <input type="range" aria-label={tr('Hours since the water came in')} min={0} max={wr.end} step={wr.end / 240 || 1} value={wr.sec} onChange={(e) => { wr.setPlaying(false); wr.setSec(+e.target.value); }} /></div>
        <RunChart today={a} design={d} sec={wr.sec} end={wr.end} onPick={(v) => { wr.setPlaying(false); wr.setSec(v); }} />

        {saved !== null && saved > 0.1 * H && (<>
          <div className="flood-step"><b>{tr('Over a year')}</b></div>
          <div className="ir-add small"><label>{tr('Waterings a year')} <Num v={s.waterings} min={1} max={200} name={tr('Waterings a year')} on={(v) => set({ waterings: Math.round(v) })} /></label></div>
          {s.waterings > 0 && <p className="small">{trx('About {0} pumping hours a year. {1}', <b className="mono">{Math.round((saved / H) * s.waterings)}</b>, sent ? tr('✓ In the payback sum') : <button className="link" onClick={() => { onPay((saved / H) * s.waterings); setSent(true); }}>{tr('Use in Payback')}</button>)}</p>}
        </>)}
        <p className="small muted">{tr('Covered means {0} of the field has had water. Trust the comparison more than the hours: one soak-in rate ({1}) is used for the whole field, cracks and furrows are left out, and the finished ground is taken as perfectly smooth.', pct(DONE), soakText)}</p>
      </>)}
    </div>
  );
}
