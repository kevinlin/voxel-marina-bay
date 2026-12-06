import { describe, expect, it } from 'vitest';
import { AIRSTRIKE, CANNON, CHARGE, METEOR, ROCKET, SATCHEL } from '../../src/game/tools';
import { lookPose, type Vec3 } from '../../trailer/camera';
import {
  ATTRIBUTION_SLACK, TOOL_RADIUS, attributeImpacts, evaluateGone, evaluateImpacts, evaluateSpread, frameShare, validateExpectations,
  type AttributedImpact, type ExpectedImpact, type WindowSound,
} from '../../trailer/payoff';
import type { ShotWindow } from '../../trailer/shots';
import { HANDLE, cutFrames, windowFrames } from '../../trailer/timeline';

const CUT = cutFrames(10), FRAMES = windowFrames(CUT);
/** A camera 100 m south of the origin looking north (-z): the origin is dead centre, 100 m away. */
const pose = lookPose([0, 20, 100], [0, 20, 0]);
const opts = { cut: CUT, poseAt: () => pose };
const P: Vec3 = [0, 20, 0];
const at = (p: Vec3, dx: number, dz = 0): Vec3 => [p[0] + dx, p[1], p[2] + dz];
const expectMeteor = (from: number, to: number, p: Vec3 = P): ExpectedImpact => ({ tool: 'meteor', p, from, to });
const blast = (rel: number, p: Vec3, name = 'meteor_impact'): WindowSound => ({ name, p, rel });

describe('impact attribution', () => {
  it("takes each tool's radius from the game's own constants and allows 5 m on top", () => {
    expect(TOOL_RADIUS).toEqual({ meteor: METEOR.radius, satchel: SATCHEL.radius, airstrike: AIRSTRIKE.radius, rocket: ROCKET.radius, cannon: CANNON.radius, charge: CHARGE.width / 2 });
    expect(ATTRIBUTION_SLACK).toBe(5);
  });

  it('counts a blast inside the tool radius plus 5 m and inside the frame window, with where it was on screen', () => {
    const { counted, missed } = attributeImpacts([expectMeteor(100, 130)], [blast(110, at(P, 16))], opts);
    expect(missed).toEqual([]);
    expect(counted).toHaveLength(1);
    expect(counted[0]).toMatchObject({ tool: 'meteor', rel: 110, name: 'meteor_impact', p: [16, 20, 0], central: true, inCut: true });
    expect(counted[0].eyeDistance).toBeCloseTo(Math.hypot(16, 100), 6);
    expect(counted[0].screen!.x).toBeGreaterThan(0); // right of centre
    expect(Math.abs(counted[0].screen!.y)).toBeLessThan(1e-9);
    expect(counted[0].offset).toBeCloseTo(16, 6);
  });

  it('does not count a blast outside the radius plus 5 m (17 m for a meteor), and lists the action as missed', () => {
    const r = attributeImpacts([expectMeteor(100, 130)], [blast(110, at(P, 17.5))], opts);
    expect(r.counted).toEqual([]);
    expect(r.missed).toEqual([0]);
    expect(attributeImpacts([expectMeteor(100, 130)], [blast(110, at(P, 17))], opts).counted).toHaveLength(1); // exactly on the limit counts
    const rocket: ExpectedImpact = { tool: 'rocket', p: P, from: 100, to: 130 };
    expect(attributeImpacts([rocket], [blast(110, at(P, 7.5), 'explosion_near')], opts).counted).toHaveLength(1); // 2.5 + 5
    expect(attributeImpacts([rocket], [blast(110, at(P, 7.6), 'explosion_near')], opts).counted).toHaveLength(0);
  });

  it('does not count a blast outside the frame window, and counts both ends of it', () => {
    const e = [expectMeteor(100, 130)];
    expect(attributeImpacts(e, [blast(99, P)], opts).counted).toHaveLength(0);
    expect(attributeImpacts(e, [blast(131, P)], opts).counted).toHaveLength(0);
    expect(attributeImpacts(e, [blast(100, P)], opts).counted).toHaveLength(1);
    expect(attributeImpacts(e, [blast(130, P)], opts).counted).toHaveLength(1);
  });

  it('counts the several sounds of one blast once (a meteor logs meteor_impact and explosion_near at the same point on the same frame)', () => {
    const sounds = [blast(110, P), blast(110, P, 'explosion_near'), blast(110, at(P, 0, 0.4), 'explosion_near')];
    expect(attributeImpacts([expectMeteor(100, 130)], sounds, opts).counted).toHaveLength(1);
  });

  it('lets one blast count for one action only: two meteors 10 m apart in overlapping windows need two blasts', () => {
    const e = [expectMeteor(100, 130, P), expectMeteor(100, 130, at(P, 10))];
    const one = attributeImpacts(e, [blast(110, at(P, 5))], opts);
    expect(one.counted).toHaveLength(1);
    expect(one.missed).toHaveLength(1);
    const two = attributeImpacts(e, [blast(110, at(P, 1)), blast(112, at(P, 9))], opts);
    expect(two.counted.map((c) => c.rel).sort()).toEqual([110, 112]);
    expect(two.missed).toEqual([]);
  });

  it('only counts blast sounds, and glass_shatter only for the cannon', () => {
    const e = [expectMeteor(100, 130)];
    for (const name of ['crumble_large', 'glass_shatter', 'rocket_launch', 'cannon_fire', 'splash_large']) expect(attributeImpacts(e, [blast(110, P, name)], opts).counted, name).toHaveLength(0);
    const cannon: ExpectedImpact = { tool: 'cannon', p: P, from: 100, to: 130 };
    expect(attributeImpacts([cannon], [blast(110, P, 'glass_shatter')], opts).counted).toHaveLength(1);
    expect(attributeImpacts([cannon], [blast(110, P, 'crumble_large')], opts).counted).toHaveLength(0);
  });

  it('records whether the impact is in the central 80% of its frame, from that frame\'s camera, and whether it falls in the cut', () => {
    const look = lookPose([0, 20, 100], [300, 20, 0]); // looking away east: the origin is off the left edge
    const away = attributeImpacts([expectMeteor(100, 130)], [blast(110, P)], { cut: CUT, poseAt: () => look });
    expect(away.counted[0].central).toBe(false);
    expect(Math.abs(away.counted[0].screen!.x)).toBeGreaterThan(1);
    const handle = attributeImpacts([expectMeteor(5, 20)], [blast(10, P)], opts);
    expect(handle.counted[0].inCut).toBe(false); // frame 10 is inside the 30-frame head handle
    const edge = attributeImpacts([expectMeteor(HANDLE, HANDLE + 5)], [blast(HANDLE + CUT - 1, P), blast(HANDLE + CUT, P)], opts);
    expect(edge.counted).toHaveLength(0); // outside this action's window: nothing counted
    expect(attributeImpacts([expectMeteor(HANDLE + CUT - 2, HANDLE + CUT + 2)], [blast(HANDLE + CUT, P)], opts).counted[0].inCut).toBe(false);
  });

  it('has no screen position and no distance when the camera of that frame is unknown', () => {
    const r = attributeImpacts([expectMeteor(100, 130)], [blast(110, P)], { cut: CUT, poseAt: () => undefined });
    expect(r.counted[0]).toMatchObject({ central: false, screen: undefined, eyeDistance: undefined });
  });

  it('gives eight distinct attributed impacts for eight actions with a blast each', () => {
    const expected = Array.from({ length: 8 }, (_, i) => expectMeteor(40 + 60 * i, 70 + 60 * i, at(P, i * 30)));
    const sounds = expected.flatMap((e, i) => [blast(e.from + 10, at(P, i * 30 + 2)), blast(e.from + 10, at(P, i * 30 + 2), 'explosion_near')]);
    const r = attributeImpacts(expected, sounds, opts);
    expect(r.counted).toHaveLength(8);
    expect(new Set(r.counted.map((c) => `${c.rel}:${c.p.join(',')}`)).size).toBe(8);
  });
});

const impact = (tool: AttributedImpact['tool'], o: Partial<AttributedImpact> = {}): AttributedImpact => ({
  tool, index: 0, rel: 100, name: 'explosion_near', p: P, central: true, inCut: true, eyeDistance: 80, offset: 0, screen: { x: 0, y: 0 }, ...o,
});

describe('the impacts check', () => {
  it('needs the stated number of impacts that are in the cut, in the central view and near enough', () => {
    const seven = Array.from({ length: 7 }, () => impact('meteor'));
    expect(evaluateImpacts({ min: 8, within: 129 }, seven).pass).toBe(false);
    expect(evaluateImpacts({ min: 8, within: 129 }, [...seven, impact('airstrike')]).pass).toBe(true);
    for (const bad of [{ inCut: false }, { central: false }, { eyeDistance: 129.5 }, { eyeDistance: undefined }]) {
      expect(evaluateImpacts({ min: 8, within: 129 }, [...seven, impact('meteor', bad)]).pass, JSON.stringify(bad)).toBe(false);
    }
    expect(evaluateImpacts({ min: 8, within: 129 }, [...seven, impact('meteor', { eyeDistance: 129 })]).pass).toBe(true);
  });

  it('can state the distance per tool, and asks for one qualifying impact from each tool it lists', () => {
    const rule = { eachOf: ['meteor', 'satchel', 'rocket'] as const, within: { meteor: 110, satchel: 50, rocket: 40 } };
    const ok = [impact('meteor', { eyeDistance: 110 }), impact('satchel', { eyeDistance: 50 }), impact('rocket', { eyeDistance: 40 })];
    expect(evaluateImpacts(rule, ok).pass).toBe(true);
    expect(evaluateImpacts(rule, ok.slice(0, 2)).pass).toBe(false);
    expect(evaluateImpacts(rule, [ok[0], ok[1], impact('rocket', { eyeDistance: 41 })]).pass).toBe(false);
    const r = evaluateImpacts(rule, [ok[0], ok[1]]);
    expect(r.detail).toContain('rocket');
  });

  it('counts the qualifying impacts it found in its detail', () => {
    const r = evaluateImpacts({ min: 2 }, [impact('meteor'), impact('meteor', { central: false })]);
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/1 of 2/);
  });
});

describe('the gone check, counted against the points solid at a reference frame', () => {
  const points = Array.from({ length: 10 }, (_, i): Vec3 => [i, 5, 0]);
  const solid = (n: number) => points.map((_, i) => (i < n ? 7 : 0));
  const spec = { points, min: 6, item: 'way/1', share: 0.6 };

  it('refuses a target that activated() does not list', () => {
    const r = evaluateGone(spec, { activated: ['way/2'], atReference: solid(10), atEnd: solid(0) });
    expect(r.pass).toBe(false);
    expect(r.detail).toContain('way/1');
    expect(r.detail).toContain('activated');
  });

  it('refuses a target with fewer than 80% of its points solid at the reference frame', () => {
    const r = evaluateGone(spec, { activated: ['way/1'], atReference: solid(7), atEnd: solid(0) });
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/7 of 10/);
    expect(evaluateGone(spec, { activated: ['way/1'], atReference: solid(8), atEnd: solid(0) }).pass).toBe(true);
  });

  it('counts the share gone against the points that were solid at the reference, not against all points', () => {
    const base = { activated: ['way/1'], atReference: solid(9) };
    // 9 solid at the reference; 5 of them air at the end is 5/9 = 56%
    expect(evaluateGone(spec, { ...base, atEnd: points.map((_, i) => (i < 4 ? 7 : 0)) }).pass).toBe(false);
    // 6 of 9 = 67% passes a 60% share and fails a 70% one
    const end6 = points.map((_, i) => (i < 3 ? 7 : 0));
    expect(evaluateGone(spec, { ...base, atEnd: end6 }).pass).toBe(true);
    expect(evaluateGone({ ...spec, share: 0.7 }, { ...base, atEnd: end6 }).pass).toBe(false);
    // a point that was air at the reference does not count either way
    const r = evaluateGone(spec, { ...base, atEnd: end6 });
    expect(r).toMatchObject({ solid: 9, gone: 6 });
  });

  it('keeps the v1 rule when no item is named: at least `min` solid to begin with, and 80% of them gone', () => {
    const v1 = { points, min: 6 };
    expect(evaluateGone(v1, { activated: [], atReference: solid(6), atEnd: solid(1) }).pass).toBe(true); // 5 of 6 gone = 83%
    expect(evaluateGone(v1, { activated: [], atReference: solid(6), atEnd: solid(2) }).pass).toBe(false); // 4 of 6
    expect(evaluateGone(v1, { activated: [], atReference: solid(5), atEnd: solid(0) }).pass).toBe(false); // fewer than min
  });

  it('refuses a missing reading', () => {
    expect(evaluateGone(spec, { activated: ['way/1'], atReference: undefined, atEnd: solid(0) }).pass).toBe(false);
    expect(evaluateGone(spec, { activated: ['way/1'], atReference: solid(10), atEnd: undefined }).pass).toBe(false);
  });
});

describe('spread across the frame', () => {
  const eye: Vec3 = [0, 20, 100];
  const view = lookPose(eye, [0, 20, 0]);
  /** Points on a line across the view at depth 100 m: the half-width there is tan(27.5deg) * 16/9 * 100, about 92.6 m. */
  const row = (n: number, width: number): Vec3[] => Array.from({ length: n }, (_, i) => [(i / (n - 1)) * width - width / 2, 20, 0] as Vec3);

  it('measures the share of the frame width between the outermost points', () => {
    const { share, inFrame } = frameShare(view, row(2, 0.15 * 2 * 92.6));
    expect(share).toBeCloseTo(0.15, 2);
    expect(inFrame).toBe(true);
    expect(frameShare(view, row(2, 400)).inFrame).toBe(false); // the ends are off the frame
    expect(frameShare(lookPose(eye, [0, 20, 200]), row(2, 20)).inFrame).toBe(false); // behind the lens
  });

  it('passes a group of at least 4 that spans 15% of the frame width within 50 m, and fails each way it can miss', () => {
    const near = lookPose([0, 20, 40], [0, 20, 0]); // half-width at 40 m: 37 m, so 15% is 11.1 m
    const rule = { min: 4, share: 0.15, within: 50 };
    expect(evaluateSpread(rule, row(4, 16), near).pass).toBe(true);
    expect(evaluateSpread(rule, row(3, 16), near).pass).toBe(false); // too few
    expect(evaluateSpread(rule, row(4, 10), near).pass).toBe(false); // too narrow
    expect(evaluateSpread(rule, row(4, 16), lookPose([0, 20, 60], [0, 20, 0])).pass).toBe(false); // 60 m away
    expect(evaluateSpread(rule, row(4, 120), near).pass).toBe(false); // ends out of frame
  });

  it('works for a single air strike: three bombs 15 m apart spanning 12% of the frame width', () => {
    const bombs: Vec3[] = [[-15, 20, 0], [0, 20, 0], [15, 20, 0]];
    expect(evaluateSpread({ min: 3, share: 0.12 }, bombs, lookPose([0, 20, 70], [0, 20, 0])).pass).toBe(true); // 30 / (2 * 64.8) = 23%
    expect(evaluateSpread({ min: 3, share: 0.12 }, bombs, lookPose([0, 20, 200], [0, 20, 0])).pass).toBe(false); // 30 / (2 * 185) = 8%
  });
});

describe('the declared expectations of a window', () => {
  const win = (over: Partial<ShotWindow>): ShotWindow => ({
    id: 'N2', session: 'N', kind: 'drone', label: 'x', camera: { keys: [{ eye: [0, 0, 0], target: [0, 0, 1] }, { eye: [0, 0, 0], target: [0, 0, 1] }], frames: FRAMES },
    cut: CUT, actions: [], checks: [], start: 1000, ...over,
  });

  it('accepts impacts whose frame window sits inside the window, from before to after', () => {
    expect(validateExpectations([win({ impacts: [expectMeteor(40, 70)] })])).toEqual([]);
  });

  it('refuses an impact window that is empty, outside the window, or has a point that is not finite', () => {
    expect(validateExpectations([win({ impacts: [expectMeteor(70, 40)] })])[0]).toMatch(/N2.*empty/);
    expect(validateExpectations([win({ impacts: [expectMeteor(-5, 20)] })])[0]).toMatch(/N2.*outside/);
    expect(validateExpectations([win({ impacts: [expectMeteor(40, FRAMES)] })])[0]).toMatch(/N2.*outside/);
    expect(validateExpectations([win({ impacts: [expectMeteor(40, 70, [Number.NaN, 0, 0])] })])[0]).toMatch(/N2.*point/);
  });

  it('refuses a gone reference that comes at or after the first action aimed at the item, and accepts one before it', () => {
    const pts: Vec3[] = [[100, 10, 100], [120, 10, 110]];
    const check = (reference: number) => ({ kind: 'gone' as const, points: pts, min: 1, required: true, item: 'way/1', reference });
    const aimed = (at: number) => ({ at, do: { kind: 'use' as const, tool: 'meteor' as const, aim: [110, 10, 105] as Vec3 } });
    expect(validateExpectations([win({ checks: [check(-50)], actions: [aimed(-20)] })])).toEqual([]);
    expect(validateExpectations([win({ checks: [check(-20)], actions: [aimed(-20)] })])[0]).toMatch(/reference/);
    expect(validateExpectations([win({ checks: [check(10)], actions: [aimed(-20)] })])[0]).toMatch(/reference/);
    // an action aimed far away does not target the item
    const far = { at: -20, do: { kind: 'use' as const, tool: 'meteor' as const, aim: [900, 10, 900] as Vec3 } };
    expect(validateExpectations([win({ checks: [check(10)], actions: [far] })])).toEqual([]);
    // a named item needs a reference to say where it is read
    expect(validateExpectations([win({ checks: [{ kind: 'gone', points: pts, min: 1, required: true, item: 'way/1' }] })])[0]).toMatch(/reference/);
  });
});
