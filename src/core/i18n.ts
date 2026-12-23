// Languages: English text is the key, so anything without a translation simply stays in English.
export type Lang = 'en' | 'hi' | 'pa' | 'mr';
export type Dict = Record<string, string>;
export const LANGS: { id: Lang; name: string }[] = [
  { id: 'en', name: 'English' }, { id: 'hi', name: 'हिन्दी' }, { id: 'pa', name: 'ਪੰਜਾਬੀ' }, { id: 'mr', name: 'मराठी' },
];

let lang: Lang = 'en';
let dict: Dict = {};

export const currentLang = () => lang;
// Chrome on many phones has no Punjabi dates and would print "2023 M08 5", so these names are ours
const PA: Record<string, string> = {
  Jan: 'ਜਨਵਰੀ', Feb: 'ਫ਼ਰਵਰੀ', Mar: 'ਮਾਰਚ', Apr: 'ਅਪ੍ਰੈਲ', May: 'ਮਈ', Jun: 'ਜੂਨ', Jul: 'ਜੁਲਾਈ', Aug: 'ਅਗਸਤ', Sep: 'ਸਤੰਬਰ', Oct: 'ਅਕਤੂਬਰ', Nov: 'ਨਵੰਬਰ', Dec: 'ਦਸੰਬਰ',
  Mon: 'ਸੋਮ', Tue: 'ਮੰਗਲ', Wed: 'ਬੁੱਧ', Thu: 'ਵੀਰ', Fri: 'ਸ਼ੁੱਕਰ', Sat: 'ਸ਼ਨਿੱਚਰ', Sun: 'ਐਤ', am: 'AM', pm: 'PM',
};
/** A date or time in the chosen language, always with the digits 0-9, as on Indian forms. */
export function dateText(d: Date, o: Intl.DateTimeFormatOptions, english = 'en-GB'): string {
  if (lang === 'pa') return d.toLocaleString('en-GB', o).replace(/[A-Za-z]+/g, (w) => PA[w] ?? PA[w.slice(0, 3)] ?? w);
  return d.toLocaleString(lang === 'en' ? english : `${lang}-IN-u-nu-latn`, o);
}

/** Switch now, with a dictionary already at hand (used by the loader, the workers and the tests). */
export function setDict(l: Lang, d: Dict) { lang = l; dict = d; }
/** What a worker needs to answer in the chosen language: it has its own copy of this file. */
export const currentDict = (): [Lang, Dict] => [lang, dict];

/** The dictionary leaves out spaces and joining dots at the ends: ' · averaged' is looked up as 'averaged'. */
export const bare = (s: string) => s.replace(/^[\s·]+|\s+$/g, '');

/** The sentence in the chosen language, with {0}, {1}… still in it. */
export function template(key: string): string {
  const k = bare(key), at = key.indexOf(k);
  return Object.hasOwn(dict, k) ? key.slice(0, at) + dict[k] + key.slice(at + k.length) : key;
}

/** Translate; {0}, {1}… are filled with the values given, wherever the language puts them. */
export function tr(key: string, ...args: unknown[]): string {
  return template(key).replace(/\{(\d+)\}/g, (_, n) => String(args[+n] ?? ''));
}
