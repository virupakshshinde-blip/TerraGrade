// Flood tab, part 4: what the coming days hold. River flow forecast (GloFAS) against the river's own
// 2-, 5- and 20-year floods, tied to the flood the satellite saw on this field, plus rain on the field.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  annualMaxima, chanceAbove, fetchEnsemble, fetchRain, fetchRiverForecast, fetchRiverHistory, flowOn, forecastPeak,
  hollowStorageMm, imdClass, RainForecast, returnLevels, ReturnLevels, RiverForecast, Warn, warnFor, WARN_TEXT, wettestSpell,
} from '../core/floodForecast';
import { dateText, tr } from '../core/i18n';
import { trx } from './trx';

export interface ForecastData {
  river: RiverForecast | null;
  levels: ReturnLevels | null;
  hist: { time: string[]; flow: number[] } | null;
  chance: { q2: number; q5: number; q20: number } | null;
  rain: RainForecast | null;
  errors: string[];
}

export function useForecast(centre: [number, number] | null, fieldKey: string) {
  const [data, setData] = useState<ForecastData | null>(null);
  const [busy, setBusy] = useState('');
  const run = useRef(0);
  useEffect(() => { run.current++; setData(null); setBusy(''); }, [fieldKey]);

  async function load() {
    if (!centre) return;
    const id = ++run.current;
    const [lon, lat] = centre;
    const out: ForecastData = { river: null, levels: null, hist: null, chance: null, rain: null, errors: [] };
    setBusy(tr('Getting the forecast…'));
    const rainP = fetchRain(lat, lon).then((r) => { out.rain = r; }, (e) => { out.errors.push(`${tr('rain forecast')}: ${(e as Error).message}`); });
    try {
      out.river = await fetchRiverForecast(lat, lon);
      if (id !== run.current) return;
      setBusy(tr('Reading 40 years of river history…'));
      const [hist, ens] = await Promise.allSettled([fetchRiverHistory(out.river.lat, out.river.lon), fetchEnsemble(out.river.lat, out.river.lon)]);
      if (hist.status === 'fulfilled') {
        out.hist = hist.value;
        try { out.levels = returnLevels(annualMaxima(hist.value.time, hist.value.flow).map((a) => a.peak)); } catch (e) { out.errors.push((e as Error).message); }
      } else out.errors.push(`${tr('river history')}: ${(hist.reason as Error).message}`);
      if (ens.status === 'fulfilled' && out.levels) {
        const m = ens.value.members;
        out.chance = { q2: chanceAbove(m, out.levels.q2), q5: chanceAbove(m, out.levels.q5), q20: chanceAbove(m, out.levels.q20) };
      }
    } catch (e) { out.errors.push(`${tr('river forecast')}: ${(e as Error).message}`); }
    await rainP;
    if (id !== run.current) return;
    setData(out); setBusy('');
  }
  return { data, busy, load };
}
export type ForecastState = ReturnType<typeof useForecast>;

const fmtQ = (q: number) => (!Number.isFinite(q) ? '—' : q >= 100 ? Math.round(q).toLocaleString('en-US') : q.toFixed(q >= 10 ? 0 : 1));
const day = (d: string) => dateText(new Date(`${d}T00:00:00Z`), { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayY = (d: string) => dateText(new Date(`${d}T00:00:00Z`), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const pct = (v: number) => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—');
const WARN_ICON: Record<Warn, string> = { none: '✓', q2: '!', q5: '!!', q20: '!!!' };

/** River flow: past 30 days, then the forecast median with the spread of the runs; dashed 2/5/20-year lines. */
function RiverChart({ fc, rl, refQ, refDate }: { fc: RiverForecast; rl: ReturnLevels | null; refQ: number; refDate: string }) {
  const W = 260, H = 120, L = 4, R = 40, T = 8, B = 16;
  const [hover, setHover] = useState<number | null>(null);
  const n = fc.time.length;
  const val = (k: number) => (fc.time[k] >= fc.today && !Number.isNaN(fc.median[k]) ? fc.median[k] : fc.flow[k]);
  const top = Math.max(...fc.time.map((_, k) => Math.max(val(k), Number.isNaN(fc.max[k]) ? 0 : fc.max[k])), rl ? rl.q5 * 1.08 : 0, Number.isFinite(refQ) ? refQ * 1.05 : 0, 1);
  const x = (k: number) => L + (k / Math.max(1, n - 1)) * (W - L - R);
  const y = (q: number) => T + (1 - q / top) * (H - T - B);
  const k0 = Math.max(0, fc.time.indexOf(fc.today));
  const line = fc.time.map((_, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(val(k)).toFixed(1)}`).join('');
  const band = fc.time.map((_, k) => k).filter((k) => k >= k0 && !Number.isNaN(fc.max[k]) && !Number.isNaN(fc.min[k]));
  const bandPath = band.length > 1 ? `M${band.map((k) => `${x(k).toFixed(1)},${y(fc.max[k]).toFixed(1)}`).join('L')}L${band.slice().reverse().map((k) => `${x(k).toFixed(1)},${y(fc.min[k]).toFixed(1)}`).join('L')}Z` : '';
  const refs: [label: string, q: number, hist?: boolean][] = [];
  if (rl) { refs.push([tr('{0}-yr', 2), rl.q2, true], [tr('{0}-yr', 5), rl.q5, true]); if (rl.q20 <= top) refs.push([tr('{0}-yr', 20), rl.q20, true]); }
  if (Number.isFinite(refQ)) refs.push([`${day(refDate)}`, refQ]);
  // label positions, pushed apart so close levels stay readable
  const lblY = refs.map(([, q]) => y(q)).map((v, k) => ({ v, k })).sort((a, b) => a.v - b.v);
  for (let i = 1; i < lblY.length; i++) lblY[i].v = Math.max(lblY[i].v, lblY[i - 1].v + 9);
  const labelAt = new Map(lblY.map((o) => [o.k, o.v]));
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1)))));
  };
  return (
    <div className="ff-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={tr('River flow, past 30 days and forecast')} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <rect x={x(k0)} y={T} width={x(n - 1) - x(k0)} height={H - T - B} className="ff-future" />
        {refs.map(([lbl, q, hist], k) => (
          <g key={lbl}><line x1={L} x2={W - R} y1={y(q)} y2={y(q)} className={hist ? 'ff-ref' : 'ff-ref own'} /><text x={W - R + 3} y={(labelAt.get(k) ?? y(q)) + 3} className="ff-lbl">{lbl}</text></g>
        ))}
        {bandPath && <path d={bandPath} className="ff-band" />}
        <path d={line} className="ff-line" />
        <text x={L} y={H - 3} className="ff-lbl">{day(fc.time[0])}</text>
        <text x={x(k0)} y={H - 3} className="ff-lbl" textAnchor="middle">{tr('today')}</text>
        <text x={W - R} y={H - 3} className="ff-lbl" textAnchor="end">{day(fc.time[n - 1])}</text>
        {hover !== null && (<g><line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="ff-cross" /><circle cx={x(hover)} cy={y(val(hover))} r={4} className="ff-dot" /></g>)}
      </svg>
      <div className="ff-tip small mono">{hover !== null
        ? `${dayY(fc.time[hover])}: ${fmtQ(val(hover))} m³/s${hover >= k0 && !Number.isNaN(fc.min[hover]) ? tr(' (runs {0}–{1})', fmtQ(fc.min[hover]), fmtQ(fc.max[hover])) : ''}`
        : tr('River flow, m³/s. Shaded: forecast range of the runs.')}</div>
    </div>
  );
}

export function ForecastSection({ ff, floodDate, pond, mask, canLoad }: {
  ff: ForecastState; floodDate: string | null; pond: Float32Array | null; mask: Uint8Array | null; canLoad: boolean;
}) {
  const d = ff.data;
  const peak = useMemo(() => (d?.river ? forecastPeak(d.river) : null), [d]);
  const warn: Warn | null = peak && d?.levels ? warnFor(peak.q, d.levels) : null;
  const refQ = d?.hist && floodDate ? flowOn(d.hist, floodDate) : NaN;
  const hollow = pond && mask ? hollowStorageMm(pond, mask) : NaN;
  const heavy = d?.rain ? d.rain.time.map((t, k) => ({ t, mm: d.rain!.mm[k], c: imdClass(d.rain!.mm[k]) })).filter((r) => r.c) : [];
  const wet3 = d?.rain ? wettestSpell(d.rain, 3) : null;
  const total = d?.rain ? d.rain.mm.reduce((a, b) => a + (Number.isNaN(b) ? 0 : b), 0) : NaN;
  return (
    <div className="ff">
      <div className="flood-step"><b>{tr('4. Coming days')}</b><button className="info" title={tr('River flow forecast from GloFAS (Copernicus), the global flood forecast, compared with this river\'s own 2-, 5- and 20-year floods worked out from its flow since 1984. Rain forecast from Open-Meteo. Both free.')}>i</button></div>
      <button className="blue" disabled={!canLoad || !!ff.busy} onClick={ff.load}>{ff.busy ? tr('Working…') : d ? tr('↻ Update forecast') : tr('Get flood forecast')}</button>
      {ff.busy && <p className="small muted">{ff.busy}</p>}
      {d && (<>
        {d.river && peak && (<>
          {warn && <div className={`ff-warn w-${warn}`} role="status"><b aria-hidden>{WARN_ICON[warn]}</b> <span>{tr(WARN_TEXT[warn])}</span></div>}
          <p className="small">{trx('River peak in the next {0} days: {1} on {2}{3}.', d.river.time.filter((t) => t >= d.river!.today).length, <b className="mono">{fmtQ(peak.q)} m³/s</b>, day(peak.date), Number.isFinite(peak.hi) ? tr(' (wettest run {0})', fmtQ(peak.hi)) : '')}</p>
          {d.levels && <p className="small muted">{tr('This river\'s floods: 2-year {0}, 5-year {1}, 20-year {2} m³/s ({3} years of record).', fmtQ(d.levels.q2), fmtQ(d.levels.q5), fmtQ(d.levels.q20), d.levels.years)}</p>}
          {d.chance && <p className="small">{trx('Chance of passing the 2-year flood: {0} · 5-year: {1} · 20-year: {2} {3}', <b>{pct(d.chance.q2)}</b>, <b>{pct(d.chance.q5)}</b>, <b>{pct(d.chance.q20)}</b>, <span className="muted">{tr('(share of the 50 forecast runs)')}</span>)}</p>}
          <RiverChart fc={d.river} rl={d.levels} refQ={refQ} refDate={floodDate ?? ''} />
          {floodDate && Number.isFinite(refQ) && (
            <p className={`small ${peak.q >= refQ ? 'warn-text' : ''}`}>
              {peak.q >= refQ
                ? tr('Expect flooding like {0}: the forecast peak is at or above the {1} m³/s the river carried then. The map above shows that flood.', dayY(floodDate), fmtQ(refQ))
                : tr('The forecast peak is {0}% of the {1} m³/s the river carried on {2}, when the map above was taken.', Math.round((peak.q / refQ) * 100), fmtQ(refQ), dayY(floodDate))}
            </p>
          )}
          {!floodDate && <p className="small muted">{tr('Pick a flood picture above to compare the forecast with a flood this field has had.')}</p>}
          <p className="small muted">{tr('River cell {0}, {1} (5 km grid, biggest river within about 5 km). Small streams and canals are not in the model.', d.river.lat.toFixed(2), d.river.lon.toFixed(2))}</p>
        </>)}
        {d.rain && (
          <div className="ff-rain">
            <p className="small">{trx('Rain on the field, next 16 days: {0}{1}.', <b className="mono">{Math.round(total)} mm</b>, wet3 && wet3.mm > 0 ? tr(', wettest 3 days {0} mm from {1}', Math.round(wet3.mm), day(wet3.start)) : '')}</p>
            {heavy.length > 0
              ? <ul className="small ff-heavy">{heavy.map((h) => <li key={h.t}><b aria-hidden>!</b> {tr('{0}: {1} mm, {2} rain (IMD)', day(h.t), Math.round(h.mm), tr(h.c))}</li>)}</ul>
              : <p className="small muted">{tr('No day reaches IMD heavy rain (64.5 mm).')}</p>}
            {Number.isFinite(hollow) && wet3 && <p className="small muted">{tr('The field\'s hollows hold about {0} mm of runoff (Drainage tab).', Math.round(hollow))}{wet3.mm > hollow ? ` ${tr('The wettest 3 days bring more than that, so expect standing water.')}` : ''}</p>}
          </div>
        )}
        {d.errors.length > 0 && <p className="small warn-text">{tr('Could not get: {0}.', d.errors.join('; '))}</p>}
        <p className="small muted">{tr('Forecasts: GloFAS (Copernicus Emergency Management Service) and weather models via Open-Meteo, free for non-commercial use. A guide, not an official warning: follow CWC and IMD alerts.')}</p>
      </>)}
    </div>
  );
}
