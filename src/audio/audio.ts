import { Vector3 } from 'three';
import type { AudioListener } from 'three';
import type { Vec3 } from '../config';

export const SFX_NAMES = [
  'rocket_launch',
  'explosion_near',
  'explosion_far',
  'charge_place',
  'charge_detonate',
  'crumble_small',
  'crumble_large',
  'steel_groan',
  'glass_shatter',
  'collapse_rumble',
  'splash_small',
  'splash_large',
  'ambience_bay',
  'wind_high',
  'satchel_throw',
  'airstrike_whistle',
  'cannon_fire',
  'meteor_incoming',
  'meteor_impact',
] as const;
export type SfxName = (typeof SFX_NAMES)[number];

export const VOICE_CAP = 24;
const REF_DISTANCE = 25; // metres at full volume; beyond it the inverse-distance model applies
const ROLLOFF = 1;
const MAX_DISTANCE = 10000;
const LOOPS: [SfxName, number][] = [
  ['ambience_bay', 0.5],
  ['wind_high', 0.25],
];

/** Same curve as the panner's 'inverse' distance model, so voice priority matches what the player hears. */
export function attenuation(distance: number): number {
  const d = Math.min(Math.max(distance, REF_DISTANCE), MAX_DISTANCE);
  return REF_DISTANCE / (REF_DISTANCE + ROLLOFF * (d - REF_DISTANCE));
}

export interface PoolVoice {
  loudness: number;
  stop(): void;
}

/** Fixed-size voice set. When full, the quietest voice is stopped to admit a louder one; a quieter newcomer is refused. */
export class VoicePool<V extends PoolVoice = PoolVoice> {
  private voices = new Set<V>();
  constructor(readonly cap: number = VOICE_CAP) {}

  get size(): number {
    return this.voices.size;
  }

  private quietest(): V | undefined {
    let min: V | undefined;
    for (const v of this.voices) if (!min || v.loudness < min.loudness) min = v;
    return min;
  }

  admits(loudness: number): boolean {
    if (this.voices.size < this.cap) return true;
    const q = this.quietest();
    return !!q && loudness > q.loudness;
  }

  add(v: V): boolean {
    if (!this.admits(v.loudness)) return false;
    if (this.voices.size >= this.cap) {
      const q = this.quietest()!;
      this.voices.delete(q);
      q.stop();
    }
    this.voices.add(v);
    return true;
  }

  remove(v: V): void {
    this.voices.delete(v);
  }

  clear(): void {
    const all = [...this.voices];
    this.voices.clear();
    for (const v of all) v.stop();
  }
}

export interface AudioOptions {
  /** Decode one sound. Defaults to fetching `audio/<name>.mp3`. Tests inject their own. */
  load?: (name: SfxName) => Promise<AudioBuffer>;
}

export interface Audio {
  /** Positional (when `p` given) one-shot. Silent no-op before `unlock()`, for a missing file, or when too quiet for a free voice. */
  play(name: SfxName, p?: Vec3, gain?: number): void;
  ambience(on: boolean): void;
  /** Call inside the "Click to play" gesture: resumes the AudioContext and starts loading the files. */
  unlock(): Promise<void>;
  /** Stop every one-shot (ambience keeps running). Used by R. */
  stopAll(): void;
  activeVoices(): number;
}

export function createAudio(listener: AudioListener, opts: AudioOptions = {}): Audio {
  const ctx = listener.context;
  const pool = new VoicePool(VOICE_CAP);
  const buffers = new Map<SfxName, AudioBuffer>();
  const loading = new Map<SfxName, Promise<void>>();
  const lp = new Vector3();
  let unlocked = false;
  let ambienceOn = false;
  const loops = new Map<SfxName, { stop(): void }>();

  const defaultLoad = async (name: SfxName): Promise<AudioBuffer> => {
    const res = await fetch(`${import.meta.env.BASE_URL}audio/${name}.mp3`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return ctx.decodeAudioData(await res.arrayBuffer());
  };
  const loader = opts.load ?? defaultLoad;

  const load = (name: SfxName): Promise<void> => {
    let p = loading.get(name);
    if (!p) {
      p = loader(name).then(
        (buf) => void buffers.set(name, buf),
        (err) => console.info(`audio: ${name}.mp3 unavailable, skipping (${err instanceof Error ? err.message : String(err)})`),
      );
      loading.set(name, p);
    }
    return p;
  };

  const out = () => listener.getInput();

  const syncLoops = () => {
    for (const [name, gain] of LOOPS) {
      const running = loops.get(name);
      if (!ambienceOn) {
        running?.stop();
        loops.delete(name);
        continue;
      }
      const buf = buffers.get(name);
      if (running || !buf || !unlocked) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(g);
      g.connect(out());
      src.start();
      loops.set(name, {
        stop() {
          try {
            src.stop();
          } catch {
            /* already stopped */
          }
          src.disconnect();
          g.disconnect();
        },
      });
    }
  };

  return {
    play(name, p, gain = 1) {
      if (!unlocked || ctx.state !== 'running') return;
      const buf = buffers.get(name);
      if (!buf) {
        void load(name); // not decoded yet (or missing): skip this one
        return;
      }
      let dist = 0;
      if (p) {
        listener.getWorldPosition(lp);
        dist = Math.hypot(p[0] - lp.x, p[1] - lp.y, p[2] - lp.z);
      }
      const loudness = gain * attenuation(dist);
      if (!pool.admits(loudness)) return;

      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(g);
      let tail: AudioNode = g;
      let panner: PannerNode | undefined;
      if (p) {
        panner = ctx.createPanner();
        panner.panningModel = 'equalpower';
        panner.distanceModel = 'inverse';
        panner.refDistance = REF_DISTANCE;
        panner.rolloffFactor = ROLLOFF;
        panner.maxDistance = MAX_DISTANCE;
        panner.positionX.value = p[0];
        panner.positionY.value = p[1];
        panner.positionZ.value = p[2];
        g.connect(panner);
        tail = panner;
      }
      tail.connect(out());

      let done = false;
      const cleanup = () => {
        src.disconnect();
        g.disconnect();
        panner?.disconnect();
      };
      const voice = {
        loudness,
        stop() {
          if (done) return;
          done = true;
          try {
            src.stop();
          } catch {
            /* not started or already ended */
          }
          cleanup();
        },
      };
      src.onended = () => {
        pool.remove(voice);
        if (!done) {
          done = true;
          cleanup();
        }
      };
      pool.add(voice);
      src.start();
    },

    ambience(on) {
      ambienceOn = on;
      if (on && unlocked) for (const [name] of LOOPS) void load(name).then(syncLoops);
      syncLoops();
    },

    async unlock() {
      unlocked = true;
      if (ctx.state !== 'running') {
        try {
          await ctx.resume();
        } catch (err) {
          console.info('audio: could not resume the AudioContext', err);
        }
      }
      await Promise.all(SFX_NAMES.map(load));
      syncLoops();
    },

    stopAll() {
      pool.clear();
    },

    activeVoices() {
      return pool.size;
    },
  };
}
