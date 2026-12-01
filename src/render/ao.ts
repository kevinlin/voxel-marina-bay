import { DepthTexture } from 'three';
import type { Camera, Scene, WebGLRenderer, WebGLRenderTarget } from 'three';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';

/**
 * Ambient-occlusion knobs and their starting values. Distances are metres (a voxel is 0.5 m).
 * The driver tunes these against photos; `createAoPass` applies them once, and `pass.updateGtaoMaterial` /
 * `pass.blendIntensity` change them live (dev console: `__marinaScene.ao`).
 */
export const AO_SETTINGS = {
  /** World-space sampling radius. */
  radius: 2.5,
  /** 1 is full-strength occlusion; the AO term multiplies the lit, fogged image. */
  intensity: 1,
  distanceExponent: 1,
  thickness: 1,
  distanceFallOff: 1,
  scale: 1,
  /** GTAO samples per pixel (3 directions x ceil(samples / 3) steps); each pixel is half-resolution, so this stays cheap. */
  samples: 9,
  /** Poisson denoise taps. */
  denoiseSamples: 8,
} as const;

const half = (v: number) => Math.max(1, Math.floor(v / 2));

/**
 * GTAO at half resolution, fed by the depth of the colour pass instead of a second scene pass.
 *
 * - `EffectComposer.setSize` (and so `setPixelRatio`) hands every pass the full drawing-buffer size; `setSize` here
 *   halves it in each axis before sizing the AO and denoise targets and the shader resolution uniforms.
 * - `GTAOPass` normally renders the whole scene again with a normal material into its own depth/normal target. That
 *   second geometry pass (and a second set of shadow maps) is the expensive part, so it is not used: the pass reads
 *   the depth texture of the composer buffer the `RenderPass` just drew into, and the shader rebuilds normals from it.
 *   The composer's render targets must carry a `DepthTexture` (see `scene.ts`). Sky and particles do not write depth,
 *   so they stay at depth 1, which the AO shader skips.
 */
export class HalfResGtaoPass extends GTAOPass {
  constructor(scene: Scene, camera: Camera, width: number, height: number) {
    super(scene, camera, half(width), half(height), { depthTexture: new DepthTexture(1, 1) });
  }

  override setSize(width: number, height: number): void {
    super.setSize(half(width), half(height));
  }

  override render(
    renderer: WebGLRenderer,
    writeBuffer: WebGLRenderTarget,
    readBuffer: WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean,
  ): void {
    // The composer swaps its two buffers every frame, and each has its own depth texture.
    const depth = readBuffer.depthTexture;
    if (depth && depth !== this.depthTexture) {
      this.depthTexture = depth;
      this.gtaoMaterial.uniforms.tDepth.value = depth;
      this.pdMaterial.uniforms.tDepth.value = depth;
      this.depthRenderMaterial.uniforms.tDepth.value = depth;
    }
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
  }
}

/**
 * `width` and `height` are the full drawing-buffer size (the composer's effective size); the targets start at half of it.
 * Add the result to an `EffectComposer` after the `RenderPass` and before the `OutputPass`.
 */
export function createAoPass(scene: Scene, camera: Camera, width: number, height: number): HalfResGtaoPass {
  const pass = new HalfResGtaoPass(scene, camera, width, height);
  pass.output = GTAOPass.OUTPUT.Default;
  pass.blendIntensity = AO_SETTINGS.intensity;
  pass.updateGtaoMaterial({
    radius: AO_SETTINGS.radius,
    distanceExponent: AO_SETTINGS.distanceExponent,
    thickness: AO_SETTINGS.thickness,
    distanceFallOff: AO_SETTINGS.distanceFallOff,
    scale: AO_SETTINGS.scale,
    samples: AO_SETTINGS.samples,
  });
  pass.updatePdMaterial({ samples: AO_SETTINGS.denoiseSamples });
  return pass;
}

/** Sizes of the pass's own render targets as [width, height], for tests and the dev console. */
export function aoTargetSizes(pass: GTAOPass): { gtao: [number, number]; denoise: [number, number] } {
  return {
    gtao: [pass.gtaoRenderTarget.width, pass.gtaoRenderTarget.height],
    denoise: [pass.pdRenderTarget.width, pass.pdRenderTarget.height],
  };
}
