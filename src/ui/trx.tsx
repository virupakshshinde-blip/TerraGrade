import { createElement, Fragment, type ReactNode } from 'react';
import { template } from '../core/i18n';

/** Like tr(), for sentences with bold words, links or inputs inside: the values can be elements. */
export function trx(key: string, ...args: ReactNode[]): ReactNode {
  return createElement(Fragment, null, ...template(key).split(/(\{\d+\})/).map((p) => { const m = /^\{(\d+)\}$/.exec(p); return m ? args[+m[1]] : p; }));
}
