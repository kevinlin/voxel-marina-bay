import {
  Color,
  DynamicDrawUsage,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
} from 'three';
import type { Scene } from 'three';
import type { Vec3 } from '../config';

/** Same shape as the Debris `onEvent` payload (T9). */
export interface FxEvent {
  kind: 'impact' | 'splash' | 'shatter';
  p: Vec3;
  energy: number;
}

const VERT = /* glsl */ `
attribute vec3 aOffset;
attribute float aSize;
attribute vec4 aColor;
varying vec2 vUv;
varying vec4 vColor;
#include <fog_pars_vertex>
void main() {
  vec4 mvPosition = modelViewMatrix * vec4(aOffset, 1.0);
  mvPosition.xy += position.xy * aSize;
  vUv = position.xy;
  vColor = aColor;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */ `
varying vec2 vUv;
varying vec4 vColor;
#include <fog_pars_fragment>
void main() {
  #ifdef HARD
    float m = 1.0 - smoothstep(0.78, 1.0, (abs(vUv.x) + abs(vUv.y)) * 2.0);
  #else
    float m = 1.0 - smoothstep(0.3, 1.0, length(vUv) * 2.0);
    m *= m;
  #endif
  gl_FragColor = vec4(vColor.rgb, vColor.a * m);
  if (gl_FragColor.a < 0.01) discard;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

interface Spawn {
  p: Vec3;
  v: Vec3;
  life: number;
  size0: number;
  size1: number;
  color: number;
  alpha: number;
  /** m/s^2 downward; negative rises (hot smoke). */
  gravity: number;
  /** 1/s velocity damping. */
  drag: number;
  /** Die on reaching this height (water surface for splashes and shards). */
  floor?: number;
}

/** One instanced billboard batch: CPU simulation in struct-of-arrays, one draw call. */
class Pool {
  n = 0;
  readonly mesh: Mesh;
  private readonly geo = new InstancedBufferGeometry();
  private readonly mat: ShaderMaterial;
  private readonly offset: InstancedBufferAttribute;
  private readonly size: InstancedBufferAttribute;
  private readonly color: InstancedBufferAttribute;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly s0: Float32Array;
  private readonly s1: Float32Array;
  private readonly rgb: Float32Array;
  private readonly a0: Float32Array;
  private readonly grav: Float32Array;
  private readonly drag: Float32Array;
  private readonly floor: Float32Array;
  private readonly tmp = new Color();
  private dirty = false;

  constructor(readonly cap: number, hard: boolean) {
    const f = (k = 1) => new Float32Array(cap * k);
    this.px = f(); this.py = f(); this.pz = f();
    this.vx = f(); this.vy = f(); this.vz = f();
    this.age = f(); this.life = f(); this.s0 = f(); this.s1 = f();
    this.rgb = f(3); this.a0 = f(); this.grav = f(); this.drag = f(); this.floor = f();

    this.geo.setAttribute('position', new Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.offset = new InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(DynamicDrawUsage);
    this.size = new InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(DynamicDrawUsage);
    this.color = new InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(DynamicDrawUsage);
    this.geo.setAttribute('aOffset', this.offset);
    this.geo.setAttribute('aSize', this.size);
    this.geo.setAttribute('aColor', this.color);
    this.geo.instanceCount = 0;

    this.mat = new ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: UniformsUtils.clone(UniformsLib.fog),
      defines: hard ? { HARD: 1 } : {},
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    this.mesh = new Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false; // positions are per-instance, the base quad's bounds mean nothing
    this.mesh.renderOrder = 10;
  }

  emit(s: Spawn): void {
    const i = this.n < this.cap ? this.n++ : (Math.random() * this.cap) | 0; // full: replace a random live particle
    this.px[i] = s.p[0]; this.py[i] = s.p[1]; this.pz[i] = s.p[2];
    this.vx[i] = s.v[0]; this.vy[i] = s.v[1]; this.vz[i] = s.v[2];
    this.age[i] = 0; this.life[i] = s.life;
    this.s0[i] = s.size0; this.s1[i] = s.size1;
    this.tmp.set(s.color);
    this.rgb[i * 3] = this.tmp.r; this.rgb[i * 3 + 1] = this.tmp.g; this.rgb[i * 3 + 2] = this.tmp.b;
    this.a0[i] = s.alpha; this.grav[i] = s.gravity; this.drag[i] = s.drag;
    this.floor[i] = s.floor ?? -Infinity;
    this.dirty = true;
  }

  private move(from: number, to: number): void {
    for (const a of [this.px, this.py, this.pz, this.vx, this.vy, this.vz, this.age, this.life, this.s0, this.s1, this.a0, this.grav, this.drag, this.floor]) a[to] = a[from];
    for (let k = 0; k < 3; k++) this.rgb[to * 3 + k] = this.rgb[from * 3 + k];
  }

  update(dt: number): void {
    if (this.n === 0 && !this.dirty) return;
    for (let i = 0; i < this.n; ) {
      this.age[i] += dt;
      const t = this.age[i] / this.life[i];
      if (t >= 1 || !Number.isFinite(this.px[i] + this.py[i] + this.pz[i]) || (this.py[i] < this.floor[i] && this.age[i] > 0.05)) {
        this.move(--this.n, i);
        continue;
      }
      const damp = Math.exp(-this.drag[i] * dt);
      this.vx[i] *= damp;
      this.vz[i] *= damp;
      this.vy[i] = (this.vy[i] - this.grav[i] * dt) * damp;
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;

      const fade = Math.min(1, this.age[i] / 0.08) * (1 - t) ** 1.5;
      this.offset.setXYZ(i, this.px[i], this.py[i], this.pz[i]);
      this.size.setX(i, this.s0[i] + (this.s1[i] - this.s0[i]) * Math.sqrt(t));
      this.color.setXYZW(i, this.rgb[i * 3], this.rgb[i * 3 + 1], this.rgb[i * 3 + 2], this.a0[i] * fade);
      i++;
    }
    this.geo.instanceCount = this.n;
    this.offset.needsUpdate = this.size.needsUpdate = this.color.needsUpdate = true;
    this.dirty = false;
  }

  clear(): void {
    this.n = 0;
    this.geo.instanceCount = 0;
    this.dirty = false;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = (colors: number[]) => colors[(Math.random() * colors.length) | 0];
/** Energy of unknown scale (log-compressed) to 0.1..1. */
const intensity = (energy: number) => Math.min(1, Math.max(0.1, Math.log10(1 + Math.max(0, energy)) / 6));
/** Random unit-ish direction in the upper-biased half sphere. */
const dir = (up = 0.5): Vec3 => {
  const a = rnd(0, Math.PI * 2);
  const y = rnd(-0.2, 1) * up + 0.15;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  return [Math.cos(a) * r, y, Math.sin(a) * r];
};

const DUST = [0xa8a196, 0xb7ae9f, 0x948d84, 0xc2b9a8];
const SMOKE = [0x3b3835, 0x4a4642, 0x55504a];
const FIRE = [0xffb347, 0xff8a2b, 0xffd27a];
const GLASS = [0xd2e8f4, 0xa8cbe0, 0xe9f5fb, 0x8fb4c9];
const WATER = [0xeaf5fa, 0xcfe6f0, 0xffffff];

export interface ParticleCaps {
  dust?: number;
  glass?: number;
  splash?: number;
}

/** Dust/smoke, glass shards and splash plumes. Add once to the scene, call `update(dt)` each frame. */
export class Particles {
  private readonly dustPool: Pool;
  private readonly glassPool: Pool;
  private readonly splashPool: Pool;

  constructor(private readonly scene: Scene, caps: ParticleCaps = {}) {
    this.dustPool = new Pool(caps.dust ?? 3000, false);
    this.glassPool = new Pool(caps.glass ?? 2000, true);
    this.splashPool = new Pool(caps.splash ?? 1500, false);
    for (const p of [this.dustPool, this.glassPool, this.splashPool]) scene.add(p.mesh);
  }

  /** Wire this to `Debris.onEvent`. */
  handleEvent(e: FxEvent): void {
    const k = intensity(e.energy);
    if (e.kind === 'impact') this.dust(e.p, k);
    else if (e.kind === 'shatter') this.glass(e.p, k);
    else this.splash(e.p, k);
  }

  /** Dust cloud from a hit or a carve. `k` is 0..1 strength. */
  dust(p: Vec3, k = 0.5): void {
    const n = Math.round(4 + k * 30);
    for (let i = 0; i < n; i++) {
      const d = dir(0.6);
      const sp = rnd(0.5, 1.5 + k * 5);
      const size0 = rnd(0.8, 1.6) * (0.6 + k * 1.6);
      this.dustPool.emit({
        p: [p[0] + rnd(-1, 1) * k, p[1], p[2] + rnd(-1, 1) * k],
        v: [d[0] * sp, d[1] * sp, d[2] * sp],
        life: rnd(1.8, 3.6 + k * 2),
        size0,
        size1: size0 * rnd(3, 5),
        color: pick(DUST),
        alpha: rnd(0.25, 0.5),
        gravity: -0.4,
        drag: 1.3,
      });
    }
  }

  /** Rocket or charge blast of the given radius (m): flash, smoke and dust. */
  explosion(p: Vec3, radius = 2.5): void {
    const flash = Math.round(6 + radius * 2);
    for (let i = 0; i < flash; i++) {
      const d = dir(0.8);
      const sp = rnd(1, 3 + radius * 2);
      this.dustPool.emit({
        p,
        v: [d[0] * sp, d[1] * sp, d[2] * sp],
        life: rnd(0.3, 0.7),
        size0: radius * rnd(0.4, 0.8),
        size1: radius * rnd(1.6, 2.4),
        color: pick(FIRE),
        alpha: 0.9,
        gravity: -1,
        drag: 2,
      });
    }
    const smoke = Math.round(8 + radius * 3);
    for (let i = 0; i < smoke; i++) {
      const d = dir(0.9);
      const sp = rnd(0.5, 2 + radius);
      this.dustPool.emit({
        p,
        v: [d[0] * sp, d[1] * sp + 1.5, d[2] * sp],
        life: rnd(2.5, 5),
        size0: radius * rnd(0.6, 1),
        size1: radius * rnd(2.5, 4),
        color: pick(SMOKE),
        alpha: rnd(0.35, 0.6),
        gravity: -0.8,
        drag: 0.9,
      });
    }
    this.dust(p, Math.min(1, radius / 6));
  }

  /** Alias for a voxel carve of radius `r` (m) that has no tool explosion of its own, e.g. an impact carve. */
  carve(c: Vec3, r: number): void {
    this.dust(c, Math.min(1, r / 6));
  }

  glass(p: Vec3, k = 0.5): void {
    const n = Math.round(10 + k * 60);
    for (let i = 0; i < n; i++) {
      const d = dir(1);
      const sp = rnd(2, 5 + k * 8);
      this.glassPool.emit({
        p: [p[0] + rnd(-1, 1), p[1] + rnd(-1, 1), p[2] + rnd(-1, 1)],
        v: [d[0] * sp, d[1] * sp, d[2] * sp],
        life: rnd(1.5, 3),
        size0: rnd(0.12, 0.32),
        size1: rnd(0.08, 0.2),
        color: pick(GLASS),
        alpha: 0.95,
        gravity: 9.8,
        drag: 0.25,
        floor: -6,
      });
    }
  }

  /** Plume where something enters water; `p` should be at the surface (y ~ 0). */
  splash(p: Vec3, k = 0.5): void {
    const n = Math.round(12 + k * 70);
    for (let i = 0; i < n; i++) {
      const a = rnd(0, Math.PI * 2);
      const h = rnd(0.3, 3.5) * (0.4 + k * 1.5);
      this.splashPool.emit({
        p: [p[0], 0, p[2]],
        v: [Math.cos(a) * h, rnd(5, 12) * (0.5 + k), Math.sin(a) * h],
        life: rnd(1.2, 2.2),
        size0: rnd(0.3, 0.7) * (0.6 + k),
        size1: rnd(0.4, 0.9) * (0.6 + k),
        color: pick(WATER),
        alpha: 0.8,
        gravity: 9.8,
        drag: 0.3,
        floor: 0,
      });
    }
    const foam = Math.round(3 + k * 6);
    for (let i = 0; i < foam; i++) {
      const a = rnd(0, Math.PI * 2);
      const sp = rnd(1, 3) * (0.5 + k);
      this.splashPool.emit({
        p: [p[0], 0.3, p[2]],
        v: [Math.cos(a) * sp, 0, Math.sin(a) * sp],
        life: rnd(1.5, 2.5),
        size0: 1,
        size1: 5 + k * 9,
        color: 0xffffff,
        alpha: 0.45,
        gravity: 0,
        drag: 1,
      });
    }
  }

  update(dt: number): void {
    const step = Math.min(dt, 0.1);
    this.dustPool.update(step);
    this.glassPool.update(step);
    this.splashPool.update(step);
  }

  /** Live particle count. */
  count(): number {
    return this.dustPool.n + this.glassPool.n + this.splashPool.n;
  }

  /** R: drop every particle. */
  clear(): void {
    this.dustPool.clear();
    this.glassPool.clear();
    this.splashPool.clear();
  }

  dispose(): void {
    for (const p of [this.dustPool, this.glassPool, this.splashPool]) {
      this.scene.remove(p.mesh);
      p.dispose();
    }
  }
}
