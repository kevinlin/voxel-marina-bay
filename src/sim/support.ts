import type { Vec2, Vec3 } from '../types';
import { CHUNK, type SparseGrid } from '../voxel/grid';
import { M, MATERIALS } from '../voxel/materials';

export class Cells {
  readonly width: number;
  readonly layer: number;
  readonly end: number;

  constructor(readonly grid: SparseGrid) {
    this.width = grid.dims[0];
    this.layer = this.width * grid.dims[2];
    this.end = this.layer * grid.dims[1];
  }

  index(x: number, y: number, z: number): number {
    return x + z * this.width + y * this.layer;
  }

  point(cell: number): Vec3 {
    return [cell % this.width, Math.floor(cell / this.layer), Math.floor((cell % this.layer) / this.width)];
  }

  material(cell: number): number {
    const [x, y, z] = this.point(cell);
    return this.grid.get(x, y, z);
  }

  horizontal(cell: number, visit: (cell: number) => void): void {
    const x = cell % this.width;
    const inLayer = cell % this.layer;
    if (x > 0) visit(cell - 1);
    if (x < this.width - 1) visit(cell + 1);
    if (inLayer >= this.width) visit(cell - this.width);
    if (inLayer < this.layer - this.width) visit(cell + this.width);
  }

  around(cell: number, visit: (cell: number) => void): void {
    this.horizontal(cell, visit);
    if (cell + this.layer < this.end) visit(cell + this.layer);
    if (cell >= this.layer) visit(cell - this.layer);
  }
}

export type VoxelRun = { x: number; endX: number; y: number; z: number };

function cross(a: Vec2, b: Vec2, p: Vec2): number {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
}

function convexHull(points: Vec2[]): Vec2[] {
  points.sort(([ax, az], [bx, bz]) => ax - bx || az - bz);
  const half = (ordered: Vec2[]) => {
    const hull: Vec2[] = [];
    for (const p of ordered) {
      while (hull.length > 1 && cross(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) hull.pop();
      hull.push(p);
    }
    hull.pop();
    return hull;
  };
  return [...half(points), ...half(points.reverse())];
}

type BearingsByColumn = Map<number, Vec2>;

function addBearing(contacts: BearingsByColumn, x: number, z: number): void {
  const range = contacts.get(x);
  if (range) {
    range[0] = Math.min(range[0], z);
    range[1] = Math.max(range[1], z + 1);
  } else contacts.set(x, [z, z + 1]);
}

function balanceTip(contacts: BearingsByColumn, com: Vec2, voxelSize: number): Vec3 | undefined {
  if (!contacts.size) return;
  // The full voxel faces define the support polygon, including on rotated structures.
  const hull = convexHull([...contacts].flatMap(([x, [z0, z1]]): Vec2[] => [[x, z0], [x, z1], [x + 1, z0], [x + 1, z1]]));
  let outside = false;
  let distance = Infinity;
  let dx = 0;
  let dz = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    outside ||= cross(a, b, com) < 0;
    const x = b[0] - a[0], z = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((com[0] - a[0]) * x + (com[1] - a[1]) * z) / (x * x + z * z)));
    const towardX = com[0] - a[0] - x * t, towardZ = com[1] - a[1] - z * t;
    const gap = Math.hypot(towardX, towardZ);
    if (gap >= distance) continue;
    distance = gap;
    dx = towardX;
    dz = towardZ;
  }
  if (!outside || distance * voxelSize <= 1) return;
  return [0.6 * dz / distance, 0, -0.6 * dx / distance];
}

interface BalanceSection {
  mass: number;
  mx: number;
  mz: number;
  contacts: BearingsByColumn;
}

export function checkBalance(grid: SparseGrid, runs: VoxelRun[], crushLayers: number): { releaseY: number; tip: Vec3 } | undefined {
  const anchors: BearingsByColumn = new Map();
  const sections: (BalanceSection | undefined)[] = [];
  let base = 0;
  for (const { x, endX, y, z } of runs) {
    const cx = Math.floor(x / CHUNK), cy = Math.floor(y / CHUNK), cz = Math.floor(z / CHUNK);
    const chunk = grid.getChunk(cx, cy, cz)!;
    const localY = y % CHUNK;
    const row = CHUNK * (localY + CHUNK * (z % CHUNK));
    const below = localY ? chunk : grid.getChunk(cx, cy - 1, cz);
    const belowRow = CHUNK * ((localY + CHUNK - 1) % CHUNK + CHUNK * (z % CHUNK));
    const section = sections[Math.floor(y / crushLayers)] ??= { mass: 0, mx: 0, mz: 0, contacts: new Map() };
    const sectionBase = y > 0 && y % crushLayers === 0;
    for (let col = x; col <= endX; col++) {
      const offset = col % CHUNK;
      const weight = MATERIALS[chunk[row + offset]].density;
      section.mass += weight;
      section.mx += (col + 0.5) * weight;
      section.mz += (z + 0.5) * weight;
      const bearing = below?.[belowRow + offset] ?? M.Air;
      if (y > 0 && bearing === M.Anchor) {
        base = Math.max(base, y);
        addBearing(anchors, col, z);
      }
      if (sectionBase && bearing > M.Air) addBearing(section.contacts, col, z);
    }
  }
  if (!anchors.size) return;

  let mass = 0, mx = 0, mz = 0;
  let failure: { releaseY: number; tip: Vec3 } | undefined;
  // Check the weight above each cross-section. A wide podium can hide an unsupported upper pier at the anchors.
  for (let i = sections.length - 1; i >= 0; i--) {
    const section = sections[i];
    if (!section) continue;
    mass += section.mass;
    mx += section.mx;
    mz += section.mz;
    const y = i * crushLayers;
    if (y <= base || i === sections.length - 1) continue;
    const tip = balanceTip(section.contacts, [mx / mass, mz / mass], grid.voxelSize);
    if (tip) failure = { releaseY: y + crushLayers, tip };
  }
  const tip = balanceTip(anchors, [mx / mass, mz / mass], grid.voxelSize);
  return tip ? { releaseY: base + crushLayers, tip } : failure;
}

class Bearings {
  strength = 0;
  x = 0;
  z = 0;
  minX = Infinity;
  maxX = -Infinity;
  minZ = Infinity;
  maxZ = -Infinity;
  readonly contacts: number[] = [];

  add(cell: number, x: number, z: number, strength: number): void {
    this.contacts.push(cell);
    this.strength += strength;
    this.x += x * strength;
    this.z += z * strength;
    this.minX = Math.min(this.minX, x);
    this.maxX = Math.max(this.maxX, x);
    this.minZ = Math.min(this.minZ, z);
    this.maxZ = Math.max(this.maxZ, z);
  }

  gap(x: number, z: number): number {
    return Math.max(this.minX - x, x - this.maxX, 0) + Math.max(this.minZ - z, z - this.maxZ, 0);
  }
}

// Spread from the surviving and lost bearing surfaces across a shared slab. Ties stay standing.
function shear(cells: Cells, profile: number[], live: Bearings, lost: Bearings): Set<number> {
  const wave = [...live.contacts, ...lost.contacts];
  const dropped = new Set(lost.contacts);
  const unreached = new Set(profile);
  for (const p of wave) unreached.delete(p);
  for (let i = 0; i < wave.length; i++) {
    const falls = dropped.has(wave[i]);
    cells.horizontal(wave[i], (next) => {
      if (!unreached.delete(next)) return;
      wave.push(next);
      if (falls) dropped.add(next);
    });
  }
  return dropped;
}

export function checkSupports(cells: Cells, cuts: Set<number>, scars: Map<number, number>): {
  falling: Map<number, boolean>;
  tips: Map<number, Vec3>;
} {
  const falling = new Map<number, boolean>();
  const tips = new Map<number, Vec3>();
  // Seed only above actual damage. A stable slice ends the check on that branch.
  const affected = new Map<number, number[]>();
  function seedAbove(cell: number): void {
    const above = cell + cells.layer;
    if (above >= cells.end) return;
    const y = Math.floor(above / cells.layer);
    const layer = affected.get(y);
    if (layer) layer.push(above);
    else affected.set(y, [above]);
  }
  let first = cells.grid.dims[1];
  for (const cut of cuts) {
    seedAbove(cut);
    first = Math.min(first, Math.floor(cut / cells.layer) + 1);
  }

  let shearedBelow: Set<number> | undefined;
  for (let y = first; y < cells.grid.dims[1]; y++) {
    const seeds = affected.get(y);
    if (!seeds) {
      shearedBelow = undefined;
      continue;
    }
    affected.delete(y);
    const shearedHere = new Set<number>();
    const visited = new Set<number>();
    for (const seed of seeds) {
      const material = cells.material(seed);
      if (material <= M.Anchor || visited.has(seed)) continue;
      const profile = [seed];
      const live = new Bearings();
      const lost = new Bearings();
      let propagated = false;
      let fromShear = false;
      let mass = 0;
      let momentX = 0;
      let momentZ = 0;
      visited.add(seed);
      for (const cell of profile) {
        const [x, , z] = cells.point(cell);
        const def = MATERIALS[cells.grid.get(x, y, z)];
        mass += def.density;
        momentX += x * def.density;
        momentZ += z * def.density;
        const below = cell - cells.layer;
        const bearing = cells.grid.get(x, y - 1, z);
        if (falling.has(below)) {
          lost.add(cell, x, z, Math.min(def.strength, MATERIALS[bearing].strength));
          propagated = true;
          fromShear ||= shearedBelow?.has(below) ?? false;
        } else if (bearing !== M.Air) {
          live.add(cell, x, z, Math.min(def.strength, MATERIALS[bearing].strength));
        } else if (scars.has(below)) {
          lost.add(cell, x, z, Math.min(def.strength, MATERIALS[scars.get(below)!].strength));
        }
        cells.horizontal(cell, (next) => {
          if (visited.has(next) || cells.material(next) <= M.Anchor) return;
          visited.add(next);
          profile.push(next);
        });
      }
      if (lost.strength === 0) continue;

      const comX = momentX / mass;
      const comZ = momentZ / mass;
      const lostFraction = lost.strength / (live.strength + lost.strength);
      const unbalanced = live.gap(comX, comZ) > 0.5;
      const shortSide = Math.min(lost.maxX - lost.minX, lost.maxZ - lost.minZ) + 1;
      const acrossSpan = propagated && live.strength > 0 && live.contacts.every((p) => {
        const [x, , z] = cells.point(p);
        return lost.gap(x, z) > 0.5 * shortSide;
      });

      let dropping: Iterable<number>;
      if ((fromShear && live.strength > 0) || acrossSpan) {
        const sheared = shear(cells, profile, live, lost);
        for (const p of sheared) shearedHere.add(p);
        dropping = sheared;
      } else if (lostFraction > 0.5 || (propagated && lostFraction >= 0.4)
        || (propagated && lostFraction >= 0.25 && unbalanced)) {
        dropping = profile;
        if (live.strength > 0) {
          const dx = comX - live.x / live.strength;
          const dz = comZ - live.z / live.strength;
          const lever = Math.hypot(dx, dz);
          if (lever > 0.5) tips.set(seed, [0.6 * dz / lever, 0, -0.6 * dx / lever]);
        }
      } else {
        continue;
      }
      for (const p of dropping) {
        falling.set(p, false);
        seedAbove(p);
      }
    }
    shearedBelow = shearedHere;
  }
  return { falling, tips };
}
