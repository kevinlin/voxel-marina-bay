import { describe, expect, it } from 'vitest';
import { V2_CUT } from '../../trailer/cuts';
import { buildVideoArgs } from '../../trailer/graph';
import { planEdit } from '../../trailer/plan';
import { both, v1Windows } from './windows';

const PREVIEW = { width: 960, height: 540 };

const build = (windows: ReturnType<typeof both>, o: { allowMissing?: boolean; slateFile?: boolean } = {}) => {
  const plan = planEdit({ windows, stride: 2, cutList: V2_CUT, allowMissing: o.allowMissing });
  return {
    plan,
    ...buildVideoArgs({
      plan, stride: 2, fps: 30, size: PREVIEW, root: '/repo', out: '/out/video.mp4',
      cards: {
        dir: '/out/cards', textFile: (id) => `${id}.png`, billPattern: '/out/cards/bill-%03d.png', end: 'end.png', endBg: 'end-bg.png',
        ...(o.slateFile === false ? {} : { slateFile: (id: string) => `slate-${id}.png` }),
      },
    }),
  };
};
const inputsOf = (args: string[]) => args.flatMap((a, i) => (a === '-i' ? [args[i + 1]] : []));

describe('the v2 graph', () => {
  it('fills 95 s: 2850 frames at 30 fps', () => {
    const { frames, args } = build(both(1, 2));
    expect(frames).toBe(2850);
    expect(args[args.indexOf('-frames:v') + 1]).toBe('2850');
  });

  it('keeps every second frame of a full-quality clip and scales it down to the preview size', () => {
    const { filter } = build(both(1, 2));
    // S5 plays window frames 44..314 of its full-quality clip: 270 clip frames, 135 kept, laid out at 30 fps
    expect(filter).toContain("trim=start_frame=44:end_frame=314,setpts=PTS-STARTPTS,select='not(mod(n\\,2))',setpts=N/(30*TB),scale=960:540:flags=area,setsar=1,format=yuv420p");
  });

  it('leaves a preview clip as it is: no frame dropped, no scale', () => {
    const { filter } = build(both(1, 2));
    expect(filter).toContain('trim=start_frame=15:end_frame=195,setpts=PTS-STARTPTS,setsar=1,format=yuv420p'); // N1: 360 window frames of a 30 fps clip
  });

  it('cuts the wipe and the freeze from full-quality S4 and S9 in clip frames', () => {
    const { filter } = build(both(1, 2));
    expect(filter).toContain('trim=start_frame=210:end_frame=240'); // S4's tail handle: 30 clip frames, 15 kept
    expect(filter).toContain('trim=start_frame=30:end_frame=60'); // S9's first 30 played frames
    expect(filter).toContain('trim=start_frame=60:end_frame=270'); // the rest of S9
    expect(filter).toContain("blend=all_expr='if(gte(X/W,N/15),A,B)'"); // 15 output frames at 30 fps
    expect(filter).toContain('trim=start_frame=269:end_frame=270,setpts=PTS-STARTPTS,scale=960:540:flags=area'); // the freeze under the bill
  });

  it('holds the freeze for 90 output frames at the output fps, whatever fps its clip has (a 60 fps frame cloned by tpad is 1/60 s long)', () => {
    const { filter } = build(both(1, 2));
    expect(filter).toMatch(/tpad=stop_mode=clone:stop=89,setpts=N\/\(30\*TB\)\[s16\]/);
    const { filter: fromPreviewClips } = build(both(2, 2));
    expect(fromPreviewClips).toMatch(/tpad=stop_mode=clone:stop=89,setpts=N\/\(30\*TB\)\[s16\]/);
  });

  it('opens each clip once per use: S9 once, S4 twice, S5 once', () => {
    const inputs = inputsOf(build(both(1, 2)).args).filter((f) => f.endsWith('clip.mp4'));
    expect(inputs.filter((f) => f.includes('/S9/'))).toHaveLength(1);
    expect(inputs.filter((f) => f.includes('/S4/'))).toHaveLength(2);
    expect(inputs.filter((f) => f.includes('/S5/'))).toHaveLength(1);
    expect(inputs.filter((f) => f.includes('/N1/'))).toHaveLength(1);
  });

  it('puts a slate where a window is missing, at its cut length', () => {
    const { args, plan } = build(v1Windows(1), { allowMissing: true });
    expect(plan.segments.filter((s) => s.kind === 'slate').map((s) => s.id)).toEqual(['N1', 'C1', 'N2', 'C2', 'C3', 'C4']);
    for (const id of ['N1', 'C1', 'N2', 'C2', 'C3', 'C4']) expect(inputsOf(args)).toContain(`/out/cards/slate-${id}.png`);
    const n1 = args.indexOf('/out/cards/slate-N1.png');
    expect(args.slice(n1 - 7, n1 + 1)).toEqual(['-loop', '1', '-framerate', '30', '-t', '6', '-i', '/out/cards/slate-N1.png']); // 360 window frames = 180 output frames = 6 s
  });

  it('needs the slate pictures to exist', () => {
    expect(() => build(v1Windows(1), { allowMissing: true, slateFile: false })).toThrow(/slate/);
  });

  it('fades a place caption like a card and puts it 1 s into its shot', () => {
    const { filter, plan } = build(both(1, 2));
    const ns = plan.cards.find((c) => c.id === 'ns-square')!;
    expect(ns.from).toBe(16 * 60 + 60);
    expect(filter).toContain('fade=t=out:st=2.3:d=0.2:alpha=1'); // 2.5 s up: the fade-out starts at 2.3 s
    expect(filter).toContain(`setpts=PTS+${ns.from}/(60*TB)`);
    expect(inputsOf(build(both(1, 2)).args)).toContain('/out/cards/ns-square.png');
    expect(inputsOf(build(both(1, 2)).args)).toContain('/out/cards/central-boulevard.png');
  });
});
