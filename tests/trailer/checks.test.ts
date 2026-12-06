import { describe, expect, it } from 'vitest';
import type { CameraPose, SoundEntry } from '../../src/types';
import { lookPose, type Vec3 } from '../../trailer/camera';
import { evaluateChecks, type CheckRecord } from '../../trailer/checks';
import type { GoneReading } from '../../trailer/payoff';
import type { CheckSpec, ShotAction, ShotWindow } from '../../trailer/shots';
import { windowsN } from '../../trailer/shots-n';
import { HANDLE, WARMUP, windowFrames } from '../../trailer/timeline';

const base = windowsN()[1]; // N2: 10 s
const FRAMES = windowFrames(base.cut);
const POSE: CameraPose = lookPose([0, 60, 110], [0, 20, 0]); // 117 m from the origin, looking at it
const poses = (p: CameraPose = POSE): Map<number, CameraPose> => new Map(Array.from({ length: FRAMES }, (_, i) => [i, p]));

const makeRecord = (o: { checks: CheckSpec[]; impacts?: ShotWindow['impacts']; actions?: { at: number; do: ShotAction }[]; pose?: CameraPose; gone?: Map<number, GoneReading> }): CheckRecord => ({
  w: { ...base, start: 1000, checks: o.checks, impacts: o.impacts ?? [], actions: o.actions ?? [] },
  poses: poses(o.pose),
  series: { top: [], crown: [] },
  awake: [{ rel: 0, value: 0 }, { rel: FRAMES - 1, value: 0 }],
  actions: [],
  gone: o.gone ?? new Map(),
});
/** A sound the page logged `rel` frames into the window (the window starts on session frame 1000, after the warm-up). */
const sound = (rel: number, p: Vec3, name = 'meteor_impact'): SoundEntry => ({ name, p, gain: 1, frame: WARMUP + 1000 + rel });
const at = (rel: number, p: Vec3): SoundEntry[] => [sound(rel, p), sound(rel, p, 'explosion_near')];
const find = (r: ReturnType<typeof evaluateChecks>, name: RegExp) => r.checks.find((c) => name.test(c.name))!;

describe('impacts in a window\'s checks', () => {
  const eight: Vec3[] = Array.from({ length: 8 }, (_, i) => [-35 + i * 10, 20, 0]);
  const expected = eight.map((p, i) => ({ tool: 'meteor' as const, p, from: HANDLE + 20 + i * 40, to: HANDLE + 20 + i * 40 + 30 }));
  const sounds = eight.flatMap((p, i) => at(HANDLE + 30 + i * 40, p));

  it('attributes the window\'s blasts and counts eight distinct qualifying impacts', () => {
    const rec = makeRecord({ checks: [{ kind: 'impacts', required: true, min: 8, within: 129 }], impacts: expected });
    const r = evaluateChecks(rec, sounds);
    expect(r.impacts.counted).toHaveLength(8);
    expect(r.impacts.missed).toEqual([]);
    expect(find(r, /impacts/).result.pass).toBe(true);
    expect(find(r, /impacts/).required).toBe(true);
    expect(r.impacts.counted[0]).toMatchObject({ tool: 'meteor', central: true, inCut: true });
  });

  it('fails with seven, and says which action got no blast', () => {
    const rec = makeRecord({ checks: [{ kind: 'impacts', required: true, min: 8, within: 129 }], impacts: expected });
    const r = evaluateChecks(rec, sounds.slice(0, -2));
    expect(find(r, /impacts/).result.pass).toBe(false);
    expect(r.impacts.missed).toEqual([7]);
  });

  it('fails when the eye is too far, even if the blasts are in the central view', () => {
    const far = lookPose([0, 60, 200], [0, 20, 0]);
    const rec = makeRecord({ checks: [{ kind: 'impacts', required: true, min: 8, within: 129 }], impacts: expected, pose: far });
    expect(find(evaluateChecks(rec, sounds), /impacts/).result.pass).toBe(false);
  });

  it('keeps the attribution in the result for a window with impacts but no check', () => {
    const r = evaluateChecks(makeRecord({ checks: [], impacts: expected }), sounds);
    expect(r.checks).toEqual([]);
    expect(r.impacts.counted).toHaveLength(8);
  });

  it('wants one qualifying impact from each tool in eachOf', () => {
    const exp = [
      { tool: 'meteor' as const, p: [0, 20, 0] as Vec3, from: 80, to: 200 },
      { tool: 'rocket' as const, p: [10, 20, 0] as Vec3, from: 80, to: 200 },
    ];
    const rec = makeRecord({ checks: [{ kind: 'impacts', required: true, eachOf: ['meteor', 'rocket'] }], impacts: exp });
    expect(find(evaluateChecks(rec, [...at(100, [0, 20, 0])]), /impacts/).result.pass).toBe(false);
    expect(find(evaluateChecks(rec, [...at(100, [0, 20, 0]), ...at(120, [10, 20, 0])]), /impacts/).result.pass).toBe(true);
  });
});

describe('spread checks', () => {
  it('lays an air strike\'s bombs across the frame: three bombs 15 m apart seen from the cut\'s last frame', () => {
    const near = lookPose([0, 30, 60], [0, 20, 0]); // half-width at 60 m: 55 m, so 30 m across is 27%
    const bombs: Vec3[] = [[-15, 20, 0], [0, 20, 0], [15, 20, 0]];
    const exp = bombs.map((p) => ({ tool: 'airstrike' as const, p, from: 60, to: 200 }));
    const check: CheckSpec = { kind: 'spread', tool: 'airstrike', min: 3, share: 0.12, required: true };
    const rec = makeRecord({ checks: [check], impacts: exp, pose: near });
    const sounds = bombs.flatMap((p, i) => at(HANDLE + 40 + i * 10, p));
    expect(find(evaluateChecks(rec, sounds), /spread/).result.pass).toBe(true);
    expect(find(evaluateChecks(rec, sounds.slice(0, 4)), /spread/).result.pass).toBe(false); // two bombs only
    const wide = makeRecord({ checks: [{ ...check, share: 0.5 }], impacts: exp, pose: near });
    expect(find(evaluateChecks(wide, sounds), /spread/).result.pass).toBe(false); // 27% is not 50%
  });

  it('lays a charge group across the frame: the charges the window places before its first detonation', () => {
    const near = lookPose([0, 30, 40], [0, 20, 0]); // 40 m: half-width 37 m
    const sites: Vec3[] = [[-9, 20, 0], [-3, 20, 0], [3, 20, 0], [9, 20, 0]];
    const place = (i: number): { at: number; do: ShotAction } => ({ at: 100 + i * 10, do: { kind: 'place', p: sites[i], n: [0, 0, 1] } });
    const detonate = { at: 300, do: { kind: 'detonate' } as ShotAction };
    const check: CheckSpec = { kind: 'spread', tool: 'charge', min: 4, share: 0.15, within: 50, required: true };
    const four = makeRecord({ checks: [check], actions: [place(0), place(1), place(2), place(3), detonate], pose: near });
    expect(find(evaluateChecks(four, []), /spread/).result.pass).toBe(true); // 18 m of 74 m = 24%
    const three = makeRecord({ checks: [check], actions: [place(0), place(1), place(2), detonate], pose: near });
    expect(find(evaluateChecks(three, []), /spread/).result.pass).toBe(false);
    // a charge placed after the detonation is not in the group
    const late = makeRecord({ checks: [check], actions: [place(0), place(1), place(2), detonate, { at: 320, do: { kind: 'place', p: sites[3], n: [0, 0, 1] } }], pose: near });
    expect(find(evaluateChecks(late, []), /spread/).result.pass).toBe(false);
    const far = makeRecord({ checks: [{ ...check, within: 30 }], actions: [place(0), place(1), place(2), place(3), detonate], pose: near });
    expect(find(evaluateChecks(far, []), /spread/).result.pass).toBe(false);
    // charges clicked on like a player (`use` with the charge tool, aimed at a point) count as well; one aimed along the view cannot be placed on the map
    const click = (i: number): { at: number; do: ShotAction } => ({ at: 100 + i * 10, do: { kind: 'use', tool: 'charge', aim: sites[i] } });
    const clicked = makeRecord({ checks: [check], actions: [click(0), click(1), click(2), click(3), detonate], pose: near });
    expect(find(evaluateChecks(clicked, []), /spread/).result.pass).toBe(true);
    const view = makeRecord({ checks: [check], actions: [click(0), click(1), click(2), { at: 130, do: { kind: 'use', tool: 'charge', aim: 'view' } }, detonate], pose: near });
    expect(find(evaluateChecks(view, []), /spread/).result.pass).toBe(false);
    const rocket = makeRecord({ checks: [check], actions: [click(0), click(1), click(2), { at: 130, do: { kind: 'use', tool: 'rocket', aim: sites[3] } }, detonate], pose: near });
    expect(find(evaluateChecks(rocket, []), /spread/).result.pass).toBe(false);
  });
});

describe('gone checks', () => {
  const points: Vec3[] = Array.from({ length: 10 }, (_, i) => [i, 10, 0]);
  const reading = (o: Partial<GoneReading> & { solid: number; air: number }): GoneReading => ({
    activated: o.activated ?? ['ns-square'],
    atReference: points.map((_, i) => (i < o.solid ? 3 : 0)),
    atEnd: points.map((_, i) => (i < o.air ? 0 : 3)),
  });

  it('refuses a target that is not activated at the reference frame', () => {
    const check: CheckSpec = { kind: 'gone', points, min: 8, item: 'ns-square', reference: -60, required: true };
    const rec = (g: GoneReading) => makeRecord({ checks: [check], gone: new Map([[0, g]]) });
    expect(find(evaluateChecks(rec(reading({ solid: 10, air: 10, activated: [] })), []), /gone/).result.pass).toBe(false);
    expect(find(evaluateChecks(rec(reading({ solid: 10, air: 10 })), []), /gone/).result.pass).toBe(true);
  });

  it('refuses a target that is under 80% solid at the reference frame', () => {
    const check: CheckSpec = { kind: 'gone', points, min: 5, item: 'ns-square', reference: -60, required: true };
    const rec = (g: GoneReading) => makeRecord({ checks: [check], gone: new Map([[0, g]]) });
    expect(find(evaluateChecks(rec(reading({ solid: 7, air: 7 })), []), /gone/).result.pass).toBe(false);
    expect(find(evaluateChecks(rec(reading({ solid: 8, air: 8 })), []), /gone/).result.pass).toBe(true);
  });

  it('counts the share against the points solid at the reference, as v1 did without an item', () => {
    const v1: CheckSpec = { kind: 'gone', points, min: 5, required: true };
    const rec = (g: GoneReading) => makeRecord({ checks: [v1], gone: new Map([[0, g]]) });
    expect(find(evaluateChecks(rec(reading({ solid: 6, air: 5, activated: [] })), []), /gone/).result.pass).toBe(true); // 5 of 6 solid are air: 83%
    expect(find(evaluateChecks(rec(reading({ solid: 6, air: 4, activated: [] })), []), /gone/).result.pass).toBe(false);
  });

  it('fails a gone check whose points were never read', () => {
    const v1: CheckSpec = { kind: 'gone', points, min: 5, required: true };
    expect(find(evaluateChecks(makeRecord({ checks: [v1] }), []), /gone/).result.pass).toBe(false);
  });
});

describe('the checks v1 had still work', () => {
  it('passes a blast in frame and a settled window', () => {
    const rec = makeRecord({ checks: [{ kind: 'blast', names: ['meteor_impact'], required: true }, { kind: 'settled' }] });
    const r = evaluateChecks(rec, [sound(HANDLE + 10, [0, 20, 0])]);
    expect(r.checks.map((c) => [c.name, c.result.pass])).toEqual([['blast in frame', true], ['debris settled', true]]);
  });
});
