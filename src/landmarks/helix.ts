import type { Landmark } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

/**
 * Helix Bridge: 280 m, a steel double helix around a walkway deck.
 *
 * Local frame: origin = midpoint of the chord between the two end nodes of the OSM bridge ways (name "The Helix",
 * bridge=yes), +x along that chord (south end at -x, north end at +x), +z to the right of travel, y = metres above the
 * bay (water 0, land +2). rotY aims +x along the chord (azimuth ~1.5° east of north).
 *
 * Simplification: the real bridge bows up to ~37 m off the chord (OSM polyline is 304 m long, the chord 292 m); this is
 * built straight and 280 m long, centred on the chord, so both ends land within ~6 m of the OSM end nodes.
 * Shore positions come from the Marina Reservoir polygon (relation/9542146) along the chord: water for x in
 * [-119, 115], land beyond.
 */

const HALF = 140; // 280 m
const SHORE_W = -121; // west end is on land for x < SHORE_W (2 m margin on the polygon edge)
const SHORE_E = 117;
const DECK_W = 4; // half width: 8 m walkway
const DECK_Y = 2; // deck bottom flush with the promenade (+2); top at +3
const STRAND = { x0: -119, x1: 115, pitch: 39, r: 5, yc: 6, tube: 0.75 }; // 6 full turns over the water span
const PIERS = [-108, -72, -36, 0, 36, 72, 108];

function strandPoint(x: number, phase: number): [number, number, number] {
  const th = Math.asin((DECK_Y + 0.5 - STRAND.yc) / STRAND.r) + (2 * Math.PI * (x - STRAND.x0)) / STRAND.pitch + phase;
  return [x, STRAND.yc + STRAND.r * Math.sin(th), STRAND.r * Math.cos(th)];
}

function build(w: VoxelWriter): void {
  // deck: steel girder layer, paved walking surface
  w.box([-HALF, DECK_Y, -DECK_W], [HALF, DECK_Y + 0.5, DECK_W], M.HelixSteel);
  w.box([-HALF, DECK_Y + 0.5, -DECK_W], [HALF, DECK_Y + 1, DECK_W], M.Paving);

  // both landings are on the ground: anchor strip under the deck
  w.box([-HALF, DECK_Y - 0.5, -DECK_W - 0.5], [SHORE_W, DECK_Y, DECK_W + 0.5], M.Anchor);
  w.box([SHORE_E, DECK_Y - 0.5, -DECK_W - 0.5], [HALF, DECK_Y, DECK_W + 0.5], M.Anchor);

  // piers over the water: two columns each, on anchor footings on the bay floor
  for (const x of PIERS) {
    for (const z of [-2.5, 2.5]) {
      w.box([x - 1.25, -6, z - 1.25], [x + 1.25, -5.5, z + 1.25], M.Anchor);
      w.box([x - 0.75, -5.5, z - 0.75], [x + 0.75, DECK_Y, z + 0.75], M.Concrete);
    }
  }

  // the two strands (half a turn apart), built from 1 m tube segments. Each dips under the deck and crosses its edge
  // twice per turn, which is what ties it to the deck.
  for (const phase of [0, Math.PI]) {
    let prev = strandPoint(STRAND.x0, phase);
    for (let x = STRAND.x0 + 1; x <= STRAND.x1; x++) {
      const next = strandPoint(x, phase);
      w.tube(prev, next, STRAND.tube, M.HelixSteel);
      prev = next;
    }
  }

  // end posts carry the strand that is up in the air at each end down to the deck edge
  for (const x of [STRAND.x0, STRAND.x1]) {
    const top = strandPoint(x, Math.PI);
    w.tube(top, [top[0], DECK_Y + 1, top[2]], 0.5, M.HelixSteel);
  }

  // cross-ties between the strands where they lie level (like base pairs), 2.5 m above the walkway
  const half = STRAND.pitch / 2;
  const first = STRAND.x0 - (Math.asin((DECK_Y + 0.5 - STRAND.yc) / STRAND.r) * STRAND.pitch) / (2 * Math.PI);
  for (let x = first; x <= STRAND.x1; x += half) {
    if (x < STRAND.x0) continue;
    w.tube([x, STRAND.yc, -STRAND.r], [x, STRAND.yc, STRAND.r], 0.5, M.HelixSteel);
  }
}

export const helix: Landmark = {
  id: 'helix',
  layer: 'zone',
  placement: {
    lat: 1.2876083,
    lon: 103.8602849,
    rotY: 1.5468678576008559,
    replacesOsm: [
      'way/162525603', 'way/164881537', 'way/164881553', 'way/164881554', 'way/164881555',
      'way/395120469', 'way/687965211', 'way/687965212', 'way/687965213',
    ],
  },
  build,
};
