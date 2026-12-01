import { describe, expect, it } from 'vitest';
import { GRID, LEVELS } from '../../src/config';
import { project } from '../../src/geo/project';
import { HERO_LANDMARKS } from '../../src/landmarks/towers/index';
import { tower } from '../../src/landmarks/towers/kit';
import { TOWERS } from '../../src/landmarks/towers/raffles-city';
import type { Vec2, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';
import { pointInPolygon } from '../../src/world/ground';

const ids = ['swissotel-stamford', 'fairmont-singapore', 'raffles-city-tower', 'raffles-city-podium', 'south-beach-north', 'south-beach-south'];
const heights = [['swissotel-stamford', 226], ['raffles-city-tower', 158], ['south-beach-north', 218], ['south-beach-south', 218]] as const;
const southBeach = ['south-beach-north', 'south-beach-south'] as const;

function config(id: string) {
  const c = TOWERS.find((t) => t.id === id);
  expect(c, id).toBeDefined();
  return c!;
}

function emptyGrid(size: number): SparseGrid {
  return new SparseGrid(size, GRID.min, GRID.max.map((v, i) => (v - GRID.min[i]) / size) as Vec3);
}

function build(id: string, size: number): { grid: SparseGrid; origin: Vec2 } {
  const landmark = HERO_LANDMARKS.find((l) => l.id === id);
  expect(landmark, id).toBeDefined();
  const { lat, lon, rotY } = landmark!.placement;
  const [x, z] = project(lat, lon);
  const grid = emptyGrid(size);
  landmark!.build(new VoxelWriter(grid, [x, 0, z], rotY));
  return { grid, origin: [x, z] };
}

/** Height of the top solid voxel above land. */
function topOf(grid: SparseGrid): number {
  return grid.toMetres(grid.bounds()!.max)[1] + grid.voxelSize - LEVELS.land;
}

/** World (x, z) centres of the solid cells in the layer `height` m above land. */
function layer(grid: SparseGrid, height: number): Vec2[] {
  const y = Math.floor((LEVELS.land + height - grid.origin[1]) / grid.voxelSize);
  const { min, max } = grid.bounds()!;
  const half = grid.voxelSize / 2;
  const cells: Vec2[] = [];
  for (let z = min[2]; z <= max[2]; z++) {
    for (let x = min[0]; x <= max[0]; x++) {
      if (!grid.get(x, y, z)) continue;
      const [wx, , wz] = grid.toMetres([x, y, z]);
      cells.push([wx + half, wz + half]);
    }
  }
  expect(cells.length).toBeGreaterThan(0);
  return cells;
}

/** Silhouette radius about `centre`: the farthest cell in each 5 degree wedge between the angles (degrees, from +x toward +z). */
function silhouette(cells: Vec2[], [cx, cz]: Vec2, from: number, to: number): number[] {
  const wedges = new Map<number, number>();
  for (const [x, z] of cells) {
    const angle = Math.atan2(z - cz, x - cx) * 180 / Math.PI;
    if (angle < from || angle >= to) continue;
    const wedge = Math.floor(angle / 5);
    wedges.set(wedge, Math.max(wedges.get(wedge) ?? 0, Math.hypot(x - cx, z - cz)));
  }
  return [...wedges.values()];
}

/** Solid 0.5 m cells in the top `band` m of the tower section ÷ cells whose centres lie inside its outline there. */
function solidFraction(id: string, band: number): number {
  const c = config(id);
  const { grid, origin: [ox, oz] } = build(id, 0.5);
  const size = grid.voxelSize;
  const top = c.sections[0].top + (c.crown.kind === 'frame' ? c.crown.rise : 0);
  const outline = c.sections[0].outline;
  const xs = outline.outer.map((p) => p[0]), zs = outline.outer.map((p) => p[1]);
  const [x0, , z0] = grid.toVoxel([ox + Math.min(...xs), 0, oz + Math.min(...zs)]);
  const [x1, , z1] = grid.toVoxel([ox + Math.max(...xs), 0, oz + Math.max(...zs)]);
  const y0 = Math.floor((LEVELS.land + top - band - grid.origin[1]) / size);
  const y1 = Math.floor((LEVELS.land + top - grid.origin[1]) / size);
  let inside = 0, solid = 0;
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const [wx, , wz] = grid.toMetres([x, 0, z]);
      if (!pointInPolygon(outline, wx + size / 2 - ox, wz + size / 2 - oz)) continue;
      for (let y = y0; y < y1; y++) {
        inside++;
        if (grid.get(x, y, z) !== M.Air) solid++;
      }
    }
  }
  expect(inside).toBeGreaterThan(0);
  return solid / inside;
}

describe('Raffles City and South Beach towers', () => {
  it.each(heights)('%s reaches %d m above land', (id, height) => {
    expect(Math.abs(topOf(build(id, 1).grid) - height)).toBeLessThanOrEqual(2);
  });

  it('Swissôtel is a near-cylinder: at mid-height the radius from the centre varies under 15 %', () => {
    const cells = layer(build('swissotel-stamford', 1).grid, 113);
    const centre: Vec2 = [cells.reduce((sum, c) => sum + c[0], 0) / cells.length, cells.reduce((sum, c) => sum + c[1], 0) / cells.length];
    const radii = silhouette(cells, centre, -180, 180);
    expect(radii).toHaveLength(72);
    const mean = radii.reduce((sum, r) => sum + r, 0) / radii.length;
    expect(mean).toBeGreaterThan(20);
    expect((Math.max(...radii) - Math.min(...radii)) / mean).toBeLessThan(0.15);
  });

  it('Fairmont ends in a half cylinder', () => {
    // The eastern lobe of the OSM outline lies on a circle of about 24.5 m about this world point.
    const radii = silhouette(layer(build('fairmont-singapore', 1).grid, 44), [-748.75, -1150], -30, 135);
    expect(radii).toHaveLength(33);
    const mean = radii.reduce((sum, r) => sum + r, 0) / radii.length;
    expect(mean).toBeGreaterThan(23);
    expect(mean).toBeLessThan(26);
    for (const r of radii) expect(Math.abs(r - mean)).toBeLessThanOrEqual(1.5);
  });

  it.each(southBeach)('%s has an open frame crown: the top 10 m is under 50 % solid', (id) => {
    expect(solidFraction(id, 10)).toBeLessThan(0.5);
  });

  it('the South Beach canopy is carried by one tower config', () => {
    const canopies = TOWERS.flatMap((t) => (t.custom ?? []).filter((part) => part.overhang).map((part) => ({ id: t.id, part })));
    expect(canopies.map((c) => c.id)).toEqual(['south-beach-south']);
    // Built alone, the canopy has its own anchored columns and a roof over the walkway.
    const south = config('south-beach-south');
    const own = tower({ ...south, sections: [], logos: [], custom: [canopies[0].part] });
    const grid = emptyGrid(1);
    const [x, z] = project(own.placement.lat, own.placement.lon);
    own.build(new VoxelWriter(grid, [x, 0, z], own.placement.rotY));
    let anchors = 0, roof = 0;
    for (const key of grid.chunkKeys()) {
      const [cx, cy, cz] = grid.unkey(key);
      const data = grid.getChunk(cx, cy, cz)!;
      for (let i = 0; i < data.length; i++) {
        if (data[i] === M.Anchor) anchors++;
        else if (data[i] && grid.origin[1] + (cy * 32 + ((i >> 5) & 31)) * grid.voxelSize > LEVELS.land + 4) roof++;
      }
    }
    expect(anchors).toBeGreaterThanOrEqual(4);
    expect(roof).toBeGreaterThan(200);
  });

  it('every tower in the task is registered in HERO_LANDMARKS', () => {
    expect(HERO_LANDMARKS.map((l) => l.id)).toEqual(expect.arrayContaining(ids));
  });
});
