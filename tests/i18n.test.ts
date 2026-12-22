import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { bare, dateText, type Dict, setDict, tr } from '../src/core/i18n';
import { newClaim, PHOTO_KINDS, steps } from '../src/core/claim';
import { WARN_TEXT } from '../src/core/floodForecast';
import { FIX_LABEL } from '../src/core/nmea';
import hi from '../src/lang/hi';
import pa from '../src/lang/pa';
import mr from '../src/lang/mr';

/** Every English sentence the app hands to tr() or trx(), read from the source, plus those kept in tables. */
export function usedKeys(): string[] {
  const root = new URL('../src/', import.meta.url), keys = new Set<string>();
  const files = ['App.tsx', ...['core', 'ui'].flatMap((d) => readdirSync(new URL(`${d}/`, root)).map((f) => `${d}/${f}`))].filter((f) => /\.tsx?$/.test(f));
  const text = String.raw`'((?:[^'\\]|\\.)*)'`;
  const add = (s: string) => keys.add(bare(s.replace(/\\(.)/g, '$1')));
  for (const f of files) {
    const src = readFileSync(new URL(f, root), 'utf8');
    for (const m of src.matchAll(new RegExp(String.raw`\btrx?\(${text}`, 'g'))) add(m[1]);
    for (const m of src.matchAll(new RegExp(String.raw`\btr\(inp\.\w+ \? ${text} : ${text}`, 'g'))) { add(m[1]); add(m[2]); }
    for (const m of src.matchAll(/const TAB_NAME.*|\[\['cutfill', '◩'.*?\]\]/g)) for (const n of m[0].matchAll(/'([A-Z][^']*)'/g)) add(n[1]);
  }
  const c = { ...newClaim('x', [], 'x', new Date(0)), cause: 'manmade' as const };
  for (const s of [...PHOTO_KINDS.flatMap((k) => [k.name, k.hint]), ...steps(c).map((s) => s.text), ...Object.values(WARN_TEXT), ...Object.values(FIX_LABEL),
    'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'heavy', 'very heavy', 'extremely heavy']) add(s);
  return [...keys].sort();
}
// the English plural 's' is a value of its own; these languages leave it out
const PLURAL = /(?<=\b(?:spot|date|saved field))\{1\}|(?<=\bflood)\{0\}/g;
const holes = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort().join('');
const SCRIPT = { hi: /[\u0900-\u097f]/, pa: /[\u0a00-\u0a7f]/, mr: /[\u0900-\u097f]/ };

describe('languages', () => {
  afterEach(() => setDict('en', {}));

  for (const [name, d] of Object.entries({ hi, pa, mr }) as ['hi' | 'pa' | 'mr', Dict][]) {
    it(`${name}: every sentence is translated, none is left over`, () => {
      const used = usedKeys();
      expect(used.length).toBeGreaterThan(300);
      expect(used.filter((k) => !Object.hasOwn(d, k))).toEqual([]);
      expect(Object.keys(d).filter((k) => !used.includes(k))).toEqual([]);
    });
    it(`${name}: the same values go into each sentence`, () => {
      expect(Object.keys(d).filter((k) => holes(k.replace(PLURAL, '')) !== holes(d[k]))).toEqual([]);
    });
    it(`${name}: written in its own script`, () => {
      const latin = Object.keys(d).filter((k) => !SCRIPT[name].test(d[k]));
      // names and signs that stay as they are
      expect(latin.filter((k) => !/^(GPS|DGPS|PPS|RTK|Bluetooth)/.test(k))).toEqual([]);
    });
  }

  it('fills values, keeps joining dots, and falls back to English', () => {
    setDict('hi', { averaged: 'औसत', '{0} of {1}': '{1} में से {0}' });
    expect(tr(' · averaged')).toBe(' · औसत');
    expect(tr('{0} of {1}', 3, 9)).toBe('9 में से 3');
    expect(tr('Not in the list {0}', 5)).toBe('Not in the list 5');
    expect(tr('constructor')).toBe('constructor');
  });
  it('dates use the language but the digits 0-9', () => {
    const d = new Date(Date.UTC(2023, 8, 13, 13, 5)), o = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } as const;
    expect(dateText(d, o)).toMatch(/^13 Sept? 2023$/);
    setDict('mr', {}); expect(dateText(d, o)).toMatch(/^13 [\u0900-\u097f]+.* 2023$/);
    setDict('pa', {}); expect(dateText(d, o)).toBe('13 ਸਤੰਬਰ 2023');
    expect(dateText(d, { weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' })).toMatch(/^ਬੁੱਧ,? 1:05 PM$/);
  });
});
