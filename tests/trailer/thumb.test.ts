// The thumbnail tool's pure parts (trailer/thumb.ts): compositing a lettering over a real frame, the outside-mask diff that
// proves the frame is untouched, placement, the spend guard for the paid OpenAI calls, and the request that carries only text.
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  CAPS, LETTERING, MODEL, alphaBounds, buildRequest, checkSpend, cleanCutout, compositeOver, diffOutsideMask, dilateMask, fitInBox, isTransparentCutout,
  parseLedger, readOpenAiKey, renderOverlays, usageUsd, worstCaseUsd, type OverlaySpec, type Raster,
} from '../../trailer/thumb';

/** A raster filled by `fill(x, y)`. */
const make = (width: number, height: number, channels: 3 | 4, fill: (x: number, y: number) => number[]): Raster => {
  const data = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(fill(x, y), (y * width + x) * channels);
  return { width, height, channels, data };
};
const pixel = (r: Raster, x: number, y: number) => Array.from(r.data.slice((y * r.width + x) * r.channels, (y * r.width + x + 1) * r.channels));
const scatter = (x: number, y: number) => [(x * 37 + y * 11) % 256, (x * 5 + y * 91) % 256, (x * 123 + y * 7) % 256];

describe('compositeOver', () => {
  it('leaves every pixel the overlay does not cover byte-for-byte as it was, and marks only covered pixels in the mask', () => {
    const base = make(8, 6, 3, scatter);
    // a 4x3 overlay at (2,1): opaque red on its left column, 50% blue in the middle, transparent (with garbage colour) elsewhere
    const overlay = make(4, 3, 4, (x) => (x === 0 ? [255, 0, 0, 255] : x === 1 ? [0, 0, 255, 128] : [9, 9, 9, 0]));
    const { image, mask } = compositeOver(base, overlay, 2, 1);

    for (let y = 0; y < base.height; y++) {
      for (let x = 0; x < base.width; x++) {
        const covered = x >= 2 && x <= 3 && y >= 1 && y <= 3;
        expect(mask[y * base.width + x], `mask at ${x},${y}`).toBe(covered ? 1 : 0);
        if (!covered) expect(pixel(image, x, y), `pixel at ${x},${y}`).toEqual(pixel(base, x, y));
      }
    }
    expect(pixel(image, 2, 1)).toEqual([255, 0, 0]);
  });

  it('blends a partly transparent pixel as over, rounded', () => {
    const base = make(1, 1, 3, () => [100, 200, 40]);
    const overlay = make(1, 1, 4, () => [200, 0, 255, 128]);
    const { image } = compositeOver(base, overlay, 0, 0);
    const mix = (o: number, b: number) => Math.round((o * 128 + b * (255 - 128)) / 255);
    expect(pixel(image, 0, 0)).toEqual([mix(200, 100), mix(0, 200), mix(255, 40)]);
  });

  it('clips an overlay that hangs over the edge and does not touch the base it was given', () => {
    const base = make(4, 4, 3, () => [10, 20, 30]);
    const before = Uint8Array.from(base.data);
    const overlay = make(3, 3, 4, () => [255, 255, 255, 255]);
    const { image, mask } = compositeOver(base, overlay, -1, 2);
    expect(Array.from(mask).reduce((a, b) => a + b, 0)).toBe(2 * 2); // columns 0..1, rows 2..3
    expect(pixel(image, 0, 2)).toEqual([255, 255, 255]);
    expect(pixel(image, 2, 2)).toEqual([10, 20, 30]);
    expect(Array.from(base.data)).toEqual(Array.from(before));
  });

  it('refuses a base with an alpha channel or an overlay without one', () => {
    expect(() => compositeOver(make(2, 2, 4, () => [0, 0, 0, 255]), make(1, 1, 4, () => [0, 0, 0, 0]), 0, 0)).toThrow(/RGB/);
    expect(() => compositeOver(make(2, 2, 3, () => [0, 0, 0]), make(1, 1, 3, () => [0, 0, 0]), 0, 0)).toThrow(/RGBA/);
  });
});

describe('diffOutsideMask', () => {
  const source = make(10, 10, 3, scatter);
  const mask = new Uint8Array(100);
  for (let y = 3; y < 6; y++) for (let x = 3; x < 6; x++) mask[y * 10 + x] = 1;

  it('reports nothing when the output equals the source', () => {
    expect(diffOutsideMask(source, source, mask)).toMatchObject({ outsidePixels: 91, differing: 0, share: 0, maxDiff: 0 });
  });

  it('ignores any change inside the mask', () => {
    const output: Raster = { ...source, data: Uint8Array.from(source.data) };
    output.data[(4 * 10 + 4) * 3] = 255 - output.data[(4 * 10 + 4) * 3];
    expect(diffOutsideMask(source, output, mask).differing).toBe(0);
  });

  it('counts a changed pixel outside the mask once, whatever channels moved, and reports the largest channel difference', () => {
    const output: Raster = { ...source, data: Uint8Array.from(source.data) };
    const at = (x: number, y: number) => (y * 10 + x) * 3;
    output.data[at(0, 0)] = Math.min(255, source.data[at(0, 0)] + 7);
    output.data[at(0, 0) + 1] = Math.max(0, source.data[at(0, 0) + 1] - 3);
    output.data[at(9, 9) + 2] = source.data[at(9, 9) + 2] ^ 0x10; // 16 apart
    const d = diffOutsideMask(source, output, mask);
    expect(d.differing).toBe(2);
    expect(d.share).toBeCloseTo(2 / 91, 10);
    expect(d.maxDiff).toBe(16);
  });

  it('refuses rasters of different sizes', () => {
    expect(() => diffOutsideMask(source, make(9, 10, 3, scatter), mask)).toThrow(/size/);
  });
});

describe('dilateMask', () => {
  it('grows the mask by a square radius and stops at the edges', () => {
    const mask = new Uint8Array(25);
    mask[2 * 5 + 2] = 1;
    const grown = dilateMask(mask, 5, 5, 1);
    expect(Array.from(grown).reduce((a, b) => a + b, 0)).toBe(9);
    expect(grown[1 * 5 + 1]).toBe(1);
    expect(grown[0]).toBe(0);
    const corner = new Uint8Array(25);
    corner[0] = 1;
    expect(Array.from(dilateMask(corner, 5, 5, 2)).reduce((a, b) => a + b, 0)).toBe(9);
  });
});

describe('alphaBounds', () => {
  it('finds the box of pixels with any alpha, and null for an empty cut-out', () => {
    const cut = make(10, 8, 4, (x, y) => (x >= 2 && x <= 5 && y >= 3 && y <= 4 ? [1, 2, 3, 200] : [0, 0, 0, 0]));
    expect(alphaBounds(cut)).toEqual({ left: 2, top: 3, width: 4, height: 2 });
    expect(alphaBounds(make(3, 3, 4, () => [0, 0, 0, 0]))).toBeNull();
  });
});

describe('fitInBox', () => {
  const box = { x: 100, y: 50, width: 400, height: 200 };
  it('scales to the box width when the content is wide, and centres or aligns it', () => {
    const fit = fitInBox({ width: 800, height: 200 }, box, 'center');
    expect(fit).toMatchObject({ width: 400, height: 100, left: 100, top: 100 });
    expect(fitInBox({ width: 800, height: 200 }, box, 'top-left')).toMatchObject({ left: 100, top: 50 });
    expect(fitInBox({ width: 800, height: 200 }, box, 'bottom-right')).toMatchObject({ left: 100, top: 150 });
  });
  it('scales to the box height when the content is tall', () => {
    const fit = fitInBox({ width: 200, height: 400 }, box, 'top-right');
    expect(fit).toMatchObject({ width: 100, height: 200, left: 400, top: 50 });
    expect(fit.scale).toBeCloseTo(0.5, 10);
  });
});

describe('isTransparentCutout', () => {
  it('accepts a lettering on a transparent background and rejects an opaque picture', () => {
    const lettering = make(20, 10, 4, (x, y) => (x >= 5 && x < 15 && y >= 3 && y < 7 ? [255, 179, 71, 255] : [0, 0, 0, 0]));
    expect(isTransparentCutout(lettering).ok).toBe(true);
    expect(isTransparentCutout(make(20, 10, 4, () => [255, 255, 255, 255])).ok).toBe(false);
    expect(isTransparentCutout(make(20, 10, 3, () => [255, 255, 255])).ok).toBe(false);
  });

  it('treats the faint alpha a generator leaves in the background (1 to 4 of 255) as clear, but not a visible haze', () => {
    const lettering = (haze: number) => make(20, 10, 4, (x, y) => (x >= 5 && x < 15 && y >= 3 && y < 7 ? [255, 179, 71, 253] : [2, 2, 1, haze]));
    expect(isTransparentCutout(lettering(1)).ok).toBe(true); // what gpt-image-2.5-sunburst actually returned: 1 in two corners
    expect(isTransparentCutout(lettering(4)).ok).toBe(true);
    expect(isTransparentCutout(lettering(40)).ok).toBe(false);
  });
});

describe('cleanCutout', () => {
  it('clears the faint haze and makes the near-opaque solid, and leaves real edges alone', () => {
    const cut = make(3, 1, 4, (x) => (x === 0 ? [1, 2, 3, 3] : x === 1 ? [4, 5, 6, 253] : [7, 8, 9, 120]));
    expect(cleanCutout(cut)).toEqual({ hazeCleared: 1, madeSolid: 1 });
    expect([pixel(cut, 0, 0)[3], pixel(cut, 1, 0)[3], pixel(cut, 2, 0)[3]]).toEqual([0, 255, 120]);
  });
});

describe('the spend guard', () => {
  const pre = (worst: number, ts = '2026-12-05T00:00:00.000Z') => JSON.stringify({ ts, service: 'openai-images', purpose: 'p', model: MODEL, size: '1536x1024', quality: 'high', worstCaseUsd: worst });
  const post = (usedUsd: number | null, outcome = 'ok') => JSON.stringify({ ts: 't', requestId: 'req_1', outcome, usage: null, usedUsd });
  const ledger = (...lines: string[]) => parseLedger(lines.join('\n'));

  it('prices the worst case from the published image price with a safety factor, under the per-call limit', () => {
    const worst = worstCaseUsd(MODEL, '1536x1024', 'high');
    expect(worst).toBeGreaterThan(0.165 * 2); // the published high-quality price for this size, with margin
    expect(worst).toBeLessThanOrEqual(CAPS.perCallUsd);
    expect(worstCaseUsd(MODEL, '1536x1024', 'low')).toBeLessThan(worst);
    expect(() => worstCaseUsd(MODEL, '7x7', 'high')).toThrow(/no published price/);
    expect(() => worstCaseUsd('some-other-model', '1536x1024', 'high')).toThrow(/no published price/);
  });

  it('allows a call on an empty ledger and counts what finished calls really used', () => {
    expect(checkSpend([], 0.85)).toMatchObject({ ok: true, used: 0, unresolved: 0 });
    const v = checkSpend(ledger(pre(0.85), post(0.17)), 0.85);
    expect(v).toMatchObject({ ok: true, used: 0.17 });
  });

  it('refuses a call whose own worst case is over the per-call limit', () => {
    const v = checkSpend([], CAPS.perCallUsd + 0.01);
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toMatch(/one call/);
  });

  it('refuses everything after a call with no recorded outcome, which counts at its worst case', () => {
    const v = checkSpend(ledger(pre(0.85)), 0.5);
    expect(v).toMatchObject({ ok: false, unresolved: 0.85 });
    expect(!v.ok && v.reason).toMatch(/no recorded outcome/);
  });

  it('counts a finished call with no measured usage at its worst case', () => {
    const v = checkSpend(ledger(pre(0.85), post(null, 'http_500')), 0.85);
    expect(v).toMatchObject({ ok: true, used: 0.85 });
  });

  it('refuses a seventh call, failed ones included', () => {
    const six = Array.from({ length: 6 }, () => [pre(0.85), post(0)]).flat();
    const v = checkSpend(ledger(...six), 0.1);
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toMatch(/at most 6/);
  });

  it('refuses when used + unresolved + the new worst case would pass the allocation', () => {
    const five = Array.from({ length: 5 }, () => [pre(1.5), post(1.32)]).flat(); // 6.60 used
    const v = checkSpend(ledger(...five), 1.5);
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toMatch(/allocation/);
    expect(checkSpend(ledger(...five), 1.4).ok).toBe(true); // 6.60 + 1.40 = 8.00 is not over
  });

  it('rejects a ledger line that is neither a call nor an outcome', () => {
    expect(() => parseLedger('{"hello":1}')).toThrow(/neither/);
    expect(() => parseLedger(post(1))).toThrow(/no call before/);
  });

  it('turns the returned token usage into dollars at the published rates', () => {
    // $5/M text input, $8/M image input, $30/M image output
    expect(usageUsd({ input_tokens: 200, output_tokens: 5500, input_tokens_details: { text_tokens: 200, image_tokens: 0 } })).toBeCloseTo(0.001 + 0.165, 9);
    expect(usageUsd({ input_tokens: 100, output_tokens: 0 })).toBeCloseTo(100 * 8e-6, 12); // unsplit input counts at the higher rate
    expect(usageUsd(undefined)).toBeNull();
    expect(usageUsd({ input_tokens: 'x' } as never)).toBeNull();
  });
});

describe('the request to OpenAI', () => {
  it('asks for a transparent PNG from the model the docs say supports it, with a text prompt and nothing else', () => {
    for (const style of Object.values(LETTERING)) {
      const body = buildRequest(style);
      expect(body).toMatchObject({ model: MODEL, background: 'transparent', output_format: 'png', n: 1, quality: 'high' });
      expect(body.size).toBe(style.size);
      expect(Object.keys(body).sort()).toEqual(['background', 'model', 'n', 'output_format', 'prompt', 'quality', 'size']); // no image, no mask, no file
      for (const line of style.lines) expect(body.prompt).toContain(`"${line}"`); // the exact spelling is in the prompt
      expect(body.prompt).toMatch(/transparent/i);
      expect(body.prompt).toMatch(/no (other|extra) text/i);
    }
  });

  it('only letters words the trailer may claim, and the request is the same every time', () => {
    const allowed = ['BRING IT DOWN', 'EVERYTHING BREAKS'];
    for (const style of Object.values(LETTERING)) {
      expect(allowed).toContain(style.lines.join(' '));
      expect(buildRequest(style)).toEqual(buildRequest(style));
    }
  });
});

describe('the one secret', () => {
  it('reads OPENAI_API_KEY and no other line of the dotenv file', () => {
    const env = 'ELEVENLABS_API_KEY=eleven-secret\nOPENAI_API_KEY="sk-test-123"\nOTHER=zzz\n';
    expect(readOpenAiKey(env)).toBe('sk-test-123');
    expect(readOpenAiKey('ELEVENLABS_API_KEY=eleven-secret\n')).toBeUndefined();
  });
});

describe('the typography template (real Chrome)', () => {
  const spec: OverlaySpec = {
    lines: [{ text: 'BRING IT', color: 'ink' }, { text: 'DOWN', color: 'accent' }],
    box: { x: 700, y: 36, width: 540 },
    align: 'right',
    fit: 'justify',
    outline: 'navy',
    scrim: { corner: 'tr', alpha: 0.5, reachX: 0.55, reachY: 0.6 },
    wordmark: { color: 'ink' },
  };

  it('renders a 1280x720 transparent layer: lettering as wide as the box, a soft scrim only near its corner, nothing elsewhere', async () => {
    const [{ png, layout }] = await renderOverlays([spec]);
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([1280, 720, 4]);
    const at = (x: number, y: number) => Array.from(data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4));

    // each line is scaled to the box width (justify) and sits inside the frame
    for (const line of layout.lines) expect(Math.abs(line.width - spec.box.width), line.text).toBeLessThan(2);
    expect(layout.title.x).toBeGreaterThanOrEqual(0);
    expect(layout.title.x + layout.title.width).toBeLessThanOrEqual(1280);
    expect(layout.title.y + layout.title.height).toBeLessThan(720);

    // the scrim: translucent at its corner, gone far from it; the opposite corner stays fully transparent
    const corner = at(1279, 0);
    expect(corner[3]).toBeGreaterThan(0);
    expect(corner[3]).toBeLessThan(255);
    expect(at(0, 719)).toEqual([0, 0, 0, 0]);
    expect(at(320, 600)[3]).toBe(0);

    // the lettering: fully opaque ink (#f4f1ea) and accent (#ffb347) pixels exist inside their lines
    const solid = (line: { x: number; y: number; width: number; height: number }, rgb: number[]) => {
      for (let y = Math.floor(line.y); y < line.y + line.height; y++) {
        for (let x = Math.floor(line.x); x < line.x + line.width; x++) {
          const p = at(x, y);
          if (p[3] === 255 && p[0] === rgb[0] && p[1] === rgb[1] && p[2] === rgb[2]) return true;
        }
      }
      return false;
    };
    expect(solid(layout.lines[0], [0xf4, 0xf1, 0xea])).toBe(true);
    expect(solid(layout.lines[1], [0xff, 0xb3, 0x47])).toBe(true);
  }, 90_000);
});
