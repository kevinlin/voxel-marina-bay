import { ZONE } from '../config';
import { artscience } from '../landmarks/artscience';
import { barrage, barragePumpHouse } from '../landmarks/barrage';
import { bridges } from '../landmarks/bridges';
import { skywaters } from '../landmarks/construction';
import { cloudForest, flowerDome } from '../landmarks/domes';
import { esplanade } from '../landmarks/esplanade';
import { flyer } from '../landmarks/flyer';
import { fullerton } from '../landmarks/fullerton';
import { helix } from '../landmarks/helix';
import { ir2Site } from '../landmarks/ir2-site';
import { lauPaSat } from '../landmarks/lau-pa-sat';
import { lvMaison } from '../landmarks/lv-maison';
import { mbs } from '../landmarks/mbs';
import { merlion } from '../landmarks/merlion';
import { nsSquare } from '../landmarks/ns-square';
import { supertrees } from '../landmarks/supertrees';
import { HERO_LANDMARKS } from '../landmarks/towers/index';
import type { Footprint, Landmark, Vec2 } from '../types';
import { M, materialId } from '../voxel/materials';
import { CURTAIN_WALLS } from '../voxel/surfaces/facades';

/**
 * Breakable landmarks (0.5 m voxels, built into the zone grid in this order). MBS is last so that where landmarks
 * overlap it wins: the LV Island Maison pavilion and MBS's Crystal Pavilion podium both draw way/172013197.
 * ArtScience (overlaps nothing) comes after the smaller generators: built first, its petal fills left the shared raster
 * loop slow for every landmark after it (lv-maison 45 -> 153 ms, ir2-site 212 -> 656 ms, about 0.5 s of load).
 */
export const ZONE_LANDMARKS: Landmark[] = [lvMaison, helix, ir2Site, artscience, mbs];

/** Static landmarks (1 m voxels, one small grid each, meshed and discarded). */
export const BACKDROP_LANDMARKS: Landmark[] = [
  esplanade,
  merlion,
  fullerton,
  lauPaSat,
  ...bridges,
  flyer,
  supertrees,
  flowerDome,
  cloudForest,
  barrage,
  barragePumpHouse,
  nsSquare,
  skywaters,
  ...HERO_LANDMARKS,
];

export const ALL_LANDMARKS: Landmark[] = [...ZONE_LANDMARKS, ...BACKDROP_LANDMARKS];

/** Every OSM element ("way/<id>" / "relation/<id>") that some landmark draws itself; never extruded in either layer. */
export const replacedOsm: ReadonlySet<string> = new Set(ALL_LANDMARKS.flatMap((l) => l.placement.replacesOsm));

/** Area centroid of a ring (vertex mean for a degenerate one). */
export function centroidOf(ring: Vec2[]): Vec2 {
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f;
    cx += (ring[j][0] + ring[i][0]) * f;
    cz += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) {
    return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

function inRing(ring: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** True when (x, z) is inside the footprint's outer ring and outside every hole. */
export function inFootprint(f: Footprint, x: number, z: number): boolean {
  if (!inRing(f.outer, x, z)) return false;
  for (const h of f.holes) if (inRing(h, x, z)) return false;
  return true;
}

/**
 * Footprints that are extruded at all: landmark-replaced elements are gone, and a plain `building` outline that has
 * `building:part`s inside it is dropped (the parts carry the real heights; extruding both would fill the parts' gaps).
 */
export function extrudable(all: Footprint[]): Footprint[] {
  const kept = all.filter((f) => !replacedOsm.has(f.osm));
  const parts = kept.filter((f) => f.kind === 'part').map((f) => ({ f, c: centroidOf(f.outer) }));
  return kept.filter((f) => {
    if (f.kind === 'part') return true;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of f.outer) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    for (const { f: p, c } of parts) {
      if (c[0] < x0 || c[0] > x1 || c[1] < z0 || c[1] > z1) continue;
      if (inRing(f.outer, c[0], c[1])) return false;
    }
    return true;
  });
}

/** An OSM building belongs to the zone when its centroid is inside the zone box (x, z). */
export function isZoneOwned(f: Footprint, zone: typeof ZONE = ZONE): boolean {
  const [x, z] = centroidOf(f.outer);
  return x >= zone.min[0] && x <= zone.max[0] && z >= zone.min[2] && z <= zone.max[2];
}

export function zoneFootprints(all: Footprint[], zone: typeof ZONE = ZONE): Footprint[] {
  return extrudable(all).filter((f) => isZoneOwned(f, zone));
}

export function backdropFootprints(all: Footprint[], zone: typeof ZONE = ZONE): Footprint[] {
  return extrudable(all).filter((f) => !isZoneOwned(f, zone));
}

/** The base material an extruded OSM building has always had: glass towers, otherwise a seeded mix of stone, white and concrete. */
function legacyPick(f: Footprint): number {
  const pick = f.seed % 5;
  if (f.height >= 40) return pick === 0 ? M.White : pick === 1 ? M.Stone : M.Glass;
  return pick < 2 ? M.Concrete : pick < 4 ? M.White : M.Stone;
}

const CURTAIN_IDS = CURTAIN_WALLS.map(materialId);

/** Wall material for an extruded OSM building: a facade variant of `legacyPick(f)`, so the gameplay numbers never change. */
export function facadeMaterial(f: Footprint): number {
  switch (legacyPick(f)) {
    case M.Glass:
      return CURTAIN_IDS[f.seed % 3];
    case M.White:
      return materialId(f.height < 12 ? 'Shophouse' : 'Residential');
    case M.Stone:
      return materialId(f.height >= 40 ? 'StoneClad' : 'Masonry');
    default:
      return materialId('Precast');
  }
}

/** Roof layer material; tall curtain walls keep their wall material to the top. */
export function roofMaterial(f: Footprint, wall: number): number {
  return f.height >= 60 && CURTAIN_IDS.includes(wall) ? wall : M.Roof;
}
