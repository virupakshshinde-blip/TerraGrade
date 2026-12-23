// Reads a LAS/LAZ point cloud off the main thread; big drone files take a few seconds.
import createLazPerf from 'laz-perf/lib/worker/laz-perf.js';
import { readPointCloud, type LazModule } from '../core/pointCloud';
import { type Dict, type Lang, setDict } from '../core/i18n';

type Msg = { buf: ArrayBuffer; wasm?: ArrayBuffer; texts: [Lang, Dict] };
const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);

self.onmessage = async (e: MessageEvent<Msg>) => {
  const { buf, wasm, texts } = e.data;
  setDict(...texts); // the notes and errors come back in the person's language
  let last = 0;
  try {
    const r = await readPointCloud(buf, {
      laz: wasm ? () => (createLazPerf({ wasmBinary: wasm }) as unknown as Promise<LazModule>) : undefined,
      onProgress: (p) => { if (p - last >= 0.02 || p === 1) { last = p; post({ progress: p }); } },
    });
    post({ result: r }, [r.g.z.buffer]);
  } catch (err) {
    post({ error: (err as Error).message });
  }
};
