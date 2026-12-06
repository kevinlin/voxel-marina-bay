import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { V1_CUT, V2_CUT } from '../../trailer/cuts';
import { cutListOf, duckMinimum, editRuns, fixtureArgs, loadEditSidecars, parseArgs, runOfSegment, usedRanges, type EditRun, type EditSegment } from '../../trailer/mix';
import { DUCK_MIN_IMPACTS, WIND_UNDER, bedRegions, duckVerdict, mapSounds, mapSoundsByRun, type SoundLog, type Vec3, type WindowSidecar } from '../../trailer/sfx';

const RUN_A = { id: 'run-A', sha: 'a'.repeat(64) };
const RUN_B = { id: 'run-B', sha: 'b'.repeat(64) };
const runs: EditRun[] = [
  { id: RUN_A.id, dir: `trailer/build/${RUN_A.id}`, manifestSha256: RUN_A.sha },
  { id: RUN_B.id, dir: `trailer/build/${RUN_B.id}`, manifestSha256: RUN_B.sha },
];

const seg = (id: string, over: Partial<EditSegment> = {}): EditSegment => ({
  id, kind: 'window', window: id, sourceFrames: { first: 30, end: 270 }, cutFrames: { first: 0, end: 240 }, ...over,
});

describe('which runs an edit was made from', () => {
  const only = { id: 'r1', dir: 'trailer/build/r1', manifestSha256: 'h1' };

  it("reads v1's edit.json (one run, no list), a single-run v2 edit and a multi-run one", () => {
    expect(editRuns({ run: only })).toEqual([only]);
    expect(editRuns({ run: only, runs: [{ ...only, preview: false, stride: 1, windows: ['S1'] } as EditRun] })).toEqual([only]);
    expect(editRuns({ run: null, runs }).map((r) => r.id)).toEqual([RUN_A.id, RUN_B.id]);
  });

  it('refuses an edit that names no run, lists one twice, or whose "run" is not among its "runs"', () => {
    expect(() => editRuns({})).toThrow(/no capture run/);
    expect(() => editRuns({ run: null, runs: [] })).toThrow(/no capture run/);
    expect(() => editRuns({ run: null, runs: [runs[0], runs[0]] })).toThrow(/twice/);
    expect(() => editRuns({ run: only, runs })).toThrow(/not among/);
    expect(() => editRuns({ run: { ...runs[0], manifestSha256: 'other' }, runs })).toThrow(/not among/);
  });

  it('reads the cut from edit.json: absent means v1, v1 and v2 are known, anything else is refused', () => {
    expect(cutListOf({})).toBe(V1_CUT);
    expect(cutListOf({ cut: 'v1' })).toBe(V1_CUT);
    expect(cutListOf({ cut: 'v2' })).toBe(V2_CUT);
    expect(() => cutListOf({ cut: 'v3' })).toThrow(/v3/);
  });
});

describe('the run a segment comes from', () => {
  it('is the run it names, if the edit has it and the manifest hash is that run\'s', () => {
    expect(runOfSegment('segment S1', RUN_B.id, RUN_B.sha, runs)).toBe(RUN_B.id);
    expect(runOfSegment('segment S1', RUN_A.id, null, runs)).toBe(RUN_A.id);
  });

  it('refuses a run the edit does not list and a manifest hash that is not the listed run\'s', () => {
    expect(() => runOfSegment('segment S1', 'run-C', RUN_A.sha, runs)).toThrow(/run-C.*not one of the edit's runs/);
    expect(() => runOfSegment('segment N2', RUN_B.id, RUN_A.sha, runs)).toThrow(/N2.*run-B/);
  });

  it('is the only run when the segment names none (an edit from before runs were listed), and refused with two', () => {
    expect(runOfSegment('segment S1', undefined, undefined, [runs[0]])).toBe(RUN_A.id);
    expect(runOfSegment('segment S1', null, null, [runs[0]])).toBe(RUN_A.id);
    expect(() => runOfSegment('segment S1', null, null, runs)).toThrow(/names no run, and the edit has 2/);
  });
});

describe('the ranges an edit plays, with their runs', () => {
  const segments: EditSegment[] = [
    seg('S1', { run: RUN_A.id, runManifestSha256: RUN_A.sha }),
    seg('N1', { kind: 'slate', window: null, sourceFrames: null, cutFrames: { first: 240, end: 600 } }),
    seg('N2', { run: RUN_B.id, runManifestSha256: RUN_B.sha, cutFrames: { first: 600, end: 840 } }),
    seg('S9', {
      run: RUN_B.id, runManifestSha256: RUN_B.sha, cutFrames: { first: 840, end: 1080 },
      wipe: { beforeWindow: 'S4', beforeSourceFrames: { first: 210, end: 240 }, beforeRun: RUN_A.id, beforeRunManifestSha256: RUN_A.sha },
    }),
    seg('S10', { window: 'S9', run: RUN_B.id, runManifestSha256: RUN_B.sha, freeze: true, sourceFrames: { first: 269, end: 270 }, cutFrames: { first: 1080, end: 1260 } }),
    seg('S11', { kind: 'editorial', window: null, sourceFrames: null, cutFrames: { first: 1260, end: 1560 } }),
  ];

  it("gives each window its own segment's run, a wipe's before side its own, and skips slates, the freeze and cards", () => {
    const ranges = usedRanges(segments, runs);
    expect(ranges.map((r) => [r.segment, r.windowId, r.run])).toEqual([
      ['S1', 'S1', RUN_A.id],
      ['N2', 'N2', RUN_B.id],
      ['S9', 'S9', RUN_B.id],
      ['S9 wipe (S4 tail)', 'S4', RUN_A.id],
    ]);
    expect(ranges[3]).toMatchObject({ first: 210, end: 240, outFirst: 840 });
  });

  it('reads a v1 edit.json, whose segments name no run, as the edit\'s only run', () => {
    const legacy = segments.filter((s) => s.id !== 'N2').map(({ run: _r, runManifestSha256: _h, ...s }) => ({
      ...s, ...(s.wipe ? { wipe: { beforeWindow: s.wipe.beforeWindow, beforeSourceFrames: s.wipe.beforeSourceFrames } } : {}),
    })) as EditSegment[];
    expect(usedRanges(legacy, [runs[0]]).every((r) => r.run === RUN_A.id)).toBe(true);
    expect(() => usedRanges(legacy, runs)).toThrow(/names no run/);
  });

  it('refuses a segment whose run is unknown or whose manifest hash disagrees with the run list', () => {
    expect(() => usedRanges([seg('N2', { run: 'run-C' })], runs)).toThrow(/run-C/);
    expect(() => usedRanges([seg('N2', { run: RUN_B.id, runManifestSha256: RUN_A.sha })], runs)).toThrow(/manifest/);
    const badWipe = seg('S9', { run: RUN_B.id, wipe: { beforeWindow: 'S4', beforeSourceFrames: { first: 210, end: 240 }, beforeRun: 'run-C' } });
    expect(() => usedRanges([badWipe], runs)).toThrow(/wipe.*run-C/);
  });
});

// ---- sound mapping across runs -------------------------------------------------------------------------------------

const camera = (rel: number, eye: Vec3 = [0, 0, 0]) => ({ rel, eye, forward: [0, 0, -1] as Vec3, up: [0, 1, 0] as Vec3 });
const sound = (name: string, rel: number, start: number, p: Vec3 = [0, 0, -100]): SoundLog => ({ name, p, gain: 1, rel, session: start + rel });
const sidecar = (id: string, session: string, start: number, sounds: SoundLog[]): WindowSidecar => ({
  id, session, start, stride: 1, sounds, camera: Array.from({ length: 400 }, (_, i) => camera(i)),
});
const durations = new Map<string, number>([['explosion_near', 3], ['charge_detonate', 2.48], ['collapse_rumble', 8], ['steel_groan', 4], ['crumble_small', 1.5]]);

describe('mapping sounds from two runs', () => {
  const range = (segment: string, windowId: string, run: string, outFirst: number) => ({ segment, windowId, run, first: 30, end: 270, outFirst });

  it("takes each segment's sounds from its own run's sidecars, and says which run each came from", () => {
    const a = new Map([['S1', sidecar('S1', 'D', 1000, [sound('charge_detonate', 100, 1000), sound('crumble_small', 300, 1000)])]]);
    const b = new Map([['N2', sidecar('N2', 'N', 500, [sound('explosion_near', 100, 500), sound('crumble_small', 20, 500)])]]);
    const byRun = new Map([[RUN_A.id, a], [RUN_B.id, b]]);
    const { placed, dropped } = mapSoundsByRun([range('S1', 'S1', RUN_A.id, 0), range('N2', 'N2', RUN_B.id, 2000)], byRun, { durations });
    expect(placed.map((p) => [p.name, p.source.run, p.source.window])).toEqual([
      ['charge_detonate', RUN_A.id, 'S1'],
      ['explosion_near', RUN_B.id, 'N2'],
    ]);
    expect(placed[0].time).toBeCloseTo((0 + (100 - 30)) / 60, 12);
    expect(placed[1].time).toBeCloseTo((2000 + (100 - 30)) / 60, 12);
    expect(dropped.map((d) => [d.name, d.source.run, d.source.window, d.source.rel]).sort()).toEqual([
      ['crumble_small', RUN_A.id, 'S1', 300],
      ['crumble_small', RUN_B.id, 'N2', 20],
    ]);
  });

  it("does not play a run's sounds in a segment that comes from another run, even for a window of the same name", () => {
    const loud = (name: string) => [sound(name, 100, 1000)];
    const a = new Map([['W', sidecar('W', 'D', 1000, loud('charge_detonate'))]]);
    const b = new Map([['W', sidecar('W', 'D', 1000, loud('explosion_near'))]]);
    const byRun = new Map([[RUN_A.id, a], [RUN_B.id, b]]);
    const fromB = mapSoundsByRun([range('W', 'W', RUN_B.id, 0)], byRun, { durations });
    expect(fromB.placed.map((p) => [p.name, p.source.run])).toEqual([['explosion_near', RUN_B.id]]);
    const fromA = mapSoundsByRun([range('W', 'W', RUN_A.id, 0)], byRun, { durations });
    expect(fromA.placed.map((p) => [p.name, p.source.run])).toEqual([['charge_detonate', RUN_A.id]]);
  });

  it('keeps a carried rumble inside its own run: the session frames of two runs have nothing to do with each other', () => {
    // a rumble starts 130 frames before the in-point (session frame 1130) of the second window: it carries in when both are one run's windows
    const rumble = [sound('collapse_rumble', 0, 1000)];
    const earlier = sidecar('W1', 'N', 1000, rumble);
    const later = sidecar('W2', 'N', 1100, []);
    const r2 = (run: string) => ({ segment: 'W2', windowId: 'W2', run, first: 30, end: 270, outFirst: 600 });

    const sameRun = mapSoundsByRun([r2(RUN_A.id)], new Map([[RUN_A.id, new Map([['W1', earlier], ['W2', later]])]]), { durations });
    expect(sameRun.placed.map((p) => [p.name, p.source.carried])).toEqual([['collapse_rumble', true]]);

    const twoRuns = mapSoundsByRun([r2(RUN_B.id)], new Map([
      [RUN_A.id, new Map([['W1', earlier]])],
      [RUN_B.id, new Map([['W2', later]])],
    ]), { durations });
    expect(twoRuns.placed).toEqual([]);
    expect(twoRuns.dropped.map((d) => [d.name, d.source.run])).toEqual([['collapse_rumble', RUN_A.id]]);
  });

  it('gives the same sounds as mapSounds for an edit with one run, in the same order', () => {
    const windows = new Map([
      ['S4', sidecar('S4', 'D', 2000, [sound('collapse_rumble', 10, 2000), sound('explosion_near', 120, 2000, [30, 0, -30]), sound('crumble_small', 330, 2000)])],
      ['S5', sidecar('S5', 'D', 2400, [sound('steel_groan', 40, 2400), sound('charge_detonate', 40, 2400, [-40, 0, -10])])],
    ]);
    const plain = [
      { segment: 'S4', windowId: 'S4', first: 30, end: 270, outFirst: 0 },
      { segment: 'S5', windowId: 'S5', first: 30, end: 270, outFirst: 240 },
    ];
    const expected = mapSounds(plain, windows, { durations });
    const got = mapSoundsByRun(plain.map((r) => ({ ...r, run: RUN_A.id })), new Map([[RUN_A.id, windows]]), { durations });
    const bare = <T extends { source: { run?: string } }>(xs: T[]) => xs.map((x) => ({ ...x, source: { ...x.source, run: undefined } }));
    expect(bare(got.placed)).toEqual(bare(expected.placed));
    expect(bare(got.dropped)).toEqual(bare(expected.dropped));
    expect(got.placed.length).toBeGreaterThan(2);
  });

  it('refuses a range that names a run with no sidecars', () => {
    expect(() => mapSoundsByRun([range('S1', 'S1', 'run-C', 0)], new Map([[RUN_A.id, new Map()]]), { durations })).toThrow(/run-C/);
  });
});

// ---- the manifest hash of each run ---------------------------------------------------------------------------------

describe('reading the sidecars of every run', () => {
  let root: string;
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');

  /** Writes a capture run: manifest.json and one directory per window with stats.json, sounds.json and camera.json. */
  async function writeRun(id: string, windows: { id: string; session: string; start: number; sounds: SoundLog[] }[]): Promise<EditRun> {
    const manifest = JSON.stringify({ clips: windows.map((w) => ({ id: w.id, file: `${w.id}/clip.mp4` })) });
    await mkdir(path.join(root, id), { recursive: true });
    await writeFile(path.join(root, id, 'manifest.json'), manifest);
    for (const w of windows) {
      const dir = path.join(root, id, w.id);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'stats.json'), JSON.stringify({ session: w.session, start: w.start, stride: 1 }));
      await writeFile(path.join(dir, 'sounds.json'), JSON.stringify({ sounds: w.sounds }));
      await writeFile(path.join(dir, 'camera.json'), JSON.stringify({ frames: [camera(0), camera(100), camera(200)] }));
    }
    return { id, dir: id, manifestSha256: sha(manifest) };
  }

  beforeAll(async () => { root = await mkdtemp(path.join(tmpdir(), 'mix-runs-')); });
  afterAll(async () => { await rm(root, { recursive: true, force: true }); });

  it("maps each run's windows from the files of that run, and each manifest hash is what the edit recorded", async () => {
    const a = await writeRun('ok-A', [{ id: 'S1', session: 'D', start: 100, sounds: [sound('charge_detonate', 100, 100)] }]);
    const b = await writeRun('ok-B', [{ id: 'N2', session: 'N', start: 50, sounds: [sound('explosion_near', 100, 50)] }]);
    const byRun = await loadEditSidecars([a, b], root);
    expect([...byRun.keys()]).toEqual(['ok-A', 'ok-B']);
    expect([...byRun.get('ok-A')!.keys()]).toEqual(['S1']);
    expect([...byRun.get('ok-B')!.keys()]).toEqual(['N2']);
    const { placed } = mapSoundsByRun([
      { segment: 'S1', windowId: 'S1', run: 'ok-A', first: 30, end: 270, outFirst: 0 },
      { segment: 'N2', windowId: 'N2', run: 'ok-B', first: 30, end: 270, outFirst: 900 },
    ], byRun, { durations });
    expect(placed.map((p) => [p.name, p.source.run, p.source.window, p.source.session])).toEqual([
      ['charge_detonate', 'ok-A', 'S1', 200],
      ['explosion_near', 'ok-B', 'N2', 150],
    ]);
  });

  it.each([['first', 'bad1-A', 'bad1-B'], ['second', 'bad2-A', 'bad2-B']])('refuses an edit whose %s run\'s manifest changed since it was made, naming that run', async (which, idA, idB) => {
    const a = await writeRun(idA, [{ id: 'S1', session: 'D', start: 0, sounds: [] }]);
    const b = await writeRun(idB, [{ id: 'N2', session: 'N', start: 0, sounds: [] }]);
    const changed = which === 'first' ? a : b;
    await writeFile(path.join(root, changed.dir, 'manifest.json'), JSON.stringify({ clips: [{ id: 'S1', file: 'S1/clip.mp4' }, { id: 'extra', file: 'extra/clip.mp4' }] }));
    await expect(loadEditSidecars([a, b], root)).rejects.toThrow(new RegExp(`${changed.id}.*manifest changed`));
  });

  it("lists a run's windows in its manifest's order, whichever file is read first", async () => {
    const ids = ['S9', 'S1', 'N2', 'S4', 'C3', 'S5'];
    const a = await writeRun('ordered', ids.map((id, i) => ({ id, session: 'D', start: i * 100, sounds: i % 2 ? [] : [sound('crumble_small', 5, i * 100)] })));
    expect([...(await loadEditSidecars([a], root)).get('ordered')!.keys()]).toEqual(ids);
  });

  it('accepts a single run exactly as before', async () => {
    const a = await writeRun('single', [{ id: 'S1', session: 'D', start: 0, sounds: [sound('crumble_small', 5, 0)] }]);
    const byRun = await loadEditSidecars([a], root);
    expect(byRun.size).toBe(1);
    expect(byRun.get('single')!.get('S1')).toMatchObject({ id: 'S1', session: 'D', start: 0, stride: 1 });
    expect(byRun.get('single')!.get('S1')!.sounds).toHaveLength(1);
  });
});

// ---- beds and the fixture for the 95 s film ------------------------------------------------------------------------

describe('beds under the v2 cut', () => {
  const at = (id: string, a: number, b: number) => ({ id, outFirst: Math.round(a * 60), outEnd: Math.round(b * 60) });
  const v2 = [at('S1', 0, 4), at('S2', 4, 16), at('N1', 16, 22), at('C1', 22, 32), at('S4', 32, 35), at('S5', 35, 39.5)];

  it('puts the ambience under 0 to S4 and the wind under S1 and S2 as one stretch, with no S7c', () => {
    const r = bedRegions(v2, 'v2');
    expect(r.ambience).toEqual([{ from: 0, to: 32 }]);
    expect(r.wind).toEqual([{ from: 0, to: 16 }]);
    expect(WIND_UNDER.v2).toEqual(['S1', 'S2']);
  });

  it("still wants v1's S7c for the v1 film, and refuses a film without S1, S2 or S4", () => {
    expect(() => bedRegions(v2)).toThrow(/S7c/);
    expect(() => bedRegions(v2, 'v1')).toThrow(/S7c/);
    expect(() => bedRegions(v2.filter((s) => s.id !== 'S2'), 'v2')).toThrow(/S2/);
    expect(() => bedRegions(v2.filter((s) => s.id !== 'S4'), 'v2')).toThrow(/S4/);
    expect(WIND_UNDER.v1).toEqual(['S1', 'S2', 'S7c']);
  });

  it('makes the fixture bed as long as the film it goes under', () => {
    expect(fixtureArgs('o.wav').join(' ')).toMatch(/duration=78/);
    const args = fixtureArgs('o.wav', 95);
    const sources = args.filter((a) => a.includes('duration='));
    expect(sources).toHaveLength(6); // two noise channels and four sines
    expect(sources.every((a) => /duration=95(:|$)/.test(a))).toBe(true);
  });
});

// ---- the duck check of a preview ------------------------------------------------------------------------------------

describe('the duck check of a preview with slates', () => {
  it('needs two standing-alone impacts unless a preview asks for one with --allow-sparse-duck', () => {
    expect(DUCK_MIN_IMPACTS).toBe(2);
    expect(duckMinimum('final', false)).toBe(2);
    expect(duckMinimum('preview', false)).toBe(2);
    expect(duckMinimum('preview', true)).toBe(1);
  });

  it('refuses the flag for a final edit', () => {
    expect(() => duckMinimum('final', true)).toThrow(/preview/);
  });

  it('still wants every qualifying impact to duck, and at least one to qualify', () => {
    expect(duckVerdict([true], duckMinimum('preview', true)).pass).toBe(true);
    expect(duckVerdict([false], duckMinimum('preview', true)).pass).toBe(false);
    expect(duckVerdict([], duckMinimum('preview', true)).pass).toBe(false);
    expect(duckVerdict([true], duckMinimum('final', false)).pass).toBe(false); // what a final is held to
  });

  it('is off unless asked for on the command line', () => {
    const base = ['--edit', 'e.json', '--out', 'o', '--fixture'];
    expect(parseArgs(base).allowSparseDuck).toBe(false);
    expect(parseArgs([...base, '--allow-sparse-duck']).allowSparseDuck).toBe(true);
    expect(() => parseArgs([...base, '--nope'])).toThrow(/unknown argument/);
  });
});
