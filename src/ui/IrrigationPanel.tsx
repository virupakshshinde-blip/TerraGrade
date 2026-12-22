// Irrigation tab: when this field needs water next, from its crop, soil, waterings and the weather.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ACRE, type Units } from '../core/units';
import {
  CROPS, dayAdd, dayGap, DayState, emptyPlan, fetchWeather, loadPlan, METHODS, outlook, Outlook, PADDY_FILL, savePlan, seasonDays, SOIL_MM, STOP_DAYS, WaterPlan, Weather,
} from '../core/irrigation';

export function useIrrigation(centre: [number, number] | null, inside: (lon: number, lat: number) => boolean, fieldKey: string, shown: boolean) {
  const [plan, setPlanState] = useState<WaterPlan>(emptyPlan);
  const [weather, setWeather] = useState<Weather | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = useRef(0);
  const lon = centre?.[0] ?? NaN, lat = centre?.[1] ?? NaN;
  const place = Number.isFinite(lat) ? `${fieldKey} ${lat.toFixed(5)} ${lon.toFixed(5)}` : '';

  // each field has its own crop and waterings
  useEffect(() => { run.current++; setWeather(null); setBusy(false); setErr(''); setPlanState((place && loadPlan(lat, lon, inside)) || emptyPlan()); }, [place]);

  async function load() {
    if (!place) return;
    const id = ++run.current;
    setBusy(true); setErr('');
    try {
      const w = await fetchWeather(lat, lon);
      if (id === run.current) setWeather(w);
    } catch (e) { if (id === run.current) setErr((e as Error).message); } finally { if (id === run.current) setBusy(false); }
  }
  const ready = !!plan.sown && !!plan.soil;
  useEffect(() => { if (shown && ready && !weather && !busy && !err) void load(); }, [shown, ready, weather, busy, err, place]);

  function setPlan(p: Partial<WaterPlan>) {
    const next = { ...plan, ...p };
    setPlanState(next);
    if (place) try { savePlan(lat, lon, next); } catch { /* storage full or blocked: still works until the page closes */ }
  }
  const out = useMemo(() => (weather ? outlook(weather, plan) : null), [weather, plan]);
  return { plan, setPlan, weather, busy, err, load, out };
}
export type IrrigationState = ReturnType<typeof useIrrigation>;

const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const short = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Water left before the crop goes thirsty (paddy: standing water), from the last month to the end of the forecast. */
function WaterChart({ out, paddy, depth }: { out: Outlook; paddy: boolean; depth: (mm: number) => string }) {
  const W = 260, H = 118, L = 4, R = 6, T = 8, B = 16;
  const [hover, setHover] = useState<number | null>(null);
  const days = out.days.slice(Math.max(0, out.today - 30)), now = Math.min(out.today, 30), n = days.length;
  const hi = Math.max(...days.map((d) => Math.max(d.left, d.full)), 1), lo = Math.min(0, ...days.map((d) => d.left)) - hi * 0.06;
  const x = (k: number) => L + (k / Math.max(1, n - 1)) * (W - L - R), y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = (a: number, b: number) => days.slice(a, b + 1).map((d, k) => `${k ? 'L' : 'M'}${x(a + k).toFixed(1)},${y(d.left).toFixed(1)}`).join('');
  const at = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1)))));
  };
  const tip = (d: DayState) => `${short(d.date)}: ${d.left > 0 ? `${depth(d.left)} ${paddy ? 'standing' : 'left'}` : paddy ? 'no standing water' : 'thirsty'}, used ${depth(d.use)}${d.rain >= 0.5 ? `, rain ${depth(d.rain)}` : ''}${d.watered ? ', watered' : ''}`;
  return (
    <div className="ff-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={paddy ? 'Standing water, last month and forecast' : 'Water left for the crop, last month and forecast'} onPointerDown={at} onPointerMove={at} onPointerLeave={() => setHover(null)}>
        <rect x={x(now)} y={T} width={x(n - 1) - x(now)} height={H - T - B} className="ff-future" />
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="ff-ref" />
        <text x={W - R} y={y(0) - 3} className="ff-lbl" textAnchor="end">{paddy ? 'soil surface' : 'crop goes thirsty'}</text>
        <path d={line(0, now)} className="ff-line" />
        <path d={line(now, n - 1)} className="ff-line ir-ahead" />
        {days.map((d, k) => d.watered && <circle key={d.date} cx={x(k)} cy={y(d.left)} r={4} className="ff-dot" />)}
        {now > 6 && <text x={L} y={H - 3} className="ff-lbl">{short(days[0].date)}</text>}
        <text x={x(now)} y={H - 3} className="ff-lbl" textAnchor={now > 3 ? 'middle' : 'start'}>today</text>
        <text x={W - R} y={H - 3} className="ff-lbl" textAnchor="end">{short(days[n - 1].date)}</text>
        {hover !== null && hover < n && <g><line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="ff-cross" /><circle cx={x(hover)} cy={y(days[hover].left)} r={4} className="ff-dot" /></g>}
      </svg>
      <div className="ff-tip small mono">{hover !== null && hover < n ? tip(days[hover]) : `${paddy ? 'Standing water' : 'Water left for the crop'}. Dots: waterings. Dashed: forecast.`}</div>
    </div>
  );
}

function headline(o: Outlook): { cls: string; icon: string; text: string } {
  const a = o.advice;
  if (a.state === 'early') return { cls: 'w-none', icon: '…', text: 'Not sown yet' };
  if (a.state === 'over') return { cls: 'w-none', icon: '✓', text: 'Past the harvest date' };
  if (a.state === 'stop') return { cls: 'w-none', icon: '✓', text: `No more water: harvest is near (${short(a.harvest)})` };
  if (a.state === 'none') return { cls: 'w-none', icon: '✓', text: `No water needed before ${short(a.until)}` };
  if (a.days === 0) return { cls: 'w-q5', icon: '!', text: 'Water now' };
  if (a.days === 1) return { cls: 'w-q2', icon: '!', text: 'Water tomorrow' };
  return { cls: a.days <= 3 ? 'w-q2' : 'w-none', icon: a.days <= 3 ? '!' : '✓', text: `Water in about ${a.days} days (${day(a.date)})` };
}

export function IrrigationPanel({ ir, U, area, soilGuess, soilBusy, onSoil }: { ir: IrrigationState; U: Units; area: number; soilGuess: string; soilBusy: boolean; onSoil: () => Promise<string | null> }) {
  const { plan, setPlan, out, weather } = ir;
  const c = CROPS[plan.crop], paddy = !!c.paddy;
  const today = weather ? weather.time[weather.today] : new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const [when, setWhen] = useState(''), [amount, setAmount] = useState('');
  const us = U.sys === 'us', depth = (mm: number) => (us ? `${(mm / 25.4).toFixed(mm < 25.4 ? 2 : 1)} in` : `${Math.round(mm)} mm`);
  // water is counted in acre-inches in the US, not cubic yards
  const volume = (mm: number) => (us ? `${Math.round((mm / 25.4) * (area / ACRE)).toLocaleString('en-US')} acre-inches` : `${U.vol((mm / 1000) * area)} m³`);
  const eff = paddy ? 1 : METHODS[plan.method].eff; // paddy: water soaking away is already in its balance
  const a = out?.advice, h = out && headline(out);
  const log = [...plan.log].sort((p, q) => (p.date < q.date ? 1 : -1));
  const age = plan.sown ? dayGap(plan.sown, today) : NaN;
  const sinceSowing = plan.log.some((e) => e.date >= plan.sown);

  function add(date: string) {
    const v = parseFloat(amount), mm = v > 0 ? (us ? v * 25.4 : v) : null;
    setPlan({ log: [...plan.log.filter((e) => e.date !== date), { date, mm }] });
    setWhen(''); setAmount('');
  }

  return (
    <div className="tabbody flood ir">
      <p className="small muted">When this field needs water next, from its crop, its soil, and the rain and heat of past and coming days.</p>
      <div className="ir-form small">
        <label>Crop <select value={plan.crop} onChange={(e) => setPlan({ crop: e.target.value, season: seasonDays(CROPS[e.target.value]) })}>{Object.entries(CROPS).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</select></label>
        <label>{paddy ? 'Transplanted on' : 'Sown on'} <input type="date" value={plan.sown} onChange={(e) => setPlan({ sown: e.target.value })} /></label>
        <label>Days to harvest <input key={`${plan.crop}${plan.season}`} type="number" inputMode="numeric" min={30} max={730} defaultValue={plan.season} onBlur={(e) => { const v = Math.round(+e.target.value); if (v >= 30 && v <= 730) setPlan({ season: v }); else e.target.value = String(plan.season); }} /></label>
        <label>Soil <select value={plan.soil} onChange={(e) => setPlan({ soil: e.target.value })}><option value="">Choose…</option>{Object.keys(SOIL_MM).map((s) => <option key={s}>{s}</option>)}</select></label>
        {!plan.soil && (soilGuess
          ? <button onClick={() => setPlan({ soil: soilGuess })}>Use {soilGuess.toLowerCase()} (looked up for this field)</button>
          : <button disabled={soilBusy} onClick={async () => { const s = await onSoil(); if (s) setPlan({ soil: s }); }}>{soilBusy ? 'Looking up…' : 'Look up my soil'}</button>)}
        {!paddy && <label>How you water <select value={plan.method} onChange={(e) => setPlan({ method: e.target.value })}>{Object.entries(METHODS).map(([k, m]) => <option key={k} value={k}>{m.name}</option>)}</select></label>}
      </div>

      {(!plan.sown || !plan.soil) && <p className="small">Give the {paddy ? 'transplanting' : 'sowing'} date and the soil to see when to water.</p>}
      {ir.busy && <p className="small muted">Getting the weather…</p>}
      {ir.err && <p className="small warn-text">Could not get the weather: {ir.err}. <button className="link" onClick={ir.load}>Try again</button></p>}

      {out && a && h && (<>
        <div className={`ff-warn ${h.cls}`} role="status"><b aria-hidden>{h.icon}</b> <span>{h.text}</span></div>
        {a.state === 'water' && (<>
          {a.why === 'first' && <p className="small">Wheat needs its first watering 3 to 4 weeks after sowing, when the crown roots form. Keep it light.</p>}
          <p className="small">Put on about <b className="mono">{depth(a.need / eff)}</b>, or {volume(a.need / eff)} over the field{paddy ? `, for ${depth(PADDY_FILL)} of standing water` : ''}. {!paddy && <span className="muted">The crop needs {depth(a.need)}; {METHODS[plan.method].name.toLowerCase()} gets about {Math.round(eff * 100)}% of the water to the roots.</span>}</p>
          {a.days <= 2 && out.rainSoon >= Math.max(5, a.need / 2) && <p className="small"><b>{depth(out.rainSoon)} of rain is forecast in the next 3 days.</b> If the crop can wait, let it come first.</p>}
        </>)}
        {out.dryDate && <p className="small">This counts on the rain in the forecast. If it does not come, water by <b>{day(out.dryDate)}</b>.</p>}
        {a.state === 'stop' && <p className="small muted">The last watering is best given about {STOP_DAYS} days before harvest. Change the days to harvest if the crop is later.</p>}
        {(out.guess || (!sinceSowing && age > 10)) && a.state !== 'over' && a.state !== 'stop' && <p className="small warn-text">No {out.guess ? 'recent full ' : ''}watering is noted{out.guess ? '' : ' since sowing'}, so this may be wrong. Add your last one below.</p>}
        {out.days.length > 1 && <WaterChart out={out} paddy={paddy} depth={depth} />}
        {paddy && a.state !== 'early' && a.state !== 'over' && <p className="small muted">Keep water standing for the first 2 weeks. After that, water again 2 days after it has soaked in. Keep it under {depth(100)} deep.</p>}
      </>)}

      {plan.sown && age >= 0 && (<>
        <div className="flood-step"><b>Waterings</b><button className="info" title="Note each time you water. A full watering refills the soil as deep as the roots go. If you put on less, give the amount that went on." aria-label="About waterings">i</button></div>
        <button className="blue" disabled={plan.log.some((e) => e.date === today)} onClick={() => add(today)}>{plan.log.some((e) => e.date === today) ? '✓ Watered today' : 'I watered today'}</button>
        <div className="ir-add small">
          <input type="date" aria-label="Watering date" max={today} min={plan.sown} value={when} onChange={(e) => setWhen(e.target.value)} />
          <input type="number" inputMode="decimal" min={0} aria-label={`Amount in ${us ? 'inches' : 'mm'}, blank for a full watering`} placeholder={`full (${us ? 'in' : 'mm'})`} value={amount} onChange={(e) => setAmount(e.target.value)} />
          <button disabled={!when || when > today || when < plan.sown} onClick={() => add(when)}>Add</button>
        </div>
        {log.length > 0 && <ul className="ir-log small">{log.slice(0, 8).map((e) => <li key={e.date}><span>{day(e.date)}</span><span className="muted">{e.mm === null ? 'full' : depth(e.mm)}</span><button className="link" aria-label={`Remove watering on ${short(e.date)}`} onClick={() => setPlan({ log: plan.log.filter((q) => q.date !== e.date) })}>Remove</button></li>)}</ul>}
        {log.length > 8 && <p className="small muted">{log.length - 8} older not shown.</p>}
      </>)}

      {out && <p className="small muted">{c.fao === false ? `The growth stages for ${c.name.toLowerCase()} are our estimate. ` : ''}Method and crop figures: FAO 56{paddy || c.first ? ' and Punjab Agricultural University' : ''}. Weather: Open-Meteo, free for non-commercial use, updated for {short(today)}{weather && ` (up to ${short(dayAdd(today, weather.time.length - 1 - weather.today))})`}. Rain can differ field to field, and canal or groundwater seepage is not counted: dig a hand's depth and feel the soil before you water.</p>}
    </div>
  );
}
