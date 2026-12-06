import { describe, expect, it } from 'vitest';
import { V2_CUT } from '../../trailer/cuts';
import {
  HIT_BOUNDARIES_S, MIN_CHUNK_MS, REQUIRED_NEGATIVES, SECTIONS, TOTAL_MS, V2_HIT_BOUNDARIES_S, V2_SECTIONS, V2_TOTAL_MS, VARIANTS,
  buildPlan, checkPlan, requestBody, type VariantId,
} from '../../trailer/music-plan';
import { checkScoreLength } from '../../trailer/score';

const ids = Object.keys(VARIANTS) as VariantId[];
const startsOf = (ms: number[]) => ms.reduce<number[]>((acc, m) => [...acc, acc[acc.length - 1] + m / 1000], [0]);

describe('the v2 composition plan (docs/specs/design_trailer-v2.md, "Audio")', () => {
  it('has the eight chunks of the v2 cut in order, named in brackets', () => {
    const plan = buildPlan('A', 'v2');
    expect(plan.chunks.map((c) => c.text.split('\n')[0])).toEqual(
      ['[Flight]', '[Tour]', '[Hold]', '[Drop]', '[Orbit]', '[Mayhem]', '[Climax]', '[Outro]'],
    );
  });

  it('times them Flight 0-16, Tour 16-32, Hold 32-35, Drop 35-52.5, Orbit 52.5-62.5, Mayhem 62.5-79, Climax 79-87, Outro 87-97', () => {
    const plan = buildPlan('B', 'v2');
    expect(plan.chunks.map((c) => c.duration_ms)).toEqual([16000, 16000, 3000, 17500, 10000, 16500, 8000, 10000]);
    expect(startsOf(plan.chunks.map((c) => c.duration_ms))).toEqual([0, 16, 32, 35, 52.5, 62.5, 79, 87, 97]);
  });

  it('sums to 97 000 ms for every variant, which the 95 s film takes (95-98 s), and keeps every chunk at 3000 ms or longer', () => {
    expect(V2_TOTAL_MS).toBe(97_000);
    expect(checkScoreLength(V2_TOTAL_MS / 1000, V2_CUT)).toEqual({ ok: true, trim: true });
    for (const id of ids) {
      const { chunks } = buildPlan(id, 'v2');
      expect(chunks.reduce((sum, c) => sum + c.duration_ms, 0)).toBe(97_000);
      for (const c of chunks) expect(c.duration_ms).toBeGreaterThanOrEqual(MIN_CHUNK_MS);
    }
    expect(V2_SECTIONS.reduce((sum, s) => sum + s.ms, 0)).toBe(V2_TOTAL_MS);
  });

  it('checks the hits at 32, 35, 52.5, 62.5, 79 and 87 s, each a chunk start on the 120 BPM grid', () => {
    expect(V2_HIT_BOUNDARIES_S).toEqual([32, 35, 52.5, 62.5, 79, 87]);
    const starts = startsOf(V2_SECTIONS.map((s) => s.ms));
    for (const b of V2_HIT_BOUNDARIES_S) expect(starts).toContain(b);
    for (const s of V2_SECTIONS) expect(s.ms % 500).toBe(0);
  });

  it('forbids vocals in every chunk of every variant', () => {
    for (const id of ids) {
      for (const c of buildPlan(id, 'v2').chunks) {
        for (const word of REQUIRED_NEGATIVES) expect(c.negative_styles).toContain(word);
      }
    }
  });

  it('writes only section names and {directions} into the chunk text, so nothing can be sung', () => {
    for (const id of ids) {
      for (const c of buildPlan(id, 'v2').chunks) {
        const lines = c.text.split('\n');
        expect(lines[0]).toMatch(/^\[[A-Za-z ]{1,40}\]$/);
        for (const line of lines.slice(1)) expect(line).toMatch(/^\{[^{}]+\}$/);
      }
    }
  });

  it('states 120 BPM in the first chunk', () => {
    for (const id of ids) expect(buildPlan(id, 'v2').chunks[0].positive_styles).toContain('120 BPM');
  });

  it("carries the design's briefs: the Tour quickens for the street run, the Orbit is a circling ostinato", () => {
    const text = (name: string) => {
      const chunk = buildPlan('A', 'v2').chunks.find((c) => c.text.startsWith(`[${name}]`))!;
      return [chunk.text, ...chunk.positive_styles].join(' | ');
    };
    expect(text('Tour')).toMatch(/quicken/);
    expect(text('Tour')).toMatch(/light percussion/);
    expect(text('Hold')).toMatch(/near silence/);
    expect(text('Drop')).toMatch(/sub hits/);
    expect(text('Orbit')).toMatch(/ostinato/);
    expect(text('Orbit')).toMatch(/circl/);
    expect(text('Mayhem')).toMatch(/aggressive synth bass/);
    expect(text('Climax')).toMatch(/held (final )?chord/);
    expect(text('Outro')).toMatch(/long (reverb )?tail/);
  });

  it('differs between variants in the first chunk only, with the same styles as v1', () => {
    const [a, b, c] = ids.map((id) => buildPlan(id, 'v2'));
    expect(a.chunks[0].positive_styles).not.toEqual(b.chunks[0].positive_styles);
    expect(b.chunks[0].positive_styles).not.toEqual(c.chunks[0].positive_styles);
    expect(a.chunks[0].positive_styles).not.toEqual(c.chunks[0].positive_styles);
    expect(a.chunks.slice(1)).toEqual(b.chunks.slice(1));
    expect(b.chunks.slice(1)).toEqual(c.chunks.slice(1));
    for (const id of ids) {
      for (const style of VARIANTS[id].styles) expect(buildPlan(id, 'v2').chunks[0].positive_styles).toContain(style);
    }
  });

  it('is sent as a composition plan on the newest model, never a prompt', () => {
    const body = requestBody('C', 'v2');
    expect(body.model_id).toBe('music_v2_5');
    expect(body.composition_plan.chunks).toHaveLength(8);
    expect(Object.keys(body).sort()).toEqual(['composition_plan', 'model_id']);
  });
});

describe('checkPlan for the v2 cut', () => {
  it('accepts every built v2 plan', () => {
    for (const id of ids) expect(checkPlan(buildPlan(id, 'v2'), 'v2')).toEqual([]);
  });

  it('flags a chunk under 3000 ms', () => {
    const plan = buildPlan('A', 'v2');
    plan.chunks[2].duration_ms = 2500;
    plan.chunks[3].duration_ms += 500;
    expect(checkPlan(plan, 'v2').join('\n')).toMatch(/chunk 3.*3000/);
  });

  it('flags a total that is not 97 000 ms', () => {
    const plan = buildPlan('A', 'v2');
    plan.chunks[0].duration_ms -= 1000;
    expect(checkPlan(plan, 'v2').join('\n')).toMatch(/96000.*97000/);
  });

  it('flags a missing negative style and a line of plain text', () => {
    const plan = buildPlan('B', 'v2');
    plan.chunks[4].negative_styles = plan.chunks[4].negative_styles.filter((s) => s !== 'choir');
    plan.chunks[1].text += '\nmake it epic';
    const problems = checkPlan(plan, 'v2').join('\n');
    expect(problems).toMatch(/chunk 5.*choir/);
    expect(problems).toMatch(/chunk 2.*plain text/);
  });

  it("does not take v1's plan as v2's, nor v2's as v1's", () => {
    expect(checkPlan(buildPlan('A', 'v1'), 'v2').join('\n')).toMatch(/80000.*97000/);
    expect(checkPlan(buildPlan('A', 'v2')).join('\n')).toMatch(/97000.*80000/);
  });
});

describe("v1's plan is unchanged by the v2 one", () => {
  it('stays the default and keeps its seven chunks, 80 s and hit boundaries', () => {
    expect(buildPlan('A')).toEqual(buildPlan('A', 'v1'));
    expect(requestBody('B')).toEqual(requestBody('B', 'v1'));
    expect(buildPlan('A').chunks.map((c) => c.duration_ms)).toEqual([16000, 10000, 3000, 15000, 14000, 12000, 10000]);
    expect(TOTAL_MS).toBe(80_000);
    expect(HIT_BOUNDARIES_S).toEqual([26, 29, 44, 58, 70]);
    expect(SECTIONS.map((s) => s.name)).toEqual(['Flight', 'Tour', 'Hold', 'Drop', 'Mayhem', 'Climax', 'Outro']);
    expect(checkPlan(buildPlan('C'))).toEqual([]);
  });
});
