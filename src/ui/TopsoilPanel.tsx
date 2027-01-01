// Topsoil tab: where the cut takes off the good soil, designs that take less, and the soil samples and spreading that follow.
import { useEffect, useMemo, useState } from 'react';
import type { Grid, Pt } from '../core/grid';
import type { Units } from '../core/units';
import type { ZonedDesign } from '../core/zones';
import { innerMask, versus } from '../core/cropHealth';
import {
  BARE, caughtUp, CORES, deepPatches, GROUND, groundName, LIGHT, RATE_KG_M2, rateTotals, soilSamples, THIN, topsoilClasses, topsoilStats, type CutPoint, type TopsoilSettings,
} from '../core/topsoil';
import { gentlerDesigns, type Gentler, type GentleHow } from '../core/gentler';
import { dateText, tr } from '../core/i18n';
import type { CropState } from './CropPanel';
import { NumBox } from './PaybackPanel';
import { TOPSOIL_COLOR } from './render';
import { trx } from './trx';

const rgb = (c: number) => `rgb(${TOPSOIL_COLOR[c].join(',')})`;
const NO_DOTS: never[] = [];

export function useTopsoil(g: Grid, mask: Uint8Array | null, cutfill: Float32Array | null, s: TopsoilSettings, active: boolean, cr: Pick<CropState, 'good'>) {
  const cls = useMemo(() => (active && cutfill ? topsoilClasses(cutfill, s.depth) : null), [active, cutfill, s.depth]);
  const stats = useMemo(() => (cls && cutfill ? topsoilStats(g, cutfill, cls, s.depth) : null), [g, cutfill, cls, s.depth]);
  const patches = useMemo(() => (cls && cutfill ? deepPatches(g, cutfill, cls) : []), [g, cutfill, cls]);
  const samples = useMemo(() => (cls ? soilSamples(g, cls) : []), [g, cls]);
  const [dotsOn, setDotsOn] = useState(true);
  const dots = useMemo(() => (dotsOn && samples.length ? samples.flatMap((q) => q.cores.map((pt, n) => ({
    pt, color: rgb(q.cls), label: tr('Bag {0}, spot {1} of {2}', q.id, n + 1, q.cores.length), ...(n ? {} : { tag: q.id }),
  }))) : NO_DOTS), [samples, dotsOn]);
  const points = useMemo<CutPoint[]>(() => {
    if (!cls || !mask || !cr.good.length) return [];
    const on = Uint8Array.from(cls, (c) => (c >= THIN ? 1 : 0)), inner = innerMask(g, mask).mask;
    return cr.good.flatMap((r) => { const v = versus(g, r.v!, inner, on); return v ? [{ date: r.scene.date, ...v }] : []; });
  }, [g, mask, cls, cr.good]);
  return { cls, stats, patches, samples, dots, dotsOn, setDotsOn, points };
}
export type TopsoilState = ReturnType<typeof useTopsoil>;

/** Typed unit for a rate. */
export const rateUnit = (U: Units) => (U.sys === 'us' ? tr('ton/ac') : 't/ha');
export const loadText = (kg: number, U: Units) => { const v = U.sys === 'us' ? kg / 907.18474 : kg / 1000, n = v.toLocaleString('en-US', { maximumFractionDigits: v < 10 ? 1 : 0 }); return U.sys === 'us' ? tr('{0} tons', n) : `${n} t`; };
/** What counts as each kind of ground, in words: "cut 8 to 15 cm". */
export function cutRange(c: number, depth: number, U: Units): string {
  return c === BARE ? tr('cut {0} or deeper', U.depth(depth)) : c === THIN ? tr('cut {0} to {1}', U.depth(depth / 2), U.depth(depth)) : c === LIGHT ? tr('cut under {0}', U.depth(depth / 2)) : tr('nothing taken off');
}

function howText(o: Gentler, U: Units): string {
  const h = o.how;
  if (h.kind === 'tilt') return tr('One plane, tilted to {0}%', (Math.hypot(h.sx, h.sy) * 100).toFixed(3));
  if (h.kind === 'optimised') return tr('Optimised surface');
  return h.axis === 'ns' ? tr('{0} strips, north to south (steps up to {1})', h.n, U.depth(o.maxStep)) : tr('{0} strips, west to east (steps up to {1})', h.n, U.depth(o.maxStep));
}

export function TopsoilPanel({ ts, s, set, U, g, mask, design, ratio, optimised, onUse, onBack, onGo, onCropTab, onPdf, onSamples, onRates, busyPdf, busyCrop }: {
  ts: TopsoilState; s: TopsoilSettings; set: (s: TopsoilSettings) => void; U: Units; g: Grid; mask: Uint8Array | null; design: ZonedDesign | null; ratio: number;
  /** Builds the optimised surface, or undefined when that is the design in use. */
  optimised?: () => { surface: Float32Array; work: { cut: number } };
  onUse: (h: GentleHow) => void; /** back to the design before onUse, when there is one */ onBack: (() => void) | null;
  onGo: (p: Pt) => void; onCropTab: () => void; onPdf: () => void; onSamples: (kind: 'csv' | 'geojson') => void; onRates: () => void; busyPdf: boolean; busyCrop: boolean;
}) {
  const [offers, setOffers] = useState<Gentler[] | null>(null), [looking, setLooking] = useState(false);
  useEffect(() => { setOffers(null); setLooking(false); }, [design, s.depth]);
  useEffect(() => {
    if (!looking || !design || !mask) return;
    // let the button change first: a big field takes a second or two
    const t = setTimeout(() => { setOffers(gentlerDesigns(g, mask, design, ratio, s.depth, optimised)); setLooking(false); }, 30);
    return () => clearTimeout(t);
  }, [looking]);
  const st = ts.stats;
  if (!design || !st || !ts.cls) return <div className="tabbody"><p className="small muted">{tr('Set up a design in Cut / Fill first. This tab then shows where it cuts into the topsoil.')}</p></div>;
  const ac = (m2: number) => `${U.area(m2)} ${U.areaUnit}`, upd = (o: Partial<TopsoilSettings>) => set({ ...s, ...o });
  const k = RATE_KG_M2[U.sys], tot = rateTotals(g, ts.cls, s.rates), inch = U.sys === 'us';
  const after = caughtUp(ts.points, s.done), day = (d: string) => dateText(new Date(`${d}T00:00:00Z`), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return (
    <div className="tabbody flood ts">
      <p className="small muted">{tr('Deep cuts scrape off the best soil, and crops there are often weaker for the first seasons. See where, before the work starts.')}</p>
      <label className="pb-num"><span>{tr('Topsoil depth')}</span><NumBox name={tr('Topsoil depth')} v={+(inch ? s.depth / 0.0254 : s.depth * 100).toFixed(1)} on={(v) => { const d = inch ? v * 0.0254 : v / 100; if (d >= 0.03 && d <= 2) upd({ depth: d }); }} max={inch ? 78 : 200} step="any" /><em>{inch ? tr('in') : 'cm'}</em></label>
      <p className="small muted">{tr('A starting guess. Dig a few holes with a spade: topsoil is the darker, looser layer on top.')}</p>
      <div className="flood-stats">
        {GROUND.map((c) => <div key={c} className="row-sb"><span><i className="fsq" style={{ background: rgb(c) }} />{groundName(c)}<br /><em className="small muted">{cutRange(c, s.depth, U)}</em></span><b className="mono">{ac(st.area[c])}</b></div>)}
      </div>

      <div className="flood-step"><b>{tr('Before the work')}</b></div>
      {st.area[BARE] === 0 ? <p className="small">{tr('No ground loses all its topsoil with this design. Deepest cut: {0}.', U.depth(st.maxCut))}</p> : (<>
        {ts.patches.slice(0, 4).map((p, n) => (
          <button key={n} className="cr-patch" title={tr('Show on the map')} onClick={() => onGo(p.at)}><b className="mono">{ac(p.area)}</b><span className="small">{tr('cut up to {0}', U.depth(p.maxCut))}</span></button>
        ))}
        <button className="blue" disabled={looking} onClick={() => setLooking(true)}>{looking ? tr('Working…') : tr('Find a design that cuts less here')}</button>
      </>)}
      {offers && !offers.length && <p className="small">{tr('Found none that leaves at least a tenth less ground bare. Plan to save the topsoil instead.')}</p>}
      {offers?.map((o, n) => (
        <div key={n} className="ts-offer">
          <div className="row-sb"><b className="small">{howText(o, U)}</b><button onClick={() => onUse(o.how)}>{tr('Use this')}</button></div>
          <span className="small">{tr('{0} loses all its topsoil instead of {1}. Cut {2} {3}, now {4}.', ac(o.bare), ac(st.area[BARE]), U.vol(o.cut), U.volUnit, U.vol(design.work.cut))}</span>
        </div>
      ))}
      {!!offers?.length && <p className="small muted">{tr('These change the finished slope or add steps. Check in the Drainage tab and in 3D that water still leaves where you want it.')}</p>}
      {onBack && <button onClick={onBack}>↶ {tr('Back to the design before')}</button>}
      {st.save > 0 && <p className="small">{tr('Or save the topsoil: scrape it off the red and orange ground first ({0} {1} in place), pile it, cut that ground deeper by the same depth, then spread it back. That soil is moved twice, and the cut and fill figures do not include it.', U.vol(st.save), U.volUnit)}</p>}

      <div className="flood-step"><b>{tr('After the work: test the soil')}</b><button className="info" title={tr('Ground with different cuts is never mixed in one bag, or the lab result would fit neither. Spots keep clear of the lines between them where there is room.')}>i</button></div>
      {ts.samples.length ? (<>
        <p className="small">{tr('{0} bags. For each bag, take a little soil at {1} spots, mix it in a clean bucket and fill the bag from that. Ask the lab how deep to sample.', ts.samples.length, CORES)}</p>
        <p className="small muted">{tr('Ask for pH, organic matter, phosphorus, potassium and zinc. The last three are often low where topsoil is gone.')}</p>
        <label className="small"><input type="checkbox" checked={ts.dotsOn} onChange={(e) => ts.setDotsOn(e.target.checked)} />{tr(' Show the spots on the map')}</label>
        <div className="row wrap"><button onClick={() => onSamples('csv')}>{tr('Spots (CSV)')}</button><button onClick={() => onSamples('geojson')}>{tr('Spots (GeoJSON)')}</button></div>
      </>) : <p className="small muted">{tr('The field is too small to split into samples.')}</p>}

      <div className="flood-step"><b>{tr('Manure or other feed for the soil')}</b></div>
      <p className="small warn-text">{tr('This app does not suggest a dose. Type the rates your soil test and your extension office or Krishi Vigyan Kendra give you.')}</p>
      <label className="pb-num"><span>{tr('What you spread')}</span><input className="ts-text" maxLength={40} value={s.product} placeholder={tr('e.g. farmyard manure')} onChange={(e) => upd({ product: e.target.value })} /></label>
      {GROUND.map((c) => <label key={c} className="pb-num"><span><i className="fsq" style={{ background: rgb(c) }} />{groundName(c)}</span>
        <NumBox name={tr('Rate: {0}', groundName(c))} v={+(s.rates[c] / k).toPrecision(4)} on={(v) => upd({ rates: s.rates.map((r, n) => (n === c ? v * k : r)) })} max={1000} step="any" /><em>{rateUnit(U)}</em></label>)}
      <label className="pb-num"><span>{tr('Spreader width')}</span><NumBox name={tr('Spreader width')} v={+(inch ? s.width / 0.3048 : s.width).toFixed(1)} on={(v) => { const w = inch ? v * 0.3048 : v; if (w >= 1 && w <= 100) upd({ width: w }); }} max={330} step="any" /><em>{U.distUnit}</em></label>
      {tot.kg > 0 && <div className="row-sb"><span>{tr('To bring')}</span><b className="mono">{loadText(tot.kg, U)}</b></div>}
      <button disabled={!(tot.kg > 0)} title={tot.kg > 0 ? undefined : tr('Type at least one rate first')} onClick={onRates}>{tr('Spreader file (shapefile)')}</button>
      <button className="blue" disabled={busyPdf} onClick={onPdf}>{busyPdf ? tr('Working…') : tr('⇩ Topsoil plan to print (PDF)')}</button>

      <div className="flood-step"><b>{tr('Has the cut ground caught up?')}</b></div>
      <label className="pb-num"><span>{tr('Levelling finished on')}</span><input type="date" className="ts-text" value={s.done} onChange={(e) => upd({ done: e.target.value })} /></label>
      {!s.done ? <p className="small muted">{tr('Give the date, and the satellite can compare the crop on the deep cuts with the rest of the field.')}</p>
        : after ? <div className={`ff-warn ${after.state === 'level' ? 'w-none' : 'w-q5'}`} role="status"><b aria-hidden>{after.state === 'level' ? '✓' : '!'}</b> <span>{after.state === 'level'
          ? tr('On {0} the crop on the deep cuts was as green as the rest ({1} against {2}).', day(after.date), after.on.toFixed(2), after.rest.toFixed(2))
          : tr('On {0} the crop on the deep cuts was weaker than the rest ({1} against {2}). Test the soil there again.', day(after.date), after.on.toFixed(2), after.rest.toFixed(2))}</span></div>
          : <p className="small muted">{busyCrop ? tr('Reading pictures…') : trx('No picture yet of a standing crop after that date. Find some in the {0}.', <button className="link" onClick={onCropTab}>{tr('Crop tab')}</button>)}</p>}
      <p className="small muted">{tr('The topsoil depth is the same everywhere here, which no field really is. The colours are a guide to where to dig and test, not a soil survey.')}</p>
    </div>
  );
}
