// The trailer's capture sessions: windows, cameras, actions and payoff checks
// (docs/specs/design_marketing-trailer.md, "Sessions and shots": that table is the contract).
//
//   Session D  fresh world:                         S1 S2 S3a-d S4
//   Session M  one continuous destruction history:  S5 S6a S6b S7a-e S7f-1..3 S8 S9
//   Session N  fresh world, NS Square (v2):         N1 N2        (trailer/shots-n.ts)
//   Session C  fresh world, the CBD (v2):           C1 C2 C3 C4  (trailer/shots-c.ts)
//
// Camera positions come from the landmark registry (placement -> project(), MBS at the origin) and the OSM tower
// footprints, plus offsets read off the shot table; none are absolute map coordinates. Session frames, capture frames
// and window frames are defined in timeline.ts. Pure: no browser, no I/O beyond reading the committed footprints once.
import { readFileSync } from 'node:fs';
import { IR2 } from '../src/landmarks/ir2';
import type { ToolId } from '../src/types';
import { centroidOf } from '../src/world/registry';
import { AIRSTRIKE, METEOR, ROCKET, SATCHEL } from '../src/game/tools';
import { ARTSCIENCE_PETALS } from '../src/landmarks/artscience';
import type { Surface } from '../src/voxel/materials';
import { SURFACES } from '../src/voxel/surfaces/index';
import {
  add, cross, dot, inCentralView, lookPose, normalize, orbitKeys, sampleCamera, scale, sub,
  type CameraPath, type Key, type Vec3,
} from './camera';
import { BLAST_SOUNDS, type ExpectedImpact } from './payoff';
import { lmPos } from './places';
import { windowsC } from './shots-c';
import { windowsN } from './shots-n';
import { cutFrames, windowFrames, windowRange, type Timed } from './timeline';

export type SessionId = 'D' | 'M' | 'N' | 'C';
/** Every session letter, in the order a default run plays them. */
export const SESSION_IDS: readonly SessionId[] = ['D', 'M', 'N', 'C'];
type DShotId = 'S1' | 'S2' | 'S3a' | 'S3b' | 'S3c' | 'S3d' | 'S4';
type MShotId = 'S5' | 'S6a' | 'S6b' | 'S7a' | 'S7b' | 'S7c' | 'S7d' | 'S7e' | 'S7f-1' | 'S7f-2' | 'S7f-3' | 'S8' | 'S9';
export type ShotId = DShotId | MShotId | 'N1' | 'N2' | 'C1' | 'C2' | 'C3' | 'C4';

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
  | {
    kind: 'blast';
    names: readonly string[];
    required: boolean;
    /** Also: at least `minHits` (default 1) of those blasts fall in the cut, in the central view, no farther than this many metres from that frame's camera. */
    within?: number;
    minHits?: number;
    /**
     * Also: the first and the last of those blasts in the cut, projected through the camera of the cut's last frame, both in
     * frame, stand at least this share of the frame's width apart (S7d: a line of bores across the glass).
     */
    spread?: number;
  }
  /** `trackedTop` of a tower, or the IR2 crown, fell by at least `min` metres between the window's first and last frame. */
  | { kind: 'drop'; what: 'T1' | 'ir2-crown'; min: number }
  /** `stats().awake === 0` on the window's first and last frame. */
  | { kind: 'settled' }
  /**
   * Of the `points`, those solid in the grid on the reference frame are (at least `share` of them, default 80%) air on the window's
   * last frame, and at least `min` were solid to begin with. With `item` (a backdrop item id) `activated()` must list it on the
   * reference frame and 80% of the points must be solid then. `reference`: the window frame (negative: an unsaved frame
   * before the window) the points are read on, before the first action aimed at the item; default 0, the first frame.
   */
  | { kind: 'gone'; points: Vec3[]; min: number; required: boolean; share?: number; item?: string; reference?: number }
  /**
   * The window's attributed impacts (see `ShotWindow.impacts`): at least `min` (default 1) in the cut, each in the central 80% of
   * its frame and within `within` metres of the eye (one number, or one per tool), and one from each tool of `eachOf`.
   */
  | { kind: 'impacts'; required: boolean; min?: number; within?: number | Partial<Record<ToolId, number>>; eachOf?: readonly ToolId[] }
  /**
   * A group laid out across the frame: at least `min` points whose outermost two span `share` of the frame width, all within
   * `within` metres of the eye. For a tool that logs a blast (airstrike, meteor, satchel, rocket, cannon) the points are its
   * attributed impacts in the cut, seen through the camera of the cut's last frame (an air strike's three bombs). For 'charge'
   * they are the charges the window places before its first `detonate` (one `charge_detonate` is logged per batch), seen
   * through the camera of the frame `detonate` fires on.
   */
  | { kind: 'spread'; tool: ToolId; min: number; share: number; within?: number; required: boolean };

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
  /**
   * What each weapon action is expected to hit (v2, design "Payoff evidence"): the tool, the world point and the window
   * frames the blast should be logged in. A logged blast near the point inside those frames is an attributed impact, and
   * each one goes into stats.json. Window frames, `from` and `to` inclusive. v1's windows declare none.
   */
  impacts?: ExpectedImpact[];
}

/** Ring data the hook gives for the session (read once, before frame 0 of session M). */
export interface RunContext {
  t1West: readonly RingSite[];
  ir2: readonly RingSite[];
  /** Metres of clear air outward from a site along its click axis (see `clickAxis`); read from the grid by the runner. Unknown offline. */
  clearReachOf?: (site: RingSite) => number;
}

// ---- positions ---------------------------------------------------------------------------------------------------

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

/** Height of the SkyPark deck, the orbit's target: the deck's top sits near 200 m, so the orbit looks a little down at it. */
const SKYPARK_Y = 200;

/** A logo painted on a wall, in world metres: the centre of the rectangle, the unit horizontal normal out of the wall, and the unit direction along it. */
export interface LogoWall { centre: Vec3; out: Vec3; along: Vec3; width: number; height: number }

/** The first logo of a hero tower (`logo:<tower id>:0`), from the same rectangles `paintLogo` and the shader use. */
export function logoWall(towerId: string): LogoWall {
  const s = (SURFACES as Surface[]).find((x) => x.logo && x.name.startsWith(`logo:${towerId}:0@`));
  if (!s?.logo) throw new Error(`no logo surface for tower "${towerId}"`);
  const { origin: [ox, oy, oz], width, height, outward: [nx, nz] } = s.logo;
  return { centre: [ox + (width * nz) / 2, oy + height / 2, oz - (width * nx) / 2], out: [nx, 0, nz], along: [nz, 0, -nx], width, height };
}

/** The outer ring of a named building in the committed footprints, as [x, z] pairs. */
export function footprintOf(name: string): [number, number][] {
  const raw = JSON.parse(readFileSync(new URL('../public/data/buildings.json', import.meta.url), 'utf8')) as { name?: string; outer: [number, number][] }[];
  const f = raw.find((b) => b.name === name);
  if (!f) throw new Error(`no footprint named "${name}" in public/data/buildings.json`);
  return f.outer;
}

/** Where a horizontal ray from `from` along `dir` first crosses the ring's outline, as a distance in metres; Infinity when it misses. */
export function rayHitsRing(from: [number, number], dir: [number, number], ring: readonly [number, number][]): number {
  const len = Math.hypot(dir[0], dir[1]);
  const d: [number, number] = [dir[0] / len, dir[1] / len];
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const e: [number, number] = [b[0] - a[0], b[1] - a[1]];
    const den = d[0] * e[1] - d[1] * e[0];
    if (Math.abs(den) < 1e-9) continue;
    const t = ((a[0] - from[0]) * e[1] - (a[1] - from[1]) * e[0]) / den;
    const u = ((a[0] - from[0]) * d[1] - (a[1] - from[1]) * d[0]) / den;
    if (t > 0 && u >= 0 && u <= 1 && t < best) best = t;
  }
  return best;
}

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
  /** The first visible placement: the window's first second and a half is the walk in. */
  firstAt: 120,
  gap: 24,
  /** How far out along its click axis the player stands to place a visible charge (the brief asks for 15 to 25 m). */
  standoff: 16,
  /** Eye height of the player on foot, metres (land is y = 2, the eye 1.62 m above it; a little higher for a hover). */
  eyeY: 4,
  /** How far before the first charge's standing point the walk in starts, along the click axis. */
  approach: 50,
  /** Nearest the ray or camera may start to a site, when something blocks the way out. */
  minReach: 3,
  /** Frames between the last placement and G: time to step back and frame the leg before it goes. */
  detonateDelay: 60,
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
  let seen = ring.filter(sees).sort((a, b) => angleOf(a) - angleOf(b));
  // When every seen face is clicked along the same line direction the player walks that way, charge after charge
  // (from the first one's side to the last), instead of backing away from where the crosshair points.
  if (seen.length > 1) {
    const axis = clickAxis(seen[0].n);
    if (seen.every((x) => { const a = clickAxis(x.n); return a[0] === axis[0] && a[2] === axis[2]; })) seen = [...seen].sort((a, b) => dot(a.p, axis) - dot(b.p, axis));
  }
  const unseen = ring.filter((s) => !sees(s));

  const reach = (site: RingSite, cap: number) => Math.max(PLAN.minReach, Math.min(cap, clearOf(site) - 0.5));
  const start = (site: RingSite, cap: number): { from: Vec3; dir: Vec3 } => {
    const dir = clickAxis(site.n);
    const r = reach(site, cap);
    return { dir, from: [site.p[0] - dir[0] * r, site.p[1], site.p[2] - dir[2] * r] };
  };
  const visible = seen.map((site, k): PlannedCharge => {
    const s0 = start(site, PLAN.standoff);
    return { site, at: PLAN.firstAt + PLAN.gap * k, dir: s0.dir, from: [s0.from[0], Math.max(PLAN.eyeY, 0), s0.from[2]] };
  });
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
    // the walk in: out along the first charge's click line, looking at it
    { frame: 0, eye: add(first.from, [-first.dir[0] * PLAN.approach, 0, -first.dir[2] * PLAN.approach]), target: first.site.p },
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

// ---- the weapons montage (S7) ------------------------------------------------------------------------------------
//
// Weapon effects are small (a rocket hole is a few metres, a cannon bore 1.2 m, a satchel 6 m, an air strike 8 m, a
// meteor 12 m), so every shot stands 25 to 120 m from what it hits and hits are stacked inside the cut. Setup (tool
// selection, priming a backdrop tower, hidden throws, calling a strike in) happens in unsaved frames before the window.

type TimedAction = Timed<ShotAction>['actions'][number];

export interface WeaponShot {
  camera: CameraPath;
  actions: TimedAction[];
  checks: CheckSpec[];
  /** Window frames the hits land on, and the world points they land on, in firing order. */
  impacts: { at: number; p: Vec3 }[];
}

const FIRST_IN_CUT = 30; // = HANDLE: the window frame the cut starts on

const blastWithin = (within: number, minHits: number, glass = false, spread?: number): CheckSpec => ({
  kind: 'blast', names: glass ? [...BLAST_SOUNDS, 'glass_shatter'] : BLAST_SOUNDS, required: true, within, minHits, ...(spread !== undefined ? { spread } : {}),
});

/**
 * S7a: three rockets 20 frames apart into a hero tower's logo wall, the first landing inside the cut. The player flies in
 * to three logo widths out (a logo then fills about 18% of the frame) at logo height, the crosshair on each aim point as
 * it fires. A rocket into a backdrop tower first has to wait for the tower to be built into the grid, so one unseen
 * rocket well above the logo goes in before the window.
 */
export function planRocketLogo(frames: number, towerId = 'maybank-tower'): WeaponShot & { logo: LogoWall; standoff: number } {
  const logo = logoWall(towerId);
  const standoff = Math.min(70, Math.max(50, logo.width * 3));
  const reach = logo.width * 0.32;
  const wall = (k: number): Vec3 => add(logo.centre, scale(logo.along, k));
  const eye = (d: number, k = 0, dy = 0): Vec3 => add(add(logo.centre, scale(logo.out, d)), add(scale(logo.along, k), [0, dy, 0]));
  const fire = [20, 40, 60];
  const aims = [-reach, 0, reach].map(wall);
  const camera: CameraPath = {
    frames,
    keys: [
      { frame: 0, eye: eye(standoff + 24, -10), target: logo.centre },
      { frame: fire[0], eye: eye(standoff, -6), target: aims[0] },
      { frame: fire[1], eye: eye(standoff - 1, -3), target: aims[1] },
      { frame: fire[2], eye: eye(standoff - 2, 0), target: aims[2] },
      { frame: 100, eye: eye(standoff - 6, 2), target: logo.centre },
      { frame: frames - 1, eye: eye(standoff - 12, 6), target: logo.centre },
    ],
  };
  const primerAt = add(logo.centre, [0, 45, 0]);
  const actions: TimedAction[] = [
    { at: -100, do: { kind: 'select', tool: 'rocket' } },
    { at: -90, do: { kind: 'use', tool: 'rocket', aim: primerAt, from: eye(standoff, 0, 45) } },
    // no `expect`: a rocket is in the air for ~30 frames, so `lastHit()` has nothing new to report on the frame it is fired
    ...fire.map((at): TimedAction => ({ at, do: { kind: 'use', tool: 'rocket', aim: 'view' } })),
  ];
  const flight = Math.round((standoff / ROCKET.speed) * 60);
  return { camera, actions, checks: [blastWithin(standoff + 14, 3)], impacts: fire.map((at, i) => ({ at: at + flight, p: aims[i] })), logo, standoff };
}

/** Where the satchels go round ArtScience's stem, as offsets from its placement: four faces and four corners of the base. */
export const STEM_SITES: readonly [number, number][] = [[-18, 0], [18, 0], [0, -15], [0, 15], [-15, -12], [15, -12], [-15, 12], [15, 12]];
const STEM_Y = 8;

/**
 * S7b: eight satchels stuck round the stem of the ArtScience lotus (thrown in unsaved frames), then G inside the cut. Four
 * of them took out the middle and left four struts standing (measured); eight bring the whole lotus down. The camera
 * stands 33 m from the west face's satchel, looking up at the stem and the bowl above it.
 */
export function planStemSatchels(frames: number): WeaponShot & { petalTips: Vec3[] } {
  const art = places().artscience;
  const sites = STEM_SITES.map(([dx, dz]) => ({ p: off(art, dx, STEM_Y, dz), out: normalize([dx, 0, dz]) as Vec3 }));
  // 33 m off the west face, looking at the stem and the bowl; once G goes the lotus falls outward, so the camera backs off
  // over the water and up, 40 to 50 m/s, and watches it come down
  const camera: CameraPath = {
    frames,
    keys: [
      { frame: 0, eye: off(art, -51, 9, 0), target: off(art, -12, 16, 0) },
      { frame: 40, eye: off(art, -51, 9, 0), target: off(art, -12, 18, 0) },
      { frame: 75, eye: off(art, -76, 16, 0), target: off(art, -8, 30, 0) },
      { frame: 120, eye: off(art, -115, 34, 0), target: off(art, 0, 28, 0) },
      { frame: frames - 1, eye: off(art, -135, 42, 0), target: off(art, 0, 26, 0) },
    ],
  };
  const actions: TimedAction[] = [
    { at: -130, do: { kind: 'select', tool: 'satchel' } },
    ...sites.map((s, i): TimedAction => ({ at: -112 + 12 * i, do: { kind: 'use', tool: 'satchel', aim: s.p, from: add(s.p, add(scale(s.out, 7), [0, 0.2, 0])) } })),
    { at: 40, do: { kind: 'detonate' } },
  ];
  // probe points: 2 m past each petal's tip and 1.5 m below it, which the grid has as solid for all ten petals
  const petalTips = ARTSCIENCE_PETALS.map((t): Vec3 => off(art, (t.reach + 2) * Math.cos(t.angle), t.top - 3, (t.reach + 2) * Math.sin(t.angle)));
  return {
    camera, actions, petalTips,
    checks: [blastWithin(45, 1), { kind: 'gone', points: petalTips, min: 6, required: true }],
    impacts: [{ at: 40, p: sites[0].p }],
  };
}

/** `from`: where the strike is called from (the camera's eye by default); the bombs walk away from it along the line to `aim`. */
interface StrikeCall { aim: Vec3; hitAt: number; from?: Vec3 }

/**
 * A strike called in from the camera's eye in unsaved frames, so that it lands on window frame `hitAt` (an air strike's
 * first bomb 2 s after the call, a meteor 3 s). The camera drifts from the first view to the second.
 */
export function planStrike(
  tool: 'airstrike' | 'meteor', calls: readonly StrikeCall[], view0: Key, view1: Key, frames: number, checks: CheckSpec[],
): WeaponShot {
  const lead = Math.round((tool === 'airstrike' ? AIRSTRIKE.delay : METEOR.fall) * 60);
  const first = Math.min(...calls.map((c) => c.hitAt)) - lead;
  const actions: TimedAction[] = [
    { at: first - 20, do: { kind: 'select', tool } },
    ...calls.map((c): TimedAction => ({ at: c.hitAt - lead, do: { kind: 'use', tool, aim: c.aim, ...(c.from ? { from: c.from } : {}) } })),
  ];
  const impacts = calls.flatMap((c) => tool === 'airstrike'
    ? Array.from({ length: AIRSTRIKE.bombs }, (_, i) => ({ at: c.hitAt + Math.round(AIRSTRIKE.interval * 60 * i), p: along2(c.aim, c.from ?? view0.eye, AIRSTRIKE.spacing * i) }))
    : [{ at: c.hitAt, p: c.aim }]);
  return { camera: { frames, keys: [view0, view1] }, actions, checks, impacts };
}

/** `p` moved `d` metres horizontally away from `eye`. */
function along2(p: Vec3, eye: Vec3, d: number): Vec3 {
  const h = Math.hypot(p[0] - eye[0], p[2] - eye[2]);
  return [p[0] + ((p[0] - eye[0]) / h) * d, p[1], p[2] + ((p[2] - eye[2]) / h) * d];
}

/**
 * The north-east face of The Sail (the Marina Bay Tower, a crescent 25 m thick): the point `c` (x, z; y = 0) on its outline at the
 * middle of the face, the unit tangent `t` along it and the unit normal `n` out of it, from outline vertices 2, 3 and 4.
 */
export function sailFace(): { c: Vec3; t: Vec3; n: Vec3 } {
  const ring = footprintOf('Marina Bay Tower');
  if (ring.length < 5) throw new RangeError('the outline of The Sail changed: the north-east face is vertices 2 to 4');
  const [a, m, b] = [ring[2], ring[3], ring[4]];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const t: Vec3 = [(b[0] - a[0]) / len, 0, (b[1] - a[1]) / len];
  return { c: [m[0], 0, m[1]], t, n: [t[2], 0, -t[0]] };
}

/**
 * S7d: the cannon held down: nine shots, one every 15 frames (4 a second, the game's hold-to-fire cadence), swept in a row
 * across the north-east face of The Sail 60 m up and 2.8 m apart (the bores are 2.4 m, so they stay separate holes). The
 * player stands 18 m off the glass with the crosshair on each shot as it fires; over the last shots they back off to 27 m,
 * so that at the cut's last frame the whole row is in frame. The tower is a backdrop item: one unseen shot lower down
 * builds it into the grid first.
 */
export const SWEEP = { y: 60, shots: 9, gap: 15, spacing: 2.8, standoff: 18, backOff: [0, 0, 0, 0, 0, 0, 1.5, 4.5, 7] as readonly number[], endBackOff: 9 } as const;

export function planCannonSweep(frames: number): WeaponShot & { eye: Vec3; standoff: number } {
  const { c, t, n } = sailFace();
  const { y, shots, gap, spacing, standoff } = SWEEP;
  const at = (k: number) => FIRST_IN_CUT + gap * k;
  const onFace = (u: number): Vec3 => [c[0] + t[0] * u, y, c[2] + t[2] * u];
  const aimOf = (k: number): Vec3 => onFace((k - (shots - 1) / 2) * spacing);
  const eyeOut = (d: number): Vec3 => [c[0] + n[0] * d, y, c[2] + n[2] * d];
  const aims = Array.from({ length: shots }, (_, k) => aimOf(k));
  const lastCut = at(shots - 1) + 11; // 161: the cut's last frame
  const camera: CameraPath = {
    frames,
    keys: [
      { frame: 0, eye: eyeOut(standoff + 10), target: aims[0] },
      ...aims.map((a, k) => ({ frame: at(k), eye: eyeOut(standoff + SWEEP.backOff[k]), target: a })),
      { frame: lastCut, eye: eyeOut(standoff + SWEEP.endBackOff), target: onFace(0) },
      { frame: frames - 1, eye: eyeOut(standoff + SWEEP.endBackOff + 1), target: onFace(0) },
    ],
  };
  const actions: TimedAction[] = [
    { at: -100, do: { kind: 'select', tool: 'cannon' } },
    { at: -90, do: { kind: 'use', tool: 'cannon', aim: [c[0], y - 30, c[2]] } },
    ...aims.map((_, k): TimedAction => ({ at: at(k), do: { kind: 'use', tool: 'cannon', aim: 'view' } })),
  ];
  return { camera, actions, checks: [blastWithin(40, 8, true, 0.3)], impacts: aims.map((p, k) => ({ at: at(k), p })), eye: eyeOut(standoff), standoff };
}

/**
 * S7c: an air strike walking along the south face of the NS Square stadium, a vertical wall of fins and glass bands 28 to 36 m
 * tall. The bombs land 15 m apart along a line 8 m up, the first on the wall at STADIUM.first (measured with `voxelAt` after
 * the first hit builds the stadium into the grid) and the next two further east along it. The strike is called in from
 * far to the west-south-west, low and almost along the wall, so the ray meets the wall where the bombs should start. A
 * cannon shot far to the east primes the backdrop item first.
 */
export const STADIUM = {
  from: [-317, 15, -459] as Vec3,
  aim: [-240, 15, -481] as Vec3,
  /** Where the first bomb lands (the wall at 15 m up). */
  first: [-233, 15, -482.8] as Vec3,
  /** The unseen priming shot's aim, on the wall's west curve, out of the frame to the left. */
  primerAim: [-300, 15, -507] as Vec3,
  hitAt: 56,
};

export function planStadiumStrike(frames: number): WeaponShot {
  const { from, aim, first, hitAt } = STADIUM;
  const h = Math.hypot(aim[0] - from[0], aim[2] - from[2]);
  const dir: [number, number] = [(aim[0] - from[0]) / h, (aim[2] - from[2]) / h];
  const bomb = (i: number): Vec3 => [first[0] + dir[0] * AIRSTRIKE.spacing * i, first[1], first[2] + dir[1] * AIRSTRIKE.spacing * i];
  const strike = planStrike(
    'airstrike', [{ aim, hitAt, from }],
    { eye: [-226, 21, -432], target: [-225, 16, -487] }, { eye: [-212, 22, -434], target: [-205, 16, -487] }, frames, [blastWithin(70, 3)],
  );
  return {
    ...strike,
    actions: [
      { at: -138, do: { kind: 'select', tool: 'cannon' } },
      { at: -134, do: { kind: 'use', tool: 'cannon', aim: STADIUM.primerAim } },
      ...strike.actions,
    ],
    impacts: Array.from({ length: AIRSTRIKE.bombs }, (_, i) => ({ at: hitAt + Math.round(AIRSTRIKE.interval * 60 * i), p: bomb(i) })),
  };
}

/**
 * S7e: three meteors stacked 12 frames apart on the north-east face of The Sail, 45 m up, seen from the ground 92 m out.
 * The camera looks up at 39 degrees, so the impacts sit in the lower half of the frame and the meteor, 133 m up a second
 * before each hit, is still in frame at the top. (Tried first: meteors on a tower's base to bring it down inside the window; they break the
 * facade but the tower stays up for seconds, so this is the close framing.)
 */
export const METEORS_SAIL = { y: 45, offsets: [-15, 0, 15] as readonly number[], hitAt: [90, 102, 114] as readonly number[], standoff: 92, eyeY: 3, lookY: 78 };

export function planMeteorsOnSail(frames: number): WeaponShot & { eye: Vec3 } {
  const { c, t, n } = sailFace();
  const { y, offsets, hitAt, standoff, eyeY, lookY } = METEORS_SAIL;
  const aims = offsets.map((u): Vec3 => [c[0] + t[0] * u, y, c[2] + t[2] * u]);
  const eye: Vec3 = [c[0] + n[0] * standoff, eyeY, c[2] + n[2] * standoff];
  const look: Vec3 = [c[0], lookY, c[2]];
  return {
    ...planStrike('meteor', aims.map((aim, i) => ({ aim, hitAt: hitAt[i] })), { eye, target: look }, { eye: add(eye, [n[0] * 2, 0, n[2] * 2]), target: look }, frames, [blastWithin(110, 3)]),
    eye,
  };
}

// ---- the shots ---------------------------------------------------------------------------------------------------

/** The postcard (S4, S9): metres from MBS's centre to the eye, and the point it looks at. */
export const POSTCARD_DISTANCE = 450;
export const POSTCARD_TARGET: Vec3 = [0, 110, 20];

/** Unsaved frames left between consecutive windows of session D, so a camera cut never lands on a saved frame. */
const GAP_D = 6;

/**
 * Session M window starts (session frames), from the probe (`npx tsx trailer/capture.ts --probe`, probe.json): the
 * tower's tip, the gaps that keep every window's setup in unsaved frames. S9 is decided while capturing.
 */
export const START_M: Record<MShotId, number> = {
  S5: 150, // G at window frame 136 = session frame 286
  S6a: 516, // right after S5 (ends 509): T1's top starts to move 4 frames after G, is 2 m down after 144 to 164 and 20 m down after 224 (probe, three runs)
  S6b: 882, // the same fall, later: 150 bodies airborne until ~900
  // S7: each window starts 138 or more frames after the previous one ends, so its setup (the earliest action is 155 frames
  // before a meteor window, 130 before the satchels) stays in unsaved frames; the world is still moving from S6 here, the
  // satchels and meteors do not depend on it standing still
  S7a: 1380,
  S7b: 1710,
  S7c: 2040,
  S7d: 2370,
  S7e: 2700,
  'S7f-1': 3060,
  'S7f-2': 3360,
  'S7f-3': 3690,
  S8: 3910, // G at window frame 45 (session 3955); the crown moves 55 frames after G, is 2 m down after 65 and 50 m down after 285 to 445 (the window's cut ends 465 after G)
  S9: 4456, // earliest; the runner waits for awake === 0 (seen at frames 6055, 6401, 7183, 9677 and not within 11596: one straggler body can stay awake for minutes)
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
    keys: orbitKeys({ centre: p.mbs, radius: 200, height: 240, heightEnd: 250, startDeg: 20, sweepDeg: 380, count: 17, targetY: SKYPARK_Y }),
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
  // The postcard: static, from the Merlion side of the bay, 450 m out on the line from MBS to the Merlion and 25 m up. MBS
  // fills about 36% of the frame's width. ArtScience (to the left) and IR2 (to the right) are 86 degrees apart seen from
  // here, a hair more than the 85 degree view: IR2 is kept whole and ArtScience's east side shows at the left edge (the
  // aim point is 20 m south of MBS's centre). S9 uses the very same camera.
  const toMerlion = normalize([p.merlion[0] - p.mbs[0], 0, p.merlion[2] - p.mbs[2]]);
  const eyeS4 = add(off(p.mbs, 0, 25, 0), scale(toMerlion, POSTCARD_DISTANCE));
  const s4: CameraPath = {
    frames: frames(3),
    keys: [
      { eye: eyeS4, target: POSTCARD_TARGET },
      { eye: eyeS4, target: POSTCARD_TARGET },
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

  // S6a: high drone west-south-west of the tower over the bay, 280 m out, looking at its middle. The tower falls WNW, so it
  // falls toward the lens and to the left; Towers 2 and 3 and the SkyPark run off to the left behind it, so the deck tearing
  // reads, and IR2 (south, out of frame) and the CBD stay clear of it. The spec says "from the north-east", but every
  // north-east eye puts Towers 2 and 3 between the lens and Tower 1, and the south-south-west is IR2's.
  const s6aEye = off(t1, -270, 135, 72);
  const s6a: CameraPath = {
    frames: frames(5),
    keys: [
      { eye: s6aEye, target: off(t1, 0, 95, 0) },
      { eye: add(s6aEye, [-14, -12, 10]), target: off(t1, -60, 60, -25) },
    ],
  };
  // S6b: ground level on the bay side, west-south-west of the base, looking up at the fall; nothing taller than a tree between
  const s6bEye: Vec3 = [t1[0] - 80, 3.6, t1[2] + 40];
  const s6b = drift(s6bEye, off(t1, -45, 55, -15), [-6, 0, 4], [-45, -10, -20], frames(5));

  const povFrames = frames(2.2), quickFrames = frames(1.5);
  const s7a = planRocketLogo(povFrames);
  const s7b = planStemSatchels(povFrames);
  // S7c: an air strike walking along the NS Square stadium's south wall; S7d: the cannon's row of bores across The Sail's glass;
  // S7e: three meteors stacked on The Sail's face (the planners above say how and why)
  const s7c = planStadiumStrike(povFrames);
  const s7d = planCannonSweep(povFrames);
  const s7e = planMeteorsOnSail(povFrames);
  // S7f: three more big hits, each close: two meteors on the SkyPark deck, an air strike along the Shoppes' ridge, two
  // meteors on the face of Tower 3
  // the deck's top is at 192 m and about 40 m wide; the aim points sit on its middle (read off the grid with `voxelAt`)
  const deckA: Vec3 = [22, 192.3, -32], deckB: Vec3 = [32, 192.3, -70];
  const f1 = planStrike('meteor', [{ aim: deckA, hitAt: 45 }, { aim: deckB, hitAt: 65 }],
    { eye: [-54, 214, -77], target: [27, 194, -51] }, { eye: [-46, 212, -70], target: [27, 194, -51] }, quickFrames, [blastWithin(160, 2)]);
  // along the ridge of the Shoppes' roof (about 30 m up) from the north, bombs walking south, seen from the west across the terraces
  const ridgeAim: Vec3 = [-122, 30, -105];
  const f2 = planStrike('airstrike', [{ aim: ridgeAim, hitAt: 45, from: [-122, 72, -150] }],
    { eye: [-178, 52, -92], target: [-122, 31, -90] }, { eye: [-174, 51, -88], target: [-122, 31, -88] }, quickFrames, [blastWithin(130, 3)]);
  const t3 = mbsTower(3);
  const f3 = planStrike('meteor', [{ aim: off(t3, 0, 34, 0), hitAt: 45 }, { aim: off(t3, 6, 52, -8), hitAt: 65 }],
    { eye: [120, 50, -150], target: off(t3, 10, 42, -8) }, { eye: [114, 52, -144], target: off(t3, 10, 44, -8) }, quickFrames, [blastWithin(110, 2)]);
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
    w('S7a', 'pov', 2.2, 'Rocket, logo wall', s7a.camera, s7a.actions, s7a.checks),
    w('S7b', 'pov', 2.2, 'Satchels, ArtScience stem', s7b.camera, s7b.actions, s7b.checks),
    w('S7c', 'drone', 2.2, 'Air strike, NS Square wall', s7c.camera, s7c.actions, s7c.checks),
    w('S7d', 'pov', 2.2, 'Cannon, The Sail', s7d.camera, s7d.actions, s7d.checks),
    w('S7e', 'drone', 2.2, 'Meteors, The Sail', s7e.camera, s7e.actions, s7e.checks),
    w('S7f-1', 'drone', 1.5, 'Quick hit: meteors, SkyPark deck', f1.camera, f1.actions, f1.checks),
    w('S7f-2', 'drone', 1.5, 'Quick hit: air strike, Shoppes ridge', f2.camera, f2.actions, f2.checks),
    w('S7f-3', 'pov', 1.5, 'Quick hit: meteors, Tower 3', f3.camera, f3.actions, f3.checks),
    w('S8', 'drone', 8, 'IR2 falls', s8, [...ctx.ir2.map((s): Timed<ShotAction>['actions'][number] => ({ at: -60, do: { kind: 'place', p: s.p, n: s.n } })), detonate(45)], [{ kind: 'drop', what: 'ir2-crown', min: 50 }]),
    w('S9', 'drone', 4, 'Postcard, after (S4 camera path)', s4, [], [{ kind: 'settled' }], { start: s9Start, startsWhenSettled: { minStart: s9Start } }),
  ];
}

/** Every window of a session. `ctx` is needed for M only. */
export function resolveWindows(session: SessionId, ctx?: RunContext): ShotWindow[] {
  if (session === 'D') return windowsD();
  if (session === 'N') return windowsN();
  if (session === 'C') return windowsC();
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
