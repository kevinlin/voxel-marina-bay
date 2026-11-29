import type { CarveResult, CarveShape, Island, Vec3 } from '../types';
import { CHUNK, type SparseGrid } from '../voxel/grid';
import { M, MATERIALS } from '../voxel/materials';
import type { RemovedMask } from '../world/activate';
import { Cells, checkBalance, checkSupports, type VoxelRun as Run } from './support';

export type { CarveResult, CarveShape, Island } from '../types';

type Region = CarveResult['region'];
type Damage = { pending: Set<number>; scars: Map<number, number> };
type Crushed = Pick<CarveResult, 'removed' | 'byMaterial'> & { region?: Region };
// Retain the original bearing material so several smaller cuts can weaken the same section.
const damageByGrid = new WeakMap<SparseGrid, Damage>();
const crushedByGrid = new WeakMap<SparseGrid, Crushed>();
const removalsByGrid = new WeakMap<SparseGrid, RemovedMask>();

export function trackRemovals(grid: SparseGrid, removed: RemovedMask): void {
  removalsByGrid.set(grid, removed);
}

/** Returns and clears supports crushed since the last read. */
export function takeCrushed(grid: SparseGrid): Crushed {
  const tally = crushedByGrid.get(grid);
  crushedByGrid.delete(grid);
  return tally ?? { removed: 0, byMaterial: {} };
}

function slot(shape: Extract<CarveShape, { kind: 'slot' }>) {
  const [nx, ny, nz] = shape.normal;
  const length = Math.hypot(nx, ny, nz);
  if (length === 0) return;
  const n: Vec3 = [nx / length, ny / length, nz / length];
  const horizontal = Math.hypot(nx, nz);
  const u: Vec3 = horizontal === 0 ? [1, 0, 0] : [nz / horizontal, 0, -nx / horizontal];
  const v: Vec3 = [n[1] * u[2], n[2] * u[0] - n[0] * u[2], -n[1] * u[0]];
  const halfDepth = shape.depth / 2;
  const halfWidth = shape.width / 2;
  const halfHeight = shape.height / 2;
  const c = n.map((a, i) => shape.c[i] - a * halfDepth) as Vec3;
  const extent = n.map((a, i) => Math.abs(a) * halfDepth + Math.abs(u[i]) * halfWidth + Math.abs(v[i]) * halfHeight) as Vec3;
  return {
    c, extent,
    contains(x: number, y: number, z: number): boolean {
      return Math.abs(x * n[0] + y * n[1] + z * n[2]) <= halfDepth
        && Math.abs(x * u[0] + y * u[1] + z * u[2]) <= halfWidth
        && Math.abs(x * v[0] + y * v[1] + z * v[2]) <= halfHeight;
    },
  };
}

/** Cuts a world-space shape; the returned region uses inclusive voxel indices. */
export function carve(grid: SparseGrid, shape: CarveShape, resist = false): CarveResult {
  const result: CarveResult = { removed: 0, byMaterial: {}, region: { min: [0, 0, 0], max: [-1, -1, -1] } };
  const box = shape.kind === 'slot' ? slot(shape) : undefined;
  if (shape.kind === 'slot' && !box) return result;
  const c = box?.c ?? shape.c;
  const r = shape.kind === 'sphere' ? shape.r : 0;
  const extent = box?.extent ?? [r, r, r];
  const start = grid.toVoxel(c.map((n, i) => n - extent[i]) as Vec3);
  const end = grid.toVoxel(c.map((n, i) => n + extent[i]) as Vec3);
  const [ox, oy, oz] = grid.origin;
  const s = grid.voxelSize;
  const cells = new Cells(grid);
  let damage = damageByGrid.get(grid);
  const removed = removalsByGrid.get(grid);

  for (let z = Math.max(0, start[2]); z <= Math.min(end[2], grid.dims[2] - 1); z++) {
    const dz = oz + (z + 0.5) * s - c[2];
    for (let y = Math.max(0, start[1]); y <= Math.min(end[1], grid.dims[1] - 1); y++) {
      const dy = oy + (y + 0.5) * s - c[1];
      for (let x = Math.max(0, start[0]); x <= Math.min(end[0], grid.dims[0] - 1); x++) {
        const material = grid.get(x, y, z);
        if (material <= M.Anchor) continue;
        const dx = ox + (x + 0.5) * s - c[0];
        if (box) {
          if (!box.contains(dx, dy, dz)) continue;
        } else {
          const radius = r - (resist ? MATERIALS[material].rocketResist : 0);
          if (radius < 0 || dx * dx + dy * dy + dz * dz > radius * radius) continue;
        }

        const cell = cells.index(x, y, z);
        if (!damage) {
          damage = { pending: new Set(), scars: new Map() };
          damageByGrid.set(grid, damage);
        }
        damage.pending.add(cell);
        damage.scars.set(cell, material);
        grid.set(x, y, z, M.Air);
        removed?.mark(x, y, z);
        result.byMaterial[material] = (result.byMaterial[material] ?? 0) + 1;
        if (result.removed++ === 0) result.region = { min: [x, y, z], max: [x, y, z] };
        else expand(result.region, x, y, z);
      }
    }
  }
  return result;
}

function expand(bounds: Region, x: number, y: number, z: number): void {
  const { min, max } = bounds;
  min[0] = Math.min(min[0], x); max[0] = Math.max(max[0], x);
  min[1] = Math.min(min[1], y); max[1] = Math.max(max[1], y);
  min[2] = Math.min(min[2], z); max[2] = Math.max(max[2], z);
}

// A run stays in one chunk row, matching both the grid and island memory layout.
function removeIsland(grid: SparseGrid, runs: Run[], tip?: Vec3): Island {
  const bounds: Region = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const { x, endX, y, z } of runs) {
    expand(bounds, x, y, z);
    bounds.max[0] = Math.max(bounds.max[0], endX);
  }

  const [x0, y0, z0] = bounds.min;
  const size = bounds.max.map((max, i) => max - bounds.min[i] + 1) as Vec3;
  const [width, height, depth] = size;
  const data = new Uint8Array(width * height * depth);
  const min = grid.toMetres(bounds.min);
  const voxelSize = grid.voxelSize;
  let mass = 0;
  let mx = 0;
  let my = 0;
  let mz = 0;
  const dirty = new Map<number, Uint8Array>();
  const removed = removalsByGrid.get(grid);
  for (const { x, endX, y, z } of runs) {
    const cx = Math.floor(x / CHUNK);
    const cy = Math.floor(y / CHUNK);
    const cz = Math.floor(z / CHUNK);
    const chunk = grid.getChunk(cx, cy, cz)!;
    const start = x % CHUNK + CHUNK * (y % CHUNK + CHUNK * (z % CHUNK));
    const length = endX - x + 1;
    const ly = y - y0;
    const lz = z - z0;
    const dest = x - x0 + width * (ly + height * lz);
    let rowMass = 0;
    for (let first = 0; first < length;) {
      const material = chunk[start + first];
      let end = first + 1;
      while (end < length && chunk[start + end] === material) end++;
      const weight = (end - first) * MATERIALS[material].density;
      if (end === first + 1) data[dest + first] = material;
      else data.fill(material, dest + first, dest + end);
      rowMass += weight;
      mx += (x - x0 + (first + end) / 2) * weight;
      first = end;
    }
    mass += rowMass;
    my += (ly + 0.5) * rowMass;
    mz += (lz + 0.5) * rowMass;
    chunk.fill(M.Air, start, start + length);
    removed?.markRun(x, endX, y, z);
    dirty.set(grid.key(cx, cy, cz), chunk);
  }
  for (const [key, chunk] of dirty) {
    const [cx, cy, cz] = grid.unkey(key);
    grid.setChunk(cx, cy, cz, chunk);
  }
  const com: Vec3 = [min[0] + voxelSize * mx / mass, min[1] + voxelSize * my / mass, min[2] + voxelSize * mz / mass];
  return { min, size, data, voxelSize, mass, com, ...(tip && { tip }) };
}

type ChunkMarks = { queued: Uint32Array; grounded: Uint32Array };
type SearchedRun = Run & { marks: ChunkMarks; row: number; mask: number };

// A chunk row has 32 cells. One bit per cell lets the flood skip fully visited spans.
function rowMask(start: number, end: number): number {
  return (-1 << start) & (0xffffffff >>> (CHUNK - 1 - end));
}

class GroundSearch {
  private readonly marks = new Map<Uint8Array, ChunkMarks>();

  constructor(private readonly cells: Cells) {}

  detach(seed: number): Island | undefined {
    const runs = this.walk(seed);
    if (runs) return removeIsland(this.cells.grid, runs);
  }

  anchoredComponent(seed: number): Run[] | undefined {
    return this.walk(seed, 1_500_000);
  }

  private walk(seed: number, limit?: number): Run[] | undefined {
    const { grid } = this.cells;
    const [width, height, depth] = grid.dims;
    const [x, y, z] = this.cells.point(seed);
    const chunk = grid.getChunk(Math.floor(x / CHUNK), Math.floor(y / CHUNK), Math.floor(z / CHUNK));
    const row = y % CHUNK + CHUNK * (z % CHUNK);
    const localX = x % CHUNK;
    if (!chunk || chunk[CHUNK * row + localX] <= M.Anchor) return;
    if (((this.marks.get(chunk)?.queued[row] ?? 0) & (1 << localX)) !== 0) return;

    const discovered: SearchedRun[] = [];
    const stack: SearchedRun[] = [];
    let grounded = false;
    let stopped = false;
    let voxels = 0;
    const visit = (x: number, endX: number, y: number, z: number) => {
      if (stopped || x < 0 || x >= width || y < 0 || y >= height || z < 0 || z >= depth) return;
      const cx = Math.floor(x / CHUNK);
      const chunk = grid.getChunk(cx, Math.floor(y / CHUNK), Math.floor(z / CHUNK));
      if (!chunk) return;
      const chunkX = cx * CHUNK;
      const row = y % CHUNK + CHUNK * (z % CHUNK);
      const offset = CHUNK * row;
      const rowEnd = Math.min(CHUNK, width - chunkX) - 1;
      const first = x - chunkX;
      const last = endX - chunkX;
      const range = rowMask(first, last);
      let marks = this.marks.get(chunk);
      let queued = marks?.queued[row] ?? 0;
      if ((range & (marks?.grounded[row] ?? 0)) !== 0) {
        grounded = true;
        stopped = true;
        return;
      }
      if ((range & ~queued) === 0) return;
      for (let i = first; i <= last; i++) {
        if ((queued & (1 << i)) !== 0) continue;
        const material = chunk[offset + i];
        if (material === M.Anchor) {
          grounded = true;
          if (limit === undefined) {
            stopped = true;
            return;
          }
          continue;
        }
        if (material === M.Air) continue;
        if (!marks) {
          marks = { queued: new Uint32Array(CHUNK * CHUNK), grounded: new Uint32Array(CHUNK * CHUNK) };
          this.marks.set(chunk, marks);
        }
        let start = i;
        let end = i;
        while (start > 0 && (queued & (1 << (start - 1))) === 0 && chunk[offset + start - 1] > M.Anchor) start--;
        while (end < rowEnd && (queued & (1 << (end + 1))) === 0 && chunk[offset + end + 1] > M.Anchor) end++;
        const mask = rowMask(start, end);
        queued |= mask;
        marks.queued[row] = queued;
        const run = { x: chunkX + start, endX: chunkX + end, y, z, marks, row, mask };
        discovered.push(run);
        stack.push(run);
        if (limit !== undefined && (voxels += end - start + 1) > limit) {
          stopped = true;
          return;
        }
        i = end;
      }
    };

    visit(x, x, y, z);
    // Down is pushed last and visited first, so a stable pillar usually only needs a vertical path.
    while (stack.length && !stopped) {
      const { x, endX, y, z } = stack.pop()!;
      visit(x - 1, x - 1, y, z);
      visit(endX + 1, endX + 1, y, z);
      visit(x, endX, y, z - 1);
      visit(x, endX, y, z + 1);
      visit(x, endX, y + 1, z);
      visit(x, endX, y - 1, z);
    }
    if (grounded || limit !== undefined) {
      for (const { marks, row, mask } of discovered) marks.grounded[row] |= mask;
    }
    if (discovered.length && (limit === undefined ? !grounded : grounded && !stopped)) return discovered;
  }
}

function* regionCells(cells: Cells, { min, max }: Region): Iterable<number> {
  const { grid } = cells;
  if (min.some((n, i) => n > max[i])) return;
  for (const key of grid.chunkKeys()) {
    const [cx, cy, cz] = grid.unkey(key);
    const bx = cx * CHUNK;
    const by = cy * CHUNK;
    const bz = cz * CHUNK;
    const xStart = Math.max(bx, min[0] - 1);
    const xEnd = Math.min(bx + CHUNK - 1, max[0] + 1, grid.dims[0] - 1);
    const yStart = Math.max(by, min[1] - 1);
    const yEnd = Math.min(by + CHUNK - 1, max[1] + 1, grid.dims[1] - 1);
    const zStart = Math.max(bz, min[2] - 1);
    const zEnd = Math.min(bz + CHUNK - 1, max[2] + 1, grid.dims[2] - 1);
    if (xStart > xEnd || yStart > yEnd || zStart > zEnd) continue;
    const chunk = grid.getChunk(cx, cy, cz)!;
    for (let y = yStart; y <= yEnd; y++) {
      for (let z = zStart; z <= zEnd; z++) {
        const row = CHUNK * (y - by + CHUNK * (z - bz)) - bx;
        for (let x = xStart; x <= xEnd; x++) {
          if (chunk[row + x] > M.Anchor) yield cells.index(x, y, z);
        }
      }
    }
  }
}

function release(cells: Cells, falling: Map<number, boolean>, tips: Map<number, Vec3>, islands: Island[], crushLayers: number): Set<number> {
  const { grid } = cells;
  const edges = new Set<number>();
  const tally: Crushed = crushedByGrid.get(grid) ?? { removed: 0, byMaterial: {} };
  const removed = removalsByGrid.get(grid);
  const crushDepth = crushLayers * cells.layer;
  const rememberStanding = (cell: number) => {
    if (!falling.has(cell) && cells.material(cell) > M.Anchor) edges.add(cell);
  };
  const crushBelow = (cell: number) => {
    // Clear the stub beneath a failed profile so its rigid body can gain speed before impact.
    for (let below = cell - cells.layer; below >= Math.max(0, cell - crushDepth); below -= cells.layer) {
      if (falling.has(below)) break;
      const [x, y, z] = cells.point(below);
      const material = grid.get(x, y, z);
      if (material === M.Anchor) break;
      if (material === M.Air) continue;
      grid.set(x, y, z, M.Air);
      removed?.mark(x, y, z);
      tally.removed++;
      tally.byMaterial[material] = (tally.byMaterial[material] ?? 0) + 1;
      expand(tally.region ??= { min: [x, y, z], max: [x, y, z] }, x, y, z);
      cells.around(below, rememberStanding);
    }
  };
  for (const [seed, collected] of falling) {
    if (collected) continue;
    const runs: Run[] = [];
    let tipCell = Infinity;
    const gather = (cell: number) => {
      const collected = falling.get(cell);
      if (collected === false) {
        const [x, y, z] = cells.point(cell);
        const rowStart = cell - x % CHUNK;
        const rowEnd = cell + Math.min(CHUNK - 1 - x % CHUNK, cells.width - 1 - x);
        let first = cell;
        let last = cell;
        while (first > rowStart && falling.get(first - 1) === false) first--;
        while (last < rowEnd && falling.get(last + 1) === false) last++;
        for (let p = first; p <= last; p++) {
          falling.set(p, true);
          if (p < tipCell && tips.has(p)) tipCell = p;
          if (!falling.has(p - cells.layer)) crushBelow(p);
        }
        runs.push({ x: x + first - cell, endX: x + last - cell, y, z });
      } else if (collected === undefined && cells.material(cell) > M.Anchor) {
        edges.add(cell);
      }
    };
    gather(seed);
    for (const { x, endX, y, z } of runs) {
      const start = cells.index(x, y, z);
      for (let cell = start; cell <= start + endX - x; cell++) cells.around(cell, gather);
    }
    islands.push(removeIsland(grid, runs, tips.get(tipCell)));
  }
  if (tally.removed > 0) crushedByGrid.set(grid, tally);
  return edges;
}

function findUnbalanced(cells: Cells, edges: Set<number>, crushLayers: number) {
  const search = new GroundSearch(cells);
  const falling = new Map<number, boolean>();
  const tips = new Map<number, Vec3>();
  for (const seed of edges) {
    const runs = search.anchoredComponent(seed);
    if (!runs) continue;
    const balance = checkBalance(cells.grid, runs, crushLayers);
    if (!balance) continue;
    for (const { x, endX, y, z } of runs) {
      if (y < balance.releaseY) continue;
      const start = cells.index(x, y, z);
      tips.set(start, balance.tip);
      for (let p = start; p <= start + endX - x; p++) falling.set(p, false);
    }
  }
  return { falling, tips };
}

function detachLoose(cells: Cells, edges: Iterable<number>, islands: Island[]): void {
  const search = new GroundSearch(cells);
  for (const seed of edges) {
    const island = search.detach(seed);
    if (island) islands.push(island);
  }
}

/** Removes loose bodies. Island min/COM are in metres and size is in voxels. */
export function findFailures(grid: SparseGrid, region: Region): Island[] {
  const cells = new Cells(grid);
  const islands: Island[] = [];
  const damage = damageByGrid.get(grid);
  const search = new GroundSearch(cells);
  const detach = (seed: number) => {
    const island = search.detach(seed);
    if (island) islands.push(island);
  };
  for (const seed of regionCells(cells, region)) detach(seed);
  if (!damage?.pending.size) return islands;
  for (const cut of damage.pending) {
    if (cells.point(cut).some((n, i) => n < region.min[i] || n > region.max[i])) cells.around(cut, detach);
  }

  const { falling, tips } = checkSupports(cells, damage.pending, damage.scars);
  damage.pending.clear();
  if (!falling.size) return islands;

  const crushLayers = Math.ceil(2 / grid.voxelSize);
  const edges = release(cells, falling, tips, islands, crushLayers);
  detachLoose(cells, edges, islands);
  const unbalanced = findUnbalanced(cells, edges, crushLayers);
  if (unbalanced.falling.size) {
    const newEdges = release(cells, unbalanced.falling, unbalanced.tips, islands, crushLayers);
    detachLoose(cells, newEdges, islands);
  }
  return islands;
}
