import type RAPIER from '@dimforge/rapier3d-compat';
import { LEVELS, WORLD_BOX } from '../config';
import { project } from '../geo/project';
import type { GroundData, Vec3 } from '../types';
import { CHUNK, type SparseGrid } from '../voxel/grid';
import { landTriangles } from '../world/ground';

const [west, north] = project(WORLD_BOX.n, WORLD_BOX.w);
const [east, south] = project(WORLD_BOX.s, WORLD_BOX.e);
export const worldBounds = { west, north, east, south };

// The high 16 bits are the membership mask and the low 16 bits are the filter mask.
export const DEBRIS_BOX_GROUPS = (2 << 16) | 4;
const STATIC_GROUPS = (4 << 16) | 2;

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

  constructor(private readonly rapier: typeof RAPIER, private readonly world: RAPIER.World, ground: GroundData) {
    this.land = landTriangles(ground);
    this.addTerrain();
  }

  applyChunks(grid: SparseGrid, keys: number[]): void {
    // A worker reply may arrive after its Rapier world has been freed.
    if (!this.world.colliders) return;
    if (!this.terrain.length) this.addTerrain();
    for (const key of new Set(keys)) {
      const previous = this.chunks.get(key);
      if (previous) {
        this.world.removeCollider(previous, true);
        this.chunks.delete(key);
      }
      const [cx, cy, cz] = grid.unkey(key);
      const data = grid.getChunk(cx, cy, cz);
      if (!data) continue;

      const shape = voxelCollider(this.rapier, data, [CHUNK, CHUNK, CHUNK], grid.voxelSize);
      if (!shape) continue;
      const p = grid.toMetres([cx * CHUNK, cy * CHUNK, cz * CHUNK]);
      this.chunks.set(key, this.world.createCollider(shape.setTranslation(...p).setCollisionGroups(STATIC_GROUPS)));
    }
  }

  clear(): void {
    for (const collider of this.chunks.values()) this.world.removeCollider(collider, true);
    for (const collider of this.terrain) this.world.removeCollider(collider, true);
    this.chunks.clear();
    this.terrain.length = 0;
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
      this.terrain.push(this.world.createCollider(ColliderDesc.trimesh(vertices, indices, flags).setCollisionGroups(STATIC_GROUPS)));
    }
    const floor = ColliderDesc.cuboid((east - west) / 2, 1, (south - north) / 2)
      .setTranslation((east + west) / 2, LEVELS.bayFloor - 1, (north + south) / 2)
      .setCollisionGroups(STATIC_GROUPS);
    this.terrain.push(this.world.createCollider(floor));
  }
}
