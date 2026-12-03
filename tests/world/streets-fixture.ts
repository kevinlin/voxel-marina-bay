import { unproject } from '../../src/geo/project';
import type { Footprint, GroundData, Vec2 } from '../../src/types';
import type { OsmElement } from '../../src/world/osm';
import type { OsmNode } from '../../src/world/streets';

const points: Record<number, Vec2> = {
  1: [0, 0], 2: [40, 0], 3: [90, 0], 4: [120, 0], 5: [158, 0], 6: [200, 0],
  7: [40, 40], 8: [120, -25], 9: [120, 40], 10: [25, 0], 11: [25, 20],
  20: [0, 65], 21: [100, 65], 22: [0, 77], 23: [100, 77],
  30: [140, 90], 31: [152, 98], 32: [152, 112], 33: [140, 120], 34: [128, 112], 35: [128, 98],
  36: [140, 55], 37: [169, 140], 38: [101, 135],
  40: [200, 65], 41: [240, 65], 42: [280, 65], 43: [240, 32], 44: [240, 105],
  50: [180, 156], 51: [260, 156], 60: [335, 32], 61: [440, 61],
  70: [323, 167], 71: [323, 215],
};

const location = ([x, z]: Vec2) => {
  const [lat, lon] = unproject(x, z);
  return { lat, lon };
};

function way(id: number, nodes: number[], tags: Record<string, string>): OsmElement {
  return { type: 'way', id, nodes, tags, geometry: nodes.map((node) => location(points[node])) };
}

export const ways = [
  way(100, [1, 10, 2, 3, 4, 5, 6], { highway: 'primary', lanes: '4' }),
  way(101, [7, 2], { highway: 'residential', lanes: '2' }),
  way(102, [8, 4, 9], { highway: 'secondary', lanes: '2' }),
  way(103, [10, 11], { highway: 'service' }),
  way(104, [20, 21], { highway: 'primary', oneway: 'yes', lanes: '2' }),
  way(105, [22, 23], { highway: 'primary', oneway: '-1', lanes: '2' }),
  way(106, [30, 31, 32, 33, 34, 35, 30], { highway: 'secondary', junction: 'roundabout' }),
  way(107, [36, 30], { highway: 'secondary' }),
  way(108, [33, 37], { highway: 'secondary' }),
  way(109, [38, 34], { highway: 'residential' }),
  way(110, [40, 41, 42], { highway: 'secondary', lanes: '2' }),
  way(111, [43, 41, 44], { highway: 'secondary', lanes: '2' }),
  way(112, [50, 51], { highway: 'footway' }),
  way(113, [60, 61], { highway: 'tertiary', width: '9' }),
  way(114, [70, 71], { highway: 'residential' }),
];

export const nodes: OsmNode[] = [
  { id: 4, ...location(points[4]), tags: { highway: 'traffic_signals' } },
  { id: 3, ...location(points[3]), tags: { highway: 'crossing', crossing: 'zebra' } },
  { id: 552, ...location([159, 0.2]), tags: { highway: 'crossing', crossing: 'traffic_signals' } },
];

export const ground: Pick<GroundData, 'land' | 'parks' | 'construction'> = {
  land: [{
    outer: [[-20, -35], [405, -35], [360, 235], [-20, 235]],
    holes: [[[306, 178], [333, 178], [333, 204], [306, 204]]],
  }],
  parks: [{ outer: [[170, 140], [272, 140], [272, 170], [170, 170]], holes: [] }],
  construction: [{ outer: [[256, 164], [290, 164], [290, 188], [256, 188]], holes: [] }],
};

export const buildings: Footprint[] = [{
  osm: 'way/991', kind: 'building', minHeight: 0, height: 10, seed: 0,
  outer: [[-4, 7.4], [30, 7.4], [30, 11], [-4, 11]], holes: [],
}];
