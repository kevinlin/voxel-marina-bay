import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  FrontSide,
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  Vector2,
} from 'three';
import type { Material, PerspectiveCamera, Texture, WebGLRenderer } from 'three';
import { LEVELS } from '../config';
import type { StreetsData, StreetSign, StreetSurface, Vec2 } from '../types';

/**
 * The street layer: carriageway, kerb band, pavement, parks and construction as triangle meshes straight from
 * streets.bin, kerb faces, one line decal mesh and instanced signs. Pure rendering; the offline builder
 * (src/world/streets.ts) decides what exists. At most 15 draw calls: 5 surfaces + kerb faces + markings + 4 sign kinds x
 * (plate, pole). Nothing here is raycast or collidable: the player and debris stay on LEVELS.land.
 */

/**
 * Render layer of the street meshes. The main camera enables it (scene.ts); the Water addon's mirror camera renders
 * layer 0 only, so the reflection skips map-wide street meshes it cannot cull (they cost up to ~6 ms of GPU per frame
 * there, and roads behind the quay walls never show in the bay).
 */
export const STREET_LAYER = 1;

/** Texture sets the ground can wear: the five ambientCG sets and the sign atlas. */
export type GroundKey = 'asphalt' | 'paving' | 'kerb' | 'grass' | 'soil' | 'signs';
export interface SurfaceTextures { albedo: Texture; normal: Texture }
export interface GroundTextures {
  asphalt: SurfaceTextures;
  paving: SurfaceTextures;
  kerb: SurfaceTextures;
  grass: SurfaceTextures;
  soil: SurfaceTextures;
  /** sign faces (public/tex/signs.webp); without it the plates keep their flat colour */
  signs?: Texture;
}

const SURFACE_KEYS = ['asphalt', 'paving', 'kerb', 'grass', 'soil'] as const;

/** Metres of ground one texture tile covers. */
const SPAN: Record<Exclude<GroundKey, 'signs'>, number> = { asphalt: 3, paving: 2, kerb: 1.5, grass: 2, soil: 2 };

/** Flat colours: what the ground shows until (or unless) its textures bind. */
const FLAT: Record<GroundKey, number> = {
  asphalt: 0x3a3c40,
  paving: 0xb3b0a6,
  kerb: 0xc4c1b8,
  grass: 0x6f9a5a,
  soil: 0xa7977a,
  signs: 0xdddddd,
};
const ROUGHNESS: Record<Exclude<GroundKey, 'signs'>, number> = { asphalt: 0.95, paving: 0.9, kerb: 0.9, grass: 1, soil: 1 };

const SURFACES: { name: StreetSurface; key: Exclude<GroundKey, 'signs'>; y: number }[] = [
  { name: 'carriageway', key: 'asphalt', y: LEVELS.land },
  { name: 'kerb', key: 'kerb', y: LEVELS.pavement },
  { name: 'pavement', key: 'paving', y: LEVELS.pavement },
  { name: 'parks', key: 'grass', y: LEVELS.pavement },
  { name: 'construction', key: 'soil', y: LEVELS.pavement },
];

/** Standard material for one ground texture set. `userData.groundKey` is what bindGroundTextures looks for. */
export function groundMaterial(key: Exclude<GroundKey, 'signs'>, doubleSided = false): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: FLAT[key], roughness: ROUGHNESS[key], metalness: 0, side: doubleSided ? DoubleSide : FrontSide });
  material.userData.groundKey = key;
  return material;
}

function configure(texture: Texture, span: number | undefined, colour: boolean): void {
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.anisotropy = 8;
  if (colour) texture.colorSpace = SRGBColorSpace;
  if (span) texture.repeat.set(1 / span, 1 / span); // UVs are world metres
}

/** Swaps the maps of every ground material under `root`. Meshes and geometry stay as they are. */
export function bindGroundTextures(root: Object3D, tex: GroundTextures): void {
  root.traverse((o) => {
    const material = (o as Mesh).material as Material | Material[] | undefined;
    if (!material || Array.isArray(material)) return;
    const key = material.userData.groundKey as GroundKey | undefined;
    const standard = material as MeshStandardMaterial;
    if (key === 'signs') {
      if (!tex.signs) return;
      configure(tex.signs, undefined, true);
      standard.map = tex.signs;
    } else if (key) {
      const set = tex[key];
      configure(set.albedo, SPAN[key], true);
      configure(set.normal, SPAN[key], false);
      standard.map = set.albedo;
      standard.normalMap = set.normal;
    } else {
      return;
    }
    standard.color.set(0xffffff);
    standard.needsUpdate = true;
  });
}

/**
 * Loads `<base>tex/ground/<name>-{albedo,normal}.webp` for the five sets and `<base>tex/signs.webp`.
 * Resolves `undefined` when any ground file is missing (the layer then keeps flat colours). A missing sign atlas only
 * leaves `signs` undefined.
 */
export async function loadGroundTextures(base: string): Promise<GroundTextures | undefined> {
  const loader = new TextureLoader();
  const urls = SURFACE_KEYS.flatMap((name) => [`${base}tex/ground/${name}-albedo.webp`, `${base}tex/ground/${name}-normal.webp`]);
  const [loaded, signs] = await Promise.all([
    Promise.allSettled(urls.map((url) => loader.loadAsync(url))),
    loader.loadAsync(`${base}tex/signs.webp`).catch(() => undefined),
  ]);
  const textures = loaded.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (textures.length !== urls.length) {
    for (const t of textures) t.dispose();
    signs?.dispose();
    return undefined;
  }
  const set = (i: number): SurfaceTextures => ({ albedo: textures[i * 2], normal: textures[i * 2 + 1] });
  return { asphalt: set(0), paving: set(1), kerb: set(2), grass: set(3), soil: set(4), signs };
}

// --- markings -------------------------------------------------------------------------------------------------------

/** A line projected narrower than FADE_HIGH pixels starts to fade; under FADE_LOW pixels it is gone. The shader uses the same numbers. */
const FADE_LOW = 0.25;
const FADE_HIGH = 1;

const smoothstep = (lo: number, hi: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

/** Radians per pixel for a vertical field of view (degrees) over `heightPx` pixels. */
export const pixelAngle = (fovDeg: number, heightPx: number): number => (2 * Math.tan((fovDeg * Math.PI) / 360)) / heightPx;

/**
 * Opacity of a marking line at `distance` metres, in [0, 1]: 1 while it is at least a pixel wide on screen, 0 once it
 * is under a quarter pixel, smooth in between. TS twin of the vertex shader's `vMarkFade`; never increases with distance.
 */
export function markingFade(distance: number, lineWidth: number, pixelAngle: number): number {
  if (!(distance > 0) || !(pixelAngle > 0)) return 1;
  return smoothstep(FADE_LOW, FADE_HIGH, lineWidth / (distance * pixelAngle));
}

/** Dash ranges along a line of `length` metres: `[on, off]` repeating from the start, the last one cut at the end. */
export function dashRanges(length: number, dash: [number, number] | null): [number, number][] {
  if (!(length > 0)) return [];
  if (!dash || dash[1] <= 0) return [[0, length]];
  const [on, off] = dash;
  if (!(on > 0)) return [];
  const period = on + off;
  const out: [number, number][] = [];
  for (let k = 0; k * period < length - 1e-6; k++) out.push([k * period, Math.min(k * period + on, length)]);
  return out;
}

const MARKING_LIFT = 0.02;
const COLOURS = { white: new Color(0xf1f1ec), yellow: new Color(0xf2c230) };

/** The part of a polyline between arclengths s0 and s1, with interpolated end points. */
function slice(pts: Vec2[], cum: number[], s0: number, s1: number): Vec2[] {
  const out: Vec2[] = [];
  const at = (i: number, s: number): Vec2 => {
    const t = (s - cum[i]) / (cum[i + 1] - cum[i]);
    return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    if (cum[i + 1] <= s0 || cum[i] >= s1) continue;
    if (!out.length) out.push(at(i, Math.max(s0, cum[i])));
    out.push(cum[i + 1] >= s1 ? at(i, s1) : pts[i + 1]);
    if (cum[i + 1] >= s1) break;
  }
  return out;
}

interface Ribbons { pos: number[]; uv: number[]; col: number[]; idx: number[] }

/** A strip of `width` metres along the polyline, mitred at the bends. uv = (-1 | +1 across the line, width in metres). */
function addRibbon(r: Ribbons, pts: Vec2[], width: number, colour: Color, y: number): void {
  const p = pts.filter((q, i) => i === 0 || Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) > 1e-6);
  if (p.length < 2) return;
  const half = width / 2;
  // left normal per segment, north up: (dz, -dx)
  const normals = p.slice(1).map((q, i) => {
    const dx = q[0] - p[i][0];
    const dz = q[1] - p[i][1];
    const len = Math.hypot(dx, dz);
    return [dz / len, -dx / len] as Vec2;
  });
  const base = r.pos.length / 3;
  for (let i = 0; i < p.length; i++) {
    let nx = normals[Math.min(i, normals.length - 1)][0];
    let nz = normals[Math.min(i, normals.length - 1)][1];
    if (i > 0 && i < p.length - 1) {
      const m: Vec2 = [normals[i - 1][0] + normals[i][0], normals[i - 1][1] + normals[i][1]];
      const ml = Math.hypot(m[0], m[1]);
      if (ml > 1e-6) {
        const mx = m[0] / ml;
        const mz = m[1] / ml;
        const scale = 1 / Math.max(mx * normals[i][0] + mz * normals[i][1], 0.5); // clamp sharp mitres
        nx = mx * scale;
        nz = mz * scale;
      }
    }
    for (const side of [1, -1]) {
      r.pos.push(p[i][0] + nx * half * side, y, p[i][1] + nz * half * side);
      r.uv.push(side, width);
      r.col.push(colour.r, colour.g, colour.b);
    }
  }
  for (let i = 0; i + 1 < p.length; i++) {
    const l0 = base + i * 2;
    const r0 = l0 + 1;
    const l1 = l0 + 2;
    const r1 = l0 + 3;
    r.idx.push(l0, r0, r1, l0, r1, l1); // faces +y for a left normal of (dz, -dx)
  }
}

function markingMaterial(): { material: MeshStandardMaterial; onRender: (renderer: WebGLRenderer, camera: unknown) => void } {
  const material = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.85,
    metalness: 0,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const uniforms = { uPixelAngle: { value: pixelAngle(50, 1000) } };
  material.customProgramCacheKey = () => 'street-markings-v1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uPixelAngle = uniforms.uPixelAngle;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
uniform float uPixelAngle;
varying float vMarkFade;
varying float vMarkAcross;`,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `#include <project_vertex>
// uv.y is the line width in metres: fade by its projected width in pixels (markingFade in streets.ts)
float markPixels = uv.y / max( length( mvPosition.xyz ) * uPixelAngle, 1e-6 );
vMarkFade = smoothstep( ${FADE_LOW.toFixed(2)}, ${FADE_HIGH.toFixed(2)}, markPixels );
vMarkAcross = uv.x;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
varying float vMarkFade;
varying float vMarkAcross;`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
float markAa = clamp( fwidth( vMarkAcross ), 1e-3, 1.0 );
diffuseColor.a *= vMarkFade * ( 1.0 - smoothstep( 1.0 - markAa, 1.0, abs( vMarkAcross ) ) );`,
      );
  };
  const size = new Vector2();
  return {
    material,
    onRender(renderer, camera) {
      const cam = camera as PerspectiveCamera;
      if (!cam.isPerspectiveCamera) return;
      const target = renderer.getRenderTarget();
      uniforms.uPixelAngle.value = pixelAngle(cam.fov, target ? target.height : renderer.getDrawingBufferSize(size).y);
    },
  };
}

// --- signs ----------------------------------------------------------------------------------------------------------

/** Cell order of public/tex/signs.webp, left to right; scripts/build-signs.ts draws them in this order. */
export const SIGN_ATLAS: StreetSign['kind'][] = ['stop', 'give-way', 'no-entry', 'signal'];

/** Pole height, plate size and the height of the plate's centre, metres above the pavement. */
const SIGN_DIMS: Record<StreetSign['kind'], { pole: number; size: number; centre: number }> = {
  stop: { pole: 2.6, size: 0.8, centre: 2.2 },
  'give-way': { pole: 2.6, size: 0.8, centre: 2.2 },
  'no-entry': { pole: 2.6, size: 0.8, centre: 2.2 },
  signal: { pole: 4.2, size: 1.3, centre: 3.4 },
};
const PLATE_OFFSET = 0.06; // the plate stands this far in front of the pole

const SIGN_FLAT: Record<StreetSign['kind'], number> = { stop: 0xc8102e, 'give-way': 0xe8e6e0, 'no-entry': 0xc8102e, signal: 0x25272a };

function signMeshes(signs: StreetSign[], poleMaterial: MeshStandardMaterial): InstancedMesh[] {
  const out: InstancedMesh[] = [];
  const dummy = new Object3D();
  for (const kind of SIGN_ATLAS) {
    const list = signs.filter((s) => s.kind === kind);
    if (!list.length) continue;
    const dim = SIGN_DIMS[kind];
    const cell = SIGN_ATLAS.indexOf(kind);

    const plate = new PlaneGeometry(dim.size, dim.size);
    const uv = plate.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setX(i, (cell + uv.getX(i)) / SIGN_ATLAS.length);
    plate.translate(0, dim.centre, PLATE_OFFSET);
    const pole = new CylinderGeometry(0.045, 0.05, dim.pole, 8).translate(0, dim.pole / 2, 0);

    const material = new MeshStandardMaterial({ color: SIGN_FLAT[kind], roughness: 0.6, metalness: 0, alphaTest: 0.5 });
    material.userData.groundKey = 'signs';
    const faces = new InstancedMesh(plate, material, list.length);
    faces.name = `signs-${kind}`;
    const poles = new InstancedMesh(pole, poleMaterial, list.length);
    poles.name = `signs-${kind}-pole`;
    list.forEach((sign, i) => {
      dummy.position.set(sign.p[0], LEVELS.pavement, sign.p[1]);
      const len = Math.hypot(sign.face[0], sign.face[1]);
      dummy.rotation.set(0, len > 1e-9 ? Math.atan2(sign.face[0], sign.face[1]) : 0, 0); // local +z -> face
      dummy.updateMatrix();
      faces.setMatrixAt(i, dummy.matrix);
      poles.setMatrixAt(i, dummy.matrix);
    });
    faces.instanceMatrix.needsUpdate = poles.instanceMatrix.needsUpdate = true;
    out.push(faces, poles);
  }
  return out;
}

// --- surfaces, kerb faces, walls ------------------------------------------------------------------------------------

/** One surface's slice of streets.bin as a flat mesh at `y`, UVs in world metres (u east, v north). */
function surfaceGeometry(bin: Float32Array, offset: number, count: number, y: number): BufferGeometry {
  const n = Math.floor(count / 3) * 3;
  const pos = new Float32Array(n * 3);
  const nor = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  for (let t = 0; t < n; t += 3) {
    const v = [0, 1, 2].map((k) => [bin[(offset + t + k) * 2], bin[(offset + t + k) * 2 + 1]]);
    // Render faces up whichever way the data is wound: cross.y of (b - a) x (c - a) in (x, z)
    const up = (v[1][1] - v[0][1]) * (v[2][0] - v[0][0]) - (v[1][0] - v[0][0]) * (v[2][1] - v[0][1]);
    if (up < 0) [v[1], v[2]] = [v[2], v[1]];
    for (let k = 0; k < 3; k++) {
      const o = t + k;
      pos.set([v[k][0], y, v[k][1]], o * 3);
      nor.set([0, 1, 0], o * 3);
      uv.set([v[k][0], -v[k][1]], o * 2);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('normal', new BufferAttribute(nor, 3));
  geo.setAttribute('uv', new BufferAttribute(uv, 2));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Vertical quads along each polyline from `bottom(i)` up to `top(i)`, facing the left (`side` = 1) or right (-1) of
 * the direction of travel, north up: left is (dz, -dx), right is (-dz, dx). uv = (arclength, height) in metres.
 */
function wallGeometry(lines: { pts: Vec2[]; top: number; bottom: number }[], side: 1 | -1): { positions: Float32Array; normals: Float32Array; uvs: Float32Array } {
  const pos: number[] = [];
  const nor: number[] = [];
  const uvs: number[] = [];
  for (const { pts, top, bottom } of lines) {
    let s = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 1e-9) continue;
      const nx = (side * dz) / len;
      const nz = (-side * dx) / len;
      const A = [a[0], top, a[1]];
      const B = [b[0], top, b[1]];
      const C = [b[0], bottom, b[1]];
      const D = [a[0], bottom, a[1]];
      const tris = side === 1 ? [A, C, D, A, B, C] : [A, D, C, A, C, B];
      for (const v of tris) {
        pos.push(v[0], v[1], v[2]);
        nor.push(nx, 0, nz);
        // u runs from the start of the segment to its end, whichever corner this is
        const atEnd = v === B || v === C;
        uvs.push(s + (atEnd ? len : 0), v[1]);
      }
      s += len;
    }
  }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nor), uvs: Float32Array.from(uvs) };
}

/** Quay walls from each shore segment's `top` down to the bay floor, facing the water (the right of a -> b, north up). */
export function buildShoreWalls(shore: StreetsData['shore']): { positions: Float32Array; normals: Float32Array } {
  const { positions, normals } = wallGeometry(shore.map((s) => ({ pts: s.pts, top: s.top, bottom: LEVELS.bayFloor })), -1);
  return { positions, normals };
}

function flatMesh(name: string, geometry: BufferGeometry, material: Material): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Meshes for the street layer, named `carriageway`, `kerb`, `pavement`, `parks`, `construction`, `kerb-faces`,
 * `markings`, and per sign kind `signs-<kind>` (plates) with `signs-<kind>-pole`. A layer the data leaves empty is
 * left out. Materials wear flat colours until bindGroundTextures runs.
 */
export function buildStreetMeshes(data: StreetsData, bin: Float32Array): Object3D[] {
  const objects: Object3D[] = [];
  const materials = Object.fromEntries(SURFACE_KEYS.map((key) => [key, groundMaterial(key)])) as Record<(typeof SURFACE_KEYS)[number], MeshStandardMaterial>;

  for (const { name, key, y } of SURFACES) {
    const { offset, count } = data.surfaces[name];
    if (offset < 0 || count < 0 || (offset + count) * 2 > bin.length) {
      throw new Error(`streets.bin is too short for ${name}: vertices ${offset}..${offset + count}, file holds ${bin.length / 2}`);
    }
    if (count >= 3) objects.push(flatMesh(name, surfaceGeometry(bin, offset, count, y), materials[key]));
  }

  const kerbs = wallGeometry(data.kerbs.map((pts) => ({ pts, top: LEVELS.pavement, bottom: LEVELS.land })), 1);
  if (kerbs.positions.length) {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(kerbs.positions, 3));
    geo.setAttribute('normal', new BufferAttribute(kerbs.normals, 3));
    geo.setAttribute('uv', new BufferAttribute(kerbs.uvs, 2));
    geo.computeBoundingSphere();
    // kerb-stone texture, two-sided so the face shows from the carriageway even if a polyline runs the other way
    objects.push(flatMesh('kerb-faces', geo, groundMaterial('kerb', true)));
  }

  const ribbons: Ribbons = { pos: [], uv: [], col: [], idx: [] };
  for (const line of data.markings) {
    const cum = [0];
    for (let i = 1; i < line.pts.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(line.pts[i][0] - line.pts[i - 1][0], line.pts[i][1] - line.pts[i - 1][1]));
    }
    for (const [s0, s1] of dashRanges(cum[cum.length - 1], line.dash)) {
      addRibbon(ribbons, slice(line.pts, cum, s0, s1), line.width, COLOURS[line.colour], LEVELS.land + MARKING_LIFT);
    }
  }
  if (ribbons.idx.length) {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(Float32Array.from(ribbons.pos), 3));
    geo.setAttribute('uv', new BufferAttribute(Float32Array.from(ribbons.uv), 2));
    geo.setAttribute('color', new BufferAttribute(Float32Array.from(ribbons.col), 3));
    geo.setIndex(new BufferAttribute(Uint32Array.from(ribbons.idx), 1));
    geo.computeVertexNormals(); // ribbons face +y
    geo.computeBoundingSphere();
    const { material, onRender } = markingMaterial();
    const mesh = flatMesh('markings', geo, material);
    mesh.renderOrder = 1;
    mesh.onBeforeRender = (renderer, _scene, camera) => onRender(renderer, camera);
    objects.push(mesh);
  }

  const pole = new MeshStandardMaterial({ color: 0x8b9094, roughness: 0.5, metalness: 0.4 });
  objects.push(...signMeshes(data.signs, pole));

  // The street layer is not part of the world the player or debris touches, and the water reflection skips it
  for (const root of objects) root.traverse((o) => { o.raycast = () => {}; o.layers.set(STREET_LAYER); });
  return objects;
}
