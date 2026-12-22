import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('public/manifest.webmanifest', root), 'utf8'));

/** Width and height from a PNG header. */
function pngSize(path: string): [number, number] {
  const b = readFileSync(new URL(path, root));
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('installable on a phone', () => {
  it('has what Chrome and Android need to offer "Install app"', () => {
    expect(manifest.id).toBeTruthy();
    expect(manifest.start_url).toBe('./');
    expect(manifest.display).toBe('standalone');
    const any = manifest.icons.filter((i: { purpose?: string }) => (i.purpose ?? 'any').split(' ').includes('any'));
    expect(any.map((i: { sizes: string }) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
  });

  it('keeps the home-screen (maskable) icon separate from the plain one', () => {
    for (const i of manifest.icons) expect(i.purpose === 'any' || i.purpose === 'maskable').toBe(true);
    expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
  });

  it('icon files are the sizes the manifest says', () => {
    for (const i of manifest.icons) {
      const [w, h] = pngSize(`public/${i.src}`);
      expect(`${w}x${h}`).toBe(i.sizes);
    }
  });

  it('index.html sets the phone viewport and links the manifest', () => {
    const html = readFileSync(new URL('index.html', root), 'utf8');
    expect(html).toMatch(/name="viewport" content="width=device-width, initial-scale=1"/);
    expect(html).toMatch(/rel="manifest"/);
    expect(html).toMatch(/rel="apple-touch-icon"/);
  });
});
