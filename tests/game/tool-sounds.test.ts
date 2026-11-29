import { describe, expect, it } from 'vitest';
import { Game, SOUND, type GameDeps } from '../../src/game/hook-wiring';
import type { ExplosionEvent, ToolEvent, ToolsOptions } from '../../src/game/tools';
import type { SfxName } from '../../src/audio/audio';
import type { ToolId, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';

interface Played { name: SfxName; p?: Vec3 }

/** A Game whose every collaborator is a stub; only the audio calls and the tools' own callbacks matter here. */
function rig(listener: Vec3 = [0, 0, 0]) {
  const played: Played[] = [];
  const deps = {
    client: {
      mirror: new SparseGrid(0.5, [0, 0, 0], [32, 32, 32]),
      gen: 0,
      pending: () => 0,
      onChunks: () => {},
      carve: async () => ({ stale: true }),
      reset: async () => {},
      hash: () => 0,
    },
    meshes: { apply: () => {}, drawCalls: () => 0 },
    statics: { applyChunks: () => {}, clear: () => {} },
    debris: { onEvent: () => {}, clear: () => {} },
    particles: { explosion: () => {}, carve: () => {}, glass: () => {}, handleEvent: () => {}, clear: () => {} },
    audio: { play: (name: SfxName, p?: Vec3) => void played.push({ name, p }), stopAll: () => {} },
    hud: { addDamage: () => {}, reset: () => {}, setCharges: () => {}, destroyed: 0, bill: 0 },
    listener: () => listener,
    tools: {},
  } as unknown as GameDeps;
  const game = new Game(deps);
  // the callbacks the game gave its Tools: the same ones a real throw, release, shot or blast calls
  const opts = (game.tools as unknown as { opts: Required<Pick<ToolsOptions, 'onToolEvent' | 'onExplosion'>> }).opts;
  return {
    played,
    names: () => played.map((x) => x.name),
    event: (kind: ToolEvent['kind'], tool: ToolId, p: Vec3 = [1, 2, 3]) => opts.onToolEvent({ kind, tool, p }),
    blast: (kind: ToolId, p: Vec3 = [5, 5, 5]) =>
      opts.onExplosion({ kind, p, n: [0, 1, 0], backdrop: false, radius: 6 } satisfies ExplosionEvent),
  };
}

describe('tool event sounds', () => {
  it.each([
    ['throw', 'satchel', 'satchel_throw'],
    ['release', 'airstrike', 'airstrike_whistle'],
    ['release', 'meteor', 'meteor_incoming'],
    ['fire', 'cannon', 'cannon_fire'],
  ] as const)('%s + %s plays %s at the event position', (kind, tool, sound) => {
    const r = rig();
    r.event(kind, tool, [7, 8, 9]);
    expect(r.played).toEqual([{ name: sound, p: [7, 8, 9] }]);
  });

  it('plays nothing for marks, or for a kind and tool pair without a sound', () => {
    const r = rig();
    r.event('mark', 'airstrike');
    r.event('mark', 'meteor');
    r.event('release', 'satchel');
    r.event('throw', 'cannon');
    r.event('fire', 'satchel');
    expect(r.played).toEqual([]);
  });

  it('applies the usual minimum gap to a repeated tool sound', () => {
    const r = rig();
    r.event('fire', 'cannon');
    r.event('fire', 'cannon');
    expect(r.names()).toEqual(['cannon_fire']);
    expect(SOUND.minGapSeconds).toBeGreaterThan(0);
  });
});

describe('explosion sounds', () => {
  it('a near meteor impact plays meteor_impact and explosion_near', () => {
    const r = rig();
    r.blast('meteor', [10, 0, 0]);
    expect(r.names().sort()).toEqual(['explosion_near', 'meteor_impact']);
  });

  it('a far meteor impact plays meteor_impact and explosion_far', () => {
    const r = rig();
    r.blast('meteor', [SOUND.farDistance + 50, 0, 0]);
    expect(r.names().sort()).toEqual(['explosion_far', 'meteor_impact']);
  });

  it('other blasts do not play meteor_impact', () => {
    const r = rig();
    r.blast('rocket');
    expect(r.names()).toEqual(['explosion_near']);
  });
});
