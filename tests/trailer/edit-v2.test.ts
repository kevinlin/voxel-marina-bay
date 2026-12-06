import { describe, expect, it } from 'vitest';
import { parseEditArgs } from '../../trailer/edit-args';
import { runsJson, segmentJson } from '../../trailer/editjson';
import { V2_CUT } from '../../trailer/cuts';
import { planEdit, type WindowInfo } from '../../trailer/plan';
import { claimWindows } from '../../trailer/runs';
import { cutFrames, windowFrames } from '../../trailer/timeline';

describe('which run a window comes from', () => {
  it('maps every clip to the one run that holds it', () => {
    const claim = claimWindows([{ id: 'A', clipIds: ['S1', 'S2'] }, { id: 'B', clipIds: ['N1', 'N2', 'C1'] }]);
    expect(Object.fromEntries(claim)).toEqual({ S1: 'A', S2: 'A', N1: 'B', N2: 'B', C1: 'B' });
  });

  it('refuses a window ID that two runs both hold, naming both', () => {
    expect(() => claimWindows([{ id: 'A', clipIds: ['S1', 'S5'] }, { id: 'B', clipIds: ['N1', 'S5'] }])).toThrow(/S5.*A.*B/);
  });

  it('refuses the same run given twice, and a run that lists a window twice', () => {
    expect(() => claimWindows([{ id: 'A', clipIds: ['S1'] }, { id: 'A', clipIds: ['S1'] }])).toThrow(/A.*twice/);
    expect(() => claimWindows([{ id: 'A', clipIds: ['S1', 'S1'] }])).toThrow(/S1/);
  });
});

describe('the edit command line', () => {
  const base = ['--run', 'a', '--out', 'o'];

  it('takes --run more than once, in order, and keeps one run working as before', () => {
    expect(parseEditArgs(base).runs).toEqual(['a']);
    expect(parseEditArgs(['--run', 'a', '--run=b', '--out', 'o']).runs).toEqual(['a', 'b']);
  });

  it('cuts v1 unless told otherwise', () => {
    expect(parseEditArgs(base).cut).toBe('v1');
    expect(parseEditArgs([...base, '--cut', 'v2']).cut).toBe('v2');
    expect(() => parseEditArgs([...base, '--cut', 'v3'])).toThrow(/--cut/);
  });

  it('lets only a preview allow missing windows and bill parts', () => {
    expect(parseEditArgs([...base, '--preview', '--allow-missing']).allowMissing).toBe(true);
    expect(parseEditArgs([...base, '--preview']).allowMissing).toBe(false);
    expect(() => parseEditArgs([...base, '--allow-missing'])).toThrow(/preview/);
  });

  it('needs a run and an out directory, refuses a run twice or an unknown flag, and takes a score and beats for either cut', () => {
    expect(() => parseEditArgs(['--out', 'o'])).toThrow(/--run/);
    expect(() => parseEditArgs(['--run', 'a'])).toThrow(/--out/);
    expect(() => parseEditArgs(['--run', 'a', '--run', 'a/', '--out', 'o'])).toThrow(/twice/);
    expect(() => parseEditArgs([...base, '--nope'])).toThrow(/unknown argument/);
    expect(parseEditArgs([...base, '--cut', 'v2', '--score', 's.wav', '--beats', 'b.json'])).toMatchObject({ cut: 'v2', score: 's.wav', beats: 'b.json' });
    expect(parseEditArgs([...base, '--score', 's.wav', '--beats', 'b.json'])).toMatchObject({ cut: 'v1', score: 's.wav', beats: 'b.json' });
  });
});

describe('edit.json provenance', () => {
  const V1 = { run: 'run-v1', runManifestSha256: 'manifest-v1' };
  const NEW = { run: 'run-nc', runManifestSha256: 'manifest-nc' };
  const seconds: Record<string, [number, typeof V1]> = {
    S1: [4, V1], S2: [12, V1], S4: [3, V1], S5: [5, V1], S6a: [5, V1], S6b: [5, V1], S7a: [2.2, V1], S7d: [2.2, V1], S8: [8, V1], S9: [4, V1],
    N1: [6, NEW], N2: [10, NEW], C1: [10, NEW], C2: [6, NEW], C3: [8, NEW], C4: [4, NEW],
  };
  const windows = new Map<string, WindowInfo>(Object.entries(seconds).map(([id, [s, who]]) => {
    const cut = cutFrames(s);
    return [id, {
      id, session: 'M', cutFrames: cut, windowFrames: windowFrames(cut), start: 500, clip: `trailer/build/${who.run}/${id}/clip.mp4`,
      clipSha256: `clip-${id}`, clipFrames: windowFrames(cut) / (who === V1 ? 1 : 2), clipStride: who === V1 ? 1 : 2, size: who === V1 ? { width: 2560, height: 1440 } : { width: 960, height: 540 },
      run: who.run, runManifestSha256: who.runManifestSha256, statsSha256: `stats-${id}`, bill: id === 'S9' ? 1 : id === 'N2' || id === 'C4' ? 2 : undefined,
    }];
  }));
  const plan = planEdit({ windows, stride: 2, cutList: V2_CUT });
  const json = segmentJson(plan, 2);

  it('names the run, its manifest hash, the clip hash and the source frames of every segment that plays footage', () => {
    for (const s of json.filter((x) => x.kind === 'window')) {
      const w = windows.get(s.id)!;
      expect(s, s.id).toMatchObject({
        window: s.id, run: w.run, runManifestSha256: w.runManifestSha256, clipSha256: w.clipSha256, clip: w.clip,
        sourceFrames: { first: expect.any(Number), end: expect.any(Number) },
      });
    }
    expect(json.find((s) => s.id === 'N1')).toMatchObject({ run: NEW.run, runManifestSha256: 'manifest-nc', sourceFrames: { first: 30, end: 390 } });
    expect(json.find((s) => s.id === 'S5')).toMatchObject({ run: V1.run, runManifestSha256: 'manifest-v1', sourceFrames: { first: 44, end: 314 }, sourceClipFrames: { first: 44, end: 314 } });
  });

  it('names the run of a freeze, a wipe side and the end card backdrop as well', () => {
    expect(json.find((s) => s.id === 'S10')).toMatchObject({ freeze: true, window: 'S9', run: V1.run, runManifestSha256: 'manifest-v1' });
    expect(json.find((s) => s.id === 'S9')!.wipe).toMatchObject({ beforeWindow: 'S4', beforeRun: V1.run, beforeRunManifestSha256: 'manifest-v1', beforeClipSha256: 'clip-S4' });
    expect(json.find((s) => s.id === 'S11')!.background).toMatchObject({ window: 'S8', run: V1.run, runManifestSha256: 'manifest-v1', clipSha256: 'clip-S8' });
  });

  it('marks a slate as a slate, with no run and no source', () => {
    const slated = segmentJson(planEdit({ windows: new Map([...windows].filter(([id]) => id !== 'N1')), stride: 2, cutList: V2_CUT, allowMissing: true }), 2);
    expect(slated.find((s) => s.id === 'N1')).toMatchObject({ kind: 'slate', run: null, runManifestSha256: null, clipSha256: null, sourceFrames: null, slate: true });
    expect(slated.find((s) => s.id === 'N1')).toMatchObject({ cutFrames: { first: 960, end: 1320 } });
  });

  it('lists the runs in the order given', () => {
    const list = runsJson([{ id: 'run-v1', dir: 'trailer/build/run-v1', buildSha: 'b1', manifestSha256: 'manifest-v1', preview: false, stride: 1 }, { id: 'run-nc', dir: 'trailer/build/run-nc', buildSha: 'b2', manifestSha256: 'manifest-nc', preview: true, stride: 2 }], plan);
    expect(list.map((r) => r.id)).toEqual(['run-v1', 'run-nc']);
    expect(list[0]).toMatchObject({ manifestSha256: 'manifest-v1', preview: false, stride: 1, windows: expect.arrayContaining(['S1', 'S5']) });
    expect(list[1].windows).toEqual(['N1', 'C1', 'N2', 'C2', 'C3', 'C4']);
  });
});
