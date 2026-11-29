export interface DecodedLayers {
  albedo: Uint8Array<ArrayBuffer>;
  normal: Uint8Array<ArrayBuffer>;
  neutralLayers: boolean[];
}

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async ({ data }: MessageEvent<{ base: string; size: number; depth: number }>) => {
  try {
    const { base, size, depth } = data;
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not create voxel texture decode canvas');
    ctx.globalCompositeOperation = 'copy';
    const bytes = size * size * 4;
    const albedo = new Uint8Array(bytes * depth);
    const normal = new Uint8Array(bytes * depth);
    const neutralLayers: boolean[] = [];

    const decode = async (name: string, target: Uint8Array, offset: number, isNormal: boolean): Promise<boolean> => {
      const response = await fetch(new URL(name, base));
      if (!response.ok) throw new Error(`${name} returned HTTP ${response.status}`);
      const bitmap = await createImageBitmap(await response.blob(), {
        premultiplyAlpha: 'none', colorSpaceConversion: 'none',
      });
      try {
        if (bitmap.width !== size || bitmap.height !== size) throw new Error(`${name} must be ${size} x ${size}`);
        ctx.drawImage(bitmap, 0, 0);
        const { data: pixels } = ctx.getImageData(0, 0, size, size);
        target.set(pixels, offset);
        const minXY = isNormal ? 127 : 128;
        for (let i = 0; i < bytes; i += 4) {
          if (pixels[i] < minXY || pixels[i] > 128 || pixels[i + 1] < minXY || pixels[i + 1] > 128
            || pixels[i + 2] !== 128) return false;
        }
        return true;
      } finally {
        bitmap.close();
      }
    };

    // Decode a pair at a time to bound transient bitmap memory for the full 1024 px arrays.
    for (let id = 0; id < depth; id++) {
      const suffix = `${String(id).padStart(2, '0')}.webp`;
      const [flatAlbedo, flatNormal] = await Promise.all([
        decode(`albedo-${suffix}`, albedo, id * bytes, false),
        decode(`normal-${suffix}`, normal, id * bytes, true),
      ]);
      neutralLayers.push(flatAlbedo && flatNormal);
    }
    scope.postMessage({ albedo, normal, neutralLayers } satisfies DecodedLayers, [albedo.buffer, normal.buffer]);
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
