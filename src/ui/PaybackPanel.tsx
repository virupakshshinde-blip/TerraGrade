// Payback calculator, shown on the Cut / Fill and Tile tabs: the job's own cost against the extra crop and saved water.
import { useState } from 'react';
import {
  applyPreset, changeUnit, MAX_CROPS, moneyText, PAY_PRESETS, payback, payMissing, yearsText, YIELD_UNITS,
  type PayCrop, type PayPreset, type PaySettings, type Payback, type YieldUnit,
} from '../core/payback';
import { tr } from '../core/i18n';
import { trx } from './trx';

/** A number box that keeps what is being typed ("0." on the way to "0.5"); 0 shows as empty. */
export function NumBox({ v, on, min = 0, max = 1e12, step, name }: { v: number; on: (v: number) => void; min?: number; max?: number; step: number | 'any'; name: string }) {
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
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={tr('Money in hand by year, from the cost at the start')} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHover(null)}>
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="ff-ref" />
        <path d={p.cash.map((v, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join('')} className="ff-line" />
        {p.years > 0 && p.years <= n && <circle cx={x(p.years)} cy={y(0)} r={4} className="ff-dot" />}
        <text x={L} y={H - 3} className="ff-lbl">{tr('start')}</text>
        <text x={W - R} y={H - 3} className="ff-lbl" textAnchor="end">{tr('year {0}', n)}</text>
        {hover !== null && <g><line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="ff-cross" /><circle cx={x(hover)} cy={y(p.cash[hover])} r={4} className="ff-dot" /></g>}
      </svg>
      <div className="ff-tip small">{hover === null ? tr('Money in hand by year, no interest. Dashed: paid off.') : `${hover ? tr('End of year {0}', hover) : tr('Start')}: ${money(p.cash[hover])}`}</div>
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
      <label className="pb-num"><span>{tr('Start from')}</span>
        <select aria-label={tr('Start from')} value="" onChange={(e) => e.target.value && set(applyPreset(s, e.target.value as PayPreset))}>
          <option value="">{tr('Choose an example…')}</option>
          {(Object.keys(PAY_PRESETS) as PayPreset[]).map((k) => <option key={k} value={k}>{tr(PAY_PRESETS[k].label)}</option>)}
        </select></label>
      <p className="small muted">{tr('An example fills in the gain and the water from published studies. The yield and price are yours to type.')}</p>

      <b className="small">{tr('What it costs')}</b>
      <label className="small"><input type="checkbox" checked={s.useGrading} disabled={grading === null} onChange={(e) => upd({ useGrading: e.target.checked })} />{tr(' Grading: {0}', grading === null ? tr('no design yet') : tr('{0} (haul rates, Cut / Fill tab)', money(grading)))}</label>
      <label className="small"><input type="checkbox" checked={s.useTile} disabled={tile === null} onChange={(e) => upd({ useTile: e.target.checked })} />{tr(' Tile: {0}', tile === null ? tr('open the Tile tab to price a layout') : tr('{0} (last layout on the Tile tab)', money(tile)))}</label>
      {num(tr('Other, or a quote'), s.otherCost, (v) => upd({ otherCost: v }), { unit: currency })}
      {num(tr('Subsidy or cost share'), s.helpPct, (v) => upd({ helpPct: v }), { max: 100, unit: '%' })}

      <div className="row-sb"><b className="small">{tr('What the field grows')}</b>
        <select aria-label={tr('Yield unit')} value={s.yieldUnit} onChange={(e) => set(changeUnit(s, e.target.value as YieldUnit))}>
          {(Object.keys(YIELD_UNITS) as YieldUnit[]).map((u) => <option key={u} value={u}>{u.replace('q/', `${tr('quintal')}/`)}</option>)}
        </select></div>
      {s.crops.map((c, k) => (
        <div key={k} className="pb-crop">
          <div className="row-sb"><input className="grow" aria-label={tr('Crop {0} name', k + 1)} placeholder={tr('Crop')} maxLength={40} value={c.name} onChange={(e) => updCrop(k, { name: e.target.value })} />
            {s.crops.length > 1 && <button className="icon sq" title={tr('Remove this crop')} aria-label={tr('Remove crop {0}', k + 1)} onClick={() => upd({ crops: s.crops.filter((_, i) => i !== k) })}>×</button>}</div>
          {num(tr('Yield now'), c.yieldNow, (v) => updCrop(k, { yieldNow: v }), { unit: `${tr(Y.unit)}/${Y.area}`, name: tr('Crop {0} yield now', k + 1) })}
          {num(tr('Extra yield'), c.gainPct, (v) => updCrop(k, { gainPct: v }), { unit: '%', max: 1000, name: tr('Crop {0} extra yield', k + 1) })}
          {num(tr('Price'), c.price, (v) => updCrop(k, { price: v }), { unit: `${currency}/${tr(Y.unit)}`, name: tr('Crop {0} price', k + 1) })}
          {num(tr('Field in this crop a year'), c.share, (v) => updCrop(k, { share: v }), { unit: '%', max: 100, name: tr('Crop {0} share', k + 1) })}
        </div>
      ))}
      {s.crops.length < MAX_CROPS && <button onClick={() => upd({ crops: [...s.crops, { name: '', yieldNow: 0, gainPct: 0, price: 0, share: 100 }] })}>{tr('+ Add a crop')}</button>}

      <b className="small">{tr('Water, upkeep and time')}</b>
      {num(tr('Pumping saved a year'), s.waterHours, (v) => upd({ waterHours: v }), { unit: tr('h/{0}', Y.area) })}
      {num(tr('Cost of a pumping hour'), s.waterCost, (v) => upd({ waterCost: v }), { unit: currency })}
      {num(tr('Upkeep and extra costs a year'), s.upkeep, (v) => upd({ upkeep: v }), { unit: `${currency}/${Y.area}` })}
      {num(tr('Years to look at'), s.years, (v) => upd({ years: Math.round(v) }), { min: 1, max: 50, step: 1 })}
      {num(tr('Interest rate'), s.rate, (v) => upd({ rate: v }), { max: 100, unit: '%' })}

      <hr />
      {missing ? <p className="small muted" role="status">{missing}</p> : (<>
        <div className="big-line" role="status">{p.yearly <= 0 ? <b>{tr('Does not pay back')}</b> : <><b className="mono">{yearsText(p.years)}</b>{tr(' to pay back')}</>}</div>
        <table className="kv"><tbody>
          <tr><th>{tr('You pay')}</th><td className="mono">{money(p.cost)}</td></tr>
          {p.cropGain > 0 && <tr><th>{tr('Extra crop a year')}</th><td className="mono">{money(p.cropGain)}</td></tr>}
          {p.water > 0 && <tr><th>{tr('Pumping saved a year')}</th><td className="mono">{money(p.water)}</td></tr>}
          {p.upkeep > 0 && <tr><th>{tr('Upkeep a year')}</th><td className="mono">{money(-p.upkeep)}</td></tr>}
          <tr><th>{tr('Left each year')}</th><td className="mono">{tr('{0} ({1}% of cost)', money(p.yearly), p.returnPct.toFixed(0))}</td></tr>
          <tr><th>{tr('With {0}% interest', s.rate)}</th><td className="mono">{Number.isFinite(p.yearsWithInterest) ? yearsText(p.yearsWithInterest) : tr('over {0} years', s.years)}</td></tr>
          <tr><th>{tr('Net gain in {0} years, today\'s money', s.years)}</th><td className="mono">{money(p.npv)}</td></tr>
        </tbody></table>
        {p.yearly > 0 && <CashChart p={p} money={money} />}
        {p.cropGain > 0 && (<>
          <p className="small">{p.breakEven <= 0 ? tr('The saved pumping alone pays for it.')
            : p.breakEven <= 1 ? <>{trx('It still breaks even over {0} years if you get only {1} of the extra yield you typed.', s.years, <b>{Math.ceil(p.breakEven * 100)}%</b>)}</>
              : <>{trx('To break even over {0} years you would need {1} the extra yield you typed.', s.years, <b>{tr('{0} times', p.breakEven.toFixed(1))}</b>)}</>}</p>
          {p.yearly > 0 && <p className="small">{tr('With half the extra yield: ')}{half.yearly > 0 ? <><b>{yearsText(half.years)}</b>{tr(' to pay back')}</> : <b>{tr('does not pay back')}</b>}.</p>}
        </>)}
        {s.useGrading && s.useTile && <p className="small muted">{tr('Grading and tile are counted together. Their gains overlap, so type one gain for the pair.')}</p>}
      </>)}
      <p className="small muted">{tr('A guide, not financial advice. The extra yield is your estimate and is the same every year. Deep cuts can lower yields for the first seasons. Tax is left out. If the field needs levelling again, spread that cost into upkeep.')}</p>
    </div>
  );
}
