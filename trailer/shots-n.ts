// Session N, NS Square: N1 (arc round the stage) and N2 (360 degree orbit under fire)
// (docs/specs/design_trailer-v2.md, "Shot list" rows N1 and N2).
//
//   N1  a calm arc of 170 degrees at 170 m, low over the bay side (55 m) and 92 m up over the land side, looking at the stage 15 m
//       up, ending on the east side with the bowl in front of the bay and the CBD skyline (the scouting frame ns4-east.jpg).
//       Pristine: nothing is fired, so NS Square is still a backdrop item (1 m voxels) while it is filmed.
//   N2  one lap of 360 degrees at 155 m and 90 m up (the 80 m building to the north needs an eye above 85 m), at one speed through
//       the cut. Meteors and air strikes land on the back facade and the ring roof just ahead of the camera, so the lap keeps
//       meeting fresh impacts. Before the window, in the gap after N1, one unseen cannon shot into the land-side building makes
//       NS Square breakable (a backdrop item is built into the grid by its first hit).
//
// Imports only leaf modules (no run-time import of ./shots, which imports this file).
import { LEVELS } from '../src/config';
import { AIRSTRIKE, METEOR } from '../src/game/tools';
import { inCentralView, lookPose, progress, sampleCamera, type CameraPath, type Key, type Vec3 } from './camera';
import { nsStageCentre } from './clearance';
import type { ExpectedImpact } from './payoff';
import { lmPos } from './places';
import type { CheckSpec, ShotWindow } from './shots';
import { HANDLE, cutFrames, windowFrames, windowRange } from './timeline';

type TimedAction = ShotWindow['actions'][number];

const DEG = Math.PI / 180;
const [SX, SZ] = nsStageCentre();
/** Backdrop item id of NS Square: `activated()` and `lastHit().item` call it this (a landmark item), once its first hit has built it into the grid. */
export const NS_ITEM = 'landmark:ns-square';

/** Unsaved frames between N1's last frame and N2's first: the primer, the first weapon calls and the roof's reference reading all fit in it. */
const GAP = 270;

const polar = (r: number, azDeg: number, y: number): Vec3 => [SX + r * Math.cos(azDeg * DEG), y, SZ + r * Math.sin(azDeg * DEG)];
const azimuthOf = (p: Vec3): number => Math.atan2(p[2] - SZ, p[0] - SX) / DEG;
const wrap180 = (a: number): number => ((((a + 180) % 360) + 360) % 360) - 180;
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

// ---- the bowl, as src/landmarks/ns-square.ts builds it (azimuth = atan2(dz, dx) from the stage centre, y up) -----------------

const DECK = LEVELS.land + 2;
const R_FACADE = 102; // outer face of the back facade
const R_ROOF_OUT = 104; // the ring roof reaches from r 79 to 104 and slopes down towards the stage
const ROOF_SLOPE = 0.18;
const OPEN_FROM = 90, OPEN_TO = 180; // the bowl is open from south to west

/** The bowl is full height round the north-east and drops to 70% at its two open ends. */
function heightScale(a: number): number {
  const u = a > OPEN_FROM ? a - 360 : a;
  const d = Math.min(u - (OPEN_TO - 360), OPEN_FROM - u);
  return 0.7 + 0.3 * Math.min(1, Math.max(0, d / 60));
}
/** Top of the back facade (metres, absolute y) at an azimuth in degrees. */
export const facadeTop = (azDeg: number): number => Math.floor(DECK + 33 * heightScale(wrap180(azDeg)));
/** Underside of the ring roof's 2 m slab at radius r. */
const roofBase = (r: number, azDeg: number): number => facadeTop(azDeg) - (R_ROOF_OUT - r) * ROOF_SLOPE;

/**
 * Where the ring roof is sampled for the `gone` check: 26 azimuths 10 degrees apart round the closed 270 degrees, at three radii
 * across the 25 m cantilever, in the middle of the 2 m slab.
 */
export function roofSamples(): Vec3[] {
  const out: Vec3[] = [];
  for (let az = 190; az <= 440; az += 10) for (const r of [83, 91, 99]) out.push(polar(r, az, roofBase(r, az) + 1));
  return out;
}

// ---- N1: the arc -------------------------------------------------------------------------------------------------------

const ARC = { radius: 170, startAz: 160, sweep: 170, bayHeight: 55, landHeight: 92, keys: 13 };

/** Eye height over an azimuth: low over the bay side (the open arc, south to west), high over the land side (north-east), a smooth climb between. */
function arcHeight(az: number): number {
  const k = Math.min(1, Math.max(0, (90 - az) / 65)); // 0 at azimuth 90 and beyond, 1 at 25 and below
  return ARC.bayHeight + (ARC.landHeight - ARC.bayHeight) * k * k * (3 - 2 * k);
}

function arcPath(frames: number): CameraPath {
  const target: Vec3 = [SX, 15, SZ];
  const keys: Key[] = Array.from({ length: ARC.keys }, (_, i) => {
    const az = ARC.startAz - ARC.sweep * (i / (ARC.keys - 1)); // counter-clockwise on the map: from the bay side round the south to the east
    return { eye: polar(ARC.radius, az, arcHeight(az)), target };
  });
  return { frames, keys, easeIn: HANDLE / (frames - 1), easeOut: HANDLE / (frames - 1) };
}

// ---- N2: the lap -------------------------------------------------------------------------------------------------------

const LAP = { radius: 155, height: 90, targetY: 12, cutStartAz: 178, keys: 31 };

/** One lap clockwise on the map (azimuth grows) that turns exactly 360 degrees between the cut's first and last frame, easing only in the handles. */
function lapPath(frames: number): CameraPath {
  const ease = HANDLE / (frames - 1);
  const uIn = HANDLE / (frames - 1), uOut = (frames - 1 - HANDLE) / (frames - 1);
  const pIn = progress(uIn, ease, ease), pOut = progress(uOut, ease, ease);
  const total = 360 / (pOut - pIn); // degrees turned over the whole path
  const startAz = LAP.cutStartAz - total * pIn;
  const target: Vec3 = [SX, LAP.targetY, SZ];
  const keys: Key[] = Array.from({ length: LAP.keys }, (_, i) => ({ eye: polar(LAP.radius, startAz + total * (i / (LAP.keys - 1)), LAP.height), target }));
  return { frames, keys, easeIn: ease, easeOut: ease };
}

/**
 * The bombardment, in order: 'M' is one meteor (r 12 m, the big orange flash and a crater), 'S' an air strike of three bombs laid
 * along the roof's edge in the direction the camera flies. Eleven meteors and nine bombs: over half of the blasts are meteors, and the three strikes are spread out so no two dark smoke trails run into one another.
 * Meteors alternate between the roof's middle and the facade's face; one that cannot be seen on the wall lands on the roof instead.
 */
const SEQUENCE = 'MSMMMSMMMSMMMM';
/** Window frame of the first blast, six frames into the cut. */
const FIRST = 36;
/** Frames from one item's last blast to the next item's first (bombs inside a strike land 24 frames apart): a blast every 0.33 to 0.4 s. */
const BEAT = 20;
/** How far ahead of the camera, in degrees of azimuth, a blast may land: far enough to be seen coming, near enough to stay central. */
const MIN_LEAD = 8, MAX_LEAD = 30;
/** A strike's bombs walk slower than the camera flies (8.95 degrees per bomb against 14.4), so its lead shrinks by 5.5 degrees a bomb: it starts far enough ahead that its last bomb still lands ahead. */
const STRIKE_MIN_LEAD = 17;
/** The first blast's lead. */
const FIRST_LEAD = 24;
/** Degrees of the ring a meteor cuts to either side of where it lands (12 m at r 91), and a bomb to either side of its centre (8 m at r 96). */
const METEOR_HALF = 7.5, BOMB_HALF = 4.8;
/** Degrees between two bombs of a strike: 15 m at r 96. */
const BOMB_STEP = (AIRSTRIKE.spacing / 96) / DEG;
/** The last azimuth a blast may land on (azimuth as `azimuthOf` gives it, -180 to 180): the bowl is open from 90 degrees, and its wall is low in the last stretch. */
const LAST_AZ = 84;
/** The planner's own margin inside the checks' limits: the central share (check: 0.8) and the reach in metres (check: 129). */
const PLAN_CENTRAL = 0.72, PLAN_REACH = 125;
/** Degrees a facade meteor may land beyond its tiling lead to be seen. */
const WALL_ROOM = 6;
/** Metres below the facade's top a wall meteor lands: the blast (r 12) takes the wall there and the roof's lip above it. */
const WALL_DROP = 5;

/** Radius from the stage a strike's bombs walk along (the roof's outer part, so they take the facade's top too), and where a roof meteor lands (the slab's middle: its 12 m blast cuts the roof's whole width). */
const STRIKE_R = 96, METEOR_R = 91;

/** Where a strike's aim ray starts: this far back along the tangent and this high above the aim (only its horizontal direction steers the bombs). */
const STRIKE_RUN_UP = 60, STRIKE_RUN_HEIGHT = 150;

/** The game plays a sound once per 0.12 s, so blasts are logged on a frame within this many either side of the nominal one (probe: always one frame early). */
const BLAST_SLACK = 3;
const METEOR_FRAMES = Math.round(METEOR.fall * 60);
const BOMB_FRAMES = (i: number): number => Math.round((AIRSTRIKE.delay + i * AIRSTRIKE.interval) * 60);

interface Plan { actions: TimedAction[]; impacts: ExpectedImpact[] }

function planLap(path: CameraPath): Plan {
  const azAt = (rel: number): number => azimuthOf(sampleCamera(path, rel).eye);
  const calls: { at: number; tool: 'meteor' | 'airstrike'; aim: Vec3; from: Vec3 }[] = [];
  const impacts: ExpectedImpact[] = [];
  const blast = (tool: 'meteor' | 'airstrike', p: Vec3, frame: number): void => {
    impacts.push({ tool, p, from: frame - BLAST_SLACK, to: frame + BLAST_SLACK });
  };
  const roofTop = (az: number, r: number): Vec3 => polar(r, az, roofBase(r, az) + 2 - 0.1);
  const dirs = (az: number): { out: Vec3; along: Vec3 } => ({ out: [Math.cos(az * DEG), 0, Math.sin(az * DEG)], along: [-Math.sin(az * DEG), 0, Math.cos(az * DEG)] });
  const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
  /** Every blast stays well inside the central view (the check allows 0.8) and within reach (the check allows 129 m) on each frame of its window. */
  const seen = (shots: readonly { p: Vec3; frame: number }[]): boolean =>
    shots.every(({ p, frame }) => {
      for (let f = frame - BLAST_SLACK; f <= frame + BLAST_SLACK; f++) {
        const key = sampleCamera(path, f);
        if (!inCentralView(lookPose(key.eye, key.target), p, { fraction: PLAN_CENTRAL })) return false;
        if (Math.hypot(p[0] - key.eye[0], p[1] - key.eye[1], p[2] - key.eye[2]) > PLAN_REACH) return false;
      }
      return true;
    });
  /** The first lead from `lead` upwards (by at most `room` degrees, and to MAX_LEAD) that `make` turns into a plan every blast of which is seen. */
  const place = <T extends { shots: { p: Vec3; frame: number }[] }>(what: string, lead: number, make: (lead: number) => T, room = MAX_LEAD): { lead: number; plan: T } => {
    for (let l = lead; l <= Math.min(MAX_LEAD, lead + room) + 1e-9; l += 0.5) {
      const plan = make(l);
      if (seen(plan.shots)) return { lead: l, plan };
    }
    throw new RangeError(`no lead puts the ${what} in the central view within reach`);
  };
  // The ring is worked from the camera's side onwards: `cursor` is the azimuth the next blast's cut should start at, so the
  // blasts tile the ring where the lead allows and leave a gap where it does not. The camera flies clockwise: ahead is a larger azimuth.
  let cursor = azAt(FIRST) + FIRST_LEAD - (SEQUENCE[0] === 'M' ? METEOR_HALF : BOMB_HALF);
  let t = FIRST, meteors = 0;
  for (const item of SEQUENCE) {
    const cam = azAt(t);
    if (item === 'M') {
      const make = (onRoof: boolean) => (lead: number) => {
        const az = Math.min(LAST_AZ, cam + lead);
        const { out } = dirs(az);
        // roof: the slab's middle. wall: the back facade's face, a third of the way down, so the blast takes the wall and the roof's lip above it.
        const aim = onRoof ? roofTop(az, METEOR_R) : polar(R_FACADE - 0.3, az, Math.max(12, facadeTop(az) - WALL_DROP));
        const from = onRoof ? add(aim, [out[0] * 30, 45, out[2] * 30]) : add(aim, [out[0] * 35, 30, out[2] * 35]);
        return { az, aim, from, shots: [{ p: aim, frame: t }] };
      };
      const lead0 = clamp(cursor + METEOR_HALF - cam, MIN_LEAD, MAX_LEAD), what = `meteor at window frame ${t}`;
      let plan;
      if (meteors++ % 2 === 1) {
        // every other meteor is on the facade's face, unless the wall there is too low to be seen from about this lead (the last stretch): then on the roof
        try { plan = place(what, lead0, make(false), WALL_ROOM).plan; } catch { plan = place(what, lead0, make(true)).plan; }
      } else plan = place(what, lead0, make(true)).plan;
      calls.push({ at: t - METEOR_FRAMES, tool: 'meteor', aim: plan.aim, from: plan.from });
      blast('meteor', plan.aim, t);
      cursor = plan.az + METEOR_HALF;
      t += BEAT;
    } else {
      // three bombs along the roof's edge, walking the way the camera flies. The aim ray starts high and close behind the aim
      // along the tangent (a long low run clipped the 83 m Mandarin Oriental and sent three bombs there instead).
      const make = (lead: number) => {
        const az0 = Math.min(LAST_AZ - (AIRSTRIKE.bombs - 1) * BOMB_STEP, cam + lead);
        const { along } = dirs(az0);
        const aim = roofTop(az0, STRIKE_R);
        const bombs = Array.from({ length: AIRSTRIKE.bombs }, (_, i): { p: Vec3; frame: number } => ({
          p: add(aim, [along[0] * AIRSTRIKE.spacing * i, 0, along[2] * AIRSTRIKE.spacing * i]),
          frame: t + (BOMB_FRAMES(i) - BOMB_FRAMES(0)),
        }));
        return { az0, aim, bombs, shots: bombs, from: add(aim, [-along[0] * STRIKE_RUN_UP, STRIKE_RUN_HEIGHT, -along[2] * STRIKE_RUN_UP]) };
      };
      const { plan } = place(`strike at window frame ${t}`, clamp(cursor + BOMB_HALF - cam, STRIKE_MIN_LEAD, MAX_LEAD), make);
      calls.push({ at: t - BOMB_FRAMES(0), tool: 'airstrike', aim: plan.aim, from: plan.from });
      for (const b of plan.bombs) blast('airstrike', b.p, b.frame);
      cursor = plan.az0 + (AIRSTRIKE.bombs - 1) * BOMB_STEP + BOMB_HALF;
      t += BOMB_FRAMES(AIRSTRIKE.bombs - 1) - BOMB_FRAMES(0) + BEAT;
    }
  }
  calls.sort((a, b) => a.at - b.at);
  const actions: TimedAction[] = [];
  let held: string | undefined;
  for (const c of calls) {
    if (c.tool !== held) { actions.push({ at: c.at - 1, do: { kind: 'select', tool: c.tool } }); held = c.tool; }
    actions.push({ at: c.at, do: { kind: 'use', tool: c.tool, aim: c.aim, from: c.from } });
  }
  impacts.sort((a, b) => a.from - b.from);
  return { actions, impacts };
}

// ---- the primer and the checks -----------------------------------------------------------------------------------------

/**
 * The unseen hit that builds NS Square into the grid: one cannon shot straight down onto the land-side building's roof garden,
 * 112 m east of the stage and far outside the roof samples (so it is not an action aimed at the roof). In the gap, 250 frames
 * before N2.
 */
const PRIMER = { at: -250, local: [78, -62] as const, y: 15 };
/** Window frame the roof's samples are read on to prove NS Square is active and solid: after the primer, before the first weapon is called. */
const ROOF_REFERENCE = -180;

function primerActions(): TimedAction[] {
  const [px, , pz] = lmPos('ns-square');
  const aim: Vec3 = [px + PRIMER.local[0], PRIMER.y, pz + PRIMER.local[1]];
  return [
    { at: PRIMER.at - 6, do: { kind: 'select', tool: 'cannon' } },
    { at: PRIMER.at, do: { kind: 'use', tool: 'cannon', aim, from: add(aim, [-6, 45, -4]) } },
  ];
}

/**
 * Share of the roof samples that must be air by the window's last frame. Measured (.handoff/evidence/V2/probe.md, V2b/probe.md):
 * 47 of 77 solid samples (61%) with 7 strikes and 6 meteors, 45 of 77 (58%) with 3 strikes and 11 meteors, the same in every
 * run of each plan. 50% leaves 8 points of margin under the current plan.
 */
const ROOF_SHARE = 0.5;

/** Session N windows in order, with starts. */
export function windowsN(): ShotWindow[] {
  const n1Frames = windowFrames(cutFrames(6)), n2Frames = windowFrames(cutFrames(10));
  const n1Path = arcPath(n1Frames), n2Path = lapPath(n2Frames);
  const plan = planLap(n2Path);
  const roof = roofSamples();
  const n1: ShotWindow = {
    id: 'N1', session: 'N', kind: 'drone', label: 'NS Square arc round the bowl', camera: n1Path, cut: cutFrames(6), actions: [], checks: [], start: 0,
  };
  const checks: CheckSpec[] = [
    { kind: 'impacts', required: true, min: 8, within: 129 },
    { kind: 'gone', points: roof, min: Math.ceil(roof.length * 0.8), required: true, share: ROOF_SHARE, item: NS_ITEM, reference: ROOF_REFERENCE },
  ];
  const n2: ShotWindow = {
    id: 'N2', session: 'N', kind: 'drone', label: 'NS Square lap under fire', camera: n2Path, cut: cutFrames(10),
    actions: [...primerActions(), ...plan.actions], checks, impacts: plan.impacts, start: windowRange(n1).end + GAP,
  };
  return [n1, n2];
}

