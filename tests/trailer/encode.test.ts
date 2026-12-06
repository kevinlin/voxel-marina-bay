import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FrameEncoder, contactSheetRows, encodeArgs, ffprobeStreams, sha256 } from '../../trailer/encode';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'trailer-encode-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const solid = (r: number, g: number, b: number, w = 64, h = 36) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r, g, b } } }).png().toBuffer();

/** The Y plane of the first frame, as the encoded file decodes it (limited range 16..235). */
function lumaOf(file: string): number {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'extractplanes=y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 20 });
  return raw[0];
}

describe('encodeArgs', () => {
  const args = encodeArgs({ out: 'clip.mp4', fps: 30 }).join(' ');

  it('encodes H.264 at CRF 10 in yuv420p', () => {
    expect(args).toContain('-c:v libx264');
    expect(args).toContain('-crf 10');
    expect(args).toContain('-pix_fmt yuv420p');
  });

  it('converts RGB to YUV with the BT.709 matrix (ffmpeg defaults to BT.601) and tags the stream BT.709', () => {
    expect(args).toContain('scale=out_color_matrix=bt709:out_range=tv');
    expect(args).toContain('-color_primaries bt709');
    expect(args).toContain('-color_trc bt709');
    expect(args).toContain('-colorspace bt709');
  });

  it('reads PNGs from stdin at the clip frame rate', () => {
    expect(args).toContain('-f image2pipe');
    expect(args).toContain('-framerate 30');
    expect(args).toContain('-i pipe:0');
  });
});

describe('contactSheetRows', () => {
  it('fits two tiles per second of clip into the grid', () => {
    expect(contactSheetRows(6, 6)).toBe(2); // 12 tiles over 6 columns
    expect(contactSheetRows(13, 6)).toBe(5); // 26 tiles
    expect(contactSheetRows(0.5, 6)).toBe(1);
  });

  it('fits one tile per second when asked for 1 fps', () => {
    expect(contactSheetRows(95, 12, 1)).toBe(8); // 95 tiles over 12 columns
    expect(contactSheetRows(95, 12)).toBe(16); // 190 tiles at the default 2 fps
    expect(contactSheetRows(0.4, 12, 1)).toBe(1);
  });
});

describe.skipIf(!hasFfmpeg)('FrameEncoder with ffmpeg', () => {
  it('writes a clip tagged BT.709 with the frames it was given', async () => {
    const out = path.join(dir, 'tagged.mp4');
    const enc = new FrameEncoder({ out, fps: 30 });
    const png = await solid(255, 0, 0);
    for (let i = 0; i < 6; i++) await enc.write(png);
    const { frames } = await enc.finish();
    expect(frames).toBe(6);

    const probe = await ffprobeStreams(out);
    const v = probe.streams[0];
    expect(v).toMatchObject({ codec_name: 'h264', pix_fmt: 'yuv420p', width: 64, height: 36, color_space: 'bt709', color_primaries: 'bt709', color_transfer: 'bt709', color_range: 'tv' });
    expect(v.r_frame_rate).toBe('30/1');
    expect(v.nb_frames).toBe('6');
  });

  it('uses the BT.709 matrix: pure red has luma 63 (BT.601 would give 82), pure green 173 (not 145)', async () => {
    const red = path.join(dir, 'red.mp4');
    const green = path.join(dir, 'green.mp4');
    for (const [file, rgb] of [[red, [255, 0, 0]], [green, [0, 255, 0]]] as const) {
      const enc = new FrameEncoder({ out: file, fps: 30 });
      const png = await solid(rgb[0], rgb[1], rgb[2]);
      for (let i = 0; i < 3; i++) await enc.write(png);
      await enc.finish();
    }
    expect(Math.abs(lumaOf(red) - 63)).toBeLessThanOrEqual(3);
    expect(Math.abs(lumaOf(green) - 173)).toBeLessThanOrEqual(3);
  });

  it('rejects with ffmpeg\'s own message when it is fed something that is not a PNG', async () => {
    const enc = new FrameEncoder({ out: path.join(dir, 'bad.mp4'), fps: 30 });
    await enc.write(Buffer.from('not a png at all'.repeat(100)));
    await expect(enc.finish()).rejects.toThrow(/ffmpeg/i);
  });

  it('survives many frames without stalling on back-pressure', async () => {
    const out = path.join(dir, 'many.mp4');
    const enc = new FrameEncoder({ out, fps: 60 });
    const png = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer();
    for (let i = 0; i < 90; i++) await enc.write(png);
    expect((await enc.finish()).frames).toBe(90);
  }, 60_000);
});

describe('sha256', () => {
  it('hashes a file', async () => {
    const out = path.join(dir, 'hash.txt');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(out, 'abc');
    expect(await sha256(out)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect((await readFile(out)).length).toBe(3);
  });
});
