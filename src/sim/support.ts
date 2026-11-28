import type { Vec3 } from '../types';
import type { SparseGrid } from '../voxel/grid';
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
