import {
  ACESFilmicToneMapping,
  FogExp2,
  DepthTexture,
  HalfFloatType,
  HemisphereLight,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import type { Material, Texture } from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { LANDMARK_Y } from '../config';
import type { Vec3 } from '../types';
import { createAoPass, type HalfResGtaoPass } from './ao';
import type { Ground } from './ground';
import { Quality } from './quality';
import { STREET_LAYER } from './streets';

/** Late-morning sun: 50 degrees up, from the east-south-east (compass bearing 112.5, 0 = north, 90 = east). It lights the bay faces of the CBD. */
export const SUN = { elevationDeg: 50, bearingDeg: 112.5 } as const;

/** Unit vector from the ground toward the sun (+y up, x east, z south, so north is -z). */
export function sunDirection(): Vec3 {
  const el = (SUN.elevationDeg * Math.PI) / 180;
  const bearing = (SUN.bearingDeg * Math.PI) / 180;
  return [Math.cos(el) * Math.sin(bearing), Math.sin(el), -Math.cos(el) * Math.cos(bearing)];
}

const CAMERA_FAR = 8000;

/**
 * CSM fit for the sun above. Tall casters sit far up-sun of the ground they shade: a tower top at LANDMARK_Y[1] is
 * (top - bottom) / sin(elevation) metres along the sun ray from the ground below it, so the light camera sits that far
 * (plus 5 %) behind the nearest frustum corner. A 25 degree sun needed 700 m; a 50 degree one needs about half.
 */
export const CSM_FIT = {
  cascades: 3,
  /** Metres: cascades cover the camera frustum out to here (the zone is ~600 x 800 m). */
  shadowDistance: 1400,
  shadowMapSize: 2048,
  lightNear: 1,
  lightFar: 3000,
  lightMargin: Math.ceil(((LANDMARK_Y[1] - LANDMARK_Y[0]) / sunDirection()[1]) * 1.05 / 10) * 10,
} as const;

/** Look knobs and their starting values; the driver tunes them against photos. AO knobs live in `AO_SETTINGS` (ao.ts). */
export const LOOK = {
  exposure: 0.62,
  fog: { color: 0xcdd3d6, density: 0.00026 },
  hemisphere: { sky: 0xb4cae6, ground: 0x8c7d68, intensity: 1.0 },
  sun: { color: 0xfff1de, intensity: 3.2 },
} as const;

/** Samples of the composer's colour target, so edges stay antialiased while AO is on (the canvas's own MSAA is bypassed). */
const COMPOSER_SAMPLES = 4;

export interface SceneKit {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  /** Unit vector from the ground toward the sun (+y up, x east, z south). */
  sun: Vector3;
  csm: CSM;
  quality: Quality;
  /** The half-resolution GTAO pass. Drawn only while `quality.ao` is true. */
  ao: HalfResGtaoPass;
  hemisphere: HemisphereLight;
  /** Make a material receive CSM sun shadows (composes with an existing onBeforeCompile, e.g. the voxel material). */
  useShadows(material: Material): void;
  /** The fixed sky as a PMREM environment map, generated once on first call (for voxel reflections only). */
  skyEnvironment(): Texture;
  /** Add the ground group, wire its materials into CSM, and drive its water each frame. */
  attachGround(ground: Ground): void;
  /**
   * Per frame, before render: advances water and, when `adapt` is true, lets the quality scaler react to the frame time
   * (AO first, then the render scale). dt in seconds. Pass false while loading: load hitches are not rendering load.
   */
  update(dt: number, adapt?: boolean): void;
  render(): void;
  resize(): void;
  dispose(): void;
}

export function createScene(canvas: HTMLCanvasElement): SceneKit {
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = LOOK.exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap; // PCFSoftShadowMap was removed in 0.18x; PCFShadowMap is the soft one now

  // Quality sets the pixel ratio on the renderer and the composer together, and turns AO off before it lowers the scale.
  let composer: EffectComposer | undefined;
  let aoPass: HalfResGtaoPass | undefined;
  let aoOn = true;
  const quality = new Quality(
    {
      setPixelRatio(value) {
        renderer.setPixelRatio(value);
        composer?.setPixelRatio(value);
      },
    },
    {
      ao(on) {
        aoOn = on;
        if (aoPass) aoPass.enabled = on;
      },
    },
  );

  const scene = new Scene();
  scene.fog = new FogExp2(LOOK.fog.color, LOOK.fog.density);

  const camera = new PerspectiveCamera(55, 1, 0.5, CAMERA_FAR);
  camera.position.set(0, 20, 0);
  camera.layers.enable(STREET_LAYER); // streets: drawn by this camera, left out of the water reflection

  const sun = new Vector3(...sunDirection());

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

  const hemisphere = new HemisphereLight(LOOK.hemisphere.sky, LOOK.hemisphere.ground, LOOK.hemisphere.intensity);
  scene.add(hemisphere);

  // CSM owns the sun: one shadow-casting directional light per cascade, fitted to the camera frustum.
  const csm = new CSM({
    camera,
    parent: scene,
    cascades: CSM_FIT.cascades,
    maxFar: CSM_FIT.shadowDistance,
    mode: 'practical',
    shadowMapSize: CSM_FIT.shadowMapSize,
    shadowBias: -0.0004,
    lightDirection: sun.clone().negate(),
    lightIntensity: LOOK.sun.intensity,
    lightNear: CSM_FIT.lightNear,
    lightFar: CSM_FIT.lightFar,
    lightMargin: CSM_FIT.lightMargin,
  });
  for (const light of csm.lights) {
    light.color.set(LOOK.sun.color);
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

  // Colour pass (with depth), half-resolution GTAO, then tone mapping and sRGB. Without AO the composer is bypassed (see render()).
  const composerTarget = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    samples: COMPOSER_SAMPLES,
    depthTexture: new DepthTexture(1, 1), // the AO pass reads this depth; the composer clones it for its second buffer
  });
  composer = new EffectComposer(renderer, composerTarget);
  composer.addPass(new RenderPass(scene, camera));
  const ao = createAoPass(scene, camera, 1, 1);
  aoPass = ao;
  ao.enabled = aoOn;
  composer.addPass(ao);
  composer.addPass(new OutputPass());
  const activeComposer = composer;

  const resize = () => {
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    renderer.setSize(w, h, false);
    activeComposer.setSize(w, h);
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
    ao,
    hemisphere,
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
    update(dt, adapt = true) {
      if (adapt) quality.sample(dt);
      for (let i = 0; i < grounds.length; i++) grounds[i].tick(dt);
    },
    render() {
      camera.updateMatrixWorld();
      csm.update();
      if (aoOn) activeComposer.render(1 / 60);
      else renderer.render(scene, camera);
    },
    resize,
    dispose() {
      window.removeEventListener('resize', resize);
      csm.remove();
      csm.dispose();
      activeComposer.dispose();
      ao.dispose();
      composerTarget.dispose();
      environment?.dispose();
      renderer.dispose();
    },
  };
}
