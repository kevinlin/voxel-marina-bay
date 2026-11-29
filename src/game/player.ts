import * as THREE from 'three';
import { LEVELS } from '../config';
import { project } from '../geo/project';
import type { ToolId, Vec3 } from '../types';
import type { SparseGrid } from '../voxel/grid';
import { BELT, stepTool } from './belt';
import type { BackdropIndex } from './raycast';

export const PLAYER = {
  radius: 0.35,
  height: 1.8,
  eye: 1.62,
  stepUp: 0.55, // walks up one 0.5 m voxel without jumping
  walk: 6,
  run: 12,
  fly: 30,
  flyFast: 120, // a 200 m SkyPark is a few seconds away
  gravity: 26,
  jump: 8.5,
  maxFall: 60,
} as const;

export interface PlayerState {
  pos: Vec3; // feet, metres
  vel: Vec3;
  yaw: number; // radians; 0 looks along -z, positive turns left (three.js rotation.y)
  pitch: number;
  fly: boolean;
  onGround: boolean;
}

export interface PlayerInput {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  jump: boolean; // walk: jump, fly: up
  down: boolean; // fly: down
  fast: boolean;
}

export interface PlayerWorld {
  /** The mirror grid: standing structure and debris-free voxels are solid to the player. */
  grid: SparseGrid;
  backdrop?: BackdropIndex | null;
  /** Walkable ground height at (x, z). Default: land level everywhere; wiring passes the land/water test. */
  groundY?: (x: number, z: number) => number;
}

/** Event Plaza promenade, between the Shoppes and the water, looking across at the three towers. */
const SPAWN_LATLON: [number, number] = [1.28415, 103.85835];
const LOOK_AT: [number, number] = [0, 0]; // Tower 2 base (the world origin)
// The Shoppes podium (15 m) stands 30 m ahead of the spawn; tilt up so the towers rise over it in the first frame.
const SPAWN_PITCH = 0.45;

export function spawnState(): PlayerState {
  const [x, z] = project(SPAWN_LATLON[0], SPAWN_LATLON[1]);
  const yaw = Math.atan2(-(LOOK_AT[0] - x), -(LOOK_AT[1] - z));
  return { pos: [x, LEVELS.land + 0.5, z], vel: [0, 0, 0], yaw, pitch: SPAWN_PITCH, fly: false, onGround: false };
}

const EPS = 1e-5;

function collides(w: PlayerWorld, x: number, y: number, z: number): boolean {
  const r = PLAYER.radius;
  if (y < (w.groundY ? w.groundY(x, z) : LEVELS.land) - 1e-4) return true;
  const lo: Vec3 = [x - r + EPS, y + EPS, z - r + EPS];
  const hi: Vec3 = [x + r - EPS, y + PLAYER.height - EPS, z + r - EPS];
  if (w.backdrop?.blocks(lo, hi)) return true;
  const g = w.grid, s = g.voxelSize;
  const x0 = Math.floor((lo[0] - g.origin[0]) / s), x1 = Math.floor((hi[0] - g.origin[0]) / s);
  const y0 = Math.floor((lo[1] - g.origin[1]) / s), y1 = Math.floor((hi[1] - g.origin[1]) / s);
  const z0 = Math.floor((lo[2] - g.origin[2]) / s), z1 = Math.floor((hi[2] - g.origin[2]) / s);
  for (let iz = z0; iz <= z1; iz++) for (let iy = y0; iy <= y1; iy++) for (let ix = x0; ix <= x1; ix++) if (g.get(ix, iy, iz) !== 0) return true;
  return false;
}

/**
 * Moves along one axis; on contact, bisects to the surface. Returns true when blocked. A body that already overlaps
 * something (debris landed on it) moves freely so it can walk out.
 */
function moveAxis(s: PlayerState, w: PlayerWorld, axis: 0 | 1 | 2, delta: number): boolean {
  if (delta === 0) return false;
  const p = s.pos;
  const old = p[axis];
  if (collides(w, p[0], p[1], p[2])) { p[axis] = old + delta; return false; }
  p[axis] = old + delta;
  if (!collides(w, p[0], p[1], p[2])) return false;
  let lo = 0, hi = 1;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    p[axis] = old + delta * mid;
    if (collides(w, p[0], p[1], p[2])) hi = mid; else lo = mid;
  }
  p[axis] = old + delta * lo;
  return true;
}

/** Pure, fixed-step player physics (walk with gravity, or fly), colliding with the mirror grid and the backdrop. */
export function stepPlayer(s: PlayerState, input: PlayerInput, dt: number, w: PlayerWorld): void {
  const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw);
  const fwd = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
  const side = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const speed = s.fly ? (input.fast ? PLAYER.flyFast : PLAYER.fly) : input.fast ? PLAYER.run : PLAYER.walk;

  // look direction on the ground plane; in fly mode forward follows the pitch too
  const cp = s.fly ? Math.cos(s.pitch) : 1;
  const dx = -sin * cp * fwd + cos * side;
  const dz = -cos * cp * fwd - sin * side;
  const dy = s.fly ? Math.sin(s.pitch) * fwd : 0;
  const len = Math.hypot(dx, dy, dz);
  const k = s.fly ? 6 : s.onGround ? 14 : 3; // acceleration smoothing
  const a = Math.min(1, k * dt);
  const tx = len ? (dx / len) * speed : 0, tz = len ? (dz / len) * speed : 0;
  s.vel[0] += (tx - s.vel[0]) * a;
  s.vel[2] += (tz - s.vel[2]) * a;

  if (s.fly) {
    const climb = (input.jump ? 1 : 0) - (input.down ? 1 : 0);
    const ty = (len ? (dy / len) * speed : 0) + climb * speed;
    s.vel[1] += (ty - s.vel[1]) * a;
  } else {
    if (input.jump && s.onGround) { s.vel[1] = PLAYER.jump; s.onGround = false; }
    s.vel[1] = Math.max(-PLAYER.maxFall, s.vel[1] - PLAYER.gravity * dt);
  }

  for (const axis of [0, 2] as const) {
    const startY = s.pos[1], startAxis = s.pos[axis];
    if (!moveAxis(s, w, axis, s.vel[axis] * dt)) continue;
    // Blocked: a walking player on the ground steps up a ledge of up to stepUp (one voxel) instead of stopping.
    if (!s.fly && s.onGround) {
      const stuckAt = s.pos[axis];
      s.pos[1] = startY + PLAYER.stepUp;
      s.pos[axis] = startAxis + s.vel[axis] * dt;
      if (!collides(w, s.pos[0], s.pos[1], s.pos[2])) continue;
      s.pos[1] = startY;
      s.pos[axis] = stuckAt;
    }
    s.vel[axis] = 0;
  }

  const blockedY = moveAxis(s, w, 1, s.vel[1] * dt);
  if (blockedY) {
    s.onGround = s.vel[1] < 0 && !s.fly;
    s.vel[1] = 0;
  } else if (s.vel[1] !== 0) {
    s.onGround = false;
  }
}

// ---- first-person controller (pointer lock + keyboard) -------------------------------------------------------------

export interface PlayerHandlers {
  onUse?(origin: Vec3, dir: Vec3, tool: ToolId): void;
  onSelect?(tool: ToolId): void;
  onDetonate?(): void;
  onReset?(): void;
  /** Pointer lock was lost (Esc or alt-tab; the browser eats the Esc keydown while locked): show the menu. */
  onMenu?(): void;
  onLockChange?(locked: boolean, reason?: string): void;
  onFlyChange?(fly: boolean): void;
}

const LOOK = 0.0022;
/** Wheel travel (px) that moves the belt one slot. */
export const WHEEL_STEP = 50;
const LINE_PX = 16; // a wheel that reports lines instead of pixels
const PITCH_LIMIT = Math.PI / 2 - 0.01;

export class Player {
  readonly state: PlayerState = spawnState();
  tool: ToolId = 'rocket';
  /** The tool Q swaps back to. */
  previous: ToolId = 'charge';
  locked = false;
  paused = true; // update() does nothing until the game is running

  private readonly input: PlayerInput = { forward: false, back: false, left: false, right: false, jump: false, down: false, fast: false };
  private readonly disposers: (() => void)[] = [];
  private wheel = 0;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly dom: HTMLElement,
    private readonly world: PlayerWorld,
    private readonly handlers: PlayerHandlers = {},
  ) {
    camera.rotation.order = 'YXZ';
    const doc = dom.ownerDocument;
    const on = <E extends Event>(t: EventTarget, type: string, fn: (e: E) => void) => {
      t.addEventListener(type, fn as EventListener);
      this.disposers.push(() => t.removeEventListener(type, fn as EventListener));
    };
    on<KeyboardEvent>(doc, 'keydown', (e) => this.key(e, true));
    on<KeyboardEvent>(doc, 'keyup', (e) => this.key(e, false));
    on<MouseEvent>(doc, 'mousemove', (e) => {
      if (!this.locked) return;
      this.state.yaw -= e.movementX * LOOK;
      this.state.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.state.pitch - e.movementY * LOOK));
    });
    on<MouseEvent>(dom, 'mousedown', (e) => {
      if (e.button !== 0 || !this.locked || this.paused) return;
      this.handlers.onUse?.(this.eye(), this.look(), this.tool);
    });
    on<WheelEvent>(doc, 'wheel', (e) => {
      if (!this.locked || this.paused) return;
      this.wheel += e.deltaY * (e.deltaMode === 1 ? LINE_PX : 1);
      const steps = Math.trunc(this.wheel / WHEEL_STEP);
      if (steps === 0) return;
      this.wheel -= steps * WHEEL_STEP;
      for (let i = 0; i < Math.abs(steps); i++) this.select(stepTool(this.tool, steps > 0 ? 1 : -1));
    });
    on(doc, 'pointerlockchange', () => {
      const locked = doc.pointerLockElement === dom;
      const was = this.locked;
      this.locked = locked;
      this.paused = !locked;
      if (!locked) this.releaseKeys();
      this.handlers.onLockChange?.(locked, locked ? undefined : 'Pointer lock was lost');
      if (was && !locked) this.handlers.onMenu?.();
    });
    on(doc, 'pointerlockerror', () => this.handlers.onLockChange?.(false, 'The browser refused pointer lock'));
    on(dom.ownerDocument.defaultView ?? window, 'blur', () => this.releaseKeys());
    this.syncCamera();
  }

  /** Call from a user gesture ("Click to play"). */
  lock(): void {
    void this.dom.requestPointerLock();
  }

  eye(): Vec3 {
    const p = this.state.pos;
    return [p[0], p[1] + PLAYER.eye, p[2]];
  }

  look(): Vec3 {
    const { yaw, pitch } = this.state;
    const cp = Math.cos(pitch);
    return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
  }

  /** Puts `tool` in hand. Choosing the one already held keeps Q's target and just reports the selection again (the HUD re-shows its hint). */
  select(tool: ToolId): void {
    if (tool !== this.tool) {
      this.previous = this.tool;
      this.tool = tool;
    }
    this.handlers.onSelect?.(tool);
  }

  respawn(): void {
    Object.assign(this.state, spawnState());
  }

  update(dt: number): void {
    if (!this.paused) stepPlayer(this.state, this.input, dt, this.world);
    this.syncCamera();
  }

  dispose(): void {
    for (const d of this.disposers.splice(0)) d();
  }

  private syncCamera(): void {
    const e = this.eye();
    this.camera.position.set(e[0], e[1], e[2]);
    this.camera.rotation.set(this.state.pitch, this.state.yaw, 0);
  }

  private releaseKeys(): void {
    for (const k of Object.keys(this.input) as (keyof PlayerInput)[]) this.input[k] = false;
  }

  private key(e: KeyboardEvent, down: boolean): void {
    const i = this.input;
    switch (e.code) {
      case 'KeyW': case 'ArrowUp': i.forward = down; break;
      case 'KeyS': case 'ArrowDown': i.back = down; break;
      case 'KeyA': case 'ArrowLeft': i.left = down; break;
      case 'KeyD': case 'ArrowRight': i.right = down; break;
      case 'Space': i.jump = down; if (down) e.preventDefault(); break;
      case 'KeyC': case 'ControlLeft': i.down = down; break;
      case 'ShiftLeft': case 'ShiftRight': i.fast = down; break;
      default:
        if (!down || e.repeat) return;
        const slot = BELT.find((b) => `Digit${b.key}` === e.code);
        if (e.code === 'KeyF') { this.state.fly = !this.state.fly; this.handlers.onFlyChange?.(this.state.fly); }
        else if (slot) this.select(slot.id);
        else if (e.code === 'KeyQ') this.select(this.previous);
        else if (e.code === 'KeyG' && !this.paused) this.handlers.onDetonate?.();
        else if (e.code === 'KeyR') this.handlers.onReset?.();
    }
  }
}
