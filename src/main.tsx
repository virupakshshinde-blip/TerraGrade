import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { loadLang, savedLang } from './core/i18n';
import './styles.css';

// the chosen language is read first, so the page never flashes in English; if it cannot load, English it is
const start = () => createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
loadLang(savedLang()).then(start, start);

// The published site keeps a copy of itself so it opens with no signal (field mode, saved fields). Not in the dev
// server, whose hot reload a cached copy would fight, and not in the one-file demo build, which has no sw.js.
if (import.meta.env.PROD && import.meta.env.MODE !== 'single' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => { /* offline use is optional */ }); });
}
