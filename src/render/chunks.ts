import { BufferAttribute, BufferGeometry, Mesh } from 'three';
import type { Material, Object3D } from 'three';
import type { ChunkUpdate, MeshBuffers, Vec3 } from '../types';
import { SparseGrid } from '../voxel/grid';

// Chunk keys are packed by SparseGrid; decode them with the grid's own unkey so the bit layout lives in one place.
const keyCodec = new SparseGrid(1, [0, 0, 0], [1, 1, 1]);

/** Region (in region units) that holds chunk (cx, cy, cz). */
export function regionOfChunk(cx: number, cy: number, cz: number, regionSize: number): Vec3 {
  return [Math.floor(cx / regionSize), Math.floor(cy / regionSize), Math.floor(cz / regionSize)];
}

export interface ChunkMeshesOptions {
  castShadow?: boolean;
  receiveShadow?: boolean;
}

interface Region {
  chunks: Map<number, MeshBuffers>; // only chunks with at least one triangle
  mesh: Mesh | null;
}

/**
 * Chunk meshes merged per region of regionSize^3 chunks (default 4x4x4 = 128 voxels a side), one draw call per
 * non-empty region. A changed chunk rebuilds only its own region. All region meshes share one material; the old
 * BufferGeometry is disposed whenever a region is rebuilt or emptied.
 *
 * The mesher's 3-byte normal and colour attributes are repacked to 4 bytes on merge: 4-byte-aligned vertex formats
 * are uploaded as-is, while 3-byte ones make ANGLE/Metal convert the buffer on the CPU.
 */
export class ChunkMeshes {
  private readonly regions = new Map<string, Region>();
  private live = 0;

  constructor(
    private readonly scene: Object3D,
    private readonly material: Material,
    private readonly regionSize = 4,
    private readonly opts: ChunkMeshesOptions = {},
  ) {}

  apply(updates: ChunkUpdate[]): void {
    const dirty = new Set<Region>();
    for (const u of updates) {
      const [cx, cy, cz] = keyCodec.unkey(u.key);
      const [rx, ry, rz] = regionOfChunk(cx, cy, cz, this.regionSize);
      const rk = `${rx},${ry},${rz}`;
      let region = this.regions.get(rk);
      const hasMesh = u.mesh !== undefined && u.mesh.indices.length > 0;
      if (!region) {
        if (!hasMesh) continue;
        region = { chunks: new Map(), mesh: null };
        this.regions.set(rk, region);
      }
      if (hasMesh) region.chunks.set(u.key, u.mesh!);
      else if (!region.chunks.delete(u.key)) continue; // nothing was there, nothing to rebuild
      dirty.add(region);
    }
    for (const region of dirty) this.rebuild(region);
    for (const [rk, region] of this.regions) if (region.chunks.size === 0 && region.mesh === null) this.regions.delete(rk);
  }

  /** Number of region meshes currently in the scene (= draw calls these meshes add). */
  drawCalls(): number {
    return this.live;
  }

  dispose(): void {
    for (const region of this.regions.values()) this.release(region);
    this.regions.clear();
  }

  private release(region: Region): void {
    if (!region.mesh) return;
    this.scene.remove(region.mesh);
    region.mesh.geometry.dispose();
    region.mesh = null;
    this.live--;
  }

  private rebuild(region: Region): void {
    if (region.chunks.size === 0) {
      this.release(region);
      return;
    }
    let verts = 0;
    let indices = 0;
    for (const m of region.chunks.values()) {
      verts += m.positions.length / 3;
      indices += m.indices.length;
    }
    const positions = new Float32Array(verts * 3);
    const normals = new Int8Array(verts * 4);
    const colors = new Uint8Array(verts * 4);
    const index = new Uint32Array(indices);
    let v = 0;
    let i = 0;
    for (const m of region.chunks.values()) {
      const n = m.positions.length / 3;
      positions.set(m.positions, v * 3);
      for (let k = 0; k < n; k++) {
        const d = (v + k) * 4;
        const s = k * 3;
        normals[d] = m.normals[s];
        normals[d + 1] = m.normals[s + 1];
        normals[d + 2] = m.normals[s + 2];
        colors[d] = m.colors[s];
        colors[d + 1] = m.colors[s + 1];
        colors[d + 2] = m.colors[s + 2];
        colors[d + 3] = 255;
      }
      for (let k = 0; k < m.indices.length; k++) index[i + k] = m.indices[k] + v;
      v += n;
      i += m.indices.length;
    }

    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.setAttribute('normal', new BufferAttribute(normals, 4, false));
    geo.setAttribute('color', new BufferAttribute(colors, 4, true));
    geo.setIndex(new BufferAttribute(index, 1));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();

    if (region.mesh) {
      const old = region.mesh.geometry;
      region.mesh.geometry = geo;
      old.dispose();
      return;
    }
    const mesh = new Mesh(geo, this.material);
    mesh.castShadow = this.opts.castShadow ?? true;
    mesh.receiveShadow = this.opts.receiveShadow ?? true;
    mesh.matrixAutoUpdate = false; // vertices are already in world metres
    mesh.matrixWorldAutoUpdate = false;
    this.scene.add(mesh);
    region.mesh = mesh;
    this.live++;
  }
}
