import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BufferGeometry,
  InstancedMesh,
  Material,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  Raycaster,
  Texture,
  Vector3,
} from 'three';
import { LEVELS } from '../../src/config';
import { buildGround } from '../../src/render/ground';
import {
  buildStreetMeshes,
  dashRanges,
  loadGroundTextures,
  markingFade,
  pixelAngle,
  STREET_LAYER,
  type GroundTextures,
} from '../../src/render/streets';
import type { GroundData, StreetsData, StreetSurface, Vec2 } from '../../src/types';

// --- hand-made layer: a 40 x 40 m block, an east-west road in the middle (z 15..25) with a 0.3 m kerb band either side,
// pavement elsewhere, a park in the south-east corner and a building site in the north-west corner. ---

type Rect = [number, number, number, number]; // x0, z0, x1, z1

/** Two triangles per rectangle, wound to face +y (the order the contract asks for). */
function rects(list: Rect[], reversed = false): number[] {
  const out: number[] = [];
  for (const [x0, z0, x1, z1] of list) {
    const tri = [x0, z0, x0, z1, x1, z1, x0, z0, x1, z1, x1, z0]; // (x,z) clockwise on a north-up map = +y normal
    out.push(...(reversed ? [x0, z0, x1, z1, x0, z1, x0, z0, x1, z0, x1, z1] : tri));
  }
  return out;
}

function fixture(opts: { reversePavement?: boolean } = {}): { data: StreetsData; bin: Float32Array } {
  const groups: Record<StreetSurface, number[]> = {
    carriageway: rects([[0, 15, 40, 25]]),
    kerb: rects([[0, 14.7, 40, 15], [0, 25, 40, 25.3]]),
    pavement: rects([[10, 0, 40, 14.7], [0, 10, 10, 14.7], [0, 25.3, 30, 40], [30, 25.3, 40, 30]], opts.reversePavement),
    parks: rects([[30, 30, 40, 40]]),
    construction: rects([[0, 0, 10, 10]]),
  };
  const names = Object.keys(groups) as StreetSurface[];
  const flat: number[] = [];
  const surfaces = {} as StreetsData['surfaces'];
  for (const name of names) {
    surfaces[name] = { offset: flat.length / 2, count: groups[name].length / 2 };
    flat.push(...groups[name]);
  }
  const data: StreetsData = {
    version: 1,
    surfaces,
    kerbs: [
      [[40, 15], [0, 15]], // carriageway is south of this edge: on the left walking west
      [[0, 25], [40, 25]], // carriageway is north of this edge: on the left walking east
    ],
    // Square coast walked so that water is on the right (north up): SW -> SE -> NE -> NW. The east edge changes surface.
    shore: [
      { pts: [[0, 40], [40, 40]], top: LEVELS.pavement },
      { pts: [[40, 40], [40, 25]], top: LEVELS.pavement },
      { pts: [[40, 25], [40, 15]], top: LEVELS.land },
      { pts: [[40, 15], [40, 0], [0, 0]], top: LEVELS.pavement },
      { pts: [[0, 0], [0, 15]], top: LEVELS.pavement },
      { pts: [[0, 15], [0, 25]], top: LEVELS.land },
      { pts: [[0, 25], [0, 40]], top: LEVELS.pavement },
    ],
    markings: [
      { role: 'lane', colour: 'white', width: 0.1, dash: [3, 9], pts: [[0, 18.5], [24, 18.5]] },
      { role: 'centre', colour: 'yellow', width: 0.15, dash: null, pts: [[24, 20], [40, 20]] },
      { role: 'stop', colour: 'white', width: 0.3, dash: null, pts: [[30, 20.1], [30, 24.5]], junction: 1 },
    ],
    signs: [
      { kind: 'stop', p: [12, 13], face: [0, 1], junction: 1 },
      { kind: 'give-way', p: [20, 13], face: [1, 0], junction: 1 },
      { kind: 'give-way', p: [22, 27], face: [0, -1], junction: 1 },
      { kind: 'no-entry', p: [5, 27], face: [-1, 0], junction: 2 },
      { kind: 'signal', p: [35, 13], face: [0, 1], junction: 3 },
    ],
  };
  return { data, bin: Float32Array.from(flat) };
}

const land = (): GroundData => ({
  land: [{ outer: [[0, 0], [40, 0], [40, 40], [0, 40]], holes: [] }],
  water: [],
  parks: [],
  construction: [],
  roads: [],
});

function named(objects: Object3D[], name: string): Mesh {
  const found = objects.find((o) => o.name === name);
  if (!found) throw new Error(`no mesh named ${name} in [${objects.map((o) => o.name).join(', ')}]`);
  return found as Mesh;
}

/** Triangle corners of a (possibly indexed) geometry. */
function triangles(geo: BufferGeometry): { a: Vector3; b: Vector3; c: Vector3 }[] {
  const pos = geo.getAttribute('position');
  const index = geo.getIndex();
  const n = index ? index.count : pos.count;
  const vertex = (i: number) => {
    const k = index ? index.getX(i) : i;
    return new Vector3(pos.getX(k), pos.getY(k), pos.getZ(k));
  };
  const out = [];
  for (let i = 0; i < n; i += 3) out.push({ a: vertex(i), b: vertex(i + 1), c: vertex(i + 2) });
  return out;
}

const faceNormal = (t: { a: Vector3; b: Vector3; c: Vector3 }) =>
  new Vector3().subVectors(t.b, t.a).cross(new Vector3().subVectors(t.c, t.a)).normalize();

function materialsOf(objects: Object3D[]): Set<Material> {
  const set = new Set<Material>();
  for (const root of objects) root.traverse((o) => {
    const m = (o as Mesh).material;
    if (m) for (const one of Array.isArray(m) ? m : [m]) set.add(one);
  });
  return set;
}

/** Draw calls in the main colour pass: one per visible mesh or instanced mesh. */
const drawCalls = (objects: Object3D[]) => {
  let n = 0;
  for (const root of objects) root.traverse((o) => {
    if (o.visible && (o as Mesh).isMesh) n++;
  });
  return n;
};

// --- a stand-in for the browser's image element, so TextureLoader runs in node ---
function stubImages(fail: (url: string) => boolean = () => false) {
  vi.stubGlobal('document', {
    createElementNS: () => {
      const listeners: Record<string, ((e: unknown) => void)[]> = {};
      const image: Record<string, unknown> = {
        addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] ??= []).push(fn),
        removeEventListener: () => {},
        style: {},
        width: 8,
        height: 8,
      };
      Object.defineProperty(image, 'src', {
        set(url: string) {
          queueMicrotask(() => {
            const type = fail(url) ? 'error' : 'load';
            for (const fn of listeners[type] ?? []) fn.call(image, { type });
          });
        },
      });
      return image;
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildStreetMeshes', () => {
  it('surfaces sit at their heights', () => {
    const { data, bin } = fixture();
    const objects = buildStreetMeshes(data, bin);
    const heights: Record<StreetSurface, number> = {
      carriageway: LEVELS.land,
      kerb: LEVELS.pavement,
      pavement: LEVELS.pavement,
      parks: LEVELS.pavement,
      construction: LEVELS.pavement,
    };
    for (const name of Object.keys(heights) as StreetSurface[]) {
      const mesh = named(objects, name);
      const pos = mesh.geometry.getAttribute('position');
      expect(pos.count).toBe(data.surfaces[name].count);
      for (let i = 0; i < pos.count; i++) expect(pos.getY(i)).toBeCloseTo(heights[name], 5);
    }
  });

  it('winds every surface triangle to face up, whichever way the data is wound', () => {
    const { data, bin } = fixture({ reversePavement: true });
    const mesh = named(buildStreetMeshes(data, bin), 'pavement');
    const tris = triangles(mesh.geometry);
    expect(tris.length).toBe(data.surfaces.pavement.count / 3);
    for (const t of tris) expect(faceNormal(t).y).toBeCloseTo(1, 6);
  });

  it('kerb faces close the step', () => {
    const { data, bin } = fixture();
    const mesh = named(buildStreetMeshes(data, bin), 'kerb-faces');
    const tris = triangles(mesh.geometry);
    expect(tris.length).toBe(data.kerbs.length * 2); // one quad per kerb segment
    for (const t of tris) {
      const ys = [t.a.y, t.b.y, t.c.y];
      expect(Math.min(...ys)).toBeCloseTo(LEVELS.land, 5);
      expect(Math.max(...ys)).toBeCloseTo(LEVELS.pavement, 5);
    }
    // each kerb is a quad whose normal points to the carriageway side: left walking a -> b, north up = (dz, -dx)
    data.kerbs.forEach((kerb, k) => {
      const [a, b] = kerb;
      const left = new Vector3(b[1] - a[1], 0, -(b[0] - a[0])).normalize();
      for (const t of tris.slice(k * 2, k * 2 + 2)) expect(faceNormal(t).dot(left)).toBeCloseTo(1, 6);
    });
    // the carriageway really is on that side: z = 15 edge faces +z, z = 25 edge faces -z
    expect(faceNormal(tris[0]).z).toBeCloseTo(1, 6);
    expect(faceNormal(tris[2]).z).toBeCloseTo(-1, 6);
  });

  it('dashes follow dash', () => {
    expect(dashRanges(24, [3, 9])).toEqual([[0, 3], [12, 15]]);
    expect(dashRanges(24, null)).toEqual([[0, 24]]);
    expect(dashRanges(14, [3, 9])).toEqual([[0, 3], [12, 14]]); // the last dash is cut at the end of the line

    const { data, bin } = fixture();
    const lane = { ...data, markings: [data.markings[0]] }; // 24 m line, dash [3, 9]
    const mesh = named(buildStreetMeshes(lane, bin), 'markings');
    const tris = triangles(mesh.geometry);
    expect(tris.length).toBe(4); // 2 dashes x 1 quad x 2 triangles
    const xs = tris.flatMap((t) => [t.a.x, t.b.x, t.c.x]);
    const dashes = [xs.filter((x) => x < 6), xs.filter((x) => x > 6)];
    expect([Math.min(...dashes[0]), Math.max(...dashes[0])]).toEqual([0, 3]);
    expect([Math.min(...dashes[1]), Math.max(...dashes[1])]).toEqual([12, 15]);
  });

  it('draws markings 2 cm above the carriageway, with a polygon offset', () => {
    const { data, bin } = fixture();
    const mesh = named(buildStreetMeshes(data, bin), 'markings');
    for (const t of triangles(mesh.geometry)) {
      for (const v of [t.a, t.b, t.c]) expect(v.y).toBeCloseTo(LEVELS.land + 0.02, 5);
      expect(faceNormal(t).y).toBeGreaterThan(0.99);
    }
    expect((mesh.material as Material).polygonOffset).toBe(true);
  });

  it('one instance per sign', () => {
    const { data, bin } = fixture();
    const objects = buildStreetMeshes(data, bin);
    for (const kind of ['stop', 'give-way', 'no-entry', 'signal'] as const) {
      const expected = data.signs.filter((s) => s.kind === kind);
      const face = named(objects, `signs-${kind}`) as InstancedMesh;
      const pole = named(objects, `signs-${kind}-pole`) as InstancedMesh;
      expect(face.isInstancedMesh).toBe(true);
      expect(face.count).toBe(expected.length);
      expect(pole.count).toBe(expected.length);
      expected.forEach((sign, i) => {
        const m = new Matrix4();
        pole.getMatrixAt(i, m);
        const foot = new Vector3().setFromMatrixPosition(m);
        expect(foot.x).toBeCloseTo(sign.p[0], 6);
        expect(foot.y).toBeCloseTo(LEVELS.pavement, 6);
        expect(foot.z).toBeCloseTo(sign.p[1], 6);
        face.getMatrixAt(i, m);
        const toward = new Vector3(0, 0, 1).transformDirection(m); // the plate looks along local +z
        expect(toward.x).toBeCloseTo(sign.face[0], 6);
        expect(toward.y).toBeCloseTo(0, 6);
        expect(toward.z).toBeCloseTo(sign.face[1], 6);
      });
    }
  });

  it('at most 20 draw calls', () => {
    const { data, bin } = fixture();
    const objects = buildStreetMeshes(data, bin);
    const calls = drawCalls(objects);
    console.log(`street layer draw calls (fixture): ${calls}`);
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(20);
  });

  it('sits on the street layer only, so the water reflection skips it', () => {
    const { data, bin } = fixture();
    for (const root of buildStreetMeshes(data, bin)) root.traverse((o) => expect(o.layers.mask, o.name).toBe(1 << STREET_LAYER));
  });

  it('is invisible to raycasts', () => {
    const { data, bin } = fixture();
    const objects = buildStreetMeshes(data, bin);
    const ray = new Raycaster(new Vector3(20, 50, 20), new Vector3(0, -1, 0));
    expect(ray.intersectObjects(objects, true)).toEqual([]);
    const sign = data.signs[0];
    const side = new Raycaster(new Vector3(sign.p[0] - 5, 2.5, sign.p[1]), new Vector3(1, 0, 0));
    expect(side.intersectObjects(objects, true)).toEqual([]);
  });

  it('leaves out layers the data does not have', () => {
    const { data, bin } = fixture();
    const objects = buildStreetMeshes({ ...data, kerbs: [], markings: [], signs: [] }, bin);
    const names = objects.map((o) => o.name);
    expect(names).not.toContain('kerb-faces');
    expect(names).not.toContain('markings');
    expect(names.some((n) => n.startsWith('signs-'))).toBe(false);
    expect(names).toContain('carriageway');
  });

  it('rejects a bin that is shorter than the surfaces claim', () => {
    const { data, bin } = fixture();
    expect(() => buildStreetMeshes(data, bin.slice(0, 10))).toThrow(/streets\.bin/);
  });
});

describe('markingFade', () => {
  const angle = pixelAngle(60, 1000); // 60 degree fov over 1000 px

  it('is 1 up close', () => {
    expect(markingFade(2, 0.15, angle)).toBe(1);
    expect(markingFade(0, 0.1, angle)).toBe(1);
  });

  it('is 0 once the line is under a quarter pixel wide', () => {
    const distance = 0.1 / (0.25 * angle); // exactly a quarter pixel
    expect(markingFade(distance, 0.1, angle)).toBe(0);
    expect(markingFade(distance * 1.01, 0.1, angle)).toBe(0);
    expect(markingFade(5000, 0.1, angle)).toBe(0);
  });

  it('never increases with distance', () => {
    for (const width of [0.1, 0.15, 0.3, 0.5]) {
      let last = 1;
      for (let d = 0.5; d < 2000; d *= 1.07) {
        const f = markingFade(d, width, angle);
        expect(f).toBeLessThanOrEqual(last + 1e-12);
        expect(f).toBeGreaterThanOrEqual(0);
        expect(f).toBeLessThanOrEqual(1);
        last = f;
      }
    }
  });

  it('keeps wider lines longer', () => {
    expect(markingFade(300, 0.5, angle)).toBeGreaterThan(markingFade(300, 0.1, angle));
  });

  it('pixelAngle matches the camera that renders', () => {
    const cam = new PerspectiveCamera(50, 1.5, 0.5, 8000);
    expect(pixelAngle(cam.fov, 800)).toBeCloseTo((2 * Math.tan((25 * Math.PI) / 180)) / 800, 12);
  });
});

describe('buildGround with streets', () => {
  it('one Ground holds water and streets', () => {
    stubImages();
    const { data, bin } = fixture();
    const ground = buildGround(land(), { data, bin });
    const names = new Set<string>();
    ground.traverse((o) => names.add(o.name));
    for (const name of ['water', 'bay-floor', 'outer-sea', 'quay-walls', 'carriageway', 'kerb', 'pavement', 'parks', 'construction', 'kerb-faces', 'markings', 'signs-stop']) {
      expect(names, name).toContain(name);
    }
    expect(names).not.toContain('land'); // the flat land mesh is the no-streets fallback only
    ground.setSun(new Vector3(1, 1, 0));
    expect(ground.water.material.uniforms.sunDirection.value.length()).toBeCloseTo(1, 6);
    ground.tick(0.5);
    expect(ground.water.material.uniforms.time.value).toBeCloseTo(0.5, 6);
  });

  it('every street material receives shadows', () => {
    stubImages();
    const { data, bin } = fixture();
    const ground = buildGround(land(), { data, bin });
    const streetNames = ['carriageway', 'kerb', 'pavement', 'parks', 'construction', 'kerb-faces', 'markings', 'quay-walls', 'bay-floor'];
    for (const name of streetNames) {
      const mesh = ground.getObjectByName(name) as Mesh;
      expect(ground.shadowMaterials, name).toContain(mesh.material);
      expect(mesh.receiveShadow, name).toBe(true);
    }
    for (const m of materialsOf(ground.children.filter((c) => c.name !== 'water' && c.name !== 'outer-sea'))) expect(ground.shadowMaterials).toContain(m);
  });

  it('quay walls follow shore tops', () => {
    stubImages();
    const { data, bin } = fixture();
    const ground = buildGround(land(), { data, bin });
    const walls = ground.getObjectByName('quay-walls') as Mesh;
    const tris = triangles(walls.geometry);
    let quads = 0;
    for (const seg of data.shore) {
      for (let i = 0; i + 1 < seg.pts.length; i++) {
        const [a, b] = [seg.pts[i], seg.pts[i + 1]];
        const onSegment = tris.filter((t) => [t.a, t.b, t.c].every((v) => distanceToSegment(v.x, v.z, a, b) < 1e-6));
        expect(onSegment.length, `wall over ${a}->${b}`).toBe(2);
        quads++;
        const right = new Vector3(-(b[1] - a[1]), 0, b[0] - a[0]).normalize(); // water side
        for (const t of onSegment) {
          const ys = [t.a.y, t.b.y, t.c.y];
          expect(Math.max(...ys)).toBeCloseTo(seg.top, 5);
          expect(Math.min(...ys)).toBeCloseTo(LEVELS.bayFloor, 5);
          expect(faceNormal(t).dot(right)).toBeCloseTo(1, 6);
        }
      }
    }
    expect(tris.length).toBe(quads * 2);
    // the wall under the carriageway is 0.15 m shorter than the pavement walls beside it
    const tops = [...new Set(tris.map((t) => Math.max(t.a.y, t.b.y, t.c.y)))].sort((a, b) => a - b);
    expect(tops).toEqual([Math.fround(LEVELS.land), Math.fround(LEVELS.pavement)]);
  });

  it('falls back without streets', () => {
    stubImages();
    const ground = buildGround(land());
    const flatLand = ground.getObjectByName('land') as Mesh;
    expect(flatLand).toBeDefined();
    const pos = flatLand.geometry.getAttribute('position');
    expect(pos.count).toBeGreaterThan(0);
    for (let i = 0; i < pos.count; i++) expect(pos.getY(i)).toBe(LEVELS.land);
    const walls = triangles((ground.getObjectByName('quay-walls') as Mesh).geometry);
    expect(walls.length).toBe(8); // 4 edges x 2 triangles
    for (const t of walls) expect(Math.max(t.a.y, t.b.y, t.c.y)).toBe(LEVELS.land);
    for (const name of ['water', 'bay-floor', 'outer-sea']) expect(ground.getObjectByName(name), name).toBeDefined();
    expect(ground.getObjectByName('carriageway')).toBeUndefined();
    expect(ground.shadowMaterials).toContain(flatLand.material);
  });
});

describe('ground textures', () => {
  const surfaceNames = ['asphalt', 'paving', 'kerb', 'grass', 'soil'] as const;
  const fakeTextures = (withSigns = true): GroundTextures => {
    const set = () => ({ albedo: new Texture(), normal: new Texture() });
    return {
      asphalt: set(), paving: set(), kerb: set(), grass: set(), soil: set(),
      signs: withSigns ? new Texture() : undefined,
    };
  };

  it('binds ground textures late', () => {
    stubImages();
    const { data, bin } = fixture();
    const ground = buildGround(land(), { data, bin });
    expect(ground.groundTextureState).toBe('loading');

    const meshes = new Map<string, Mesh>();
    ground.traverse((o) => { if ((o as Mesh).isMesh) meshes.set(o.name, o as Mesh); });
    const geometries = new Map([...meshes].map(([name, m]) => [name, m.geometry]));
    const materials = new Map([...meshes].map(([name, m]) => [name, m.material]));
    const flatColour = (meshes.get('carriageway')!.material as MeshStandardMaterial).color.getHex();
    for (const name of ['carriageway', 'pavement', 'kerb', 'parks', 'construction']) {
      expect((meshes.get(name)!.material as MeshStandardMaterial).map, name).toBeNull();
    }

    const tex = fakeTextures();
    ground.setGroundTextures(tex);
    expect(ground.groundTextureState).toBe('bound');

    const expected: Record<string, (typeof surfaceNames)[number]> = {
      carriageway: 'asphalt', pavement: 'paving', kerb: 'kerb', 'kerb-faces': 'kerb', parks: 'grass', construction: 'soil',
    };
    for (const [name, key] of Object.entries(expected)) {
      const mat = meshes.get(name)!.material as MeshStandardMaterial;
      expect(mat.map, name).toBe(tex[key].albedo);
      expect(mat.normalMap, name).toBe(tex[key].normal);
      expect(mat.map!.anisotropy).toBe(8);
    }
    expect((meshes.get('signs-stop')!.material as MeshStandardMaterial).map).toBe(tex.signs);
    expect((meshes.get('carriageway')!.material as MeshStandardMaterial).color.getHex()).not.toBe(flatColour);
    // no rebuild: the same meshes, geometries and materials
    ground.traverse((o) => { if ((o as Mesh).isMesh) expect(meshes.get(o.name)).toBe(o); });
    for (const [name, mesh] of meshes) {
      expect(mesh.geometry).toBe(geometries.get(name));
      expect(mesh.material).toBe(materials.get(name));
    }
  });

  it('uses world-metre UVs, one texture repeat per span', () => {
    stubImages();
    const { data, bin } = fixture();
    const objects = buildStreetMeshes(data, bin);
    const mesh = named(objects, 'carriageway');
    const pos = mesh.geometry.getAttribute('position');
    const uv = mesh.geometry.getAttribute('uv');
    for (let i = 0; i < pos.count; i++) {
      expect(uv.getX(i)).toBeCloseTo(pos.getX(i), 6); // x east
      expect(uv.getY(i)).toBeCloseTo(-pos.getZ(i), 6); // v up the page = north
    }
  });

  it('goes to missing and keeps flat colours when the textures are not there', () => {
    stubImages();
    const { data, bin } = fixture();
    const ground = buildGround(land(), { data, bin });
    const mat = (ground.getObjectByName('carriageway') as Mesh).material as MeshStandardMaterial;
    const colour = mat.color.getHex();
    ground.setGroundTextures(undefined);
    expect(ground.groundTextureState).toBe('missing');
    expect(mat.map).toBeNull();
    expect(mat.color.getHex()).toBe(colour);
  });

  it('still binds the ground sets when only the sign atlas is missing', () => {
    stubImages();
    const { data, bin } = fixture();
    const ground = buildGround(land(), { data, bin });
    ground.setGroundTextures(fakeTextures(false));
    expect(ground.groundTextureState).toBe('bound');
    expect(((ground.getObjectByName('signs-stop') as Mesh).material as MeshStandardMaterial).map).toBeNull();
    expect(((ground.getObjectByName('pavement') as Mesh).material as MeshStandardMaterial).map).not.toBeNull();
  });

  it('binds paving on the flat fallback land', () => {
    stubImages();
    const ground = buildGround(land());
    const tex = fakeTextures();
    ground.setGroundTextures(tex);
    expect(((ground.getObjectByName('land') as Mesh).material as MeshStandardMaterial).map).toBe(tex.paving.albedo);
  });

  it('loadGroundTextures resolves undefined when the files are missing', async () => {
    stubImages(() => true);
    await expect(loadGroundTextures('/nowhere/')).resolves.toBeUndefined();
  });

  it('loadGroundTextures loads the five sets and the sign atlas', async () => {
    const urls: string[] = [];
    stubImages((url) => (urls.push(url), false));
    const tex = await loadGroundTextures('/base/');
    expect(tex).toBeDefined();
    for (const name of surfaceNames) {
      expect(tex![name].albedo).toBeInstanceOf(Texture);
      expect(urls).toContain(`/base/tex/ground/${name}-albedo.webp`);
      expect(urls).toContain(`/base/tex/ground/${name}-normal.webp`);
    }
    expect(tex!.signs).toBeInstanceOf(Texture);
    expect(urls).toContain('/base/tex/signs.webp');
  });

  it('loadGroundTextures survives a missing sign atlas', async () => {
    stubImages((url) => url.endsWith('signs.webp'));
    const tex = await loadGroundTextures('/base/');
    expect(tex).toBeDefined();
    expect(tex!.signs).toBeUndefined();
  });
});

function distanceToSegment(px: number, pz: number, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (a[0] + t * dx), pz - (a[1] + t * dz));
}
