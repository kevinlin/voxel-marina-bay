import * as THREE from 'three';
import { LEVELS } from '../config';
import { project } from '../geo/project';
import { IR2 } from '../landmarks/ir2';
import { mbs } from '../landmarks/mbs';
import type { CarveShape, Footprint, MarinaTestHook, Tower, ToolId, Vec2, Vec3 } from '../types';
import { M, MATERIALS } from '../voxel/materials';
import type { SparseGrid } from '../voxel/grid';
import type { Activator } from './activation';
import { raycastGrid, raycastWorld, type Aabb, type BackdropIndex, type VoxelHit, type WorldHit } from './raycast';

/**
 * The slice of the sim client the tools need. `SimClient` (src/sim/client.ts) satisfies it structurally.
 * One detonation is ONE carve call with every charge as a shape: the worker runs one collapse analysis per batch.
 */
export interface ToolSim {
  mirror: SparseGrid;
  carve(shapes: CarveShape[], cause: 'rocket' | 'charge'): Promise<unknown>;
}

export const ROCKET = {
  speed: 120, // m/s
  radius: 2.5, // m, blast sphere
  range: 2500, // m, a rocket that flies this far without hitting anything is discarded
  inset: 0.5, // the blast is centred this far inside the surface it hit
} as const;
/**
 * A cutting charge cuts a slot right through the member it is stuck to: `width` across the face, `height` up the face,
 * and a depth worked out from the grid when it is placed (see throughDepth), never more than `maxDepth`.
 */
export interface ChargeSize { width: number; height: number; maxDepth: number }
export const CHARGE: Readonly<ChargeSize> = { width: 5, height: 1.5, maxDepth: 15 };
export const MAX_CHARGES = 24;
/** How far the crosshair reaches when sticking a charge on a surface. */
export const PLACE_REACH = 80;

/** The new tools' numbers (docs/specs/plan_textures-weapons-help.md, "Tool semantics (T6)"). Metres and seconds. */
export const SATCHEL = {
  speed: 25, // m/s, thrown with gravity
  fuse: 3.5, // s, starts when it lands
  radius: 6, // blast sphere
} as const;
export const AIRSTRIKE = {
  delay: 2, // s from the mark to the first hit
  bombs: 3,
  spacing: 15, // m between bombs, horizontally, away from the player
  interval: 0.4, // s between hits; also how long a bomb takes to fall, so a release comes this long before its hit
  radius: 8,
  dropHeight: 150, // m above the target a bomb is released
} as const;
export const CANNON = {
  radius: 1.2, // spheres along the shot
  step: 1, // m between spheres
  budget: 600, // spent as MATERIALS[m].strength per solid voxel crossed
  range: 2500,
} as const;
export const METEOR = {
  height: 400, // m above the mark it starts
  fall: 3, // s from the mark to the hit
  radius: 12,
  boreDepth: 20, // m of shaft straight down from the mark
  boreRadius: 3,
} as const;

const GRAVITY = 9.81;
/** A cannon shot ends once it has been in air this long (a hollow member has gaps; another building is another shot). */
const CANNON_GAP = 12;
const SATCHEL_MAX_AGE = 30; // s in flight before a satchel that found nothing is dropped
const EPS = 1e-9;

export interface ExplosionEvent {
  kind: ToolId;
  p: Vec3;
  n: Vec3;
  backdrop: boolean;
  /** Visual size in metres. */
  radius: number;
}

export interface Charge { p: Vec3; n: Vec3; /** slot depth, fixed when the charge was placed */ depth: number }

export interface RocketResult {
  backdrop: boolean;
  p: Vec3;
  n: Vec3;
  /** Settles after activation and damage, or with null if the hit is cancelled or passes through. */
  carved: Promise<unknown>;
}

/** A tower row's local frame: world = origin + rotY-rotated local (VoxelWriter / three.js rotation.y convention). */
export interface Frame { origin: Vec2; rotY: number }

/** What a new tool just did, for sounds and effects. Rocket and cutting charge do not emit these. */
export interface ToolEvent {
  /** throw: a satchel leaves the hand. mark: a strike or meteor is called in. release: a bomb or the meteor starts falling. fire: the cannon shoots. */
  kind: 'throw' | 'mark' | 'release' | 'fire';
  tool: ToolId;
  p: Vec3;
}

export interface ToolsOptions {
  sim: ToolSim;
  /** Backdrop collision before activation. May be supplied lazily once the landmark boxes are ready. */
  backdrop?: BackdropIndex | null;
  activator?: Pick<Activator, 'bounds' | 'ensure'>;
  track?<T>(work: Promise<T>): Promise<T>;
  /** Tower footprints in world metres (see mbsTowerFootprints). Needed only for legRing. */
  towers?: Partial<Record<Tower, Vec2[]>>;
  /** Frame the towers were generated in. Default: the MBS placement. */
  frame?: Frame;
  /** Slot size of one cutting charge (metres). Default CHARGE. */
  charge?: Readonly<ChargeSize>;
  /** Visible rockets and charges are added here when given. */
  scene?: THREE.Object3D;
  onExplosion?(e: ExplosionEvent): void;
  onToolEvent?(e: ToolEvent): void;
  /** A carve request failed (worker error). Default: console.error. */
  onError?(err: unknown): void;
}

// ---- ring around a tower leg ---------------------------------------------------------------------------------------

export interface RingPoint { p: Vec3; n: Vec3 }

let mbsFrameCache: Frame | undefined;
function mbsFrame(): Frame {
  if (!mbsFrameCache) {
    const [x, z] = project(mbs.placement.lat, mbs.placement.lon);
    mbsFrameCache = { origin: [x, z], rotY: mbs.placement.rotY };
  }
  return mbsFrameCache;
}

const toLocal = (f: Frame, x: number, z: number): Vec2 => {
  const dx = x - f.origin[0], dz = z - f.origin[1], c = Math.cos(f.rotY), s = Math.sin(f.rotY);
  return [dx * c - dz * s, dx * s + dz * c];
};
const toWorld = (f: Frame, lx: number, lz: number): Vec2 => {
  const c = Math.cos(f.rotY), s = Math.sin(f.rotY);
  return [lx * c + lz * s + f.origin[0], -lx * s + lz * c + f.origin[1]];
};

const RING_HEIGHT = 3; // m above the tower's anchors
const MIN_LEG_VOXELS = 40; // anchor voxels (10 m^2 at 0.5 m)
const OPEN_STEPS = 2; // anchor pieces thinner than ~2 m (podium walls and columns) are not legs
const MARGIN = 2; // rays start this far outside the leg's rectangle
const CORNER_CLEARANCE = 0.75; // m of perimeter between a charge site and a leg corner
const SKIN = 0.3; // the leg's surface may sit this far outside its anchor rectangle (staircase of a rotated edge)

type Mask = Uint8Array;

/** Morphological opening of a 4-connected mask on an nx x nz raster: erode, then grow back inside the original. */
function open(mask: Mask, nx: number, nz: number, steps: number): Mask {
  const at = (m: Mask, x: number, z: number) => (x >= 0 && z >= 0 && x < nx && z < nz ? m[z * nx + x] : 0);
  let cur = mask;
  for (let i = 0; i < steps; i++) {
    const next = new Uint8Array(cur.length);
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      if (cur[z * nx + x] && at(cur, x - 1, z) && at(cur, x + 1, z) && at(cur, x, z - 1) && at(cur, x, z + 1)) next[z * nx + x] = 1;
    }
    cur = next;
  }
  for (let i = 0; i < steps; i++) {
    const next = new Uint8Array(cur.length);
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      if (mask[z * nx + x] && (cur[z * nx + x] || at(cur, x - 1, z) || at(cur, x + 1, z) || at(cur, x, z - 1) || at(cur, x, z + 1))) next[z * nx + x] = 1;
    }
    cur = next;
  }
  return cur;
}

/**
 * Finds a tower leg from the grid. Each leg stands on a solid rectangle of Anchor voxels (podium walls and columns are
 * thin lines and are removed by an opening), so the two biggest anchor pieces inside the footprint's bounding box (in
 * the tower row's local frame) are the legs; west is the one with the smaller local x. The ring height is 3 m above the
 * anchor tops.
 */
function findLeg(grid: SparseGrid, footprint: Vec2[], leg: 'west' | 'east', frame: Frame) {
  const s = grid.voxelSize, [ox, oy, oz] = grid.origin;
  const loc = footprint.map(([x, z]) => toLocal(frame, x, z));
  let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
  for (const [x, z] of loc) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); bz0 = Math.min(bz0, z); bz1 = Math.max(bz1, z); }
  let wx0 = Infinity, wx1 = -Infinity, wz0 = Infinity, wz1 = -Infinity;
  for (const lx of [bx0, bx1]) for (const lz of [bz0, bz1]) {
    const [x, z] = toWorld(frame, lx, lz);
    wx0 = Math.min(wx0, x); wx1 = Math.max(wx1, x); wz0 = Math.min(wz0, z); wz1 = Math.max(wz1, z);
  }
  const ix0 = Math.max(0, Math.floor((wx0 - ox) / s)), ix1 = Math.min(grid.dims[0] - 1, Math.floor((wx1 - ox) / s));
  const iz0 = Math.max(0, Math.floor((wz0 - oz) / s)), iz1 = Math.min(grid.dims[2] - 1, Math.floor((wz1 - oz) / s));
  const nx = ix1 - ix0 + 1, nz = iz1 - iz0 + 1;
  if (nx <= 0 || nz <= 0) return null;

  const inBox = new Uint8Array(nx * nz);
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    const [lx, lz] = toLocal(frame, ox + (ix + 0.5) * s, oz + (iz + 0.5) * s);
    if (lx >= bx0 && lx <= bx1 && lz >= bz0 && lz <= bz1) inBox[(iz - iz0) * nx + (ix - ix0)] = 1;
  }

  // top of the anchor layer under the tower: the highest Anchor voxel near ground level inside the box
  const yLo = Math.max(0, Math.floor((LEVELS.bayFloor - oy) / s)), yHi = Math.min(grid.dims[1] - 1, Math.floor((LEVELS.land + 4 - oy) / s));
  let topRow = -1;
  for (let k = 0; k < inBox.length; k++) {
    if (!inBox[k]) continue;
    const ix = ix0 + (k % nx), iz = iz0 + Math.floor(k / nx);
    for (let iy = yHi; iy >= yLo && iy > topRow; iy--) if (grid.get(ix, iy, iz) === M.Anchor) { topRow = iy; break; }
  }
  if (topRow < 0) return null;
  const anchorTop = oy + (topRow + 1) * s;
  const iy = Math.floor((anchorTop + RING_HEIGHT - oy) / s);
  const yc = oy + (iy + 0.5) * s;

  const anchors = new Uint8Array(nx * nz);
  for (let k = 0; k < anchors.length; k++) {
    if (inBox[k] && grid.get(ix0 + (k % nx), topRow, iz0 + Math.floor(k / nx)) === M.Anchor) anchors[k] = 1;
  }
  const opened = open(anchors, nx, nz, OPEN_STEPS);

  // 8-connected pieces of the opened anchor layer, with their local-frame rectangles
  const seen = new Uint8Array(nx * nz);
  const pieces: { n: number; x0: number; x1: number; z0: number; z1: number; cx: number }[] = [];
  const stack: number[] = [];
  for (let k0 = 0; k0 < opened.length; k0++) {
    if (!opened[k0] || seen[k0]) continue;
    const piece = { n: 0, x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity, cx: 0 };
    seen[k0] = 1;
    stack.push(k0);
    while (stack.length) {
      const c = stack.pop()!;
      const cx = c % nx, cz = Math.floor(c / nx);
      const [lx, lz] = toLocal(frame, ox + (ix0 + cx + 0.5) * s, oz + (iz0 + cz + 0.5) * s);
      piece.n++; piece.cx += lx;
      piece.x0 = Math.min(piece.x0, lx); piece.x1 = Math.max(piece.x1, lx); piece.z0 = Math.min(piece.z0, lz); piece.z1 = Math.max(piece.z1, lz);
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const ax = cx + dx, az = cz + dz;
        if (ax < 0 || az < 0 || ax >= nx || az >= nz) continue;
        const a = az * nx + ax;
        if (opened[a] && !seen[a]) { seen[a] = 1; stack.push(a); }
      }
    }
    piece.cx /= piece.n;
    if (piece.n >= MIN_LEG_VOXELS) pieces.push(piece);
  }
  pieces.sort((a, b) => b.n - a.n);
  const two = pieces.slice(0, 2).sort((a, b) => a.cx - b.cx);
  if (two.length === 0) return null;
  const picked = leg === 'west' ? two[0] : two[two.length - 1];
  if (two.length === 1 && (two[0].cx < (bx0 + bx1) / 2) !== (leg === 'west')) return null;
  // voxel centres sit up to ~0.35 m inside the true edge of a rotated rectangle
  const h = s * 0.5;
  const pick = { x0: picked.x0 - h, x1: picked.x1 + h, z0: picked.z0 - h, z1: picked.z1 + h };

  const solidAt = (lx: number, lz: number): boolean => {
    if (lx < pick.x0 - SKIN || lx > pick.x1 + SKIN || lz < pick.z0 - SKIN || lz > pick.z1 + SKIN) return false;
    const [x, z] = toWorld(frame, lx, lz);
    return grid.get(Math.floor((x - ox) / s), iy, Math.floor((z - oz) / s)) !== 0;
  };
  return { box: pick, y: yc, solidAt };
}

interface Perimeter {
  length: number;
  at(distance: number): { lx: number; lz: number; nx: number; nz: number };
}

/** March in along the outline normal. Retry beside a ray that slips past a voxel staircase. */
function ringSite(frame: Frame, perimeter: Perimeter, y: number, solidAt: (lx: number, lz: number) => boolean, u0: number): RingPoint | null {
  const P = perimeter.length;
  for (const nudge of [0, 0.25, -0.25, 0.5, -0.5, 1, -1]) {
    const u = (((u0 + nudge) % P) + P) % P;
    const { lx, lz, nx, nz } = perimeter.at(u);
    // march in from outside along -n until the leg's own voxels, then bisect onto the surface
    const reach = MARGIN + 2.5; // rect edges can be ~1 m off when thin podium walls touch the leg
    let prev = 0, hit = -1;
    for (let t = 0; t <= reach; t += 0.05) {
      if (solidAt(lx + nx * (MARGIN - t), lz + nz * (MARGIN - t))) { hit = t; break; }
      prev = t;
    }
    if (hit < 0) continue;
    let lo = prev, hi = hit;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (solidAt(lx + nx * (MARGIN - mid), lz + nz * (MARGIN - mid))) hi = mid; else lo = mid;
    }
    const [wx, wz] = toWorld(frame, lx + nx * (MARGIN - hi), lz + nz * (MARGIN - hi));
    const c = Math.cos(frame.rotY), s = Math.sin(frame.rotY);
    return { p: [wx, y, wz], n: [nx * c + nz * s + 0, 0, -nx * s + nz * c + 0] };
  }
  return null;
}

/** A site that landed on podium stone, paving or ground (a plinth touching the leg), not on the leg's own skin. */
function onPlinth(grid: SparseGrid, { p, n }: RingPoint): boolean {
  const m = grid.get(...grid.toVoxel([p[0] - n[0] * 0.1, p[1], p[2] - n[2] * 0.1]));
  return m === M.Stone || m === M.Paving || m === M.Soil || m === M.Anchor;
}

const MIN_DEPTH = 1; // a charge stuck on nothing solid still cuts a token slot
const FAR_SKIN = 0.25; // the slot runs this far past the member's far face so the far skin is cut clean
const GAP = 12; // an air gap this long ends the member: a hollow leg has up to ~11 m of void between its skins

/**
 * How deep a slot at surface point `p` (outward normal `n`) must be to go right through the member: march inward along
 * -n at the charge's height until the solid has been passed and air has run for GAP metres (or maxDepth), then stop at the
 * far face. Hollow members count as one piece. Three rays across the slot's width are taken and the deepest wins, so a
 * ragged far side is still cut through. The slot starts at the surface and runs inward, like `slot()` in collapse.ts.
 */
export function throughDepth(grid: SparseGrid, p: Vec3, n: Vec3, width: number, maxDepth: number): number {
  const len = Math.hypot(n[0], n[1], n[2]);
  const nx = n[0] / len, ny = n[1] / len, nz = n[2] / len;
  const h = Math.hypot(nx, nz);
  const ux = h === 0 ? 1 : nz / h, uz = h === 0 ? 0 : -nx / h; // along the face, as in slot()
  const STEP = 0.1;
  let deepest = 0;
  for (const a of [-width / 3, 0, width / 3]) {
    let lastSolid = -1, air = 0;
    for (let t = STEP; t <= maxDepth; t += STEP) {
      const m = grid.get(...grid.toVoxel([p[0] + ux * a - nx * t, p[1] - ny * t, p[2] + uz * a - nz * t]));
      if (m !== 0) { lastSolid = t; air = 0; }
      else if (lastSolid >= 0 && (air += STEP) > GAP) break;
    }
    if (lastSolid >= 0) deepest = Math.max(deepest, lastSolid + FAR_SKIN);
  }
  return Math.min(maxDepth, Math.max(MIN_DEPTH, deepest));
}

/**
 * Adds to `seen` the voxels in the layer just above a charge's slot (its footprint, through the member) and returns the
 * strength they carry. Those are the ones the slot leaves hanging: the collapse check looks at that layer only.
 */
function addLostAbove(grid: SparseGrid, site: RingPoint, charge: Readonly<ChargeSize>, seen: Set<string>): number {
  const { p, n } = site;
  const ux = n[2], uz = -n[0]; // horizontal, along the face
  const depth = throughDepth(grid, p, n, charge.width, charge.maxDepth);
  const y = p[1] + charge.height / 2 + grid.voxelSize / 2;
  let sum = 0;
  for (let a = -charge.width / 2 + 0.25; a < charge.width / 2; a += 0.25) {
    for (let d = 0.25; d < depth; d += 0.25) {
      const v = grid.toVoxel([p[0] + ux * a - n[0] * d, y, p[2] + uz * a - n[2] * d]);
      const key = v.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      const m = grid.get(...v);
      if (m > M.Anchor) sum += MATERIALS[m].strength;
    }
  }
  return sum;
}

/**
 * `count` evenly spaced charge sites around one tower leg at 3 m above its anchors: surface points with outward
 * horizontal normals (the leg's own face directions in the tower row's frame, not the voxel staircase). The ring is
 * evenly spaced along the leg's perimeter; its phase is the one whose through-cut slots remove the most load-bearing material
 * (columns and core walls rather than glass skin and air), so that a short ring does as much structural damage as it
 * can. Throws when the leg cannot be found in the grid.
 */
export function legRing(grid: SparseGrid, footprint: Vec2[], leg: 'west' | 'east', count: number, frame: Frame = mbsFrame(), charge: Readonly<ChargeSize> = CHARGE): RingPoint[] {
  const found = findLeg(grid, footprint, leg, frame);
  if (!found) throw new Error(`no ${leg} leg found in the grid inside this footprint`);
  const { box: { x0, x1, z0, z1 }, y, solidAt } = found;
  const W = x1 - x0, L = z1 - z0, P = 2 * (W + L);
  const perimeter: Perimeter = {
    length: P,
    at(u) {
      if (u < W) return { lx: x0 + u, lz: z0, nx: 0, nz: -1 };
      if (u < W + L) return { lx: x1, lz: z0 + (u - W), nx: 1, nz: 0 };
      if (u < 2 * W + L) return { lx: x1 - (u - W - L), lz: z1, nx: 0, nz: 1 };
      return { lx: x0, lz: z1 - (u - 2 * W - L), nx: -1, nz: 0 };
    },
  };
  const corners = [0, W, W + L, 2 * W + L];
  const clearance = (u: number) => Math.min(...corners.map((c) => { const d = Math.abs(u - c) % P; return Math.min(d, P - d); }));
  const best = bestRing(grid, perimeter, frame, y, solidAt, count, charge, (sites, pts) =>
    Math.min(...sites.map(clearance)) < CORNER_CLEARANCE || pts.some((r) => onPlinth(grid, r)));
  if (!best) throw new Error(`could not reach the ${leg} leg's surface from outside`);
  return best;
}

/** Evenly spaced sites on a world-space polygon, starting above the base on the first elevated floor. */
export function outlineRing(grid: SparseGrid, outline: Vec2[], count: number, charge: Readonly<ChargeSize> = CHARGE): RingPoint[] {
  if (count === 0) return [];
  let area = 0, length = 0;
  const edges = outline.flatMap(([x, z], i) => {
    const [bx, bz] = outline[(i + 1) % outline.length];
    area += x * bz - bx * z;
    const dx = bx - x, dz = bz - z, span = Math.hypot(dx, dz);
    if (!span) return [];
    const start = length;
    length += span;
    return [{ x, z, dx: dx / span, dz: dz / span, start, end: length }];
  });
  if (!area) throw new Error('charge outline must enclose an area');
  const winding = Math.sign(area);
  const perimeter: Perimeter = {
    length,
    at(u) {
      const { x, z, dx, dz, start } = edges.find(({ end }) => u < end)!;
      return { lx: x + dx * (u - start), lz: z + dz * (u - start), nx: winding * dz, nz: -winding * dx };
    },
  };
  const y = LEVELS.land + 4 + grid.voxelSize / 2;
  const solidAt = (x: number, z: number) => grid.get(...grid.toVoxel([x, y, z])) > M.Anchor;
  const best = bestRing(grid, perimeter, { origin: [0, 0], rotY: 0 }, y, solidAt, count, charge);
  if (!best) throw new Error('could not reach the outline surface from outside');
  return best;
}

function bestRing(
  grid: SparseGrid, perimeter: Perimeter, frame: Frame, y: number, solidAt: (x: number, z: number) => boolean,
  count: number, charge: Readonly<ChargeSize>, penalize?: (sites: number[], points: RingPoint[]) => boolean,
): RingPoint[] | null {
  const spacing = perimeter.length / count;
  const phases = 24;
  let best: RingPoint[] | null = null, bestScore = -Infinity;
  for (let i = 0; i < phases; i++) {
    const phase = (i / phases) * spacing;
    const sites = Array.from({ length: count }, (_, k) => phase + k * spacing);
    const ring = sites.map((u) => ringSite(frame, perimeter, y, solidAt, u));
    if (ring.some((r) => r === null)) continue;
    const pts = ring as RingPoint[];
    const seen = new Set<string>();
    const score = pts.reduce((a, r) => a + addLostAbove(grid, r, charge, seen), 0) - (penalize?.(sites, pts) ? 1e9 : 0);
    if (score > bestScore) { best = pts; bestScore = score; }
  }
  return best;
}

/** Picks the three MBS tower outlines out of the OSM footprints. */
export function mbsTowerFootprints(footprints: Footprint[]): Record<Tower, Vec2[]> {
  const out: Partial<Record<Tower, Vec2[]>> = {};
  for (const f of footprints) {
    const m = /^Marina Bay Sands Tower ([123])$/.exec(f.name ?? '');
    if (m) out[`T${m[1]}` as Tower] = f.outer;
  }
  for (const t of ['T1', 'T2', 'T3'] as const) if (!out[t]) throw new Error(`no footprint for MBS ${t}`);
  return out as Record<Tower, Vec2[]>;
}

// ---- cannon ----------------------------------------------------------------------------------------------------------

/**
 * Spheres (r CANNON.radius, every CANNON.step metres) along a cannon shot from `from` along `dir`. The shot starts at the
 * first solid voxel and spends `budget` as `strength` per voxel crossed (the step is a few voxels long, so each sample
 * pays for the ones it stands for). It ends inside the voxel that spends the last of it, or, once it is out in air,
 * one sphere past the far face (so the far skin is cut clean) and then after CANNON_GAP metres of air.
 */
export function cannonPath(grid: SparseGrid, from: Vec3, dir: Vec3, budget: number, range: number = CANNON.range): CarveShape[] {
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!(len > 0) || !from.every(Number.isFinite)) return [];
  const d: Vec3 = [dir[0] / len, dir[1] / len, dir[2] / len];
  const first = raycastGrid(grid, from, d, range);
  if (!first) return [];
  const perSample = CANNON.step / grid.voxelSize;
  const shapes: CarveShape[] = [];
  let left = budget, air = 0, wasSolid = false;
  for (let t = first.distance + 1e-3; t <= range; t += CANNON.step) {
    const c: Vec3 = [from[0] + d[0] * t, from[1] + d[1] * t, from[2] + d[2] * t];
    const m = grid.get(...grid.toVoxel(c));
    if (m !== 0) {
      shapes.push({ kind: 'sphere', c, r: CANNON.radius });
      left -= MATERIALS[m].strength * perSample;
      air = 0;
      wasSolid = true;
      if (left <= 0) break;
    } else {
      if (wasSolid) { shapes.push({ kind: 'sphere', c, r: CANNON.radius }); wasSolid = false; }
      air += CANNON.step;
      if (air > CANNON_GAP) break;
    }
  }
  return shapes;
}

// ---- the tools -----------------------------------------------------------------------------------------------------

type LastHit = NonNullable<ReturnType<MarinaTestHook['lastHit']>>;
type Surface = Pick<VoxelHit, 'point' | 'normal'>;
interface Shot { from: Vec3; dir: Vec3; range: number }

const RAY_NUDGE = 1e-6;
const along = (from: Vec3, unit: Vec3, distance: number): Vec3 => [
  from[0] + unit[0] * distance, from[1] + unit[1] * distance, from[2] + unit[2] * distance,
];

/** The interval of a ray inside an item's bounds, before taking the weapon's range into account. */
function rayBox(from: Vec3, unit: Vec3, { min, max }: Aabb) {
  let entry = 0, exit = Infinity, entryAxis = -1;
  for (let axis = 0; axis < 3; axis++) {
    if (unit[axis] === 0) {
      if (from[axis] < min[axis] || from[axis] >= max[axis]) return null;
      continue;
    }
    const a = (min[axis] - from[axis]) / unit[axis], b = (max[axis] - from[axis]) / unit[axis];
    const near = Math.min(a, b);
    if (near >= entry) { entry = near; entryAxis = axis; }
    exit = Math.min(exit, Math.max(a, b));
    if (entry >= exit) return null;
  }
  return { entry, exit, entryAxis };
}

interface Rocket { pos: Vec3; dir: Vec3; travelled: number; mesh?: THREE.Object3D }
/** `landing` waits for activation, `hit` marks where the satchel stuck and started its fuse. */
interface Satchel { pos: Vec3; vel: Vec3; age: number; landing: boolean; hit?: LastHit; n: Vec3; fuseAt: number; mesh?: THREE.Object3D }
/** Something that happens when the tools' clock reaches `at` (sim seconds, advanced only by update()). */
interface Timed { at: number; run(): void }
/** A bomb or meteor falling for show, from `a` at `t0` to `b` at `t1`. */
interface Fall { mesh: THREE.Object3D; a: Vec3; b: Vec3; t0: number; t1: number }

const rocketGeo = new THREE.CylinderGeometry(0.08, 0.1, 0.9, 8).rotateX(Math.PI / 2);
const rocketMat = new THREE.MeshBasicMaterial({ color: 0xffb347 });
const chargeGeo = new THREE.BoxGeometry(0.5, 0.35, 0.14);
const chargeMat = new THREE.MeshBasicMaterial({ color: 0xd8342c });
const satchelGeo = new THREE.BoxGeometry(0.4, 0.3, 0.3);
const satchelMat = new THREE.MeshBasicMaterial({ color: 0x4f6b3a });
const bombGeo = new THREE.CylinderGeometry(0.25, 0.25, 1.4, 8);
const bombMat = new THREE.MeshBasicMaterial({ color: 0x2b2f36 });
const meteorGeo = new THREE.IcosahedronGeometry(3, 1);
const meteorMat = new THREE.MeshBasicMaterial({ color: 0xff6a2a });

export class Tools {
  private readonly sim: ToolSim;
  private readonly opts: ToolsOptions;
  private placed: (Charge & { mesh?: THREE.Object3D })[] = [];
  private rockets: Rocket[] = [];
  private satchels: Satchel[] = [];
  private timed: Timed[] = [];
  private falls: Fall[] = [];
  private clock = 0;
  private blasts = 0;
  private last: LastHit | null = null;

  constructor(opts: ToolsOptions) {
    this.opts = opts;
    this.sim = opts.sim;
  }

  charges(): readonly Charge[] { return this.placed; }
  rocketsInFlight(): number { return this.rockets.length; }
  explosions(): number { return this.blasts; }
  lastHit(): LastHit | null { return this.last; }
  /** Satchels in the air or stuck, and those stuck (their fuse is running). */
  satchelsLive(): number { return this.satchels.length; }
  satchelsLanded(): number { return this.satchels.filter((s) => s.hit).length; }

  /** Sticks a charge at p along outward normal n; its slot depth is computed from the grid now. False when 24 are already live or the arguments are not finite. */
  placeCharge(p: Vec3, n: Vec3): boolean {
    if (this.placed.length >= MAX_CHARGES) return false;
    if (![...p, ...n].every(Number.isFinite) || Math.hypot(n[0], n[1], n[2]) === 0) return false;
    const size = this.opts.charge ?? CHARGE;
    const charge: Charge & { mesh?: THREE.Object3D } = { p: [p[0], p[1], p[2]], n: [n[0], n[1], n[2]], depth: throughDepth(this.sim.mirror, p, n, size.width, size.maxDepth) };
    if (this.opts.scene) {
      const mesh = new THREE.Mesh(chargeGeo, chargeMat);
      const nv = new THREE.Vector3(n[0], n[1], n[2]).normalize();
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nv);
      mesh.position.set(p[0] + nv.x * 0.07, p[1] + nv.y * 0.07, p[2] + nv.z * 0.07);
      this.opts.scene.add(mesh);
      charge.mesh = mesh;
    }
    this.placed.push(charge);
    return true;
  }

  /**
   * G: fires every live charge as one slot batch (cause 'charge'), then every live satchel as one sphere batch (cause
   * 'rocket'). Resolves to the first carve's result, or null when there was nothing to fire or the requests failed
   * (reported through onError).
   */
  detonate(): Promise<unknown> {
    const charges = this.detonateCharges();
    const satchels = this.fireSatchels(this.satchels.splice(0));
    return Promise.all([charges, satchels]).then(([a, b]) => a ?? b);
  }

  private detonateCharges(): Promise<unknown> {
    if (this.placed.length === 0) return Promise.resolve(null);
    const fired = this.placed;
    this.placed = [];
    const size = this.opts.charge ?? CHARGE;
    const shapes: CarveShape[] = fired.map((c) => ({ kind: 'slot', c: c.p, normal: c.n, width: size.width, depth: c.depth, height: size.height }));
    for (const c of fired) {
      c.mesh?.removeFromParent();
      this.blasts++;
      this.opts.onExplosion?.({ kind: 'charge', p: c.p, n: c.n, backdrop: false, radius: size.width / 2 });
    }
    return this.carve(shapes, 'charge');
  }

  /** Instant rocket (used by the test hook): casts the ray now and explodes where it hits. Null on a miss. */
  fireRocket(from: Vec3, dir: Vec3): RocketResult | null {
    const hit = this.mark(from, dir);
    return hit ? this.explodeRocket(hit, { from, dir, range: ROCKET.range }) : null;
  }

  /** A visible projectile at 120 m/s; it explodes on the first hit found by update(). */
  launchRocket(from: Vec3, dir: Vec3): void {
    const len = Math.hypot(dir[0], dir[1], dir[2]);
    if (!(len > 0) || !from.every(Number.isFinite)) return;
    const rocket: Rocket = { pos: [from[0], from[1], from[2]], dir: [dir[0] / len, dir[1] / len, dir[2] / len], travelled: 0 };
    if (this.opts.scene) {
      rocket.mesh = new THREE.Mesh(rocketGeo, rocketMat);
      rocket.mesh.position.set(...rocket.pos);
      rocket.mesh.lookAt(rocket.pos[0] + rocket.dir[0], rocket.pos[1] + rocket.dir[1], rocket.pos[2] + rocket.dir[2]);
      this.opts.scene.add(rocket.mesh);
    }
    this.rockets.push(rocket);
  }

  /** Advances projectiles. Each frame's flight segment is ray-cast, so a rocket cannot skip through a thin wall. */
  update(dt: number): void {
    this.clock += dt;
    this.updateRockets(dt);
    this.updateSatchels(dt);
    this.runTimed();
    this.updateFalls();
  }

  private updateRockets(dt: number): void {
    const keep: Rocket[] = [];
    for (const r of this.rockets) {
      const range = ROCKET.range - r.travelled;
      const seg = Math.min(ROCKET.speed * dt, range);
      const hit = raycastWorld(this.sim.mirror, this.opts.backdrop ?? null, r.pos, r.dir, seg);
      if (hit) {
        r.mesh?.removeFromParent();
        this.explodeRocket(hit, { from: r.pos, dir: r.dir, range });
        continue;
      }
      r.pos = [r.pos[0] + r.dir[0] * seg, r.pos[1] + r.dir[1] * seg, r.pos[2] + r.dir[2] * seg];
      r.travelled += seg;
      if (r.travelled >= ROCKET.range) { r.mesh?.removeFromParent(); continue; }
      r.mesh?.position.set(...r.pos);
      keep.push(r);
    }
    this.rockets = keep;
  }

  /**
   * Left click with `tool`. False when nothing happened: no surface under the crosshair for a charge, nothing in range
   * for a mark or a shot (sky), or arguments that are not a finite point and a direction. An aimed charge on
   * the backdrop resolves once its placement can be checked on the activated voxels.
   */
  use(tool: ToolId, from: Vec3, dir: Vec3): boolean | Promise<boolean> {
    if (tool === 'rocket') {
      this.launchRocket(from, dir);
      return true;
    }
    if (tool !== 'charge') {
      if (!from.every(Number.isFinite) || !dir.every(Number.isFinite) || Math.hypot(dir[0], dir[1], dir[2]) === 0) return false;
      switch (tool) {
        case 'satchel': return this.throwSatchel(from, dir);
        case 'airstrike': return this.callAirstrike(from, dir);
        case 'cannon': return this.fireCannon(from, dir);
        case 'meteor': return this.callMeteor(from, dir);
      }
    }
    const hit = raycastWorld(this.sim.mirror, this.opts.backdrop ?? null, from, dir, PLACE_REACH);
    if (!hit) return false;
    const place = ({ point, normal }: Surface) => this.placeCharge(point, normal);
    const placed = this.onSurface(hit, { from, dir, range: PLACE_REACH }, this.recordHit(hit), place, false);
    return placed instanceof Promise ? placed.then((accepted) => accepted ?? false) : placed ?? false;
  }

  legRing(tower: Tower, leg: 'west' | 'east', count: number): RingPoint[] {
    const footprint = this.opts.towers?.[tower];
    if (!footprint) throw new Error(`legRing: no footprint configured for ${tower}`);
    try {
      return legRing(this.sim.mirror, footprint, leg, count, this.opts.frame, this.opts.charge);
    } catch (e) {
      throw new Error(`legRing(${tower}, ${leg}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** `count` charge sites round the IR2 tower's base: on its outline, 4 m above land, with outward normals. */
  ir2Ring(count: number): RingPoint[] {
    try {
      return outlineRing(this.sim.mirror, IR2.towerOutline, count, this.opts.charge);
    } catch (e) {
      throw new Error(`ir2Ring(${count}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Clears charges and rockets in flight (the R key). Counters and lastHit are kept. */
  reset(): void {
    for (const c of this.placed) c.mesh?.removeFromParent();
    for (const r of this.rockets) r.mesh?.removeFromParent();
    for (const s of this.satchels) s.mesh?.removeFromParent();
    for (const f of this.falls) f.mesh.removeFromParent();
    this.placed = [];
    this.rockets = [];
    this.satchels = [];
    this.timed = [];
    this.falls = [];
  }

  // ---- satchel, air strike, cannon, meteor -----------------------------------------------------------------------

  private emit(kind: ToolEvent['kind'], tool: ToolId, p: Vec3): void {
    this.opts.onToolEvent?.({ kind, tool, p: [p[0], p[1], p[2]] });
  }

  /** The surface under the crosshair, at rocket range, in the zone or the backdrop. Null on the sky. */
  private mark(from: Vec3, dir: Vec3) {
    return raycastWorld(this.sim.mirror, this.opts.backdrop ?? null, from, dir, ROCKET.range);
  }

  private after(delay: number, run: () => void): void {
    this.timed.push({ at: this.clock + delay, run });
  }

  private fall(mesh: THREE.Object3D | undefined, a: Vec3, b: Vec3, seconds: number): void {
    if (!mesh) return;
    mesh.position.set(...a);
    this.opts.scene?.add(mesh);
    this.falls.push({ mesh, a, b, t0: this.clock, t1: this.clock + seconds });
  }

  private runTimed(): void {
    for (;;) {
      let next = -1;
      for (let i = 0; i < this.timed.length; i++) {
        if (this.timed[i].at <= this.clock + EPS && (next < 0 || this.timed[i].at < this.timed[next].at)) next = i;
      }
      if (next < 0) return;
      const [item] = this.timed.splice(next, 1);
      item.run(); // may queue more
    }
  }

  private updateFalls(): void {
    const keep: Fall[] = [];
    for (const f of this.falls) {
      const k = Math.min(1, Math.max(0, (this.clock - f.t0) / (f.t1 - f.t0)));
      if (this.clock + EPS >= f.t1) { f.mesh.removeFromParent(); continue; }
      f.mesh.position.set(f.a[0] + (f.b[0] - f.a[0]) * k, f.a[1] + (f.b[1] - f.a[1]) * k, f.a[2] + (f.b[2] - f.a[2]) * k);
      keep.push(f);
    }
    this.falls = keep;
  }

  private recordHit(hit: WorldHit): LastHit {
    const result: LastHit = { backdrop: hit.backdrop, p: [...hit.point] };
    if (hit.backdrop) result.item = hit.item;
    this.last = result;
    return result;
  }

  /** Runs the action in the activation reply, where any resulting carve takes queue priority. */
  private onSurface<T>(
    hit: WorldHit, shot: Shot, report: LastHit, act: (surface: Surface) => T | Promise<T>, continueOnMiss = true,
  ): T | Promise<T | null> | null {
    if (!hit.backdrop) return act(hit);
    const activator = this.opts.activator;
    if (!activator) return null;
    const { from, dir, range } = shot;
    const length = Math.hypot(...dir);
    const unit = dir.map((d) => d / length) as Vec3;
    const bounds = activator.bounds(hit.item);
    const interval = bounds && rayBox(from, unit, bounds);
    let result: T | Promise<T | null> | null = null;
    const work = activator.ensure([hit.item], () => {
      if (interval) {
        const { entry, exit, entryAxis } = interval;
        // Sample just inside the box and exclude its far face so an adjacent voxel cannot count as this item.
        const start = entry + RAY_NUDGE;
        const end = Math.min(range, exit - RAY_NUDGE);
        const voxel = start <= end ? raycastGrid(this.sim.mirror, along(from, unit, start), unit, end - start) : null;
        if (voxel) {
          if (voxel.distance === 0) {
            voxel.point = along(from, unit, entry);
            if (entryAxis >= 0) {
              voxel.normal = [0, 0, 0];
              voxel.normal[entryAxis] = -Math.sign(unit[entryAxis]);
            }
          }
          report.p = [...voxel.point];
          result = act(voxel);
          return;
        }
      }
      const exit = interval?.exit ?? hit.distance;
      if (!continueOnMiss || exit >= range) return;
      const beyond = { from: along(from, unit, exit), dir: unit, range: range - exit };
      const next = raycastWorld(this.sim.mirror, this.opts.backdrop ?? null, beyond.from, unit, beyond.range);
      if (!next) return;
      report.backdrop = next.backdrop;
      report.p = [...next.point];
      if (next.backdrop) report.item = next.item;
      else delete report.item;
      result = this.onSurface(next, beyond, report, act);
    }).then((status) => status === 'stale' ? null : result).catch((err) => {
      (this.opts.onError ?? console.error)(err);
      return null;
    });
    return this.opts.track?.(work) ?? work;
  }

  private explosion(kind: ToolId, p: Vec3, n: Vec3, backdrop: boolean, radius: number): void {
    this.blasts++;
    this.opts.onExplosion?.({ kind, p, n, backdrop, radius });
  }

  private inset(p: Vec3, n: Vec3): Vec3 {
    return [p[0] - n[0] * ROCKET.inset, p[1] - n[1] * ROCKET.inset, p[2] - n[2] * ROCKET.inset];
  }

  private throwSatchel(from: Vec3, dir: Vec3): boolean {
    const len = Math.hypot(dir[0], dir[1], dir[2]);
    const s: Satchel = {
      pos: [from[0], from[1], from[2]],
      vel: [(dir[0] / len) * SATCHEL.speed, (dir[1] / len) * SATCHEL.speed, (dir[2] / len) * SATCHEL.speed],
      age: 0, landing: false, n: [0, 1, 0], fuseAt: Infinity,
    };
    if (this.opts.scene) {
      s.mesh = new THREE.Mesh(satchelGeo, satchelMat);
      s.mesh.position.set(...s.pos);
      this.opts.scene.add(s.mesh);
    }
    this.satchels.push(s);
    this.emit('throw', 'satchel', from);
    return true;
  }

  private updateSatchels(dt: number): void {
    const keep: Satchel[] = [];
    const due: Satchel[] = [];
    for (const s of this.satchels) {
      if (!s.hit && !s.landing) {
        s.vel[1] -= GRAVITY * dt;
        const seg = Math.hypot(s.vel[0], s.vel[1], s.vel[2]) * dt;
        const hit = seg > 0 ? raycastWorld(this.sim.mirror, this.opts.backdrop ?? null, s.pos, s.vel, seg) : null;
        if (hit) {
          const report = this.recordHit(hit);
          const landing = this.onSurface(hit, { from: s.pos, dir: s.vel, range: Infinity }, report, ({ point, normal }) => {
            if (!this.satchels.includes(s)) return false; // G may have fired it while the activation was pending
            s.hit = report;
            s.pos = [...point];
            s.n = [...normal];
            s.fuseAt = this.clock + SATCHEL.fuse;
            s.mesh?.position.set(...along(s.pos, s.n, 0.1));
            return true;
          }, false);
          if (landing instanceof Promise && !s.hit) {
            s.landing = true;
            void landing.then(() => { s.landing = false; });
          }
        } else {
          s.pos = along(s.pos, s.vel, dt);
          s.age += dt;
          if (s.pos[1] < LEVELS.bayFloor - 5 || s.age > SATCHEL_MAX_AGE) { s.mesh?.removeFromParent(); continue; }
          s.mesh?.position.set(...s.pos);
        }
      }
      if (s.hit && this.clock + EPS >= s.fuseAt) due.push(s);
      else keep.push(s);
    }
    this.satchels = keep;
    for (const s of due) void this.fireSatchels([s]);
  }

  /** One sphere per satchel, one carve batch for the lot. Satchels still in the air blow where they are. */
  private fireSatchels(list: Satchel[]): Promise<unknown> {
    if (list.length === 0) return Promise.resolve(null);
    const shapes: CarveShape[] = [];
    for (const s of list) {
      s.mesh?.removeFromParent();
      const c = s.hit ? this.inset(s.pos, s.n) : s.pos;
      this.last = s.hit ?? { backdrop: false, p: [...s.pos] };
      this.explosion('satchel', s.pos, s.n, this.last.backdrop, SATCHEL.radius);
      shapes.push({ kind: 'sphere', c, r: SATCHEL.radius });
    }
    return this.carve(shapes, 'rocket');
  }

  private callAirstrike(from: Vec3, dir: Vec3): boolean {
    const hit = this.mark(from, dir);
    if (!hit) return false;
    this.emit('mark', 'airstrike', hit.point);
    const base = this.inset(hit.point, hit.normal);
    const h = Math.hypot(dir[0], dir[2]);
    const away: [number, number] = h > 1e-6 ? [dir[0] / h, dir[2] / h] : [0, -1];
    const offset = (p: Vec3, i: number): Vec3 => along(p, [away[0], 0, away[1]], AIRSTRIKE.spacing * i);
    const damage = (surface: Surface, i: number) => {
      const c = offset(this.inset(surface.point, surface.normal), i);
      return this.carve([{ kind: 'sphere', c, r: AIRSTRIKE.radius }], 'rocket');
    };
    let surface: Surface | undefined = hit.backdrop ? undefined : hit;
    let report: LastHit | undefined;
    const awaiting: number[] = [];
    for (let i = 0; i < AIRSTRIKE.bombs; i++) {
      const hitIn = AIRSTRIKE.delay + i * AIRSTRIKE.interval;
      const c = offset(base, i);
      const top: Vec3 = [c[0], c[1] + AIRSTRIKE.dropHeight, c[2]];
      this.after(hitIn - AIRSTRIKE.interval, () => {
        this.emit('release', 'airstrike', top);
        this.fall(this.opts.scene ? new THREE.Mesh(bombGeo, bombMat) : undefined, top, c, AIRSTRIKE.interval);
      });
      this.after(hitIn, () => {
        this.explosion('airstrike', hit.backdrop ? offset(hit.point, i) : c, [0, 1, 0], hit.backdrop, AIRSTRIKE.radius);
        if (!hit.backdrop) this.last = { backdrop: false, p: c };
        else if (report) this.last = report;
        if (surface) { void damage(surface, i); return; }
        awaiting.push(i);
        if (i !== 0) return; // One aim point anchors all three bombs.
        report = this.recordHit(hit);
        void this.onSurface(hit, { from, dir, range: ROCKET.range }, report, (resolved) => {
          surface = resolved;
          return Promise.all(awaiting.splice(0).map((bomb) => damage(resolved, bomb)));
        });
      });
    }
    return true;
  }

  private callMeteor(from: Vec3, dir: Vec3): boolean {
    const hit = this.mark(from, dir);
    if (!hit) return false;
    this.emit('mark', 'meteor', hit.point);
    const c = this.inset(hit.point, hit.normal);
    const top: Vec3 = [c[0], c[1] + METEOR.height, c[2]];
    this.emit('release', 'meteor', top);
    this.fall(this.opts.scene ? new THREE.Mesh(meteorGeo, meteorMat) : undefined, top, c, METEOR.fall);
    this.after(METEOR.fall, () => {
      const report = this.recordHit(hit);
      this.explosion('meteor', hit.backdrop ? hit.point : c, hit.normal, hit.backdrop, METEOR.radius);
      void this.onSurface(hit, { from, dir, range: ROCKET.range }, report, ({ point, normal }) => {
        const centre = this.inset(point, normal);
        const shapes: CarveShape[] = [{ kind: 'sphere', c: centre, r: METEOR.radius }];
        // A shaft straight down, a sphere every boreRadius, ending exactly boreDepth below the mark.
        for (let d = METEOR.boreRadius; d < METEOR.boreDepth; d += METEOR.boreRadius) {
          shapes.push({ kind: 'sphere', c: [centre[0], centre[1] - d, centre[2]], r: METEOR.boreRadius });
        }
        shapes.push({ kind: 'sphere', c: [centre[0], centre[1] - METEOR.boreDepth, centre[2]], r: METEOR.boreRadius });
        return this.carve(shapes, 'rocket');
      });
    });
    return true;
  }

  private fireCannon(from: Vec3, dir: Vec3): boolean {
    const hit = this.mark(from, dir);
    if (!hit) return false;
    this.emit('fire', 'cannon', from);
    const report = this.recordHit(hit);
    this.explosion('cannon', hit.point, hit.normal, hit.backdrop, CANNON.radius);
    void this.onSurface(hit, { from, dir, range: CANNON.range }, report, ({ point }) => {
      const start = hit.backdrop ? along(point, dir, RAY_NUDGE / Math.hypot(...dir)) : from;
      const remaining = CANNON.range - Math.hypot(start[0] - from[0], start[1] - from[1], start[2] - from[2]);
      const shapes = cannonPath(this.sim.mirror, start, dir, CANNON.budget, remaining);
      return shapes.length ? this.carve(shapes, 'charge') : null;
    });
    return true;
  }

  private explodeRocket(hit: WorldHit, shot: Shot): RocketResult {
    const report = this.recordHit(hit);
    this.explosion('rocket', hit.point, hit.normal, hit.backdrop, ROCKET.radius);
    const carved = this.onSurface(hit, shot, report, ({ point, normal }) =>
      this.carve([{ kind: 'sphere', c: this.inset(point, normal), r: ROCKET.radius }], 'rocket'));
    return { backdrop: hit.backdrop, p: hit.point, n: hit.normal, carved: Promise.resolve(carved) };
  }

  private carve(shapes: CarveShape[], cause: 'rocket' | 'charge'): Promise<unknown> {
    const fail = (e: unknown) => { (this.opts.onError ?? console.error)(e); return null; };
    try {
      return this.sim.carve(shapes, cause).then((r) => r, fail);
    } catch (e) {
      return Promise.resolve(fail(e));
    }
  }
}

// ---- hook part -----------------------------------------------------------------------------------------------------

export type ToolsHookPart = Pick<MarinaTestHook, 'placeCharge' | 'detonate' | 'fireRocket' | 'legRing' | 'ir2Ring' | 'lastHit'> & {
  /** Rocket impacts plus charge blasts, for `stats().explosions`. */
  explosions(): number;
};

/**
 * Hook methods over a Tools instance (or options to make one). `fireRocket` is a hitscan so a test gets its result
 * without stepping the game loop; the player's left click uses the visible projectile instead.
 */
export function toolsHookPart(tools: Tools | ToolsOptions): ToolsHookPart {
  const t = tools instanceof Tools ? tools : new Tools(tools);
  return {
    placeCharge: (p, n) => t.placeCharge(p, n),
    detonate: () => { void t.detonate(); },
    fireRocket: (from, dir) => { t.fireRocket(from, dir); },
    legRing: (tower, leg, count) => t.legRing(tower, leg, count),
    ir2Ring: (count) => t.ir2Ring(count),
    lastHit: () => t.lastHit(),
    explosions: () => t.explosions(),
  };
}
