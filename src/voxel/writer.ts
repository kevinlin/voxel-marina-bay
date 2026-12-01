import type { Vec2, Vec3 } from '../types';
import { CHUNK, type SparseGrid } from './grid';

type Inside = (x: number, y: number, z: number) => boolean;
export type ColumnProfile = readonly { layer: number; material: number }[];

/**
 * Generators draw in metres in a local frame (x east, y up, z south); the writer rasterises at the grid's voxel size.
 * Each primitive is an inside-test plus a local AABB; the writer walks grid cells in the transformed AABB and tests
 * each cell centre after inverse rotate/translate. Rotation follows three.js `rotation.y`:
 * world = (x cos + z sin, y, -x sin + z cos) + offset, so rotY = pi/2 maps local +x to world -z.
 * Shapes cover cell centres in [min, max) so adjacent boxes never double-cover a cell.
 */
export class VoxelWriter {
  private readonly cos: number;
  private readonly sin: number;

  constructor(
    private readonly grid: SparseGrid,
    private readonly offset: Vec3 = [0, 0, 0],
    private readonly rotY: number = 0,
  ) {
    this.cos = Math.cos(rotY);
    this.sin = Math.sin(rotY);
  }

  get voxelSize(): number {
    return this.grid.voxelSize;
  }

  /** The same grid in world coordinates, for operations such as logo placement. */
  inWorld(): VoxelWriter {
    return new VoxelWriter(this.grid);
  }

  materialAt(p: Vec3): number {
    return this.grid.get(...this.grid.toVoxel(this.toWorld(p)));
  }

  /** Nested local frame: `offset` and `rotY` are relative to this writer's frame. */
  at(offset: Vec3, rotY = 0): VoxelWriter {
    return new VoxelWriter(this.grid, this.toWorld(offset), this.rotY + rotY);
  }

  box(min: Vec3, max: Vec3, m: number): void {
    this.raster(min, max, m, (x, y, z) => x >= min[0] && x < max[0] && y >= min[1] && y < max[1] && z >= min[2] && z < max[2]);
  }

  /** poly in local x,z; shell = wall thickness in metres (hollow, open top and bottom), omitted = solid */
  prism(poly: Vec2[], y0: number, y1: number, m: number, opts?: { shell?: number }): void {
    if (poly.length < 3) return;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const [x, z] of poly) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    const shell = opts?.shell;
    this.raster([x0, y0, z0], [x1, y1, z1], m, (x, y, z) => {
      if (y < y0 || y >= y1 || !pointInPolygon(poly, x, z)) return false;
      return shell === undefined || distToPolygon(poly, x, z) < shell;
    });
  }

  /** base = centre of the bottom disc; vertical axis; shell = wall thickness in metres, omitted = solid */
  cylinder(base: Vec3, r: number, h: number, m: number, opts?: { shell?: number }): void {
    const [bx, by, bz] = base;
    const shell = opts?.shell;
    this.raster([bx - r, by, bz - r], [bx + r, by + h, bz + r], m, (x, y, z) => {
      if (y < by || y >= by + h) return false;
      const d = Math.hypot(x - bx, z - bz);
      return d <= r && (shell === undefined || d > r - shell);
    });
  }

  sphere(c: Vec3, r: number, m: number): void {
    const r2 = r * r;
    this.raster([c[0] - r, c[1] - r, c[2] - r], [c[0] + r, c[1] + r, c[2] + r], m, (x, y, z) => {
      const dx = x - c[0], dy = y - c[1], dz = z - c[2];
      return dx * dx + dy * dy + dz * dz <= r2;
    });
  }

  /** Capsule-like tube: every point within r of the segment a-b. */
  tube(a: Vec3, b: Vec3, r: number, m: number): void {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const len2 = abx * abx + aby * aby + abz * abz;
    const r2 = r * r;
    this.raster(
      [Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r, Math.min(a[2], b[2]) - r],
      [Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r, Math.max(a[2], b[2]) + r],
      m,
      (x, y, z) => {
        const px = x - a[0], py = y - a[1], pz = z - a[2];
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * abx + py * aby + pz * abz) / len2));
        const dx = px - t * abx, dy = py - t * aby, dz = pz - t * abz;
        return dx * dx + dy * dy + dz * dz <= r2;
      },
    );
  }

  /** Escape hatch: `inside` gets each cell centre (local metres) and returns a material id, or 0 to skip. */
  fill(aabbMin: Vec3, aabbMax: Vec3, inside: (p: Vec3) => number): void {
    const p: Vec3 = [0, 0, 0];
    this.rasterWith(aabbMin, aabbMax, (x, y, z) => {
      p[0] = x;
      p[1] = y;
      p[2] = z;
      const m = inside(p);
      return m > 0 ? m : -1;
    });
  }

  /** Samples each column once. The profile lists the indices of the local Y centres to fill in ascending order. */
  fillColumns(
    min: Vec3, max: Vec3, sample: (x: number, z: number, ys: readonly number[]) => ColumnProfile | undefined,
  ): void {
    const g = this.grid;
    this.rasterColumns(min, max, (ix, iz, x, z, firstY, ys) => {
      const profile = sample(x, z, ys);
      if (!profile) return;
      const cx = Math.floor(ix / CHUNK), cz = Math.floor(iz / CHUNK);
      const column = ix % CHUNK + CHUNK * CHUNK * (iz % CHUNK);
      for (let i = 0; i < profile.length;) {
        const cy = Math.floor((firstY + profile[i].layer) / CHUNK);
        const chunkStart = cy * CHUNK - firstY;
        const chunkEnd = chunkStart + CHUNK;
        const chunk = g.getChunk(cx, cy, cz) ?? new Uint8Array(CHUNK ** 3);
        let changed = false;
        do {
          const { layer, material }: ColumnProfile[number] = profile[i++];
          const index = column + CHUNK * (layer - chunkStart);
          if (chunk[index] !== material) {
            chunk[index] = material;
            changed = true;
          }
        } while (i < profile.length && profile[i].layer < chunkEnd);
        if (changed) g.setChunk(cx, cy, cz, chunk);
      }
    });
  }

  /** Visits cell centres like fill, with 0 to carve and -1 to keep the current material. */
  paint(min: Vec3, max: Vec3, sample: (p: Vec3, current: number) => number): void {
    const p: Vec3 = [0, 0, 0];
    this.rasterWith(min, max, (x, y, z) => {
      p[0] = x;
      p[1] = y;
      p[2] = z;
      return sample(p, this.materialAt(p));
    });
  }

  private toWorld(p: Vec3): Vec3 {
    const { cos, sin } = this;
    return [
      p[0] * cos + p[2] * sin + this.offset[0],
      p[1] + this.offset[1],
      -p[0] * sin + p[2] * cos + this.offset[2],
    ];
  }

  private raster(min: Vec3, max: Vec3, m: number, inside: Inside): void {
    this.rasterWith(min, max, (x, y, z) => (inside(x, y, z) ? m : -1));
  }

  /** `sample` returns the material to write (0 = Air carves a hole) or -1 to leave the cell alone. */
  private rasterWith(min: Vec3, max: Vec3, sample: (x: number, y: number, z: number) => number): void {
    this.rasterColumns(min, max, (ix, iz, x, z, firstY, ys) => {
      for (let layer = 0; layer < ys.length; layer++) {
        const m = sample(x, ys[layer], z);
        if (m >= 0) this.grid.set(ix, firstY + layer, iz, m);
      }
    });
  }

  private rasterColumns(
    min: Vec3, max: Vec3,
    visit: (ix: number, iz: number, x: number, z: number, firstY: number, ys: readonly number[]) => void,
  ): void {
    const g = this.grid;
    const vs = g.voxelSize;
    // World AABB of the transformed local AABB.
    let wx0 = Infinity, wy0 = Infinity, wz0 = Infinity;
    let wx1 = -Infinity, wy1 = -Infinity, wz1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      const w = this.toWorld([i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]);
      if (w[0] < wx0) wx0 = w[0];
      if (w[0] > wx1) wx1 = w[0];
      if (w[1] < wy0) wy0 = w[1];
      if (w[1] > wy1) wy1 = w[1];
      if (w[2] < wz0) wz0 = w[2];
      if (w[2] > wz1) wz1 = w[2];
    }
    const [ox, oy, oz] = g.origin;
    const [dx, dy, dz] = g.dims;
    const ix0 = Math.max(0, Math.floor((wx0 - ox) / vs)), ix1 = Math.min(dx - 1, Math.floor((wx1 - ox) / vs));
    const iy0 = Math.max(0, Math.floor((wy0 - oy) / vs)), iy1 = Math.min(dy - 1, Math.floor((wy1 - oy) / vs));
    const iz0 = Math.max(0, Math.floor((wz0 - oz) / vs)), iz1 = Math.min(dz - 1, Math.floor((wz1 - oz) / vs));
    const { cos, sin } = this;
    const [tx, ty, tz] = this.offset;
    const ys: number[] = [];
    let firstY = iy0;
    for (let iy = iy0; iy <= iy1; iy++) {
      const y = oy + (iy + 0.5) * vs - ty;
      if (y < min[1]) firstY = iy + 1;
      else if (y < max[1]) ys.push(y);
    }
    if (ys.length === 0) return;
    for (let iz = iz0; iz <= iz1; iz++) {
      const wz = oz + (iz + 0.5) * vs - tz;
      for (let ix = ix0; ix <= ix1; ix++) {
        const wx = ox + (ix + 0.5) * vs - tx;
        // inverse rotation about y
        const lx = wx * cos - wz * sin;
        const lz = wx * sin + wz * cos;
        if (lx < min[0] || lx >= max[0] || lz < min[2] || lz >= max[2]) continue;
        visit(ix, iz, lx, lz, firstY, ys);
      }
    }
  }
}

function pointInPolygon(poly: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function distToPolygon(poly: Vec2[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, az] = poly[j];
    const [bx, bz] = poly[i];
    const ex = bx - ax, ez = bz - az;
    const len2 = ex * ex + ez * ez;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / len2));
    const d = Math.hypot(x - (ax + t * ex), z - (az + t * ez));
    if (d < best) best = d;
  }
  return best;
}
