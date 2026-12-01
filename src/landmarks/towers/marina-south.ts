import { toLocal } from './geometry';
import { OUTLINES } from './marina-south.outlines';
import type { FacadeFamily, Section, TowerConfig } from './types';

const tower2Way = 'way/116905042';
const tower2Origin = { lat: 1.2795824, lon: 103.8538296 };
// The broad HSBC wall toward the promenade has a 32-degree outward normal.
const tower2Bay = 32;
const residencesWay = 'way/116905045';
const residencesOrigin = { lat: 1.2796599, lon: 103.8551823 };

const tower1Way = 'way/116905040';
const tower1Origin = { lat: 1.2801763, lon: 103.8542115 };
const tower3Way = 'way/116905041';
const tower3Origin = { lat: 1.2789658, lon: 103.8544646 };
const tower3BayWing = 'way/509003527';
const tower3LandWing = 'way/509003529';
const suitesWay = 'way/393092728';
const suitesPodium = 'way/1035284763';
const suitesOrigin = { lat: 1.2802872, lon: 103.8522675 };
const sailMarinaWay = 'way/325793771';
const sailMarinaOrigin = { lat: 1.2812647, lon: 103.8528808 };
const sailParkWay = 'way/325793747';
const sailParkOrigin = { lat: 1.2807589, lon: 103.8529378 };
const asia1Way = 'way/407941850';
const asia1Origin = { lat: 1.2790064, lon: 103.8513509 };
const asia1Parts = [
  'way/407941832', 'way/407941834', 'way/407941835', 'way/407941837', 'way/407941839',
  'way/407941840', 'way/407941841', 'way/407941843', 'way/407941845',
];
const asia2Way = 'way/407941851';
const asia2Origin = { lat: 1.2781207, lon: 103.8508058 };
const asia2Parts = [
  'way/407941833', 'way/407941836', 'way/407941838', 'way/407941842', 'way/407941844',
  'way/407941847', 'way/407941848', 'way/679388852', 'way/1566584724',
];
const rafflesNorthWay = 'way/172915345';
const rafflesNorthOrigin = { lat: 1.2814995, lon: 103.8521235 };
const rafflesSouthWay = 'way/172915347';
const rafflesSouthOrigin = { lat: 1.2809021, lon: 103.8516791 };

const mbfcPodium = 'way/509003525';
const mbfcPodiumOrigin = { lat: 1.2795578, lon: 103.8544091 };
const asiaPodium = 'relation/21584413';
const asiaPodiumOrigin = { lat: 1.2785902, lon: 103.8510313 };
const rafflesPodium = 'way/47345006';
const rafflesPodiumOrigin = { lat: 1.281186, lon: 103.8518994 };

function outline(osm: string, origin: TowerConfig['origin']): Section['outline'] {
  return toLocal(OUTLINES[osm].polygons[0], origin);
}

function asiaSections(way: string, parts: string[], origin: TowerConfig['origin'], base: number): Section[] {
  const facade = 'raffles-vertical-glass';
  // Leave the internal service core hollow below the nine roof bays.
  const angle = 32 * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const shaft: Section['outline']['outer'] = [[-12, -12], [12, -12], [12, 12], [-12, 12]]
    .map(([x, z]) => [x * cos - z * sin, x * sin + z * cos]);
  return [
    {
      outline: { ...outline(way, origin), holes: [shaft] },
      base: 0,
      top: base,
      facade,
      setbacks: [{ from: 12, inset: 0.5 }],
    },
    // The mapped roof bays step down independently behind the square perimeter.
    ...parts.map((part) => ({ outline: outline(part, origin), base, top: OUTLINES[part].height, facade })),
  ];
}

const suitesBase = outline(suitesPodium, suitesOrigin);
const asiaPlaza = outline(asiaPodium, asiaPodiumOrigin);

export const FAMILIES: FacadeFamily[] = [
  { name: 'mbfc-curtain-wall', base: 'Glass', layer: 'mbfc-curtain-wall', rgb: [66, 131, 195], tile: 12, roughness: 0.25, metalness: 0.1 },
  { name: 'mbfc-residential-glass', base: 'Glass', layer: 'mbfc-residential-glass', rgb: [116, 133, 149], tile: 12, roughness: 0.35, metalness: 0.1 },
  { name: 'sail-residential-glass', base: 'Glass', layer: 'sail-residential-glass', rgb: [139, 162, 181], tile: 12, roughness: 0.32, metalness: 0.1 },
  { name: 'raffles-vertical-glass', base: 'Glass', layer: 'raffles-vertical-glass', rgb: [70, 101, 107], tile: 12, roughness: 0.28, metalness: 0.1 },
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
  {
    id: 'mbfc-t1',
    osm: [tower1Way],
    origin: tower1Origin,
    sections: [{
      outline: outline(tower1Way, tower1Origin),
      base: 0,
      top: 174,
      facade: 'mbfc-curtain-wall',
      setbacks: [
        { from: 10, inset: 1 }, { from: 151, inset: 2 },
        { from: 165, inset: 3.5 }, { from: 170, inset: 0 },
      ],
    }],
    crown: { kind: 'sloped', bearing: 32, rise: 18 },
    logos: [{ layer: 'logo-standard-chartered', section: 0, facing: 110, along: 6, centre: 181, width: 22, aspect: 2.544 }],
  },
  {
    id: 'mbfc-t3',
    osm: [tower3Way, 'way/509003526', tower3BayWing, 'way/509003528', tower3LandWing],
    origin: tower3Origin,
    sections: [
      { outline: outline(tower3Way, tower3Origin), base: 0, top: 218, facade: 'mbfc-curtain-wall', setbacks: [{ from: 15, inset: 0.5 }] },
      ...[tower3BayWing, tower3LandWing].map((way) => ({
        outline: outline(way, tower3Origin),
        base: 218,
        top: OUTLINES[way].height,
        facade: 'mbfc-curtain-wall',
        setbacks: [{ from: 228, inset: 2 }, { from: 232, inset: 0 }],
      })),
    ],
    crown: { kind: 'flat' },
    // Use the longer segment of the nearly collinear bay wall as the sign's datum.
    logos: [{ layer: 'logo-dbs', section: 1, facing: 97.65, along: 13, centre: 234.5, width: 18, aspect: 3.357 }],
  },
  {
    id: 'marina-bay-suites',
    osm: [suitesWay, suitesPodium],
    origin: suitesOrigin,
    sections: [
      {
        // The overhanging corner is an open colonnade in the 2024 street photos.
        outline: { ...suitesBase, outer: suitesBase.outer.filter((_, i) => i !== 1 && i !== 2) },
        base: 0,
        top: 16,
        facade: 'Concrete',
      },
      { outline: suitesBase, base: 16, top: 19, facade: 'Concrete' },
      {
        outline: outline(suitesWay, suitesOrigin),
        base: 19,
        top: 216,
        facade: 'mbfc-residential-glass',
        setbacks: [
          { from: 89, inset: 1 }, { from: 93, inset: 0 },
          { from: 151, inset: 1 }, { from: 155, inset: 0 },
          { from: 208, inset: 0.5 },
        ],
      },
    ],
    crown: { kind: 'sloped', bearing: 349, rise: 11 },
    custom: [{
      name: 'entrance-colonnade',
      build(p) {
        for (const [x, z] of [[33, 5], [32, 13], [25, 20], [18, 26]]) {
          p.box([x - 0.75, -1, z - 0.75], [x + 0.75, 17, z + 0.75], 'Concrete');
        }
      },
    }],
  },
  {
    id: 'the-sail-marina-bay',
    osm: [sailMarinaWay, 'way/1201220123'],
    origin: sailMarinaOrigin,
    sections: [{
      outline: outline(sailMarinaWay, sailMarinaOrigin),
      base: 0,
      top: 213,
      facade: 'sail-residential-glass',
      setbacks: [{ from: 9, inset: 0.5 }],
    }],
    crown: { kind: 'sloped', bearing: 123, rise: 32 },
  },
  {
    id: 'the-sail-central-park',
    osm: [sailParkWay],
    origin: sailParkOrigin,
    sections: [{
      outline: outline(sailParkWay, sailParkOrigin),
      base: 0,
      top: 185,
      facade: 'sail-residential-glass',
      setbacks: [{ from: 9, inset: 0.5 }],
    }],
    crown: { kind: 'sloped', bearing: 55, rise: 30 },
  },
  {
    id: 'asia-square-t1',
    osm: [asia1Way, ...asia1Parts],
    origin: asia1Origin,
    sections: asiaSections(asia1Way, asia1Parts, asia1Origin, 184),
    crown: { kind: 'flat' },
  },
  {
    id: 'asia-square-t2',
    osm: [asia2Way, ...asia2Parts],
    origin: asia2Origin,
    sections: asiaSections(asia2Way, asia2Parts, asia2Origin, 172),
    crown: { kind: 'flat' },
  },
  {
    id: 'one-raffles-quay-north',
    osm: [rafflesNorthWay],
    origin: rafflesNorthOrigin,
    sections: [{
      outline: outline(rafflesNorthWay, rafflesNorthOrigin),
      base: 0,
      top: 245,
      facade: 'raffles-vertical-glass',
      setbacks: [{ from: 16, inset: 0.5 }, { from: 234, inset: 2.5 }, { from: 238, inset: 0.5 }],
    }],
    crown: { kind: 'flat' },
    logos: [{ layer: 'logo-deutsche-bank', section: 0, facing: 58, centre: 241, width: 30, aspect: 4.802 }],
  },
  {
    id: 'one-raffles-quay-south',
    osm: [rafflesSouthWay, 'way/852006596'],
    origin: rafflesSouthOrigin,
    sections: [{
      outline: outline(rafflesSouthWay, rafflesSouthOrigin),
      base: 0,
      top: 135,
      facade: 'raffles-vertical-glass',
      setbacks: [{ from: 14, inset: 0.5 }],
    }],
    crown: { kind: 'stepped', steps: [{ inset: 1.5, rise: 5 }] },
  },
  {
    id: 'mbfc-podium',
    // The four-storey plaza outline already cuts around the office and residential towers.
    osm: [mbfcPodium, 'way/728243729', 'way/116905047'],
    origin: mbfcPodiumOrigin,
    sections: [{ outline: outline(mbfcPodium, mbfcPodiumOrigin), base: 0, top: 16, facade: 'Concrete' }],
    crown: { kind: 'flat' },
  },
  {
    id: 'asia-square-podium',
    osm: [asiaPodium],
    origin: asiaPodiumOrigin,
    sections: [
      { outline: asiaPlaza, base: 0, top: 2, facade: 'Concrete' },
      { outline: asiaPlaza, base: 15, top: 17, facade: 'Steel' },
    ],
    crown: { kind: 'flat' },
    custom: [{
      name: 'cube-plaza-columns',
      build(p) {
        // One column in the public room, with supports around the covered perimeter.
        for (const [x, z] of [[0, 0], [10, -94], [84, -46], [71, -20], [34, 38], [-4, 96], [-79, 50], [-32, -45]]) {
          p.box([x - 1, 2, z - 1], [x + 1, 16, z + 1], 'Steel');
        }
      },
    }],
  },
  {
    id: 'one-raffles-quay-podium',
    osm: [rafflesPodium],
    origin: rafflesPodiumOrigin,
    sections: [{
      outline: {
        ...outline(rafflesPodium, rafflesPodiumOrigin),
        holes: [rafflesNorthWay, rafflesSouthWay].map((way) => outline(way, rafflesPodiumOrigin).outer),
      },
      base: 0,
      top: 14,
      facade: 'Concrete',
    }],
    crown: { kind: 'flat' },
  },
];
