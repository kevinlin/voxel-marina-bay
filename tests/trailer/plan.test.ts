import { describe, expect, it } from 'vitest';
import { S7F_IDS, TOTAL_FRAMES, type S7fId } from '../../trailer/cuts';
import { buildVideoArgs } from '../../trailer/graph';
import { backdropFrame, planEdit, type S7fOverrides, type WindowInfo } from '../../trailer/plan';
import { HANDLE, cutFrames, windowFrames } from '../../trailer/timeline';

const SECONDS: Record<string, number> = {
  S1: 4, S2: 12, S3a: 2.5, S3b: 2.5, S3c: 2.5, S3d: 2.5, S4: 3, S5: 5, S6a: 5, S6b: 5,
  S7a: 2.2, S7b: 2.2, S7c: 2.2, S7d: 2.2, S7e: 2.2, 'S7f-1': 1.5, 'S7f-2': 1.5, 'S7f-3': 1.5, S8: 8, S9: 4,
};
const HITS: Partial<Record<string, number>> = { 'S7f-1': 64, 'S7f-2': 80, 'S7f-3': 118 };

const windows = (stride: number, bill = 6_520_503_460): Map<string, WindowInfo> =>
  new Map(Object.entries(SECONDS).map(([id, s]) => {
    const cut = cutFrames(s);
    const info: WindowInfo = {
      id, session: id.startsWith('S5') || /^S[6-9]/.test(id) ? 'M' : 'D', cutFrames: cut, windowFrames: windowFrames(cut), start: 100,
      clip: `trailer/build/run/${id}/clip.mp4`, clipSha256: `sha-${id}`, clipFrames: windowFrames(cut) / stride, clipStride: stride, size: stride === 2 ? { width: 960, height: 540 } : { width: 2560, height: 1440 },
      run: 'run', runManifestSha256: 'manifest', statsSha256: `stats-${id}`,
      firstBlastRel: HITS[id], bill: id === 'S9' ? bill : undefined,
    };
    return [id, info];
  }));

const NO_OVERRIDES: S7fOverrides = { 'S7f-1': null, 'S7f-2': null, 'S7f-3': null };

describe('the edit plan', () => {
  it('fills 78 s in shot-table order, with each segment on its clip', () => {
    const p = planEdit({ windows: windows(2), stride: 2 });
    expect(p.totalOutFrames).toBe(TOTAL_FRAMES / 2);
    expect(p.segments.map((s) => s.id).slice(0, 3)).toEqual(['S1', 'S2', 'S3a']);
    const s1 = p.segments[0];
    expect(s1.window?.clip).toBe('trailer/build/run/S1/clip.mp4');
    expect(s1.source).toEqual({ first: HANDLE, end: HANDLE + 240 });
    expect(s1.clipFrames).toEqual({ first: 15, end: 135 }); // window frame / stride
    expect(p.segments.at(-1)!.outEnd).toBe(TOTAL_FRAMES);
  });

  it('picks each S7f range from the first blast hit, clamped, unless T3 overrides it', () => {
    const p = planEdit({ windows: windows(1), stride: 1 });
    expect(p.s7f['S7f-1']).toMatchObject({ range: { first: 34, end: 94 }, basis: 'first blast hit at window frame 64' });
    expect(p.s7f['S7f-2']!.range).toEqual({ first: 50, end: 110 });
    expect(p.s7f['S7f-3']!.range).toEqual({ first: HANDLE + 30, end: HANDLE + 90 }); // hit at 118 clamped inside the 90-frame cut
    const over = planEdit({ windows: windows(1), stride: 1, s7fOverrides: { ...NO_OVERRIDES, 'S7f-2': { first: 0, end: 60 } } });
    expect(over.s7f['S7f-2']).toMatchObject({ range: { first: 0, end: 60 }, basis: 'S7F_RANGES override' });
    expect(over.segments.find((s) => s.id === 'S7f-2')!.source).toEqual({ first: 0, end: 60 });
    for (const id of S7F_IDS as readonly S7fId[]) expect(p.segments.find((s) => s.id === id)!.outEnd - p.segments.find((s) => s.id === id)!.outFirst).toBe(60);
  });

  it('builds the wipe from S4 tail handle and S9 first 30 played frames', () => {
    const p = planEdit({ windows: windows(2), stride: 2 });
    const s9 = p.segments.find((s) => s.id === 'S9')!;
    expect(s9.wipe).toBeDefined();
    expect(s9.wipe!.before.window.id).toBe('S4');
    expect(s9.wipe!.before.source).toEqual({ first: 210, end: 240 });
    expect(s9.wipe!.before.clipFrames).toEqual({ first: 105, end: 120 });
    expect(s9.wipe!.after).toEqual({ first: 30, end: 60 });
    expect(p.segments.filter((s) => s.wipe)).toHaveLength(1);
  });

  it('freezes the last frame S9 plays for S10 and counts up the bill from S9 stats', () => {
    const p = planEdit({ windows: windows(2), stride: 2 });
    const s10 = p.segments.find((s) => s.id === 'S10')!;
    expect(s10.freeze).toMatchObject({ frame: 269, clipFrame: 134 });
    expect(s10.freeze!.window.id).toBe('S9');
    expect(p.bill).toEqual({ value: 6_520_503_460, text: 'S$6,520,503,460' });
    expect(() => planEdit({ windows: windows(2, Number.NaN), stride: 2 })).toThrow(/bill/);
  });

  it('backs the end card with S8 at 60% of the cut it plays, on the clip stride', () => {
    const p = planEdit({ windows: windows(2), stride: 2 });
    const s11 = p.segments.find((s) => s.id === 'S11')!;
    expect(s11.kind).toBe('editorial');
    expect(s11.background!.window.id).toBe('S8');
    expect(s11.background).toMatchObject({ frame: HANDLE + 288, clipFrame: (HANDLE + 288) / 2 }); // 60% of 480 frames, after the 30-frame handle
    expect(planEdit({ windows: windows(1), stride: 1 }).segments.find((s) => s.id === 'S11')!.background).toMatchObject({ frame: 318, clipFrame: 318 });
    expect(backdropFrame({ first: 30, end: 510 }, 1)).toBe(318);
    expect(backdropFrame({ first: 30, end: 31 }, 1)).toBe(30); // always a frame inside the range, even a one-frame one
    expect(backdropFrame({ first: 30, end: 34 }, 2)).toBe(32);
  });

  it('moves the end card backdrop with the S8 range the beats leave', () => {
    const p = planEdit({ windows: windows(2), stride: 2, beats: { beats: [58 + 4 / 60], hits: [] } });
    const s8 = p.segments.find((s) => s.id === 'S8')!;
    expect(s8.source).toEqual({ first: 34, end: 510 }); // the cut into S8 moved 4 frames later
    expect(p.segments.find((s) => s.id === 'S11')!.background).toMatchObject({ frame: 320, clipFrame: 160 }); // 34 + 0.6 * 476, to the stride
  });

  it('follows a beat shift: S9 and its wipe and its freeze move with the cut', () => {
    const beats = { beats: [66 + 4 / 60, 70 + 4 / 60], hits: [] };
    const p = planEdit({ windows: windows(2), stride: 2, beats });
    const s9 = p.segments.find((s) => s.id === 'S9')!;
    expect(s9.outFirst).toBe(66 * 60 + 4);
    expect(s9.source).toEqual({ first: 34, end: 274 });
    expect(s9.wipe!.after).toEqual({ first: 34, end: 64 });
    expect(s9.wipe!.before.source).toEqual({ first: 210, end: 240 });
    expect(s9.source).toEqual({ first: 34, end: 274 }); // both of S9's cuts moved 4 frames later
    expect(p.segments.find((s) => s.id === 'S10')!.freeze!.frame).toBe(273);
  });

  it('refuses a window the run lacks', () => {
    const w = windows(2);
    w.delete('S6b');
    expect(() => planEdit({ windows: w, stride: 2 })).toThrow(/S6b/);
  });

  it('refuses an override that does not fit', () => {
    expect(() => planEdit({ windows: windows(1), stride: 1, s7fOverrides: { ...NO_OVERRIDES, 'S7f-1': { first: 0, end: 59 } } })).toThrow(/60 frames/);
  });
});

describe('the ffmpeg graph', () => {
  const build = (stride: number) => {
    const plan = planEdit({ windows: windows(stride), stride });
    const size = stride === 2 ? { width: 960, height: 540 } : { width: 2560, height: 1440 };
    return {
      plan,
      ...buildVideoArgs({
        plan, stride, fps: 60 / stride, size, root: '/repo', out: '/out/video.mp4',
        cards: { dir: '/out/cards', textFile: (id) => `${id}.png`, billPattern: '/out/cards/bill-%03d.png', end: 'end.png', endBg: 'end-bg.png' },
      }),
    };
  };

  it('trims every segment to its source frames, in clip frames', () => {
    const { filter } = build(2);
    expect(filter).toContain('trim=start_frame=15:end_frame=135'); // S1: window 30..270 at stride 2
    expect(filter).toContain('trim=start_frame=105:end_frame=120'); // the wipe's before side: S4 tail handle
    expect(filter).toContain("blend=all_expr='if(gte(X/W,N/15),A,B)'"); // 15 frames at 30 fps
  });

  it('counts the output frames: 2340 for a preview, 4680 for a final', () => {
    expect(build(2).frames).toBe(2340);
    expect(build(1).frames).toBe(4680);
    expect(build(1).filter).toContain("blend=all_expr='if(gte(X/W,N/30),A,B)'");
  });

  it('opens every clip once, S9 once for its wipe, rest and freeze', () => {
    const { args } = build(2);
    const inputs = args.flatMap((a, i) => (a === '-i' ? [args[i + 1]] : []));
    const clips = inputs.filter((f) => f.endsWith('clip.mp4'));
    expect(clips.filter((f) => f.includes('/S9/'))).toHaveLength(1);
    expect(clips.filter((f) => f.includes('/S4/'))).toHaveLength(2); // its own cut and the wipe's tail
    expect(clips.every((f) => f.startsWith('/repo/trailer/build/run/'))).toBe(true);
  });

  it('puts RGB through the BT.709 matrix before it meets the clips, and tags the file BT.709 CFR', () => {
    const { args, filter } = build(1);
    expect(filter).toContain('scale=out_color_matrix=bt709:out_range=tv');
    for (const flag of ['-colorspace', '-color_primaries', '-color_trc']) expect(args[args.indexOf(flag) + 1]).toBe('bt709');
    expect(args[args.indexOf('-color_range') + 1]).toBe('tv');
    expect(args[args.indexOf('-crf') + 1]).toBe('14');
    expect(args[args.indexOf('-profile:v') + 1]).toBe('high');
    expect(args[args.indexOf('-pix_fmt') + 1]).toBe('yuv420p');
    expect(args[args.indexOf('-fps_mode') + 1]).toBe('cfr');
    expect(args[args.indexOf('-frames:v') + 1]).toBe('4680');
    expect(args).toContain('+faststart');
    expect(args.at(-1)).toBe('/out/video.mp4');
  });

  it('fades each text card in and out over 12 frames (0.2 s) at its place on the timeline', () => {
    const { filter } = build(1);
    expect(filter).toContain('fade=t=in:st=0:d=0.2:alpha=1');
    expect(filter).toContain('fade=t=out:st=2.4:d=0.2:alpha=1'); // Marina Bay, 1.0 to 3.6 s: up for 2.6 s, so the fade-out starts 2.4 s in
    expect(filter).toContain('setpts=PTS+60/(60*TB)');
  });
});
