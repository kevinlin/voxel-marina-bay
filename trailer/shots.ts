// The trailer's capture sessions: windows, cameras, actions and payoff checks
// (docs/specs/design_marketing-trailer.md, "Sessions and shots": that table is the contract).
//
//   Session D  fresh world:                         S1 S2 S3a-d S4
//   Session M  one continuous destruction history:  S5 S6a S6b S7a-e S7f-1..3 S8 S9
//
// Camera positions come from the landmark registry (placement -> project(), MBS at the origin) and the OSM tower
// footprints, plus offsets read off the shot table; none are absolute map coordinates. Session frames, capture frames
// and window frames are defined in timeline.ts. Pure: no browser, no I/O beyond reading the committed footprints once.
import { readFileSync } from 'node:fs';
import { project } from '../src/geo/project';
import { IR2 } from '../src/landmarks/ir2';
import type { ToolId } from '../src/types';
import { ALL_LANDMARKS, centroidOf } from '../src/world/registry';
import { SATCHEL } from '../src/game/tools';
import {
  add, cross, dot, inCentralView, lookPose, normalize, orbitKeys, sampleCamera, scale, sub,
  type CameraPath, type Key, type Vec3,
} from './camera';
import { BLAST_SOUNDS } from './payoff';
import { cutFrames, windowFrames, windowRange, type Timed } from './timeline';

export type SessionId = 'D' | 'M';
export type ShotId =
  | 'S1' | 'S2' | 'S3a' | 'S3b' | 'S3c' | 'S3d' | 'S4'
  | 'S5' | 'S6a' | 'S6b' | 'S7a' | 'S7b' | 'S7c' | 'S7d' | 'S7e' | 'S7f-1' | 'S7f-2' | 'S7f-3' | 'S8' | 'S9';

/** A charge site as the hook returns it: a point on the surface and its outward horizontal normal. */
export interface RingSite { p: Vec3; n: Vec3 }

/** What the runner does on a frame, through the same paths as player input. */
export type ShotAction =
  | { kind: 'select'; tool: ToolId }
  /**
   * `useTool(tool, from, dir)`. `from` defaults to the camera's eye on that frame. `aim`: 'view' = along the camera's
   * aim; 'arc' = thrown so that the arc lands on the camera's target point; a point = straight at that point.
   * `expect`: the surface point the hit must land within 2 m of (the runner checks `lastHit()`).
   */
  | { kind: 'use'; tool: ToolId; aim: 'view' | 'arc' | Vec3; from?: Vec3; expect?: Vec3 }
  /** `placeCharge(p, n)`: the hook's direct placement, as MB-17 rings IR2. */
  | { kind: 'place'; p: Vec3; n: Vec3 }
  /** G. */
  | { kind: 'detonate' };

/** A payoff check, recorded per window in stats.json; a required one that fails fails the run. */
export type CheckSpec =
  /** At least one of `names` logged inside the window, projecting inside the central 80% of that frame's view. */
  | { kind: 'blast'; names: readonly string[]; required: boolean }
  /** `trackedTop` of a tower, or the IR2 crown, fell by at least `min` metres between the window's first and last frame. */
  | { kind: 'drop'; what: 'T1' | 'ir2-crown'; min: number }
  /** `stats().awake === 0` on the window's first and last frame. */
  | { kind: 'settled' };

export interface ShotWindow extends Timed<ShotAction> {
  id: ShotId;
  session: SessionId;
  /** 'pov': the HUD is on and the camera is the player. 'drone': the HUD is hidden and the camera flies. */
  kind: 'drone' | 'pov';
  label: string;
  camera: CameraPath;
  checks: CheckSpec[];
  /** Only S9: the start is decided while capturing, at the first frame at or after `minStart` with `awake === 0`. */
  startsWhenSettled?: { minStart: number };
}

/** Ring data the hook gives for the session (read once, before frame 0 of session M). */
export interface RunContext {
  t1West: readonly RingSite[];
  ir2: readonly RingSite[];
  /** Metres of clear air outward from a site along its click axis (see `clickAxis`); read from the grid by the runner. Unknown offline. */
  clearReachOf?: (site: RingSite) => number;
}

// ---- positions ---------------------------------------------------------------------------------------------------

/** A registry landmark's placement point, y = 0. */
function lmPos(id: string): Vec3 {
  const l = ALL_LANDMARKS.find((x) => x.id === id);
  if (!l) throw new Error(`no landmark "${id}" in the registry`);
  const [x, z] = project(l.placement.lat, l.placement.lon);
  return [x, 0, z];
}

/** Area centroid of an MBS tower's OSM footprint, y = 0. */
function mbsTower(n: 1 | 2 | 3): Vec3 {
  const raw = JSON.parse(readFileSync(new URL('../public/data/buildings.json', import.meta.url), 'utf8')) as { name?: string; outer: [number, number][] }[];
  const f = raw.find((b) => b.name === `Marina Bay Sands Tower ${n}`);
  if (!f) throw new Error(`no footprint named "Marina Bay Sands Tower ${n}" in public/data/buildings.json`);
  const [x, z] = centroidOf(f.outer);
  return [x, 0, z];
}

const off = (base: Vec3, dx: number, dy: number, dz: number): Vec3 => [base[0] + dx, base[1] + dy, base[2] + dz];

let cache: ReturnType<typeof buildPlaces> | undefined;
function buildPlaces() {
  return {
    mbs: lmPos('mbs'),
    t1: mbsTower(1),
    artscience: lmPos('artscience'),
    helix: lmPos('helix'),
    merlion: lmPos('merlion'),
    fullerton: lmPos('fullerton'),
    supertrees: lmPos('supertree-grove'),
    flowerDome: lmPos('flower-dome'),
    mbfcT1: lmPos('mbfc-t1'),
    sail: lmPos('the-sail-marina-bay'),
    sailCentral: lmPos('the-sail-central-park'),
    fbh: lmPos('fullerton-bay-hotel'),
    oueBayfront: lmPos('oue-bayfront'),
    oueTower: lmPos('oue-tower'),
    customs: lmPos('customs-house'),
    ir2: [IR2.towerOutline.reduce((s, p) => s + p[0], 0) / IR2.towerOutline.length, 0, IR2.towerOutline.reduce((s, p) => s + p[1], 0) / IR2.towerOutline.length] as Vec3,
  };
}
/** Named places, read from the registry on first use. */
export const places = (): ReturnType<typeof buildPlaces> => (cache ??= buildPlaces());

/** Metres above land of the SkyPark deck, the orbit's target height. */
const SKYPARK_Y = 188;

// ---- aiming ------------------------------------------------------------------------------------------------------

const GRAVITY = 9.81; // src/game/tools.ts GRAVITY (not exported)

/**
 * Launch direction (unit) for a satchel thrown from `from` that lands on `to`: the flat one of the two arcs at the
 * satchel's speed. Throws when `to` is out of reach.
 */
export function ballisticDir(from: Vec3, to: Vec3, speed: number = SATCHEL.speed, g: number = GRAVITY): Vec3 {
  const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
  const d = Math.hypot(dx, dz);
  if (d < 1e-6) throw new RangeError('a satchel cannot be aimed straight up or down');
  const v2 = speed * speed;
  const disc = v2 * v2 - g * (g * d * d + 2 * dy * v2);
  if (disc < 0) throw new RangeError(`a satchel thrown at ${speed} m/s cannot reach ${d.toFixed(1)} m out and ${dy.toFixed(1)} m up`);
  const angle = Math.atan((v2 - Math.sqrt(disc)) / (g * d));
  return [(dx / d) * Math.cos(angle), Math.sin(angle), (dz / d) * Math.cos(angle)];
}

/** `useTool` arguments for an action on a frame whose camera is `pose`. */
export function resolveUse(a: Extract<ShotAction, { kind: 'use' }>, pose: Key): { from: Vec3; dir: Vec3 } {
  const from = a.from ?? pose.eye;
  if (a.aim === 'view') return { from, dir: normalize(sub(pose.target, pose.eye)) };
  if (a.aim === 'arc') return { from, dir: ballisticDir(from, pose.target) };
  return { from, dir: normalize(sub(a.aim, from)) };
}

// ---- the charge plan (S5) ----------------------------------------------------------------------------------------

/** Window frames. Placements are 24 frames (0.4 s) apart, hidden ones 12 apart in the frames before the window. */
export const PLAN = {
  selectAt: -104,
  hiddenFirst: -96,
  hiddenGap: 12,
  /** Farthest out along its click axis a hidden charge's ray starts. */
  hiddenReach: 12,
  firstAt: 40,
  gap: 24,
  /** Farthest out along its click axis the camera stands to place a visible charge. */
  standoff: 10,
  /** Nearest the ray or camera may start to a site, when something blocks the way out. */
  minReach: 3,
  /** Frames between the last placement and G. */
  detonateDelay: 48,
  /** Nearest and farthest the pulled-back view that holds the blast stands from the ring's centre. */
  pullBack: 34,
  pullBackMax: 110,
  /** cos of the cone round the preferred direction inside which a face counts as seen from the camera. */
  cone: 0.57,
  /** A face whose normal is this close to an axis is clicked along that axis; any other along its minor axis. */
  axisAligned: 0.15,
} as const;

/**
 * The horizontal axis direction (unit, pointing into the building) to click a charge along, so that the grid face the
 * ray hits has the normal the charge needs. The click path places a charge with the voxel face's axis-aligned normal,
 * not the true face normal, and MBS Tower 1's faces are 35 or 55 degrees off both axes. Measured on the real game
 * (8 sites from `legRing('T1', 'west', 8)`, 25 s of sim): placed along the dominant axis the ring leaves the tower
 * standing (2,084 voxels destroyed); placed along the minor axis it tips it (802,000 destroyed, top 195 m to 49 m),
 * about as well as `placeCharge` with the true normals (901,000). A ray along the minor axis crosses only z (or x)
 * planes, so it always lands on a face of that axis.
 */
export function clickAxis(n: Vec3): Vec3 {
  const ax = Math.abs(n[0]), az = Math.abs(n[2]);
  const minorIsZ = az < ax;
  const minor = minorIsZ ? az : ax, major = minorIsZ ? ax : az;
  const useMinor = minor / Math.hypot(ax, az) >= PLAN.axisAligned && major > 0;
  const alongZ = useMinor ? minorIsZ : !minorIsZ;
  return alongZ ? [0, 0, -(n[2] >= 0 ? 1 : -1)] : [-(n[0] >= 0 ? 1 : -1), 0, 0];
}

export interface PlannedCharge {
  site: RingSite;
  at: number;
  /** Where the ray starts: the camera's eye for a visible charge. */
  from: Vec3;
  /** The axis direction the click travels (into the building). */
  dir: Vec3;
}

export interface ChargePlan {
  /** Horizontal unit vector from the tower towards where the camera stands. */
  facing: Vec3;
  /** The site of the charge that goes off first (the first one placed): its `charge_detonate` is the one the game logs for the batch. */
  firstFired: Vec3;
  visible: PlannedCharge[];
  hidden: PlannedCharge[];
  detonateAt: number;
  camera: CameraPath;
  actions: Timed<ShotAction>['actions'];
}

/**
 * Plans the S5 window: the camera works along the faces it can see and the crosshair sits on each charge site as it is
 * placed (the camera's key frames are the placement frames); sites on faces turned away from the camera go in through
 * `useTool('charge')` from just outside them, in unsaved frames before the window. Every charge is clicked along its
 * `clickAxis`. `frames` is the window's length; `clearOf(site)` is the clear air outward along the click axis.
 */
export function planCharges(
  ring: readonly RingSite[],
  frames: number,
  prefer: Vec3 = normalize([-0.91, 0, -0.41]),
  clearOf: (site: RingSite) => number = () => Infinity,
): ChargePlan {
  if (ring.length === 0) throw new RangeError('planCharges needs at least one site');
  const horizontal = (v: Vec3): Vec3 => normalize([v[0], 0, v[2]]);
  // the direction most sites face (within the cone), ties going to the one nearest `prefer`
  let facing = horizontal(ring[0].n), best = -1, bestPrefer = -Infinity;
  for (const s of ring) {
    const d = horizontal(s.n);
    const count = ring.filter((o) => dot(horizontal(o.n), d) >= PLAN.cone).length;
    const closeness = dot(d, prefer);
    if (count > best || (count === best && closeness > bestPrefer)) { best = count; bestPrefer = closeness; facing = d; }
  }
  const sees = (s: RingSite) => dot(horizontal(s.n), facing) >= PLAN.cone;
  const angleOf = (s: RingSite) => Math.atan2(cross(facing, horizontal(s.n))[1], dot(facing, horizontal(s.n)));
  const seen = ring.filter(sees).sort((a, b) => angleOf(a) - angleOf(b));
  const unseen = ring.filter((s) => !sees(s));

  const reach = (site: RingSite, cap: number) => Math.max(PLAN.minReach, Math.min(cap, clearOf(site) - 0.5));
  const start = (site: RingSite, cap: number): { from: Vec3; dir: Vec3 } => {
    const dir = clickAxis(site.n);
    const r = reach(site, cap);
    return { dir, from: [site.p[0] - dir[0] * r, site.p[1], site.p[2] - dir[2] * r] };
  };
  const visible = seen.map((site, k): PlannedCharge => ({ site, at: PLAN.firstAt + PLAN.gap * k, ...start(site, PLAN.standoff) }));
  const hidden = unseen.map((site, k): PlannedCharge => ({ site, at: PLAN.hiddenFirst + PLAN.hiddenGap * k, ...start(site, PLAN.hiddenReach) }));
  if (hidden.length && PLAN.hiddenFirst + PLAN.hiddenGap * (hidden.length - 1) >= -PLAN.hiddenGap) throw new RangeError(`${hidden.length} hidden charges do not fit before the window`);

  const last = visible[visible.length - 1];
  const detonateAt = last.at + PLAN.detonateDelay;
  if (detonateAt + 20 >= frames) throw new RangeError(`the blast at window frame ${detonateAt} leaves no time for it to show in ${frames} frames`);

  const aimAt = (c: PlannedCharge): Key => ({ eye: c.from, target: c.site.p });
  // The pulled-back view holds the blast. The game logs one `charge_detonate` sound for the batch, at the charge that
  // goes off first (the first one placed, which may be a hidden one), and the payoff check wants it in the central view.
  // So the camera backs off along `facing` from the middle of the whole ring until that charge and most of the ring fit.
  const centre: Vec3 = scale(ring.reduce((s, x) => add(s, x.p), [0, 0, 0] as Vec3), 1 / ring.length);
  const firstFired = (hidden[0] ?? visible[0]).site.p;
  const pulledAt = (d: number): Key => ({ eye: [centre[0] + facing[0] * d, centre[1] + 3 + d * 0.05, centre[2] + facing[2] * d], target: [centre[0], centre[1] + 12, centre[2]] });
  let pulled = pulledAt(PLAN.pullBack);
  for (let d = PLAN.pullBack; d <= PLAN.pullBackMax; d += 2) {
    const k = pulledAt(d);
    const pose = lookPose(k.eye, k.target);
    pulled = k;
    if (inCentralView(pose, firstFired) && ring.filter((s) => inCentralView(pose, s.p)).length >= Math.ceil(ring.length * 0.6)) break;
    if (d + 2 > PLAN.pullBackMax) throw new RangeError(`no pulled-back view within ${PLAN.pullBackMax} m holds the first charge to go off and most of the ring`);
  }
  const first = visible[0];
  const keys: (Key & { frame: number })[] = [
    { frame: 0, eye: add(first.from, [-first.dir[0] * 10, 2, -first.dir[2] * 10]), target: add(first.site.p, [0, 1, 0]) },
    ...visible.map((v) => ({ frame: v.at, ...aimAt(v) })),
    { frame: last.at + 10, ...aimAt(last) },
    { frame: detonateAt - 6, ...pulled },
    { frame: frames - 1, eye: add(pulled.eye, [facing[0] * 10, 6, facing[2] * 10]), target: add(pulled.target, [0, 6, 0]) },
  ];

  const actions: ChargePlan['actions'] = [{ at: PLAN.selectAt, do: { kind: 'select', tool: 'charge' } }];
  for (const h of hidden) actions.push({ at: h.at, do: { kind: 'use', tool: 'charge', aim: h.site.p, from: h.from, expect: h.site.p } });
  for (const v of visible) actions.push({ at: v.at, do: { kind: 'use', tool: 'charge', aim: v.site.p, expect: v.site.p } });
  actions.push({ at: detonateAt, do: { kind: 'detonate' } });
  return { facing, firstFired, visible, hidden, detonateAt, camera: { keys, frames }, actions };
}

/** An eight-site ring round a circle, for tests and for planning without a browser. */
export function syntheticRing(centre: Vec3, radius: number, count: number, y = 5.1): RingSite[] {
  return Array.from({ length: count }, (_, i) => {
    const a = (i / count) * 2 * Math.PI;
    const n: Vec3 = [Math.cos(a), 0, Math.sin(a)];
    return { p: [centre[0] + n[0] * radius, y, centre[2] + n[2] * radius] as Vec3, n };
  });
}

export function syntheticContext(): RunContext {
  const p = places();
  return { t1West: syntheticRing(p.t1, 22, 8), ir2: syntheticRing(p.ir2, 30, 24) };
}

// ---- the shots ---------------------------------------------------------------------------------------------------

/** Unsaved frames left between consecutive windows of session D, so a camera cut never lands on a saved frame. */
const GAP_D = 6;

/**
 * Session M window starts (session frames), from the probe (`npx tsx trailer/capture.ts --probe`, probe.json): the
 * tower's tip, the gaps that keep every window's setup in unsaved frames. S9 is decided while capturing.
 */
export const START_M: Record<Exclude<ShotId, 'S1' | 'S2' | 'S3a' | 'S3b' | 'S3c' | 'S3d' | 'S4'>, number> = {
  S5: 150, // G at window frame 136 = session frame 286
  S6a: 516, // right after S5 (ends 509): T1's top starts to move 4 frames after G, is 2 m down after 144 to 164 and 20 m down after 224 (probe, three runs)
  S6b: 882, // the same fall, later: 150 bodies airborne until ~900
  S7a: 1380,
  S7b: 1710,
  S7c: 2040,
  S7d: 2370,
  S7e: 2700,
  'S7f-1': 3030,
  'S7f-2': 3300,
  'S7f-3': 3570,
  S8: 3850, // G at window frame 45 (session 3895); the crown moves 55 frames after G, is 2 m down after 65 and 50 m down after 285 to 445 (the window's cut ends 465 after G)
  S9: 4396, // earliest; the runner waits for awake === 0 (seen at frames 6055, 6401, 7183, 9677 and not within 11596: one straggler body can stay awake for minutes)
};

const drift = (eye: Vec3, target: Vec3, dEye: Vec3, dTarget: Vec3 = [0, 0, 0], frames = 2): CameraPath => ({
  keys: [{ eye, target }, { eye: add(eye, dEye), target: add(target, dTarget) }],
  frames,
});
const withFrames = (path: CameraPath, frames: number): CameraPath => ({ ...path, frames });

/** The window's length in frames for a cut of `seconds`. */
const frames = (seconds: number): number => windowFrames(cutFrames(seconds));

/** Session D, S1..S4 in order, with starts. */
export function windowsD(): ShotWindow[] {
  const p = places();
  const dirMerlionToMbs = normalize(sub(p.mbs, p.merlion));

  const s1: CameraPath = {
    frames: frames(4),
    keys: [
      { eye: off(p.supertrees, 120, 215, 150), target: off(p.mbs, -30, 125, -5) },
      { eye: off(p.supertrees, 50, 190, 105), target: off(p.mbs, -35, 130, 0) },
    ],
  };
  const s2: CameraPath = {
    frames: frames(12),
    easeIn: 0.06,
    easeOut: 0.06,
    keys: orbitKeys({ centre: p.mbs, radius: 200, height: 215, heightEnd: 228, startDeg: 20, sweepDeg: 380, count: 17, targetY: SKYPARK_Y }),
  };
  const bayMid = scale(add(p.merlion, p.fullerton), 0.5);
  const s3a: CameraPath = {
    frames: frames(2.5),
    keys: [
      { eye: off(p.artscience, -150, 8, 165), target: off(bayMid, 0, 38, 0) },
      { eye: off(p.artscience, -280, 8, 100), target: off(bayMid, 0, 38, 0) },
      { eye: off(p.merlion, 133, 8, 121), target: off(bayMid, 0, 38, 0) },
    ],
  };
  const s3b: CameraPath = {
    frames: frames(2.5),
    keys: [
      { eye: off(p.artscience, -55, 6, -75), target: off(p.artscience, 0, 16, 0) },
      { eye: off(p.artscience, -52, 34, -77), target: off(p.mbs, -10, 60, 0) },
      { eye: off(p.artscience, -48, 62, -78), target: off(p.mbs, -20, 112, 0) },
    ],
  };
  // the canyon between the two towers runs perpendicular to the line joining them; fly from the bay into it
  const gapMid = scale(add(p.mbfcT1, p.sailCentral), 0.5);
  const across = normalize(cross(sub(p.sailCentral, p.mbfcT1), [0, 1, 0]));
  const bayward = across[2] < 0 ? across : scale(across, -1); // north is -z
  const along = (k: number, y: number): Vec3 => [gapMid[0] + bayward[0] * k, y, gapMid[2] + bayward[2] * k];
  const s3c: CameraPath = {
    frames: frames(2.5),
    keys: [
      { eye: along(150, 72), target: along(50, 85) },
      { eye: along(0, 72), target: along(-100, 85) },
      { eye: along(-150, 72), target: along(-250, 85) },
    ],
  };
  const s3d: CameraPath = {
    frames: frames(2.5),
    keys: [
      { eye: off(p.supertrees, -101, 32, 89), target: off(p.flowerDome, 0, 25, 0) },
      { eye: off(p.supertrees, -20, 33, 0), target: off(p.flowerDome, 0, 25, 0) },
      { eye: off(p.supertrees, 63, 34, -82), target: off(p.flowerDome, 0, 25, 0) },
    ],
  };
  const eyeS4 = add(off(p.merlion, 0, 14, 0), scale(dirMerlionToMbs, 110));
  const s4: CameraPath = {
    frames: frames(3),
    keys: [
      { eye: eyeS4, target: off(p.mbs, 0, 95, 0) },
      { eye: add(eyeS4, add(scale(dirMerlionToMbs, 10), [0, 0.5, 0])), target: off(p.mbs, 0, 95, 0) },
    ],
  };

  const shot = (id: ShotId, seconds: number, label: string, camera: CameraPath): Omit<ShotWindow, 'start'> => ({
    id, session: 'D', kind: 'drone', label, camera, cut: cutFrames(seconds), actions: [], checks: [],
  });
  const defs = [
    shot('S1', 4, 'Opening wide', s1),
    shot('S2', 12, '360 orbit of the SkyPark', s2),
    shot('S3a', 2.5, 'Bay skim', s3a),
    shot('S3b', 2.5, 'ArtScience rise', s3b),
    shot('S3c', 2.5, 'CBD canyon', s3c),
    shot('S3d', 2.5, 'Supertrees', s3d),
    shot('S4', 3, 'Postcard, before', s4),
  ];
  let start = 0;
  return defs.map((d) => {
    const w: ShotWindow = { ...d, start };
    start = windowRange(w).end + GAP_D;
    return w;
  });
}

/** Session M, S5..S9 in order. `ctx` supplies the charge rings (read from the hook; `syntheticContext()` offline). */
export function windowsM(ctx: RunContext, starts: Record<string, number> = START_M): ShotWindow[] {
  const p = places();
  const t1 = p.t1;
  const cut = (s: number) => cutFrames(s);

  // S5: the plan builds both the camera and the actions
  const plan = planCharges(ctx.t1West, frames(5), undefined, ctx.clearReachOf);

  // S6a: high drone south-south-west of the tower, following its top as it goes. The tower falls WNW, so it falls across
  // the frame, and Towers 2 and 3 stay out of the way. The spec says "from the north-east", but every north-east eye
  // puts Towers 2 and 3 (in line with Tower 1 from there) between the lens and Tower 1.
  const s6aEye = off(t1, -45, 175, 256);
  const s6a: CameraPath = {
    frames: frames(5),
    keys: [
      { eye: s6aEye, target: off(t1, -15, 120, -5) },
      { eye: add(s6aEye, [-10, -15, 10]), target: off(t1, -80, 60, -30) },
    ],
  };
  // S6b: ground level south-west of the base, looking up at the fall (the tower falls WNW)
  const s6bEye: Vec3 = off(t1, -37, 6, 82);
  const s6b = drift(s6bEye, off(t1, -85, 60, -60), [-8, -1, -12], [-50, -10, -30], frames(5));

  const povFrames = frames(2.2);
  // S7a: rocket into a CBD tower face
  const mbfcAim = off(p.mbfcT1, 0, 62, 0);
  const s7a = drift(off(p.mbfcT1, 161, 62, -47), mbfcAim, [-6, 1, 4], [0, 0, 0], povFrames);
  // S7b: satchel at ArtScience
  const s7b = drift(off(p.artscience, -22, 7, -52), off(p.artscience, -6, 12, -14), [1, 0, 1], [0, 0, 0], povFrames);
  // S7c: high drone over the bayfront; the air strike walks away from the camera
  const s7c = drift(off(p.fbh, 235, 170, -20), off(p.fbh, -10, 8, 0), [-30, -10, 8], [0, 0, 0], povFrames);
  // S7d: cannon into the Sail's glass; the aim sweeps down the face at every shot, so the camera's target does too
  const cannonShots = 9, cannonFirst = 30, cannonEvery = 15;
  const s7dEye: Vec3 = off(p.sail, 169, 70, -67);
  const toSail = normalize(sub(p.sail, s7dEye));
  const side = normalize(cross(toSail, [0, 1, 0]));
  const sweep = Array.from({ length: cannonShots }, (_, k): Vec3 => add(off(p.sail, 0, 100 - 8 * k, 0), scale(side, [0, 5, -5][k % 3])));
  const s7d: CameraPath = {
    frames: povFrames,
    keys: [
      { frame: 0, eye: s7dEye, target: sweep[0] },
      ...sweep.map((t, k) => ({ frame: cannonFirst + cannonEvery * k, eye: add(s7dEye, [k * 0.6, 0, k * 0.3]), target: t })),
      { frame: povFrames - 1, eye: add(s7dEye, [6, 0, 3]), target: sweep[cannonShots - 1] },
    ],
  };
  // S7e: wide on the Helix, meteor aimed at its deck
  const s7e = drift(off(p.helix, -435, 150, 344), off(p.helix, 0, 40, 0), [-20, 10, 10], [0, 0, 0], povFrames);
  // S7f: three quick alternates
  const f1 = drift(off(p.oueBayfront, 137, 55, 30), off(p.oueBayfront, 0, -25, 0), [-4, 0, 4], [0, 0, 0], frames(1.5));
  const f2 = drift(off(p.customs, 116, 45, 43), off(p.customs, 0, 15, 0), [-4, 0, -2], [0, 0, 0], frames(1.5));
  const f3 = drift(off(p.oueTower, 111, 60, -22), off(p.oueTower, 0, 60, 0), [-3, 0, 1], [0, 0, 0], frames(1.5));
  // S8: wide hero shot from the bay
  const ir2Top = off(p.ir2, 0, 115, 0);
  const s8: CameraPath = {
    frames: frames(8),
    keys: [
      { eye: off(p.ir2, -260, 70, -300), target: ir2Top },
      { eye: off(p.ir2, -245, 82, -285), target: off(ir2Top, 0, 8, 0) },
    ],
  };
  // S9: S4's camera path, exactly
  const s4 = windowsD().find((w) => w.id === 'S4')!.camera;

  const blast = (required: boolean, glass = false): CheckSpec => ({ kind: 'blast', names: glass ? [...BLAST_SOUNDS, 'glass_shatter'] : BLAST_SOUNDS, required });
  const use = (at: number, tool: ToolId, aim: 'view' | 'arc' = 'view'): Timed<ShotAction>['actions'][number] => ({ at, do: { kind: 'use', tool, aim } });
  const select = (at: number, tool: ToolId): Timed<ShotAction>['actions'][number] => ({ at, do: { kind: 'select', tool } });
  const detonate = (at: number): Timed<ShotAction>['actions'][number] => ({ at, do: { kind: 'detonate' } });

  const w = (id: ShotId, kind: ShotWindow['kind'], seconds: number, label: string, camera: CameraPath, actions: Timed<ShotAction>['actions'], checks: CheckSpec[], extra: Partial<ShotWindow> = {}): ShotWindow => ({
    id, session: 'M', kind, label, camera, cut: cut(seconds), actions, checks, start: starts[id], ...extra,
  });
  const s9Start = starts.S9;
  return [
    w('S5', 'pov', 5, 'POV charges, MBS Tower 1 west leg', plan.camera, plan.actions, [blast(true)]),
    w('S6a', 'drone', 5, 'Tower falls, wide', s6a, [], [{ kind: 'drop', what: 'T1', min: 20 }]),
    w('S6b', 'drone', 5, 'Tower falls, low', s6b, [], []),
    w('S7a', 'pov', 2.2, 'Rocket', s7a, [select(-60, 'rocket'), use(40, 'rocket')], [blast(true)]),
    w('S7b', 'pov', 2.2, 'Satchel', s7b, [select(-60, 'satchel'), use(-40, 'satchel', 'arc'), detonate(85)], [blast(true)]),
    w('S7c', 'drone', 2.2, 'Air strike', s7c, [select(-120, 'airstrike'), use(-84, 'airstrike')], [blast(true)]),
    w('S7d', 'pov', 2.2, 'Cannon', s7d, [select(-60, 'cannon'), ...Array.from({ length: cannonShots }, (_, k) => use(cannonFirst + cannonEvery * k, 'cannon'))], [blast(true, true)]),
    w('S7e', 'drone', 2.2, 'Meteor', s7e, [select(-120, 'meteor'), use(-60, 'meteor')], [blast(true)]),
    w('S7f-1', 'pov', 1.5, 'Quick hit: rocket, OUE Bayfront', f1, [select(-60, 'rocket'), use(15, 'rocket')], [blast(false)]),
    w('S7f-2', 'pov', 1.5, 'Quick hit: rocket, Customs House', f2, [select(-60, 'rocket'), use(25, 'rocket')], [blast(false)]),
    w('S7f-3', 'pov', 1.5, 'Quick hit: cannon, OUE Tower', f3, [select(-60, 'cannon'), ...[30, 45, 60, 75, 90, 105].map((at) => use(at, 'cannon'))], [blast(false, true)]),
    w('S8', 'drone', 8, 'IR2 falls', s8, [...ctx.ir2.map((s): Timed<ShotAction>['actions'][number] => ({ at: -60, do: { kind: 'place', p: s.p, n: s.n } })), detonate(45)], [{ kind: 'drop', what: 'ir2-crown', min: 50 }]),
    w('S9', 'drone', 4, 'Postcard, after (S4 camera path)', s4, [], [{ kind: 'settled' }], { start: s9Start, startsWhenSettled: { minStart: s9Start } }),
  ];
}

/** Every window of a session. `ctx` is needed for M only. */
export function resolveWindows(session: SessionId, ctx?: RunContext): ShotWindow[] {
  if (session === 'D') return windowsD();
  if (!ctx) throw new Error('session M needs the charge rings (RunContext)');
  return windowsM(ctx);
}

/** The camera on a session frame: the window's, or the next window's first pose in the gap before it, or the last window's final pose after. */
export function poseAt(windows: readonly ShotWindow[], frame: number): Key {
  const inside = windows.find((w) => frame >= w.start && frame < windowRange(w).end);
  if (inside) return sampleCamera(inside.camera, frame - inside.start);
  const next = windows.find((w) => w.start > frame);
  if (next) return sampleCamera(next.camera, 0);
  const last = windows[windows.length - 1];
  return sampleCamera(last.camera, windowFrames(last.cut) - 1);
}

/** Whether the HUD is on for a session frame: the window's flag, or the next window's in the gap before it. */
export function hudAt(windows: readonly ShotWindow[], frame: number): boolean {
  const inside = windows.find((w) => frame >= w.start && frame < windowRange(w).end);
  const w = inside ?? windows.find((x) => x.start > frame) ?? windows[windows.length - 1];
  return w.kind === 'pov';
}
