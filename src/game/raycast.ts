import { LEVELS } from '../config';
import type { BackdropItemId, Footprint, Vec2, Vec3 } from '../types';
import type { SparseGrid } from '../voxel/grid';

export interface VoxelHit {
  voxel: Vec3; // index of the first solid voxel
  normal: Vec3; // axis-aligned normal of the face the ray entered through (points back towards the ray)
  point: Vec3; // metres, on that face
  distance: number; // metres along the ray
  material: number;
}

export interface BackdropHit {
  point: Vec3;
  normal: Vec3;
  distance: number;
  item: BackdropItemId; // the backdrop item hit
}

export type WorldHit = (VoxelHit & { backdrop: false }) | (BackdropHit & { backdrop: true });

const norm = (d: Vec3): Vec3 | null => {
  const len = Math.hypot(d[0], d[1], d[2]);
  return len > 0 && Number.isFinite(len) ? [d[0] / len, d[1] / len, d[2] / len] : null;
};

/**
 * Voxel DDA (Amanatides & Woo) on a SparseGrid: the first non-air voxel along the ray within maxDist metres.
 * `dir` need not be normalised. A ray that starts inside a solid voxel hits it at distance 0.
 */
export function raycastGrid(grid: SparseGrid, origin: Vec3, dir: Vec3, maxDist: number): VoxelHit | null {
  const d = norm(dir);
  if (!d) return null;
  const s = grid.voxelSize;
  const p: Vec3 = [(origin[0] - grid.origin[0]) / s, (origin[1] - grid.origin[1]) / s, (origin[2] - grid.origin[2]) / s];
  const dims = grid.dims;
  const limit = maxDist / s; // in voxel units

  // Clip to the grid box so a ray that starts far away does not walk empty space.
  let tEnter = 0, tExit = limit;
  let enterAxis = -1;
  for (let i = 0; i < 3; i++) {
    if (d[i] === 0) {
      if (p[i] < 0 || p[i] >= dims[i]) return null;
      continue;
    }
    let t0 = (0 - p[i]) / d[i], t1 = (dims[i] - p[i]) / d[i];
    if (t0 > t1) [t0, t1] = [t1, t0];
    if (t0 > tEnter) { tEnter = t0; enterAxis = i; }
    if (t1 < tExit) tExit = t1;
    if (tEnter > tExit) return null;
  }

  const at = (t: number, i: number) => p[i] + d[i] * t;
  const cell: Vec3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) cell[i] = Math.min(dims[i] - 1, Math.max(0, Math.floor(at(tEnter, i))));
  const step: Vec3 = [Math.sign(d[0]), Math.sign(d[1]), Math.sign(d[2])];
  const tMax: Vec3 = [Infinity, Infinity, Infinity];
  const tDelta: Vec3 = [Infinity, Infinity, Infinity];
  for (let i = 0; i < 3; i++) {
    if (d[i] === 0) continue;
    tDelta[i] = Math.abs(1 / d[i]);
    tMax[i] = ((step[i] > 0 ? cell[i] + 1 : cell[i]) - p[i]) / d[i];
  }

  const normal: Vec3 = [0, 0, 0];
  if (enterAxis >= 0) normal[enterAxis] = -step[enterAxis];
  else {
    // starting inside the grid: until the first crossing, report the face opposite the dominant direction
    let a = 0;
    if (Math.abs(d[1]) > Math.abs(d[a])) a = 1;
    if (Math.abs(d[2]) > Math.abs(d[a])) a = 2;
    normal[a] = -step[a];
  }

  let t = tEnter;
  for (;;) {
    const m = grid.get(cell[0], cell[1], cell[2]);
    if (m !== 0) {
      const dist = t * s;
      return {
        voxel: [cell[0], cell[1], cell[2]],
        normal: [normal[0] + 0, normal[1] + 0, normal[2] + 0], // + 0 turns -0 into 0
        point: [origin[0] + d[0] * dist, origin[1] + d[1] * dist, origin[2] + d[2] * dist],
        distance: dist,
        material: m,
      };
    }
    let a = 0;
    if (tMax[1] < tMax[a]) a = 1;
    if (tMax[2] < tMax[a]) a = 2;
    t = tMax[a];
    if (t > tExit) return null;
    cell[a] += step[a];
    if (cell[a] < 0 || cell[a] >= dims[a]) return null;
    tMax[a] += tDelta[a];
    normal[0] = normal[1] = normal[2] = 0;
    normal[a] = -step[a];
  }
}

// ---- backdrop ------------------------------------------------------------------------------------------------------

export interface Aabb { min: Vec3; max: Vec3 }

export interface BackdropOptions {
  /** Landmark boxes for the backdrop's hand-built landmarks (absolute metres), if the world exposes them. */
  boxes?: (Aabb & { id: BackdropItemId })[];
  /** Ground level the footprints stand on (default LEVELS.land). */
  baseY?: number;
  /** Spatial hash cell size in metres. */
  cell?: number;
}

interface Item {
  id: BackdropItemId;
  /** Set by hide(): the item is neither hit nor blocking. */
  hidden?: boolean;
  x0: number; x1: number; z0: number; z1: number;
  y0: number; y1: number;
  outer?: Vec2[];
  holes?: Vec2[][];
}

function inRing(ring: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** distance from (x, z) to the ring's nearest edge, and the unit direction towards that edge point */
function nearestEdge(ring: Vec2[], x: number, z: number): { d: number; n: Vec2 } {
  let best = Infinity, n: Vec2 = [0, 0];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j], [bx, bz] = ring[i];
    const ex = bx - ax, ez = bz - az;
    const len2 = ex * ex + ez * ez;
    const u = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / len2));
    const d = Math.hypot(x - (ax + u * ex), z - (az + u * ez));
    if (d < best) {
      best = d;
      // The query point is just inside the solid, so the direction towards the nearest edge points out of the solid
      // (for a hole ring that is into the hole, which is also out of the solid).
      const px = ax + u * ex, pz = az + u * ez;
      let nx = px - x, nz = pz - z;
      const len = Math.hypot(nx, nz);
      if (len < 1e-9) { nx = ez; nz = -ex; } // exactly on the edge: use the edge's own perpendicular
      const l = Math.hypot(nx, nz) || 1;
      n = [nx / l, nz / l];
    }
  }
  return { d: best, n };
}

/**
 * Footprint-and-height test for the static backdrop (outside the zone grid): each footprint is solid between
 * `baseY + minHeight` and `baseY + height`, inside its outer ring and outside its holes. Footprints are hashed into a
 * uniform grid so a long ray only touches the few near it. Pass only footprints the backdrop actually draws.
 */
export class BackdropIndex {
  private readonly items: Item[] = [];
  private readonly byId = new Map<BackdropItemId, Item[]>();
  private readonly cells = new Map<number, number[]>();
  private readonly cell: number;
  private readonly STEP = 0.5;

  constructor(footprints: Footprint[], opts: BackdropOptions = {}) {
    const base = opts.baseY ?? LEVELS.land;
    this.cell = opts.cell ?? 64;
    for (const f of footprints) {
      if (f.outer.length < 3) continue;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const [x, z] of f.outer) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
      this.add({ id: `osm:${f.osm}`, x0, x1, z0, z1, y0: base + f.minHeight, y1: base + f.height, outer: f.outer, holes: f.holes });
    }
    for (const b of opts.boxes ?? []) {
      this.add({ id: b.id, x0: b.min[0], x1: b.max[0], z0: b.min[2], z1: b.max[2], y0: b.min[1], y1: b.max[1] });
    }
  }

  private key(cx: number, cz: number): number {
    return (cx + 32768) * 65536 + (cz + 32768);
  }

  private add(item: Item): void {
    const id = this.items.length;
    this.items.push(item);
    const same = this.byId.get(item.id);
    if (same) same.push(item);
    else this.byId.set(item.id, [item]);
    const c = this.cell;
    for (let cz = Math.floor(item.z0 / c); cz <= Math.floor(item.z1 / c); cz++) {
      for (let cx = Math.floor(item.x0 / c); cx <= Math.floor(item.x1 / c); cx++) {
        const k = this.key(cx, cz);
        const list = this.cells.get(k);
        if (list) list.push(id);
        else this.cells.set(k, [id]);
      }
    }
  }

  /** Hidden items leave the index: rays and boxes ignore them until showAll(). Unknown ids are ignored. */
  hide(ids: BackdropItemId[]): void {
    for (const id of ids) for (const it of this.byId.get(id) ?? []) it.hidden = true;
  }

  showAll(): void {
    for (const it of this.items) it.hidden = false;
  }

  private contains(it: Item, x: number, y: number, z: number): boolean {
    if (it.hidden) return false;
    if (y < it.y0 || y > it.y1 || x < it.x0 || x > it.x1 || z < it.z0 || z > it.z1) return false;
    if (!it.outer) return true;
    if (!inRing(it.outer, x, z)) return false;
    if (it.holes) for (const h of it.holes) if (inRing(h, x, z)) return false;
    return true;
  }

  private find(x: number, y: number, z: number): Item | null {
    const list = this.cells.get(this.key(Math.floor(x / this.cell), Math.floor(z / this.cell)));
    if (!list) return null;
    for (const id of list) if (this.contains(this.items[id], x, y, z)) return this.items[id];
    return null;
  }

  /** True when an axis-aligned box (metres) overlaps a backdrop solid. Sampled on a 3x3 grid of the box's footprint. */
  blocks(min: Vec3, max: Vec3): boolean {
    const c = this.cell;
    const seen = new Set<number>();
    for (let cz = Math.floor(min[2] / c); cz <= Math.floor(max[2] / c); cz++) {
      for (let cx = Math.floor(min[0] / c); cx <= Math.floor(max[0] / c); cx++) {
        for (const id of this.cells.get(this.key(cx, cz)) ?? []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const it = this.items[id];
          if (it.hidden) continue;
          if (max[1] < it.y0 || min[1] > it.y1 || max[0] < it.x0 || min[0] > it.x1 || max[2] < it.z0 || min[2] > it.z1) continue;
          if (!it.outer) return true;
          for (let a = 0; a <= 2; a++) {
            for (let b = 0; b <= 2; b++) {
              const x = min[0] + ((max[0] - min[0]) * a) / 2, z = min[2] + ((max[2] - min[2]) * b) / 2;
              if (inRing(it.outer, x, z) && !(it.holes ?? []).some((h) => inRing(h, x, z))) return true;
            }
          }
        }
      }
    }
    return false;
  }

  /**
   * Visible items whose solid meets the box (metres), each id once: a landmark's 4 m column boxes or a footprint prism
   * (3 x 3 samples of the box inside the outline, or an outline vertex inside the box). Unlike an item's overall
   * bounds, this does not report a 1 km bridge for debris that only falls inside its bounding box.
   */
  itemsIn(min: Vec3, max: Vec3): BackdropItemId[] {
    const c = this.cell;
    const seen = new Set<number>();
    const out = new Set<BackdropItemId>();
    for (let cz = Math.floor(min[2] / c); cz <= Math.floor(max[2] / c); cz++) {
      for (let cx = Math.floor(min[0] / c); cx <= Math.floor(max[0] / c); cx++) {
        for (const id of this.cells.get(this.key(cx, cz)) ?? []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const it = this.items[id];
          if (it.hidden || out.has(it.id)) continue;
          if (max[1] < it.y0 || min[1] > it.y1 || max[0] < it.x0 || min[0] > it.x1 || max[2] < it.z0 || min[2] > it.z1) continue;
          let meets = !it.outer || it.outer.some(([x, z]) => x >= min[0] && x <= max[0] && z >= min[2] && z <= max[2]);
          for (let a = 0; !meets && a <= 2; a++) {
            for (let b = 0; !meets && b <= 2; b++) {
              const x = min[0] + ((max[0] - min[0]) * a) / 2, z = min[2] + ((max[2] - min[2]) * b) / 2;
              meets = inRing(it.outer!, x, z) && !(it.holes ?? []).some((h) => inRing(h, x, z));
            }
          }
          if (meets) out.add(it.id);
        }
      }
    }
    return [...out];
  }

  /** The `y1` (top, metres) of each backdrop item whose footprint overlaps the box's x-z extent, whatever the height. Same footprint sampling as `blocks`. */
  topsAt(min: Vec3, max: Vec3): number[] {
    const c = this.cell;
    const seen = new Set<number>();
    const tops: number[] = [];
    for (let cz = Math.floor(min[2] / c); cz <= Math.floor(max[2] / c); cz++) {
      for (let cx = Math.floor(min[0] / c); cx <= Math.floor(max[0] / c); cx++) {
        for (const id of this.cells.get(this.key(cx, cz)) ?? []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const it = this.items[id];
          if (it.hidden) continue;
          if (max[0] < it.x0 || min[0] > it.x1 || max[2] < it.z0 || min[2] > it.z1) continue;
          let over = !it.outer;
          for (let a = 0; !over && a <= 2; a++) {
            for (let b = 0; !over && b <= 2; b++) {
              const x = min[0] + ((max[0] - min[0]) * a) / 2, z = min[2] + ((max[2] - min[2]) * b) / 2;
              over = inRing(it.outer!, x, z) && !(it.holes ?? []).some((h) => inRing(h, x, z));
            }
          }
          if (over) tops.push(it.y1);
        }
      }
    }
    return tops;
  }

  /** First backdrop solid along the ray within maxDist metres (marched at 0.5 m, then bisected to the surface). */
  raycast(origin: Vec3, dir: Vec3, maxDist: number): BackdropHit | null {
    const d = norm(dir);
    if (!d) return null;
    const pt = (t: number): Vec3 => [origin[0] + d[0] * t, origin[1] + d[1] * t, origin[2] + d[2] * t];
    const solid = (t: number) => { const q = pt(t); return this.find(q[0], q[1], q[2]); };
    let prev = 0;
    for (let t = 0; ; t += this.STEP) {
      if (t > maxDist) t = maxDist;
      const it = solid(t);
      if (it) {
        let lo = t === 0 ? 0 : prev, hi = t;
        if (t > 0) for (let k = 0; k < 24; k++) { const mid = (lo + hi) / 2; if (solid(mid)) hi = mid; else lo = mid; }
        const at = hi;
        const q = pt(at);
        const hitItem = solid(at) ?? it;
        return { point: q, normal: this.faceNormal(hitItem, q), distance: at, item: hitItem.id };
      }
      if (t >= maxDist) return null;
      prev = t;
    }
  }

  private faceNormal(it: Item, q: Vec3): Vec3 {
    const faces: { d: number; n: Vec3 }[] = [
      { d: it.y1 - q[1], n: [0, 1, 0] },
      { d: q[1] - it.y0, n: [0, -1, 0] },
    ];
    if (!it.outer) {
      faces.push(
        { d: q[0] - it.x0, n: [-1, 0, 0] }, { d: it.x1 - q[0], n: [1, 0, 0] },
        { d: q[2] - it.z0, n: [0, 0, -1] }, { d: it.z1 - q[2], n: [0, 0, 1] },
      );
    } else {
      let best = nearestEdge(it.outer, q[0], q[2]);
      for (const h of it.holes ?? []) {
        const e = nearestEdge(h, q[0], q[2]);
        if (e.d < best.d) best = e;
      }
      faces.push({ d: best.d, n: [best.n[0], 0, best.n[1]] });
    }
    faces.sort((a, b) => a.d - b.d);
    const n = faces[0].n;
    return [n[0] + 0, n[1] + 0, n[2] + 0];
  }
}

/** Nearest of the zone voxels and the backdrop. `backdrop` may be null (zone only). */
export function raycastWorld(grid: SparseGrid, backdrop: BackdropIndex | null, origin: Vec3, dir: Vec3, maxDist: number): WorldHit | null {
  const zone = raycastGrid(grid, origin, dir, maxDist);
  const far = zone ? zone.distance : maxDist;
  const back = backdrop?.raycast(origin, dir, far) ?? null;
  if (back && (!zone || back.distance < zone.distance)) return { backdrop: true, ...back };
  return zone ? { backdrop: false, ...zone } : null;
}
