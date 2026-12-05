import type { MarinaTestHook } from '../types';

const METHODS = [
  'placeCharge',
  'detonate',
  'fireRocket',
  'advance',
  'legRing',
  'trackedTop',
  'roofTop',
  'standingTop',
  'ir2Ring',
  'ir2StandingTop',
  'ir2CrownTop',
  'towerVoxels',
  'deckVoxelsAbove',
  'gridHash',
  'lastHit',
  'activated',
  'stats',
  'frameTimes',
  'reset',
  'useTool',
  'tool',
  'voxelAt',
  'textures',
  'view',
  'select',
  'capture',
  'stepFrame',
  'camera',
  'sounds',
] as const;

const FIELDS = ['ready', 'readyAt'] as const;

/**
 * Builds `window.__marina` from the parts each task owns (tools, debris, wiring...). A later part overrides an earlier
 * one that provides the same name. Anything no part provides throws `Error('not wired: <name>')` when it is called
 * (methods) or read (`ready`, `readyAt`), so a missing wire fails loudly instead of returning a made-up value.
 * Fields are read lazily from the part, so a part may expose a getter (e.g. `readyAt` before it is known).
 */
export function createHook(parts: Partial<MarinaTestHook>[]): MarinaTestHook {
  const hook = {} as Record<string, unknown>;
  const provider = (name: string): Partial<MarinaTestHook> | undefined => {
    for (let i = parts.length - 1; i >= 0; i--) if (name in parts[i]) return parts[i];
    return undefined;
  };
  for (const name of METHODS) {
    hook[name] = (...args: unknown[]) => {
      const part = provider(name) as Record<string, unknown> | undefined;
      const fn = part?.[name];
      if (typeof fn !== 'function') throw new Error(`not wired: ${name}`);
      return fn.apply(part, args);
    };
  }
  for (const name of FIELDS) {
    Object.defineProperty(hook, name, {
      enumerable: true,
      get() {
        const part = provider(name) as Record<string, unknown> | undefined;
        if (!part) throw new Error(`not wired: ${name}`);
        return part[name];
      },
    });
  }
  return hook as unknown as MarinaTestHook;
}
