import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  TextureLoader,
  Vector3,
} from 'three';
import type { Material, Object3D } from 'three';
import { Water } from 'three/addons/objects/Water.js';
import { LEVELS, WORLD_BOX } from '../config';
import { project } from '../geo/project';
import type { GroundData, StreetsData, TextureStatus, Vec2 } from '../types';
import { landTriangles, ringArea } from '../world/ground';
import { bindGroundTextures, buildShoreWalls, buildStreetMeshes, groundMaterial, type GroundTextures } from './streets';

const WATER_SIZE = 24000; // plane side; bigger than 2 x camera.far so the water always reaches the horizon
const SEA_SIZE = 80000;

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

/** Street layer (or flat land), quay walls, bay floor, outer sea and the reflective water. Add it with SceneKit.attachGround. */
export class Ground extends Group {
  readonly water: Water;
  /** Materials that receive CSM sun shadows (pass each to SceneKit.useShadows). */
  readonly shadowMaterials: Material[];
  /** 'loading' until setGroundTextures runs; 'bound' once the textures are on the materials, 'missing' if there are none. */
  groundTextureState: NonNullable<TextureStatus['ground']> = 'loading';

  constructor(water: Water, shadowMaterials: Material[]) {
    super();
    this.water = water;
    this.shadowMaterials = shadowMaterials;
  }

  /** Puts the ground textures on the street materials, keeping the meshes. `undefined` keeps the flat colours. */
  setGroundTextures(tex: GroundTextures | undefined): void {
    if (!tex) {
      this.groundTextureState = 'missing';
      return;
    }
    bindGroundTextures(this, tex);
    this.groundTextureState = 'bound';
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

/**
 * Water, bay floor, outer sea and quay walls, plus the street layer. With `streets` the land is the street meshes and the
 * walls come from `streets.data.shore`, each as tall as the surface above it. Without them (the fetch failed) the land is
 * one flat mesh at LEVELS.land with walls from the land rings.
 */
export function buildGround(g: GroundData, streets?: { data: StreetsData; bin: Float32Array }): Ground {
  const rect = worldRect();
  const cx = (rect.x0 + rect.x1) / 2;
  const cz = (rect.z0 + rect.z1) / 2;
  const w = rect.x1 - rect.x0;
  const h = rect.z1 - rect.z0;
  const shadowMaterials: Material[] = [];
  const addShadow = (m: Material) => { if (!shadowMaterials.includes(m)) shadowMaterials.push(m); };
  const landLayer: Object3D[] = [];
  let walls: { positions: Float32Array; normals: Float32Array };

  if (streets) {
    landLayer.push(...buildStreetMeshes(streets.data, streets.bin));
    walls = buildShoreWalls(streets.data.shore);
  } else {
    // --- flat land at LEVELS.land, from the shared land triangles so water shows through wherever land has holes
    const tri = landTriangles(g);
    const vCount = tri.length / 2;
    const lp = new Float32Array(vCount * 3);
    const ln = new Float32Array(vCount * 3);
    const luv = new Float32Array(vCount * 2);
    for (let i = 0; i < vCount; i++) {
      const x = tri[i * 2], z = tri[i * 2 + 1];
      lp.set([x, LEVELS.land, z], i * 3);
      ln.set([0, 1, 0], i * 3);
      luv.set([x, -z], i * 2); // world metres, as the street surfaces
    }
    const landGeo = new BufferGeometry();
    landGeo.setAttribute('position', new BufferAttribute(lp, 3));
    landGeo.setAttribute('normal', new BufferAttribute(ln, 3));
    landGeo.setAttribute('uv', new BufferAttribute(luv, 2));
    landGeo.computeBoundingSphere();
    const land = new Mesh(landGeo, groundMaterial('paving'));
    land.name = 'land';
    land.receiveShadow = true;
    landLayer.push(land);
    walls = buildSkirt(g, LEVELS.land, LEVELS.bayFloor);
  }
  for (const root of landLayer) {
    root.traverse((o) => {
      const material = (o as Mesh).material as Material | Material[] | undefined;
      if (material) for (const m of Array.isArray(material) ? material : [material]) addShadow(m);
    });
  }

  // --- quay walls down to the bay floor along every land edge
  const skirtGeo = new BufferGeometry();
  skirtGeo.setAttribute('position', new BufferAttribute(walls.positions, 3));
  skirtGeo.setAttribute('normal', new BufferAttribute(walls.normals, 3));
  skirtGeo.computeBoundingSphere();
  const skirtMat = new MeshStandardMaterial({ color: 0x7b7870, roughness: 0.95, metalness: 0, side: DoubleSide });
  const skirtMesh = new Mesh(skirtGeo, skirtMat);
  skirtMesh.name = 'quay-walls';
  skirtMesh.receiveShadow = true;
  addShadow(skirtMat);

  // --- bay floor at -6 and an outer sea plane to the horizon (below the floor, so it never z-fights the water)
  const floorMat = new MeshStandardMaterial({ color: 0x4f5b52, roughness: 1, metalness: 0 });
  const floor = new Mesh(new PlaneGeometry(w + 600, h + 600).rotateX(-Math.PI / 2), floorMat);
  floor.name = 'bay-floor';
  floor.position.set(cx, LEVELS.bayFloor, cz);
  floor.receiveShadow = true;
  addShadow(floorMat);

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
  ground.add(outerSea, floor, water, skirtMesh, ...landLayer);
  return ground;
}
