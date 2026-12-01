import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeDetail, makeTileable, normaliseMean, normalFromHeight } from '../../scripts/texture-math';
import type { Manifest } from '../../src/render/voxel-textures';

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

describe('build-textures on fixtures', () => {
  let root: string;
  let build: ReturnType<typeof run>;
  const swatch = [24, 83, 151];
  const run = (script = 'build-textures.ts') => spawnSync(process.execPath,
    [...(script.endsWith('.ts') ? [resolve('node_modules/tsx/dist/cli.mjs')] : []), resolve(root, 'scripts', script)],
    { cwd: root, encoding: 'utf8' });
  const readManifest = (): Manifest => JSON.parse(readFileSync(resolve(root, 'public/tex/voxel-textures.json'), 'utf8'));
  const imagePath = (stem: string, index: number) => resolve(root, 'public/tex/voxel',
    `${stem}-${String(index).padStart(2, '0')}.webp`);

  beforeAll(async () => {
    root = mkdtempSync(resolve(tmpdir(), 'voxel-textures-'));
    writeFileSync(resolve(root, 'package.json'), '{"type":"module"}');
    symlinkSync(resolve('node_modules'), resolve(root, 'node_modules'), 'dir');
    for (const file of ['scripts/build-textures.ts', 'scripts/texture-math.ts', 'scripts/gen-textures.mjs',
      'src/render/voxel-textures.ts', 'src/voxel/materials.ts']) {
      mkdirSync(resolve(root, dirname(file)), { recursive: true });
      copyFileSync(resolve(file), resolve(root, file));
    }
    for (const dir of ['src/voxel/surfaces', 'scripts/texture-sources.d', 'data/tex-src/gen', 'data/texture-refs/logos']) {
      mkdirSync(resolve(root, dir), { recursive: true });
    }
    writeFileSync(resolve(root, 'src/voxel/surfaces/index.ts'), `export const SURFACES = [
      { name: 'UnbuiltGlass', base: 'Glass', colour: 'absolute', rgb: [9, 24, 42], tile: 3, roughness: 0.1, metalness: 0 },
    ];`);
    writeFileSync(resolve(root, 'scripts/texture-sources.json'), JSON.stringify({ scanned: { Stone: 'missing' }, generated: {} }));
    writeFileSync(resolve(root, 'scripts/texture-sources.d/fixture.json'), JSON.stringify({
      generated: { 'fixture-glass': {
        surface: 'fixture', description: 'Glass', colour: 'absolute', span: 12, normalStrength: 2,
      } },
      logos: { 'logo-fixture': { src: 'logos/ink.png' } },
    }));
    await sharp({ create: { width: 16, height: 8, channels: 3,
      background: { r: swatch[0], g: swatch[1], b: swatch[2] } } }).png().toFile(resolve(root, 'data/tex-src/gen/fixture.png'));
    const ink = Buffer.alloc(16 * 8 * 4);
    for (let i = 0; i < ink.length; i += 4) ink.set([240, 230, 220, (i / 4) % 16 < 8 ? 73 : 255], i);
    await sharp(ink, { raw: { width: 16, height: 8, channels: 4 } }).png().toFile(resolve(root, 'data/texture-refs/logos/ink.png'));
    build = run();
  }, 60_000);

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('an absolute swatch round-trips its colour within 3, and its mean is recorded', async () => {
    expect(build.status, build.stderr).toBe(0);
    const { layers } = readManifest();
    const index = layers.findIndex((layer) => layer.name === 'fixture-glass');
    expect(layers[index]).toEqual({ name: 'fixture-glass', colour: 'absolute', mean: swatch });
    const file = imagePath('albedo', index);
    expect(readFileSync(file).toString('ascii', 12, 16)).toBe('VP8 '); // Opaque lossy WebP image chunk.
    const data = await sharp(file).raw().toBuffer();
    for (const [channel, value] of swatch.entries()) expect(Math.abs(data[channel] - value)).toBeLessThanOrEqual(3);
  });

  it('a missing absolute swatch retains the zero-alpha marker', async () => {
    expect(build.status, build.stderr).toBe(0);
    const index = readManifest().layers.findIndex((layer) => layer.name === 'UnbuiltGlass');
    const data = await sharp(imagePath('albedo', index)).ensureAlpha().raw().toBuffer();
    expect(data.every((byte, i) => i % 4 !== 3 || byte === 0)).toBe(true);
  });

  it('a logo PNG\'s alpha equals its ink coverage, with padding, and its aspect is recorded', async () => {
    expect(build.status, build.stderr).toBe(0);
    const { logos } = readManifest();
    expect(logos.layers).toEqual([{ name: 'logo-fixture', aspect: 2, mean: [240, 230, 220] }]);
    const { data, info } = await sharp(imagePath('logo', 0)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([logos.width, logos.height, 4]);
    expect(logos.pad).toBeGreaterThanOrEqual(8);
    const alpha = (x: number, y: number) => data[(y * info.width + x) * 4 + 3];
    const y = info.height / 2;
    expect(alpha(info.width / 2 - 300, y)).toBe(73);
    expect(alpha(info.width / 2 + 300, y)).toBe(255);
    expect(alpha(info.width / 2, logos.pad - 1)).toBe(0);
    expect(alpha(logos.pad - 1, y)).toBe(0);
    expect(alpha(info.width - logos.pad, y)).toBe(0);
    expect(alpha(info.width / 2, info.height - logos.pad)).toBe(0);
  });

  it('a missing scanned input gives a neutral layer', async () => {
    expect(build.status, build.stderr).toBe(0);
    const { layers } = readManifest();
    const index = layers.findIndex((layer) => layer.name === 'Stone');
    for (const stem of ['albedo', 'normal']) {
      const data = await sharp(imagePath(stem, index)).ensureAlpha().raw().toBuffer();
      expect([...data.subarray(0, 4)]).toEqual([128, 128, 128, 255]);
      expect(data.every((byte, i) => byte === (i % 4 === 3 ? 255 : 128))).toBe(true);
    }
  });

  it('fragments merge, and a duplicate key fails', () => {
    const gen = run('gen-textures.mjs');
    expect(gen.status, gen.stderr).toBe(0);
    expect(gen.stdout).toContain('skip fixture (present)');
    expect(readManifest().layers.map((layer) => layer.name)).toContain('fixture-glass');
    const duplicate = resolve(root, 'scripts/texture-sources.d/duplicate.json');
    writeFileSync(duplicate, JSON.stringify({ generated: { Stone: {} } }));
    try {
      for (const script of ['build-textures.ts', 'gen-textures.mjs']) {
        const result = run(script);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toMatch(/duplicate.*Stone/i);
      }
    } finally {
      rmSync(duplicate);
    }
  });

  it('stale layer files are removed', () => {
    expect(build.status, build.stderr).toBe(0);
    const { layers, logos } = readManifest();
    const stale = [imagePath('albedo', layers.length), imagePath('normal', layers.length), imagePath('logo', logos.layers.length)];
    for (const file of stale) writeFileSync(file, '');
    truncateSync(stale[0], 70 * 1024 ** 2);
    const other = resolve(dirname(stale[0]), 'other.webp');
    writeFileSync(other, 'keep');
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(stale.every((file) => !existsSync(file))).toBe(true);
    expect(existsSync(imagePath('albedo', layers.length - 1))).toBe(true);
    expect(existsSync(imagePath('normal', layers.length - 1))).toBe(true);
    expect(existsSync(imagePath('logo', logos.layers.length - 1))).toBe(true);
    expect(readFileSync(other, 'utf8')).toBe('keep');
  }, 60_000);

  it('over 70 MiB in public/tex/ the run exits non-zero', () => {
    expect(build.status, build.stderr).toBe(0);
    const staleDir = resolve(root, 'public/tex/stale');
    mkdirSync(staleDir);
    const staleFile = resolve(staleDir, 'previous-build.webp');
    writeFileSync(staleFile, '');
    truncateSync(staleFile, 70 * 1024 ** 2);
    const result = run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/70 MiB.*budget|budget.*70 MiB/);
  }, 60_000);
});
