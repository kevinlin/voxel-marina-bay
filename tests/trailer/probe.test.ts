import { describe, expect, it } from 'vitest';
import { describeProbe, fallOf, summariseProbe, type ProbeSample } from '../../trailer/probe';

// T1 stands at 193 m, G at frame 300, it starts to go 90 frames later and is down by frame 500
const series = (f: (frame: number) => number): ProbeSample[] =>
  Array.from({ length: 80 }, (_, i) => ({ frame: i * 10, top: f(i * 10), crown: 245, awake: 0 }));

describe('fallOf', () => {
  const samples = series((frame) => (frame <= 390 ? 193 : Math.max(0, 193 - (frame - 390) * 1.5)));

  it('finds when the value first drops, measured from the detonation', () => {
    const fall = fallOf(samples, (s) => s.top, 300);
    expect(fall.before).toBe(193);
    expect(fall.moveFrame).toBe(400);
    expect(fall.moveAfter).toBe(100);
    expect(fall.tipFrame).toBe(400); // 193 - 15 = 178: first sample 2 m down (390 is still 193; 400 is 15 m down)
    expect(fall.tipAfter).toBe(100);
    expect(fall.drop20Frame).toBe(410); // 30 m down
    expect(fall.drop20After).toBe(110);
    expect(fall.drop50Frame).toBe(430);
    expect(fall.lowest).toBe(0);
  });

  it('reads "before" from the last sample at or before the detonation, so an earlier fall does not count', () => {
    const early = series((frame) => (frame < 100 ? 193 : 150)); // 43 m already lost before G
    const fall = fallOf(early, (s) => s.top, 300);
    expect(fall.before).toBe(150);
    expect(fall.tipFrame).toBeUndefined();
  });

  it('sees a top that rises before it falls as movement, not as a tip', () => {
    const rises = series((frame) => (frame <= 350 ? 193 : frame <= 500 ? 193 + (frame - 350) * 0.1 : 193 - (frame - 500)));
    const fall = fallOf(rises, (s) => s.top, 300);
    expect(fall.moveAfter).toBe(60); // 350 -> 360 is 1 m up
    expect(fall.tipAfter).toBeGreaterThan(200);
  });

  it('reports nothing for a tower that never falls', () => {
    const fall = fallOf(series(() => 193), (s) => s.top, 300);
    expect(fall.tipFrame).toBeUndefined();
    expect(fall.drop20Frame).toBeUndefined();
    expect(fall.lowest).toBe(193);
  });

  it('can tell a 1.9 m sag from a tip', () => {
    const sag = series((frame) => (frame > 300 ? 191.1 : 193));
    expect(fallOf(sag, (s) => s.top, 300).tipFrame).toBeUndefined();
    expect(fallOf(sag, (s) => s.top, 300, 1).tipFrame).toBe(310);
  });
});

describe('summariseProbe', () => {
  const samples: ProbeSample[] = series((frame) => (frame <= 390 ? 193 : 100)).map((s) => ({ ...s, crown: s.frame < 600 ? 245 : 120, awake: s.frame < 700 ? 5 : 0 }));

  it('measures both towers and the settle', () => {
    const s = summariseProbe(samples, { t1Detonate: 300, ir2Detonate: 500, settleFrame: 700 });
    expect(s.t1.tipAfter).toBe(100);
    expect(s.ir2Crown.tipAfter).toBe(100);
    expect(s.ir2Crown.drop50After).toBe(100);
    expect(s.settleAfterIr2).toBe(200);
  });

  it('says so when the debris never settled', () => {
    const s = summariseProbe(samples, { t1Detonate: 300, ir2Detonate: 500 });
    expect(s.settleFrame).toBeUndefined();
    expect(s.settleAfterIr2).toBeUndefined();
    expect(describeProbe(s, { t1Detonate: 300, ir2Detonate: 500 }).join('\n')).toMatch(/settled \(awake = 0\): never/);
  });

  it('prints the numbers a person needs to set the window starts', () => {
    const events = { t1Detonate: 300, ir2Detonate: 500, settleFrame: 700 };
    const text = describeProbe(summariseProbe(samples, events), events).join('\n');
    expect(text).toMatch(/G at frame 300/);
    expect(text).toMatch(/100 frames, 1\.7 s after the detonation/);
    expect(text).toMatch(/settled .* frame 700 \(200 frames/);
  });
});
