import type RAPIER from '@dimforge/rapier3d-compat';
import { Box3, Quaternion, Sphere, Vector3, type Material, type Mesh, type Object3D } from 'three';
import { LEVELS } from '../config';
import type { CarveShape, Island, MarinaTestHook, MeshBuffers, Tower, Vec2, Vec3 } from '../types';
import { CHUNK, type SparseGrid } from '../voxel/grid';
import { MATERIALS } from '../voxel/materials';
import { clipRingToRect, pointInRing, rectOf, ringArea } from '../world/ground';
import { coarseBoxes, columnHullPoints, debrisBoxes, debrisMesh, LARGE_ISLAND, meshFracture, meshIsland, occupiedVoxels } from './debris-mesh';
import {
  BAY_FLOOR_FILTER, chunkSupport, DEBRIS_BOX_GROUPS, DEBRIS_FLOOR_GROUPS, DEBRIS_FLOOR_MEMBERSHIP, DEBRIS_MIN_Y,
  INLAND_FILTER, isLandAt, LAND_SURFACE_FILTER, landSupportFilter, voxelCollider, worldBounds,
} from './static-colliders';

export const BODY_LIMIT = 150;
const FRAGMENT_BOX_LIMIT = 12;
const CARVE_BUDGET = 6;
const IMPACT_ENERGY = 2_500;
const FRACTURE_ENERGY = 12_000;
const FRACTURE_SIZE = 12; // metres along the longest axis
const MIN_CRUSH_LOAD = 20_000; // force floor keeps ordinary rubble from wearing holes in slabs
const CRUSH_FORCE_PER_STRENGTH = 2_000; // Rapier force per strength unit per square metre
const CRUSH_DWELL = 0.05;
const CRUSH_INTERVAL = 0.25;
const REST_TIME = 2;
const REST_SPEED_SQUARED = 0.3 ** 2;
const REST_DROP = 0.25;
const JITTER_REST_TIME = 4;
const REST_CENTER_TRAVEL_SQUARED = 0.10 ** 2;
/** Resting debris that moves less than this in CREEP_TIME (about 0.17 m/s) is creeping, not falling. */
const CREEP_TIME = 3;
const CREEP_TRAVEL_SQUARED = 0.5 ** 2;
const SUPPORT_GAP = 0.2;
const LAND_SLOP = 0.05;
const PILE_MARGIN = 0.5;
const IMPACT_RETRY = 0.10;
const DEBRIS_VOXEL_GROUPS = (1 << 16) | 1;
const TOWERS: Tower[] = ['T1', 'T2', 'T3'];
// lookup by material id: one pass over an island's cells, stopping at the first glass cell (not one full scan per id)
const SHATTERS = Uint8Array.from({ length: 256 }, (_, id) => (MATERIALS[id]?.shatters ? 1 : 0));
/** An island whose top reaches this height inside a tower's footprint carries that tower's roof. MBS roof: 195 m. */
const ROOF_MIN_Y = 185;

/** Where a tower's roof is: a point in the local frame of the body that holds it (follows splits), or its last height. */
interface Roof { piece: Piece | undefined; local: Vector3; lastY: number }

type DebrisEvent = { kind: 'impact' | 'splash' | 'shatter'; p: Vec3; energy: number };
type PieceData = Pick<Island, 'size' | 'voxelSize' | 'data'>;

interface Piece extends PieceData {
  body: RAPIER.RigidBody;
  mesh: Mesh;
  texOrigin: Vec3;
  tags: Tower[];
  mass: number;
  volume: number;
  coarse: boolean;
  glass: boolean;
  radius: number;
  wet: boolean;
  /** Floor hull vertices, or mesh extrema cached on the first dip for exact pieces. */
  waterPoints?: Float32Array;
  landPoints: Float32Array;
  landBounds: Box3;
  landFilter: number;
  splashed: boolean;
  center: Vector3;
  linear: Vector3;
  angular: Vector3;
  crushLoadTime: number;
  crushPatch?: { center: Vector3; since: number };
  nextCrush: number;
  restSince?: number;
  restHeight: number;
  positionSince?: number;
  restCenter: Vector3;
  creepSince?: number;
  creepCenter: Vector3;
  creepRotation: Quaternion;
  positionHeight: number;
  lastSupport: number;
  floorRest?: { since: number; lastContact: number; height: number };
}

interface Impact {
  energy: number;
  p: Vec3 | null;
}

interface FrozenPiece {
  bounds: Box3;
  supports: Set<Piece>;
  onLand: boolean;
}

interface Crush {
  p: Vec3;
  ratio: number;
  capacity: number;
}

interface ChunkImpact {
  p: Vec3;
  energy: number;
  target: RAPIER.Collider;
}

interface Fragment extends PieceData {
  start: number;
  voxels: number;
  mesh?: MeshBuffers;
  shatters: DebrisEvent[];
}

function finite(v: RAPIER.Vector): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function inWorld(v: RAPIER.Vector): boolean {
  return finite(v) && v.y >= DEBRIS_MIN_Y && v.x >= worldBounds.west && v.x <= worldBounds.east
    && v.z >= worldBounds.north && v.z <= worldBounds.south;
}

function heightAt(mesh: Mesh, index: number): number {
  const positions = mesh.geometry.getAttribute('position');
  const m = mesh.matrix.elements;
  return m[1] * positions.getX(index) + m[5] * positions.getY(index) + m[9] * positions.getZ(index) + m[13];
}

function pieceBounds({ mesh }: Piece): Box3 {
  return new Box3().copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrix);
}

function lowestPoint(mesh: Mesh, out: Vector3): Vector3 {
  const { min, max } = mesh.geometry.boundingBox!;
  const m = mesh.matrix.elements;
  // The sign of each coefficient of world Y selects the lowest transformed corner.
  return out.set(m[1] < 0 ? max.x : min.x, m[5] < 0 ? max.y : min.y, m[9] < 0 ? max.z : min.z).applyMatrix4(mesh.matrix);
}

const WATER_DIRECTIONS = [-1, 0, 1].flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1]
  .filter((z) => x || y || z).map((z) => new Vector3(x, y, z))));

/** Cache mesh extrema once, so empty corners of sparse fragments don't trigger water damping. */
function waterPoints(vertices: Float32Array): Float32Array {
  const indices = new Set<number>();
  for (const { x, y, z } of WATER_DIRECTIONS) {
    let best = Infinity, index = 0;
    for (let i = 0; i < vertices.length; i += 3) {
      const height = x * vertices[i] + y * vertices[i + 1] + z * vertices[i + 2];
      if (height >= best) continue;
      best = height;
      index = i / 3;
    }
    indices.add(index * 3);
  }
  return Float32Array.from([...indices].flatMap((i) => [vertices[i], vertices[i + 1], vertices[i + 2]]));
}

function stripGlass(island: PieceData, events: DebrisEvent[]): Uint8Array {
  const shatters = (m: number) => MATERIALS[m].shatters;
  if (!island.data.some(shatters)) return island.data;
  const data = island.data.slice();
  const [width, height, depth] = island.size;
  const plane = width * height;
  const pending: number[] = [];
  const visit = (i: number): void => {
    if (!shatters(data[i])) return;
    pending.push(i);
    data[i] = 0;
  };
  for (let seed = 0; seed < data.length; seed++) {
    if (!shatters(data[seed])) continue;
    visit(seed);
    let count = 0, sx = 0, sy = 0, sz = 0;
    while (pending.length) {
      const i = pending.pop()!;
      const x = i % width, y = Math.floor(i / width) % height, z = Math.floor(i / plane);
      count++;
      sx += x; sy += y; sz += z;
      if (x > 0) visit(i - 1);
      if (x + 1 < width) visit(i + 1);
      if (y > 0) visit(i - width);
      if (y + 1 < height) visit(i + width);
      if (z > 0) visit(i - plane);
      if (z + 1 < depth) visit(i + plane);
    }
    const p = [sx, sy, sz].map((sum) => (sum / count + 0.5) * island.voxelSize) as Vec3;
    events.push({ kind: 'shatter', p, energy: count });
  }
  return data;
}

function fragmentMass({ data, size: [width, height, depth], voxelSize }: PieceData) {
  let mass = 0, mx = 0, my = 0, mz = 0;
  let i = 0;
  for (let z = 0; z < depth; z++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const m = data[i++];
    if (!m) continue;
    const weight = MATERIALS[m].density;
    mass += weight;
    mx += x * weight;
    my += y * weight;
    mz += z * weight;
  }
  const center = new Vector3(mx / mass + 0.5, my / mass + 0.5, mz / mass + 0.5).multiplyScalar(voxelSize);
  return { mass, center };
}

function halfIsland(piece: PieceData, axis: number, start: number, end: number): PieceData {
  const size = [...piece.size] as Vec3;
  size[axis] = end - start;
  const [width, height] = piece.size;
  const plane = width * height;
  let data: Uint8Array;
  if (axis === 2) {
    data = piece.data.slice(start * plane, end * plane);
  } else {
    const run = axis === 1 ? width * size[1] : size[0];
    const stride = axis === 1 ? plane : width;
    const offset = axis === 1 ? start * width : start;
    data = new Uint8Array(size[0] * size[1] * size[2]);
    for (let out = 0, i = offset; out < data.length; out += run, i += stride) {
      data.set(piece.data.subarray(i, i + run), out);
    }
  }
  return { size, data, voxelSize: piece.voxelSize };
}

export class Debris {
  private readonly pieces = new Set<Piece>();
  private readonly dynamic = new Set<Piece>();
  private readonly frozen = new Map<Piece, FrozenPiece>();
  private readonly landFootprint = new Box3();
  private readonly point = new Vector3();
  private readonly velocity = new Vector3();
  private readonly postCenter = new Vector3();
  private readonly roofs = new Map<Tower, Roof>();
  private readonly byCollider = new Map<number, Piece>();
  private readonly listeners = new Set<(event: DebrisEvent) => void>();
  private readonly fractures = new Map<Piece, Generator<void, Fragment[]>>();
  private queue?: RAPIER.EventQueue;
  private recentImpacts: { target: RAPIER.Collider; p: Vec3; radius: number; time: number }[] = [];
  private carves = 0;
  private lastCarveAt = -Infinity;
  private time = 0;

  constructor(
    private readonly rapier: typeof RAPIER,
    private readonly world: RAPIER.World,
    private readonly scene: Object3D,
    private readonly material: Material,
    readonly towerFootprints: Record<Tower, Vec2[]> = { T1: [], T2: [], T3: [] },
  ) {}

  spawn(island: Island, tag?: Tower): void {
    const events: DebrisEvent[] = [];
    const voxels = occupiedVoxels(island.data);
    const coarse = voxels > LARGE_ISLAND;
    const data = coarse ? island.data : stripGlass(island, events);
    for (const event of events) for (let axis = 0; axis < 3; axis++) event.p[axis] += island.min[axis];
    const tags = tag ? [tag] : this.tagsFor(island);
    const desc = this.rapier.RigidBodyDesc.dynamic().setTranslation(...island.min);
    if (island.tip) desc.setAngvel(new Vector3(...island.tip));
    const physics = coarse ? { mass: island.mass, center: new Vector3(...island.com).sub(new Vector3(...island.min)) } : undefined;
    const piece = this.add({ data, size: island.size, voxelSize: island.voxelSize }, desc, island.min, tags, false, island.mesh, coarse ? voxels : 0, physics);
    if (piece) for (const tower of tags) this.markRoof(tower, piece, island);
    this.enforceLimit(events);
    this.emit(events);
  }

  step(dt: number): CarveShape[] {
    for (const piece of this.dynamic) {
      const { body, center, linear, angular } = piece;
      body.worldCom(center);
      body.linvel(linear);
      body.angvel(angular);
      if (!inWorld(center) || !finite(linear) || !finite(angular) || !this.syncMesh(piece, false)) this.remove(piece);
    }
    if (!(dt > 0 && Number.isFinite(dt))) return [];
    this.time += dt;
    const events: DebrisEvent[] = [];
    this.advanceFracture(events);
    this.world.timestep = dt;
    this.stepWorld();
    if (!this.dynamic.size && !events.length) return [];

    const settling = new Set<Piece>();
    const settlingOnSupport = new Set<Piece>();
    const landed = new Set<Piece>();
    const recovering: Piece[] = [];
    const quiet = !this.fractures.size && this.time - this.lastCarveAt >= REST_TIME;
    for (const piece of this.dynamic) {
      const previousY = piece.mesh.position.y;
      piece.body.worldCom(this.postCenter);
      if (!inWorld(this.postCenter) || !this.syncMesh(piece)) {
        this.remove(piece);
        continue;
      }
      const point = lowestPoint(piece.mesh, this.point);
      const penetration = this.landPenetration(piece);
      if (penetration > piece.voxelSize && piece.center.y >= LEVELS.land && this.postCenter.y < LEVELS.land
        && piece.center.y - this.postCenter.y > piece.voxelSize && piece.mesh.position.y + penetration <= previousY
        && isLandAt(this.world, this.postCenter.x, this.postCenter.z)) {
        // The fast landing only consumes downward travel from this step. Later hits can still wake the piece.
        this.placeOnLand(piece, penetration);
        landed.add(piece);
        continue;
      }
      const bottom = point.y;
      const wet = bottom < LEVELS.water && this.belowWater(piece, point);
      if (piece.wet !== wet) this.setWet(piece, wet);
      if (wet && !piece.splashed) {
        piece.splashed = true;
        const vy = piece.linear.y + piece.angular.z * (point.x - piece.center.x) - piece.angular.x * (point.z - piece.center.z);
        events.push({ kind: 'splash', p: [point.x, LEVELS.water, point.z], energy: 0.5 * piece.mass * vy ** 2 });
      }
      // A rotated bounding-box corner can dip below a floor the actual hull is resting on.
      const onFloor = piece.floorRest && this.time - piece.floorRest.lastContact <= SUPPORT_GAP;
      const restHeight = onFloor ? this.postCenter.y : bottom;
      const steadyFor = this.steadyPositionTime(piece, this.postCenter, restHeight);
      const resting = this.isResting(piece, restHeight);
      const steady = steadyFor + 1e-9 >= JITTER_REST_TIME || (resting && steadyFor + 1e-9 >= REST_TIME);
      // Contact correction can spike velocity for one step even when the pose barely moves.
      const creeping = this.isCreeping(piece, quiet);
      const needsSupport = penetration > piece.voxelSize || (penetration > 0 && (steady || creeping || piece.body.isSleeping()));
      this.selectLandContact(piece, bottom, needsSupport);
      if (penetration > 0 && piece.landFilter !== LAND_SURFACE_FILTER) {
        if (quiet || steady) recovering.push(piece);
        if (piece.body.isSleeping()) piece.body.wakeUp();
        continue;
      }
      if (creeping) settling.add(piece);
      else if (steady) {
        const stationary = this.postCenter.distanceToSquared(piece.restCenter) < REST_CENTER_TRAVEL_SQUARED;
        (stationary ? settling : settlingOnSupport).add(piece);
      }
    }

    this.releaseLandNeighbours(recovering, settling, settlingOnSupport);

    const strongest = new Map<Piece, Impact>();
    const chunks = new Map<Piece, Map<number, ChunkImpact>>();
    const crushing = new Map<Piece, Crush>();
    const awakeOnGrid = new Set<Piece>();
    const rollingResistance = new Map<Piece, number>();
    const { x, y, z } = this.world.gravity;
    const gravity = Math.hypot(x, y, z);
    this.queue?.drainContactForceEvents((event) => {
      let handle = event.collider1(), otherHandle = event.collider2();
      if (!this.byCollider.has(handle)) [handle, otherHandle] = [otherHandle, handle];
      const piece = this.byCollider.get(handle);
      if (!piece) return;
      const other = this.byCollider.get(otherHandle);
      // These events describe the penetrated pose, before the land contact was resolved.
      if (landed.has(piece) || (other && landed.has(other))) return;
      // Contact impulses between bodies with no measured progress cannot keep them awake.
      if ((!this.dynamic.has(piece) || settling.has(piece))
        && (!other || !this.dynamic.has(other) || settling.has(other))) return;
      const target = this.world.getCollider(otherHandle);
      if (!target) return;
      const collider = this.world.getCollider(handle);
      const targetShape = target.shapeType();
      const supported = this.frozen.has(piece) ? other : !other || this.frozen.has(other) ? piece : undefined;
      const floor = targetShape === this.rapier.ShapeType.HalfSpace
        && collider.shapeType() === this.rapier.ShapeType.ConvexPolyhedron;
      if (quiet && supported && supported.radius > supported.voxelSize * 2 && !supported.wet && this.dynamic.has(supported)) {
        const supportedHandle = supported === piece ? handle : otherHandle;
        const up = event.maxForceDirection().y * (supportedHandle === event.collider1() ? -1 : 1);
        if (up > 0.5) {
          const support = supported === piece ? target : collider;
          const impulse = support.friction() * event.totalForceMagnitude() * up * dt;
          rollingResistance.set(supported, (rollingResistance.get(supported) ?? 0) + impulse);
        }
      }
      if (supported && !supported.coarse && this.dynamic.has(supported)
        && (supported.lastSupport !== this.time || (floor && supported.floorRest?.lastContact !== this.time))) {
        const supportedHandle = supported === piece ? handle : otherHandle;
        const normalY = event.maxForceDirection().y * (supportedHandle === event.collider1() ? -1 : 1);
        if (normalY > 0.99) {
          supported.lastSupport = this.time;
          if (settlingOnSupport.has(supported)) settling.add(supported);
          if (floor && supported.floorRest?.lastContact !== this.time) {
            this.resistFloorCreep(supported, target.friction() * event.totalForceMagnitude() * normalY * dt);
          }
        }
      }
      const useOther = other && collider.shapeType() === this.rapier.ShapeType.Voxels;
      const impact = useOther ? this.impactAt(other, piece, target, collider, event, dt)
        : this.impactAt(piece, other, collider, target, event, dt);
      const isChunk = !other && targetShape === this.rapier.ShapeType.Voxels && target.parent() === null;
      if (isChunk && !settling.has(piece)) {
        // The contact carries the load of any debris supported above this body as well.
        const load = event.totalForceMagnitude();
        if (piece.coarse || piece.mass * gravity > MIN_CRUSH_LOAD || load > MIN_CRUSH_LOAD) awakeOnGrid.add(piece);
        if (this.time + 1e-9 >= piece.nextCrush && load > MIN_CRUSH_LOAD) {
          const crush = this.crushAt(collider, target, event.maxForceDirection(), load, piece.voxelSize);
          if (crush && crush.ratio > (crushing.get(piece)?.ratio ?? 0)) crushing.set(piece, crush);
        }
      }
      if (!impact) return;

      if (impact.energy > (strongest.get(piece)?.energy ?? 0)) strongest.set(piece, impact);
      if (other && impact.energy > (strongest.get(other)?.energy ?? 0)) strongest.set(other, impact);
      if (isChunk && impact.p) {
        let contacts = chunks.get(piece);
        if (!contacts) chunks.set(piece, contacts = new Map());
        if (impact.energy > (contacts.get(otherHandle)?.energy ?? 0)) {
          contacts.set(otherHandle, { p: impact.p, energy: impact.energy, target });
        }
      }
    });

    // Ground contact loses rolling energy even if solver correction keeps rocking the body.
    for (const [piece, impulse] of rollingResistance) {
      const spin = this.velocity;
      piece.body.angvel(spin);
      const speed = spin.length() * piece.radius;
      if (speed > 0) piece.body.setAngvel(spin.multiplyScalar(Math.max(0, 1 - impulse / (piece.mass * speed))), false);
    }

    // Keep crush contacts active through their cooldown so Rapier keeps reporting their load.
    for (const piece of awakeOnGrid) {
      if (crushing.has(piece) || piece.nextCrush > this.time) piece.body.wakeUp();
    }

    const carves: CarveShape[] = [];
    this.recentImpacts = this.recentImpacts.filter(({ time, target }) => this.time - time < IMPACT_RETRY && target.isValid());
    const impacts = [...chunks.values()].flatMap((hits) => [...hits.values()]).sort((a, b) => b.energy - a.energy);
    for (const { p, energy, target } of impacts) {
      const r = Math.min(8, Math.cbrt(energy / IMPACT_ENERGY));
      // Wait for the crater before counting another hit on the same intact patch.
      if (this.recentImpacts.some((hit) => hit.target === target && hit.time < this.time && r <= hit.radius * 1.25
        && Math.hypot(hit.p[0] - p[0], hit.p[1] - p[1], hit.p[2] - p[2]) < hit.radius / 2)) continue;
      carves.push({ kind: 'sphere', c: p, r });
      this.recentImpacts.push({ target, p, radius: r, time: this.time });
      if (carves.length === CARVE_BUDGET) break;
    }
    for (const piece of this.dynamic) {
      piece.crushLoadTime = crushing.has(piece) ? piece.crushLoadTime + dt : Math.max(0, piece.crushLoadTime - dt);
    }
    if (carves.length < CARVE_BUDGET) {
      for (const [piece, crush] of [...crushing].sort((a, b) => b[1].ratio - a[1].ratio)) {
        if (piece.crushLoadTime + 1e-9 < CRUSH_DWELL) continue;
        if (carves.some((shape) => shape.kind === 'sphere' && Math.hypot(...shape.c.map((n, axis) => n - crush.p[axis])) < shape.r)) continue;
        let radius = 1.5;
        if (piece.coarse) {
          const patch = piece.crushPatch;
          const lastCrush = piece.nextCrush - CRUSH_INTERVAL;
          if (!patch || this.time - lastCrush > REST_TIME || piece.center.distanceToSquared(patch.center) > radius ** 2) {
            piece.crushPatch = { center: piece.center.clone(), since: this.time };
          } else if (this.time - patch.since >= JITTER_REST_TIME) {
            // Estimate the failure area from sustained weight, which bounds solver force spikes.
            const overload = Math.max(1, Math.min(crush.ratio, piece.mass * gravity / crush.capacity));
            radius = Math.min(8, radius * Math.sqrt(overload));
            patch.center.copy(piece.center);
            patch.since = this.time;
          }
        }
        carves.push({ kind: 'sphere', c: crush.p, r: radius });
        piece.nextCrush = this.time + CRUSH_INTERVAL;
        piece.crushLoadTime = 0;
        if (carves.length === CARVE_BUDGET) break;
      }
    }
    this.carves += carves.length;
    if (carves.length) this.lastCarveAt = this.time;
    for (const [piece, impact] of strongest) {
      if (this.frozen.has(piece)) this.thaw(new Set([piece]));
      piece.restSince = undefined;
      settling.delete(piece);
      if (impact.p) events.push({ kind: 'impact', p: impact.p, energy: impact.energy });
      if (impact.energy < FRACTURE_ENERGY) continue;
      if (piece.glass && impact.p) events.push({ kind: 'shatter', p: impact.p, energy: impact.energy });
      if (Math.max(...piece.size) * piece.voxelSize < FRACTURE_SIZE || this.fractures.has(piece)) continue;
      if (piece.coarse) this.fractures.set(piece, this.prepareFracture(piece));
      else this.split(piece, this.fragments(piece), events);
    }
    this.enforceLimit(events);
    for (const roof of this.roofs.values()) this.roofY(roof);
    for (const piece of settling) {
      if (this.dynamic.has(piece) && !this.fractures.has(piece)) this.freeze(piece);
    }
    this.emit(events);
    return carves;
  }

  private stepWorld(): void {
    for (const piece of this.dynamic) {
      if (!piece.coarse) continue;
      // Sweeping a tower compound against the pile can dominate the step. Use Rapier's predictive contacts instead.
      const substeps = this.world.maxCcdSubsteps;
      this.world.maxCcdSubsteps = 0;
      try {
        this.world.step(this.queue);
      } finally {
        this.world.maxCcdSubsteps = substeps;
      }
      return;
    }
    this.world.step(this.queue);
  }

  /** Current height (m) of the tower's roof once it has broken free, or undefined while it was never detached. */
  roofTop(tower: Tower): number | undefined {
    const roof = this.roofs.get(tower);
    return roof ? this.roofY(roof) : undefined;
  }

  private roofY(roof: Roof): number {
    if (roof.piece && this.pieces.has(roof.piece)) {
      if (this.frozen.has(roof.piece)) return roof.lastY;
      const t = roof.piece.body.translation(), q = roof.piece.body.rotation();
      roof.lastY = roof.local.clone().applyQuaternion(new Quaternion(q.x, q.y, q.z, q.w)).y + t.y;
    } else {
      roof.piece = undefined; // removed (dust, out of the world): keep the last known height
    }
    return roof.lastY;
  }

  /** Puts the tower's roof marker on its highest voxel inside the tower's footprint, if this island reaches the roof. */
  private markRoof(tower: Tower, piece: Piece, island: Island): void {
    if (this.roofs.has(tower)) return;
    const { min, size, voxelSize: vs, data } = island;
    if (min[1] + size[1] * vs < ROOF_MIN_Y) return;
    const ring = this.towerFootprints[tower];
    const rect = rectOf(ring);
    const [width, height, depth] = size;
    const x0 = Math.max(0, Math.ceil((rect.x0 - min[0]) / vs - 0.5));
    const x1 = Math.min(width - 1, Math.floor((rect.x1 - min[0]) / vs - 0.5));
    const z0 = Math.max(0, Math.ceil((rect.z0 - min[2]) / vs - 0.5));
    const z1 = Math.min(depth - 1, Math.floor((rect.z1 - min[2]) / vs - 0.5));
    const columns: { x: number; z: number; offset: number }[] = [];
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      if (pointInRing(ring, min[0] + (x + 0.5) * vs, min[2] + (z + 0.5) * vs)) {
        columns.push({ x, z, offset: x + width * height * z });
      }
    }
    if (!columns.length) return;
    for (let y = height - 1; y >= 0; y--) {
      for (const { x, z, offset } of columns) {
        if (!data[offset + width * y]) continue;
        const local = new Vector3((x + 0.5) * vs, (y + 0.5) * vs, (z + 0.5) * vs);
        this.roofs.set(tower, { piece, local, lastY: min[1] + local.y });
        return;
      }
    }
  }

  clear(): void {
    for (const piece of this.pieces) this.remove(piece, false);
    this.roofs.clear();
    this.queue?.free();
    this.queue = undefined;
    this.recentImpacts.length = 0;
    this.carves = 0;
    this.lastCarveAt = -Infinity;
    this.time = 0;
  }

  count(): number { return this.pieces.size; }
  impactCarves(): number { return this.carves; }

  belowLandCount(): number {
    let count = 0;
    for (const piece of this.pieces) {
      if (this.landPenetration(piece)) count++;
    }
    return count;
  }

  private landPenetration({ mesh, landPoints, landBounds }: Piece): number {
    let lowest = LEVELS.land - LAND_SLOP;
    const m = mesh.matrix.elements;
    const { min, max } = landBounds;
    const boxBottom = m[1] * (m[1] < 0 ? max.x : min.x)
      + m[5] * (m[5] < 0 ? max.y : min.y) + m[9] * (m[9] < 0 ? max.z : min.z) + m[13];
    if (boxBottom >= lowest) return 0;
    for (let i = 0; i < landPoints.length; i += 3) {
      const x = landPoints[i], y = landPoints[i + 1], z = landPoints[i + 2];
      const height = m[1] * x + m[5] * y + m[9] * z + m[13];
      if (height >= lowest) continue;
      if (isLandAt(this.world, m[0] * x + m[4] * y + m[8] * z + m[12], m[2] * x + m[6] * y + m[10] * z + m[14])) lowest = height;
    }
    return lowest < LEVELS.land - LAND_SLOP ? LEVELS.land - lowest : 0;
  }

  awakeCount(): number {
    let awake = 0;
    for (const piece of this.dynamic) {
      // A sleeping parent can still be replaced by moving children when its mesh work finishes.
      if (!piece.body.isSleeping() || this.fractures.has(piece)) awake++;
    }
    return awake;
  }

  movingBounds(): { min: Vec3; max: Vec3 }[] {
    const moving = [];
    for (const piece of this.dynamic) {
      if (piece.body.isSleeping()) continue;
      const { min, max } = pieceBounds(piece);
      moving.push({ min: min.toArray(), max: max.toArray() });
    }
    return moving;
  }

  wakeNear(p: Vec3, r: number): void {
    if (!this.frozen.size) return;
    const sphere = new Sphere(new Vector3(...p), r);
    this.wakeMatching((bounds) => bounds.intersectsSphere(sphere));
  }

  wakeInBox(min: Vec3, max: Vec3): void {
    if (!this.frozen.size) return;
    const box = new Box3(new Vector3(...min), new Vector3(...max));
    // Voxel cuts cannot remove the land supporting a recovered piece.
    this.wakeMatching((bounds) => bounds.intersectsBox(box), true);
  }

  onEvent(cb: (event: DebrisEvent) => void): void {
    this.listeners.add(cb);
  }

  trackedTop(tower: Tower): number {
    let top = -Infinity;
    for (const { tags, mesh } of this.pieces) {
      if (!tags.includes(tower)) continue;
      const count = mesh.geometry.getAttribute('position').count;
      for (let i = 0; i < count; i++) top = Math.max(top, heightAt(mesh, i));
    }
    return top;
  }

  private tagsFor({ min, size, voxelSize }: Island): Tower[] {
    if (min[1] + size[1] * voxelSize <= 150) return [];
    const rect = { x0: min[0], z0: min[2], x1: min[0] + size[0] * voxelSize, z1: min[2] + size[2] * voxelSize };
    return TOWERS.filter((tower) => Math.abs(ringArea(clipRingToRect(this.towerFootprints[tower], rect))) > 0);
  }

  private add(
    data: PieceData, desc: RAPIER.RigidBodyDesc, texOrigin: Vec3, tags: Tower[], splashed: boolean,
    buffers?: MeshBuffers, coarseVoxels = 0, physics?: { mass: number; center: Vector3 },
  ): Piece | undefined {
    const { ColliderDesc, ActiveEvents } = this.rapier;
    const coarse = coarseVoxels > 0;
    const exact = [];
    if (!coarse) {
      for (const box of debrisBoxes(data.data, data.size, data.voxelSize)) {
        exact.push(box);
        if (exact.length > FRAGMENT_BOX_LIMIT) break;
      }
      if (!exact.length) return;
    }
    const useProxy = coarse || exact.length > FRAGMENT_BOX_LIMIT;
    const boxes = useProxy ? coarseBoxes(data, coarse ? undefined : FRAGMENT_BOX_LIMIT) : exact;
    if (useProxy) {
      const { mass, center } = physics ?? fragmentMass(data);
      const [x, y, z] = data.size.map((n) => (n * data.voxelSize) ** 2);
      desc.setAdditionalMassProperties(mass, center, { x: mass * (y + z) / 12, y: mass * (z + x) / 12, z: mass * (x + y) / 12 },
        { x: 0, y: 0, z: 0, w: 1 });
    }
    const body = this.world.createRigidBody(desc.setCcdEnabled(true).setSoftCcdPrediction(data.voxelSize));
    const extent = coarse ? data.size.map((n) => n * data.voxelSize) as Vec3 : undefined;
    const mesh = debrisMesh(buffers ?? meshIsland(data), this.material, texOrigin, extent);
    const piece: Piece = {
      ...data, body, mesh, texOrigin, tags, coarse, glass: coarse && data.data.some((id) => SHATTERS[id] === 1),
      mass: 0, volume: 0, radius: 0, wet: false, splashed,
      landPoints: new Float32Array(boxes.length * 24), landBounds: new Box3(), landFilter: LAND_SURFACE_FILTER,
      center: new Vector3(), linear: new Vector3(), angular: new Vector3(), crushLoadTime: 0, nextCrush: 0, restHeight: 0,
      restCenter: new Vector3(), creepCenter: new Vector3(), creepRotation: new Quaternion(), positionHeight: 0, lastSupport: -Infinity,
    };
    const attach = (collider: RAPIER.ColliderDesc) => {
      const attached = this.world.createCollider(collider.setFriction(0.8).setRestitution(0.05)
        .setActiveEvents(ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(20), body);
      this.byCollider.set(attached.handle, piece);
      return attached;
    };
    if (useProxy) {
      for (const { center, half } of boxes) {
        attach(ColliderDesc.cuboid(...half).setTranslation(...center).setDensity(0)
          .setCollisionGroups(DEBRIS_BOX_GROUPS | LAND_SURFACE_FILTER | DEBRIS_VOXEL_GROUPS));
      }
      // The flat bay floor needs the actual lower extrema, including thin parts omitted by the coarse boxes.
      const positions = mesh.geometry.getAttribute('position').array as Float32Array;
      const points = columnHullPoints(positions, data.size, data.voxelSize);
      const hull = ColliderDesc.convexHull(points);
      let floor: RAPIER.Collider | undefined;
      if (hull) {
        try {
          floor = attach(hull.setDensity(0).setCollisionGroups(DEBRIS_FLOOR_GROUPS));
        } catch {
          // A hull descriptor can fail during insertion. The exact voxels still support the piece.
        }
      }
      if (floor) {
        piece.waterPoints = floor.vertices();
      } else {
        attach(voxelCollider(this.rapier, data.data, data.size, data.voxelSize)!.setDensity(0).setCollisionGroups(DEBRIS_FLOOR_GROUPS));
        piece.waterPoints = waterPoints(points);
      }
      body.recomputeMassPropertiesFromColliders();
      piece.mass = body.mass();
      piece.volume = (coarseVoxels || occupiedVoxels(data.data)) * data.voxelSize ** 3;
    } else {
      // Rapier 0.21 needs cuboids against the land trimesh. Debris pairs can use native voxels.
      attach(voxelCollider(this.rapier, data.data, data.size, data.voxelSize)!.setCollisionGroups(DEBRIS_VOXEL_GROUPS).setDensity(0));
      for (const { center, half, mass } of exact) {
        attach(ColliderDesc.cuboid(...half).setTranslation(...center).setMass(mass).setCollisionGroups(DEBRIS_BOX_GROUPS | LAND_SURFACE_FILTER | DEBRIS_FLOOR_GROUPS));
        piece.mass += mass;
        piece.volume += 8 * half[0] * half[1] * half[2];
      }
    }
    let point = 0;
    for (const { center, half } of boxes) {
      for (let corner = 0; corner < 8; corner++) {
        for (let axis = 0; axis < 3; axis++) {
          piece.landPoints[point + axis] = center[axis] + (corner & (1 << axis) ? half[axis] : -half[axis]);
        }
        piece.landBounds.expandByPoint(this.point.fromArray(piece.landPoints, point));
        point += 3;
      }
    }
    const sphere = mesh.geometry.boundingSphere!;
    piece.radius = sphere.radius + sphere.center.distanceTo(body.localCom());
    this.queue ??= new this.rapier.EventQueue(true);
    this.pieces.add(piece);
    this.dynamic.add(piece);
    this.scene.add(mesh);
    this.syncMesh(piece);
    const bottom = lowestPoint(mesh, this.point).y;
    this.selectLandContact(piece, bottom, this.landPenetration(piece) > data.voxelSize);
    if (bottom < LEVELS.water && this.belowWater(piece, this.point)) {
      this.setWet(piece, true);
      piece.splashed = true;
    }
    return piece;
  }

  private remove(piece: Piece, wakeNeighbours = true): void {
    const frozenBounds = this.frozen.get(piece)?.bounds;
    this.frozen.delete(piece);
    this.dynamic.delete(piece);
    this.fractures.delete(piece);
    for (let i = 0; i < piece.body.numColliders(); i++) this.byCollider.delete(piece.body.collider(i).handle);
    this.world.removeRigidBody(piece.body);
    this.scene.remove(piece.mesh);
    if (wakeNeighbours && this.frozen.size) {
      const pending = new Set<Piece>();
      const rearranging = this.dynamic.size > this.frozen.size;
      this.addNeighbours(piece, frozenBounds ?? pieceBounds(piece), pending, rearranging);
      this.thaw(pending, rearranging);
    }
    piece.mesh.geometry.dispose();
    this.pieces.delete(piece);
  }

  private enforceLimit(events: DebrisEvent[]): void {
    const excess = this.pieces.size - BODY_LIMIT;
    if (excess <= 0) return;
    const smallest = [...this.pieces].sort((a, b) => a.volume - b.volume).slice(0, excess);
    for (const piece of smallest) {
      const { x, y, z } = piece.body.worldCom();
      events.push({ kind: 'shatter', p: [x, y, z], energy: piece.mass });
      this.remove(piece);
    }
  }

  private syncMesh({ mesh, body }: Piece, update = true): boolean {
    const p = body.translation(), q = body.rotation();
    if (!finite(p) || !finite(q) || !Number.isFinite(q.w)) return false;
    if (update) {
      mesh.position.copy(p);
      mesh.quaternion.copy(q);
      mesh.updateMatrix();
    }
    return true;
  }

  private isResting(piece: Piece, bottom: number): boolean {
    const { body, linear, angular } = piece;
    if (linear.lengthSq() >= REST_SPEED_SQUARED || angular.lengthSq() >= REST_SPEED_SQUARED) {
      piece.restSince = undefined;
      return false;
    }
    body.linvel(this.velocity);
    const speed = this.velocity.lengthSq();
    body.angvel(this.velocity);
    if (speed >= REST_SPEED_SQUARED || this.velocity.lengthSq() >= REST_SPEED_SQUARED) {
      piece.restSince = undefined;
      return false;
    }
    if (piece.restSince === undefined || piece.restHeight - bottom >= REST_DROP) {
      piece.restSince = this.time;
      piece.restHeight = bottom;
    }
    piece.restHeight = Math.max(piece.restHeight, bottom);
    return this.time - piece.restSince + 1e-9 >= REST_TIME;
  }

  private steadyPositionTime(piece: Piece, center: Vector3, bottom: number): number {
    const travel = center.distanceToSquared(piece.restCenter);
    // Resting rubble can creep laterally as the solver changes contact points on a flat surface.
    const supported = this.time - piece.lastSupport <= SUPPORT_GAP
      && travel < piece.voxelSize ** 2 && (center.y - piece.restCenter.y) ** 2 < REST_CENTER_TRAVEL_SQUARED;
    if (piece.positionSince === undefined || (!supported && travel >= REST_CENTER_TRAVEL_SQUARED) || piece.positionHeight - bottom >= REST_DROP) {
      piece.positionSince = this.time;
      piece.restCenter.copy(center);
      piece.positionHeight = bottom;
    }
    piece.positionHeight = Math.max(piece.positionHeight, bottom);
    return this.time - piece.positionSince;
  }

  private isCreeping(piece: Piece, quiet: boolean): boolean {
    if (!quiet || (!piece.coarse && this.time - piece.lastSupport > SUPPORT_GAP)) {
      piece.creepSince = undefined;
      return false;
    }
    const { body, mesh, creepCenter, creepRotation, radius } = piece;
    const center = this.postCenter;
    // Bound rotation by the distance travelled by a point on the body's bounding sphere.
    const turn = 4 * radius ** 2 * Math.max(0, 1 - mesh.quaternion.dot(creepRotation) ** 2);
    if (piece.creepSince === undefined || center.distanceToSquared(creepCenter) + turn >= CREEP_TRAVEL_SQUARED
      || Math.abs(center.y - creepCenter.y) >= REST_DROP) {
      piece.creepSince = this.time;
      creepCenter.copy(center);
      creepRotation.copy(mesh.quaternion);
      return false;
    }
    if (this.time - piece.creepSince + 1e-9 < CREEP_TIME) return false;
    body.linvel(this.velocity);
    const speed = this.velocity.lengthSq();
    body.angvel(this.velocity);
    return speed < REST_SPEED_SQUARED && this.velocity.lengthSq() < REST_SPEED_SQUARED;
  }

  private selectLandContact(piece: Piece, bottom: number, deep: boolean): void {
    const filter = bottom < LEVELS.land + piece.voxelSize || deep
      ? landSupportFilter(this.world,
        this.landFootprint.copy(piece.landBounds).union(piece.mesh.geometry.boundingBox!).applyMatrix4(piece.mesh.matrix), deep)
      : LAND_SURFACE_FILTER;
    if (filter === piece.landFilter) return;
    for (let i = 0; i < piece.body.numColliders(); i++) {
      const collider = piece.body.collider(i);
      const groups = collider.collisionGroups();
      let next = groups;
      if (groups & DEBRIS_BOX_GROUPS) next = (next & ~piece.landFilter) | filter;
      // The bay floor supports the entire floor hull when it can overhang water.
      if (groups & DEBRIS_FLOOR_MEMBERSHIP) {
        next = filter === INLAND_FILTER ? next & ~BAY_FLOOR_FILTER : next | BAY_FLOOR_FILTER;
      }
      if (next !== groups) collider.setCollisionGroups(next);
    }
    piece.landFilter = filter;
  }

  private releaseLandNeighbours(recovering: Piece[], settling: Set<Piece>, settlingOnSupport: Set<Piece>): void {
    if (!recovering.length) return;
    const wake = new Set<Piece>();
    for (const piece of recovering) {
      for (let i = 0; i < piece.body.numColliders(); i++) {
        const collider = piece.body.collider(i);
        this.world.contactPairsWith(collider, (target) => {
          const neighbour = this.byCollider.get(target.handle);
          if (!neighbour || wake.has(neighbour)) return;
          this.world.contactPair(collider, target, (manifold, flipped) => {
            // Keep the space above an embedded body movable while land contact pushes it out.
            if (!manifold.numContacts() || manifold.normal().y * (flipped ? -1 : 1) < 0) return;
            settling.delete(neighbour);
            settlingOnSupport.delete(neighbour);
            if (this.frozen.has(neighbour)) wake.add(neighbour);
          });
        });
      }
    }
    this.thaw(wake, false);
  }

  private placeOnLand(piece: Piece, penetration: number): void {
    const position = this.velocity.copy(piece.mesh.position);
    position.y += penetration;
    piece.body.setTranslation(position, false);
    for (const roof of this.roofs.values()) {
      if (roof.piece !== piece) continue;
      this.roofY(roof);
    }
    this.syncMesh(piece);
    this.fractures.delete(piece);
    this.freeze(piece, true);
  }

  private freeze(piece: Piece, onLand = false): void {
    const { body, center, linear, angular } = piece;
    const supports = new Set<Piece>();
    for (let i = 0; !onLand && i < body.numColliders(); i++) {
      const collider = body.collider(i);
      this.world.contactPairsWith(collider, (target) => {
        const other = this.byCollider.get(target.handle);
        if (!other || supports.has(other)) return;
        this.world.contactPair(collider, target, (manifold, flipped) => {
          // Rapier clears solver contacts when a body sleeps, but keeps its geometric contacts.
          if (manifold.numContacts() && manifold.normal().y * (flipped ? 1 : -1) > 0) supports.add(other);
        });
      });
    }
    body.worldCom(center);
    body.setLinvel(linear.set(0, 0, 0), false);
    body.setAngvel(angular.set(0, 0, 0), false);
    this.setBodyDynamic(body, false);
    this.dynamic.delete(piece);
    this.frozen.set(piece, { bounds: pieceBounds(piece), supports, onLand });
  }

  private setBodyDynamic(body: RAPIER.RigidBody, dynamic: boolean): void {
    const { ActiveEvents, RigidBodyType } = this.rapier;
    body.setBodyType(dynamic ? RigidBodyType.Dynamic : RigidBodyType.Fixed, dynamic);
    body.enableCcd(dynamic);
    for (let i = 0; i < body.numColliders(); i++) {
      body.collider(i).setActiveEvents(dynamic ? ActiveEvents.CONTACT_FORCE_EVENTS : ActiveEvents.NONE);
    }
  }

  private wakeMatching(matches: (bounds: Box3) => boolean, cut = false): void {
    const pending = new Set<Piece>();
    for (const [piece, { bounds, onLand }] of this.frozen) {
      if ((!cut || !onLand) && matches(bounds)) pending.add(piece);
    }
    this.thaw(pending);
  }

  private addNeighbours(support: Piece, box: Box3, pending: Set<Piece>, rearranging: boolean): void {
    box.expandByScalar(PILE_MARGIN);
    for (const [piece, { bounds, supports, onLand }] of this.frozen) {
      if (!onLand && (rearranging ? bounds.intersectsBox(box) : supports.has(support))) pending.add(piece);
    }
  }

  private thaw(pending: Set<Piece>, rearranging = this.dynamic.size > this.frozen.size): void {
    for (const piece of pending) {
      const { bounds } = this.frozen.get(piece)!;
      this.frozen.delete(piece);
      this.setBodyDynamic(piece.body, true);
      piece.restSince = undefined;
      piece.positionSince = undefined;
      piece.creepSince = undefined;
      piece.lastSupport = -Infinity;
      piece.floorRest = undefined;
      piece.crushLoadTime = 0;
      piece.crushPatch = undefined;
      this.dynamic.add(piece);
      this.addNeighbours(piece, bounds, pending, rearranging);
    }
  }

  private setWet(piece: Piece, wet: boolean): void {
    piece.wet = wet;
    piece.body.setLinearDamping(wet ? 3 : 0);
    piece.body.setAngularDamping(wet ? 4 : 0);
  }

  private resistFloorCreep(piece: Piece, frictionImpulse: number): void {
    const rest = piece.floorRest;
    if (!rest || this.time - rest.lastContact > SUPPORT_GAP || (piece.center.y - rest.height) ** 2 >= REST_CENTER_TRAVEL_SQUARED) {
      piece.floorRest = { since: this.time, lastContact: this.time, height: piece.center.y };
      return;
    }
    rest.lastContact = this.time;
    if (this.time - rest.since < JITTER_REST_TIME) return;
    const v = this.velocity;
    piece.body.linvel(v);
    const slip = Math.hypot(v.x, v.z);
    // A rocking hull can trade load between isolated floor contacts and keep creeping.
    const speedLoss = frictionImpulse / piece.mass;
    if (slip > 0 && slip <= piece.voxelSize) {
      const remaining = Math.max(0, 1 - speedLoss / slip);
      piece.body.setLinvel(v.set(v.x * remaining, v.y, v.z * remaining), false);
    }
    piece.body.angvel(v);
    const rollingSpeed = v.length() * piece.radius;
    if (rollingSpeed > 0 && rollingSpeed <= piece.voxelSize) {
      piece.body.setAngvel(v.multiplyScalar(Math.max(0, 1 - speedLoss / rollingSpeed)), false);
    }
  }

  private belowWater(piece: Piece, out: Vector3): boolean {
    const { mesh } = piece;
    const m = mesh.matrix.elements;
    const points = piece.waterPoints ??= waterPoints(mesh.geometry.getAttribute('position').array as Float32Array);
    for (let i = 0; i < points.length; i += 3) {
      const x = points[i], y = points[i + 1], z = points[i + 2];
      if (m[1] * x + m[5] * y + m[9] * z + m[13] >= LEVELS.water) continue;
      out.set(x, y, z).applyMatrix4(mesh.matrix);
      return true;
    }
    return false;
  }

  private crushAt(
    collider: RAPIER.Collider, target: RAPIER.Collider, direction: RAPIER.Vector, load: number, voxelSize: number,
  ): Crush | undefined {
    const point = new Vector3(), normal = new Vector3(), origin = new Vector3();
    const position = collider.translation(), rotation = collider.rotation();
    let best: Crush | undefined;
    this.world.contactPair(collider, target, (manifold, flipped) => {
      manifold.normal(normal);
      if (flipped) normal.negate();
      if (Math.abs(normal.dot(direction)) < 0.8) return;
      const solverCount = manifold.numSolverContacts();
      const count = solverCount || manifold.numContacts();
      for (let i = 0; i < count; i++) {
        if (solverCount) {
          if (!manifold.solverContactPoint(i, point)) continue;
        } else {
          const local = flipped ? manifold.localContactPoint2(i, point) : manifold.localContactPoint1(i, point);
          if (!local) continue;
          point.applyQuaternion(rotation).add(position);
          const reach = Math.max(voxelSize, Math.abs(manifold.contactDist(i)) + 0.1);
          origin.copy(point).addScaledVector(normal, -reach);
          const hit = target.castRay(new this.rapier.Ray(origin, normal), reach * 2, false);
          if (hit < 0) continue;
          point.copy(origin).addScaledVector(normal, hit);
        }
        if (!finite(point)) continue;
        const support = chunkSupport(target, point, normal);
        if (!support) continue;
        const capacity = Math.max(MIN_CRUSH_LOAD, support.strength * Math.max(1, support.area) * CRUSH_FORCE_PER_STRENGTH);
        const ratio = load / capacity;
        if (ratio > (best?.ratio ?? 1)) {
          // Keep the crater on the loaded side of the face so it removes the compressed layer.
          best = { p: point.addScaledVector(normal, voxelSize * 0.75).toArray(), ratio, capacity };
        }
      }
    });
    return best;
  }

  private impactAt(
    piece: Piece, other: Piece | undefined, collider: RAPIER.Collider, target: RAPIER.Collider,
    event: RAPIER.TempContactForceEvent, dt: number,
  ): Impact | undefined {
    const impulse = event.totalForceMagnitude() * dt;
    if (!(impulse > 0)) return;
    const relative = new Vector3().copy(piece.linear);
    if (other) relative.sub(other.linear);
    const maxSpeed = relative.length() + piece.angular.length() * piece.radius
      + (other ? other.angular.length() * other.radius : 0);
    if (maxSpeed < 3 || 0.5 * impulse * maxSpeed < IMPACT_ENERGY) return;
    const normal = new Vector3(), point = new Vector3(), offset = new Vector3(), motion = new Vector3();
    const forceDirection = event.maxForceDirection();
    const cuboid = collider.shapeType() === this.rapier.ShapeType.Cuboid;
    const voxelTarget = target.shapeType() === this.rapier.ShapeType.Voxels;
    const boxPosition = cuboid ? collider.translation() : undefined;
    const boxRotation = cuboid ? collider.rotation() : undefined;
    let speed = 0;
    let p: Vec3 | null = null;
    this.world.contactPair(collider, target, (manifold, flipped) => {
      const solverCount = manifold.numSolverContacts();
      const count = solverCount || (cuboid ? manifold.numContacts() : 0);
      manifold.normal(normal);
      if (flipped) normal.negate();
      if (Math.abs(normal.dot(forceDirection)) < 0.8) return;
      for (let i = 0; i < count; i++) {
        if (solverCount) {
          if (!manifold.solverContactPoint(i, point)) continue;
        } else {
          // CCD can leave only geometric contacts after the force event has been queued.
          const local = flipped ? manifold.localContactPoint2(i, point) : manifold.localContactPoint1(i, point);
          if (!local) continue;
          point.applyQuaternion(boxRotation!).add(boxPosition!);
        }
        if (!finite(point)) continue;
        motion.copy(relative).add(offset.copy(point).sub(piece.center).crossVectors(piece.angular, offset));
        if (other) motion.sub(offset.copy(point).sub(other.center).crossVectors(other.angular, offset));
        const approach = motion.dot(normal);
        if (approach > speed) {
          if (!solverCount && voxelTarget) {
            // Put the geometric contact on the actual chunk surface, even after CCD moved the cuboid.
            const reach = Math.max(piece.voxelSize, Math.abs(manifold.contactDist(i)) + 0.1);
            offset.copy(point).addScaledVector(normal, -reach);
            const hit = target.castRay(new this.rapier.Ray(offset, normal), 2 * reach, false);
            if (hit < 0) continue;
            point.copy(offset).addScaledVector(normal, hit);
          }
          speed = approach;
          p = point.toArray();
        }
      }
    });
    if (!p && other) speed = Math.abs(relative.dot(forceDirection));
    const energy = 0.5 * impulse * speed;
    if (speed >= 3 && Number.isFinite(energy) && energy >= IMPACT_ENERGY) return { p, energy };
  }

  private fragments(piece: Piece): Fragment[] {
    const axis = piece.size.indexOf(Math.max(...piece.size));
    const mid = Math.floor(piece.size[axis] / 2);
    return [[0, mid], [mid, piece.size[axis]]].map(([start, end]) => {
      const half = halfIsland(piece, axis, start, end);
      const voxels = occupiedVoxels(half.data);
      const shatters: DebrisEvent[] = [];
      const data = piece.glass && voxels <= LARGE_ISLAND ? stripGlass(half, shatters) : half.data;
      return { ...half, data, start, voxels, shatters };
    });
  }

  private *prepareFracture(piece: Piece): Generator<void, Fragment[]> {
    const fragments = this.fragments(piece);
    for (const fragment of fragments) fragment.mesh = yield* meshFracture(fragment);
    return fragments;
  }

  private advanceFracture(events: DebrisEvent[]): void {
    const next = this.fractures.entries().next();
    if (next.done) return;
    const [piece, work] = next.value;
    // The intact parent keeps moving until both replacement meshes are ready.
    for (let chunk = 0; chunk < 4; chunk++) {
      const result = work.next();
      if (!result.done) continue;
      this.split(piece, result.value, events);
      break;
    }
  }

  private split(piece: Piece, fragments: Fragment[], events: DebrisEvent[]): void {
    const axis = piece.size.indexOf(Math.max(...piece.size));
    const position = piece.mesh.position.clone();
    const rotation = piece.mesh.quaternion.clone();
    const linear = piece.body.linvel(), angular = piece.body.angvel(), center = piece.body.worldCom();
    const roofs = [...this.roofs.values()].filter((roof) => roof.piece === piece);
    for (const roof of roofs) this.roofY(roof);
    this.remove(piece);
    for (const { start, data, size, voxelSize, voxels, mesh, shatters } of fragments) {
      const splitOffset = start * piece.voxelSize;
      const origin = new Vector3().setComponent(axis, splitOffset).applyQuaternion(rotation).add(position);
      const texOrigin: Vec3 = [...piece.texOrigin];
      texOrigin[axis] += splitOffset;
      for (const event of shatters) {
        event.p = new Vector3(...event.p).applyQuaternion(rotation).add(origin).toArray();
        events.push(event);
      }
      const desc = this.rapier.RigidBodyDesc.dynamic().setTranslation(origin.x, origin.y, origin.z)
        .setRotation(rotation).setAngvel(angular);
      const child = this.add({ data, size, voxelSize }, desc, texOrigin, piece.tags, piece.splashed, mesh, voxels > LARGE_ISLAND ? voxels : 0);
      for (const roof of roofs) {
        const along = roof.local.getComponent(axis) - splitOffset;
        if (along < 0 || along >= size[axis] * voxelSize) continue;
        roof.local = roof.local.clone().setComponent(axis, along);
        roof.piece = child; // undefined if the fragment could not be built: the last height stays
      }
      if (child) {
        const offset = new Vector3().copy(child.body.worldCom()).sub(center);
        child.body.setLinvel(offset.crossVectors(angular, offset).add(linear), true);
        child.body.worldCom(child.center);
        child.body.linvel(child.linear);
        child.body.angvel(child.angular);
      }
    }
  }

  private emit(events: DebrisEvent[]): void {
    for (const event of events) for (const listener of this.listeners) listener(event);
  }
}

function towerGrid(grid: SparseGrid, footprint: Vec2[]) {
  if (footprint.length < 3) return { top: -Infinity, voxels: 0, deck: 0 };
  const rect = rectOf(footprint);
  const [x0, , z0] = grid.toVoxel([rect.x0, 0, rect.z0]);
  const [x1, , z1] = grid.toVoxel([rect.x1, 0, rect.z1]);
  const vs = grid.voxelSize;
  let top = -Infinity, voxels = 0, deck = 0;
  for (const key of grid.chunkKeys()) {
    const [cx, cy, cz] = grid.unkey(key);
    const bx = cx * CHUNK, by = cy * CHUNK, bz = cz * CHUNK;
    if (bx > x1 || bz > z1 || bx + CHUNK <= x0 || bz + CHUNK <= z0) continue;
    const chunk = grid.getChunk(cx, cy, cz)!;
    for (let z = Math.max(bz, z0); z <= Math.min(bz + CHUNK - 1, z1); z++) {
      for (let x = Math.max(bx, x0); x <= Math.min(bx + CHUNK - 1, x1); x++) {
        if (!pointInRing(footprint, grid.origin[0] + (x + 0.5) * vs, grid.origin[2] + (z + 0.5) * vs)) continue;
        const start = x - bx + CHUNK * CHUNK * (z - bz);
        for (let y = 0; y < CHUNK; y++) {
          if (!chunk[start + y * CHUNK]) continue;
          voxels++;
          const height = grid.origin[1] + (by + y + 1) * vs;
          top = Math.max(top, height);
          // The generated SkyPark starts at 186 m and its roof tops out at 195 m.
          if (height - vs / 2 >= 186 && height - vs / 2 < 195) deck++;
        }
      }
    }
  }
  return { top, voxels, deck };
}

export function debrisHookPart(
  debris: Debris, mirror: () => SparseGrid, readStats?: MarinaTestHook['stats'],
): Pick<MarinaTestHook, 'trackedTop' | 'roofTop' | 'standingTop' | 'towerVoxels' | 'deckVoxelsAbove' | 'stats'> {
  const sample = (tower: Tower) => towerGrid(mirror(), debris.towerFootprints[tower]);
  return {
    trackedTop: (tower) => {
      const top = Math.max(sample(tower).top, debris.trackedTop(tower));
      return Number.isFinite(top) ? top : 0;
    },
    roofTop: (tower) => {
      const top = debris.roofTop(tower) ?? sample(tower).top;
      return Number.isFinite(top) ? top : 0;
    },
    standingTop: (tower) => {
      const top = sample(tower).top;
      return Number.isFinite(top) ? top : 0;
    },
    towerVoxels: (tower) => sample(tower).voxels,
    deckVoxelsAbove: (tower) => sample(tower).deck,
    stats: () => ({
      ...(readStats ? readStats() : {
        destroyed: 0, bill: 0, voxels: mirror().count(), explosions: 0,
        zoneDrawCalls: 0, backdropTiles: { loaded: 0, expected: 0 }, ao: false, awake: debris.awakeCount(),
      }),
      bodies: debris.count(), impactCarves: debris.impactCarves(),
    }),
  };
}
