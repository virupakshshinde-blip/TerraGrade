import { describe, expect, it } from 'vitest';
import { boxMean, classifyRadar, listRadar, radarFromItem, radarToken, S1_HOST } from '../src/core/radar';
import { DRY, NODATA, WATER } from '../src/core/flood';
import { autoPick, SceneRow } from '../src/ui/FloodPanel';
import { CSP } from '../vite.config';

const item = (id: string, time: string, orbit: number, host = S1_HOST) => ({
  id, properties: { datetime: time, 'proj:epsg': 32643, 'sat:relative_orbit': orbit, 'sat:orbit_state': 'descending' },
  assets: { vv: { href: `${host}/${id}/iw-vv.rtc.tiff` }, vh: { href: `${host}/${id}/iw-vh.rtc.tiff` } },
});
const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
const p = (db: number) => 10 ** (db / 10);

describe('radar pictures', () => {
  it('asks for the point and dates, keeps one picture per pass, oldest first', async () => {
    let sent: Record<string, unknown> = {};
    const got = await listRadar(75.88, 29.83, '2023-07-01', '2023-07-31', async (_u, init) => {
      sent = JSON.parse(String(init!.body));
      return answer({ features: [item('c', '2023-07-29T01:00:48Z', 34), item('a', '2023-07-12T00:52:20Z', 136), item('a2', '2023-07-12T00:52:45Z', 136)] });
    });
    expect(got.map((s) => s.id)).toEqual(['a', 'c']);
    expect(got[1]).toMatchObject({ date: '2023-07-29', epsg: 32643, orbit: 34, pass: 'descending', cloud: 0 });
    expect(sent).toMatchObject({ collections: ['sentinel-1-rtc'], intersects: { type: 'Point', coordinates: [75.88, 29.83] }, datetime: '2023-07-01T00:00:00Z/2023-07-31T23:59:59Z' });
  });
  it('refuses backwards or very long date ranges and passes on a failed answer', async () => {
    const none = async () => answer({ features: [] });
    await expect(listRadar(75, 30, '2023-08-01', '2023-07-01', none)).rejects.toThrow('start date');
    await expect(listRadar(75, 30, '2021-01-01', '2023-07-01', none)).rejects.toThrow('12 months');
    await expect(listRadar(75, 30, '2023-07-01', '2023-07-31', async () => answer({}, 503))).rejects.toThrow('503');
  });
  it('drops a picture that is one-channel or stored anywhere else, so the token never leaves the known store', () => {
    expect(radarFromItem(item('x', '2023-07-29T01:00:48Z', 34, 'https://evil.example'))).toBeNull();
    const one = item('x', '2023-07-29T01:00:48Z', 34);
    expect(radarFromItem({ ...one, assets: { vv: one.assets.vv } })).toBeNull();
  });
  it('asks for the token once while it is good, and again when it is about to run out', async () => {
    let n = 0;
    const f = async () => answer({ token: `t${++n}`, 'msft:expiry': '2026-12-22T17:00:00Z' });
    const at = Date.parse('2026-12-22T16:15:00Z');
    expect(await Promise.all([radarToken(f, at), radarToken(f, at)])).toEqual(['t1', 't1']);
    expect(await radarToken(f, at + 60e3)).toBe('t1');
    expect(await radarToken(f, Date.parse('2026-12-22T16:57:00Z'))).toBe('t2');
  });
  it('is allowed by the site security policy', () => {
    expect(CSP).toContain('https://planetarycomputer.microsoft.com');
    expect(CSP).toContain(S1_HOST);
  });
});

describe('water from radar', () => {
  it('averages power over the box and leaves out no-data', () => {
    const m = boxMean([1, 3, -32768, 5], 4, 1, 1);
    expect([m[0], m[1], m[3]]).toEqual([2, 2, 5]);
    expect(m[2]).toBeNaN();
  });
  it('needs both channels dark; no-data stays unseen', () => {
    const w = 40, h = 10, vv = new Float32Array(w * h), vh = new Float32Array(w * h);
    // four 10-pixel strips: water, smooth dry soil (VV dark only), crops, no data
    const V = [p(-20), p(-17), p(-9), -32768], H = [p(-27), p(-17), p(-16), -32768];
    for (let k = 0; k < w * h; k++) { const s = Math.floor((k % w) / 10); vv[k] = V[s]; vh[k] = H[s]; }
    const c = classifyRadar(vv, vh, w, h), row = 5 * w;
    expect([c[row + 4], c[row + 14], c[row + 25], c[row + 35]]).toEqual([WATER, DRY, DRY, NODATA]);
  });
});

describe('picking radar pictures', () => {
  const row = (id: string, orbit: number, water: number): SceneRow => ({ scene: radarFromItem(item(id, '2023-05-01T00:00:00Z', orbit))!, state: 'ok', clear: 1, water });
  it('takes the dry picture from the same orbit as the flood picture when there is one', () => {
    const rows = [row('other', 27, 0), row('same', 34, 0.02)];
    expect(autoPick(rows, 'dry')).toBe('other');
    expect(autoPick(rows, 'dry', 34)).toBe('same');
    expect(autoPick(rows, 'dry', 100)).toBe('other');
  });
});
