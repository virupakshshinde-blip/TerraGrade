import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeArrayBuffer } from 'geotiff';
import { fetchThreeDep } from '../src/core/threedep';
import { areaHeights } from '../src/core/jobFinder';

const answer = async (url: string) => {
  const [w, h] = new URL(url).searchParams.get('size')!.split(',').map(Number);
  const buf = await writeArrayBuffer(new Float32Array(w * h).fill(70), { width: w, height: h, BitsPerSample: [32], SampleFormat: [3] } as never);
  return new Response(buf as ArrayBuffer);
};

describe('USGS heights when the server drops requests', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('reports no progress and asks for nothing more once the load has failed', async () => {
    let asked = 0;
    vi.stubGlobal('fetch', async (u: string) => {
      const k = asked++;
      if (k === 0) throw new TypeError('Failed to fetch');
      await new Promise((r) => setTimeout(r, 1000));
      return answer(u);
    });
    const seen: number[] = [];
    const end = fetchThreeDep(0, 0, 512 * 6, 512, 32615, 1, { tries: 1, onProgress: (d) => seen.push(d) }).catch((e) => String(e.message));
    await vi.advanceTimersByTimeAsync(0);
    expect(await end).toBe('Failed to fetch');
    const at = [...seen], was = asked;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seen).toEqual(at);
    expect(asked).toBe(was);
  });

  it('the job finder rides out 15 s of dropped requests, with a fresh address each time', async () => {
    const t0 = Date.now(), urls: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      urls.push(u);
      if (Date.now() - t0 < 15_000) throw new TypeError('Failed to fetch');
      return answer(u);
    });
    const end = areaHeights(-90.07, 35.72, 15)(764000, 3954000, 764200, 3954200, 10).catch((e) => String(e.message));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await end).toMatchObject({ source: '3dep' });
    expect(new Set(urls).size).toBe(urls.length);
  });
});
