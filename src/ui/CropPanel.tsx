// Crop tab: how green the field is on each clear satellite date, where the weak patches are, and how flooded ground recovers.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Grid, Pt } from '../core/grid';
import type { Units } from '../core/units';
import { listScenes, Scene, windowBox } from '../core/flood';
import {
  daysBetween, defaultCropRange, greenStats, GreenStats, greenToGrid, innerMask, MIN_CROP, readGreen, recovery, Recovery,
  RecoveryPoint, RIPE, versus, WAIT_DAYS, weakClasses, WeakPatch, weakPatches,
} from '../core/cropHealth';
import { plannedCut } from '../core/topsoil';
import { lonLatToUtm, utmToLonLat } from '../core/utm';
import { dateText, tr } from '../core/i18n';
import { trx } from './trx';

interface Row { scene: Scene; state: 'wait' | 'reading' | 'ok' | 'err'; v?: Float32Array; err?: string }
export interface CropRow extends Row { st?: GreenStats }
export interface CropPoint { date: string; id: string; st: GreenStats; on: number; rest: number }

const USABLE = 0.5; // share of the field a picture must see to be used
const cleared = (r: CropRow) => r.state === 'ok' && (r.st?.clear ?? 0) >= USABLE;

export function useCrop(g: Grid, mask: Uint8Array | null, zone: number, fieldKey: string, ctx: { pond: Float32Array | null; cutfill: Float32Array | null; flood: { mask: Uint8Array; date: string } | null }) {
  const [range, setRange] = useState<[string, string]>(() => defaultCropRange());
  const [raw, setRows] = useState<Row[]>([]);
  const [picked, setPick] = useState('');
  const [busy, setBusy] = useState('');
  const [reading, setReading] = useState(false);
  const [view, setView] = useState<'green' | 'weak'>('weak');
  const abort = useRef<AbortController | null>(null);

  // pictures are read for one field; start again when the field changes
  useEffect(() => { abort.current?.abort(); setRows([]); setPick(''); setBusy(''); setReading(false); }, [fieldKey]);

  const inner = useMemo(() => (mask ? innerMask(g, mask) : null), [g, mask]);
  // follow the field outline, which can change after the pictures are read
  const rows = useMemo<CropRow[]>(() => raw.map((r) => (r.v && inner ? { ...r, st: greenStats(r.v, inner.mask) } : r)), [raw, inner]);
  const good = useMemo(() => rows.filter(cleared), [rows]);
  // the newest clear picture, unless another is tapped
  const row = good.find((r) => r.scene.id === picked) ?? [...good].reverse().find((r) => r.st!.clear >= 0.8) ?? good[good.length - 1];

  async function search() {
    if (!mask) return;
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setRows([]); setPick(''); setReading(true); setBusy(tr('Looking for pictures…'));
    const toLL = (x: number, y: number) => utmToLonLat(x, y, zone) as Pt;
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([fx, fy]) => toLL(g.x0 + fx * g.w * g.cell, g.yTop - fy * g.h * g.cell));
    const mid = toLL(g.x0 + (g.w * g.cell) / 2, g.yTop - (g.h * g.cell) / 2);
    try {
      const all = await listScenes(mid[0], mid[1], range[0], range[1], undefined, (d, n) => { if (!ac.signal.aborted) setBusy(tr('Looking for pictures… {0} of {1}', d, n)); });
      if (ac.signal.aborted) return;
      // a picture that is cloud from edge to edge has nothing to read
      let list: Row[] = all.filter((s) => !(s.cloud > 95)).map((scene) => ({ scene, state: 'wait' }));
      if (!list.length) { setBusy(all.length ? tr('Every picture in those dates is solid cloud. Try other dates.') : tr('No Sentinel-2 pictures of this spot in those dates.')); return; }
      const set = (n: number, p: Partial<Row>) => { if (!ac.signal.aborted) { list = list.map((r, k) => (k === n ? { ...r, ...p } : r)); setRows(list); } };
      setRows(list);
      let next = 0, done = 0;
      const one = async () => {
        while (next < list.length && !ac.signal.aborted) {
          const n = next++, sc = list[n].scene, zoneP = sc.epsg % 100, north = sc.epsg < 32700;
          set(n, { state: 'reading' });
          try {
            const win = await readGreen(sc, windowBox(corners, sc.epsg), ac.signal);
            set(n, { state: 'ok', v: greenToGrid(g, win, (x, y) => { const [lon, lat] = toLL(x, y); return lonLatToUtm(lon, lat, zoneP, north); }) });
          } catch (e) { set(n, { state: 'err', err: (e as Error).message }); }
          if (!ac.signal.aborted) setBusy(tr('Reading pictures over the field… {0} of {1}', ++done, list.length));
        }
      };
      await Promise.all([one(), one(), one(), one()]);
      if (ac.signal.aborted) return;
      setBusy(list.some((r) => r.v && greenStats(r.v, inner?.mask ?? mask).clear >= USABLE) ? '' : tr('Every picture in those dates is mostly cloud over the field. Try other dates.'));
    } catch (e) {
      if (!ac.signal.aborted) setBusy(tr('Could not get the pictures ({0}).', (e as Error).message));
    } finally { if (!ac.signal.aborted) setReading(false); }
  }

  const classes = useMemo(() => (inner ? good.map((r) => weakClasses(r.v!, inner.mask, r.st!)) : []), [good, inner]);
  const cls = row ? classes[good.indexOf(row)] ?? null : null;
  const low = useMemo(() => (ctx.pond ? Uint8Array.from(ctx.pond, (d) => (d > 0.03 ? 1 : 0)) : null), [ctx.pond]);
  const cut = useMemo(() => (ctx.cutfill ? plannedCut(ctx.cutfill) : null), [ctx.cutfill]);
  const patches = useMemo<WeakPatch[]>(() => (row && cls ? weakPatches(g, { v: row.v!, cls, all: classes.filter((c): c is Uint8Array => !!c), low, cut }) : []), [g, row, cls, classes, low, cut]);
  const share = useMemo(() => {
    if (!cls) return null;
    let n = 0, weak = 0, poor = 0;
    for (const c of cls) { if (c) n++; if (c === 2) weak++; if (c === 3) poor++; }
    return n ? { weak: weak / n, poor: poor / n } : null;
  }, [cls]);
  const lowVs = useMemo(() => (row && low && inner ? versus(g, row.v!, inner.mask, low) : null), [g, row, low, inner]);
  const cutVs = useMemo(() => (row && cut && inner ? versus(g, row.v!, inner.mask, cut) : null), [g, row, cut, inner]);

  const floodM = ctx.flood?.mask ?? null, floodDate = ctx.flood?.date ?? '';
  const points = useMemo<CropPoint[]>(() => good.map((r) => {
    const v = floodM && inner ? versus(g, r.v!, inner.mask, floodM) : null;
    return { date: r.scene.date, id: r.scene.id, st: r.st!, on: v?.on ?? NaN, rest: v?.rest ?? NaN };
  }), [g, good, inner, floodM]);
  const rec = useMemo<Recovery | null>(() => (floodDate ? recovery(points.filter((p) => !Number.isNaN(p.on)) as RecoveryPoint[], floodDate) : null), [points, floodDate]);
  const floodOnly = useMemo(() => { // the whole field went under: nothing dry to compare with
    if (!floodM || !inner) return false;
    let n = 0, f = 0;
    for (let k = 0; k < floodM.length; k++) if (inner.mask[k]) { n++; f += floodM[k]; }
    return f > 0 && f > 0.9 * n;
  }, [floodM, inner]);

  return { range, setRange, rows, good, row, setPick, busy, reading, search, view, setView, cls, share, patches, lowVs, cutVs, points, rec, floodDate, floodOnly, trimmed: inner?.trimmed ?? false, values: row?.v ?? null };
}
export type CropState = ReturnType<typeof useCrop>;

const pct = (v: number) => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—');
const n2 = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : '—');
const day = (d: string) => dateText(new Date(`${d}T00:00:00Z`), { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayY = (d: string) => dateText(new Date(`${d}T00:00:00Z`), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Greenness through the season. One line for the field, or flooded ground against the rest once a flood picture is chosen. */
function SeasonChart({ pts, floodDate, pick, onPick }: { pts: CropPoint[]; floodDate: string; pick: string; onPick: (id: string) => void }) {
  const W = 260, H = 122, L = 22, R = 8, T = 8, B = 16;
  const [hover, setHover] = useState<number | null>(null);
  const split = pts.some((p) => !Number.isNaN(p.on));
  const t0 = pts[0].date, span = Math.max(1, daysBetween(t0, pts[pts.length - 1].date));
  const x = (d: string) => L + (daysBetween(t0, d) / span) * (W - L - R);
  const y = (v: number) => T + (1 - Math.max(0, Math.min(1, v))) * (H - T - B);
  const path = (f: (p: CropPoint) => number) => { const q = pts.filter((p) => !Number.isNaN(f(p))); return q.map((p, k) => `${k ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(f(p)).toFixed(1)}`).join(''); };
  const band = `M${pts.map((p) => `${x(p.date).toFixed(1)},${y(p.st.p90).toFixed(1)}`).join('L')}L${[...pts].reverse().map((p) => `${x(p.date).toFixed(1)},${y(p.st.p10).toFixed(1)}`).join('L')}Z`;
  const near = (e: React.PointerEvent<SVGSVGElement> | React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W;
    return pts.reduce((b, p, k) => (Math.abs(x(p.date) - px) < Math.abs(x(pts[b].date) - px) ? k : b), 0);
  };
  const at = pts[hover ?? Math.max(0, pts.findIndex((p) => p.id === pick))];
  return (
    <div className="ff-chart">
      {split && <div className="small muted cr-key"><i className="on" />{trx(' flooded ground {0} rest of the field', <i className="rest" />)}</div>}
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={tr('Field greenness on each clear date')} onPointerMove={(e) => setHover(near(e))} onPointerLeave={() => setHover(null)} onClick={(e) => onPick(pts[near(e)].id)}>
        {[0, 0.5, 1].map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="cr-grid" /><text x={L - 3} y={y(v) + 3} className="ff-lbl" textAnchor="end">{v}</text></g>)}
        {floodDate > t0 && floodDate <= pts[pts.length - 1].date && <g><line x1={x(floodDate)} x2={x(floodDate)} y1={T} y2={H - B} className="ff-ref" /><text x={x(floodDate) + 3} y={T + 7} className="ff-lbl">{tr('flood')}</text></g>}
        {!split && pts.length > 1 && <path d={band} className="cr-band" />}
        {split ? <><path d={path((p) => p.rest)} className="cr-line rest" /><path d={path((p) => p.on)} className="cr-line on" /></> : <path d={path((p) => p.st.median)} className="cr-line rest" />}
        {pts.map((p) => (split ? <g key={p.id}>{!Number.isNaN(p.rest) && <circle cx={x(p.date)} cy={y(p.rest)} r={2.5} className="cr-dot rest" />}{!Number.isNaN(p.on) && <circle cx={x(p.date)} cy={y(p.on)} r={2.5} className="cr-dot on" />}</g>
          : <circle key={p.id} cx={x(p.date)} cy={y(p.st.median)} r={2.5} className="cr-dot rest" />))}
        <line x1={x(at.date)} x2={x(at.date)} y1={T} y2={H - B} className="ff-cross" />
        <text x={L} y={H - 3} className="ff-lbl">{day(t0)}</text>
        {pts.length > 1 && <text x={W - R} y={H - 3} className="ff-lbl" textAnchor="end">{day(pts[pts.length - 1].date)}</text>}
      </svg>
      <div className="ff-tip small mono">{dayY(at.date)}: {split && !Number.isNaN(at.on) ? tr('flooded {0}, rest {1}', n2(at.on), n2(at.rest)) : tr('middle {0}, most of the field {1} to {2}', n2(at.st.median), n2(at.st.p10), n2(at.st.p90))}</div>
    </div>
  );
}

const REC_ICON: Record<Recovery['state'], string> = { back: '✓', early: '…', behind: '!', bare: '…' };
const REC_CLASS: Record<Recovery['state'], string> = { back: 'w-none', early: 'w-q2', behind: 'w-q5', bare: 'w-q2' };
function recoveryText(r: Recovery): string {
  if (r.state === 'back') return tr('Flooded ground is as green as the rest again: caught up by {0}, {1} days after the flood.', day(r.backOn), daysBetween(r.floodDate, r.backOn));
  if (r.state === 'bare') return tr('Too little crop standing on {0} to compare.', day(r.date));
  if (r.state === 'early') return tr('Too early to call: only {0} days after the flood. Look again after {1} days.', r.days, WAIT_DAYS);
  return tr('Flooded ground is still behind {0} days later: {1} as green as the rest.', r.days, pct(r.ratio));
}

export function CropPanel({ cr, U, onGo, onCsv, onFloodTab }: { cr: CropState; U: Units; onGo: (p: Pt) => void; onCsv: () => void; onFloodTab: () => void }) {
  const [all, setAll] = useState(false);
  const hidden = cr.rows.filter((r) => r.state === 'ok' && !cleared(r)).length, bad = cr.rows.filter((r) => r.state === 'err').length;
  // greenest date before the one on the map: after it, a big fall is ripening, harvest or damage
  const peak = cr.row ? cr.points.filter((p) => p.date < cr.row!.scene.date).reduce<CropPoint | null>((b, p) => (!b || p.st.median > b.st.median ? p : b), null) : null;
  const past = !!peak && peak.st.median >= MIN_CROP && cr.row!.st!.median < RIPE * peak.st.median;
  const gap = (v: { on: number; rest: number }) => (v.on < 0.93 * v.rest ? tr('weaker than the rest ({0} against {1})', n2(v.on), n2(v.rest)) : v.on > 1.07 * v.rest ? tr('greener than the rest ({0} against {1})', n2(v.on), n2(v.rest)) : tr('about the same as the rest ({0} against {1})', n2(v.on), n2(v.rest)));
  return (
    <div className="tabbody flood">
      <p className="small muted">{tr('How green the crop is, from the free Sentinel-2 satellite, every 5 days or so at 10 m. Shows where to walk, not what is wrong.')}</p>
      <div className="row-sb small flood-dates">
        <input type="date" aria-label={tr('crop from')} value={cr.range[0]} onChange={(e) => cr.setRange([e.target.value, cr.range[1]])} />
        <span>{tr('to')}</span>
        <input type="date" aria-label={tr('crop to')} value={cr.range[1]} onChange={(e) => cr.setRange([cr.range[0], e.target.value])} />
        <button className="blue" onClick={cr.search}>{tr('Find')}</button>
      </div>
      {cr.busy && <p className="small muted">{cr.busy}</p>}
      {!cr.rows.length && !cr.busy && <p className="small muted">{tr('Find pictures to see the crop map. Use dates while the crop is standing.')}</p>}

      {cr.points.length > 0 && cr.row && (<>
        <div className="flood-step"><b>{tr('Season')}</b><button className="info" title={tr('Greenness (NDVI) on every date the satellite saw at least half the field. Bare soil is about 0.1 to 0.2, a dense crop 0.8 and up. It falls again as the crop ripens. Tap a date to put it on the map.')}>i</button></div>
        <SeasonChart pts={cr.points} floodDate={cr.floodDate} pick={cr.row.scene.id} onPick={cr.setPick} />
        {!cr.reading && (hidden > 0 || bad > 0) && <p className="small muted">{hidden > 0 ? tr('{0} cloudy picture{1} left out.', hidden, hidden > 1 ? 's' : '') : ''}{bad > 0 ? tr(' {0} could not be read.', bad) : ''}</p>}

        <div className="flood-step"><b>{tr('On the map')}</b>
          <select aria-label={tr('Crop picture')} value={cr.row.scene.id} onChange={(e) => cr.setPick(e.target.value)}>{[...cr.good].reverse().map((r) => <option key={r.scene.id} value={r.scene.id}>{dayY(r.scene.date)}{r.st!.clear < 0.95 ? tr(', {0} seen', pct(r.st!.clear)) : ''}</option>)}</select></div>
        <div className="seg small"><button className={cr.view === 'weak' ? 'on' : ''} aria-pressed={cr.view === 'weak'} onClick={() => cr.setView('weak')}>{tr('Weak patches')}</button><button className={cr.view === 'green' ? 'on' : ''} aria-pressed={cr.view === 'green'} onClick={() => cr.setView('green')}>{tr('Greenness')}</button></div>

        <div className="flood-stats">
          <div className="row-sb"><span>{tr('Greenness (middle)')}</span><b className="mono">{n2(cr.row.st!.median)}</b></div>
          {past && <p className="small warn-text">{trx('Down from {0} on {1}. If the crop is ripening or cut, {2} to judge patches.', n2(peak!.st.median), day(peak!.date), <button className="link" onClick={() => cr.setPick(peak!.id)}>{tr('use {0}', day(peak!.date))}</button>)}</p>}
          {!cr.cls && <p className="small muted">{tr('The field is mostly bare or just sown on this date (even its best part is under {0}), so weak patches are not marked. Pick a date with a crop standing.', MIN_CROP)}</p>}
          {cr.share && (<>
            <div className="row-sb small"><span>{tr('Weak')}</span><span className="mono">{pct(cr.share.weak)}</span></div>
            <div className="row-sb small"><span>{tr('Very weak')}</span><span className="mono">{pct(cr.share.poor)}</span></div>
          </>)}
          {cr.lowVs && <p className="small">{tr('Low spots: {0}.', gap(cr.lowVs))}</p>}
          {cr.cutVs && <p className="small">{tr('Ground your plan cuts: {0}.', gap(cr.cutVs))}</p>}

          {cr.patches.length > 0 && (<>
            <div className="flood-step"><b>{tr('Patches to walk')}</b><button className="info" title={tr('Weak = under 80% as green as the field\'s own best quarter on that day, very weak = under 60%. \'Weak on 4 of 5\' counts the clear dates: a patch weak every time points to the ground, a new one to pests, disease or water.')}>i</button></div>
            {cr.patches.slice(0, all ? 30 : 5).map((p, k) => (
              <button key={k} className="cr-patch" title={tr('Show on the map')} onClick={() => onGo(p.at)}>
                <b className="mono">{U.area(p.area)} {U.areaUnit}</b>
                <span className="small">{n2(p.median)}{p.seenOn > 1 ? tr(' · weak on {0} of {1} dates', p.weakOn, p.seenOn) : ''}{p.low >= 0.4 ? tr(' · low spot') : ''}{p.cut >= 0.6 ? tr(' · planned cut') : ''}</span>
              </button>
            ))}
            {cr.patches.length > 5 && <button className="link" onClick={() => setAll(!all)}>{all ? tr('Show fewer') : tr('Show {0} more', Math.min(30, cr.patches.length) - 5)}</button>}
            <button onClick={onCsv}>{tr('Export patches (CSV)')}</button>
          </>)}
          {cr.cls && !cr.patches.length && <p className="small">{tr('No weak patches big enough to mark.')}</p>}
        </div>

        <div className="flood-step"><b>{tr('After a flood')}</b><button className="info" title={tr('Compares the ground that was under water with the rest of the field. A drowned crop and one that will recover look the same at first, so nothing is called damage before {0} days.', WAIT_DAYS)}>i</button></div>
        {!cr.floodDate ? <p className="small muted">{trx('Pick a flood picture in the {0} to see if the flooded ground is coming back.', <button className="link" onClick={onFloodTab}>{tr('Flood tab')}</button>)}</p>
          : cr.floodOnly ? <p className="small muted">{tr('Nearly the whole field was under water on {0}, so there is no dry part to compare with. Follow the season line instead.', day(cr.floodDate))}</p>
            : cr.rec ? <><div className={`ff-warn ${REC_CLASS[cr.rec.state]}`} role="status"><b aria-hidden>{REC_ICON[cr.rec.state]}</b> <span>{recoveryText(cr.rec)}</span></div><p className="small muted">{tr('Greenness cannot tell a crop that recovered from one that was sown again, or from weeds.')}</p></>
              : <p className="small muted">{tr('No clear picture after {0} in these dates shows enough of both flooded and dry ground.', day(cr.floodDate))}</p>}

        <p className="small muted">{cr.trimmed ? tr('The outer 10 m is left out, because edge pixels mix in roads and neighbours. ') : ''}{tr('Thin haze, weeds and different sowing dates also change greenness, so check on foot.')}</p>
      </>)}
    </div>
  );
}
