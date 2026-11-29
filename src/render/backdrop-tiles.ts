import { BufferAttribute, BufferGeometry, Mesh } from 'three';
import type { Material, Object3D } from 'three';
import type { BackdropItemId, BackdropItemRange, MeshBuffers, Vec3 } from '../types';

interface Placed {
  id: BackdropItemId;
  index: BufferAttribute;
  start: number;
  count: number;
  min: Vec3;
  max: Vec3;
}

/**
 * The static skyline: one merged mesh per 256 m tile. Every item owns a contiguous range of its tile's index buffer, so
 * hiding it zeroes that range (degenerate triangles, uploaded as a partial buffer update) and showing it again puts the
 * saved indices back. No per-item meshes, no re-meshing.
 */
export class BackdropTiles {
  private readonly placed = new Map<BackdropItemId, Placed[]>();
  private readonly union = new Map<BackdropItemId, { min: Vec3; max: Vec3 }>();
  /** Saved index slices of the hidden items, aligned with `placed.get(id)`. */
  private readonly saved = new Map<BackdropItemId, Uint32Array[]>();

  constructor(
    private readonly scene: Object3D,
    private readonly material: Material,
  ) {}

  /** One merged tile as a single mesh. Same 4-byte vertex repack as ChunkMeshes (3-byte attributes are slow). */
  add(_tile: [number, number], mesh: MeshBuffers, items: BackdropItemRange[]): void {
    const n = mesh.positions.length / 3;
    if (n === 0 || mesh.indices.length === 0) return;
    const normals = new Int8Array(n * 4);
    for (let k = 0; k < n; k++) {
      const s = k * 3, d = k * 4;
      normals[d] = mesh.normals[s];
      normals[d + 1] = mesh.normals[s + 1];
      normals[d + 2] = mesh.normals[s + 2];
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(mesh.positions, 3));
    geo.setAttribute('normal', new BufferAttribute(normals, 4, false));
    geo.setAttribute('color', new BufferAttribute(mesh.colors, 4, true));
    const index = new BufferAttribute(mesh.indices, 1);
    geo.setIndex(index);
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    const m = new Mesh(geo, this.material);
    m.castShadow = false; // the skyline does not shadow the zone
    m.receiveShadow = true;
    m.matrixAutoUpdate = false; // vertices are already in world metres
    m.matrixWorldAutoUpdate = false;
    this.scene.add(m);

    for (const r of items) {
      const list = this.placed.get(r.id);
      const p: Placed = { id: r.id, index, start: r.start, count: r.count, min: r.min, max: r.max };
      if (list) list.push(p);
      else this.placed.set(r.id, [p]);
      const u = this.union.get(r.id);
      if (!u) this.union.set(r.id, { min: [...r.min], max: [...r.max] });
      else {
        for (let a = 0; a < 3; a++) {
          if (r.min[a] < u.min[a]) u.min[a] = r.min[a];
          if (r.max[a] > u.max[a]) u.max[a] = r.max[a];
        }
      }
    }
  }

  /** Hides the items everywhere they appear. Unknown and already hidden ids are ignored. */
  hide(ids: BackdropItemId[]): void {
    for (const id of ids) {
      const list = this.placed.get(id);
      if (!list || this.saved.has(id)) continue;
      const slices: Uint32Array[] = [];
      for (const p of list) {
        const array = p.index.array as Uint32Array;
        slices.push(array.slice(p.start, p.start + p.count));
        array.fill(0, p.start, p.start + p.count);
        p.index.addUpdateRange(p.start, p.count);
        p.index.needsUpdate = true;
      }
      this.saved.set(id, slices);
    }
  }

  /** Restores every hidden item. */
  showAll(): void {
    for (const [id, slices] of this.saved) {
      const list = this.placed.get(id)!;
      list.forEach((p, i) => {
        (p.index.array as Uint32Array).set(slices[i], p.start);
        p.index.addUpdateRange(p.start, p.count);
        p.index.needsUpdate = true;
      });
    }
    this.saved.clear();
  }

  /** The union of the item's range bounds over all tiles, whether or not it is hidden. */
  bounds(id: BackdropItemId): { min: Vec3; max: Vec3 } | undefined {
    return this.union.get(id);
  }

  /** True for a known item that is not hidden. */
  visible(id: BackdropItemId): boolean {
    return this.placed.has(id) && !this.saved.has(id);
  }
}
