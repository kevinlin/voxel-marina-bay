// Renders the real card template in headless Chrome at 1280x720 (half of 2560x1440, so one design pixel is half a pixel)
// and measures the PNGs: where the lower-left cards sit, the scrim behind them, and what the end card is made of.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderCards } from '../../trailer/cards/render';
import { cardChain } from '../../trailer/graph';
import { ffmpeg } from '../../trailer/media';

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
/** Bounding box of the pixels at least `alpha` opaque: the glyphs, not their soft shadow or the scrim (together those never pass 191). */
const inkBox = (p: Pixels, alpha = 200) => {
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
    { file: 'bill-%d.png', kind: 'bill', texts: ['S$0', 'S$6,520,503,460'] },
    { file: 'end-bg.png', kind: 'end-bg', frame: path.join(dir, 'frame.png') },
    { file: 'end.png', kind: 'end' },
    { file: 'caption.png', kind: 'caption', text: 'NS Square' },
    { file: 'slate.png', kind: 'slate', title: 'N1', sub: 'NS Square arc', note: 'Slate: no footage for this window yet. 6.0 s.' },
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
    const box = inkBox(await read(path.join(dir, 'bill-001.png')));
    expect(box.right).toBeLessThan(W * 0.75);
  });
});

describe('the scrim behind the lower-left cards', () => {
  // navy #0b1220 at 45% over the text, to the picture's left and bottom edges, easing to nothing 900 px (1440p) above and to the right of it
  const REACH = 900 * SCALE;
  const FULL = Math.round(0.45 * 255);
  const alphaAt = (p: Pixels, x: number, y: number) => px(p, Math.max(0, Math.min(p.width - 1, Math.round(x))), Math.max(0, Math.min(p.height - 1, Math.round(y))))[3];

  it.each([['mayhem.png', 'Max mayhem.'], ['breaks.png', 'Everything breaks.'], ['bill-001.png', 'the damage bill']])('puts the same navy scrim behind %s (%s)', async (file) => {
    const card = await read(path.join(dir, file));
    const ink = inkBox(card);
    // darkest in the corner: navy, 45%
    const [r, g, b, a] = px(card, 3, H - 4);
    expect(Math.abs(a - FULL)).toBeLessThanOrEqual(4);
    expect(r).toBeLessThanOrEqual(16); expect(g).toBeLessThanOrEqual(24); expect(b).toBeLessThanOrEqual(40);
    expect(b).toBeGreaterThanOrEqual(24);
    // full strength at the text, from its left edge to the end of the line
    const mid = (ink.top + ink.bottom) / 2;
    expect(alphaAt(card, ink.left - 20, mid)).toBeGreaterThanOrEqual(FULL - 4);
    expect(alphaAt(card, ink.right - 10, ink.bottom + 8)).toBeGreaterThanOrEqual(FULL - 6);
    // easing out to the right: about half strength half-way, nothing at the reach
    const half = alphaAt(card, ink.right + REACH / 2, mid);
    expect(half).toBeGreaterThan(FULL * 0.3); expect(half).toBeLessThan(FULL * 0.7);
    // (the text box ends a little past the ink; the damage bill is so wide that its reach runs off the picture, so there is nothing to sample)
    if (ink.right + REACH + 30 < W) expect(alphaAt(card, ink.right + REACH + 30, mid)).toBeLessThanOrEqual(2);
    // and nothing in the far top-right corner of the picture
    expect(alphaAt(card, W - 3, 3)).toBe(0);
  });

  it('eases out upward too: about half strength half the reach above the text, nothing at the reach', async () => {
    const card = await read(path.join(dir, 'mayhem.png'));
    const ink = inkBox(card);
    const half = alphaAt(card, ink.left + 40, ink.top - REACH / 2);
    expect(half).toBeGreaterThan(FULL * 0.25); expect(half).toBeLessThan(FULL * 0.75);
    expect(alphaAt(card, ink.left + 40, ink.top - REACH - 16)).toBeLessThanOrEqual(2);
  });

  it('keeps the bill\'s scrim as wide at "S$0" as at the final number, so it does not grow with the count-up', async () => {
    const first = await read(path.join(dir, 'bill-000.png'));
    const last = await read(path.join(dir, 'bill-001.png'));
    const lastInk = inkBox(last);
    const y = (lastInk.top + lastInk.bottom) / 2;
    for (const x of [lastInk.right + 30, lastInk.right + REACH / 2]) { // beyond the digits, where "S$0" has no ink either
      expect(Math.abs(alphaAt(first, x, y) - alphaAt(last, x, y))).toBeLessThanOrEqual(3);
    }
    expect(inkBox(first).right).toBeLessThan(lastInk.right - 300 * SCALE); // the digits really were narrower
  });

  it('is the same scrim under every card: the three corners match', async () => {
    const corner = await Promise.all(['mayhem.png', 'breaks.png', 'bill-000.png', 'bill-001.png'].map(async (f) => px(await read(path.join(dir, f)), 3, H - 4)));
    for (const c of corner) expect(c).toEqual(corner[0]);
  });

  it('fades in and out with its card: it is in the card picture, so the edit\'s fade chain takes it from clear to 45% and back', async () => {
    const out = path.join(dir, 'fade-%d.png');
    await ffmpeg([
      '-f', 'lavfi', '-i', `color=c=white:s=${W}x${H}:r=30:d=3`,
      '-loop', '1', '-framerate', '30', '-t', '2', '-i', path.join(dir, 'mayhem.png'),
      '-filter_complex', `[1:v]${cardChain(2, 0)}[c];[0:v][c]overlay=eof_action=pass:format=yuv420,select='eq(n\\,0)+eq(n\\,30)+eq(n\\,59)+eq(n\\,75)',scale=in_range=tv:in_color_matrix=bt709:out_range=pc,format=rgb24[v]`,
      '-map', '[v]', '-fps_mode', 'passthrough', out.replace('%d', '%01d'),
    ]);
    const lum = async (i: number) => px(await read(out.replace('%d', String(i))), 3, H - 4)[0];
    const [start, full, fadingOut, after] = [await lum(1), await lum(2), await lum(3), await lum(4)];
    expect(start).toBeGreaterThanOrEqual(253); // frame 0: the card is still clear
    expect(full).toBeGreaterThan(135); expect(full).toBeLessThan(160); // 45% navy over white
    expect(fadingOut).toBeGreaterThan(full + 60); // t = 1.97 s: almost gone
    expect(after).toBeGreaterThanOrEqual(253); // past the card
  });
});

describe('the place captions', () => {
  const lower = { min: 240 * SCALE, max: 300 * SCALE };

  it('sit at the title position (120 px from the left, 260 px above the bottom) in 40 px type', async () => {
    const box = inkBox(await read(path.join(dir, 'caption.png')));
    expect(box.left).toBeGreaterThanOrEqual(120 * SCALE);
    expect(box.left).toBeLessThanOrEqual(120 * SCALE + 8);
    expect(box.bottomMargin).toBeGreaterThanOrEqual(lower.min);
    expect(box.bottomMargin).toBeLessThanOrEqual(lower.max);
    // "NS Square" in Inter at 40 px: cap height about 29 px plus the descender of the q, about 38 px in all
    expect(box.bottom - box.top).toBeGreaterThan(28 * SCALE);
    expect(box.bottom - box.top).toBeLessThan(44 * SCALE);
    expect(box.right - box.left).toBeLessThan(260 * SCALE); // nine characters at 40 px, nothing like a 96 px title
  });

  it('are ink #f4f1ea with the cards\' soft shadow and no scrim', async () => {
    const card = await read(path.join(dir, 'caption.png'));
    const box = inkBox(card);
    let solid = 0, shadow = 0;
    for (let y = box.top - 12; y <= box.bottom + 12; y++) {
      for (let x = box.left - 12; x <= box.right + 12; x++) {
        const [r, g, b, a] = px(card, x, y);
        if (a >= 250) { solid++; expect(Math.abs(r - 0xf4) + Math.abs(g - 0xf1) + Math.abs(b - 0xea)).toBeLessThan(40); }
        else if (a > 8) shadow++;
      }
    }
    expect(solid).toBeGreaterThan(50);
    expect(shadow).toBeGreaterThan(solid / 2); // the soft shadow round the glyphs
    expect(px(card, 3, H - 4)[3]).toBe(0); // no scrim in the corner
    expect(px(card, box.left - 60, (box.top + box.bottom) / 2)[3]).toBe(0);
  });

  it('are set in the template as 40 px semibold Inter', async () => {
    const html = await readFile(path.resolve(__dirname, '../../trailer/cards/card.html'), 'utf8');
    expect(html).toMatch(/\.caption\s*\{[^}]*font-size:\s*calc\(40 \* var\(--px\)\)/);
    expect(html).toMatch(/body\s*\{[^}]*font-weight:\s*600/);
  });
});

describe('the slate', () => {
  it('is an opaque full picture with the window\'s name on it, so it cannot pass for footage', async () => {
    const slate = await read(path.join(dir, 'slate.png'));
    expect([slate.width, slate.height]).toEqual([W, H]);
    expect(px(slate, 3, 3)[3]).toBe(255);
    expect(px(slate, W - 4, H - 4)[3]).toBe(255);
    let light = 0;
    for (let i = 0; i < slate.data.length; i += 4) if (slate.data[i] > 200 && slate.data[i + 1] > 200) light++;
    expect(light).toBeGreaterThan(500); // there is lettering
    expect(px(slate, 3, 3).slice(0, 3).every((c) => c < 80)).toBe(true); // on a dark ground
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
    expect(px(end, 3, H - 4)[3]).toBe(0); // no lower-left scrim: the end card has its own dimmed backdrop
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
