import type { Manifest } from './voxel-textures';

export interface DecodedLayers {
  albedo: Uint8Array<ArrayBuffer>;
  normal: Uint8Array<ArrayBuffer>;
  logos: Uint8Array<ArrayBuffer>;
  neutralLayers: boolean[];
  missingLogos: boolean[];
}

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async ({ data }: MessageEvent<{ base: string; manifest: Manifest }>) => {
  try {
    const { base, manifest: { size, layers, logos: art } } = data;
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not create voxel texture decode canvas');
    const bytes = size * size * 4;
    const albedo = new Uint8Array(bytes * layers.length);
    const normal = new Uint8Array(albedo.length);
    const logoBytes = art.width * art.height * 4;
    const logos = new Uint8Array(logoBytes * art.layers.length);
    const neutralLayers: boolean[] = [];
    const missingLogos: boolean[] = [];

    const decode = async (name: string): Promise<Uint8ClampedArray> => {
      const response = await fetch(new URL(name, base));
      if (!response.ok) throw new Error(`${name} returned HTTP ${response.status}`);
      const bitmap = await createImageBitmap(await response.blob(), {
        premultiplyAlpha: 'none', colorSpaceConversion: 'none',
      });
      try {
        const { width, height } = canvas;
        if (bitmap.width !== width || bitmap.height !== height) throw new Error(`${name} must be ${width} x ${height}`);
        ctx.globalCompositeOperation = 'copy';
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, width, height).data;
      } finally {
        bitmap.close();
      }
    };

    const isNeutral = (pixels: Uint8ClampedArray, minXY: number): boolean => {
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] < minXY || pixels[i] > 128 || pixels[i + 1] < minXY || pixels[i + 1] > 128
          || pixels[i + 2] !== 128) return false;
      }
      return true;
    };
    const suffix = (id: number) => `${String(id).padStart(2, '0')}.webp`;

    // Keep decoding memory bounded to one pair of bitmaps, even when a file is missing.
    for (const [id, { colour }] of layers.entries()) {
      const [a, n] = await Promise.allSettled([decode(`albedo-${suffix(id)}`), decode(`normal-${suffix(id)}`)]);
      if (a.status === 'rejected' || n.status === 'rejected') {
        neutralLayers.push(true);
        continue;
      }
      // A missing absolute swatch is marked by zero alpha. Opaque 128 can be real absolute colour.
      const flat = a.value[3] === 0
        || (colour === 'detail' && isNeutral(a.value, 128) && isNeutral(n.value, 127));
      neutralLayers.push(flat);
      if (!flat) {
        albedo.set(a.value, id * bytes);
        normal.set(n.value, id * bytes);
      }
    }

    if (art.layers.length) {
      canvas.width = art.width;
      canvas.height = art.height;
      for (let id = 0; id < art.layers.length; id++) {
        try {
          const pixels = await decode(`logo-${suffix(id)}`);
          // Premultiply for filtering across transparent pixels and at every mip level.
          for (let i = 0; i < pixels.length; i += 4) {
            const alpha = pixels[i + 3] / 255;
            for (let c = 0; c < 3; c++) pixels[i + c] *= alpha;
          }
          logos.set(pixels, id * logoBytes);
          missingLogos.push(false);
        } catch {
          missingLogos.push(true);
        }
      }
    }
    scope.postMessage({ albedo, normal, logos, neutralLayers, missingLogos } satisfies DecodedLayers,
      [albedo.buffer, normal.buffer, logos.buffer]);
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
