import { project } from '../../geo/project';
import type { Landmark, Polygon, Vec2 } from '../../types';
import { TOWERS as collyerQuay } from './collyer-quay';
import { tower } from './kit';
import { TOWERS as marinaCentre } from './marina-centre';
import { TOWERS as marinaSouth } from './marina-south';
import { TOWERS as rafflesCity } from './raffles-city';
import { TOWERS as rafflesPlace } from './raffles-place';

const towers = [...marinaSouth, ...collyerQuay, ...rafflesPlace, ...marinaCentre, ...rafflesCity];

/** Hand-built hero buildings (backdrop layer), one per tower, made by the tower kit from the group configs. */
export const HERO_LANDMARKS: Landmark[] = towers.map(tower);

/** Hero section outlines in world metres, including holes, without rasterising the towers. */
export const HERO_CUTS: readonly Polygon[] = towers.flatMap(({ origin, sections }) => {
  const [x, z] = project(origin.lat, origin.lon);
  const world = (ring: Vec2[]): Vec2[] => ring.map(([lx, lz]) => [x + lx, z + lz]);
  return sections.map(({ outline }) => ({ outer: world(outline.outer), holes: outline.holes.map(world) }));
});
