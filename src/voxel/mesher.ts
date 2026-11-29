import type { MeshBuffers } from '../types';
import { CHUNK, SparseGrid } from './grid';
import { MATERIALS } from './materials';

/**
 * Greedy mesher with per-vertex ambient occlusion.
 *
 * Output per vertex: positions (metres, Float32 x3), normals (Int8 x3, unit axis vector as -1/0/1, not
 * normalised-int), colors (Uint8 x4, RGB = material rgb * AO factor, A = material id).
 * Quads are 4 vertices + 6 indices, CCW from outside.
 * A face is emitted where a solid voxel touches air (outside the grid dims counts as air). Greedy merging only joins
 * faces with equal material and equal 4-corner AO, and only along a direction in which the AO is uniform, so the
 * interpolated vertex colours of a merged quad equal what the individual cells would show.
 */

const PAD = CHUNK + 2;
const ST = [1, PAD, PAD * PAD]; // strides of the padded block, axis order x, y, z
const PADDED = PAD * PAD * PAD;
const AO_FACTOR = [0.55, 0.7, 0.85, 1];

// Scratch state reused across calls (meshing is synchronous and single-threaded per worker/realm).
const padded = new Uint8Array(PADDED);
const mask = new Uint16Array(CHUNK * CHUNK);
const neighbours: (Uint8Array | undefined)[] = new Array(27);

class Builder {
  positions = new Float32Array(3 * 1024);
  normals = new Int8Array(3 * 1024);
  colors = new Uint8Array(4 * 1024);
  indices = new Uint32Array(1536);
  nv = 0;
  ni = 0;

  private grow(extraVerts: number): void {
    const need = (this.nv + extraVerts) * 3;
    if (need > this.positions.length) {
      let cap = this.positions.length;
      while (cap < need) cap *= 2;
      const p = new Float32Array(cap); p.set(this.positions); this.positions = p;
      const n = new Int8Array(cap); n.set(this.normals); this.normals = n;
      const c = new Uint8Array(cap / 3 * 4); c.set(this.colors); this.colors = c;
    }
    const needI = this.ni + (extraVerts / 4) * 6;
    if (needI > this.indices.length) {
      let cap = this.indices.length;
      while (cap < needI) cap *= 2;
      const i = new Uint32Array(cap); i.set(this.indices); this.indices = i;
    }
  }

  quad(
    corners: Float32Array, // 4 x xyz in CCW order seen from +normal
    axis: number, sign: number,
    rgb: number[], ao: number[], material: number,
  ): void {
    this.grow(4);
    const base = this.nv;
    for (let k = 0; k < 4; k++) {
      const o = (base + k) * 3;
      this.positions[o] = corners[k * 3];
      this.positions[o + 1] = corners[k * 3 + 1];
      this.positions[o + 2] = corners[k * 3 + 2];
      this.normals[o] = 0; this.normals[o + 1] = 0; this.normals[o + 2] = 0;
      this.normals[o + axis] = sign;
      const f = AO_FACTOR[ao[k]];
      const c = (base + k) * 4;
      this.colors[c] = Math.round(rgb[0] * f);
      this.colors[c + 1] = Math.round(rgb[1] * f);
      this.colors[c + 2] = Math.round(rgb[2] * f);
      this.colors[c + 3] = material;
    }
    // Split along the diagonal that does not join the darker corners, so a single dark corner stays local.
    const d02 = ao[0] + ao[2] > ao[1] + ao[3];
    const I = this.indices;
    let i = this.ni;
    if (sign > 0) {
      if (d02) { I[i++] = base; I[i++] = base + 1; I[i++] = base + 2; I[i++] = base; I[i++] = base + 2; I[i++] = base + 3; }
      else { I[i++] = base + 1; I[i++] = base + 2; I[i++] = base + 3; I[i++] = base + 1; I[i++] = base + 3; I[i++] = base; }
    } else if (d02) {
      I[i++] = base; I[i++] = base + 2; I[i++] = base + 1; I[i++] = base; I[i++] = base + 3; I[i++] = base + 2;
    } else {
      I[i++] = base + 1; I[i++] = base + 3; I[i++] = base + 2; I[i++] = base + 1; I[i++] = base; I[i++] = base + 3;
    }
    this.ni = i;
    this.nv += 4;
  }

  finish(): MeshBuffers {
    return {
      positions: this.positions.slice(0, this.nv * 3),
      normals: this.normals.slice(0, this.nv * 3),
      colors: this.colors.slice(0, this.nv * 4),
      indices: this.indices.slice(0, this.ni),
    };
  }
}

/** Fills `padded` with chunk (cx,cy,cz) in the middle and a 1-voxel shell from its neighbours. Returns false if the chunk is empty. */
function loadPadded(grid: SparseGrid, cx: number, cy: number, cz: number): boolean {
  const centre = grid.getChunk(cx, cy, cz);
  if (!centre) return false;
  padded.fill(0);
  for (let z = 0; z < CHUNK; z++) {
    for (let y = 0; y < CHUNK; y++) {
      const src = (y + z * CHUNK) * CHUNK;
      padded.set(centre.subarray(src, src + CHUNK), 1 + (y + 1) * PAD + (z + 1) * PAD * PAD);
    }
  }
  let any = false;
  for (let dz = -1; dz <= 1; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy, nz = cz + dz;
        const c = nx < 0 || ny < 0 || nz < 0 ? undefined : grid.getChunk(nx, ny, nz);
        neighbours[(dz + 1) * 9 + (dy + 1) * 3 + (dx + 1)] = c;
        if (c && (dx || dy || dz)) any = true;
      }
  if (!any) return true;
  const [dimX, dimY, dimZ] = grid.dims;
  const bx = cx * CHUNK, by = cy * CHUNK, bz = cz * CHUNK;
  for (let pz = 0; pz < PAD; pz++) {
    const nz = pz === 0 ? -1 : pz === PAD - 1 ? 1 : 0;
    const lz = nz < 0 ? CHUNK - 1 : nz > 0 ? 0 : pz - 1;
    for (let py = 0; py < PAD; py++) {
      const ny = py === 0 ? -1 : py === PAD - 1 ? 1 : 0;
      const ly = ny < 0 ? CHUNK - 1 : ny > 0 ? 0 : py - 1;
      const edgeRow = nz !== 0 || ny !== 0;
      for (let px = 0; px < PAD; px++) {
        const nx = px === 0 ? -1 : px === PAD - 1 ? 1 : 0;
        if (!edgeRow && nx === 0) { px = PAD - 2; continue; } // interior row: only the two end cells are shell
        const c = neighbours[(nz + 1) * 9 + (ny + 1) * 3 + (nx + 1)];
        if (!c) continue;
        const lx = nx < 0 ? CHUNK - 1 : nx > 0 ? 0 : px - 1;
        // The grid treats everything outside dims as air.
        if (bx + px - 1 >= dimX || by + py - 1 >= dimY || bz + pz - 1 >= dimZ) continue;
        padded[px + py * PAD + pz * PAD * PAD] = c[lx + (ly << 5) + (lz << 10)];
      }
    }
  }
  // Cells of the centre chunk beyond dims cannot be solid (SparseGrid.set ignores them), so no clipping is needed there.
  return true;
}

function meshInto(b: Builder, grid: SparseGrid, cx: number, cy: number, cz: number): void {
  if (!loadPadded(grid, cx, cy, cz)) return;
  const P = padded;
  const vs = grid.voxelSize;
  const base = [cx * CHUNK, cy * CHUNK, cz * CHUNK];
  const corners = new Float32Array(12);
  const rgb = [0, 0, 0];
  const ao = [0, 0, 0, 0];
  const pos = [0, 0, 0];

  for (let d = 0; d < 3; d++) {
    const u = (d + 1) % 3, v = (d + 2) % 3;
    const sd = ST[d], su = ST[u], sv = ST[v];
    for (let sign = 1; sign >= -1; sign -= 2) {
      const step = sign * sd;
      for (let i = 0; i < CHUNK; i++) {
        let any = false;
        const slice = sd * (i + 1);
        for (let bb = 0; bb < CHUNK; bb++) {
          for (let a = 0; a < CHUNK; a++) {
            const idx = slice + su * (a + 1) + sv * (bb + 1);
            const mat = P[idx];
            const n = idx + step;
            if (mat === 0 || P[n] !== 0) { mask[a + bb * CHUNK] = 0; continue; }
            const l = P[n - su] !== 0, r = P[n + su] !== 0, dn = P[n - sv] !== 0, up = P[n + sv] !== 0;
            const ao0 = l && dn ? 0 : 3 - (+l + +dn + +(P[n - su - sv] !== 0));
            const ao1 = r && dn ? 0 : 3 - (+r + +dn + +(P[n + su - sv] !== 0));
            const ao2 = r && up ? 0 : 3 - (+r + +up + +(P[n + su + sv] !== 0));
            const ao3 = l && up ? 0 : 3 - (+l + +up + +(P[n - su + sv] !== 0));
            mask[a + bb * CHUNK] = mat | (ao0 << 8) | (ao1 << 10) | (ao2 << 12) | (ao3 << 14);
            any = true;
          }
        }
        if (!any) continue;

        for (let bb = 0; bb < CHUNK; bb++) {
          for (let a = 0; a < CHUNK; a++) {
            const key = mask[a + bb * CHUNK];
            if (key === 0) continue;
            const k0 = (key >> 8) & 3, k1 = (key >> 10) & 3, k2 = (key >> 12) & 3, k3 = (key >> 14) & 3;
            let w = 1;
            if (k0 === k1 && k3 === k2) while (a + w < CHUNK && mask[a + w + bb * CHUNK] === key) w++;
            let h = 1;
            if (k0 === k3 && k1 === k2) {
              grow: while (bb + h < CHUNK) {
                const row = (bb + h) * CHUNK + a;
                for (let x = 0; x < w; x++) if (mask[row + x] !== key) break grow;
                h++;
              }
            }
            for (let y = 0; y < h; y++) mask.fill(0, a + (bb + y) * CHUNK, a + w + (bb + y) * CHUNK);

            const plane = base[d] + i + (sign > 0 ? 1 : 0);
            const u0 = base[u] + a, u1 = u0 + w, v0 = base[v] + bb, v1 = v0 + h;
            const us = [u0, u1, u1, u0], vsArr = [v0, v0, v1, v1];
            for (let k = 0; k < 4; k++) {
              pos[d] = plane; pos[u] = us[k]; pos[v] = vsArr[k];
              corners[k * 3] = grid.origin[0] + pos[0] * vs;
              corners[k * 3 + 1] = grid.origin[1] + pos[1] * vs;
              corners[k * 3 + 2] = grid.origin[2] + pos[2] * vs;
            }
            const material = key & 255;
            const m = MATERIALS[material].rgb;
            rgb[0] = m[0]; rgb[1] = m[1]; rgb[2] = m[2];
            ao[0] = k0; ao[1] = k1; ao[2] = k2; ao[3] = k3;
            b.quad(corners, d, sign, rgb, ao, material);
          }
        }
      }
    }
  }
}

export function meshChunk(grid: SparseGrid, cx: number, cy: number, cz: number): MeshBuffers {
  const b = new Builder();
  meshInto(b, grid, cx, cy, cz);
  return b.finish();
}

/** Whole small grid (backdrop objects) as one buffer set. */
export function meshGrid(grid: SparseGrid): MeshBuffers {
  const b = new Builder();
  for (const k of grid.chunkKeys()) {
    const [cx, cy, cz] = grid.unkey(k);
    meshInto(b, grid, cx, cy, cz);
  }
  return b.finish();
}
