// Renders the real card template in headless Chrome at 1280x720 (half of 2560x1440, so one design pixel is half a pixel)
// and measures the PNGs: where the lower-left cards sit, and what the end card is made of.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderCards } from '../../trailer/cards/render';

const W = 1280, H = 720;
const SCALE = H / 1440;
let dir: string;

interface Pixels { data: Buffer; width: number; height: number }
const read = async (file: string): Promise<Pixels> => {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};
const px = (p: Pixels, x: number, y: number): [number, number, number, number] => {
  const i = (y * p.width + x) * 4;
  return [p.data[i], p.data[i + 1], p.data[i + 2], p.data[i + 3]];
};
/** Bounding box of the pixels at least `alpha` opaque: the glyphs, not their soft shadow. */
const inkBox = (p: Pixels, alpha = 128) => {
  let left = p.width, right = -1, top = p.height, bottom = -1;
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      if (p.data[(y * p.width + x) * 4 + 3] >= alpha) {
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
    }
  }
  return { left, right, top, bottom, bottomMargin: p.height - 1 - bottom };
};

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'trailer-cards-'));
  // a stand-in frame of footage: red left half, blue right half
  const redHalf = await sharp({ create: { width: 640, height: 720, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer();
  await sharp({ create: { width: 1280, height: 720, channels: 3, background: { r: 0, g: 0, b: 255 } } })
    .composite([{ input: redHalf, left: 0, top: 0 }])
    .png().toFile(path.join(dir, 'frame.png'));
  await renderCards(dir, { width: W, height: H }, [
    { file: 'mayhem.png', kind: 'text', text: 'Max mayhem.' },
    { file: 'breaks.png', kind: 'text', text: 'Everything breaks.' },
    { file: 'bill-%d.png', kind: 'bill', texts: ['S$6,520,503,460'] },
    { file: 'end-bg.png', kind: 'end-bg', frame: path.join(dir, 'frame.png') },
    { file: 'end.png', kind: 'end' },
  ]);
}, 90_000);

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('the lower-left cards', () => {
  // The belt of tools runs along the bottom centre of POV shots; the cards' bottom margin is 260 px at 1440p.
  const margin = { min: 240 * SCALE, max: 300 * SCALE };
  const leftEdge = { min: 120 * SCALE, max: 120 * SCALE + 8 };

  it.each([['mayhem.png', 'a title'], ['breaks.png', 'another title'], ['bill-000.png', 'the damage bill']])('puts %s (%s) 260 px (1440p) above the bottom, 120 px from the left', async (file) => {
    const box = inkBox(await read(path.join(dir, file)));
    expect(box.bottomMargin).toBeGreaterThanOrEqual(margin.min);
    expect(box.bottomMargin).toBeLessThanOrEqual(margin.max);
    expect(box.left).toBeGreaterThanOrEqual(leftEdge.min);
    expect(box.left).toBeLessThanOrEqual(leftEdge.max);
  });

  it('keeps the long damage bill clear of the right half of the screen, so it never reaches the belt', async () => {
    const box = inkBox(await read(path.join(dir, 'bill-000.png')));
    expect(box.right).toBeLessThan(W * 0.75);
  });
});

describe('the end card', () => {
  it('is real footage dimmed under navy at 75%, scaled to fill, with no painted art', async () => {
    const bg = await read(path.join(dir, 'end-bg.png'));
    expect([bg.width, bg.height]).toEqual([W, H]);
    // 25% of the frame plus 75% of #0b1220 (11, 18, 32): red half (72, 14, 24), blue half (8, 14, 88)
    const [r, g, b, a] = px(bg, 20, 20);
    expect(a).toBe(255);
    expect(r).toBeGreaterThan(65); expect(r).toBeLessThan(80);
    expect(g).toBeGreaterThan(8); expect(g).toBeLessThan(22);
    expect(b).toBeGreaterThan(18); expect(b).toBeLessThan(32);
    const [r2, , b2] = px(bg, W - 20, H - 20);
    expect(r2).toBeLessThan(20);
    expect(b2).toBeGreaterThan(80); expect(b2).toBeLessThan(96);
  });

  it('puts the wordmark, the call to action and the URL in the middle of a transparent card, and the small print at the foot', async () => {
    const end = await read(path.join(dir, 'end.png'));
    expect(px(end, 5, 5)[3]).toBe(0);
    const box = inkBox(end);
    expect(box.left).toBeGreaterThan(W * 0.1);
    expect(box.right).toBeLessThan(W * 0.9);
    // the wordmark is the widest line of the stack: 120 px at 1440p, semibold, wider than the 96 px call to action under it
    const rowInk = (y: number) => {
      let n = 0;
      for (let x = 0; x < end.width; x++) if (px(end, x, y)[3] >= 128) n++;
      return n;
    };
    const inked = Array.from({ length: H }, (_, y) => rowInk(y) > 0);
    const bands: [number, number][] = [];
    for (let y = 0, start = -1; y <= H; y++) {
      if (inked[y] && start < 0) start = y;
      if (!inked[y] && start >= 0) { bands.push([start, y - 1]); start = -1; }
    }
    expect(bands.length).toBeGreaterThanOrEqual(4); // wordmark, call to action, URL, small print
    expect(bands[0][1] - bands[0][0]).toBeGreaterThan(40 * SCALE * 1.5); // the wordmark's glyphs are tall
    expect(bands.at(-1)![0]).toBeGreaterThan(H * 0.9); // the small print is at the foot
  });

  it('does not use the painted key art', async () => {
    expect(await readFile(path.resolve(__dirname, '../../trailer/cards/card.html'), 'utf8')).not.toMatch(/title\.webp|<img/);
  });
});
