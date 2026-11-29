import { describe, expect, it } from 'vitest';
import { encodeDetail, makeTileable, normaliseMean, normalFromHeight } from '../../scripts/texture-math';

const W = 64;
const H = 8;

function sineHeight(): Float32Array {
  const h = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) h[y * W + x] = Math.sin((2 * Math.PI * x) / W);
  return h;
}

describe('normalFromHeight', () => {
  const n = normalFromHeight(sineHeight(), W, H, 2);
  const nx = (x: number, y = 3) => n[(y * W + x) * 2];
  const ny = (x: number, y = 3) => n[(y * W + x) * 2 + 1];

  it('tilts opposite ways on the rising and falling slope, across the wrap too', () => {
    expect(nx(0) * nx(W / 2)).toBeLessThan(0);
    expect(nx(0)).toBeLessThan(-0.1); // rising slope: normal leans back toward -x
    expect(nx(W / 2)).toBeGreaterThan(0.1);
    // wrap: x = 0 reads its left neighbour from x = W - 1, so the two slopes mirror each other exactly
    expect(nx(0)).toBeCloseTo(-nx(W / 2), 5);
  });

  it('is ~0 at the peaks and troughs', () => {
    expect(Math.abs(nx(W / 4))).toBeLessThan(0.01);
    expect(Math.abs(nx((3 * W) / 4))).toBeLessThan(0.01);
  });

  it('is ~0 at a peak that sits on the wrap seam (x = 0 and x = W - 1)', () => {
    const h = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) h[y * W + x] = Math.cos((2 * Math.PI * x) / W);
    const m = normalFromHeight(h, W, H, 2);
    expect(Math.abs(m[(3 * W + 0) * 2])).toBeLessThan(1e-6); // clamping instead of wrapping would give ~ -0.1
    // the two texels either side of the seam are mirror images
    expect(m[(3 * W + 1) * 2]).toBeCloseTo(-m[(3 * W + W - 1) * 2], 6);
  });

  it('has no y tilt for a height that only varies along x', () => {
    for (let x = 0; x < W; x++) expect(ny(x)).toBeCloseTo(0, 6);
  });

  it('flat height gives (0, 0)', () => {
    const flat = normalFromHeight(new Float32Array(W * H).fill(0.37), W, H, 2);
    expect(flat.every((v) => v === 0)).toBe(true);
  });

  it('uses image-up as +v: height rising toward the top of the image tilts +y away', () => {
    const h = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) h[y * W + x] = Math.sin((2 * Math.PI * y) / H);
    const m = normalFromHeight(h, W, H, 2);
    // height increases with the row index (downwards in the image), so the surface faces image-up (+y) there
    expect(m[(0 * W + 0) * 2 + 1]).toBeGreaterThan(0.1);
    expect(m[((H / 2) * W + 0) * 2 + 1]).toBeLessThan(-0.1);
  });
});

describe('normaliseMean', () => {
  it('maps the mean of each channel to 1.0', () => {
    const px = 1000;
    const rgb = new Float32Array(px * 3);
    for (let i = 0; i < px; i++) {
      rgb[i * 3] = 0.1 + 0.8 * ((i * 7919) % 101) / 100;
      rgb[i * 3 + 1] = 0.02 + 0.3 * ((i * 104729) % 53) / 52;
      rgb[i * 3 + 2] = 0.5 + 0.4 * Math.sin(i);
    }
    const out = normaliseMean(rgb);
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let i = 0; i < px; i++) s += out[i * 3 + c];
      expect(Math.abs(s / px - 1)).toBeLessThan(0.002);
    }
  });
});

describe('makeTileable', () => {
  const w = 512;
  const h = 512;
  const ramp = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) ramp[(y * w + x) * 3 + c] = 0.5 * (x / (w - 1)) + 0.5 * (y / (h - 1));

  const maxDiff = (a: (i: number) => number, b: (i: number) => number, n: number) => {
    let m = 0;
    for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(a(i) - b(i)));
    return m;
  };

  it('starts with a seam on the input (so the test can fail)', () => {
    expect(maxDiff((y) => ramp[y * w * 3], (y) => ramp[(y * w + w - 1) * 3], h)).toBeGreaterThan(0.4);
  });

  it('makes left and right columns match', () => {
    const out = makeTileable(ramp, w, h, 0.5);
    expect(out.length).toBe(ramp.length);
    expect(maxDiff((y) => out[y * w * 3], (y) => out[(y * w + w - 1) * 3], h)).toBeLessThan(2 / 255);
  });

  it('makes top and bottom rows match', () => {
    const out = makeTileable(ramp, w, h, 0.5);
    expect(maxDiff((x) => out[x * 3 + 1], (x) => out[((h - 1) * w + x) * 3 + 1], w)).toBeLessThan(2 / 255);
  });
});

describe('encodeDetail', () => {
  it('maps factor 1 to the neutral byte 128', () => {
    expect(encodeDetail(1)).toBe(128);
  });
  it('rounds and clamps to a byte', () => {
    expect(encodeDetail(0)).toBe(0);
    expect(encodeDetail(-3)).toBe(0);
    expect(encodeDetail(1.5)).toBe(192);
    expect(encodeDetail(9)).toBe(255);
  });
});
