// Payback: does the dirt work or the tile earn its cost back? Yearly gain = extra crop + pumping saved - yearly upkeep.
// All of it rests on the yield gain the user types, so the results say how small that gain could be and still break even.
import { ACRE } from './units';
import { tr } from './i18n';

/** How yields are typed. The price is always per the same unit, so only the area part ever needs converting. */
export const YIELD_UNITS = {
  'bu/ac': { unit: 'bu', area: 'ac' }, 'cwt/ac': { unit: 'cwt', area: 'ac' }, 'q/ac': { unit: 'quintal', area: 'ac' },
  'q/ha': { unit: 'quintal', area: 'ha' }, 't/ha': { unit: 't', area: 'ha' },
} as const;
export type YieldUnit = keyof typeof YIELD_UNITS;

export interface PayCrop {
  name: string;
  /** Yield now, in the chosen unit per area. */
  yieldNow: number;
  /** Extra yield expected, % of the yield now. */
  gainPct: number;
  /** Money per unit of yield. */
  price: number;
  /** Share of the field growing it in a year, %: 100 for every year, 50 for one year in two. */
  share: number;
}

export interface PaySettings {
  yieldUnit: YieldUnit;
  crops: PayCrop[];
  useGrading: boolean;
  useTile: boolean;
  /** Any other or quoted cost for the whole field. */
  otherCost: number;
  /** Subsidy or cost share, % of the whole cost. */
  helpPct: number;
  /** Pumping hours saved a year, per acre or hectare (as in the yield unit). */
  waterHours: number;
  /** Cost of one pumping hour. */
  waterCost: number;
  /** Yearly upkeep and extra growing costs, per acre or hectare. */
  upkeep: number;
  years: number;
  /** Interest rate, % a year. */
  rate: number;
}

const crop = (name = '', gainPct = 0, share = 100): PayCrop => ({ name, yieldNow: 0, gainPct, price: 0, share });
export const MAX_CROPS = 4;
export const DEFAULT_PAY: PaySettings = {
  yieldUnit: 'bu/ac', crops: [crop()], useGrading: true, useTile: false, otherCost: 0, helpPct: 0, waterHours: 0, waterCost: 0, upkeep: 0, years: 10, rate: 7,
};

/**
 * Starting points from published work. They fill in the gain and the water only: yields and prices are the farm's own.
 *  - Laser levelling: Aryal and others 2015, Food Security, survey in Punjab and Haryana. Rice about +7%, wheat +7 to 9%;
 *    47-69 and 10-12 fewer irrigation hours per hectare. The low end of each range is used.
 *  - Tile: Illinois Extension's case study found corn just over 10% up in the first three years; North Dakota State
 *    gives 4 to 8% for soybean. Low ends again.
 */
export const PAY_PRESETS = {
  laser: { label: 'Laser levelling, rice and wheat (north-west India)', gain: [['Rice', 7, 100], ['Wheat', 7, 100]], hoursPerHa: 57, years: 10 },
  tile: { label: 'Tile, corn and soybean (US Midwest)', gain: [['Corn', 10, 50], ['Soybean', 4, 50]], hoursPerHa: 0, years: 30 },
} as const;
export type PayPreset = keyof typeof PAY_PRESETS;

const HA = 1e4;
/** m² in the area a yield unit is given for. */
export const payArea = (u: YieldUnit) => (YIELD_UNITS[u].area === 'ac' ? ACRE : HA);

/** The preset's gains and water put into the settings. Yields and prices already typed for the same crop are kept. */
export function applyPreset(s: PaySettings, id: PayPreset): PaySettings {
  const p = PAY_PRESETS[id];
  return {
    ...s, years: p.years, useGrading: id === 'laser', useTile: id === 'tile',
    waterHours: +((p.hoursPerHa * payArea(s.yieldUnit)) / HA).toFixed(1),
    crops: p.gain.map(([name, gainPct, share]) => ({ ...(s.crops.find((c) => [name.toLowerCase(), tr(name).toLowerCase()].includes(c.name.trim().toLowerCase())) ?? crop()), name: tr(name), gainPct, share })),
  };
}

/** Change the yield unit. Amounts per acre and per hectare are converted, tonnes and quintals too; bushels and cwt are not (their weight depends on the crop). */
export function changeUnit(s: PaySettings, to: YieldUnit): PaySettings {
  const k = payArea(to) / payArea(s.yieldUnit), r = (v: number) => +v.toPrecision(4);
  const kg: Partial<Record<YieldUnit, number>> = { 'q/ac': 100, 'q/ha': 100, 't/ha': 1000, 'cwt/ac': 45.359237 };
  const a = kg[s.yieldUnit], b = kg[to];
  return {
    ...s, yieldUnit: to, waterHours: r(s.waterHours * k), upkeep: r(s.upkeep * k),
    crops: a && b ? s.crops.map((c) => ({ ...c, yieldNow: r((c.yieldNow * a * k) / b), price: r((c.price * b) / a) })) : s.crops,
  };
}

export interface Payback {
  cost: number; // after help
  cropGain: number; // money a year, whole field
  water: number;
  upkeep: number;
  yearly: number;
  /** Years until the yearly gains have paid the cost, without interest; Infinity if they never do. */
  years: number;
  /** The same with interest; Infinity if it takes longer than the years looked at. */
  yearsWithInterest: number;
  /** Net present value over the years looked at. */
  npv: number;
  /** Yearly gain as a share of the cost. */
  returnPct: number;
  /** Share of the typed yield gain that still breaks even with interest over the years: 0.4 = 40% of it is enough. 0 when the water alone pays. NaN when no gain can be worked out. */
  breakEven: number;
  /** Money in hand at the end of each year, starting with the cost at year 0, no interest. */
  cash: number[];
}

/** Everything is per whole field; `area` in m², costs in money. */
export function payback(s: PaySettings, area: number, costs: { grading: number; tile: number }): Payback {
  const n = area / payArea(s.yieldUnit);
  const gross = (s.useGrading ? costs.grading : 0) + (s.useTile ? costs.tile : 0) + s.otherCost;
  const cost = gross * (1 - s.helpPct / 100);
  const cropGain = n * s.crops.reduce((t, c) => t + ((c.yieldNow * c.gainPct) / 100) * c.price * (c.share / 100), 0);
  const water = n * s.waterHours * s.waterCost, upkeep = n * s.upkeep;
  const yearly = cropGain + water - upkeep;
  const i = s.rate / 100;
  const worth = (y: number) => (i > 0 ? (1 - (1 + i) ** -y) / i : y); // what 1 a year for y years is worth today
  const years = cost <= 0 ? 0 : yearly > 0 ? cost / yearly : Infinity;
  // cost = yearly x worth(y), solved for y
  const left = 1 - (cost * i) / yearly;
  const y2 = cost <= 0 ? 0 : yearly <= 0 ? Infinity : i > 0 ? (left > 0 ? -Math.log(left) / Math.log(1 + i) : Infinity) : years;
  const need = cost / worth(s.years) + upkeep - water;
  return {
    cost, cropGain, water, upkeep, yearly, years, yearsWithInterest: y2 > s.years + 1e-9 ? Infinity : y2,
    npv: yearly * worth(s.years) - cost, returnPct: cost > 0 ? (yearly / cost) * 100 : NaN,
    breakEven: cropGain > 0 ? Math.max(0, need) / cropGain : NaN,
    cash: Array.from({ length: s.years + 1 }, (_, k) => yearly * k - cost),
  };
}

/** What is still missing before a result means anything, or '' when it is ready. */
export function payMissing(s: PaySettings, p: Payback): string {
  if (!(p.cost > 0)) return s.helpPct >= 100 ? tr('The help covers the whole cost, so there is nothing to pay back.') : tr('Tick a cost or type one.');
  if (s.crops.some((c) => c.gainPct > 0 && c.share > 0 && !(c.yieldNow > 0 && c.price > 0))) return tr('Type the yield now and the price for each crop.');
  if (!(p.cropGain > 0) && !(p.water > 0)) return tr('Type the extra yield you expect, or the pumping it saves.');
  return '';
}

/** Settings read back from a save, or undefined if missing or not valid (storage can be edited). */
export function validPay(x: unknown): PaySettings | undefined {
  const q = x as PaySettings;
  if (!q || typeof q !== 'object' || !Object.hasOwn(YIELD_UNITS, String(q.yieldUnit))) return undefined;
  const ok = (v: unknown, max = 1e12) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
  if (!ok(q.otherCost) || !ok(q.helpPct, 100) || !ok(q.waterHours) || !ok(q.waterCost) || !ok(q.upkeep) || !ok(q.rate, 100)) return undefined;
  if (!Number.isInteger(q.years) || q.years < 1 || q.years > 50) return undefined;
  if (typeof q.useGrading !== 'boolean' || typeof q.useTile !== 'boolean') return undefined;
  if (!Array.isArray(q.crops) || q.crops.length < 1 || q.crops.length > MAX_CROPS) return undefined;
  if (!q.crops.every((c) => c && typeof c.name === 'string' && ok(c.yieldNow) && ok(c.gainPct, 1000) && ok(c.price) && ok(c.share, 100))) return undefined;
  return {
    yieldUnit: q.yieldUnit, useGrading: q.useGrading, useTile: q.useTile, otherCost: q.otherCost, helpPct: q.helpPct, waterHours: q.waterHours,
    waterCost: q.waterCost, upkeep: q.upkeep, years: q.years, rate: q.rate,
    crops: q.crops.map((c) => ({ name: c.name.slice(0, 40), yieldNow: c.yieldNow, gainPct: c.gainPct, price: c.price, share: c.share })),
  };
}

export const yearsText = (y: number) => (y < 0.95 ? tr('under 1 year') : tr('{0} years', y.toFixed(1)));
const n0 = (v: number) => Math.round(Math.abs(v)).toLocaleString('en-US');
export const moneyText = (v: number, currency: string) => `${Math.round(v) < 0 ? '-' : ''}${currency}${n0(v)}`;

/** One line for the cut sheet PDF; '' until there is a result. */
export function payText(s: PaySettings, p: Payback, currency: string): string {
  if (payMissing(s, p)) return '';
  const gains = s.crops.filter((c) => c.gainPct > 0).map((c) => `${c.name.trim() || tr('crop')} +${c.gainPct}%`).join(', ');
  const m = (v: number) => moneyText(v, currency);
  return tr('{0} to pay, about {1} a year back{2}. Net gain over {3} years at {4}% interest, in today\'s money: {5}.{6}', m(p.cost), m(p.yearly), Number.isFinite(p.years) ? tr(', paid off in {0}', yearsText(p.years)) : tr(': it does not pay off'), s.years, s.rate, m(p.npv), gains ? tr(' Assumes {0}, typed by the user.', gains) : '');
}
