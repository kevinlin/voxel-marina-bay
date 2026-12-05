import { describe, expect, it } from 'vitest';
import {
  ASPECT, FOV_DEG, MAX_DRONE_SPEED, cross, dist, dot, inCentralView, lookPose, normalize, peakSpeed, sampleCamera, sub,
  type CameraPose, type Vec3,
} from '../../trailer/camera';
import {
  PLAN, POSTCARD_DISTANCE, START_M, STADIUM, STEM_SITES, ballisticDir, clickAxis, footprintOf, hudAt, logoWall, planCannonSweep, planCharges, planRocketLogo,
  planStadiumStrike, planStemSatchels, sailFace, places, poseAt, rayHitsRing, resolveUse, resolveWindows, syntheticRing, windowsD, windowsM, type CheckSpec, type RunContext, type ShotAction, type ShotWindow,
} from '../../trailer/shots';
import { T1_WEST, t1WestClear } from './rings';
import { AIRSTRIKE, METEOR } from '../../src/game/tools';
import { HANDLE, cutFrames, scheduleActions, validateTimeline, windowFrames, windowRange } from '../../trailer/timeline';

const ctx: RunContext = { t1West: T1_WEST, ir2: syntheticRing(places().ir2, 30, 24), clearReachOf: t1WestClear };
const D = windowsD();
const M = windowsM(ctx);
const byId = (set: ShotWindow[], id: string) => set.find((w) => w.id === id)!;

/** Normalised device coordinates of a point seen from a pose, x and y in [-1, 1] across the frame. */
const ndc = (pose: CameraPose, q: Vec3): [number, number] => {
  const tanV = Math.tan((FOV_DEG * Math.PI) / 360), tanH = tanV * ASPECT;
  const d = sub(q, pose.eye);
  const depth = dot(d, pose.forward);
  return [dot(d, cross(pose.forward, pose.up)) / (depth * tanH), dot(d, pose.up) / (depth * tanV)];
};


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
    expect(M.filter((w) => w.kind === 'pov').map((w) => w.id)).toEqual(['S5', 'S7a', 'S7b', 'S7d', 'S7f-3']);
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
      expect(k.eye[1]).toBeGreaterThanOrEqual(238); // high enough that the top of the SkyPark reads
      expect(k.eye[1]).toBeLessThanOrEqual(252);
      expect(k.target[1]).toBeGreaterThanOrEqual(195); // looking at the deck, at about 200 m
      expect(k.target[1]).toBeLessThanOrEqual(205);
    }
    expect(peakSpeed(w.camera)).toBeLessThanOrEqual(MAX_DRONE_SPEED);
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

  it('S4 is a static postcard from the Merlion side: 450 m from MBS on the Merlion line, 25 m up, MBS about 36% of the frame', () => {
    const w = byId(D, 'S4');
    const a = sampleCamera(w.camera, 0), b = sampleCamera(w.camera, w.camera.frames - 1);
    expect(dist(a.eye, b.eye)).toBeLessThanOrEqual(1); // drift at most 1 m over the window
    expect(dist(a.target, b.target)).toBeLessThanOrEqual(1);
    expect(peakSpeed(w.camera)).toBeLessThan(1);
    expect(Math.hypot(a.eye[0] - p.mbs[0], a.eye[2] - p.mbs[2])).toBeCloseTo(POSTCARD_DISTANCE, 6);
    expect(POSTCARD_DISTANCE).toBeGreaterThanOrEqual(430);
    expect(POSTCARD_DISTANCE).toBeLessThanOrEqual(470);
    expect(a.eye[1]).toBeCloseTo(25, 6);
    // on the line from MBS to the Merlion
    const away = normalize([a.eye[0] - p.mbs[0], 0, a.eye[2] - p.mbs[2]]);
    expect(dot(away, normalize([p.merlion[0] - p.mbs[0], 0, p.merlion[2] - p.mbs[2]]))).toBeGreaterThan(0.9999);
    // the aim point is about (0, 110, 0)
    expect(Math.hypot(a.target[0], a.target[2])).toBeLessThanOrEqual(40);
    expect(a.target[1]).toBeCloseTo(110, 0);
    // the three towers (their footprints at the ground and at the SkyPark) span 35-45% of the frame width
    const pose = lookPose(a.eye, a.target);
    const xs = [1, 2, 3].flatMap((n) => footprintOf(`Marina Bay Sands Tower ${n}`).flatMap((q) => [0, 195].map((y) => ndc(pose, [q[0], y, q[1]])[0])));
    const span = (Math.max(...xs) - Math.min(...xs)) / 2;
    expect(span).toBeGreaterThanOrEqual(0.35);
    expect(span).toBeLessThanOrEqual(0.45);
  });

  it('S4 keeps IR2 whole on the right, ArtScience on the left, and the towers\' tops and feet in frame', () => {
    const a = sampleCamera(byId(D, 'S4').camera, 0);
    const pose = lookPose(a.eye, a.target);
    const ir2 = [60, 115].map((y) => ndc(pose, [p.ir2[0], y, p.ir2[2]]));
    for (const [x, y] of ir2) { expect(x).toBeGreaterThan(0.6); expect(x).toBeLessThan(0.97); expect(Math.abs(y)).toBeLessThan(1); }
    const art = ndc(pose, [p.artscience[0], 30, p.artscience[2]]);
    expect(art[0]).toBeLessThan(-0.6); // left of MBS; 86 degrees from IR2 seen from here, so only its east side shows
    for (const y of [0, 195]) expect(Math.abs(ndc(pose, [0, y, 0])[1])).toBeLessThan(0.9);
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
  type Blast = Extract<CheckSpec, { kind: 'blast' }>;
  const blast = (id: string) => byId(M, id).checks.find((c) => c.kind === 'blast') as Blast;
  const HITS: Record<string, { within: number; minHits: number }> = {
    S7a: { within: 80, minHits: 3 }, S7b: { within: 45, minHits: 1 }, S7c: { within: 70, minHits: 3 }, S7d: { within: 40, minHits: 8 }, S7e: { within: 110, minHits: 3 },
    'S7f-1': { within: 160, minHits: 2 }, 'S7f-2': { within: 130, minHits: 3 }, 'S7f-3': { within: 110, minHits: 2 },
  };

  it('asks for the checks of the spec', () => {
    expect(byId(M, 'S5').checks).toEqual([expect.objectContaining({ kind: 'blast', required: true })]);
    expect(byId(M, 'S6a').checks).toEqual([{ kind: 'drop', what: 'T1', min: 20 }]);
    expect(byId(M, 'S8').checks).toEqual([{ kind: 'drop', what: 'ir2-crown', min: 50 }]);
    for (const id of ['S7a', 'S7b', 'S7c', 'S7d', 'S7e', 'S7f-1', 'S7f-2', 'S7f-3']) expect(blast(id), id).toMatchObject({ required: true });
    for (const id of ['S7a', 'S7b', 'S7c', 'S7e', 'S5', 'S7f-1', 'S7f-2', 'S7f-3']) expect(blast(id).names, id).not.toContain('glass_shatter');
    expect(blast('S7d').names).toContain('glass_shatter');
  });

  it('asks every weapon shot for blasts in the cut within a stated distance of the camera, and for how many', () => {
    for (const [id, want] of Object.entries(HITS)) expect(blast(id), id).toMatchObject(want);
  });

  it('asks S7d for eight blasts within 40 m in the cut and a 30% spread of the first to the last across the frame', () => {
    expect(blast('S7d')).toMatchObject({ within: 40, minHits: 8, spread: 0.3 });
  });

  it('asks S7b for the lotus to be gone: ten petal tips as probe points, at least six solid to begin with', () => {
    const gone = byId(M, 'S7b').checks.find((c) => c.kind === 'gone') as Extract<CheckSpec, { kind: 'gone' }>;
    expect(gone).toMatchObject({ required: true, min: 6 });
    expect(gone.points).toHaveLength(10);
    for (const q of gone.points) { expect(q[1]).toBeGreaterThan(40); expect(dist([q[0], 0, q[2]], places().artscience)).toBeLessThanOrEqual(49); }
  });
});

describe('the weapons montage: close, stacked, inside the cut', () => {
  const cutRel = (rel: number, w: ShotWindow) => rel >= HANDLE && rel < HANDLE + w.cut;
  const uses = (w: ShotWindow, tool: string) => w.actions.filter((a) => a.do.kind === 'use' && a.do.tool === tool);
  const eyeAt = (w: ShotWindow, rel: number) => sampleCamera(w.camera, rel).eye;
  const seen = (w: ShotWindow, rel: number, q: Vec3, fraction = 0.8) => { const k = sampleCamera(w.camera, rel); return inCentralView(lookPose(k.eye, k.target), q, { fraction }); };
  const frames = windowFrames(cutFrames(2.2));

  it('S7a: three rockets 20 frames apart into the Maybank logo from 66 m, the logo about 18% of the frame, the first inside the cut', () => {
    const w = byId(M, 'S7a');
    const plan = planRocketLogo(frames);
    const logo = logoWall('maybank-tower');
    const fire = uses(w, 'rocket').filter((a) => a.at >= 0).map((a) => a.at);
    expect(fire).toHaveLength(3);
    for (let i = 1; i < 3; i++) expect(fire[i] - fire[i - 1]).toBe(20);
    expect(plan.impacts[0].at).toBeGreaterThanOrEqual(HANDLE);
    for (const hit of plan.impacts) expect(cutRel(hit.at, w), `hit at ${hit.at}`).toBe(true);
    for (const [i, at] of fire.entries()) {
      const k = sampleCamera(w.camera, at);
      // the crosshair is on the aim point as it fires, the eye is at logo height 50-70 m out
      expect(dist(k.target, plan.impacts[i].p)).toBeLessThan(1e-6);
      expect(Math.abs(k.eye[1] - logo.centre[1])).toBeLessThan(1);
      expect(dist(k.eye, logo.centre)).toBeGreaterThanOrEqual(50);
      expect(dist(k.eye, logo.centre)).toBeLessThanOrEqual(70);
      expect(dot(normalize(sub(k.eye, logo.centre)), logo.out)).toBeGreaterThan(0.95); // in front of the wall, not at an angle
      // the logo's width as a share of the frame's
      const pose = lookPose(k.eye, k.target);
      const ends = [-1, 1].map((sgn) => ndc(pose, [logo.centre[0] + (logo.along[0] * logo.width * sgn) / 2, logo.centre[1], logo.centre[2] + (logo.along[2] * logo.width * sgn) / 2])[0]);
      const share = Math.abs(ends[1] - ends[0]) / 2;
      expect(share, `logo share at frame ${at}`).toBeGreaterThanOrEqual(0.15);
      expect(share, `logo share at frame ${at}`).toBeLessThanOrEqual(0.25);
    }
    for (const hit of plan.impacts) expect(seen(w, hit.at, hit.p), `rocket hit at ${hit.at}`).toBe(true);
    // the hits land on the logo: within half its width of its centre, and at its height
    for (const hit of plan.impacts) { expect(dist(hit.p, logo.centre)).toBeLessThan(logo.width / 2); expect(hit.p[1]).toBeCloseTo(logo.centre[1], 6); }
  });

  it('S7a: primes the backdrop tower with one unseen rocket well above the logo, before the window', () => {
    const w = byId(M, 'S7a');
    const logo = logoWall('maybank-tower');
    const primer = uses(w, 'rocket').find((a) => a.at < 0)!;
    expect(primer.at).toBeLessThanOrEqual(-60); // the tower has time to be built into the grid
    const aim = (primer.do as Extract<ShotAction, { kind: 'use' }>).aim as Vec3;
    expect(aim[1] - logo.centre[1]).toBeGreaterThanOrEqual(40);
    for (const at of [HANDLE, 40, 60, 100, frames - 1]) expect(seen(w, at, aim, 1), `primer hole at frame ${at}`).toBe(false); // out of the cut's frame
    expect(w.actions.find((a) => a.do.kind === 'select')!.at).toBeLessThan(primer.at);
  });

  it('S7b: eight satchels round the stem thrown in unsaved frames, camera 33 m from the west one, G inside the cut', () => {
    const w = byId(M, 'S7b');
    const plan = planStemSatchels(frames);
    const art = places().artscience;
    const throws = uses(w, 'satchel');
    expect(throws).toHaveLength(STEM_SITES.length);
    for (const a of throws) expect(a.at).toBeLessThan(0);
    for (let i = 1; i < throws.length; i++) expect(throws[i].at - throws[i - 1].at).toBeGreaterThanOrEqual(12);
    const g = w.actions.find((a) => a.do.kind === 'detonate')!.at;
    expect(cutRel(g, w)).toBe(true);
    // every satchel lands (25 m/s over the 7 m from where it is thrown) well before G, and each is aimed at its site on the stem
    for (const a of throws) {
      const u = a.do as Extract<ShotAction, { kind: 'use' }>;
      expect(a.at + (dist(u.from!, u.aim as Vec3) / 25) * 60 + 5).toBeLessThan(g);
      expect(Math.hypot((u.aim as Vec3)[0] - art[0], (u.aim as Vec3)[2] - art[2])).toBeLessThanOrEqual(20);
      expect((u.aim as Vec3)[1]).toBeCloseTo(8, 6);
    }
    // the camera: 25-35 m from the west-face satchel, and at least three satchels are in the central view
    const west = (throws[0].do as Extract<ShotAction, { kind: 'use' }>).aim as Vec3;
    for (const rel of [HANDLE, g]) expect(dist(eyeAt(w, rel), west)).toBeGreaterThanOrEqual(25);
    for (const rel of [HANDLE, g]) expect(dist(eyeAt(w, rel), west)).toBeLessThanOrEqual(36);
    const inView = throws.filter((a) => seen(w, g, (a.do as Extract<ShotAction, { kind: 'use' }>).aim as Vec3));
    expect(inView.length).toBeGreaterThanOrEqual(3);
    // the bowl is above the stem and in frame
    expect(seen(w, g, [art[0], 30, art[2]], 1)).toBe(true);
    expect(plan.petalTips).toHaveLength(10);
  });

  /** The impacts a strike window's `use` actions make: an air strike's three bombs 15 m apart along the aim, a meteor's single hit. */
  function impactsOf(w: ShotWindow, tool: 'airstrike' | 'meteor'): { at: number; p: Vec3 }[] {
    return uses(w, tool).flatMap((a) => {
      const u = a.do as Extract<ShotAction, { kind: 'use' }>;
      const aim = u.aim as Vec3;
      if (tool === 'meteor') return [{ at: a.at + 180, p: aim }];
      const eye = u.from ?? eyeAt(w, a.at), h = Math.hypot(aim[0] - eye[0], aim[2] - eye[2]);
      return [0, 1, 2].map((i) => ({ at: a.at + 120 + 24 * i, p: [aim[0] + ((aim[0] - eye[0]) / h) * 15 * i, aim[1], aim[2] + ((aim[2] - eye[2]) / h) * 15 * i] as Vec3 }));
    });
  }

  /** Share of the frame's width a blast of radius `r` at `p` spans on the frame of `w` at `rel`. */
  const widthShare = (w: ShotWindow, rel: number, p: Vec3, r: number) => {
    const k = sampleCamera(w.camera, rel), pose = lookPose(k.eye, k.target);
    const right = cross(pose.forward, pose.up);
    const ends = [-1, 1].map((sgn) => ndc(pose, [p[0] + right[0] * r * sgn, p[1], p[2] + right[2] * r * sgn])[0]);
    return Math.abs(ends[1] - ends[0]) / 2;
  };

  it('S7c: an air strike along the NS Square stadium wall, three bombs 0.4 s apart from 50-70 m, each at least 12% of the frame, walking across it, first one inside the cut', () => {
    const w = byId(M, 'S7c');
    const plan = planStadiumStrike(frames);
    const hits = plan.impacts;
    expect(hits).toHaveLength(3);
    expect(hits[1].at - hits[0].at).toBe(24);
    expect(hits[2].at - hits[1].at).toBe(24);
    const line = normalize([hits[2].p[0] - hits[0].p[0], 0, hits[2].p[2] - hits[0].p[2]]);
    for (const h of hits) {
      expect(cutRel(h.at, w), `hit at ${h.at}`).toBe(true);
      expect(seen(w, h.at, h.p), `bomb at ${h.at}`).toBe(true);
      const e = eyeAt(w, h.at);
      expect(dist(e, h.p), `distance at ${h.at}`).toBeLessThanOrEqual(70);
      expect(e[1], 'eye height').toBeGreaterThanOrEqual(17); // 15-25 m over the land (y = 2)
      expect(e[1]).toBeLessThanOrEqual(27);
      // 50-70 m from the line the bombs walk along, and looking across it
      const off = [e[0] - hits[0].p[0], e[2] - hits[0].p[2]];
      expect(Math.abs(off[0] * line[2] - off[1] * line[0]), `distance from the line at ${h.at}`).toBeGreaterThanOrEqual(45);
      expect(widthShare(w, h.at, h.p, AIRSTRIKE.radius), `share at ${h.at}`).toBeGreaterThanOrEqual(0.12);
    }
    // the hits walk through the frame: the first bomb is left of the last
    const k = sampleCamera(w.camera, hits[2].at), pose = lookPose(k.eye, k.target);
    expect(ndc(pose, hits[2].p)[0] - ndc(pose, hits[0].p)[0]).toBeGreaterThanOrEqual(0.25);
    // called in during unsaved frames, after a priming shot far to the east that is out of every cut frame
    expect(uses(w, 'airstrike')[0].at).toBeLessThan(0);
    const primer = uses(w, 'cannon')[0];
    expect(primer.at).toBeLessThanOrEqual(-100);
    expect(uses(w, 'airstrike')[0].at - primer.at).toBeGreaterThanOrEqual(60);
    for (const rel of [HANDLE, 60, 100, frames - 1]) expect(seen(w, rel, STADIUM.primerAim, 1), `primer hole at ${rel}`).toBe(false);
    // the strike is called in from the camera side, nearly along the wall: the ray runs over open ground to the wall
    const call = (uses(w, 'airstrike')[0].do as Extract<ShotAction, { kind: 'use' }>);
    expect(call.from).toEqual(STADIUM.from);
    expect(dist([STADIUM.from[0], 0, STADIUM.from[2]], [hits[0].p[0], 0, hits[0].p[2]])).toBeLessThan(120);
  });

  /** True when the ground point `q` lies inside `ring` (even-odd rule). */
  const inside = (q: Vec3, ring: readonly [number, number][]) => {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i], [xj, zj] = ring[j];
      if ((zi > q[2]) !== (zj > q[2]) && q[0] < ((xj - xi) * (q[2] - zi)) / (zj - zi) + xi) c = !c;
    }
    return c;
  };

  it('S7d: the cannon held down on The Sail: nine shots 15 frames apart (4 a second), 2.8 m apart in one row, 18 m off the glass, all inside the cut', () => {
    const w = byId(M, 'S7d');
    const plan = planCannonSweep(frames);
    const shots = uses(w, 'cannon').filter((a) => a.at >= 0).map((a) => a.at);
    expect(shots).toHaveLength(9);
    for (let i = 1; i < shots.length; i++) expect(shots[i] - shots[i - 1]).toBe(15);
    for (const s of shots) expect(cutRel(s, w)).toBe(true);
    expect(shots[0]).toBe(HANDLE);
    expect(plan.impacts.map((h) => h.at)).toEqual(shots);
    const ring = footprintOf('Marina Bay Tower');
    // one row of bores along the face, each its own 2.4 m hole
    expect(new Set(plan.impacts.map((h) => h.p[1])).size).toBe(1);
    for (let i = 1; i < plan.impacts.length; i++) {
      const gap = dist(plan.impacts[i].p, plan.impacts[i - 1].p);
      expect(gap).toBeGreaterThanOrEqual(2.6);
      expect(gap).toBeLessThanOrEqual(3);
    }
    for (const [k, h] of plan.impacts.entries()) {
      // the crosshair is on the shot as it fires, and the shot is on the outline (within 1.5 m of a ray from the eye)
      const key = sampleCamera(w.camera, h.at);
      expect(dist(key.target, h.p)).toBeLessThan(1e-6);
      expect(inside(key.eye, ring), `eye at shot ${k}`).toBe(false);
      const t = rayHitsRing([key.eye[0], key.eye[2]], [h.p[0] - key.eye[0], h.p[2] - key.eye[2]], ring);
      expect(Math.abs(t - Math.hypot(h.p[0] - key.eye[0], h.p[2] - key.eye[2])), `shot ${k} meets the outline`).toBeLessThan(1.5);
      // 15-20 m off the glass (along its normal) for the first shots, backing off to 27 m
      const { n } = sailFace();
      const d = dot(sub(key.eye, h.p), n);
      expect(d, `off the glass at shot ${k}`).toBeGreaterThanOrEqual(15);
      expect(d, `off the glass at shot ${k}`).toBeLessThanOrEqual(k <= 6 ? 20 : 28);
    }
    // at the cut's last frame the whole row is in frame, the first and last bore at least 30% of the frame's width apart
    const last = HANDLE + w.cut - 1;
    const kl = sampleCamera(w.camera, last), pose = lookPose(kl.eye, kl.target);
    for (const h of [plan.impacts[0], plan.impacts[8]]) expect(seen(w, last, h.p), 'end bore in the central view').toBe(true);
    expect(Math.abs(ndc(pose, plan.impacts[8].p)[0] - ndc(pose, plan.impacts[0].p)[0]) / 2).toBeGreaterThanOrEqual(0.3);
    // a priming shot well before the window, lower down
    const primer = uses(w, 'cannon').find((a) => a.at < 0)!;
    expect(primer.at).toBeLessThanOrEqual(-60);
    expect(((primer.do as Extract<ShotAction, { kind: 'use' }>).aim as Vec3)[1]).toBeLessThan(plan.impacts[0].p[1] - 20);
  });

  it('S7e: three meteors stacked 12 frames apart on The Sail from 100 m, each at least 12% of the frame, the streak in frame for a second before the first, all called in before the window', () => {
    const w = byId(M, 'S7e');
    const hits = impactsOf(w, 'meteor');
    expect(hits).toHaveLength(3);
    expect(hits[1].at - hits[0].at).toBe(12);
    expect(hits[2].at - hits[1].at).toBe(12);
    for (const a of uses(w, 'meteor')) expect(a.at).toBeLessThan(0);
    // the first hit leaves a second of streak inside the cut
    expect(hits[0].at - HANDLE).toBeGreaterThanOrEqual(60);
    for (const h of hits) {
      expect(cutRel(h.at, w)).toBe(true);
      const e = eyeAt(w, h.at);
      expect(dist(e, h.p), 'distance').toBeLessThanOrEqual(110);
      expect(dist(e, h.p), 'distance').toBeGreaterThanOrEqual(80);
      expect(e[1]).toBeLessThan(10); // on the ground
      expect(seen(w, h.at, h.p), 'impact in the central view').toBe(true);
      expect(widthShare(w, h.at, h.p, METEOR.radius), `share at ${h.at}`).toBeGreaterThanOrEqual(0.12);
      // the crater is still in frame afterwards
      expect(seen(w, Math.min(h.at + 30, HANDLE + w.cut - 1), h.p, 1), 'crater in frame').toBe(true);
    }
    // the meteor falls 400 m in 3 s: for the second before each impact it is at 133 m or less above it, and in frame
    for (const h of hits) {
      for (const before of [60, 50, 40, 20, 5]) {
        const streak: Vec3 = [h.p[0], h.p[1] + (400 * before) / 180, h.p[2]];
        expect(seen(w, h.at - before, streak, 0.98), `streak ${before} frames before the hit at ${h.at}`).toBe(true);
      }
    }
  });

  it('S7f-1..3: three big hits, each close and inside the cut, each in the central view when it lands', () => {
    const want: [string, 'airstrike' | 'meteor', number, number][] = [['S7f-1', 'meteor', 2, 160], ['S7f-2', 'airstrike', 3, 130], ['S7f-3', 'meteor', 2, 110]];
    for (const [id, tool, count, within] of want) {
      const w = byId(M, id);
      const hits = impactsOf(w, tool);
      expect(hits, id).toHaveLength(count);
      for (const h of hits) {
        expect(cutRel(h.at, w), `${id} hit at ${h.at}`).toBe(true);
        expect(dist(eyeAt(w, h.at), h.p), `${id} distance`).toBeLessThanOrEqual(within);
        expect(seen(w, h.at, h.p), `${id} hit at ${h.at}`).toBe(true);
      }
      expect(hits[0].at, id).toBeLessThanOrEqual(HANDLE + 20); // a hit inside the first second of the cut
      for (const a of uses(w, tool)) expect(a.at, id).toBeLessThan(0);
    }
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
  const plan = planCharges(ctx.t1West, frames, undefined, t1WestClear);
  const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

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

  it('puts the crosshair on every visible site at the frame it is placed, from 15-25 m out at a player\'s height', () => {
    expect(plan.visible.length).toBeGreaterThanOrEqual(3);
    for (const c of plan.visible) {
      const k = sampleCamera(plan.camera, c.at);
      expect(dist(k.eye, c.from)).toBeLessThan(1e-6);
      expect(dist(k.target, c.site.p)).toBeLessThan(1e-6);
      expect(flat(k.eye, c.site.p)).toBeGreaterThanOrEqual(15);
      expect(flat(k.eye, c.site.p)).toBeLessThanOrEqual(25);
      expect(k.eye[1]).toBeGreaterThanOrEqual(1.62 + 2); // above the land (y = 2) at eye height, or hovering a few metres up
      expect(k.eye[1]).toBeLessThanOrEqual(2 + 1.62 + 5);
      // and the site is dead centre of that frame, with the leg's base below it in frame
      const pose = lookPose(k.eye, k.target);
      expect(inCentralView(pose, c.site.p, { fraction: 0.02 })).toBe(true);
      expect(inCentralView(pose, [c.site.p[0], 2, c.site.p[2]])).toBe(true);
    }
  });

  it('walks in along the click line towards the first charge, so the camera is never pressed against the wall', () => {
    const first = plan.visible[0];
    const start = sampleCamera(plan.camera, 0).eye;
    expect(flat(start, first.site.p)).toBeGreaterThan(flat(first.from, first.site.p) + 30);
    for (let f = 0; f <= plan.visible[plan.visible.length - 1].at + 10; f += 6) {
      const k = sampleCamera(plan.camera, f);
      for (const c of plan.visible) expect(flat(k.eye, c.site.p), `frame ${f}`).toBeGreaterThanOrEqual(6);
    }
  });

  it('clicks every charge along the axis the grid face needs, so the ray runs along it', () => {
    for (const c of [...plan.visible, ...plan.hidden]) {
      const toSite = normalize([c.site.p[0] - c.from[0], 0, c.site.p[2] - c.from[2]]);
      expect(dot(toSite, c.dir)).toBeCloseTo(1, 9);
      expect(Math.abs(c.dir[0]) + Math.abs(c.dir[2])).toBeCloseTo(1, 9);
      expect(c.dir[1]).toBe(0);
      expect(c.dir).toEqual(clickAxis(c.site.n));
    }
    for (const c of plan.hidden) expect(c.from[1]).toBeCloseTo(c.site.p[1], 9);
  });

  it('sends the sites on faces turned away from the camera in from outside, in unsaved frames, spaced for the placement sound', () => {
    expect(plan.hidden.length).toBeGreaterThan(0);
    for (const h of plan.hidden) {
      expect(h.at).toBeLessThan(0);
      expect(dist(h.from, h.site.p)).toBeCloseTo(Math.max(PLAN.minReach, Math.min(PLAN.hiddenReach, t1WestClear(h.site) - 0.5)), 6);
      expect(dot(h.site.n, plan.facing)).toBeLessThan(PLAN.cone);
    }
    for (let i = 1; i < plan.hidden.length; i++) expect(plan.hidden[i].at - plan.hidden[i - 1].at).toBeGreaterThanOrEqual(12); // 0.12 s sound limiter
    expect(plan.actions.find((a) => a.do.kind === 'select')!.at).toBeLessThan(Math.min(...plan.hidden.map((h) => h.at), 0));
  });

  it('starts each ray short of whatever blocks the way out, and never nearer than the minimum', () => {
    const tight = planCharges(ctx.t1West, frames, undefined, () => 8);
    for (const c of tight.visible) expect(flat(c.from, c.site.p)).toBeCloseTo(7.5, 6);
    for (const c of tight.hidden) expect(flat(c.from, c.site.p)).toBeCloseTo(7.5, 6);
    const blocked = planCharges(ctx.t1West, frames, undefined, () => 1);
    for (const c of [...blocked.visible, ...blocked.hidden]) expect(flat(c.from, c.site.p)).toBeCloseTo(PLAN.minReach, 6);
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
    // and to the end of the window: the cut leg stays in frame while it goes
    const end = lookPose(sampleCamera(plan.camera, frames - 1).eye, sampleCamera(plan.camera, frames - 1).target);
    expect(ctx.t1West.filter((s) => inCentralView(end, s.p, { fraction: 0.98 })).length).toBeGreaterThanOrEqual(3);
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
