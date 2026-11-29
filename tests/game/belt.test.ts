import { describe, expect, it } from 'vitest';
import { BELT, stepTool } from '../../src/game/belt';
import type { ToolId } from '../../src/types';

describe('belt', () => {
  it('lists the six tools in key order with the plan\'s names', () => {
    expect(BELT.map((b) => b.id)).toEqual(['rocket', 'charge', 'satchel', 'airstrike', 'cannon', 'meteor']);
    expect(BELT.map((b) => b.key)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(BELT.map((b) => b.name)).toEqual(['Rocket', 'Cutting charge', 'Satchel', 'Air strike', 'Cannon', 'Meteor']);
  });

  it('gives every tool a one-line hint', () => {
    for (const b of BELT) {
      expect(b.hint.length).toBeGreaterThan(0);
      expect(b.hint).not.toMatch(/\n/);
    }
  });

  it('stepTool wraps in both directions', () => {
    expect(stepTool('meteor', 1)).toBe('rocket');
    expect(stepTool('rocket', -1)).toBe('meteor');
    expect(stepTool('rocket', 1)).toBe('charge');
    expect(stepTool('cannon', -1)).toBe('airstrike');
  });

  it('six forward steps come back to the start', () => {
    let t: ToolId = 'satchel';
    for (let i = 0; i < 6; i++) t = stepTool(t, 1);
    expect(t).toBe('satchel');
  });
});
