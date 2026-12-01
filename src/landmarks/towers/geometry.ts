import { BACKDROP, LEVELS, ZONE } from '../../config';
import { project } from '../../geo/project';
import type { Vec2, Vec3 } from '../../types';
import { SparseGrid } from '../../voxel/grid';
import type { LogoRect, Surface } from '../../voxel/materials';
import { VoxelWriter, type ColumnProfile } from '../../voxel/writer';
import { pointInPolygon, rectOf, ringArea } from '../../world/ground';
import { CONCRETE, shellCell } from '../../world/shell';
import type { FacadeFamily, PartWriter, Polygon, Section, TowerConfig } from './types';

const DEG = Math.PI / 180;
const ANCHOR = 1;
const LOGO_FACE_CUTOFF = Math.cos(75 * DEG);

// Base substrate colours from the frozen C0 table, needed while that table is being assembled.
const baseColour: Record<Surface['base'], Surface['rgb']> = {
  Air: [0, 0, 0], Anchor: [92, 88, 82], Concrete: [178, 170, 158], Steel: [96, 102, 110],
  Glass: [120, 148, 168], Frame: [44, 48, 54], Stone: [150, 146, 140], White: [236, 236, 232],
  Foliage: [72, 130, 60], Paving: [190, 190, 186], Roof: [118, 112, 108], Trunk: [64, 52, 44],
  Soil: [110, 90, 70], MbsGlass: [120, 148, 168], SkyPark: [236, 236, 232], ArtSkin: [236, 236, 232],
  EspFin: [150, 146, 140], HelixSteel: [96, 102, 110], Supertree: [72, 130, 60],
};
const variantBase: Partial<Record<Surface['base'], Surface['base']>> = {
  MbsGlass: 'Glass', SkyPark: 'White', ArtSkin: 'White', EspFin: 'Stone', HelixSteel: 'Steel', Supertree: 'Foliage',
};

export function toLocal(p: Polygon, origin: TowerConfig['origin']): Polygon {
  const [x, z] = project(origin.lat, origin.lon);
  const local = (ring: Vec2[]): Vec2[] => ring.map(([wx, wz]) => [wx - x, wz - z]);
  return { outer: local(p.outer), holes: p.holes.map(local) };
}

export function wallBucket(angle: number): number {
  return ((Math.round(angle / 15) * 15 % 180) + 180) % 180;
}

type Edge = { a: Vec2; b: Vec2; length: number; u: Vec2; outward: Vec2; bucket: number };

export function outlineEdges(p: Polygon): Edge[] {
  return [p.outer, ...p.holes].flatMap((ring, i) => {
    const edges: Edge[] = [];
    // Orient the boundary with solid on the right, including along courtyard walls.
    const oriented = (ringArea(ring) > 0) === (i === 0) ? ring : ring.slice().reverse();
    for (let j = 0; j < oriented.length; j++) {
      const a = oriented[j], b = oriented[(j + 1) % oriented.length];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const length = Math.hypot(dx, dz);
      if (length === 0) continue;
      const u: Vec2 = [dx / length, dz / length];
      edges.push({ a, b, length, u, outward: [u[1], -u[0]], bucket: wallBucket(Math.atan2(dz, dx) / DEG) });
    }
    return edges;
  });
}

export function nearestEdge(edges: Edge[], x: number, z: number): { edge: Edge; distance2: number } {
  let closest = edges[0];
  let distance2 = Infinity;
  for (const edge of edges) {
    const dx = x - edge.a[0], dz = z - edge.a[1];
    const t = Math.max(0, Math.min(edge.length, dx * edge.u[0] + dz * edge.u[1]));
    const distance = (dx - t * edge.u[0]) ** 2 + (dz - t * edge.u[1]) ** 2;
    if (distance < distance2) {
      distance2 = distance;
      closest = edge;
    }
  }
  return { edge: closest, distance2 };
}

function sectionShape(outline: Polygon) {
  const bounds = rectOf(outline.outer);
  const edges = outlineEdges(outline);
  let area2 = 0, cx = 0, cz = 0;
  for (const { a, b } of edges) {
    const cross = a[0] * b[1] - a[1] * b[0];
    area2 += cross;
    cx += (a[0] + b[0]) * cross;
    cz += (a[1] + b[1]) * cross;
  }
  const centre: Vec2 = area2 > 0 ? [cx / (3 * area2), cz / (3 * area2)] : [(bounds.x0 + bounds.x1) / 2, (bounds.z0 + bounds.z1) / 2];
  return { ...bounds, outline, edges, centre, coreRadius2: 0.18 ** 2 * area2 / 2 };
}

type Shape = ReturnType<typeof sectionShape>;
type Resolve = (name: string) => number;

function contains(shape: Shape, x: number, z: number, inset: number): boolean {
  return pointInPolygon(shape.outline, x, z) && (inset <= 0 || nearestEdge(shape.edges, x, z).distance2 >= inset ** 2);
}

function facadeName(facade: string, bucket: number): string {
  return Object.hasOwn(baseColour, facade) ? facade : `${facade}@${bucket}`;
}

function paintBand(
  w: VoxelWriter, shape: Shape, y0: number, y1: number, inset: number,
  sample: (x: number, y: number, z: number) => number,
): void {
  if (y1 <= y0 || shape.x1 - shape.x0 <= inset * 2 || shape.z1 - shape.z0 <= inset * 2) return;
  w.fill([shape.x0 + inset, y0, shape.z0 + inset], [shape.x1 - inset, y1, shape.z1 - inset],
    ([x, y, z]) => sample(x, y, z));
}

function drawShell(
  w: VoxelWriter, shape: Shape, base: number, from: number, to: number, inset: number,
  section: Section, id: Resolve, footing: boolean,
): void {
  const size = w.voxelSize;
  const y0 = Math.round((LEVELS.land + base) / size) * size;
  const y1 = Math.round((LEVELS.land + to) / size) * size;
  const bottom = Math.round((LEVELS.land + from) / size) * size;
  const top = Math.round((y1 - y0) / size) - 1;
  if (y1 <= bottom || shape.x1 - shape.x0 <= inset * 2 || shape.z1 - shape.z0 <= inset * 2) return;
  const storey = Math.round(4 / size);
  // Keep the skin and slabs one metre thick when a hero swaps to the finer grid.
  const courses = Math.max(1, Math.round(BACKDROP.voxel / size));
  const roof = id('Roof');
  const walls = new Map(shape.edges.map((edge) => [edge, id(facadeName(section.facade, edge.bucket))]));
  const profiles = new Map<number, ColumnProfile>();
  const interior = (x: number, z: number, step: number) =>
    contains(shape, x - step, z, inset) && contains(shape, x + step, z, inset)
    && contains(shape, x, z - step, inset) && contains(shape, x, z + step, inset);
  const min: Vec3 = [shape.x0 + inset, footing ? bottom - size : bottom, shape.z0 + inset];
  const max: Vec3 = [shape.x1 - inset, y1, shape.z1 - inset];
  w.fillColumns(min, max, (x, z, ys) => {
    if (!contains(shape, x, z, inset)) return;
    const edge = !!section.solid || !interior(x, z, size) || (courses > 1 && !interior(x, z, courses * size));
    const core = (x - shape.centre[0]) ** 2 + (z - shape.centre[1]) ** 2 <= shape.coreRadius2;
    const wall = edge ? walls.get(nearestEdge(shape.edges, x, z).edge)! : 0;
    // Skin profiles depend on the facade material. Interior profiles depend on whether the column is in the core.
    const key = edge ? wall : core ? -1 : -2;
    let profile = profiles.get(key);
    if (!profile) {
      const layers = [];
      for (let layer = 0; layer < ys.length; layer++) {
        const y = ys[layer];
        const level = Math.floor((y - y0) / size);
        const remainder = level % storey;
        const course = level > top - courses ? top : remainder < courses ? level - remainder : level;
        const material = y < bottom ? ANCHOR : shellCell(course, top, storey, edge, core, wall, roof);
        if (material > 0) layers.push({ layer, material });
      }
      profile = layers;
      profiles.set(key, profile);
    }
    return profile;
  });
}

function insetAt(section: Section, height: number): number {
  let from = -Infinity, inset = 0;
  for (const step of section.setbacks ?? []) {
    if (step.from <= height && step.from >= from) {
      from = step.from;
      inset = step.inset;
    }
  }
  return inset;
}

function compass(bearing: number): Vec2 {
  return [Math.sin(bearing * DEG), -Math.cos(bearing * DEG)];
}

function framePosts(shape: Shape, inset: number, depth: number): Vec2[] {
  const walls = outlineEdges({ outer: shape.outline.outer, holes: [] });
  const posts: Vec2[] = [];
  for (let i = 0; i < walls.length; i++) {
    const { a, outward: [nx, nz] } = walls[i];
    const [px, pz] = walls[(i + walls.length - 1) % walls.length].outward;
    const divisor = 1 + nx * px + nz * pz;
    if (divisor < 1e-8) continue;
    const shift = (inset + depth / 2) / divisor;
    const post: Vec2 = [a[0] - (nx + px) * shift, a[1] - (nz + pz) * shift];
    if (contains(shape, post[0], post[1], inset)) posts.push(post);
  }
  return posts;
}

function drawCrown(c: TowerConfig['crown'], section: Section, shape: Shape, w: VoxelWriter, id: Resolve): void {
  const start = section.top;
  let inset = insetAt(section, start);
  const roof = id('Roof');
  const base = LEVELS.land + start;
  switch (c.kind) {
    case 'flat':
      return;
    case 'stepped': {
      let from = start;
      for (const step of c.steps) {
        inset += step.inset;
        drawShell(w, shape, from, from, from + step.rise, inset, section, id, false);
        from += step.rise;
      }
      return;
    }
    case 'disc': {
      const [x, z] = shape.centre;
      if (c.at > start) {
        w.cylinder([x, base, z], Math.min(c.radius, Math.sqrt(shape.coreRadius2)), c.at - start, id('Concrete'));
      }
      w.cylinder([x, LEVELS.land + c.at, z], c.radius, c.thickness, roof);
      return;
    }
    case 'pyramid': {
      const peak = LEVELS.land + c.apex;
      const [cx, cz] = shape.centre;
      paintBand(w, shape, base, peak, inset, (x, y, z) => {
        const scale = (peak - y) / (peak - base);
        return contains(shape, x, z, inset) && contains(shape, cx + (x - cx) / scale, cz + (z - cz) / scale, inset) ? roof : 0;
      });
      return;
    }
    case 'sloped':
    case 'arc': {
      const [nx, nz] = compass(c.bearing);
      const depths = shape.outline.outer.map(([x, z]) => x * nx + z * nz);
      const spans = shape.outline.outer.map(([x, z]) => x * nz - z * nx);
      const back = Math.min(...depths), front = Math.max(...depths);
      const left = Math.min(...spans), right = Math.max(...spans);
      const size = w.voxelSize;
      const topAt = (x: number, z: number): number => {
        if (x < shape.x0 + inset || x >= shape.x1 - inset || z < shape.z0 + inset || z >= shape.z1 - inset
          || !contains(shape, x, z, inset)) return base;
        const depth = (x * nx + z * nz - back) / (front - back);
        const across = 2 * (x * nz - z * nx - left) / (right - left) - 1;
        const profile = c.kind === 'arc' ? depth * (1 - across ** 2) : depth;
        return base + c.rise * profile;
      };
      let lastX = NaN, lastZ = NaN;
      let top = base, wallFrom = base, wall = roof;
      paintBand(w, shape, base, base + c.rise, inset, (x, y, z) => {
        if (lastX !== x || lastZ !== z) {
          lastX = x;
          lastZ = z;
          top = topAt(x, z);
          if (top > base) {
            // The shortest lateral neighbour sets the first course with an exposed vertical face.
            wallFrom = Math.min(topAt(x - size, z), topAt(x + size, z), topAt(x, z - size), topAt(x, z + size));
            if (wallFrom < top) wall = id(facadeName(section.facade, nearestEdge(shape.edges, x, z).edge.bucket));
          }
        }
        return y < top ? (y >= wallFrom ? wall : roof) : 0;
      });
      return;
    }
    case 'frame':
    case 'garden': {
      const depth = c.kind === 'frame' ? c.depth : 1;
      const material = c.kind === 'frame' ? id('Steel') : id('Foliage');
      const posts = c.kind === 'frame' ? framePosts(shape, inset, depth) : [];
      paintBand(w, shape, base, base + c.rise, inset, (x, y, z) => {
        if (!contains(shape, x, z, inset)) return 0;
        const border = nearestEdge(shape.edges, x, z).distance2 <= (inset + depth) ** 2;
        const post = posts.some(([px, pz]) => (x - px) ** 2 + (z - pz) ** 2 <= (depth / 2) ** 2);
        return border && (c.kind === 'garden' || post || y >= base + c.rise - depth) ? material : 0;
      });
      return;
    }
  }
}

function namedWriter(w: VoxelWriter, id: Resolve): PartWriter {
  return {
    at: (offset, angle) => namedWriter(w.at(offset, angle), id),
    box: (min, max, name) => w.box(min, max, id(name)),
    prism: (poly, y0, y1, name, opts) => w.prism(poly, y0, y1, id(name), opts),
    cylinder: (base, radius, height, name, opts) => w.cylinder(base, radius, height, id(name), opts),
    sphere: (centre, radius, name) => w.sphere(centre, radius, id(name)),
    tube: (a, b, radius, name) => w.tube(a, b, radius, id(name)),
    fill: (min, max, inside) => w.fill(min, max, (p) => {
      const name = inside(p);
      return name === 0 ? 0 : id(name);
    }),
  };
}

/** Shared by landmark builds and tightly clipped substrate probes. */
export function drawTower(c: TowerConfig, w: VoxelWriter, id: Resolve): void {
  const shapes = c.sections.map((section) => sectionShape(section.outline));
  c.sections.forEach((section, i) => {
    const breaks = [section.base, ...new Set((section.setbacks ?? [])
      .map((step) => step.from).filter((y) => y > section.base && y < section.top)), section.top].sort((a, b) => a - b);
    for (let j = 0; j + 1 < breaks.length; j++) {
      const from = breaks[j];
      drawShell(w, shapes[i], section.base, from, breaks[j + 1], insetAt(section, from), section, id, j === 0 && from === 0);
    }
  });
  const i = c.crown.section ?? c.sections.length - 1;
  if (c.sections[i]) drawCrown(c.crown, c.sections[i], shapes[i], w, id);
  if (c.custom?.length) {
    const parts = namedWriter(w.at([0, LEVELS.land, 0]), id);
    for (const part of c.custom) part.build(parts);
  }
}

function logoRect(
  origin: TowerConfig['origin'], midpoint: Vec2, outward: Vec2, centre: number, width: number, aspect: number,
): Omit<LogoRect, 'wall'> {
  const [x, z] = project(origin.lat, origin.lon);
  const height = width / aspect;
  return {
    origin: [x + midpoint[0] - outward[1] * width / 2, LEVELS.land + centre - height / 2, z + midpoint[1] + outward[0] * width / 2],
    width, height, outward,
  };
}

function logoSurface(
  name: string, layer: string, rect: Omit<LogoRect, 'wall'>, wall: string, families: Map<string, Surface>,
): Surface {
  const family = families.get(wall);
  const base = wall as Surface['base'];
  if (!family && !Object.hasOwn(baseColour, wall)) throw new Error(`unknown logo substrate: ${wall}`);
  return {
    name: `${name}@${wall}`, layer, colour: 'absolute',
    base: family?.base ?? variantBase[base] ?? base, rgb: family?.rgb ?? baseColour[base],
    tile: 1, roughness: family?.roughness ?? 0.5, metalness: family?.metalness ?? 0,
    wallAngle: Math.atan2(-rect.outward[0], rect.outward[1]),
    logo: { ...rect, wall },
  };
}

export function logoOnWall(args: {
  name: string; layer: string; origin: TowerConfig['origin']; rotY: number; a: Vec2; b: Vec2;
  centre: number; width: number; aspect: number; substrates: string[];
}): Surface[] {
  const { name, layer, origin, rotY, a, b, centre, width, aspect, substrates } = args;
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const length = Math.hypot(dx, dz);
  if (length === 0) throw new Error(`logo wall has zero length: ${name}`);
  const cos = Math.cos(rotY), sin = Math.sin(rotY);
  const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
  const rect = logoRect(origin, [mx * cos + mz * sin, -mx * sin + mz * cos],
    [(dz * cos - dx * sin) / length, (-dz * sin - dx * cos) / length], centre, width, aspect);
  return [...new Set(substrates)].map((wall) => logoSurface(name, layer, rect, wall, new Map()));
}

function paintBounds(logo: Omit<LogoRect, 'wall'>, pad: number): [Vec3, Vec3] {
  const { origin: [x, y, z], width, height, outward: [nx, nz] } = logo;
  const endX = x + width * nz, endZ = z - width * nx;
  return [[Math.min(x, endX) - pad, y, Math.min(z, endZ) - pad],
    [Math.max(x, endX) + pad, y + height, Math.max(z, endZ) + pad]];
}

export function visitLogo(
  w: VoxelWriter, logo: Omit<LogoRect, 'wall'>, paint: (material: number) => number,
): void {
  const world = w.inWorld();
  const size = world.voxelSize;
  const { origin: [ox, , oz], width, outward: [nx, nz] } = logo;
  const pad = size * Math.max(Math.abs(nx), Math.abs(nz));
  const [min, max] = paintBounds(logo, pad);
  const xStep = Math.sign(nx) * size, zStep = Math.sign(nz) * size;
  world.paint(min, max, ([x, y, z], current) => {
    if (current <= ANCHOR) return -1;
    const dx = x - ox, dz = z - oz;
    const along = dx * nz - dz * nx;
    if (along < 0 || along >= width || Math.abs(dx * nx + dz * nz) > pad + 1e-8) return -1;
    if ((Math.abs(nx) > LOGO_FACE_CUTOFF && !world.materialAt([x + xStep, y, z]))
      || (Math.abs(nz) > LOGO_FACE_CUTOFF && !world.materialAt([x, y, z + zStep]))) return paint(current);
    return -1;
  });
}

function logoSubstrates(c: TowerConfig, rect: Omit<LogoRect, 'wall'>): string[] {
  // Probe only the logo band and its neighbours, using the same raster and grid alignment as the two builds.
  const names = ['Air', 'Anchor', 'Concrete'];
  const ids = new Map(names.map((name, i) => [name, i]));
  const id = (name: string) => {
    let result = ids.get(name);
    if (result === undefined) {
      result = names.length;
      ids.set(name, result);
      names.push(name);
    }
    return result;
  };
  const [x, z] = project(c.origin.lat, c.origin.lon);
  const walls = new Set<string>();
  for (const size of [BACKDROP.voxel, ZONE.voxel]) {
    const [min, max] = paintBounds(rect, size * 2);
    const origin = min.map((v) => Math.floor(v / size) * size) as Vec3;
    const dims = max.map((v, i) => Math.ceil((v - origin[i]) / size)) as Vec3;
    const grid = new SparseGrid(size, origin, dims);
    const w = new VoxelWriter(grid, [x, 0, z]);
    drawTower(c, w, id);
    visitLogo(w, rect, (m) => {
      walls.add(names[m]);
      return -1;
    });
  }
  return [...walls];
}

export function towerSurfaces(families: FacadeFamily[], towers: TowerConfig[]): Surface[] {
  const byName = new Map(families.map((family) => [family.name, family]));
  const facadeRows = new Map<string, Surface>();
  for (const c of towers) {
    for (const section of c.sections) {
      const family = byName.get(section.facade);
      if (!family) continue;
      for (const { bucket } of outlineEdges(section.outline)) {
        const name = facadeName(family.name, bucket);
        if (!facadeRows.has(name)) facadeRows.set(name, { ...family, name, colour: 'absolute', wallAngle: bucket * DEG });
      }
    }
  }

  const rows = [...facadeRows.values()];
  for (const c of towers) {
    c.logos?.forEach((logo, i) => {
      const section = c.sections[logo.section];
      if (!section) throw new Error(`unknown section for logo ${i} on ${c.id}`);
      const [nx, nz] = compass(logo.facing);
      const edges = outlineEdges({ outer: section.outline.outer, holes: [] });
      let best: Edge | undefined;
      let alignment = -Infinity;
      for (const edge of edges) {
        const dot = edge.outward[0] * nx + edge.outward[1] * nz;
        if (dot > alignment + 1e-8 || (Math.abs(dot - alignment) <= 1e-8 && edge.length > best!.length)) {
          best = edge;
          alignment = dot;
        }
      }
      if (!best) throw new Error(`no wall for logo ${i} on ${c.id}`);
      const [wx, wz] = best.outward;
      const along = logo.along ?? 0, inset = insetAt(section, logo.centre);
      const midpoint: Vec2 = [(best.a[0] + best.b[0]) / 2 + along * wz - inset * wx,
        (best.a[1] + best.b[1]) / 2 - along * wx - inset * wz];
      const rect = logoRect(c.origin, midpoint, best.outward, logo.centre, logo.width, logo.aspect);
      for (const wall of logoSubstrates(c, rect)) {
        rows.push(logoSurface(`logo:${c.id}:${i}`, logo.layer, rect, wall, facadeRows));
      }
    });
  }
  return rows;
}
