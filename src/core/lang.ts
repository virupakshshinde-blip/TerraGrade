// Picking a language: its texts are downloaded only when chosen. Kept apart from i18n.ts so the workers, which use tr()
// through the core files, do not carry every language with them.
import { type Dict, type Lang, LANGS, setDict } from './i18n';
import { tr } from './i18n';

const KEY = 'tg.lang';
const LOADERS: Record<Exclude<Lang, 'en'>, () => Promise<{ default: Dict }>> = {
  hi: () => import('../lang/hi'), pa: () => import('../lang/pa'), mr: () => import('../lang/mr'),
};

export async function loadLang(l: Lang): Promise<void> {
  setDict(l, l === 'en' ? {} : (await LOADERS[l]()).default);
  if (typeof document !== 'undefined') document.documentElement.lang = l;
  try { localStorage.setItem(KEY, l); } catch { /* private window: the choice lasts until the page closes */ }
}

/** The language picked before on this device. English until the person picks another. */
export function savedLang(): Lang {
  try { const v = localStorage.getItem(KEY); return LANGS.some((q) => q.id === v) ? (v as Lang) : 'en'; } catch { return 'en'; }
}
