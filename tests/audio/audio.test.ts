import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudioListener } from 'three';
import { SFX_NAMES, VOICE_CAP, VoicePool, attenuation, createAudio } from '../../src/audio/audio';
import type { SfxName } from '../../src/audio/audio';

afterEach(() => vi.restoreAllMocks());

describe('SFX_NAMES', () => {
  it('lists the 14 files from T11', () => {
    expect(SFX_NAMES).toHaveLength(14);
    expect(new Set(SFX_NAMES).size).toBe(14);
    expect(SFX_NAMES).toContain('ambience_bay');
    expect(SFX_NAMES).toContain('wind_high');
  });
});

describe('attenuation', () => {
  it('is 1 up close, falls with distance, never negative', () => {
    expect(attenuation(0)).toBe(1);
    expect(attenuation(5)).toBe(1);
    expect(attenuation(200)).toBeLessThan(attenuation(50));
    expect(attenuation(1e6)).toBeGreaterThan(0);
  });
});

describe('VoicePool', () => {
  const voice = (loudness: number) => ({ loudness, stopped: false, stop() { this.stopped = true; } });

  it('caps live voices and drops the quietest to admit a louder one', () => {
    const pool = new VoicePool(3);
    const [a, b, c, d] = [voice(0.5), voice(0.2), voice(0.9), voice(0.7)];
    for (const v of [a, b, c]) expect(pool.add(v)).toBe(true);
    expect(pool.add(d)).toBe(true);
    expect(pool.size).toBe(3);
    expect(b.stopped).toBe(true);
    expect([a, c, d].some((v) => v.stopped)).toBe(false);
  });

  it('rejects a newcomer quieter than everything playing', () => {
    const pool = new VoicePool(2);
    const [a, b, quiet] = [voice(0.5), voice(0.6), voice(0.1)];
    pool.add(a);
    pool.add(b);
    expect(pool.add(quiet)).toBe(false);
    expect(pool.size).toBe(2);
    expect(a.stopped || b.stopped).toBe(false);
  });

  it('remove frees a slot', () => {
    const pool = new VoicePool(1);
    const a = voice(1);
    pool.add(a);
    pool.remove(a);
    expect(pool.add(voice(0.01))).toBe(true);
  });
});

// ---- fakes for the Web Audio graph ----
class FakeParam {
  value = 1;
}
class FakeSource {
  buffer: unknown = null;
  loop = false;
  started = 0;
  stopped = 0;
  onended: (() => void) | null = null;
  connect() { return this; }
  disconnect() {}
  start() { this.started++; }
  stop() { this.stopped++; }
}
class FakeContext {
  state: 'suspended' | 'running' = 'suspended';
  resumeCalls = 0;
  sources: FakeSource[] = [];
  currentTime = 0;
  async resume() {
    this.resumeCalls++;
    this.state = 'running';
  }
  createBufferSource() {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createGain() {
    return { gain: new FakeParam(), connect() { return this; }, disconnect() {} };
  }
  createPanner() {
    return {
      positionX: new FakeParam(), positionY: new FakeParam(), positionZ: new FakeParam(),
      distanceModel: '', refDistance: 0, rolloffFactor: 0, maxDistance: 0, panningModel: '',
      connect() { return this; }, disconnect() {},
    };
  }
}
const makeListener = (ctx: FakeContext) =>
  ({
    context: ctx,
    getInput: () => ({}),
    getWorldPosition: (v: { set(x: number, y: number, z: number): unknown }) => { v.set(0, 0, 0); return v; },
  }) as unknown as AudioListener;

const okLoader = async () => ({ duration: 1 }) as unknown as AudioBuffer;

describe('createAudio', () => {
  it('does not touch the AudioContext until unlock() runs in the gesture', async () => {
    const ctx = new FakeContext();
    const audio = createAudio(makeListener(ctx), { load: okLoader });
    audio.play('explosion_near', [10, 0, 0]);
    audio.ambience(true);
    expect(ctx.resumeCalls).toBe(0);
    expect(ctx.sources).toHaveLength(0);
    await audio.unlock();
    await audio.unlock();
    expect(ctx.resumeCalls).toBe(1);
  });

  it('plays after unlock', async () => {
    const ctx = new FakeContext();
    const audio = createAudio(makeListener(ctx), { load: okLoader });
    await audio.unlock();
    audio.play('rocket_launch', [0, 0, -20]);
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].started).toBe(1);
    expect(audio.activeVoices()).toBe(1);
  });

  it('logs one console.info for a missing file and never throws', async () => {
    const ctx = new FakeContext();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const load = async (name: SfxName) => {
      if (name === 'steel_groan') throw new Error('404');
      return okLoader();
    };
    const audio = createAudio(makeListener(ctx), { load });
    await audio.unlock();
    expect(() => {
      audio.play('steel_groan', [1, 2, 3]);
      audio.play('steel_groan');
    }).not.toThrow();
    const mentions = info.mock.calls.filter((c) => String(c[0]).includes('steel_groan'));
    expect(mentions).toHaveLength(1);
    expect(audio.activeVoices()).toBe(0);
  });

  it('caps at 24 live voices and drops the quietest', async () => {
    expect(VOICE_CAP).toBe(24);
    const ctx = new FakeContext();
    const audio = createAudio(makeListener(ctx), { load: okLoader });
    await audio.unlock();
    for (let i = 0; i < 30; i++) audio.play('crumble_small', [0, 0, 0], 0.1 + i * 0.03);
    expect(audio.activeVoices()).toBe(24);
    // the first six (quietest) were stopped, the rest still run
    expect(ctx.sources.slice(0, 6).every((s) => s.stopped === 1)).toBe(true);
    expect(ctx.sources.slice(6).every((s) => s.stopped === 0)).toBe(true);
  });

  it('distance counts toward loudness: a far sound is dropped when full of near ones', async () => {
    const ctx = new FakeContext();
    const audio = createAudio(makeListener(ctx), { load: okLoader });
    await audio.unlock();
    for (let i = 0; i < 24; i++) audio.play('crumble_small', [0, 0, 0], 0.5);
    audio.play('explosion_far', [3000, 0, 0], 1);
    expect(audio.activeVoices()).toBe(24);
    expect(ctx.sources.every((s) => s.stopped === 0)).toBe(true);
    expect(ctx.sources).toHaveLength(24);
  });

  it('ambience loops on, and off stops it; stopAll clears voices', async () => {
    const ctx = new FakeContext();
    const audio = createAudio(makeListener(ctx), { load: okLoader });
    await audio.unlock();
    audio.ambience(true);
    await audio.unlock(); // lets any pending loads settle
    const loops = ctx.sources.filter((s) => s.loop);
    expect(loops.length).toBeGreaterThan(0);
    expect(loops.every((s) => s.started === 1)).toBe(true);
    audio.ambience(false);
    expect(loops.every((s) => s.stopped === 1)).toBe(true);
    audio.play('splash_small');
    audio.stopAll();
    expect(audio.activeVoices()).toBe(0);
  });
});
