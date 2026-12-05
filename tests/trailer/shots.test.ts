import { describe, expect, it } from 'vitest';
import {
  MAX_DRONE_SPEED, dist, dot, inCentralView, lookPose, normalize, peakSpeed, sampleCamera, sub,
  type Vec3,
} from '../../trailer/camera';
import {
  PLAN, START_M, ballisticDir, clickAxis, hudAt, planCharges, places, poseAt, resolveUse, resolveWindows, syntheticContext, syntheticRing,
  windowsD, windowsM, type ShotAction, type ShotWindow,
} from '../../trailer/shots';
import { HANDLE, cutFrames, scheduleActions, validateTimeline, windowFrames, windowRange } from '../../trailer/timeline';

const ctx = syntheticContext();
const D = windowsD();
const M = windowsM(ctx);
const byId = (set: ShotWindow[], id: string) => set.find((w) => w.id === id)!;

describe('the shot table', () => {
  it('has the sessions and windows of the spec, in order, with the spec\'s cut lengths', () => {
    expect(D.map((w) => w.id)).toEqual(['S1', 'S2', 'S3a', 'S3b', 'S3c', 'S3d', 'S4']);
    expect(M.map((w) => w.id)).toEqual(['S5', 'S6a', 'S6b', 'S7a', 'S7b', 'S7c', 'S7d', 'S7e', 'S7f-1', 'S7f-2', 'S7f-3', 'S8', 'S9']);
    const seconds: Record<string, number> = {
      S1: 4, S2: 12, S3a: 2.5, S3b: 2.5, S3c: 2.5, S3d: 2.5, S4: 3,
      S5: 5, S6a: 5, S6b: 5, S7a: 2.2, S7b: 2.2, S7c: 2.2, S7d: 2.2, S7e: 2.2, 'S7f-1': 1.5, 'S7f-2': 1.5, 'S7f-3': 1.5, S8: 8, S9: 4,
    };
    for (const w of [...D, ...M]) expect(w.cut, w.id).toBe(cutFrames(seconds[w.id]));
  });

  it('puts every window on a valid timeline (ordered, not overlapping, even cuts, setup only in unsaved frames or its own window)', () => {
    expect(validateTimeline(D)).toEqual([]);
    expect(validateTimeline(M)).toEqual([]);
  });

  it('gives every camera path as many frames as its window saves (S9 reuses the longer path of S4 and holds its last pose)', () => {
    for (const w of [...D, ...M].filter((x) => x.id !== 'S9')) expect(w.camera.frames, w.id).toBe(windowFrames(w.cut));
  });

  it('never flies a camera faster than 120 m/s, over every path in the table', () => {
    for (const w of [...D, ...M]) expect(peakSpeed(w.camera), `${w.id} peak m/s`).toBeLessThanOrEqual(MAX_DRONE_SPEED);
  });

  it('keeps the HUD on exactly for the POV windows', () => {
    expect(M.filter((w) => w.kind === 'pov').map((w) => w.id)).toEqual(['S5', 'S7a', 'S7b', 'S7d', 'S7f-1', 'S7f-2', 'S7f-3']);
    expect(D.every((w) => w.kind === 'drone')).toBe(true);
  });

  it('resolves a session by name, and session M only with its rings', () => {
    expect(resolveWindows('D').map((w) => w.id)).toEqual(D.map((w) => w.id));
    expect(() => resolveWindows('M')).toThrow(/rings/);
    expect(resolveWindows('M', ctx).map((w) => w.id)).toEqual(M.map((w) => w.id));
  });

  it('starts every session M window where START_M says, and S9 only after its minimum', () => {
    for (const w of M) expect(w.start, w.id).toBe(START_M[w.id as keyof typeof START_M]);
    expect(byId(M, 'S9').startsWhenSettled?.minStart).toBeGreaterThanOrEqual(windowRange(byId(M, 'S8')).end);
  });
});

describe('cameras follow the landmark registry', () => {
  const p = places();

  it('S1 starts high over the Supertree Grove and looks north-west at MBS', () => {
    const s = sampleCamera(byId(D, 'S1').camera, 0);
    expect(Math.hypot(s.eye[0] - p.supertrees[0], s.eye[2] - p.supertrees[2])).toBeLessThan(250);
    expect(s.eye[1]).toBeGreaterThan(150);
    const look = normalize(sub(s.target, s.eye));
    expect(look[0]).toBeLessThan(-0.5); // west
    expect(look[2]).toBeLessThan(-0.2); // north
    expect(dist([s.target[0], 0, s.target[2]], p.mbs)).toBeLessThan(60);
  });

  it('S2 orbits the SkyPark at about 200 m and covers a full turn inside the cut', () => {
    const w = byId(D, 'S2');
    const angle = (f: number) => {
      const e = sampleCamera(w.camera, f).eye;
      return Math.atan2(e[2] - p.mbs[2], e[0] - p.mbs[0]);
    };
    let turned = 0;
    for (let f = HANDLE + 1; f < HANDLE + w.cut; f++) {
      let d = angle(f) - angle(f - 1);
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      turned += d;
    }
    expect(Math.abs(turned) * (180 / Math.PI)).toBeGreaterThanOrEqual(360);
    for (let f = 0; f < w.camera.frames; f += 20) {
      const k = sampleCamera(w.camera, f);
      expect(Math.hypot(k.eye[0] - p.mbs[0], k.eye[2] - p.mbs[2])).toBeGreaterThan(185);
      expect(Math.hypot(k.eye[0] - p.mbs[0], k.eye[2] - p.mbs[2])).toBeLessThan(215);
      expect(k.target[1]).toBeGreaterThan(150); // the SkyPark deck
    }
  });

  it('S3a skims at about 8 m flying west, towards the Merlion and the Fullerton', () => {
    const w = byId(D, 'S3a');
    const a = sampleCamera(w.camera, 0).eye, b = sampleCamera(w.camera, w.camera.frames - 1).eye;
    expect(a[1]).toBeCloseTo(8, 0);
    expect(b[1]).toBeCloseTo(8, 0);
    expect(b[0]).toBeLessThan(a[0] - 200);
  });

  it('S3c flies between MBFC and The Sail at street-canyon height', () => {
    const w = byId(D, 'S3c');
    const mid = sampleCamera(w.camera, Math.floor(w.camera.frames / 2)).eye;
    const toMbfc = dist([mid[0], 0, mid[2]], p.mbfcT1), toSail = dist([mid[0], 0, mid[2]], p.sailCentral);
    expect(toMbfc).toBeLessThan(120);
    expect(toSail).toBeLessThan(120);
  });

  it('S4 stands on the Merlion side and looks across the bay at MBS, nearly still', () => {
    const w = byId(D, 'S4');
    const a = sampleCamera(w.camera, 0);
    expect(dist([a.eye[0], 0, a.eye[2]], p.merlion)).toBeGreaterThan(80);
    expect(dist([a.eye[0], 0, a.eye[2]], p.merlion)).toBeLessThan(150);
    const look = normalize(sub(a.target, a.eye));
    const toMbs = normalize(sub([p.mbs[0], a.target[1], p.mbs[2]], a.eye));
    expect(dot(look, toMbs)).toBeGreaterThan(0.99);
    expect(peakSpeed(w.camera)).toBeLessThan(10);
  });

  it('S9 uses S4\'s camera path exactly, and starts only once the debris has settled', () => {
    const s9 = byId(M, 'S9');
    expect(s9.camera).toEqual(byId(D, 'S4').camera);
    expect(s9.startsWhenSettled).toBeDefined();
    expect(s9.checks).toEqual([{ kind: 'settled' }]);
    // its window is longer than S4's: the path holds its last pose
    expect(s9.cut).toBeGreaterThan(byId(D, 'S4').cut);
    expect(sampleCamera(s9.camera, s9.camera.frames + 50)).toEqual(sampleCamera(s9.camera, s9.camera.frames - 1));
  });
});

describe('payoff checks per window', () => {
  it('asks for the checks of the spec', () => {
    expect(byId(M, 'S5').checks).toEqual([expect.objectContaining({ kind: 'blast', required: true })]);
    expect(byId(M, 'S6a').checks).toEqual([{ kind: 'drop', what: 'T1', min: 20 }]);
    expect(byId(M, 'S8').checks).toEqual([{ kind: 'drop', what: 'ir2-crown', min: 50 }]);
    for (const id of ['S7a', 'S7b', 'S7c', 'S7d', 'S7e']) expect(byId(M, id).checks, id).toEqual([expect.objectContaining({ kind: 'blast', required: true })]);
    for (const id of ['S7a', 'S7b', 'S7c', 'S7e', 'S5']) {
      const c = byId(M, id).checks[0] as unknown as { names: string[] };
      expect(c.names, id).not.toContain('glass_shatter');
    }
    expect((byId(M, 'S7d').checks[0] as unknown as { names: string[] }).names).toContain('glass_shatter');
  });

  it('allows every alternate S7f window to miss without failing the run', () => {
    for (const id of ['S7f-1', 'S7f-2', 'S7f-3']) expect(byId(M, id).checks, id).toEqual([expect.objectContaining({ kind: 'blast', required: false })]);
  });
});

describe('lead times put each payoff inside its cut', () => {
  const cutRel = (rel: number, w: ShotWindow) => rel >= HANDLE && rel < HANDLE + w.cut;
  const uses = (w: ShotWindow, tool: string) => w.actions.filter((a) => a.do.kind === 'use' && a.do.tool === tool);

  it('S7a: the rocket arrives inside the cut', () => {
    const w = byId(M, 'S7a');
    const fire = uses(w, 'rocket')[0].at;
    const eye = sampleCamera(w.camera, fire).eye, target = sampleCamera(w.camera, fire).target;
    const travel = Math.round((dist(eye, target) / 120) * 60);
    expect(cutRel(fire + travel, w)).toBe(true);
  });

  it('S7b: the satchel is thrown in unsaved frames and set off with G inside the cut', () => {
    const w = byId(M, 'S7b');
    const throwAt = uses(w, 'satchel')[0].at;
    expect(throwAt).toBeLessThan(0);
    const g = w.actions.find((a) => a.do.kind === 'detonate')!.at;
    expect(cutRel(g, w)).toBe(true);
    // it lands before G: flight time at 25 m/s over the horizontal distance
    const k = sampleCamera(w.camera, throwAt);
    const flight = Math.hypot(k.target[0] - k.eye[0], k.target[2] - k.eye[2]) / 25 * 60;
    expect(throwAt + flight).toBeLessThan(g);
  });

  it('S7c: marked about 2 s before the window; the three hits fall 0.4 s apart inside the cut', () => {
    const w = byId(M, 'S7c');
    const mark = uses(w, 'airstrike')[0].at;
    expect(mark).toBeGreaterThanOrEqual(-130);
    expect(mark).toBeLessThanOrEqual(-60);
    const hits = [0, 1, 2].map((i) => mark + 120 + 24 * i);
    for (const h of hits) expect(cutRel(h, w), `hit at ${h}`).toBe(true);
  });

  it('S7d: holds fire, one shot every 15 frames, all inside the cut', () => {
    const w = byId(M, 'S7d');
    const shots = uses(w, 'cannon').map((a) => a.at);
    expect(shots.length).toBeGreaterThanOrEqual(8);
    for (let i = 1; i < shots.length; i++) expect(shots[i] - shots[i - 1]).toBe(15);
    for (const s of shots) expect(cutRel(s, w)).toBe(true);
    // the crosshair is on the shot: the camera's target at each shot is the point it fires at
    for (const s of shots) {
      const k = sampleCamera(w.camera, s);
      const { dir } = resolveUse({ kind: 'use', tool: 'cannon', aim: 'view' }, k);
      expect(dot(dir, normalize(sub(k.target, k.eye)))).toBeCloseTo(1, 9);
    }
  });

  it('S7e: marked 3 s before the hit, which lands inside the cut', () => {
    const w = byId(M, 'S7e');
    const mark = uses(w, 'meteor')[0].at;
    expect(cutRel(mark + 180, w)).toBe(true);
    expect(mark).toBeLessThan(0); // the streak is already falling when the window opens
  });

  it('S8: places the whole ring in unsaved frames, then G with the tower still standing for the first beat', () => {
    const w = byId(M, 'S8');
    const places = w.actions.filter((a) => a.do.kind === 'place');
    expect(places).toHaveLength(ctx.ir2.length);
    for (const a of places) expect(a.at).toBeLessThan(0);
    const g = w.actions.find((a) => a.do.kind === 'detonate')!.at;
    expect(g).toBeGreaterThanOrEqual(HANDLE);
    expect(g).toBeLessThan(HANDLE + 60);
  });

  it('selects a tool before every use of it, in unsaved frames', () => {
    for (const w of M) {
      const sched = w.actions.filter((a) => a.do.kind === 'use' || a.do.kind === 'select');
      let current: string | undefined;
      for (const a of sched.sort((x, y) => x.at - y.at)) {
        if (a.do.kind === 'select') {
          current = a.do.tool;
          expect(w.start + a.at, `${w.id} select`).toBeGreaterThanOrEqual(0);
        } else if (a.do.kind === 'use') {
          expect(current, `${w.id} use ${a.do.tool}`).toBe(a.do.tool);
        }
      }
    }
  });

  it('fires nothing before session frame 0 and keeps one window\'s actions out of the others\' saved frames', () => {
    const sched = scheduleActions(M);
    expect(sched[0].frame).toBeGreaterThanOrEqual(0);
    for (const s of sched) {
      const inside = M.find((w) => s.frame >= w.start && s.frame < windowRange(w).end);
      if (inside) expect(inside.id, `action of ${s.window} at ${s.frame}`).toBe(s.window);
    }
  });
});

describe('the S5 charge plan', () => {
  const frames = windowFrames(cutFrames(5));
  const plan = planCharges(ctx.t1West, frames);

  it('accounts for every site exactly once, visible ones first by the camera\'s sweep', () => {
    expect(plan.visible.length + plan.hidden.length).toBe(ctx.t1West.length);
    const all = [...plan.visible, ...plan.hidden].map((c) => c.site);
    expect(new Set(all).size).toBe(ctx.t1West.length);
    expect(plan.visible.length).toBeGreaterThanOrEqual(1);
  });

  it('places visible charges 24 frames (0.4 s) apart, inside the window, then detonates', () => {
    for (let i = 1; i < plan.visible.length; i++) expect(plan.visible[i].at - plan.visible[i - 1].at).toBe(24);
    expect(plan.visible[0].at).toBeGreaterThanOrEqual(HANDLE);
    expect(plan.detonateAt).toBeGreaterThan(plan.visible[plan.visible.length - 1].at);
    expect(plan.detonateAt).toBeLessThan(HANDLE + cutFrames(5));
  });

  it('puts the crosshair on every visible site at the frame it is placed, looking level at it', () => {
    for (const c of plan.visible) {
      const k = sampleCamera(plan.camera, c.at);
      expect(dist(k.eye, c.from)).toBeLessThan(1e-6);
      expect(dist(k.target, c.site.p)).toBeLessThan(1e-6);
      expect(k.eye[1]).toBeCloseTo(c.site.p[1], 6);
      // and the site is dead centre of that frame
      expect(inCentralView(lookPose(k.eye, k.target), c.site.p, { fraction: 0.02 })).toBe(true);
    }
  });

  it('clicks every charge along the axis the grid face needs, so the ray is level and axis-aligned', () => {
    for (const c of [...plan.visible, ...plan.hidden]) {
      const toSite = normalize(sub(c.site.p, c.from));
      expect(dot(toSite, c.dir)).toBeCloseTo(1, 9);
      expect(Math.abs(c.dir[0]) + Math.abs(c.dir[2])).toBeCloseTo(1, 9);
      expect(c.dir[1]).toBe(0);
      expect(c.from[1]).toBeCloseTo(c.site.p[1], 9);
      expect(c.dir).toEqual(clickAxis(c.site.n));
    }
  });

  it('sends the sites on faces turned away from the camera in from outside, in unsaved frames, spaced for the placement sound', () => {
    expect(plan.hidden.length).toBeGreaterThan(0);
    for (const h of plan.hidden) {
      expect(h.at).toBeLessThan(0);
      expect(dist(h.from, h.site.p)).toBeCloseTo(PLAN.hiddenReach, 6);
      expect(dot(h.site.n, plan.facing)).toBeLessThan(PLAN.cone);
    }
    for (let i = 1; i < plan.hidden.length; i++) expect(plan.hidden[i].at - plan.hidden[i - 1].at).toBeGreaterThanOrEqual(12); // 0.12 s sound limiter
    expect(plan.actions.find((a) => a.do.kind === 'select')!.at).toBeLessThan(Math.min(...plan.hidden.map((h) => h.at), 0));
  });

  it('starts each ray short of whatever blocks the way out, and never nearer than the minimum', () => {
    const tight = planCharges(ctx.t1West, frames, undefined, () => 8);
    for (const c of tight.visible) expect(dist(c.from, c.site.p)).toBeCloseTo(7.5, 6);
    for (const c of tight.hidden) expect(dist(c.from, c.site.p)).toBeCloseTo(7.5, 6);
    const blocked = planCharges(ctx.t1West, frames, undefined, () => 1);
    for (const c of [...blocked.visible, ...blocked.hidden]) expect(dist(c.from, c.site.p)).toBeCloseTo(PLAN.minReach, 6);
    const viaContext = windowsM({ ...ctx, clearReachOf: () => 10 }).find((w) => w.id === 'S5')!;
    const use = viaContext.actions.find((a) => a.do.kind === 'use' && a.at < 0)!.do as Extract<ShotAction, { kind: 'use' }>;
    expect(dist(use.from!, use.aim as Vec3)).toBeCloseTo(9.5, 6);
  });

  it('holds the charge that goes off first, and most of the ring, in the central view when G is pressed and a beat after', () => {
    const first = (plan.hidden[0] ?? plan.visible[0]).site.p;
    expect(plan.firstFired).toEqual(first);
    for (const f of [plan.detonateAt, plan.detonateAt + 10]) {
      const k = sampleCamera(plan.camera, f);
      const pose = lookPose(k.eye, k.target);
      expect(inCentralView(pose, first), `first charge, frame ${f}`).toBe(true);
      if (f === plan.detonateAt) expect(ctx.t1West.filter((s) => inCentralView(pose, s.p)).length).toBeGreaterThanOrEqual(4);
    }
  });

  it('moves the camera at a believable pace and never faster than 120 m/s', () => {
    expect(peakSpeed(plan.camera)).toBeLessThanOrEqual(MAX_DRONE_SPEED);
  });

  it('works on a ring where most sites face one way, and on one with a single seen site', () => {
    const oneFace = syntheticRing([0, 0, 0], 20, 8).map((s, i) => ({ p: s.p, n: i < 6 ? normalize([-0.9, 0, -0.4]) : s.n }));
    const a = planCharges(oneFace, frames);
    expect(a.visible.length).toBeGreaterThanOrEqual(6);
    const lonely = planCharges([{ p: [0, 5, 0], n: [1, 0, 0] }], frames);
    expect(lonely.visible).toHaveLength(1);
    expect(lonely.hidden).toHaveLength(0);
  });

  it('refuses a ring that cannot fit before the window or leaves no time for the blast', () => {
    expect(() => planCharges([], frames)).toThrow(/at least one/);
    expect(() => planCharges(ctx.t1West, 100)).toThrow(/no time/);
  });
});

describe('clickAxis', () => {
  it('uses the minor axis of a slanted face, pointing into the building', () => {
    expect(clickAxis(normalize([-0.91, 0, -0.4]))).toEqual([0, 0, 1]); // west-north-west face: a ray going south
    expect(clickAxis(normalize([0.91, 0, 0.4]))).toEqual([0, 0, -1]);
    expect(clickAxis(normalize([0.4, 0, -0.91]))).toEqual([-1, 0, 0]);
    expect(clickAxis(normalize([-0.4, 0, 0.91]))).toEqual([1, 0, 0]);
  });

  it('uses the dominant axis for a face that is already axis-aligned (a ray along the minor axis would graze it)', () => {
    expect(clickAxis([1, 0, 0])).toEqual([-1, 0, 0]);
    expect(clickAxis([0, 0, -1])).toEqual([0, 0, 1]);
    expect(clickAxis(normalize([1, 0, 0.1]))).toEqual([-1, 0, 0]);
    expect(clickAxis(normalize([-0.05, 0, -1]))).toEqual([0, 0, 1]);
  });
});

describe('aiming', () => {
  // the game's satchel: vel.y -= g dt, then pos += vel dt, at 60 Hz
  function fly(from: Vec3, dir: Vec3, steps: number): Vec3[] {
    const v: Vec3 = [dir[0] * 25, dir[1] * 25, dir[2] * 25];
    const pos: Vec3 = [...from];
    const path: Vec3[] = [];
    for (let i = 0; i < steps; i++) {
      v[1] -= 9.81 / 60;
      pos[0] += v[0] / 60; pos[1] += v[1] / 60; pos[2] += v[2] / 60;
      path.push([...pos]);
    }
    return path;
  }

  it('ballisticDir lands a satchel on the point, within a metre of the game\'s own integration', () => {
    for (const [from, to] of [
      [[0, 8, 0], [30, 14, 20]],
      [[0, 8, 0], [-35, 6, 15]],
      [[100, 50, 100], [100, 20, 140]],
    ] as [Vec3, Vec3][]) {
      const dir = ballisticDir(from, to);
      expect(Math.hypot(...dir)).toBeCloseTo(1, 9);
      const path = fly(from, dir, 600);
      const nearest = Math.min(...path.map((p) => dist(p, to)));
      expect(nearest).toBeLessThan(1);
    }
  });

  it('ballisticDir refuses a point out of reach', () => {
    expect(() => ballisticDir([0, 0, 0], [500, 0, 0])).toThrow(/cannot reach/);
    expect(() => ballisticDir([0, 0, 0], [0, 10, 0])).toThrow(/straight/);
  });

  it('resolveUse: view = along the camera, point = at the point, arc = a lob onto the camera target; from defaults to the eye', () => {
    const pose = { eye: [0, 10, 0] as Vec3, target: [40, 10, 0] as Vec3 };
    expect(resolveUse({ kind: 'use', tool: 'rocket', aim: 'view' }, pose)).toEqual({ from: [0, 10, 0], dir: [1, 0, 0] });
    const at = resolveUse({ kind: 'use', tool: 'charge', aim: [0, 10, 30], from: [0, 10, 10] }, pose);
    expect(at.from).toEqual([0, 10, 10]);
    expect(at.dir[2]).toBeCloseTo(1, 9);
    const arc = resolveUse({ kind: 'use', tool: 'satchel', aim: 'arc' }, pose);
    expect(arc.dir[1]).toBeGreaterThan(0); // lobbed up
    expect(Math.min(...fly(pose.eye, arc.dir, 300).map((p) => dist(p, pose.target)))).toBeLessThan(1);
  });
});

describe('what the camera and HUD do between windows', () => {
  it('holds the next window\'s first pose in the gap before it, and the last window\'s final pose after the end', () => {
    const w = M[1];
    const before = poseAt(M, w.start - 3);
    expect(before).toEqual(sampleCamera(w.camera, 0));
    const last = M[M.length - 1];
    expect(poseAt(M, windowRange(last).end + 40)).toEqual(sampleCamera(last.camera, windowFrames(last.cut) - 1));
    expect(poseAt(M, w.start + 10)).toEqual(sampleCamera(w.camera, 10));
  });

  it('turns the HUD on in the gap before a POV window and off before a drone one', () => {
    expect(hudAt(M, START_M.S5 - 20)).toBe(true);
    expect(hudAt(M, START_M.S7a - 20)).toBe(true); // the gap before S7a, a POV window
    expect(hudAt(M, START_M.S8 - 20)).toBe(false); // the gap before S8, a drone window
    expect(hudAt(M, START_M.S7a + 5)).toBe(true);
    expect(hudAt(M, START_M.S6a + 5)).toBe(false);
  });
});

describe('a no-op action type check', () => {
  it('exports the action kinds the runner handles', () => {
    const kinds = new Set<ShotAction['kind']>();
    for (const w of M) for (const a of w.actions) kinds.add(a.do.kind);
    expect([...kinds].sort()).toEqual(['detonate', 'place', 'select', 'use']);
  });
});
