import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  Group,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NearestFilter,
  PlaneGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
} from 'three';
import type { Material, Texture } from 'three';
import { Water } from 'three/addons/objects/Water.js';
import { LEVELS, WORLD_BOX } from '../config';
import { project } from '../geo/project';
import type { GroundData, Polygon, Vec2 } from '../types';
import { landTriangles, ringArea } from '../world/ground';

const WATER_SIZE = 24000; // plane side; bigger than 2 x camera.far so the water always reaches the horizon
const SEA_SIZE = 80000;
const TEXTURE_MAX = 8192;

/**
 * Vertical wall along every edge of every land ring, from `top` down to `bottom`, facing the water.
 * Land outer rings are positive, holes negative (src/world/ground.ts), and land is on the same side of every ring's
 * direction of travel, so water is the other side: out of an outer ring, into a hole.
 * Non-indexed triangles with per-vertex normals, wound counter-clockwise seen from the water.
 */
export function buildSkirt(g: GroundData, top: number, bottom: number): { positions: Float32Array; normals: Float32Array } {
  const pos: number[] = [];
  const nor: number[] = [];
  const wall = (a: Vec2, b: Vec2, outwardSign: 1 | -1) => {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-9) return;
    // (A, D, C) is wound with normal (-dz, dx); the other winding gives (dz, -dx)
    const nx = (outwardSign * dz) / len;
    const nz = (-outwardSign * dx) / len;
    const A = [a[0], top, a[1]];
    const B = [b[0], top, b[1]];
    const C = [b[0], bottom, b[1]];
    const D = [a[0], bottom, a[1]];
    const tris = outwardSign === -1 ? [A, D, C, A, C, B] : [A, C, D, A, B, C];
    for (const v of tris) {
      pos.push(v[0], v[1], v[2]);
      nor.push(nx, 0, nz);
    }
  };
  const ring = (r: Vec2[], isHole: boolean) => {
    if (r.length < 3) return;
    // outward normal of a CCW (positive-area) ring edge is (dz, -dx); holes face the other way
    const s = Math.sign(ringArea(r)) * (isHole ? -1 : 1);
    for (let i = 0; i < r.length; i++) wall(r[i], r[(i + 1) % r.length], s > 0 ? 1 : -1);
  };
  for (const p of g.land) {
    ring(p.outer, false);
    for (const h of p.holes) ring(h, true);
  }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nor) };
}

/** Land surface, quay walls, bay floor, outer sea and the reflective water. Add it with SceneKit.attachGround. */
export class Ground extends Group {
  readonly water: Water;
  /** Materials that receive CSM sun shadows (pass each to SceneKit.useShadows). */
  readonly shadowMaterials: Material[];

  constructor(water: Water, shadowMaterials: Material[]) {
    super();
    this.water = water;
    this.shadowMaterials = shadowMaterials;
  }

  tick(dt: number): void {
    this.water.material.uniforms.time.value += dt;
  }

  setSun(direction: Vector3): void {
    this.water.material.uniforms.sunDirection.value.copy(direction).normalize();
  }
}

function worldRect() {
  const [x0, z1] = project(WORLD_BOX.s, WORLD_BOX.w);
  const [x1, z0] = project(WORLD_BOX.n, WORLD_BOX.e);
  return { x0, z0, x1, z1 };
}

function polyPath(ctx: CanvasRenderingContext2D, polys: Polygon[]) {
  ctx.beginPath();
  for (const p of polys) {
    for (const r of [p.outer, ...p.holes]) {
      r.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt[0], pt[1]) : ctx.lineTo(pt[0], pt[1])));
      ctx.closePath();
    }
  }
}

/** Rasterises paving, parks, construction and roads at `ppm` pixels per metre; x east -> right, z south -> down. */
function paintGroundCanvas(g: GroundData, x0: number, z0: number, w: number, h: number, ppm: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * ppm);
  canvas.height = Math.ceil(h * ppm);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#b3b0a6';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(ppm, 0, 0, ppm, -x0 * ppm, -z0 * ppm);

  ctx.fillStyle = '#6f9a5a';
  polyPath(ctx, g.parks);
  ctx.fill('evenodd');
  ctx.fillStyle = '#a7977a';
  polyPath(ctx, g.construction);
  ctx.fill('evenodd');

  ctx.strokeStyle = '#74777b';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  for (const road of g.roads) {
    if (road.pts.length < 2) continue;
    ctx.lineWidth = Math.max(road.width, 1);
    ctx.beginPath();
    road.pts.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt[0], pt[1]) : ctx.lineTo(pt[0], pt[1])));
    ctx.stroke();
  }

  // per-texel brightness noise: keeps 1 m texels reading as voxel-scale grain instead of flat colour
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  let s = 0x9e3779b9;
  for (let i = 0; i < d.length; i += 4) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    const k = 1 + (((s >>> 0) / 4294967296) - 0.5) * 0.09;
    d[i] = d[i] * k;
    d[i + 1] = d[i + 1] * k;
    d[i + 2] = d[i + 2] * k;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export function buildGround(g: GroundData): Ground {
  const rect = worldRect();
  const cx = (rect.x0 + rect.x1) / 2;
  const cz = (rect.z0 + rect.z1) / 2;
  const w = rect.x1 - rect.x0;
  const h = rect.z1 - rect.z0;
  const shadowMaterials: Material[] = [];

  // --- land surface at +2, built from the shared land triangles so water shows through wherever land has holes
  const tri = landTriangles(g);
  const vCount = tri.length / 2;
  const lp = new Float32Array(vCount * 3);
  const ln = new Float32Array(vCount * 3);
  const luv = new Float32Array(vCount * 2);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const x = tri[i * 2], z = tri[i * 2 + 1];
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  if (!Number.isFinite(minX)) { minX = rect.x0; maxX = rect.x1; minZ = rect.z0; maxZ = rect.z1; }
  const tw = maxX - minX;
  const th = maxZ - minZ;
  for (let i = 0; i < vCount; i++) {
    const x = tri[i * 2], z = tri[i * 2 + 1];
    lp.set([x, LEVELS.land, z], i * 3);
    ln.set([0, 1, 0], i * 3);
    luv.set([(x - minX) / tw, 1 - (z - minZ) / th], i * 2); // canvas row 0 is the north edge; flipY puts it at v = 1
  }
  const landGeo = new BufferGeometry();
  landGeo.setAttribute('position', new BufferAttribute(lp, 3));
  landGeo.setAttribute('normal', new BufferAttribute(ln, 3));
  landGeo.setAttribute('uv', new BufferAttribute(luv, 2));
  landGeo.computeBoundingSphere();

  const ppm = Math.min(1, TEXTURE_MAX / Math.max(tw, th)); // 1 px per metre unless that exceeds the texture limit
  const landTex: Texture = new CanvasTexture(paintGroundCanvas(g, minX, minZ, tw, th, ppm));
  landTex.colorSpace = SRGBColorSpace; // colour texture
  landTex.magFilter = NearestFilter; // crisp 1 m texels, in keeping with the voxel look
  landTex.minFilter = LinearMipmapLinearFilter;
  landTex.generateMipmaps = true;
  landTex.anisotropy = 8;
  const landMat = new MeshStandardMaterial({ map: landTex, roughness: 0.95, metalness: 0 });
  const land = new Mesh(landGeo, landMat);
  land.name = 'land';
  land.receiveShadow = true;
  shadowMaterials.push(landMat);

  // --- quay walls from +2 down to the bay floor along every land edge
  const skirt = buildSkirt(g, LEVELS.land, LEVELS.bayFloor);
  const skirtGeo = new BufferGeometry();
  skirtGeo.setAttribute('position', new BufferAttribute(skirt.positions, 3));
  skirtGeo.setAttribute('normal', new BufferAttribute(skirt.normals, 3));
  skirtGeo.computeBoundingSphere();
  const skirtMat = new MeshStandardMaterial({ color: 0x7b7870, roughness: 0.95, metalness: 0, side: DoubleSide });
  const skirtMesh = new Mesh(skirtGeo, skirtMat);
  skirtMesh.name = 'quay-walls';
  skirtMesh.receiveShadow = true;
  shadowMaterials.push(skirtMat);

  // --- bay floor at -6 and an outer sea plane to the horizon (below the floor, so it never z-fights the water)
  const floorMat = new MeshStandardMaterial({ color: 0x4f5b52, roughness: 1, metalness: 0 });
  const floor = new Mesh(new PlaneGeometry(w + 600, h + 600).rotateX(-Math.PI / 2), floorMat);
  floor.name = 'bay-floor';
  floor.position.set(cx, LEVELS.bayFloor, cz);
  floor.receiveShadow = true;
  shadowMaterials.push(floorMat);

  const outerSea = new Mesh(new PlaneGeometry(SEA_SIZE, SEA_SIZE).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: 0x34585c }));
  outerSea.name = 'outer-sea';
  outerSea.position.set(cx, LEVELS.bayFloor - 0.5, cz);

  // --- water at 0: three's Water addon (flat reflection + normal-map ripples); normals map is linear data
  const normals = new TextureLoader().load(`${import.meta.env.BASE_URL}tex/waternormals.jpg`);
  normals.wrapS = normals.wrapT = RepeatWrapping;
  const water = new Water(new PlaneGeometry(WATER_SIZE, WATER_SIZE), {
    textureWidth: 512,
    textureHeight: 512,
    waterNormals: normals,
    sunDirection: new Vector3(-0.785, 0.4226, -0.453), // placeholder; SceneKit.attachGround calls setSun
    sunColor: 0xffe2b8,
    waterColor: 0x1d4650,
    distortionScale: 2.4,
    alpha: 0.92,
    fog: true,
  });
  water.material.transparent = true;
  water.rotation.x = -Math.PI / 2;
  water.position.set(cx, LEVELS.water, cz);
  water.name = 'water';

  const ground = new Ground(water, shadowMaterials);
  ground.name = 'ground';
  ground.add(outerSea, floor, water, skirtMesh, land);
  return ground;
}
