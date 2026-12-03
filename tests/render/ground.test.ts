import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LEVELS } from '../../src/config';
import { buildSkirt } from '../../src/render/ground';
import { pointInPolygons } from '../../src/world/ground';
import type { GroundData, Polygon, Vec2 } from '../../src/types';

const square = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
]; // positive shoelace area = outer ring convention from src/world/ground.ts

const ground = (land: Polygon[]): GroundData => ({ land, water: [], parks: [], construction: [], roads: [] });

function triNormal(p: Float32Array, t: number): [number, number, number] {
  const o = t * 9;
  const ax = p[o + 3] - p[o], ay = p[o + 4] - p[o + 1], az = p[o + 5] - p[o + 2];
  const bx = p[o + 6] - p[o], by = p[o + 7] - p[o + 1], bz = p[o + 8] - p[o + 2];
  const n: [number, number, number] = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
  const l = Math.hypot(...n);
  return [n[0] / l, n[1] / l, n[2] / l];
}

describe('buildSkirt', () => {
  it('builds two triangles per ring edge spanning bottom..top', () => {
    const { positions } = buildSkirt(ground([{ outer: square(0, 0, 10, 10), holes: [] }]), LEVELS.land, LEVELS.bayFloor);
    expect(positions.length / 9).toBe(8); // 4 edges x 2 triangles
    const ys = new Set<number>();
    for (let i = 1; i < positions.length; i += 3) ys.add(positions[i]);
    expect([...ys].sort((a, b) => a - b)).toEqual([LEVELS.bayFloor, LEVELS.land]);
  });

  it('starts at the top it is given, so a wall can stand under the raised pavement', () => {
    const { positions } = buildSkirt(ground([{ outer: square(0, 0, 10, 10), holes: [] }]), LEVELS.pavement, LEVELS.bayFloor);
    const ys = new Set<number>();
    for (let i = 1; i < positions.length; i += 3) ys.add(positions[i]);
    expect([...ys].sort((a, b) => a - b)).toEqual([LEVELS.bayFloor, Math.fround(LEVELS.pavement)]);
  });

  it('faces away from the land on an outer ring', () => {
    const { positions, normals } = buildSkirt(ground([{ outer: square(0, 0, 10, 10), holes: [] }]), LEVELS.land, LEVELS.bayFloor);
    for (let t = 0; t < positions.length / 9; t++) {
      const n = triNormal(positions, t);
      // vertex normal agrees with the winding
      expect(n[0]).toBeCloseTo(normals[t * 9], 5);
      expect(n[2]).toBeCloseTo(normals[t * 9 + 2], 5);
      // and points out of the square: from its centre (5,5) to the triangle centroid is the same side
      const cx = (positions[t * 9] + positions[t * 9 + 3] + positions[t * 9 + 6]) / 3 - 5;
      const cz = (positions[t * 9 + 2] + positions[t * 9 + 5] + positions[t * 9 + 8]) / 3 - 5;
      expect(n[0] * cx + n[2] * cz).toBeGreaterThan(0);
      expect(n[1]).toBeCloseTo(0, 5);
    }
  });

  it('faces into the hole (toward the water) on a hole ring', () => {
    const hole = square(4, 4, 6, 6).reverse(); // holes are negative rings
    const { positions } = buildSkirt(ground([{ outer: square(0, 0, 10, 10), holes: [hole] }]), LEVELS.land, LEVELS.bayFloor);
    const edgesOfHole = 4;
    let checked = 0;
    for (let t = 0; t < positions.length / 9; t++) {
      const cx = (positions[t * 9] + positions[t * 9 + 3] + positions[t * 9 + 6]) / 3;
      const cz = (positions[t * 9 + 2] + positions[t * 9 + 5] + positions[t * 9 + 8]) / 3;
      if (cx > 3.9 && cx < 6.1 && cz > 3.9 && cz < 6.1) {
        const n = triNormal(positions, t);
        expect(n[0] * (5 - cx) + n[2] * (5 - cz)).toBeGreaterThan(0);
        checked++;
      }
    }
    expect(checked).toBe(edgesOfHole * 2);
  });

  it('on the real ground.json every skirt wall faces water, never land', () => {
    const g = JSON.parse(readFileSync('public/data/ground.json', 'utf8')) as GroundData;
    const { positions } = buildSkirt(g, LEVELS.land, LEVELS.bayFloor);
    expect(positions.length / 9).toBeGreaterThan(100);
    let bad = 0;
    for (let t = 0; t < positions.length / 9; t += 2) {
      const o = t * 9;
      // mid-point of the wall's top edge, nudged 0.05 m along the wall normal
      const mx = (positions[o] + positions[o + 3] + positions[o + 6]) / 3;
      const mz = (positions[o + 2] + positions[o + 5] + positions[o + 8]) / 3;
      const n = triNormal(positions, t);
      if (pointInPolygons(g.land, mx + n[0] * 0.05, mz + n[2] * 0.05)) bad++;
    }
    expect(bad).toBe(0);
  });
});
