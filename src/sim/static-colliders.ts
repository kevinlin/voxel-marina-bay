import type RAPIER from '@dimforge/rapier3d-compat';
import { LEVELS, WORLD_BOX } from '../config';
import { project } from '../geo/project';
import type { GroundData, Vec3 } from '../types';
import { CHUNK, type SparseGrid } from '../voxel/grid';
import { MATERIALS } from '../voxel/materials';
import { landTriangles } from '../world/ground';

const [west, north] = project(WORLD_BOX.n, WORLD_BOX.w);
const [east, south] = project(WORLD_BOX.s, WORLD_BOX.e);
export const worldBounds = { west, north, east, south };
export const DEBRIS_MIN_Y = -50;

// The high 16 bits are the membership mask and the low 16 bits are the filter mask.
export const DEBRIS_BOX_GROUPS = (2 << 16) | 4;
const STATIC_GROUPS = (4 << 16) | 2;
const SOLID_LAND_FILTER = 32;
const SOLID_LAND_GROUPS = (SOLID_LAND_FILTER << 16) | 2;
export const INLAND_FILTER = 64;
export const LAND_SURFACE_FILTER = 128;
export const DEBRIS_FLOOR_MEMBERSHIP = 8 << 16;
export const BAY_FLOOR_FILTER = 16;
export const DEBRIS_FLOOR_GROUPS = DEBRIS_FLOOR_MEMBERSHIP | BAY_FLOOR_FILTER;
const BAY_FLOOR_GROUPS = (BAY_FLOOR_FILTER << 16) | (DEBRIS_FLOOR_MEMBERSHIP >>> 16);

const chunkCells = new WeakMap<RAPIER.Collider, { data: Uint8Array; origin: Vec3; voxelSize: number }>();
type Footprint = { min: { x: number; z: number }; max: { x: number; z: number } };
const landSolids = new WeakMap<RAPIER.World, (bounds: Footprint, deep: boolean) => number>();
const landChecks = new WeakMap<RAPIER.World, (x: number, z: number) => boolean>();

export function landSupportFilter(world: RAPIER.World, bounds: Footprint, deep: boolean): number {
  return landSolids.get(world)?.(bounds, deep) ?? LAND_SURFACE_FILTER;
}

/** Tests the same triangulated footprint as the land collider, including shoreline holes. */
export function isLandAt(world: RAPIER.World, x: number, z: number): boolean {
  return landChecks.get(world)?.(x, z) ?? false;
}

/** Strength of the contacted voxel and the occupied face area around it. */
export function chunkSupport(collider: RAPIER.Collider, p: RAPIER.Vector, inward: RAPIER.Vector) {
  const chunk = chunkCells.get(collider);
  if (!chunk) return;
  const { data, origin, voxelSize } = chunk;
  const n = [inward.x, inward.y, inward.z];
  const cell = [p.x, p.y, p.z].map((value, axis) => Math.floor((value - origin[axis]) / voxelSize + n[axis] * 0.3));
  const at = ([x, y, z]: number[]) => x >= 0 && y >= 0 && z >= 0 && x < CHUNK && y < CHUNK && z < CHUNK
    ? data[x + CHUNK * (y + CHUNK * z)] : 0;
  const material = at(cell);
  if (!material) return;

  const abs = n.map(Math.abs);
  const axis = abs.indexOf(Math.max(...abs));
  const u = (axis + 1) % 3, v = (axis + 2) % 3;
  const sample = [...cell];
  let occupied = 0;
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
    sample[u] = cell[u] + i;
    sample[v] = cell[v] + j;
    if (at(sample)) occupied++;
  }
  return { strength: MATERIALS[material].strength, area: occupied * voxelSize ** 2 };
}

export function voxelCollider(rapier: typeof RAPIER, data: Uint8Array, size: Vec3, voxelSize: number) {
  let count = 0;
  for (let i = 0; i < data.length; i++) if (data[i]) count++;
  if (!count) return null;

  const coords = new Int32Array(count * 3);
  const [width, height, depth] = size;
  let i = 0, j = 0;
  for (let z = 0; z < depth; z++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[i++]) continue;
    coords[j++] = x;
    coords[j++] = y;
    coords[j++] = z;
  }
  return rapier.ColliderDesc.voxels(coords, { x: voxelSize, y: voxelSize, z: voxelSize });
}

export class StaticColliders {
  private readonly chunks = new Map<number, RAPIER.Collider>();
  private readonly terrain: RAPIER.Collider[] = [];
  private readonly land: Float32Array;
  private readonly shores: [number, number, number, number][];
  private inland?: RAPIER.Collider;
  private solidLand?: RAPIER.Collider;

  constructor(private readonly rapier: typeof RAPIER, private readonly world: RAPIER.World, ground: GroundData) {
    this.land = landTriangles(ground);
    this.shores = ground.land.flatMap(({ outer, holes }) => [outer, ...holes].flatMap((ring) =>
      ring.map(([x, z], i) => {
        const [nx, nz] = ring[(i + 1) % ring.length];
        return [Math.min(x, nx), Math.min(z, nz), Math.max(x, nx), Math.max(z, nz)] as [number, number, number, number];
      })));
    this.addTerrain();
  }

  applyChunks(grid: SparseGrid, keys: number[]): void {
    // A worker reply may arrive after its Rapier world has been freed.
    if (!this.world.colliders) return;
    if (!this.terrain.length) this.addTerrain();
    const wake = new Set<RAPIER.RigidBody>();
    const half = CHUNK * grid.voxelSize / 2;
    const extent = { x: half + 1, y: half + 1, z: half + 1 };
    for (const key of new Set(keys)) {
      const [cx, cy, cz] = grid.unkey(key);
      const data = grid.getChunk(cx, cy, cz);
      const previous = this.chunks.get(key);
      if (!previous && !data) continue;
      const p = grid.toMetres([cx * CHUNK, cy * CHUNK, cz * CHUNK]);
      const old = previous && chunkCells.get(previous);
      // Remesh batches include neighbours whose voxels did not change. Preserve their contact manifolds.
      if (old && data && old.data !== data && old.voxelSize === grid.voxelSize
        && p.every((n, i) => n === old.origin[i]) && data.every((m, i) => m === old.data[i])) {
        old.data = data;
        continue;
      }
      if (this.world.bodies.len()) {
        // Query the last physics step's broad phase before replacing its fixed colliders.
        this.world.collidersWithAabbIntersectingAabb({ x: p[0] + half, y: p[1] + half, z: p[2] + half }, extent, (collider) => {
          const body = collider.parent();
          if (body?.isDynamic() && body.isSleeping()) wake.add(body);
          return true;
        });
      }
      if (previous) {
        this.world.removeCollider(previous, true);
        this.chunks.delete(key);
      }
      if (!data) continue;

      const shape = voxelCollider(this.rapier, data, [CHUNK, CHUNK, CHUNK], grid.voxelSize);
      if (!shape) continue;
      const collider = this.world.createCollider(shape.setTranslation(...p).setCollisionGroups(STATIC_GROUPS));
      this.chunks.set(key, collider);
      chunkCells.set(collider, { data, origin: p, voxelSize: grid.voxelSize });
    }
    for (const body of wake) body.wakeUp();
  }

  clear(): void {
    for (const collider of this.chunks.values()) this.world.removeCollider(collider, true);
    for (const collider of this.terrain) this.world.removeCollider(collider, true);
    this.chunks.clear();
    this.terrain.length = 0;
    this.inland = this.solidLand = undefined;
    landChecks.delete(this.world);
    landSolids.delete(this.world);
  }

  private addTerrain(): void {
    const { ColliderDesc, TriMeshFlags } = this.rapier;
    if (this.land.length) {
      const vertices = new Float32Array(this.land.length * 3 / 2);
      const indices = new Uint32Array(this.land.length / 2);
      for (let i = 0; i < indices.length; i++) {
        vertices.set([this.land[i * 2], LEVELS.land, this.land[i * 2 + 1]], i * 3);
        indices[i] = i;
      }
      const flags = TriMeshFlags.MERGE_DUPLICATE_VERTICES | TriMeshFlags.FIX_INTERNAL_EDGES;
      const land = this.world.createCollider(ColliderDesc.trimesh(vertices, indices, flags).setCollisionGroups((LAND_SURFACE_FILTER << 16) | 2));
      this.terrain.push(land);
      landSolids.set(this.world, (bounds, deep) => this.landContact(bounds, deep));
      const ray = new this.rapier.Ray({ x: 0, y: LEVELS.land + 1, z: 0 }, { x: 0, y: -1, z: 0 });
      landChecks.set(this.world, (x, z) => {
        ray.origin.x = x;
        ray.origin.z = z;
        return land.castRay(ray, 2, false) >= 0;
      });
    }
    // A half-space gives CCD a plane test even when a large hull is already touching the floor.
    const floor = new ColliderDesc(new this.rapier.HalfSpace({ x: 0, y: 1, z: 0 }))
      .setTranslation(0, LEVELS.bayFloor, 0).setCollisionGroups(BAY_FLOOR_GROUPS);
    this.terrain.push(this.world.createCollider(floor));
  }

  private landContact({ min, max }: Footprint, deep: boolean): number {
    // A body wholly inland can resolve against a single plane, even if it is inside the triangulated volume.
    if (isLandAt(this.world, (min.x + max.x) / 2, (min.z + max.z) / 2)
      && !this.shores.some(([x0, z0, x1, z1]) => x0 <= max.x && x1 >= min.x && z0 <= max.z && z1 >= min.z)) {
      if (!this.inland) {
        const plane = new this.rapier.ColliderDesc(new this.rapier.HalfSpace({ x: 0, y: 1, z: 0 }))
          .setTranslation(0, LEVELS.land, 0).setCollisionGroups((INLAND_FILTER << 16) | 2);
        this.inland = this.world.createCollider(plane);
        this.terrain.push(this.inland);
      }
      return INLAND_FILTER;
    }
    if (!deep) return LAND_SURFACE_FILTER;
    if (!this.solidLand) this.addLandSolid();
    return SOLID_LAND_FILTER;
  }

  private addLandSolid(): void {
    // Preserve the exact shoreline and its holes for bodies that straddle land and water.
    const { ColliderDesc, CompoundFlags, ConvexPolyhedron } = this.rapier;
    const prisms: RAPIER.Shape[] = [];
    for (let i = 0; i < this.land.length; i += 6) {
      const [ax, az, bx, bz, cx, cz] = this.land.subarray(i, i + 6);
      if ((bz - az) * (cx - ax) - (bx - ax) * (cz - az) <= 0) continue;
      const vertices = new Float32Array([
        ax, LEVELS.land, az, bx, LEVELS.land, bz, cx, LEVELS.land, cz,
        ax, DEBRIS_MIN_Y, az, bx, DEBRIS_MIN_Y, bz, cx, DEBRIS_MIN_Y, cz,
      ]);
      const indices = [0, 1, 2, 3, 5, 4];
      for (let a = 0; a < 3; a++) {
        const b = (a + 1) % 3;
        const dx = vertices[a * 3] - vertices[b * 3];
        const dz = vertices[a * 3 + 2] - vertices[b * 3 + 2];
        // Neighbouring prisms triangulate their shared side along the same diagonal.
        if (dx < 0 || (dx === 0 && dz < 0)) indices.push(b, a, b + 3, a, a + 3, b + 3);
        else indices.push(b, a, a + 3, b, a + 3, b + 3);
      }
      prisms.push(new ConvexPolyhedron(vertices, new Uint32Array(indices)));
    }
    const positions = prisms.map(() => ({ x: 0, y: 0, z: 0 }));
    const rotations = prisms.map(() => ({ x: 0, y: 0, z: 0, w: 1 }));
    const solid = ColliderDesc.compound(prisms, positions, rotations, CompoundFlags.FIX_INTERNAL_EDGES);
    this.solidLand = this.world.createCollider(solid.setContactSkin(0.005).setCollisionGroups(SOLID_LAND_GROUPS));
    this.terrain.push(this.solidLand);
  }
}
