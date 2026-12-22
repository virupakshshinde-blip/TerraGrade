// Payback calculator, shown on the Cut / Fill and Tile tabs: the job's own cost against the extra crop and saved water.
import { useState } from 'react';
import {
  applyPreset, changeUnit, MAX_CROPS, moneyText, PAY_PRESETS, payback, payMissing, yearsText, YIELD_UNITS,
  type PayCrop, type PayPreset, type PaySettings, type Payback, type YieldUnit,
} from '../core/payback';

/** A number box that keeps what is being typed ("0." on the way to "0.5"); 0 shows as empty. */
function NumBox({ v, on, min = 0, max = 1e12, step, name }: { v: number; on: (v: number) => void; min?: number; max?: number; step: number | 'any'; name: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input type="number" inputMode="decimal" aria-label={name} min={min} max={max} step={step} placeholder="0" value={draft ?? (v === 0 ? '' : String(v))}
    onChange={(e) => { setDraft(e.target.value); on(Math.min(max, Math.max(min, +e.target.value || 0))); }} onBlur={() => setDraft(null)} />;
}

function CashChart({ p, money }: { p: Payback; money: (v: number) => string }) {
  const W = 260, H = 110, L = 4, R = 4, T = 10, B = 16, n = p.cash.length - 1;
  const [hover, setHover] = useState<number | null>(null);
  const top = Math.max(...p.cash, 0), low = Math.min(...p.cash, 0), span = top - low || 1;
  const x = (k: number) => L + (k / n) * (W - L - R), y = (v: number) => T + ((top - v) / span) * (H - T - B);
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.max(0, Math.min(n, Math.round(((((e.clientX - r.left) / r.width) * W - L) / (W - L - R)) * n))));
  };
  return (
    <div className="ff-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Money in hand by year, from the cost at the start" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHover(null)}>
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="ff-ref" />
        <path d={p.cash.map((v, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join('')} className="ff-line" />
        {p.years > 0 && p.years <= n && <circle cx={x(p.years)} cy={y(0)} r={4} className="ff-dot" />}
        <text x={L} y={H - 3} className="ff-lbl">start</text>
        <text x={W - R} y={H - 3} className="ff-lbl" textAnchor="end">year {n}</text>
        {hover !== null && <g><line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="ff-cross" /><circle cx={x(hover)} cy={y(p.cash[hover])} r={4} className="ff-dot" /></g>}
      </svg>
      <div className="ff-tip small">{hover === null ? 'Money in hand by year, no interest. Dashed: paid off.' : `${hover ? `End of year ${hover}` : 'Start'}: ${money(p.cash[hover])}`}</div>
    </div>
  );
}

export function PaybackPanel({ s, set, area, grading, tile, currency }: {
  s: PaySettings; set: (s: PaySettings) => void; area: number; currency: string;
  /** Cost from the plan, or null when there is none yet. */
  grading: number | null; tile: number | null;
}) {
  const p = payback(s, area, { grading: grading ?? 0, tile: tile ?? 0 }), missing = payMissing(s, p);
  const Y = YIELD_UNITS[s.yieldUnit], money = (v: number) => moneyText(v, currency);
  const upd = (o: Partial<PaySettings>) => set({ ...s, ...o });
  const updCrop = (k: number, o: Partial<PayCrop>) => upd({ crops: s.crops.map((c, i) => (i === k ? { ...c, ...o } : c)) });
  const num = (label: string, v: number, on: (v: number) => void, o: { max?: number; min?: number; step?: number; unit?: string; name?: string } = {}) => (
    <label className="pb-num"><span>{label}</span><NumBox v={v} on={on} min={o.min} max={o.max} step={o.step ?? 'any'} name={o.name ?? label} />{o.unit && <em>{o.unit}</em>}</label>
  );
  const half = payback({ ...s, crops: s.crops.map((c) => ({ ...c, gainPct: c.gainPct / 2 })) }, area, { grading: grading ?? 0, tile: tile ?? 0 });
  return (
    <div className="stack-v pb">
      <label className="pb-num"><span>Start from</span>
        <select aria-label="Start from" value="" onChange={(e) => e.target.value && set(applyPreset(s, e.target.value as PayPreset))}>
          <option value="">Choose an example…</option>
          {(Object.keys(PAY_PRESETS) as PayPreset[]).map((k) => <option key={k} value={k}>{PAY_PRESETS[k].label}</option>)}
        </select></label>
      <p className="small muted">An example fills in the gain and the water from published studies. The yield and price are yours to type.</p>

      <b className="small">What it costs</b>
      <label className="small"><input type="checkbox" checked={s.useGrading} disabled={grading === null} onChange={(e) => upd({ useGrading: e.target.checked })} /> Grading: {grading === null ? 'no design yet' : `${money(grading)} (haul rates, Cut / Fill tab)`}</label>
      <label className="small"><input type="checkbox" checked={s.useTile} disabled={tile === null} onChange={(e) => upd({ useTile: e.target.checked })} /> Tile: {tile === null ? 'open the Tile tab to price a layout' : `${money(tile)} (last layout on the Tile tab)`}</label>
      {num('Other, or a quote', s.otherCost, (v) => upd({ otherCost: v }), { unit: currency })}
      {num('Subsidy or cost share', s.helpPct, (v) => upd({ helpPct: v }), { max: 100, unit: '%' })}

      <div className="row-sb"><b className="small">What the field grows</b>
        <select aria-label="Yield unit" value={s.yieldUnit} onChange={(e) => set(changeUnit(s, e.target.value as YieldUnit))}>
          {(Object.keys(YIELD_UNITS) as YieldUnit[]).map((u) => <option key={u} value={u}>{u.replace('q/', 'quintal/')}</option>)}
        </select></div>
      {s.crops.map((c, k) => (
        <div key={k} className="pb-crop">
          <div className="row-sb"><input className="grow" aria-label={`Crop ${k + 1} name`} placeholder="Crop" maxLength={40} value={c.name} onChange={(e) => updCrop(k, { name: e.target.value })} />
            {s.crops.length > 1 && <button className="icon sq" title="Remove this crop" aria-label={`Remove crop ${k + 1}`} onClick={() => upd({ crops: s.crops.filter((_, i) => i !== k) })}>×</button>}</div>
          {num('Yield now', c.yieldNow, (v) => updCrop(k, { yieldNow: v }), { unit: `${Y.unit}/${Y.area}`, name: `Crop ${k + 1} yield now` })}
          {num('Extra yield', c.gainPct, (v) => updCrop(k, { gainPct: v }), { unit: '%', max: 1000, name: `Crop ${k + 1} extra yield` })}
          {num('Price', c.price, (v) => updCrop(k, { price: v }), { unit: `${currency}/${Y.unit}`, name: `Crop ${k + 1} price` })}
          {num('Field in this crop a year', c.share, (v) => updCrop(k, { share: v }), { unit: '%', max: 100, name: `Crop ${k + 1} share` })}
        </div>
      ))}
      {s.crops.length < MAX_CROPS && <button onClick={() => upd({ crops: [...s.crops, { name: '', yieldNow: 0, gainPct: 0, price: 0, share: 100 }] })}>+ Add a crop</button>}

      <b className="small">Water, upkeep and time</b>
      {num('Pumping saved a year', s.waterHours, (v) => upd({ waterHours: v }), { unit: `h/${Y.area}` })}
      {num('Cost of a pumping hour', s.waterCost, (v) => upd({ waterCost: v }), { unit: currency })}
      {num('Upkeep and extra costs a year', s.upkeep, (v) => upd({ upkeep: v }), { unit: `${currency}/${Y.area}` })}
      {num('Years to look at', s.years, (v) => upd({ years: Math.round(v) }), { min: 1, max: 50, step: 1 })}
      {num('Interest rate', s.rate, (v) => upd({ rate: v }), { max: 100, unit: '%' })}

      <hr />
      {missing ? <p className="small muted" role="status">{missing}</p> : (<>
        <div className="big-line" role="status">{p.yearly <= 0 ? <b>Does not pay back</b> : <><b className="mono">{yearsText(p.years)}</b> to pay back</>}</div>
        <table className="kv"><tbody>
          <tr><th>You pay</th><td className="mono">{money(p.cost)}</td></tr>
          {p.cropGain > 0 && <tr><th>Extra crop a year</th><td className="mono">{money(p.cropGain)}</td></tr>}
          {p.water > 0 && <tr><th>Pumping saved a year</th><td className="mono">{money(p.water)}</td></tr>}
          {p.upkeep > 0 && <tr><th>Upkeep a year</th><td className="mono">{money(-p.upkeep)}</td></tr>}
          <tr><th>Left each year</th><td className="mono">{money(p.yearly)} ({p.returnPct.toFixed(0)}% of cost)</td></tr>
          <tr><th>With {s.rate}% interest</th><td className="mono">{Number.isFinite(p.yearsWithInterest) ? yearsText(p.yearsWithInterest) : `over ${s.years} years`}</td></tr>
          <tr><th>Net gain in {s.years} years, today's money</th><td className="mono">{money(p.npv)}</td></tr>
        </tbody></table>
        {p.yearly > 0 && <CashChart p={p} money={money} />}
        {p.cropGain > 0 && (<>
          <p className="small">{p.breakEven <= 0 ? 'The saved pumping alone pays for it.'
            : p.breakEven <= 1 ? <>It still breaks even over {s.years} years if you get only <b>{Math.ceil(p.breakEven * 100)}%</b> of the extra yield you typed.</>
              : <>To break even over {s.years} years you would need <b>{p.breakEven.toFixed(1)} times</b> the extra yield you typed.</>}</p>
          {p.yearly > 0 && <p className="small">With half the extra yield: {half.yearly > 0 ? <><b>{yearsText(half.years)}</b> to pay back</> : <b>does not pay back</b>}.</p>}
        </>)}
        {s.useGrading && s.useTile && <p className="small muted">Grading and tile are counted together. Their gains overlap, so type one gain for the pair.</p>}
      </>)}
      <p className="small muted">A guide, not financial advice. The extra yield is your estimate and is the same every year. Deep cuts can lower yields for the first seasons. Tax is left out. If the field needs levelling again, spread that cost into upkeep.</p>
    </div>
  );
}
