// The thumbnail tool's v2 mode (trailer/thumb.ts, handoff V8): where it reads and writes, its US$5 / 6-call allocation, the key read
// from the environment only, the title lettering that may only say the game's name, the 2 px layer mask, and v1's A5 carried over.
// v1's own tests stay in thumb.test.ts, untouched.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CAPS, LETTERING, MODE_V1, MODE_V2, MODEL, V2_LETTERING, buildImage, buildRequest, candidatesMarkdown, carryCandidate, checkSpend,
  compositeOver, diffOutsideMask, dilateMask, parseArgs, parseLedger, resolveKey, worstCaseUsd, type Candidate, type Raster,
} from '../../trailer/thumb';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const rel = (p: string) => path.relative(ROOT, p);
const inside = (child: string, parent: string) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

const make = (width: number, height: number, channels: 3 | 4, fill: (x: number, y: number) => number[]): Raster => {
  const data = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(fill(x, y), (y * width + x) * channels);
  return { width, height, channels, data };
};
const scatter = (x: number, y: number) => [(x * 37 + y * 11) % 256, (x * 5 + y * 91) % 256, (x * 123 + y * 7) % 256];

describe('v2 mode: where it reads and writes', () => {
  it('reads the final v2 capture run and writes only under thumbs-v2 and the V8 evidence folder', () => {
    expect(MODE_V2.runId).toBe('2026-12-06T06-49-54-845Z');
    expect(rel(MODE_V2.out)).toBe(path.join('trailer', 'build', 'thumbs-v2'));
    expect(rel(MODE_V2.evidence)).toBe(path.join('.handoff', 'evidence', 'V8'));
    expect(rel(MODE_V2.ledger)).toBe(path.join('.handoff', 'evidence', 'V8', 'spend.jsonl'));

    const v1Out = path.join(ROOT, 'trailer', 'build', 'thumbs');
    const runs = path.join(ROOT, 'trailer', 'build');
    for (const dir of [MODE_V2.frames, MODE_V2.letterDir, MODE_V2.records, MODE_V2.out, MODE_V2.evidence, MODE_V2.ledger, MODE_V2.pricing]) {
      expect(inside(dir, MODE_V2.out) || inside(dir, MODE_V2.evidence), `${rel(dir)} is under thumbs-v2 or V8`).toBe(true);
      expect(inside(dir, v1Out), `${rel(dir)} is not in v1's thumbs`).toBe(false);
      expect(inside(dir, path.join(runs, MODE_V2.runId)), `${rel(dir)} is not in the capture run`).toBe(false);
    }
  });

  it('leaves v1 where it was: its own run, folders, ledger and allocation', () => {
    expect(MODE_V1.runId).toBe('2026-12-05T14-38-07-625Z');
    expect(rel(MODE_V1.out)).toBe(path.join('trailer', 'build', 'thumbs'));
    expect(rel(MODE_V1.evidence)).toBe(path.join('.handoff', 'evidence', 'T8'));
    expect(MODE_V1.caps).toEqual({ totalUsd: 8, perCallUsd: 1.5, maxCalls: 6 });
    expect(CAPS).toEqual(MODE_V1.caps);
    expect(MODE_V1.key).toBe('dotenv');
  });

  it('is chosen with --v2, takes its run by default and keeps an explicit --run; v1 stays the default', () => {
    expect(parseArgs(['type'])).toMatchObject({ v2: false, run: MODE_V1.runId });
    expect(parseArgs(['type', '--v2'])).toMatchObject({ v2: true, run: MODE_V2.runId });
    expect(parseArgs(['type', '--run', 'some-run', '--v2'])).toMatchObject({ v2: true, run: 'some-run' });
    expect(parseArgs(['--v2', 'package']).command).toBe('package');
  });

  it('adds a carry step for v1\'s A5 in v2 only', () => {
    expect(parseArgs(['carry', '--v2']).command).toBe('carry');
    expect(() => parseArgs(['carry'])).toThrow();
  });
});

describe('v2 mode: the allocation of US$5 and 6 calls', () => {
  const pre = (worst: number) => JSON.stringify({ ts: 't', service: 'openai-images', purpose: 'p', model: MODEL, size: '1536x1024', quality: 'high', worstCaseUsd: worst });
  const post = (usedUsd: number | null, outcome = 'ok') => JSON.stringify({ ts: 't', requestId: 'req_1', outcome, usage: null, usedUsd });
  const ledger = (...lines: string[]) => parseLedger(lines.join('\n'));
  const worst = worstCaseUsd(MODEL, '1536x1024', 'high');

  it('is US$5 in total, at most 6 calls, and keeps v1\'s per-call limit', () => {
    expect(MODE_V2.caps).toEqual({ totalUsd: 5, perCallUsd: 1.5, maxCalls: 6 });
    expect(MODE_V2.key).toBe('env');
  });

  it('lets six calls through at their worst case, because six worst cases still fit in US$5', () => {
    const five = Array.from({ length: 5 }, () => [pre(worst), post(null, 'http_500')]).flat(); // each counts at its worst case
    expect(checkSpend(ledger(...five), worst, MODE_V2.caps)).toMatchObject({ ok: true });
  });

  it('refuses a seventh call, and refuses when used + the new worst case would pass US$5 even though v1\'s US$8 would allow it', () => {
    const six = Array.from({ length: 6 }, () => [pre(worst), post(0)]).flat();
    const seventh = checkSpend(ledger(...six), 0.1, MODE_V2.caps);
    expect(seventh.ok).toBe(false);
    expect(!seventh.ok && seventh.reason).toMatch(/at most 6/);

    const four = Array.from({ length: 4 }, () => [pre(worst), post(1.2)]).flat(); // 4.80 used
    const over = checkSpend(ledger(...four), worst, MODE_V2.caps);
    expect(over.ok).toBe(false);
    expect(!over.ok && over.reason).toMatch(/allocation/);
    expect(checkSpend(ledger(...four), worst, CAPS).ok).toBe(true); // v1's US$8 allocation would not have stopped it
  });

  it('stops all spending after a call with no recorded outcome', () => {
    const v = checkSpend(ledger(pre(worst)), 0.1, MODE_V2.caps);
    expect(v).toMatchObject({ ok: false, unresolved: worst });
  });
});

describe('v2 mode: the key comes from the environment only', () => {
  const neverRead = () => { throw new Error('a dotenv file was read'); };

  it('takes OPENAI_API_KEY from the environment and does not open a dotenv file', () => {
    expect(resolveKey('env', { OPENAI_API_KEY: 'sk-test-env' }, neverRead)).toBe('sk-test-env');
  });

  it('fails clearly when the variable is missing or empty, still without opening a dotenv file', () => {
    expect(() => resolveKey('env', {}, neverRead)).toThrow(/OPENAI_API_KEY/);
    expect(() => resolveKey('env', { OPENAI_API_KEY: '   ' }, neverRead)).toThrow(/OPENAI_API_KEY/);
    expect(() => resolveKey('env', { ELEVENLABS_API_KEY: 'other', OPENAI_KEY: 'wrong-name' }, neverRead)).toThrow(/OPENAI_API_KEY/);
  });

  it('leaves v1 reading the OPENAI_API_KEY line of .env.local, not the environment', () => {
    expect(resolveKey('dotenv', { OPENAI_API_KEY: 'from-env' }, () => 'ELEVENLABS_API_KEY=x\nOPENAI_API_KEY="from-file"\n')).toBe('from-file');
    expect(() => resolveKey('dotenv', { OPENAI_API_KEY: 'from-env' }, () => 'ELEVENLABS_API_KEY=x\n')).toThrow(/OPENAI_API_KEY/);
  });
});

describe('v2 title lettering', () => {
  it('is three new looks that spell the game\'s name and nothing else, numbered after v1\'s L1 to L3', () => {
    expect(Object.keys(V2_LETTERING)).toEqual(['L4', 'L5', 'L6']);
    expect(Object.keys(MODE_V2.letterings)).toEqual(['L4', 'L5', 'L6']);
    for (const style of Object.values(V2_LETTERING)) {
      expect(style.lines.join(' ')).toBe('VOXEL MARINA BAY');
      expect(style.prompt).toMatch(/no other text/i);
      expect(style.prompt).toMatch(/fully transparent background/i);
      for (const line of style.lines) expect(style.prompt).toContain(`"${line}"`);
    }
    for (const id of Object.keys(LETTERING)) expect(Object.keys(V2_LETTERING)).not.toContain(id);
  });

  it('asks for a transparent PNG from the same model, with a text prompt and nothing else', () => {
    for (const style of Object.values(V2_LETTERING)) {
      const body = buildRequest(style);
      expect(body).toMatchObject({ model: MODEL, background: 'transparent', output_format: 'png', n: 1, quality: 'high', size: style.size });
      expect(Object.keys(body).sort()).toEqual(['background', 'model', 'n', 'output_format', 'prompt', 'quality', 'size']);
      expect(buildRequest(style)).toEqual(buildRequest(style));
    }
  });

  it('can be generated only in v2, and v1\'s L1 to L3 only in v1: no accidental second spend on a lettering that already exists', () => {
    expect(parseArgs(['letter', 'L4', 'L5', 'L6', '--v2']).ids).toEqual(['L4', 'L5', 'L6']);
    expect(() => parseArgs(['letter', 'L1', '--v2'])).toThrow(/no lettering style L1/);
    expect(() => parseArgs(['letter', 'L4'])).toThrow(/no lettering style L4/);
    expect(parseArgs(['letter', 'L1']).ids).toEqual(['L1']);
  });

  it('keeps v1\'s letterings available to v2 read-only, from v1\'s folder', () => {
    expect(Object.keys(MODE_V2.borrowed).sort()).toEqual(['L1', 'L2', 'L3']);
    for (const dir of Object.values(MODE_V2.borrowed)) expect(rel(dir)).toBe(path.join('trailer', 'build', 'thumbs', 'lettering'));
    expect(MODE_V1.borrowed).toEqual({});
  });
});

describe('v2 mode: the candidate set', () => {
  const all = [...MODE_V2.types.map((v) => v.id), ...MODE_V2.compositions.map((v) => v.id), MODE_V2.carry.id];

  it('numbers candidates after v1\'s (T1 to T3, A1 to A6) except the carried A5, with no id twice', () => {
    expect(new Set(all).size).toBe(all.length);
    for (const v of [...MODE_V2.types, ...MODE_V2.compositions]) {
      expect(['T1', 'T2', 'T3', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6']).not.toContain(v.id);
    }
    expect(MODE_V2.carry).toMatchObject({ id: 'A5', sha256Prefix: '84adfc22' });
  });

  it('uses only frames of the v2 run\'s sessions N and C, from at most four source frames, and only C3 and N2 are required', () => {
    const frames = [...MODE_V2.types.map((v) => v.frame), ...MODE_V2.compositions.map((v) => v.frame)];
    for (const f of frames) expect(['N1', 'N2', 'C1', 'C2', 'C3', 'C4']).toContain(f.window);
    const distinct = new Set(frames.map((f) => `${f.window}@${f.frame}`));
    expect(distinct.size).toBeGreaterThanOrEqual(3);
    expect(distinct.size).toBeLessThanOrEqual(4);
    const windows = new Set(frames.map((f) => f.window));
    expect(windows.has('C3')).toBe(true);
    expect(windows.has('N2')).toBe(true);
  });

  it('composes v1\'s three letterings and each new lettering over the new frames, each inside the 1280x720 frame', () => {
    const used = new Set(MODE_V2.compositions.map((v) => v.lettering));
    for (const id of ['L1', 'L2', 'L3', 'L4', 'L5', 'L6']) expect(used.has(id as never), `${id} is composed somewhere`).toBe(true);
    for (const v of MODE_V2.compositions) {
      expect(v.box.x).toBeGreaterThanOrEqual(0);
      expect(v.box.y).toBeGreaterThanOrEqual(0);
      expect(v.box.x + v.box.width).toBeLessThanOrEqual(1280);
      expect(v.box.y + v.box.height).toBeLessThanOrEqual(720);
    }
  });

  it('puts only words the trailer already says on the typography versions', () => {
    const allowed = ['BRING IT DOWN', 'EVERYTHING BREAKS', 'MAX MAYHEM', 'BREAK IT ALL'];
    for (const v of MODE_V2.types) expect(allowed).toContain(v.overlay.lines.map((l) => l.text).join(' '));
  });
});

describe('the layer mask in v2: the layer\'s own alpha, grown by 2 px, never the diff', () => {
  const source = make(64, 48, 3, scatter);
  // a 10x6 layer at (20,15): opaque left half, half-transparent right half, one fully transparent pixel in the corner
  const layer = make(10, 6, 4, (x, y) => (x === 0 && y === 0 ? [9, 9, 9, 0] : x < 5 ? [255, 179, 71, 255] : [11, 18, 32, 128]));
  const layerPixels = 10 * 6 - 1;

  it('grows the layer\'s alpha mask by exactly 2 px, and records it with its size, box and hash', async () => {
    const { proof } = await buildImage(source, layer, 20, 15, 2);
    const { mask } = compositeOver(source, layer, 20, 15);
    const grown = dilateMask(mask, 64, 48, 2);
    const grownPixels = grown.reduce((a, b) => a + b, 0);

    expect(proof.mask).toMatchObject({ growPx: 2, layerPixels, pixels: grownPixels, basis: 'layer alpha > 0, grown by 2 px' });
    expect(proof.mask.share).toBeCloseTo(grownPixels / (64 * 48), 12);
    expect(proof.mask.bounds).toEqual({ left: 18, top: 13, width: 14, height: 10 });
    expect(proof.mask.sha256).toBe(createHash('sha256').update(grown).digest('hex'));
    expect(proof.beforeJpeg.outsidePixels).toBe(64 * 48 - grownPixels);
    expect(proof.beforeJpeg.differing).toBe(0);
    expect(proof.pass).toBe(true);
  });

  it('is stricter than nothing: a change 3 px from the layer is outside the grown mask and is counted, one 2 px away is not', () => {
    const { image, mask } = compositeOver(source, layer, 20, 15);
    const grown = dilateMask(mask, 64, 48, 2);
    const touch = (x: number, y: number) => { const out: Raster = { ...image, data: Uint8Array.from(image.data) }; out.data[(y * 64 + x) * 3] ^= 0x40; return out; };
    expect(diffOutsideMask(source, touch(17, 20), grown).differing).toBe(1); // layer starts at x=20: 3 px away
    expect(diffOutsideMask(source, touch(18, 20), grown).differing).toBe(0); // 2 px away
  });

  it('does not change v1: with no growth the mask is the layer\'s alpha alone and its record has the same two fields', async () => {
    const { proof } = await buildImage(source, layer, 20, 15);
    expect(Object.keys(proof.mask).sort()).toEqual(['pixels', 'share']);
    expect(proof.mask.pixels).toBe(layerPixels);
    expect(proof.pass).toBe(true);
  });
});

describe('v1\'s A5, carried over unchanged', () => {
  const bytes = Buffer.from('pretend this is a jpeg');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const v1: Candidate = {
    id: 'A5', family: 'lettering', file: 'A5.jpg', bytes: bytes.length, sha256: sha, width: 1280, height: 720, text: 'BRING IT DOWN',
    frame: { run: 'v1-run', window: 'S6a', frame: 45, sessionFrame: 561, clipFile: 'c.mp4', clipSha256: 'x', sourceFile: 's.png', sourceSha256: 'y', fullSize: [2560, 1440] },
    proof: { mask: { pixels: 1, share: 0 }, beforeJpeg: { outsidePixels: 1, differing: 0, share: 0, maxDiff: 0, meanAbsDiff: 0 }, afterJpeg: { outsidePixels: 1, differing: 0, share: 0, maxDiff: 0, meanAbsDiff: 0 }, jpegOnly: { outsidePixels: 1, differing: 0, share: 0, maxDiff: 0, meanAbsDiff: 0 }, farField: { marginPx: 8, outsidePixels: 1, differing: 0, maxDiff: 0 }, pass: true },
    sideBySide: 'A5.side.jpg',
  };

  it('keeps the file\'s hash and v1\'s own frame and proof, and says where it came from', () => {
    const c = carryCandidate(v1, bytes, sha.slice(0, 8), 'trailer/build/thumbs/A5.jpg');
    expect(c.family).toBe('carried');
    expect(c.sha256).toBe(sha);
    expect(c.frame.window).toBe('S6a');
    expect(c.proof.pass).toBe(true);
    expect(c.carriedFrom).toEqual({ file: 'trailer/build/thumbs/A5.jpg', sha256: sha, expectedPrefix: sha.slice(0, 8) });
  });

  it('refuses a file that is not the approved A5: a wrong hash prefix, or bytes that do not match v1\'s record', () => {
    expect(() => carryCandidate(v1, bytes, '84adfc22', 'x')).toThrow(/does not start with 84adfc22/);
    expect(() => carryCandidate(v1, Buffer.from('another file'), sha.slice(0, 8), 'x')).toThrow(/does not match v1's record/);
  });
});

describe('candidates.md', () => {
  const fake = (id: string, family: Candidate['family'], window: string, frame: number, extra: Partial<Candidate> = {}): Candidate => ({
    id, family, file: `${id}.jpg`, bytes: 1, sha256: `${id}`.padEnd(64, 'a'), width: 1280, height: 720, text: 'T',
    frame: { run: 'r', window, frame, sessionFrame: frame + 1000, clipFile: 'c', clipSha256: 'x', sourceFile: 's', sourceSha256: 'y', fullSize: [2560, 1440] },
    proof: undefined as never, sideBySide: `${id}.side.jpg`, ...extra,
  });

  it('lists each candidate\'s source frame, its layer and its sha256', () => {
    const md = candidatesMarkdown([
      fake('T4', 'typography', 'C3', 195, { overlay: { spec: { lines: [{ text: 'BRING IT', color: 'ink' }, { text: 'DOWN', color: 'accent' }] } as never, layout: {} as never } }),
      fake('A7', 'lettering', 'N2', 420, { lettering: { id: 'L4', file: 'trailer/build/thumbs-v2/lettering/L4.png', sha256: 'f'.repeat(64) } as never }),
      fake('A5', 'carried', 'S6a', 45, { carriedFrom: { file: 'trailer/build/thumbs/A5.jpg', sha256: 'e'.repeat(64), expectedPrefix: 'e'.repeat(8) } }),
    ]);
    expect(md).toContain('T4');
    expect(md).toContain('C3 frame 195');
    expect(md).toContain('typography');
    expect(md).toContain('BRING IT DOWN');
    expect(md).toContain('T4'.padEnd(64, 'a'));
    expect(md).toContain('A7');
    expect(md).toContain('N2 frame 420');
    expect(md).toContain('L4');
    expect(md).toContain('f'.repeat(64));
    expect(md).toContain('A5');
    expect(md).toContain('S6a frame 45');
    expect(md).toMatch(/carried/);
    expect(md).toContain('e'.repeat(64));
  });
});
