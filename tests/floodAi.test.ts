import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLOUD, DRY, NODATA, WATER } from '../src/core/flood';
import { aiDifference, aiWindow, keepCloud, readAiWater } from '../src/core/floodAi';
import { parseServerUrl } from '../src/core/serverUrl';

const b64 = (v: number[]) => btoa(String.fromCharCode(...v));
const map = { w: 2, h: 2, x0: 500000, yTop: 3300000, cell: 10, water: b64([0, 50, 100, 255]) };
const box: [number, number, number, number] = [1, 2, 3, 4];
afterEach(() => vi.unstubAllGlobals());

describe('AI water', () => {
  it('accepts only a plain server address', () => {
    expect(parseServerUrl('https://me-flood.hf.space/')).toBe('https://me-flood.hf.space');
    expect(parseServerUrl('http://localhost:7860')).toBe('http://localhost:7860');
    for (const bad of [undefined, '', 'http://example.com', 'https://a.b/path', 'https://u:p@a.b', "https://a.b; script-src *"]) expect(parseServerUrl(bad)).toBe('');
  });
  it('turns chances into classes', () => {
    expect([...aiWindow(map).cls]).toEqual([DRY, WATER, WATER, NODATA]);
    expect(() => aiWindow({ ...map, w: 3 })).toThrow(/incomplete/);
  });
  it('keeps cloud from the picture and nothing else', () => {
    expect([...keepCloud(Uint8Array.from([WATER, WATER, DRY, WATER]), Uint8Array.from([CLOUD, DRY, WATER, NODATA]))]).toEqual([CLOUD, WATER, DRY, WATER]);
  });
  it('counts where the tests disagree, inside the field', () => {
    const ai = Uint8Array.from([WATER, WATER, DRY, CLOUD, WATER]), simple = Uint8Array.from([DRY, WATER, WATER, CLOUD, DRY]);
    expect(aiDifference(ai, simple, Uint8Array.from([1, 1, 1, 1, 0]))).toEqual({ more: 1, less: 1 });
  });
  it('asks again while the server starts', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(new Response('{"detail":"loading"}', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(map)));
    vi.stubGlobal('fetch', f);
    expect((await readAiWater('S2A_x', box, undefined, 'https://ai', 1)).w).toBe(2);
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[0][0]).toBe('https://ai/water?scene=S2A_x&box=1.0,2.0,3.0,4.0');
  });
  it('passes on what the server says', async () => {
    vi.stubGlobal('fetch', async () => new Response('{"detail":"the area is too big"}', { status: 400 }));
    await expect(readAiWater('S2A_x', box, undefined, 'https://ai')).rejects.toThrow('the area is too big');
  });
});
