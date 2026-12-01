import { toLocal } from './geometry';
import { OUTLINES } from './marina-south.outlines';
import type { FacadeFamily, TowerConfig } from './types';

const tower2Way = 'way/116905042';
const tower2Origin = { lat: 1.2795824, lon: 103.8538296 };
// The broad HSBC wall toward the promenade has a 32-degree outward normal.
const tower2Bay = 32;
const residencesWay = 'way/116905045';
const residencesOrigin = { lat: 1.2796599, lon: 103.8551823 };

export const FAMILIES: FacadeFamily[] = [
  { name: 'mbfc-curtain-wall', base: 'Glass', layer: 'mbfc-curtain-wall', rgb: [59, 92, 138], tile: 12, roughness: 0.25, metalness: 0.1 },
  { name: 'mbfc-residential-glass', base: 'Glass', layer: 'mbfc-residential-glass', rgb: [79, 105, 132], tile: 12, roughness: 0.35, metalness: 0.1 },
];

export const TOWERS: TowerConfig[] = [
  {
    id: 'mbfc-t2',
    osm: [tower2Way],
    origin: tower2Origin,
    sections: [{
      outline: toLocal(OUTLINES[tower2Way].polygons[0], tower2Origin),
      base: 0,
      top: 239,
      facade: 'mbfc-curtain-wall',
      setbacks: [{ from: 207, inset: 1.5 }],
    }],
    crown: { kind: 'arc', bearing: tower2Bay, rise: 7 },
    logos: [{ layer: 'logo-hsbc', section: 0, facing: tower2Bay, along: 4, centre: 237.5, width: 25, aspect: 3.716 }],
  },
  {
    id: 'marina-bay-residences',
    osm: [residencesWay],
    origin: residencesOrigin,
    sections: [{
      outline: toLocal(OUTLINES[residencesWay].polygons[0], residencesOrigin),
      base: 0,
      top: 223,
      facade: 'mbfc-residential-glass',
      setbacks: [{ from: 9, inset: 1 }, { from: 200, inset: 3 }],
    }],
    crown: { kind: 'frame', rise: 4, depth: 2 },
  },
];
