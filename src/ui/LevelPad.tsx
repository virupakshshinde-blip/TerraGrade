// Level survey pad: type auto level, dumpy level or laser staff readings point by point on a phone and get the field's ground surface.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Pt } from '../core/grid';
import { polygonArea } from '../core/grid';
import type { Units } from '../core/units';
import { bearing, compass } from '../core/fieldMode';
import {
  BM, dropLevelJob, isTurn, LevelJob, levelPoints, listLevelJobs, measured, parseReading, putLevelJob, Reading, ReadingKind, reduceBook, skipPoint, suspects, undoStep,
} from '../core/levelSurvey';
import { tr } from '../core/i18n';
import { trx } from './trx';
import { askPersistentStorage } from '../core/offline';

const COLOR = { next: '#f2a93b', done: '#2f9e44', odd: '#c23a22', skipped: '#5d6b72', todo: '#ffffff' };

export function useLevelPad() {
  const [on, setOn] = useState(false);
  const [job, setJob] = useState<LevelJob | null>(null);
  const [jobs, setJobs] = useState<LevelJob[]>(() => listLevelJobs());
  const [pick, setPick] = useState(''); // point chosen by hand; '' = next in walking order
  const [err, setErr] = useState('');

  const change = (j: LevelJob) => {
    const next = { ...j, updatedAt: new Date().toISOString() };
    setJob(next);
    try { putLevelJob(next); setErr(''); } catch { setErr(tr('This browser is not saving the readings. Save the CSV before you close the page.')); }
    setJobs((l) => [next, ...l.filter((q) => q.id !== next.id)]);
  };
  const remove = (id: string) => { try { dropLevelJob(id); } catch { /* storage blocked: nothing was kept */ } setJobs((l) => l.filter((q) => q.id !== id)); if (job?.id === id) setJob(null); };

  const grid = useMemo(() => { try { return { pts: job ? levelPoints(job.boundary, job.spacing) : [], err: '' }; } catch (e) { return { pts: [], err: (e as Error).message }; } }, [job?.id, job?.spacing, job?.boundary]);
  const red = useMemo(() => (job ? reduceBook(job.book, job.bm) : null), [job]);
  const got = useMemo(() => (red ? measured(grid.pts, red.heights) : []), [grid, red]);
  const odd = useMemo(() => suspects(got), [got]);
  // next = the first point after the last one read or skipped, in walking order, that still needs a reading; then any left behind
  const next = useMemo(() => {
    if (!job || !red) return null;
    const open = (id: string) => !red.heights.has(id) && !job.skipped.includes(id);
    if (pick) return grid.pts.find((p) => p.id === pick) ?? null;
    const last = [...job.book].reverse().find((q) => q.at !== BM && !isTurn(q.at))?.at;
    const from = last ? grid.pts.findIndex((p) => p.id === last) + 1 : 0;
    return [...grid.pts.slice(from), ...grid.pts.slice(0, from)].find((p) => open(p.id)) ?? null;
  }, [job, red, grid, pick]);
  const mapPts = useMemo(() => {
    if (!on || !job || !red) return [];
    const oddIds = new Set(odd.map((o) => o.id));
    return grid.pts.map((p) => {
      const z = red.heights.get(p.id), isNext = p.id === next?.id;
      const state = isNext ? 'next' : oddIds.has(p.id) ? 'odd' : z != null ? 'done' : job.skipped.includes(p.id) ? 'skipped' : 'todo';
      return { pt: [p.x, p.y] as Pt, color: COLOR[state], label: `${p.id}${z != null ? `: ${z.toFixed(3)} m` : state === 'skipped' ? tr(': skipped') : ''}`, tag: isNext ? p.id : undefined, id: p.id };
    });
  }, [on, job, red, grid, next, odd]);
  return { on, setOn, job, setJob, jobs, change, remove, pick, setPick, err: err || grid.err, pts: grid.pts, red, got, odd, next, mapPts };
}
export type LevelPadState = ReturnType<typeof useLevelPad>;

export function LevelPad({ lp, boundary, zone, U, gps, gpsNote, defaultName, onOpenJob, onSurface, onCsv, onClose }: {
  lp: LevelPadState; boundary: Pt[]; zone: number; U: Units; defaultName: string;
  /** where the phone is, in the job's UTM zone */
  gps: { x: number; y: number; acc: number } | null; gpsNote: string;
  onOpenJob: (j: LevelJob) => void; onSurface: () => void; onCsv: () => void; onClose: () => void;
}) {

  const feet = !!lp.job?.feet, unit = feet ? 'ft' : 'm'; // the staff's own unit, whatever the app shows
  const show = (m: number) => (feet ? (m / 0.3048).toFixed(2) : m.toFixed(3));
  const { job, red, next } = lp;
  const [text, setText] = useState('');
  const [bad, setBad] = useState('');
  const [turning, setTurning] = useState(false);
  const [checking, setChecking] = useState(false);
  const [restart, setRestart] = useState(false); // the level moved without a last reading: begin again on the benchmark
  const box = useRef<HTMLInputElement>(null);
  const at = restart ? BM : red?.need ?? (checking ? BM : turning ? `TP${job!.book.filter((q) => q.kind === 'FS' && isTurn(q.at)).length + 1}` : next?.id ?? '');
  useEffect(() => { setText(''); setBad(''); box.current?.focus({ preventScroll: true }); }, [at, restart, job?.id]);
  useEffect(() => { setTurning(false); setChecking(false); setRestart(false); }, [job?.id]);

  if (!job || !red) return <Setup lp={lp} boundary={boundary} zone={zone} U={U} name={defaultName} onOpenJob={onOpenJob} onClose={onClose} />;

  const kind: ReadingKind = red.need || restart ? 'BS' : turning ? 'FS' : 'IS';
  const enter = () => {
    const r = parseReading(text, feet);
    if (r == null) { setBad(feet ? tr('Type the reading in feet, such as 4.68.') : tr('Type the reading in metres (1.425) or millimetres (1425).')); return; }
    if (!at) return;
    const q: Reading = { at, kind, r };
    lp.change({ ...job, book: [...job.book, q], skipped: job.skipped.filter((s) => s !== at) });
    setRestart(false);
    if (kind === 'BS') setTurning(false); else { setTurning(false); if (checking) setChecking(false); else if (!turning) lp.setPick(''); }
    setText(''); setBad('');
    navigator.vibrate?.(30);
  };
  const undo = () => { lp.change(undoStep(job)); setTurning(false); setRestart(false); setChecking(false); lp.setPick(''); setText(''); };
  const last = red.rows[red.rows.length - 1];
  const left = lp.pts.filter((p) => !red.heights.has(p.id) && !job.skipped.includes(p.id)).length;
  const target = !red.need && !restart && !turning && !checking ? next : null;
  const prev = target ? lp.got.find((p) => p.id === [...job.book].reverse().find((q) => q.at !== BM && !isTurn(q.at))?.at) : undefined;
  const d = gps && target ? Math.hypot(target.x - gps.x, target.y - gps.y) : NaN;
  const close = red.misclosure != null && Math.abs(red.misclosure) <= red.allow;

  const ask = red.need === BM || restart ? tr('Set up the level. Staff on the benchmark, read it.')
    : red.need ? tr('Level moved? Staff still on {0}, read it again from the new spot.', red.need)
      : checking ? tr('Staff back on the benchmark, read it.')
        : turning ? tr('Put the staff on a firm spot both positions can see. Call it {0} and read it before you move the level.', at)
          : target ? <>{trx('Staff on {0}', <b>{target.id}</b>)}{prev && Math.abs(prev.row - target.row) <= 1 ? (prev.row === target.row ? tr(', {0} along from {1}', U.dist(Math.hypot(target.x - prev.x, target.y - prev.y)), prev.id) : tr(', next row, {0} from {1}', U.dist(Math.hypot(target.x - prev.x, target.y - prev.y)), prev.id)) : ''}</> : tr('Every point is read. Check the benchmark, then use the surface.');

  return (
    <div className="stakeout level-pad" aria-label={tr('Level survey')}>
      <div className="lp-head"><b>{job.name}</b><span className="muted small">{tr('{0} of {1} points{2} · position {3}', lp.got.length, lp.pts.length, job.skipped.length ? tr(' · {0} skipped', job.skipped.length) : '', Math.max(1, red.setups))}</span></div>
      <p className="lp-ask" role="status" aria-live="polite">{ask}</p>
      {at && (
        <form className="lp-form" onSubmit={(e) => { e.preventDefault(); enter(); }}>
          <label className="sr" htmlFor="lp-read">{tr('Staff reading at {0}, {1}', at, unit)}</label>
          <input id="lp-read" ref={box} inputMode="decimal" autoComplete="off" value={text} placeholder={feet ? '4.68' : '1.425'} onChange={(e) => { setText(e.target.value); setBad(''); }} />
          <span>{unit}</span>
          <button className="primary" type="submit">{tr('Save')}</button>
        </form>
      )}
      {(restart || turning || (red.need && red.need !== BM)) && (
        <p className="small"><button className="link" onClick={() => { setTurning(false); setRestart(!restart); }}>{restart ? tr('Cancel') : tr('Level already moved or knocked? Start again from the benchmark')}</button></p>
      )}
      {bad && <p className="small warn-text">{bad}</p>}
      {lp.err && <p className="small warn-text">{lp.err}</p>}
      {last && <p className="small muted">{tr('Last: {0} read {1} {2}', last.at === BM ? tr('benchmark') : last.at, show(last.r), unit)}{last.kind !== 'BS' ? <>{tr(', height {0} {1}', show(last.rl), unit)}</> : null}</p>}
      {target && (gps ? <p className="small muted">{tr('GPS: {0} is about {1} {2} (±{3}). Tape the distances; use GPS only to find the area.', target.id, U.dist(d), tr(compass(bearing(gps.x, gps.y, target.x, target.y))), U.dist(gps.acc))}</p> : gpsNote ? <p className="small muted">{gpsNote}</p> : null)}
      {red.misclosure != null && (
        <p className={`small ${close ? '' : 'warn-text'}`}>{tr('Benchmark check: {0} {1} {2}{3}.{4}', show(Math.abs(red.misclosure)), unit, red.misclosure >= 0 ? tr('high') : tr('low'), close ? tr(', good') : tr(', more than the usual {0} {1}', show(red.allow), unit), red.adjusted ? tr(' Shared out over the moves.') : close ? '' : tr(' Heights are not corrected. The level may have been knocked, or a reading is wrong: read a few points again.'))}</p>
      )}
      {lp.odd.length > 0 && <p className="small warn-text">{tr('Read again, these stand out from their neighbours: ')}{lp.odd.slice(0, 6).map((o, k) => <span key={o.id}>{k ? ', ' : ''}<button className="link" onClick={() => { setTurning(false); setChecking(false); lp.setPick(o.id); }}>{o.id}</button></span>)}</p>}
      <div className="lp-btns">
        <button disabled={!job.book.length} onClick={undo}>{tr('Undo')}</button>
        <button disabled={!target} onClick={() => { lp.change(skipPoint(job, target!.id)); lp.setPick(''); }}>{tr('Skip')}</button>
        <button className={turning ? 'on' : ''} disabled={red.hi == null || checking || restart} onClick={() => setTurning(!turning)}>{tr('Move level')}</button>
        <button className={checking ? 'on' : ''} disabled={red.hi == null || turning || restart || !red.heights.size} onClick={() => setChecking(!checking)}>{tr('Check benchmark')}</button>
      </div>
      <div className="lp-btns">
        <button className={left ? '' : 'primary'} disabled={lp.got.length < 4} onClick={onSurface}>{tr('Use as ground')}{left ? tr(' ({0} left)', left) : ''}</button>
        <button disabled={!lp.got.length} onClick={onCsv}>{tr('Save CSV')}</button>
        <button onClick={() => { lp.setJob(null); lp.setPick(''); }}>{tr('Surveys')}</button>
        <button onClick={onClose}>{tr('Close')}</button>
      </div>
      {red.setups > 1 && red.sinceCheck > 0 && <p className="small muted">{tr('The level has moved since the last check. Finish on the benchmark to catch mistakes.')}</p>}
    </div>
  );
}

function Setup({ lp, boundary, zone, U, name, onOpenJob, onClose }: { lp: LevelPadState; boundary: Pt[]; zone: number; U: Units; name: string; onOpenJob: (j: LevelJob) => void; onClose: () => void }) {
  const us = U.sys === 'us';
  const [feet, setFeet] = useState(us);
  const [title, setTitle] = useState(name);
  const choices = us ? [25, 50, 100].map((f) => f * 0.3048) : [5, 10, 15, 20, 30];
  // about 25 to 60 points: enough to see a small field's shape without a day's walking
  const ideal = Math.sqrt(polygonArea(boundary) / 40);
  const [spacing, setSpacing] = useState(() => choices.reduce((b, v) => (Math.abs(v - ideal) < Math.abs(b - ideal) ? v : b), choices[0]));
  const [bm, setBm] = useState('100');
  const [del, setDel] = useState('');
  const ok = boundary.length >= 3;
  const n = useMemo(() => { if (!ok) return 0; try { return levelPoints(boundary, spacing).length; } catch { return -1; } }, [boundary, spacing, ok]);
  const bmV = parseFloat(bm) * (feet ? 0.3048 : 1);
  return (
    <div className="stakeout level-pad" aria-label={tr('Level survey')}>
      <div className="lp-head"><b>{tr('Level survey')}</b><button className="icon" aria-label={tr('Close level survey')} onClick={onClose}>×</button></div>
      <p className="small">{tr('Measure the field with an auto level, dumpy level or rotating laser and a staff. Type each reading here and TerraGrade works out the heights and the cut and fill. Works with no signal once this page is open.')}</p>
      {ok ? (
        <>
          <label className="lp-row">{tr('Name')}<input type="text" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="lp-row">{tr('Point every')}<select value={spacing} onChange={(e) => setSpacing(+e.target.value)}>{choices.map((v) => <option key={v} value={v}>{U.dist(v)}</option>)}</select></label>
          <div className="lp-row lp-staff"><span>{tr('Staff marked in')}</span><div className="seg small"><button className={feet ? '' : 'on'} aria-pressed={!feet} onClick={() => setFeet(false)}>{tr('Metres')}</button><button className={feet ? 'on' : ''} aria-pressed={feet} onClick={() => setFeet(true)}>{tr('Feet')}</button></div></div>
          <label className="lp-row">{tr('Benchmark height, {0}', feet ? 'ft' : 'm')}<input type="number" step="any" value={bm} onChange={(e) => setBm(e.target.value)} /></label>
          <p className="small muted">{tr('{0} The benchmark is a fixed spot that will not move, such as a pump base or a nail in a tree. Leave its height at 100 if you do not know it.', n < 0 ? tr('Too many points: pick a wider spacing.') : tr('{0} points in rows along the longest side.', n))}</p>
          <button className="primary" disabled={n < 4 || !Number.isFinite(bmV)} onClick={() => { void askPersistentStorage(); lp.setPick(''); lp.change({ v: 1, id: `${Date.now()}`, name: title.trim() || tr('Level survey'), zone, boundary, spacing, bm: bmV, feet, book: [], skipped: [], updatedAt: '' }); }}>{tr('Start survey')}</button>
          {n >= 0 && n < 4 && <p className="small warn-text">{tr('That spacing gives fewer than 4 points: pick a closer one.')}</p>}
        </>
      ) : <p className="small warn-text">{tr('Draw or open a field first, then start a survey.')}</p>}
      {lp.jobs.length > 0 && <div className="lp-jobs"><span className="muted small">{tr('Saved on this phone')}</span>
        {lp.jobs.map((j) => <div key={j.id} className="row-sb"><button className="link" onClick={() => onOpenJob(j)}>{j.name}</button><span className="muted small">{new Date(j.updatedAt).toLocaleDateString()}</span>
          <button className="link danger" onClick={() => { if (del === j.id) { lp.remove(j.id); setDel(''); } else setDel(j.id); }}>{del === j.id ? tr('Tap again to delete') : tr('Delete')}</button></div>)}</div>}
      {lp.err && <p className="small warn-text">{lp.err}</p>}
    </div>
  );
}
