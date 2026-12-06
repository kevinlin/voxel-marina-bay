// Session N, NS Square (docs/specs/design_trailer-v2.md, shot list rows N1 and N2, "New rules for cameras", "Payoff evidence").
// These are the contract tests for trailer/shots-n.ts: geometry and timing of both windows, and the expectations N2 declares.
// Whether the game does what the plan expects (activation, the roof coming down) is judged by the capture run's checks, not here.
import { describe, expect, it } from 'vitest';
import { AIRSTRIKE, METEOR } from '../../src/game/tools';
import {
  MAX_DRONE_SPEED, eyeSpeeds, inCentralView, lookPose, peakSpeed, sampleCamera, screenOf, type CameraPath, type Vec3,
} from '../../trailer/camera';
import { clearanceProblems, nsStageCentre } from '../../trailer/clearance';
import { ATTRIBUTION_SLACK, TOOL_RADIUS, validateExpectations } from '../../trailer/payoff';
import { resolveUse, resolveWindows, type ShotWindow } from '../../trailer/shots';
import { buildingFootprints, lmPos } from '../../trailer/places';
import { windowsN } from '../../trailer/shots-n';
import { HANDLE, cutFrames, scheduleActions, validateTimeline, windowFrames, windowRange } from '../../trailer/timeline';

const [SX, SZ] = nsStageCentre();
const DEG = Math.PI / 180;
const W = windowsN();
const by = (id: string): ShotWindow => W.find((w) => w.id === id)!;
const N1 = by('N1'), N2 = by('N2');

const azOf = (p: Vec3): number => Math.atan2(p[2] - SZ, p[0] - SX) / DEG;
const radiusOf = (p: Vec3): number => Math.hypot(p[0] - SX, p[2] - SZ);
const eyeAt = (path: CameraPath, f: number): Vec3 => sampleCamera(path, f).eye;
const wrap = (d: number): number => ((((d + 180) % 360) + 360) % 360) - 180;
/** Signed degrees the eye turns round the stage between two path frames (positive: azimuth grows, east to south to west). */
function sweep(path: CameraPath, from: number, to: number): number {
  let total = 0, prev = azOf(eyeAt(path, from));
  for (let f = from + 1; f <= to; f++) {
    const a = azOf(eyeAt(path, f));
    total += wrap(a - prev);
    prev = a;
  }
  return total;
}
const frames = (w: ShotWindow): number[] => Array.from({ length: windowFrames(w.cut) }, (_, i) => i);
const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

describe('session N: two windows on a valid timeline', () => {
  it('are N1 (6 s) then N2 (10 s), both drone shots of session N', () => {
    expect(W.map((w) => [w.id, w.session, w.kind, w.cut])).toEqual([['N1', 'N', 'drone', cutFrames(6)], ['N2', 'N', 'drone', cutFrames(10)]]);
    expect(resolveWindows('N').map((w) => w.id)).toEqual(['N1', 'N2']);
  });

  it('give every camera path as many frames as its window saves', () => {
    for (const w of W) expect(w.camera.frames, w.id).toBe(windowFrames(w.cut));
  });

  it('do not overlap, and every action sits in unsaved frames or in its own window', () => {
    expect(validateTimeline(W)).toEqual([]);
  });

  it('keep every camera sample, handles included, 8 m clear of tall footprints and the NS Square bowl', () => {
    for (const w of W) expect(clearanceProblems(w.id, w.camera), w.id).toEqual([]);
  });

  it('never fly faster than 120 m/s', () => {
    for (const w of W) expect(peakSpeed(w.camera), `${w.id} peak m/s`).toBeLessThanOrEqual(MAX_DRONE_SPEED);
  });

  it('declare nothing the runner would refuse (impact windows, gone reference frames)', () => {
    expect(validateExpectations(W)).toEqual([]);
  });
});

describe('N1: the calm arc round the bowl', () => {
  it('is pristine: nothing is fired, nothing expected, nothing checked', () => {
    expect(N1.actions).toEqual([]);
    expect(N1.impacts ?? []).toEqual([]);
    expect(N1.checks).toEqual([]);
  });

  it('turns 150 to 180 degrees round the stage (the cut alone covers at least 150)', () => {
    const cut = Math.abs(sweep(N1.camera, HANDLE, HANDLE + N1.cut - 1));
    const all = Math.abs(sweep(N1.camera, 0, N1.camera.frames - 1));
    expect(cut).toBeGreaterThanOrEqual(150);
    expect(all).toBeLessThanOrEqual(180);
  });

  it('turns one way only', () => {
    const signs = new Set<number>();
    for (let f = 1; f < N1.camera.frames; f++) signs.add(Math.sign(wrap(azOf(eyeAt(N1.camera, f)) - azOf(eyeAt(N1.camera, f - 1)))));
    expect(signs.size).toBe(1);
  });

  it('stays 150 to 200 m from the stage centre', () => {
    for (const f of frames(N1)) {
      const r = radiusOf(eyeAt(N1.camera, f));
      expect(r, `frame ${f}`).toBeGreaterThanOrEqual(150);
      expect(r, `frame ${f}`).toBeLessThanOrEqual(200);
    }
  });

  it('flies 50 to 60 m up over the bay side (the open south to west arc) and at least 90 m up over the land side (north-east)', () => {
    let bay = 0, land = 0;
    for (const f of frames(N1)) {
      const [x, y, z] = eyeAt(N1.camera, f);
      const az = azOf([x, y, z]);
      if (az >= 90 && az <= 180) { bay++; expect(y, `bay side, frame ${f}`).toBeGreaterThanOrEqual(50); expect(y, `bay side, frame ${f}`).toBeLessThanOrEqual(60); }
      if (az >= -90 && az <= 15) { land++; expect(y, `land side, frame ${f}`).toBeGreaterThanOrEqual(90); }
    }
    expect(bay, 'frames over the bay side').toBeGreaterThan(0);
    expect(land, 'frames over the land side').toBeGreaterThan(0);
  });

  it('looks at the stage about 15 m up, on every frame', () => {
    for (const f of frames(N1)) {
      const [x, y, z] = sampleCamera(N1.camera, f).target;
      expect(Math.hypot(x - SX, z - SZ), `frame ${f}`).toBeLessThanOrEqual(6);
      expect(y, `frame ${f}`).toBeGreaterThanOrEqual(10);
      expect(y, `frame ${f}`).toBeLessThanOrEqual(20);
    }
  });

  it('ends on the east side with the stage in the central view and the CBD skyline in frame behind the bay (ns4-east.jpg)', () => {
    const last = sampleCamera(N1.camera, N1.camera.frames - 1);
    const az = azOf(last.eye);
    expect(az).toBeGreaterThanOrEqual(-40);
    expect(az).toBeLessThanOrEqual(15);
    const pose = lookPose(last.eye, last.target);
    expect(inCentralView(pose, [SX, 15, SZ])).toBe(true);
    // the skyline behind the bay, a kilometre west-south-west of the stage: Maybank Tower, One Raffles Place, UOB Plaza (registry placements)
    for (const id of ['maybank-tower', 'one-raffles-place-t1', 'uob-plaza-one']) {
      const [x, , z] = lmPos(id);
      const s = screenOf(pose, [x, 120, z]);
      expect(s, `${id} is in front of the lens`).toBeDefined();
      expect(Math.abs(s!.x), `${id} is across the frame`).toBeLessThanOrEqual(0.8);
    }
    // and so is the bay between: the Merlion's headland is in the middle of the frame
    const [mx, , mz] = lmPos('merlion');
    expect(Math.abs(screenOf(pose, [mx, 10, mz])!.x)).toBeLessThanOrEqual(0.5);
  });
});

describe('N2: the lap under fire', () => {
  const cutStart = HANDLE, cutEnd = HANDLE + N2.cut - 1;

  it('is one full lap inside the cut: 360 degrees, one way only', () => {
    expect(Math.abs(sweep(N2.camera, cutStart, cutEnd))).toBeGreaterThan(359);
    expect(Math.abs(sweep(N2.camera, cutStart, cutEnd))).toBeLessThan(361);
    const signs = new Set<number>();
    for (let f = 1; f < N2.camera.frames; f++) signs.add(Math.sign(wrap(azOf(eyeAt(N2.camera, f)) - azOf(eyeAt(N2.camera, f - 1)))));
    expect(signs.size).toBe(1);
  });

  it('keeps 150 to 170 m from the stage centre and above the 80 m building to the north (eye - 5 m clears it)', () => {
    for (const f of frames(N2)) {
      const [x, y, z] = eyeAt(N2.camera, f);
      expect(radiusOf([x, y, z]), `frame ${f}`).toBeGreaterThanOrEqual(150);
      expect(radiusOf([x, y, z]), `frame ${f}`).toBeLessThanOrEqual(170);
      expect(y, `frame ${f}`).toBeGreaterThanOrEqual(86);
    }
  });

  it('holds one speed through the cut and eases only in the handles', () => {
    const speeds = eyeSpeeds(N2.camera);
    const cruise = median(speeds.slice(cutStart, cutEnd));
    for (let i = cutStart + 1; i < cutEnd; i++) expect(Math.abs(speeds[i] / cruise - 1), `speed between frames ${i} and ${i + 1}`).toBeLessThan(0.01);
    // handles: from rest up to the cruise at the cut's first frame, and back down to rest after its last
    expect(speeds[0]).toBeLessThan(cruise * 0.1);
    expect(speeds[speeds.length - 1]).toBeLessThan(cruise * 0.1);
    for (let i = 1; i < cutStart; i++) expect(speeds[i], `speed into the cut at ${i}`).toBeGreaterThanOrEqual(speeds[i - 1] - 1e-9);
    for (let i = cutEnd + 1; i < speeds.length; i++) expect(speeds[i], `speed out of the cut at ${i}`).toBeLessThanOrEqual(speeds[i - 1] + 1e-9);
    expect(cruise).toBeLessThan(MAX_DRONE_SPEED);
  });

  const impacts = N2.impacts ?? [];
  const travel = Math.sign(sweep(N2.camera, cutStart, cutEnd));
  const mid = (i: { from: number; to: number }): number => Math.round((i.from + i.to) / 2);

  it('expects at least 8 impacts, all meteors or air strikes', () => {
    expect(impacts.length).toBeGreaterThanOrEqual(8);
    for (const i of impacts) expect(['meteor', 'airstrike']).toContain(i.tool);
    expect(impacts.some((i) => i.tool === 'meteor')).toBe(true);
    expect(impacts.some((i) => i.tool === 'airstrike')).toBe(true);
  });

  it('is about half meteors (45 to 60% of the blasts in the cut), the rest air-strike bombs, in three strikes at most', () => {
    const meteors = impacts.filter((i) => i.tool === 'meteor').length;
    expect(meteors / impacts.length, `${meteors} meteors of ${impacts.length} blasts`).toBeGreaterThanOrEqual(0.45);
    expect(meteors / impacts.length, `${meteors} meteors of ${impacts.length} blasts`).toBeLessThanOrEqual(0.6);
    expect(impacts.filter((i) => i.tool === 'airstrike').length / AIRSTRIKE.bombs, 'air strikes').toBeLessThanOrEqual(3);
  });

  it('keeps a blast every 0.3 to 0.6 s from the first to the last, and never more than three bombs in a row', () => {
    const ordered = [...impacts].sort((a, b) => mid(a) - mid(b));
    for (let k = 1; k < ordered.length; k++) {
      const gap = mid(ordered[k]) - mid(ordered[k - 1]);
      expect(gap, `blasts ${k - 1} and ${k}`).toBeGreaterThanOrEqual(18);
      expect(gap, `blasts ${k - 1} and ${k}`).toBeLessThanOrEqual(36);
    }
    let run = 0, longest = 0;
    for (const i of ordered) { run = i.tool === 'airstrike' ? run + 1 : 0; longest = Math.max(longest, run); }
    expect(longest).toBeLessThanOrEqual(AIRSTRIKE.bombs);
  });

  it('lands each on the back facade or the ring roof, never in the bowl\'s open arc (south to west)', () => {
    for (const [k, i] of impacts.entries()) {
      const r = radiusOf(i.p), az = azOf(i.p);
      expect(r, `impact ${k} radius`).toBeGreaterThanOrEqual(79);
      expect(r, `impact ${k} radius`).toBeLessThanOrEqual(104);
      expect(i.p[1], `impact ${k} height`).toBeGreaterThanOrEqual(8);
      expect(i.p[1], `impact ${k} height`).toBeLessThanOrEqual(40);
      expect(az > 93 && az < 177, `impact ${k} at azimuth ${az.toFixed(0)} is in the open arc`).toBe(false);
    }
  });

  it('puts each in the central 80% of the frame within 129 m of the eye, inside the cut, on every frame of its window', () => {
    for (const [k, i] of impacts.entries()) {
      expect(i.from, `impact ${k}`).toBeGreaterThanOrEqual(cutStart);
      expect(i.to, `impact ${k}`).toBeLessThan(cutStart + N2.cut);
      expect(i.to - i.from, `impact ${k} window width`).toBeLessThanOrEqual(6);
      for (let f = i.from; f <= i.to; f++) {
        const key = sampleCamera(N2.camera, f);
        const pose = lookPose(key.eye, key.target);
        expect(inCentralView(pose, i.p), `impact ${k} (${i.tool}) at window frame ${f} is in the central view`).toBe(true);
        const d = Math.hypot(i.p[0] - key.eye[0], i.p[1] - key.eye[1], i.p[2] - key.eye[2]);
        expect(d, `impact ${k} at window frame ${f}`).toBeLessThanOrEqual(129);
      }
    }
  });

  it('puts each just ahead of the camera along its flight, on the side the camera is on', () => {
    for (const [k, i] of impacts.entries()) {
      const eye = eyeAt(N2.camera, mid(i));
      const ahead = wrap(azOf(i.p) - azOf(eye)) * travel;
      expect(ahead, `impact ${k} is ${ahead.toFixed(0)} degrees ahead of the camera`).toBeGreaterThanOrEqual(-5);
      expect(ahead, `impact ${k} is ${ahead.toFixed(0)} degrees ahead of the camera`).toBeLessThanOrEqual(45);
    }
  });

  it('spaces the impacts at least 9 frames apart (the game plays a sound once per 0.12 s)', () => {
    const at = impacts.map(mid).sort((a, b) => a - b);
    for (let k = 1; k < at.length; k++) expect(at[k] - at[k - 1], `impacts at ${at[k - 1]} and ${at[k]}`).toBeGreaterThanOrEqual(9);
  });

  it('spreads the impacts over the lap: the first in the cut\'s first second, the last in its last 6 seconds', () => {
    const at = impacts.map(mid);
    expect(Math.min(...at)).toBeLessThan(cutStart + 60);
    expect(Math.max(...at)).toBeGreaterThan(cutStart + 240);
  });

  // The weapon actions, replayed through the game's own timing: what each one lands, where and when.
  interface Landing { tool: string; frame: number; p: Vec3 }
  const landings = (): Landing[] => {
    const out: Landing[] = [];
    for (const s of scheduleActions(W)) {
      const a = s.action;
      if (a.kind !== 'use' || (a.tool !== 'meteor' && a.tool !== 'airstrike')) continue;
      const rel = s.frame - N2.start;
      const { from, dir } = resolveUse(a, sampleCamera(N2.camera, Math.max(0, rel)));
      // the ray's first surface is the aim point itself (the planner aims at surface points), so the blast lands on it
      const aim = Array.isArray(a.aim) ? a.aim : undefined;
      expect(aim, 'weapon actions of N2 aim at a point').toBeDefined();
      const h = Math.hypot(dir[0], dir[2]);
      if (a.tool === 'meteor') out.push({ tool: 'meteor', frame: rel + Math.round(METEOR.fall * 60), p: aim! });
      else for (let b = 0; b < AIRSTRIKE.bombs; b++) {
        out.push({ tool: 'airstrike', frame: rel + Math.round((AIRSTRIKE.delay + b * AIRSTRIKE.interval) * 60), p: [aim![0] + (dir[0] / h) * AIRSTRIKE.spacing * b, aim![1], aim![2] + (dir[2] / h) * AIRSTRIKE.spacing * b] });
      }
      void from;
    }
    return out;
  };

  it('declares exactly the blasts its weapon actions will land, at the frames and places the game\'s timing gives', () => {
    const lands = landings();
    expect(lands.length).toBe(impacts.length);
    for (const l of lands) {
      const hit = impacts.filter((i) => i.tool === l.tool && l.frame >= i.from && l.frame <= i.to && Math.hypot(i.p[0] - l.p[0], i.p[2] - l.p[2]) <= 2 && Math.abs(i.p[1] - l.p[1]) <= 2);
      expect(hit.length, `${l.tool} landing at window frame ${l.frame} at (${l.p.map((v) => v.toFixed(0)).join(', ')})`).toBe(1);
    }
  });

  it('keeps every expected point within its tool\'s attribution reach of where its action aims, so a logged blast can be matched', () => {
    for (const i of impacts) expect(TOOL_RADIUS[i.tool] + ATTRIBUTION_SLACK).toBeGreaterThan(2);
  });

  /** Is [x, z] inside the footprint's outer ring? */
  const insideRing = (x: number, z: number, ring: readonly [number, number][]): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i], [xj, zj] = ring[j];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  };

  it('fires each weapon along a ray that reaches its aim point first: no building stands in the way (a long low run once sent a strike onto the 83 m Mandarin Oriental)', () => {
    const footprints = buildingFootprints();
    for (const s of schedule) {
      const a = s.action;
      if (a.kind !== 'use' || (a.tool !== 'meteor' && a.tool !== 'airstrike') || !Array.isArray(a.aim) || !a.from) continue;
      const [ax, ay, az] = a.aim;
      const mine = footprints.filter((f) => insideRing(ax, az, f.outer)); // a footprint the aim point is in is the target's own
      const len = Math.hypot(a.from[0] - ax, a.from[1] - ay, a.from[2] - az);
      for (let d = 0; d < len - 2; d += 0.5) {
        const t = d / len;
        const x = a.from[0] + (ax - a.from[0]) * t, y = a.from[1] + (ay - a.from[1]) * t, z = a.from[2] + (az - a.from[2]) * t;
        for (const f of footprints) {
          if (mine.includes(f) || f.height < y) continue;
          expect(insideRing(x, z, f.outer), `${a.tool} called at session frame ${s.frame}: its ray is ${y.toFixed(0)} m up inside ${f.name ?? 'a building'} (${f.height} m) at (${x.toFixed(0)}, ${z.toFixed(0)})`).toBe(false);
        }
      }
    }
  });

  // The primer and the checks.
  const sessionFrame = (s: { frame: number }): number => s.frame;
  const schedule = scheduleActions(W);
  const uses = schedule.filter((s) => s.action.kind === 'use');
  const firstWeapon = uses.find((s) => s.action.kind === 'use' && (s.action.tool === 'meteor' || s.action.tool === 'airstrike'))!;
  const primer = uses[0];
  const roofCheck = N2.checks.find((c) => c.kind === 'gone');

  it('primes NS Square with one unseen hit in the gap after N1, before any weapon of N2 is called', () => {
    expect(primer.action.kind === 'use' && primer.action.tool !== 'meteor' && primer.action.tool !== 'airstrike', 'the primer is not one of the weapons').toBe(true);
    expect(sessionFrame(primer)).toBeGreaterThanOrEqual(windowRange(N1).end);
    expect(sessionFrame(primer)).toBeLessThan(N2.start);
    expect(sessionFrame(primer)).toBeLessThan(sessionFrame(firstWeapon));
    expect(uses.filter((s) => s.frame < sessionFrame(firstWeapon)), 'the primer is the only hit before the first weapon').toEqual([primer]);
    expect(uses.every((s) => s.frame >= windowRange(N1).end), 'nothing is fired inside or before N1').toBe(true);
  });

  it('aims the primer more than 30 m outside the roof samples, so it does not count as an action aimed at the roof', () => {
    expect(roofCheck?.kind).toBe('gone');
    if (roofCheck?.kind !== 'gone' || primer.action.kind !== 'use' || !Array.isArray(primer.action.aim)) throw new Error('needs a gone check and a point-aimed primer');
    const xs = roofCheck.points.map((p) => p[0]), zs = roofCheck.points.map((p) => p[2]);
    const [x, , z] = primer.action.aim;
    const inside = x >= Math.min(...xs) - 30 && x <= Math.max(...xs) + 30 && z >= Math.min(...zs) - 30 && z <= Math.max(...zs) + 30;
    expect(inside).toBe(false);
  });

  it('requires 8 impacts within 129 m, in the cut and central', () => {
    const c = N2.checks.find((k) => k.kind === 'impacts');
    expect(c?.kind).toBe('impacts');
    if (c?.kind !== 'impacts') return;
    expect(c.required).toBe(true);
    expect(c.min).toBeGreaterThanOrEqual(8);
    expect(c.within).toBe(129);
  });

  it('judges the ring roof by a required gone check: samples on the slab, NS Square named, a reference frame after the primer and before the first weapon, a share of at least 25%', () => {
    expect(roofCheck?.kind).toBe('gone');
    if (roofCheck?.kind !== 'gone') return;
    expect(roofCheck.required).toBe(true);
    expect(roofCheck.item).toBe('landmark:ns-square');
    expect(roofCheck.share ?? 0.8).toBeGreaterThanOrEqual(0.25);
    expect(roofCheck.points.length).toBeGreaterThanOrEqual(60);
    for (const p of roofCheck.points) {
      const r = radiusOf(p), az = azOf(p);
      expect(r).toBeGreaterThanOrEqual(80);
      expect(r).toBeLessThanOrEqual(100);
      expect(p[1]).toBeGreaterThanOrEqual(24); // the roof follows the bowl's height: 27 m at its open ends, 37 m round the back
      expect(p[1]).toBeLessThanOrEqual(39);
      expect(az > 91 && az < 179, `roof sample at azimuth ${az.toFixed(0)} is in the open arc`).toBe(false);
    }
    const ref = N2.start + roofCheck.reference!;
    expect(roofCheck.reference, 'the reference frame is an unsaved frame before the window').toBeLessThan(0);
    expect(ref).toBeGreaterThan(sessionFrame(primer));
    expect(ref).toBeLessThan(sessionFrame(firstWeapon));
  });
});
