// AI water detection: asks TerraGrade's small flood server (flood-ai/) to run the Prithvi-EO-2.0 flood model on one
// Sentinel-2 picture. Optional: the site is built with the server's address in VITE_FLOOD_AI, and without it the Flood
// tab works as before with the simple water test.
import { CLOUD, DRY, NODATA, WATER, type SceneWindow } from './flood';
import { parseServerUrl } from './serverUrl';
import { tr } from './i18n';

export const FLOOD_AI_URL = parseServerUrl(import.meta.env?.VITE_FLOOD_AI);

export interface AiWater { w: number; h: number; x0: number; yTop: number; cell: number; water: string }

/** Picture classes from the model's % chance of water (255 = no data). */
export function aiWindow(r: AiWater, threshold = 50): SceneWindow {
  const raw = atob(r.water), n = r.w * r.h;
  if (raw.length !== n) throw new Error(tr('the AI server sent an incomplete map'));
  const cls = new Uint8Array(n);
  for (let k = 0; k < n; k++) { const p = raw.charCodeAt(k); cls[k] = p > 100 ? NODATA : p >= threshold ? WATER : DRY; }
  return { w: r.w, h: r.h, x0: r.x0, yTop: r.yTop, cell: r.cell, cls, mndwi: new Float32Array(0) };
}

/** The model does not know cloud, so cloud and cloud shadow come from the picture's own classes; the rest is the model's answer. */
export function keepCloud(ai: Uint8Array, simple: Uint8Array): Uint8Array {
  return ai.map((c, k) => (simple[k] === CLOUD ? CLOUD : c));
}

/** Cells the two water tests disagree on, inside the field and where both could see. */
export function aiDifference(ai: Uint8Array, simple: Uint8Array, mask: Uint8Array): { more: number; less: number } {
  let more = 0, less = 0;
  for (let k = 0; k < ai.length; k++) {
    if (!mask[k]) continue;
    if (ai[k] === WATER && simple[k] === DRY) more++;
    else if (ai[k] === DRY && simple[k] === WATER) less++;
  }
  return { more, less };
}

const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((ok, no) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); no(signal.reason); }, { once: true });
});

/** Water from the AI server over a box in the picture's own UTM. A server that is still starting is asked again for up to 5 minutes. */
export async function readAiWater(scene: string, box: [number, number, number, number], signal?: AbortSignal, base = FLOOD_AI_URL, retryMs = 10_000): Promise<SceneWindow> {
  const url = `${base}/water?scene=${encodeURIComponent(scene)}&box=${box.map((v) => v.toFixed(1)).join(',')}`;
  for (let tries = 0; ; tries++) {
    let r: Response;
    try { r = await fetch(url, { signal }); }
    catch (e) { if (signal?.aborted) throw e; throw new Error(tr('the AI server did not answer')); }
    if (r.ok) return aiWindow((await r.json()) as AiWater);
    if (r.status === 503 && tries < 30) { await wait(retryMs, signal); continue; }
    const why = await r.json().then((j) => (typeof j.detail === 'string' ? j.detail : ''), () => '');
    throw new Error(why || tr('the AI server answered {0}', r.status));
  }
}
