import { BACKDROP, LEVELS } from '../config';
import { project } from '../geo/project';
import type { BackdropItemId, BackdropItemRange, Footprint, Landmark, MeshBuffers, Vec3 } from '../types';
import { SparseGrid } from '../voxel/grid';
import { meshGrid } from '../voxel/mesher';
import { VoxelWriter } from '../voxel/writer';
import { BACKDROP_LANDMARKS, backdropFootprints, facadeMaterial, roofMaterial } from './registry';
import { extrudeFootprint } from './zone';

/** Merge size of the backdrop meshes, metres. */
export const TILE = 256;

export type BackdropItem = { kind: 'building'; f: Footprint } | { kind: 'landmark'; l: Landmark };

export interface BackdropPlan {
  footprints: Footprint[];
  landmarks: Landmark[];
  /** "tx,tz" -> items whose reference point lies in that 256 m tile. */
  tiles: Map<string, BackdropItem[]>;
}

/** Messages from the backdrop worker. */
export type BackdropMsg =
  | { t: 'plan'; expected: number }
  | { t: 'tile'; tile: [number, number]; mesh: MeshBuffers; items: BackdropItemRange[] }
  | { t: 'done' };

export function tileKey(tile: [number, number]): string {
  return `${tile[0]},${tile[1]}`;
}

export function tileOf(x: number, z: number): [number, number] {
  return [Math.floor(x / TILE), Math.floor(z / TILE)];
}

/** Everything the backdrop draws: OSM buildings no landmark replaced and no zone owns, plus the backdrop landmarks. */
export function planBackdrop(all: Footprint[]): BackdropPlan {
  const footprints = backdropFootprints(all);
  const landmarks = BACKDROP_LANDMARKS;
  const tiles = new Map<string, BackdropItem[]>();
  const add = (x: number, z: number, item: BackdropItem) => {
    const k = tileKey(tileOf(x, z));
    const list = tiles.get(k);
    if (list) list.push(item);
    else tiles.set(k, [item]);
  };
  for (const f of footprints) {
    let sx = 0, sz = 0;
    for (const [x, z] of f.outer) {
      sx += x;
      sz += z;
    }
    add(sx / f.outer.length, sz / f.outer.length, { kind: 'building', f });
  }
  for (const l of landmarks) {
    const [x, z] = project(l.placement.lat, l.placement.lon);
    add(x, z, { kind: 'landmark', l });
  }
  return { footprints, landmarks, tiles };
}

// A landmark's grid only allocates the chunks it touches, so a generous box costs nothing. Benjamin Sheares is the
// widest (about +-510 m x, +-570 m z); skywaters the tallest (190 m).
const LANDMARK_HALF = 700;
const LANDMARK_Y: [number, number] = [-8, 260];

function buildLandmark(l: Landmark): MeshBuffers {
  const vs = BACKDROP.voxel;
  const [x, z] = project(l.placement.lat, l.placement.lon);
  const grid = new SparseGrid(
    vs,
    [Math.floor(x) - LANDMARK_HALF, LANDMARK_Y[0], Math.floor(z) - LANDMARK_HALF],
    [2 * LANDMARK_HALF / vs, (LANDMARK_Y[1] - LANDMARK_Y[0]) / vs, 2 * LANDMARK_HALF / vs],
  );
  l.build(new VoxelWriter(grid, [x, 0, z], l.placement.rotY));
  return meshGrid(grid);
}

function buildBuilding(f: Footprint): MeshBuffers {
  const vs = BACKDROP.voxel;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of f.outer) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  const y0 = Math.round(LEVELS.land + f.minHeight);
  const top = Math.max(y0 + 1, Math.round(LEVELS.land + f.height));
  const gx = Math.floor(x0) - 1;
  const gz = Math.floor(z0) - 1;
  const grid = new SparseGrid(vs, [gx, y0, gz], [Math.ceil(x1) + 2 - gx, top - y0, Math.ceil(z1) + 2 - gz]);
  const wall = facadeMaterial(f);
  extrudeFootprint(grid, f, y0, top, wall, roofMaterial(f, wall));
  return meshGrid(grid);
}

/** Concatenates meshes (positions are already world metres). */
export function mergeMeshes(meshes: MeshBuffers[]): MeshBuffers {
  let nv = 0, ni = 0;
  for (const m of meshes) {
    nv += m.positions.length / 3;
    ni += m.indices.length;
  }
  const positions = new Float32Array(nv * 3);
  const normals = new Int8Array(nv * 3);
  const colors = new Uint8Array(nv * 4);
  const indices = new Uint32Array(ni);
  let v = 0, i = 0;
  for (const m of meshes) {
    positions.set(m.positions, v * 3);
    normals.set(m.normals, v * 3);
    colors.set(m.colors, v * 4);
    for (let k = 0; k < m.indices.length; k++) indices[i + k] = m.indices[k] + v;
    v += m.positions.length / 3;
    i += m.indices.length;
  }
  return { positions, normals, colors, indices };
}

export function buildItem(item: BackdropItem): MeshBuffers {
  return item.kind === 'building' ? buildBuilding(item.f) : buildLandmark(item.l);
}

/** The backdrop item a plan entry belongs to: every polygon of one OSM id shares `osm:<id>`. */
export function itemId(item: BackdropItem): BackdropItemId {
  return item.kind === 'building' ? `osm:${item.f.osm}` : `landmark:${item.l.id}`;
}

function meshBounds(m: MeshBuffers): { min: Vec3; max: Vec3 } {
  const p = m.positions;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = p[i + a];
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
  }
  return { min, max };
}

/**
 * Meshes one tile's items and merges them with each id's triangles contiguous: one range per id, in index order, so the
 * ranges partition `mesh.indices` exactly. Items that mesh to nothing get no range.
 */
export function buildTile(items: BackdropItem[]): { mesh: MeshBuffers; items: BackdropItemRange[] } {
  const groups = new Map<BackdropItemId, BackdropItem[]>();
  for (const item of items) {
    const id = itemId(item);
    const list = groups.get(id);
    if (list) list.push(item);
    else groups.set(id, [item]);
  }
  const parts: MeshBuffers[] = [];
  const ranges: BackdropItemRange[] = [];
  let start = 0;
  for (const [id, members] of groups) {
    const meshes = members.map(buildItem).filter((m) => m.indices.length > 0);
    if (meshes.length === 0) continue;
    const part = meshes.length === 1 ? meshes[0] : mergeMeshes(meshes);
    ranges.push({ id, start, count: part.indices.length, ...meshBounds(part) });
    start += part.indices.length;
    parts.push(part);
  }
  return { mesh: mergeMeshes(parts), items: ranges };
}

/**
 * Generates the whole backdrop tile by tile: one small 1 m grid per building or landmark, meshed and dropped, the
 * meshes merged per 256 m tile. Posts a plan first so the page knows how many tiles to expect.
 */
export function buildBackdrop(
  all: Footprint[],
  post: (msg: BackdropMsg, transfer?: ArrayBuffer[]) => void,
): { tiles: number; buildings: number; landmarks: number } {
  const plan = planBackdrop(all);
  post({ t: 'plan', expected: plan.tiles.size });
  for (const [key, items] of plan.tiles) {
    const [tx, tz] = key.split(',').map(Number) as [number, number];
    const { mesh, items: ranges } = buildTile(items);
    post({ t: 'tile', tile: [tx, tz], mesh, items: ranges }, [mesh.positions.buffer, mesh.normals.buffer, mesh.colors.buffer, mesh.indices.buffer] as ArrayBuffer[]);
  }
  post({ t: 'done' });
  return { tiles: plan.tiles.size, buildings: plan.footprints.length, landmarks: plan.landmarks.length };
}
