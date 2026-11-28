import { describe, expect, it } from 'vitest';
import { ORIGIN } from '../../src/config';
import { project, unproject } from '../../src/geo/project';

describe('project', () => {
  it('maps the origin to [0, 0]', () => {
    const [x, z] = project(ORIGIN.lat, ORIGIN.lon);
    expect(x).toBeCloseTo(0, 9);
    expect(z).toBeCloseTo(0, 9);
  });

  it('0.001 deg east of origin is ~111.3 m in +x', () => {
    const [x, z] = project(ORIGIN.lat, ORIGIN.lon + 0.001);
    expect(Math.abs(x - 111.3)).toBeLessThanOrEqual(0.2);
    expect(z).toBeCloseTo(0, 9);
  });

  it('0.001 deg north of origin is ~110.6 m in -z', () => {
    const [x, z] = project(ORIGIN.lat + 0.001, ORIGIN.lon);
    expect(Math.abs(z - -110.6)).toBeLessThanOrEqual(0.2);
    expect(x).toBeCloseTo(0, 9);
  });

  it('unproject(project(p)) round-trips to 1e-9', () => {
    for (const [lat, lon] of [
      [1.2834, 103.8607],
      [1.2741, 103.8441],
      [1.2949, 103.8729],
    ] as const) {
      const [x, z] = project(lat, lon);
      const [lat2, lon2] = unproject(x, z);
      expect(Math.abs(lat2 - lat)).toBeLessThan(1e-9);
      expect(Math.abs(lon2 - lon)).toBeLessThan(1e-9);
    }
  });

  it('honours an explicit origin', () => {
    const o = { lat: 1.29, lon: 103.85 };
    const [x, z] = project(1.29, 103.85, o);
    expect(x).toBeCloseTo(0, 9);
    expect(z).toBeCloseTo(0, 9);
    const [lat, lon] = unproject(50, -20, o);
    const [x2, z2] = project(lat, lon, o);
    expect(x2).toBeCloseTo(50, 6);
    expect(z2).toBeCloseTo(-20, 6);
  });
});
