import { describe, expect, it } from 'vitest';
import { VOICE_CAP, attenuation } from '../../src/audio/audio';
import {
  CARRY_NAMES,
  CARRY_SECONDS,
  applyVoiceCap,
  bedRegions,
  distanceGain,
  duckCandidates,
  duckVerdict,
  impactsInAfterWindow,
  readDuck,
  DUCK_BASELINE_MAX_LU,
  DUCK_MIN_LU,
  encodeWav,
  equalPowerGains,
  loopFill,
  mapSounds,
  mixSfx,
  panOf,
  parseEbur128,
  parseLoudnorm,
  renderBed,
  type PlacedSound,
  type SoundLog,
  type Vec3,
  type WindowSidecar,
} from '../../trailer/sfx';

const camera = (rel: number, eye: Vec3 = [0, 0, 0], forward: Vec3 = [0, 0, -1], up: Vec3 = [0, 1, 0]) => ({ rel, eye, forward, up });

describe('gain like the game', () => {
  it('is the inverse-distance gain from 25 m, clamped to 25..10000 m', () => {
    expect(distanceGain(0)).toBe(1);
    expect(distanceGain(25)).toBe(1);
    expect(distanceGain(50)).toBeCloseTo(0.5, 12);
    expect(distanceGain(250)).toBeCloseTo(0.1, 12);
    expect(distanceGain(10000)).toBeCloseTo(0.0025, 12);
    expect(distanceGain(50000)).toBeCloseTo(0.0025, 12);
  });
  it('agrees with the game audio.ts attenuation', () => {
    for (const d of [0, 1, 24, 25, 26, 40, 123.4, 999, 9999, 10000, 20000]) expect(distanceGain(d)).toBeCloseTo(attenuation(d), 12);
  });
});

describe('pan from the camera', () => {
  it('puts a source to the right of the view hard right, to the left hard left, ahead in the middle', () => {
    // forward -z, up +y: right = forward x up = +x
    expect(panOf([0, 0, 0], [0, 0, -1], [0, 1, 0], [100, 0, 0])).toBeCloseTo(1, 9);
    expect(panOf([0, 0, 0], [0, 0, -1], [0, 1, 0], [-100, 0, 0])).toBeCloseTo(-1, 9);
    expect(panOf([0, 0, 0], [0, 0, -1], [0, 1, 0], [0, 0, -100])).toBeCloseTo(0, 9);
  });
  it('folds a source behind the listener to the side it is on, like the game panner', () => {
    expect(panOf([0, 0, 0], [0, 0, -1], [0, 1, 0], [0, 0, 100])).toBeCloseTo(0, 9);
    // behind and to the right, 45 degrees off straight behind: folds to 45 degrees right of ahead
    expect(panOf([0, 0, 0], [0, 0, -1], [0, 1, 0], [100, 0, 100])).toBeCloseTo(0.5, 9);
    // ahead and to the right at 45 degrees
    expect(panOf([0, 0, 0], [0, 0, -1], [0, 1, 0], [100, 0, -100])).toBeCloseTo(0.5, 9);
  });
  it('follows the camera as it turns and ignores height', () => {
    // looking along +x: right = forward x up = (1,0,0) x (0,1,0) = (0,0,1): +z is to the right
    expect(panOf([10, 5, 10], [1, 0, 0], [0, 1, 0], [10, 5, 110])).toBeCloseTo(1, 9);
    expect(panOf([0, 0, 0], [0, 0, -1], [0, 1, 0], [100, 900, 0])).toBeCloseTo(1, 9);
  });
  it('is 0 for a source on the camera or straight overhead', () => {
    expect(panOf([1, 2, 3], [0, 0, -1], [0, 1, 0], [1, 2, 3])).toBe(0);
    expect(panOf([0, 0, 0], [0, 0, -1], [0, 1, 0], [0, 50, 0])).toBe(0);
  });
  it('turns a pan into equal-power channel gains', () => {
    const [cl, cr] = equalPowerGains(0);
    expect(cl).toBeCloseTo(Math.SQRT1_2, 12);
    expect(cr).toBeCloseTo(Math.SQRT1_2, 12);
    expect(equalPowerGains(1)[0]).toBeCloseTo(0, 12);
    expect(equalPowerGains(1)[1]).toBeCloseTo(1, 12);
    expect(equalPowerGains(-1)[0]).toBeCloseTo(1, 12);
    for (const p of [-1, -0.7, -0.2, 0, 0.3, 0.9, 1]) {
      const [l, r] = equalPowerGains(p);
      expect(l * l + r * r).toBeCloseTo(1, 12);
    }
    expect(equalPowerGains(0.5)[1]).toBeGreaterThan(equalPowerGains(0.5)[0]);
  });
});

// ---- sound mapping ------------------------------------------------------------------------------------------------

/** `p` omitted = a default spot 100 m ahead; `null` = a sound with no position. */
const sound = (name: string, rel: number, start: number, p?: Vec3 | null, gain = 1): SoundLog => ({
  name, p: p === undefined ? [0, 0, -100] : (p ?? undefined), gain, rel, session: start + rel,
});
const sidecar = (id: string, session: 'D' | 'M', start: number, sounds: SoundLog[], stride = 1): WindowSidecar => ({
  id, session, start, stride, sounds,
  camera: Array.from({ length: 400 / stride }, (_, i) => camera(i * stride)),
});
const durations = new Map<string, number>([['explosion_near', 3], ['charge_detonate', 2.48], ['collapse_rumble', 8], ['steel_groan', 4], ['crumble_small', 1.5], ['charge_place', 0.4]]);
const map = (ranges: Parameters<typeof mapSounds>[0], wins: WindowSidecar[]) => mapSounds(ranges, new Map(wins.map((w) => [w.id, w])), { durations });

describe('mapping logged sounds onto the cut', () => {
  const range = { segment: 'S5', windowId: 'S5', first: 30, end: 330, outFirst: 1740 };

  it('plays a sound inside a used range at the matching cut time, with gain and pan from its own frame', () => {
    const w = sidecar('S5', 'M', 150, [sound('charge_detonate', 136, 150, [100, 0, -50], 0.8)]);
    w.camera[136] = camera(136, [0, 0, 0], [0, 0, -1], [0, 1, 0]);
    const { placed, dropped } = map([range], [w]);
    expect(dropped).toEqual([]);
    expect(placed).toHaveLength(1);
    const p = placed[0];
    expect(p.name).toBe('charge_detonate');
    expect(p.time).toBeCloseTo((1740 + (136 - 30)) / 60, 12);
    expect(p.offset).toBe(0);
    expect(p.distance).toBeCloseTo(Math.hypot(100, 50), 9);
    expect(p.gain).toBeCloseTo(0.8 * (25 / Math.hypot(100, 50)), 9);
    expect(p.pan).toBeGreaterThan(0.4);
    expect(p.source).toMatchObject({ window: 'S5', rel: 136, session: 286, segment: 'S5', carried: false });
  });

  it('plays a sound whose log has no gain at the game default of 1 (the capture drops an undefined gain from its JSON)', () => {
    const entry = JSON.parse(JSON.stringify({ name: 'explosion_near', p: [0, 0, -25], gain: undefined, rel: 64, session: 214 })) as SoundLog;
    expect('gain' in entry).toBe(false);
    const { placed } = map([range], [sidecar('S5', 'M', 150, [entry])]);
    expect(placed).toHaveLength(1);
    expect(placed[0].logGain).toBe(1);
    expect(placed[0].gain).toBe(1);
    expect(Number.isFinite(placed[0].pan)).toBe(true);
  });

  it('keeps the first frame of a range and drops its end frame', () => {
    const w = sidecar('S5', 'M', 150, [sound('crumble_small', 30, 150), sound('crumble_small', 329, 150), sound('crumble_small', 330, 150)]);
    const { placed, dropped } = map([range], [w]);
    expect(placed.map((p) => p.source.rel)).toEqual([30, 329]);
    expect(dropped.map((d) => d.source.rel)).toEqual([330]);
  });

  it('drops a sound outside every used range and says why', () => {
    const w = sidecar('S5', 'M', 150, [sound('charge_place', 10, 150), sound('explosion_near', 340, 150)]);
    const { placed, dropped } = map([range], [w]);
    expect(placed).toEqual([]);
    expect(dropped).toHaveLength(2);
    expect(dropped[0].reason).toMatch(/outside the used source range/);
    expect(dropped[0]).toMatchObject({ name: 'charge_place', source: { window: 'S5', rel: 10 } });
  });

  it('carries a rumble that started up to 3 s before the in-point in, part-way through the file', () => {
    const r = { segment: 'S6a', windowId: 'S6a', first: 30, end: 330, outFirst: 2040 };
    // S5's rumble started at session frame 400; S6a's window opens at 516, so its in-point is session frame 546: 146 frames (2.43 s) later
    const s5 = sidecar('S5', 'M', 150, [sound('collapse_rumble', 250, 150, [-60, 0, 70])]);
    const s6a = sidecar('S6a', 'M', 516, [sound('steel_groan', 10, 516, [-60, 0, 70])]);
    const { placed } = map([r], [s5, s6a]);
    expect(placed).toHaveLength(2);
    const rumble = placed.find((p) => p.name === 'collapse_rumble')!;
    expect(rumble.time).toBeCloseTo(2040 / 60, 12); // at the in-point
    expect(rumble.offset).toBeCloseTo(146 / 60, 12);
    expect(rumble.source).toMatchObject({ window: 'S5', rel: 250, carried: true, segment: 'S6a' });
    const groan = placed.find((p) => p.name === 'steel_groan')!; // from S6a's own head handle: session 526, 20 frames before the in-point
    expect(groan.offset).toBeCloseTo(20 / 60, 12);
    expect(groan.time).toBeCloseTo(2040 / 60, 12);
    expect(groan.source.carried).toBe(true);
  });

  it('carries only rumble and groan, and only from within 3 s', () => {
    expect([...CARRY_NAMES].sort()).toEqual(['collapse_rumble', 'steel_groan']);
    expect(CARRY_SECONDS).toBe(3);
    const r = { segment: 'S6a', windowId: 'S6a', first: 30, end: 330, outFirst: 2040 };
    const s5 = sidecar('S5', 'M', 150, [
      sound('collapse_rumble', 180, 150), // 546 - 330 = 216 frames before: 3.6 s, too early
      sound('collapse_rumble', 215, 150), // 181 frames: 3.02 s, too early
      sound('collapse_rumble', 217, 150), // 179 frames: just inside
      sound('explosion_near', 300, 150), // not a carry sound
    ]);
    const s6a = sidecar('S6a', 'M', 516, []);
    const { placed, dropped } = map([r], [s5, s6a]);
    expect(placed.map((p) => p.source.rel)).toEqual([217]);
    expect(dropped.map((d) => d.source.rel).sort((a, b) => a - b)).toEqual([180, 215, 300]);
    expect(dropped.find((d) => d.source.rel === 215)!.reason).toMatch(/3 s/);
  });

  it('does not carry a sound from another session or one that had already ended', () => {
    const r = { segment: 'S4', windowId: 'S4', first: 30, end: 210, outFirst: 100 };
    const other = sidecar('S5', 'M', 0, [sound('collapse_rumble', 520, 0)]); // session M, not D
    const s4 = sidecar('S4', 'D', 500, []);
    expect(map([r], [other, s4]).placed).toEqual([]);

    const r2 = { segment: 'S9', windowId: 'S9', first: 30, end: 270, outFirst: 100 };
    const old = sidecar('S8', 'M', 0, [sound('steel_groan', 100, 0)]); // session frame 100, 530 frames before S9's in-point at 630: too early
    const nine = sidecar('S9', 'M', 600, [sound('steel_groan', 0, 600)]); // session frame 600, 30 frames before the in-point
    const res = mapSounds([r2], new Map([['S8', old], ['S9', nine]]), { durations: new Map([['steel_groan', 0.4]]) });
    expect(res.placed).toEqual([]); // the 0.4 s groan is over before the in-point
    expect(res.dropped.some((d) => /ended before/.test(d.reason))).toBe(true);
  });

  it('uses the camera at the in-point for a carried sound', () => {
    const r = { segment: 'S6a', windowId: 'S6a', first: 30, end: 330, outFirst: 2040 };
    const s6a = sidecar('S6a', 'M', 516, [sound('steel_groan', 10, 516, [100, 0, 0])]);
    s6a.camera[10] = camera(10, [0, 0, 0], [0, 0, 1]); // the camera at the sound's own frame faces the other way
    s6a.camera[30] = camera(30, [0, 0, 0], [0, 0, -1]);
    const { placed } = map([r], [s6a]);
    expect(placed[0].source.cameraRel).toBe(30);
    expect(placed[0].pan).toBeCloseTo(1, 9);
  });

  it('uses the nearest earlier saved camera frame in a preview (stride 2)', () => {
    const w = sidecar('S5', 'M', 150, [sound('charge_detonate', 137, 150, [100, 0, 0])], 2);
    const { placed } = map([range], [w]);
    expect(placed[0].source.cameraRel).toBe(136);
  });

  it('places a sound once per range that holds it, and treats a sound with no position as centred at full gain', () => {
    const twice = [{ ...range }, { segment: 'S5b', windowId: 'S5', first: 100, end: 160, outFirst: 3000 }];
    const w = sidecar('S5', 'M', 150, [sound('charge_place', 120, 150, null, 0.5)]);
    const { placed } = map(twice, [w]);
    expect(placed.map((p) => p.source.segment).sort()).toEqual(['S5', 'S5b']);
    expect(placed[0]).toMatchObject({ pan: 0, distance: 0 });
    expect(placed[0].gain).toBeCloseTo(0.5, 12);
  });

  it('drops a sound with no decoded file', () => {
    const w = sidecar('S5', 'M', 150, [sound('mystery', 100, 150)]);
    const { placed, dropped } = map([range], [w]);
    expect(placed).toEqual([]);
    expect(dropped[0].reason).toMatch(/no file/);
  });
});

// ---- voice cap ----------------------------------------------------------------------------------------------------

const voice = (n: number, time: number, gain: number, duration = 3): PlacedSound => ({
  name: `v${n}`, time, offset: 0, gain, logGain: gain, distance: 0, pan: 0, duration,
  source: { window: 'W', rel: n, session: n, segment: 'W', carried: false, cameraRel: 0 },
});

describe('voice cap', () => {
  it('is the game cap', () => {
    expect(VOICE_CAP).toBe(24);
  });
  it('keeps 24 of 25 simultaneous voices and drops the quietest', () => {
    const voices = Array.from({ length: 25 }, (_, i) => voice(i, 10, 0.1 + i * 0.01));
    const { kept, dropped } = applyVoiceCap(voices);
    expect(kept).toHaveLength(24);
    expect(dropped).toHaveLength(1);
    expect(dropped[0].name).toBe('v0');
    expect(dropped[0].reason).toMatch(/voice cap/);
    expect(kept.every((v) => v.stopAt === undefined)).toBe(true);
  });
  it('refuses a newcomer that is quieter than everything playing', () => {
    const voices = [...Array.from({ length: 24 }, (_, i) => voice(i, 10, 0.5)), voice(99, 11, 0.4)];
    const { kept, dropped } = applyVoiceCap(voices);
    expect(kept.map((v) => v.name)).not.toContain('v99');
    expect(dropped.map((d) => d.name)).toEqual(['v99']);
  });
  it('refuses a newcomer exactly as loud as the quietest, like the game pool', () => {
    const voices = [...Array.from({ length: 24 }, (_, i) => voice(i, 10, 0.5)), voice(99, 11, 0.5)];
    const { kept, dropped } = applyVoiceCap(voices);
    expect(kept.map((v) => v.name)).not.toContain('v99');
    expect(kept.every((v) => v.stopAt === undefined)).toBe(true);
    expect(dropped.map((d) => d.name)).toEqual(['v99']);
  });
  it('stops the quietest playing voice when a louder one arrives', () => {
    const voices = [...Array.from({ length: 24 }, (_, i) => voice(i, 10, 0.2 + i * 0.01)), voice(99, 11, 0.9)];
    const { kept, dropped } = applyVoiceCap(voices);
    expect(dropped).toEqual([]);
    const stopped = kept.filter((v) => v.stopAt !== undefined);
    expect(stopped).toHaveLength(1);
    expect(stopped[0].name).toBe('v0');
    expect(stopped[0].stopAt).toBe(11);
    expect(kept.map((v) => v.name)).toContain('v99');
  });
  it('counts only voices still playing', () => {
    const early = Array.from({ length: 24 }, (_, i) => voice(i, 10, 0.5, 1)); // over by t = 11
    const { kept, dropped } = applyVoiceCap([...early, voice(99, 12, 0.01)]);
    expect(dropped).toEqual([]);
    expect(kept).toHaveLength(25);
  });
  it('drops a voice outright when it is evicted at the instant it starts', () => {
    const voices = [...Array.from({ length: 24 }, (_, i) => voice(i, 10, 0.2 + i * 0.01)), voice(99, 10, 0.9)];
    const { kept, dropped } = applyVoiceCap(voices);
    expect(kept).toHaveLength(24);
    expect(dropped.map((d) => d.name)).toEqual(['v0']);
  });
});

// ---- summing ------------------------------------------------------------------------------------------------------

describe('summing in TypeScript', () => {
  const rate = 1000;
  const ones = new Float32Array(100).fill(1);
  const ramp = Float32Array.from({ length: 100 }, (_, i) => i / 100);
  it('places a sound at its sample with equal-power pan and gain', () => {
    const v = { ...voice(1, 0.5, 0.5), name: 'one', pan: 1 };
    const { left, right } = mixSfx([v], new Map([['one', ones]]), 1, rate);
    expect(left).toHaveLength(1000);
    expect(left[499]).toBe(0);
    expect(right[499]).toBe(0);
    expect(right[500]).toBeCloseTo(0.5, 6);
    expect(right[599]).toBeCloseTo(0.5, 6);
    expect(right[600]).toBe(0);
    expect(left[550]).toBeCloseTo(0, 6);
  });
  it('centres at -3 dB per channel', () => {
    const v = { ...voice(1, 0, 1), name: 'one', pan: 0 };
    const { left, right } = mixSfx([v], new Map([['one', ones]]), 1, rate);
    expect(left[10]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(right[10]).toBeCloseTo(Math.SQRT1_2, 6);
  });
  it('sums overlapping voices and starts a carried voice part-way through its file', () => {
    const a = { ...voice(1, 0, 1), name: 'ramp', pan: 0 };
    const b = { ...voice(2, 0.05, 1), name: 'ramp', pan: 0, offset: 0.04 };
    const { left } = mixSfx([a, b], new Map([['ramp', ramp]]), 1, rate);
    expect(left[10]).toBeCloseTo(0.1 * Math.SQRT1_2, 6);
    // a at sample 60 is file sample 60 (0.6); b starts at sample 50 on file sample 40, so at sample 60 it is on file sample 50 (0.5)
    expect(left[60]).toBeCloseTo((0.6 + 0.5) * Math.SQRT1_2, 6);
  });
  it('refuses a voice whose gain or pan is not a number, rather than writing NaN into the bus', () => {
    for (const bad of [{ gain: NaN }, { pan: NaN }, { time: Infinity }]) {
      const v = { ...voice(1, 0, 1), name: 'one', pan: 0, ...bad };
      expect(() => mixSfx([v], new Map([['one', ones]]), 1, rate)).toThrow(/non-finite/);
    }
  });
  it('cuts a stopped voice short with a short fade, and clips at the end of the film', () => {
    const v = { ...voice(1, 0, 1), name: 'one', pan: 0, stopAt: 0.05 };
    const { left } = mixSfx([v], new Map([['one', ones]]), 1, rate);
    expect(left[20]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(left[49]).toBeLessThan(0.2); // fading out by the stop
    expect(left[50]).toBe(0);
    const late = { ...voice(2, 0.95, 1), name: 'one', pan: 0 };
    expect(mixSfx([late], new Map([['one', ones]]), 1, rate).left).toHaveLength(1000);
  });
});

describe('WAV output', () => {
  it('writes a 32-bit float stereo WAV', () => {
    const buf = encodeWav(Float32Array.from([0.25, -0.5]), Float32Array.from([1, 0]), 48000);
    expect(buf.toString('ascii', 0, 4)).toBe('RIFF');
    expect(buf.toString('ascii', 8, 12)).toBe('WAVE');
    expect(buf.readUInt16LE(20)).toBe(3); // IEEE float
    expect(buf.readUInt16LE(22)).toBe(2);
    expect(buf.readUInt32LE(24)).toBe(48000);
    expect(buf.readUInt16LE(34)).toBe(32);
    expect(buf.readUInt32LE(40)).toBe(16); // 2 frames x 2 channels x 4 bytes
    expect(buf.readFloatLE(44)).toBe(0.25);
    expect(buf.readFloatLE(48)).toBe(1);
    expect(buf.readFloatLE(52)).toBe(-0.5);
    expect(buf.length).toBe(44 + 16);
  });
});

// ---- beds ---------------------------------------------------------------------------------------------------------

describe('beds', () => {
  const seg = (id: string, a: number, b: number) => ({ id, outFirst: Math.round(a * 60), outEnd: Math.round(b * 60) });
  const segs = [seg('S1', 0, 4), seg('S2', 4, 16), seg('S3a', 16, 18.5), seg('S3d', 23.5, 26), seg('S4', 26, 29), seg('S7c', 48.4, 50.6)];
  it('puts the ambience under 0 to S4 and the wind under S1 and S2 together and under S7c', () => {
    const r = bedRegions(segs);
    expect(r.ambience).toEqual([{ from: 0, to: 26 }]);
    expect(r.wind).toEqual([{ from: 0, to: 16 }, { from: 48.4, to: 50.6 }]);
  });
  it('fills a loop with crossfaded repeats', () => {
    const src = Float32Array.from({ length: 100 }, (_, i) => Math.sin(i / 7));
    const out = loopFill(src, 350, 20);
    expect(out).toHaveLength(350);
    expect(out[0]).toBe(src[0]);
    expect(out[50]).toBeCloseTo(src[50], 9);
    // second repeat starts 80 samples in (100 - 20 crossfade) and the seam has no jump bigger than the signal's own step
    for (let i = 70; i < 110; i++) expect(Math.abs(out[i + 1] - out[i])).toBeLessThan(0.4); // a hard loop would jump by about 1
    expect(out[200]).toBeCloseTo(src[200 - 160], 9); // third repeat, clear of the seams
  });
  it('fades a bed in and out at its edges and keeps it silent outside the region', () => {
    const rate = 1000;
    const loop = { left: new Float32Array(1000).fill(1), right: new Float32Array(1000).fill(1) };
    const { left } = renderBed(loop, [{ from: 1, to: 3 }], { gain: 0.5, fade: 0.5, totalSeconds: 4, rate, crossfade: 0 });
    expect(left[999]).toBe(0);
    expect(left[1000]).toBeCloseTo(0, 6);
    expect(left[1250]).toBeCloseTo(0.25, 2);
    expect(left[2000]).toBeCloseTo(0.5, 6);
    expect(left[2999]).toBeCloseTo(0, 2);
    expect(left[3000]).toBe(0);
    expect(left).toHaveLength(4000);
  });
});

// ---- measurement parsing -------------------------------------------------------------------------------------------

describe('loudness parsing', () => {
  it('reads the ebur128 summary with true peak', () => {
    const text = `
[Parsed_ebur128_0 @ 0x1] t: 77.9  TARGET:-23 LUFS    M: -13.9 S: -14.2     I: -14.0 LUFS       LRA:   6.1 LU  FTPK: -3.2  -3.1 dBFS  TPK: -1.8  -1.6 dBFS
[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -14.1 LUFS
    Threshold: -24.4 LUFS

  Loudness range:
    LRA:         6.3 LU
    Threshold: -34.5 LUFS
    LRA low:   -19.0 LUFS
    LRA high:  -12.7 LUFS

  True peak:
    Peak:       -1.6 dBFS
`;
    expect(parseEbur128(text)).toEqual({ integrated: -14.1, lra: 6.3, truePeak: -1.6 });
  });
  it('reads loudnorm print_format=json', () => {
    const text = `[Parsed_loudnorm_0 @ 0x2]\n{\n\t"input_i" : "-18.52",\n\t"input_tp" : "-3.10",\n\t"input_lra" : "7.20",\n\t"input_thresh" : "-29.00",\n\t"output_i" : "-14.5",\n\t"output_tp" : "-1.5",\n\t"output_lra" : "5.0",\n\t"output_thresh" : "-24.7",\n\t"normalization_type" : "dynamic",\n\t"target_offset" : "0.30"\n}\n`;
    expect(parseLoudnorm(text)).toMatchObject({ input_i: '-18.52', input_tp: '-3.10', input_lra: '7.20', input_thresh: '-29.00', target_offset: '0.30' });
  });
  it('throws on text that has neither', () => {
    expect(() => parseEbur128('nothing')).toThrow();
    expect(() => parseLoudnorm('nothing')).toThrow();
  });
});

// ---- the duck check -------------------------------------------------------------------------------------------------

describe('sorting the big impacts for the duck check', () => {
  const imp = (name: string, time: number, gain = 0.5): PlacedSound => ({ ...voice(Math.round(time * 10), time, gain), name });
  const times = (placed: PlacedSound[], film = 78) => duckCandidates(placed, film).qualifying.map((p) => p.time);

  it('qualifies every big impact that opens a cluster, in film order, and says why it skipped the rest', () => {
    const { qualifying, skipped } = duckCandidates([
      imp('charge_detonate', 31.3, 0.9),
      imp('explosion_near', 31.7, 0.8), // 0.4 s behind the first: inside the cluster it opens
      imp('explosion_far', 40, 0.3),
      imp('meteor_impact', 54, 0.6),
      imp('crumble_small', 60, 1), // not a big impact: not a candidate at all
      imp('explosion_near', 62, 0.5),
      imp('explosion_far', 75, 0.2),
      imp('charge_detonate', 0.2, 1),
      imp('explosion_near', 77.8, 1),
    ]);
    expect(qualifying.map((p) => p.time)).toEqual([31.3, 40, 54, 62, 75]); // film order, not loudest first, and not capped
    expect(skipped.map((s) => [s.sound.time, s.kind])).toEqual([[0.2, 'start'], [31.7, 'before'], [77.8, 'end']]);
    expect(skipped.find((s) => s.sound.time === 31.7)!.reason).toBe('charge_detonate 0.40 s before it, inside the cluster it opens (needs 1.25 s clear before)');
    expect(skipped.find((s) => s.sound.time === 0.2)!.reason).toMatch(/no room for a 0.5 s window before it/);
    expect(skipped.find((s) => s.sound.time === 77.8)!.reason).toMatch(/no room for a 0.5 s window after it/);
  });

  it('does not care what follows an impact, however close: a cluster opener qualifies, an impact inside the cluster does not', () => {
    expect(times([imp('explosion_near', 10), imp('explosion_near', 10.1)])).toEqual([10]);
    expect(times([imp('explosion_near', 10), imp('explosion_near', 10.4)])).toEqual([10]);
    expect(times([imp('explosion_near', 10), imp('explosion_near', 10.6)])).toEqual([10]);
    expect(times([imp('explosion_near', 10), imp('explosion_near', 10.2), imp('explosion_far', 10.3), imp('meteor_impact', 10.45)])).toEqual([10]);
  });

  it('keeps an impact more than 1.25 s behind another, and refuses one 1.25 s behind or closer', () => {
    expect(times([imp('explosion_near', 10), imp('explosion_near', 11.3)])).toEqual([10, 11.3]);
    expect(times([imp('explosion_near', 10), imp('explosion_near', 11.26)])).toEqual([10, 11.26]);
    expect(times([imp('explosion_near', 10), imp('explosion_near', 11.25)])).toEqual([10]); // 1.25 s is inside the margin
    expect(times([imp('explosion_near', 10), imp('explosion_near', 11.2)])).toEqual([10]);
  });

  it('makes a barrage one cluster for as long as its hits are under 1.25 s apart, and opens a new one after a gap', () => {
    const barrage = Array.from({ length: 20 }, (_, i) => imp('explosion_near', 20 + i * 0.2)); // 20 .. 23.8, every 0.2 s
    const slow = [30, 31, 32, 33, 34].map((t) => imp('explosion_far', t)); // 1 s apart: the last is 4 s after the opener but 1 s after the one before it
    const after = imp('charge_detonate', 36.3); // 2.3 s after the last hit of the slow chain
    const r = duckCandidates([...barrage, ...slow, after]);
    expect(r.qualifying.map((p) => p.time)).toEqual([20, 30, 36.3]);
    expect(r.skipped).toHaveLength(19 + 4);
    expect(r.skipped.every((s) => s.kind === 'before')).toBe(true);
  });

  it('counts two impacts at the same instant as one event: the first by name opens the cluster, the other is inside it', () => {
    const { qualifying, skipped } = duckCandidates([imp('meteor_impact', 54.2833), imp('explosion_far', 54.2833), imp('explosion_near', 54.2833)]);
    expect(qualifying.map((p) => p.name)).toEqual(['explosion_far']);
    expect(skipped.map((s) => s.sound.name)).toEqual(['explosion_near', 'meteor_impact']);
    expect(skipped.every((s) => s.kind === 'before')).toBe(true);
    expect(skipped[0].reason).toBe('explosion_far at the same instant');
    expect(skipped[1].reason).toBe('explosion_near at the same instant');
    expect(times([imp('charge_detonate', 20), imp('explosion_near', 20), imp('explosion_near', 21)])).toEqual([20]); // the next event is inside the cluster
  });

  it('still lets an impact skipped for the start or the end margin keep others out of its cluster', () => {
    expect(times([imp('explosion_near', 0.3), imp('explosion_near', 1.0)])).toEqual([]); // 0.3 is too near the start; 1.0 is inside its cluster
    expect(times([imp('explosion_near', 0.3), imp('explosion_near', 1.6)])).toEqual([1.6]);
    expect(times([imp('explosion_near', 77.2), imp('explosion_near', 77.8)])).toEqual([77.2]); // 77.8 is too near the end; 77.2 has room and its follower does not matter
  });

  it('keeps the margins at the start and end of the film, for either film length', () => {
    expect(times([imp('explosion_near', 0.49)])).toEqual([]);
    expect(times([imp('explosion_near', 0.5)])).toEqual([0.5]);
    expect(times([imp('explosion_near', 77.5)])).toEqual([77.5]);
    expect(times([imp('explosion_near', 77.6)])).toEqual([]);
    expect(times([imp('explosion_near', 94.5)], 95)).toEqual([94.5]);
    expect(times([imp('explosion_near', 94.6)], 95)).toEqual([]);
    expect(times([imp('explosion_near', 80)], 95)).toEqual([80]); // 78 s is not the film's end for v2
    const end = duckCandidates([imp('explosion_near', 94.6)], 95).skipped[0];
    expect(end.kind).toBe('end');
  });

  it('skips nothing and qualifies nothing when there is nothing big', () => {
    expect(duckCandidates([])).toEqual({ qualifying: [], skipped: [] });
    expect(duckCandidates([imp('crumble_small', 20)]).qualifying).toEqual([]);
  });
});

describe('the impacts that sound in an opener\'s measured window', () => {
  const imp = (name: string, time: number): PlacedSound => ({ ...voice(Math.round(time * 10), time, 0.5), name });

  it('counts the other big impacts from the opener up to 0.5 s after it, the same instant included', () => {
    const opener = imp('explosion_near', 10);
    const all = [opener, imp('explosion_far', 10), imp('meteor_impact', 10.2), imp('explosion_near', 10.5), imp('explosion_near', 10.51), imp('crumble_small', 10.1), imp('charge_detonate', 9.9)];
    expect(impactsInAfterWindow(all, opener)).toBe(3); // 10 (other), 10.2, 10.5; not 10.51, not a crumble, not 9.9 before it
    expect(impactsInAfterWindow([opener], opener)).toBe(0);
  });
});

describe('the duck check verdict', () => {
  it('passes when every qualifying impact ducked and at least two qualified', () => {
    expect(duckVerdict([true, true])).toEqual({ pass: true, reason: 'all 2 qualifying impacts ducked the music' });
    expect(duckVerdict([true, true, true, true]).pass).toBe(true);
  });
  it('fails on fewer than two qualifying impacts, with the count', () => {
    expect(duckVerdict([true])).toEqual({ pass: false, reason: 'only 1 impact qualified, and at least 2 are needed' });
    expect(duckVerdict([])).toEqual({ pass: false, reason: 'only 0 impacts qualified, and at least 2 are needed' });
  });
  it('fails on any impact that did not duck, however many did', () => {
    expect(duckVerdict([true, true, false])).toEqual({ pass: false, reason: '1 of the 3 qualifying impacts did not duck the music' });
    expect(duckVerdict([false, false]).pass).toBe(false);
    expect(duckVerdict([true, false]).pass).toBe(false);
  });
  it('takes the minimum as a parameter, two by default', () => {
    expect(duckVerdict([true], 1).pass).toBe(true);
    expect(duckVerdict([true, true], 3).pass).toBe(false);
  });
});

describe('reading one impact\'s duck', () => {
  const read = (before: number, after: number, controlBefore: number, controlAfter: number) => readDuck({ before, after, controlBefore, controlAfter });

  it('ducked: quieter after than before by at least 0.5 LU more than the control', () => {
    expect(DUCK_MIN_LU).toBe(0.5);
    expect(read(-20, -25, -20, -20)).toMatchObject({ ducked: true, dropLu: 5, controlDropLu: 0, dropBeyondControlLu: 5, baselineClean: true, baselineReductionLu: 0 });
    expect(read(-20, -20.5, -20, -20).ducked).toBe(true); // exactly 0.5 LU
    expect(read(-20, -20.4, -20, -20).ducked).toBe(false);
  });

  it('takes the control off the drop: a bed that falls by itself is not a duck, one that swells hides a smaller one', () => {
    expect(read(-20, -22, -20, -21.8).ducked).toBe(false); // the bed alone fell 1.8 of the 2 LU
    expect(read(-20, -23, -20, -21).ducked).toBe(true);
    expect(read(-16.7, -15.8, -13.3, -11.9).ducked).toBe(false); // the bed swelled 1.4 LU and the music still came up 0.9: not quieter after
  });

  it('has a clean baseline when the music is at most 1 LU below its un-ducked level before the impact', () => {
    expect(DUCK_BASELINE_MAX_LU).toBe(1);
    expect(read(-20, -25, -20, -20).baselineClean).toBe(true);
    expect(read(-20.5, -23.2, -20, -20).baselineClean).toBe(true);
    expect(read(-21, -26.8, -20, -20).baselineClean).toBe(true); // exactly 1 LU
    expect(read(-12.7, -15, -11.7, -11.7).baselineClean).toBe(true); // 1 LU up to float rounding
    expect(read(-21.1, -26.8, -20, -20).baselineClean).toBe(false);
    expect(read(-25, -26.6, -20, -20)).toMatchObject({ baselineClean: false, baselineReductionLu: 5 });
  });

  it('never calls a baseline clean when a window is silent or not a number', () => {
    expect(read(-Infinity, -25, -20, -20).baselineClean).toBe(false);
    expect(read(-20, -25, -Infinity, -20).baselineClean).toBe(false);
    expect(read(Number.NaN, -25, -20, -20).baselineClean).toBe(false);
    expect(read(-20, -Infinity, -20, -20).ducked).toBe(true); // a silent after window is a duck, but it can only count with a clean baseline
  });

  // the numbers the mixes measured (V1c): [before, after, control before, control after] for each cluster opener, in film order
  const clean = (rows: number[][]) => rows.map((r) => read(r[0], r[1], r[2], r[3])).filter((x) => x.baselineClean).map((x) => x.ducked);

  it("keeps v1's own verdict on its final edit: the openers on a ducked baseline are left out, the two it always had pass", () => {
    const v1 = [
      [-13.6, -18.3, -13.5, -13.4], // 32.3 charge_detonate
      [-18.7, -19.2, -15.1, -15.3], // 44.383: 3.6 LU down already (rubble), adds 0.3 LU
      [-12.6, -15.2, -11.7, -9.8], // 46.367
      [-16.7, -18.5, -12.9, -14.1], // 48.817: 3.8 LU down already
      [-16.7, -15.8, -13.3, -11.9], // 53.783: 3.4 LU down already (a cannon's tail)
    ];
    expect(v1.map((r) => read(r[0], r[1], r[2], r[3]).baselineClean)).toEqual([true, false, true, false, false]);
    expect(clean(v1)).toEqual([true, true]);
    expect(duckVerdict(clean(v1))).toEqual({ pass: true, reason: 'all 2 qualifying impacts ducked the music' });
  });

  it('passes the v2 blocking cut on three openers and leaves out the one that starts on a barrage\'s tail', () => {
    const v4 = [
      [-20, -25, -20, -20], // 38.067
      [-20.5, -23.2, -20, -20], // 52.65
      [-21, -26.8, -20, -20], // 63.767
      [-25, -26.6, -20, -20], // 67.5: 5 LU down from the barrage before it
    ];
    expect(clean(v4)).toEqual([true, true, true]);
    expect(duckVerdict(clean(v4)).pass).toBe(true);
  });

  it('still fails the check when a clean opener does not duck, and when fewer than two are clean', () => {
    expect(duckVerdict(clean([[-20, -25, -20, -20], [-20, -20.2, -20, -20]])).pass).toBe(false);
    expect(duckVerdict(clean([[-20, -25, -20, -20], [-25, -27, -20, -20]]))).toEqual({ pass: false, reason: 'only 1 impact qualified, and at least 2 are needed' });
  });
});
