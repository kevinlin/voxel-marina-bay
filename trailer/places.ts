// World positions the shot files and the camera checks share. Pure: reads the committed registry and OSM footprints, no browser.
// (A leaf module on purpose: shots.ts imports shots-n.ts and shots-c.ts, so those two must not import shots.ts back at run time.)
import { readFileSync } from 'node:fs';
import { project } from '../src/geo/project';
import { ALL_LANDMARKS } from '../src/world/registry';
import type { Vec3 } from './camera';

/** A registry landmark's placement point in world metres (MBS at the origin), y = 0. */
export function lmPos(id: string): Vec3 {
  const l = ALL_LANDMARKS.find((x) => x.id === id);
  if (!l) throw new Error(`no landmark "${id}" in the registry`);
  const [x, z] = project(l.placement.lat, l.placement.lon);
  return [x, 0, z];
}

/** A building of `public/data/buildings.json`: its outer ring in world metres [x, z] and its height. */
export interface BuildingFootprint {
  name?: string;
  outer: [number, number][];
  height: number;
}

let buildings: readonly BuildingFootprint[] | undefined;
/** Every committed OSM footprint, read once. */
export function buildingFootprints(): readonly BuildingFootprint[] {
  buildings ??= JSON.parse(readFileSync(new URL('../public/data/buildings.json', import.meta.url), 'utf8')) as BuildingFootprint[];
  return buildings;
}
