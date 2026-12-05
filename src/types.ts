// Every shared type lives here so each task typechecks on its own.
// Functions (meshChunk, carve, findFailures, landTriangles) are owned by later tasks; only their types are here.
import type { ZONE } from './config';
import type { VoxelWriter } from './voxel/writer';

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];

// --- mesher (T3) ---
export interface MeshBuffers {
  positions: Float32Array;
  normals: Int8Array;
  colors: Uint8Array; // RGBA bytes per vertex (sRGB x AO in RGB, material id in A)
  indices: Uint32Array;
}

// --- collapse (T4) ---
export type CarveShape =
  | { kind: 'sphere'; c: Vec3; r: number }
  | { kind: 'slot'; c: Vec3; normal: Vec3; width: number; depth: number; height: number };

export interface CarveResult {
  removed: number;
  byMaterial: Record<number, number>;
  region: { min: Vec3; max: Vec3 };
  /** World metres: direct cuts + crushed supports + released islands. Set on the worker's carved replies (wakes frozen debris). */
  removedBounds?: { min: Vec3; max: Vec3 } | null;
}

export interface Island {
  min: Vec3;
  size: Vec3;
  data: Uint8Array;
  voxelSize: number;
  mass: number;
  com: Vec3;
  tip?: Vec3;
  /** Body-local metres, with four-byte normal and colour strides. Small-island meshes omit shattering voxels. */
  mesh?: MeshBuffers;
}

// --- landmarks ---
export interface Placement {
  lat: number;
  lon: number;
  rotY: number;
  replacesOsm: string[]; // "way/123" | "relation/456"
}

export interface Landmark {
  id: string;
  layer: 'zone' | 'backdrop';
  placement: Placement;
  /** Tower-kit geometry is connected to its own footing. */
  selfSupporting?: true;
  build(w: VoxelWriter): void;
}

// --- world data (T2) ---
export interface Footprint {
  osm: string;
  name?: string;
  outer: Vec2[];
  holes: Vec2[][];
  height: number;
  minHeight: number;
  kind: string;
  seed: number;
}

export interface Polygon {
  outer: Vec2[];
  holes: Vec2[][];
}

// land = world box minus water. It is the ONE definition of solid ground: T6 renders it, T9 collides with it.
export interface GroundData {
  land: Polygon[];
  water: Polygon[];
  parks: Polygon[];
  construction: Polygon[];
  roads: { pts: Vec2[]; width: number }[];
}

/** public/data/streets.json (built offline by scripts/build-streets.ts, rendered by src/render/streets.ts). World metres. */
export type StreetSurface = 'carriageway' | 'kerb' | 'pavement' | 'parks' | 'construction';
export interface StreetsData {
  version: 1;
  /** Triangles in streets.bin: Float32 x,z pairs, `count` vertices from vertex `offset`, wound to face +y.
   *  carriageway at LEVELS.land; kerb (the 0.3 m kerb-stone band), pavement, parks, construction at LEVELS.pavement. */
  surfaces: Record<StreetSurface, { offset: number; count: number }>;
  /** Kerb faces: carriageway edges on land; the carriageway is on the left walking a→b seen from above, north up. */
  kerbs: Vec2[][];
  /** Every land edge of the committed ground.json land, split where the surface above it changes, with that surface's
   *  height. Quay walls run from `top` down to LEVELS.bayFloor. Water is on the right walking a→b. */
  shore: { pts: Vec2[]; top: number }[];
  markings: MarkingLine[];
  signs: StreetSign[];
}
export interface MarkingLine {
  role: 'lane' | 'centre' | 'edge' | 'stop' | 'crossing';
  colour: 'white' | 'yellow';
  /** metres across the line */
  width: number;
  /** metres on, metres off; null = solid */
  dash: [number, number] | null;
  pts: Vec2[];
  /** OSM node id, for stop and crossing lines */
  junction?: number;
}
export interface StreetSign {
  kind: 'signal' | 'stop' | 'give-way' | 'no-entry';
  /** pole foot, on pavement (never the control node itself, which may lie in the road) */
  p: Vec2;
  /** unit vector the sign face points to (toward the traffic it controls) */
  face: Vec2;
  /** OSM node id of the junction it serves */
  junction: number;
}

// --- worker protocol (src/sim/protocol.ts re-exports) ---
export type ToSim =
  | { t: 'init'; gen: number; zone: typeof ZONE }
  // One detonation / one frame of impacts = one batch: carve every shape, then run findFailures once over the union region.
  | { t: 'carve'; gen: number; id: number; shapes: CarveShape[]; cause: 'rocket' | 'charge' | 'impact' }
  | { t: 'reset'; gen: number } // gen = new generation number
  // Build backdrop items into the zone grid (breakable on first hit). Queued like a carve, so a later carve sees them.
  | { t: 'activate'; gen: number; id: number; items: ActivateItem[] };

/** 'osm:<Footprint.osm>' (all polygons with that OSM id) | 'landmark:<Landmark.id>'. */
export type BackdropItemId = string;
export type ActivateItem =
  | { id: BackdropItemId; kind: 'building'; footprints: Footprint[] } // every polygon of that OSM id
  | { id: BackdropItemId; kind: 'landmark'; landmark: string }; // Landmark.id in BACKDROP_LANDMARKS
/** One item's triangles inside one merged backdrop tile mesh, and the bounds of those triangles (metres). */
export interface BackdropItemRange {
  id: BackdropItemId;
  start: number; // into the tile mesh's indices
  count: number;
  min: Vec3;
  max: Vec3;
}

export interface ChunkUpdate {
  key: number;
  data?: Uint8Array; // undefined = chunk now empty
  mesh?: MeshBuffers;
}

export type FromSim =
  | { t: 'ready'; gen: number; chunks: ChunkUpdate[]; voxels: number; hash: number }
  | { t: 'carved'; gen: number; id: number; result: CarveResult; chunks: ChunkUpdate[]; islands: Island[] }
  | { t: 'reset-done'; gen: number; chunks: ChunkUpdate[]; voxels: number; hash: number }
  | { t: 'activated'; gen: number; id: number; ids: BackdropItemId[]; chunks: ChunkUpdate[] };

// --- test hook (T7 owns src/game/hook.ts; e2e uses it) ---
export type Tower = 'T1' | 'T2' | 'T3';

/** The six tools on the belt (keys 1-6). Semantics: docs/specs/plan_textures-weapons-help.md, "Tool semantics". */
export type ToolId = 'rocket' | 'charge' | 'satchel' | 'airstrike' | 'cannon' | 'meteor';

export interface TextureStatus {
  /** 'bound': both arrays uploaded to the GPU and at least one voxel mesh drawn with them since. */
  state: 'off' | 'loading' | 'bound' | 'failed';
  layers: number; // layers in each bound array (0 until bound)
  boundMaterials: number; // voxel materials (zone, backdrop, debris) using the arrays
  framesSinceBound: number; // rendered frames after the first textured draw
  gpuTextures: number; // renderer.info.memory.textures, for leak checks across R
  /** Street ground textures (asphalt, paving, kerb, grass, soil); flat colours until 'bound'. */
  ground?: 'loading' | 'bound' | 'missing';
}

/** A camera in world metres (Y up, x east, z south). `forward` and `up` are unit vectors. */
export interface CameraPose {
  eye: Vec3;
  forward: Vec3;
  up: Vec3;
}

/** One sound the game asked for after `capture()`. `frame` is the number of finished `stepFrame()` calls at that moment. */
export interface SoundEntry {
  name: string;
  p?: Vec3; // world position; absent for a sound with no place
  gain?: number;
  frame: number;
}

export interface MarinaTestHook {
  ready: Promise<void>; // resolves when zone meshes + all backdrop tiles are uploaded AND input is enabled
  readyAt: number; // ms since navigation start when ready resolved
  placeCharge(p: Vec3, n: Vec3): boolean; // false when the charge was not accepted (24 live, bad arguments)
  detonate(): void;
  fireRocket(from: Vec3, dir: Vec3): void;
  advance(seconds: number): Promise<void>; // fixed 1/60 steps, waits for worker replies; correctness only, not timing
  legRing(tower: Tower, leg: 'west' | 'east', count: number): { p: Vec3; n: Vec3 }[];
  trackedTop(tower: Tower): number; // max y (m) over grid voxels in the tower's original footprint AND debris bodies tagged with that tower
  roofTop(tower: Tower): number; // height (m) of the tower's roof: follows the body holding it once detached (through splits); standing top before
  standingTop(tower: Tower): number; // max y (m) of standing grid voxels in the tower's original footprint (debris excluded)
  ir2Ring(count: number): { p: Vec3; n: Vec3 }[]; // charge sites round the IR2 tower's base, with outward normals
  ir2StandingTop(): number; // max y (m) of standing grid voxels inside the IR2 tower's outline (debris excluded)
  ir2CrownTop(): number; // height (m) of the Skyloop's highest point: follows the debris bodies made of Skyloop cells once they detach; standing top before
  towerVoxels(tower: Tower): number; // grid voxels inside the tower's original footprint
  deckVoxelsAbove(tower: Tower): number; // grid voxels at SkyPark deck height above that tower's footprint
  gridHash(): number; // hash of the mirror grid (same function as the worker)
  lastHit(): { backdrop: boolean; p: Vec3; item?: BackdropItemId } | null; // item: the backdrop item hit
  stats(): {
    destroyed: number;
    bill: number;
    bodies: number;
    awake: number; // dynamic debris bodies that are not sleeping
    voxels: number;
    explosions: number;
    impactCarves: number;
    zoneDrawCalls: number;
    backdropTiles: { loaded: number; expected: number };
    ao: boolean; // ambient occlusion is being drawn (the quality scaler drops it before it lowers the render scale)
  };
  frameTimes(): number[]; // last 1,200 real requestAnimationFrame deltas in ms
  reset(): Promise<void>; // resolves after 'reset-done' is applied
  useTool(tool: ToolId, from: Vec3, dir: Vec3): void; // same path as a left click with that tool selected
  tool(): ToolId; // the player's current selection
  voxelAt(p: Vec3): number; // material id in the mirror grid at world point p (0 = air)
  textures(): TextureStatus;
  activated(): BackdropItemId[]; // backdrop items made breakable so far (sorted); empty after reset()
  // --- capture controls (docs/specs/design_marketing-trailer.md, "Capture"). Real-time play is unchanged until capture() is called. ---
  view(eye: Vec3, target: Vec3): void; // flying player's eye at `eye`, looking at `target`; the rendered camera follows at once. Throws if the points coincide
  select(tool: ToolId): void; // same path as a belt key press: the HUD shows it and tool() returns it. Throws for an unknown tool
  /**
   * Switches to the 60 Hz capture clock for the rest of the page's life: rAF neither steps nor renders, `stepFrame()`
   * does. Also pins quality (AO on, render scale 1, no adaptation), hides the start screen and controls panel, and
   * hides the HUD unless `hud: true`. Calling it again only changes the HUD flag.
   */
  capture(opts?: { hud?: boolean }): void;
  /** One capture frame: one fixed step, waits for the sim worker's replies, one render with a frame delta of exactly 1/60 s. Resolves after the render. Rejects before capture(). */
  stepFrame(): Promise<void>;
  camera(): CameraPose; // the rendered camera
  /** Every sound the game asked for since capture(), whether or not audio is unlocked. `frame` counts stepFrame() calls finished before it was asked for (0 until the first one ends). */
  sounds(): SoundEntry[];
}

declare global {
  interface Window {
    __marina?: MarinaTestHook;
    gtag?: (command: 'event', name: string) => void;
  }
}
