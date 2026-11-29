import {
  ACESFilmicToneMapping,
  FogExp2,
  HemisphereLight,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { Material, Texture, WebGLRenderTarget } from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { Sky } from 'three/addons/objects/Sky.js';
import type { Ground } from './ground';
import { Quality } from './quality';

// Late-afternoon sun low in the west-north-west, so the bay-facing (north) and west faces of the towers are lit.
const SUN_ELEVATION_DEG = 25;
const SUN_NORTH_OF_WEST_DEG = 30;
const SHADOW_DISTANCE = 1400; // metres: cascades cover the camera frustum out to here (the zone is ~600 x 800 m)
const CAMERA_FAR = 8000;

const FOG_COLOR = 0xcdd3d6;

export interface SceneKit {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  /** Unit vector from the ground toward the sun (+y up, x east, z south). */
  sun: Vector3;
  csm: CSM;
  quality: Quality;
  /** Make a material receive CSM sun shadows (composes with an existing onBeforeCompile, e.g. the voxel material). */
  useShadows(material: Material): void;
  /** The fixed sky as a PMREM environment map, generated once on first call (for voxel reflections only). */
  skyEnvironment(): Texture;
  /** Add the ground group, wire its materials into CSM, and drive its water each frame. */
  attachGround(ground: Ground): void;
  /** Per frame, before render: advances water and adapts render scale. dt in seconds. */
  update(dt: number): void;
  render(): void;
  resize(): void;
  dispose(): void;
}

export function createScene(canvas: HTMLCanvasElement): SceneKit {
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.75;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap; // PCFSoftShadowMap was removed in 0.18x; PCFShadowMap is the soft one now
  const quality = new Quality(renderer);

  const scene = new Scene();
  scene.fog = new FogExp2(FOG_COLOR, 0.00026);

  const camera = new PerspectiveCamera(55, 1, 0.5, CAMERA_FAR);
  camera.position.set(0, 20, 0);

  const el = (SUN_ELEVATION_DEG * Math.PI) / 180;
  const az = (SUN_NORTH_OF_WEST_DEG * Math.PI) / 180;
  const sun = new Vector3(-Math.cos(el) * Math.cos(az), Math.sin(el), -Math.cos(el) * Math.sin(az));

  const sky = new Sky();
  sky.scale.setScalar(CAMERA_FAR * 0.9);
  const u = sky.material.uniforms;
  u.turbidity.value = 7;
  u.rayleigh.value = 1.6;
  u.mieCoefficient.value = 0.006;
  u.mieDirectionalG.value = 0.86;
  u.sunPosition.value.copy(sun);
  sky.name = 'sky';
  scene.add(sky);
  let environment: WebGLRenderTarget | undefined;

  scene.add(new HemisphereLight(0xb4cae6, 0x8c7d68, 1.1));

  // CSM owns the sun: one shadow-casting directional light per cascade, fitted to the camera frustum.
  const csm = new CSM({
    camera,
    parent: scene,
    cascades: 3,
    maxFar: SHADOW_DISTANCE,
    mode: 'practical',
    shadowMapSize: 2048,
    shadowBias: -0.0004,
    lightDirection: sun.clone().negate(),
    lightIntensity: 3.2,
    lightNear: 1,
    lightFar: 3000,
    lightMargin: 700, // tall casters sit far up-sun of the ground they shade (230 m tower / tan 25 deg is ~500 m)
  });
  for (const light of csm.lights) {
    light.color.set(0xfff0dc);
    light.shadow.normalBias = 0.04;
  }

  const grounds: Ground[] = [];

  const useShadows = (material: Material) => {
    const baseKey = material.customProgramCacheKey();
    const previous = material.onBeforeCompile;
    csm.setupMaterial(material);
    const csmHook = material.onBeforeCompile;
    material.onBeforeCompile = (shader, r) => {
      csmHook(shader, r);
      previous(shader, r);
    };
    material.customProgramCacheKey = () => `csm|${baseKey}`;
    material.needsUpdate = true;
  };

  const attachGround = (ground: Ground) => {
    ground.setSun(sun);
    for (const m of ground.shadowMaterials) useShadows(m);
    grounds.push(ground);
    scene.add(ground);
  };

  const resize = () => {
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    csm.updateFrustums();
  };
  window.addEventListener('resize', resize);
  resize();

  return {
    renderer,
    scene,
    camera,
    sun,
    csm,
    quality,
    useShadows,
    skyEnvironment() {
      if (!environment) {
        const skyScene = new Scene();
        skyScene.add(sky.clone());
        const generator = new PMREMGenerator(renderer);
        try {
          environment = generator.fromScene(skyScene);
        } finally {
          generator.dispose();
        }
      }
      return environment.texture;
    },
    attachGround,
    update(dt) {
      quality.sample(dt);
      for (let i = 0; i < grounds.length; i++) grounds[i].tick(dt);
    },
    render() {
      camera.updateMatrixWorld();
      csm.update();
      renderer.render(scene, camera);
    },
    resize,
    dispose() {
      window.removeEventListener('resize', resize);
      csm.remove();
      csm.dispose();
      environment?.dispose();
      renderer.dispose();
    },
  };
}
