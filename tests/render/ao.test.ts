import { PerspectiveCamera, Scene, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { describe, expect, it } from 'vitest';
import { aoTargetSizes, createAoPass } from '../../src/render/ao';

/** The slice of WebGLRenderer the composer reads at construction; no GL context exists under Vitest. */
function fakeRenderer(width: number, height: number, pixelRatio = 1): WebGLRenderer {
  return {
    getPixelRatio: () => pixelRatio,
    getSize: (v: { width: number; height: number; set(a: number, b: number): unknown }) => v.set(width, height),
  } as unknown as WebGLRenderer;
}

function rig(width = 800, height = 500, pixelRatio = 1) {
  const composer = new EffectComposer(fakeRenderer(width, height, pixelRatio));
  const ao = createAoPass(new Scene(), new PerspectiveCamera(55, width / height, 0.5, 8000), width * pixelRatio, height * pixelRatio);
  composer.addPass(ao);
  return { composer, ao };
}

describe('half-resolution AO', () => {
  it('AO targets are half size', () => {
    const { composer, ao } = rig();
    composer.setSize(1600, 1000);
    expect(aoTargetSizes(ao)).toEqual({ gtao: [800, 500], denoise: [800, 500] });
    composer.setSize(1200, 750);
    expect(aoTargetSizes(ao)).toEqual({ gtao: [600, 375], denoise: [600, 375] });
  });

  it('is half of the drawing buffer after every pixel-ratio change, and when the pass is added', () => {
    const { composer, ao } = rig(1000, 600, 1.25);
    expect(aoTargetSizes(ao).gtao).toEqual([625, 375]); // added at the composer's effective 1250 x 750
    composer.setPixelRatio(1.5);
    expect(aoTargetSizes(ao).gtao).toEqual([750, 450]);
    composer.setPixelRatio(0.6);
    expect(aoTargetSizes(ao).gtao).toEqual([300, 180]);
    composer.setSize(1001, 601); // odd drawing buffers floor, as the canvas does
    expect(aoTargetSizes(ao).gtao).toEqual([300, 180]);
  });

  it('has no depth/normal scene pass of its own: it reads the colour pass depth', () => {
    const { ao } = rig();
    expect((ao as unknown as { normalRenderTarget?: unknown }).normalRenderTarget).toBeUndefined();
    expect((ao as unknown as { _renderGBuffer: boolean })._renderGBuffer).toBe(false);
  });

  it('keeps the shader resolution uniforms at the half size', () => {
    const { composer, ao } = rig();
    composer.setSize(1600, 1000);
    expect(ao.gtaoMaterial.uniforms.resolution.value.toArray()).toEqual([800, 500]);
    expect(ao.pdMaterial.uniforms.resolution.value.toArray()).toEqual([800, 500]);
  });
});
