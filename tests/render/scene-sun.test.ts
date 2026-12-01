import { describe, expect, it } from 'vitest';
import { LANDMARK_Y } from '../../src/config';
import { CSM_FIT, SUN, sunDirection } from '../../src/render/scene';

describe('late-morning sun', () => {
  it('sun from the east-south-east at 50°', () => {
    const [x, y, z] = sunDirection();
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 6);
    expect(Math.abs(y - Math.sin((50 * Math.PI) / 180))).toBeLessThan(0.01);
    const bearing = ((Math.atan2(x, -z) * 180) / Math.PI + 360) % 360; // compass: 0 = north (-z), 90 = east (+x)
    expect(Math.abs(bearing - 112.5)).toBeLessThan(1);
    expect(SUN).toEqual({ elevationDeg: 50, bearingDeg: 112.5 });
  });

  it('the CSM light margin reaches back from the ground to the top of the tallest landmark along the sun ray', () => {
    const reach = (LANDMARK_Y[1] - 0) / sunDirection()[1]; // metres along the ray from sea level to 300 m up
    expect(CSM_FIT.lightMargin).toBeGreaterThanOrEqual(reach);
    expect(CSM_FIT.lightMargin).toBeLessThan(700); // the old 25° fit; a 50° sun needs less
    expect(CSM_FIT.lightFar).toBeGreaterThan(CSM_FIT.lightMargin + CSM_FIT.shadowDistance);
  });
});
