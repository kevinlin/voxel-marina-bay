import { describe, expect, it } from 'vitest';
import {
  BPM, HIT_BOUNDARIES_S, MIN_CHUNK_MS, MODEL_ID, REQUIRED_NEGATIVES, SECTIONS, TOTAL_MS, VARIANTS,
  buildPlan, checkPlan, outputFormatFor, requestBody, type VariantId,
} from '../../trailer/music-plan';

const ids = Object.keys(VARIANTS) as VariantId[];

describe('the composition plan', () => {
  it('has one chunk per section of the cut, named in brackets, in the spec order', () => {
    const plan = buildPlan('A');
    expect(plan.chunks.map((c) => c.text.split('\n')[0])).toEqual(
      ['[Flight]', '[Tour]', '[Hold]', '[Drop]', '[Mayhem]', '[Climax]', '[Outro]'],
    );
    expect(plan.chunks.map((c) => c.duration_ms)).toEqual([16000, 10000, 3000, 15000, 14000, 12000, 10000]);
  });

  it('sums to 80 000 ms and keeps every chunk at 3000 ms or longer', () => {
    for (const id of ids) {
      const { chunks } = buildPlan(id);
      expect(chunks.reduce((sum, c) => sum + c.duration_ms, 0)).toBe(TOTAL_MS);
      expect(TOTAL_MS).toBe(80_000);
      for (const c of chunks) expect(c.duration_ms).toBeGreaterThanOrEqual(MIN_CHUNK_MS);
    }
  });

  it('forbids vocals in every chunk of every variant', () => {
    for (const id of ids) {
      for (const c of buildPlan(id).chunks) {
        for (const word of ['vocals', 'singing', 'lyrics', 'choir']) expect(c.negative_styles).toContain(word);
      }
    }
    expect(REQUIRED_NEGATIVES).toEqual(['vocals', 'singing', 'lyrics', 'choir']);
  });

  it('writes only section names and {directions} into the chunk text, so nothing can be sung', () => {
    for (const id of ids) {
      for (const c of buildPlan(id).chunks) {
        const lines = c.text.split('\n');
        expect(lines[0]).toMatch(/^\[[A-Za-z ]{1,40}\]$/);
        for (const line of lines.slice(1)) expect(line).toMatch(/^\{[^{}]+\}$/);
      }
    }
  });

  it('states 120 BPM in the first chunk', () => {
    expect(BPM).toBe(120);
    for (const id of ids) expect(buildPlan(id).chunks[0].positive_styles).toContain('120 BPM');
  });

  it('puts every section boundary the beat map checks on the 120 BPM grid (a beat is 500 ms)', () => {
    const starts: number[] = [];
    let at = 0;
    for (const s of SECTIONS) {
      expect(s.ms % 500).toBe(0);
      at += s.ms;
      starts.push(at / 1000);
    }
    expect(starts).toEqual([16, 26, 29, 44, 58, 70, 80]);
    for (const b of HIT_BOUNDARIES_S) expect(starts).toContain(b);
    expect(HIT_BOUNDARIES_S).toEqual([26, 29, 44, 58, 70]);
  });
});

describe('the three variants', () => {
  it('differ in the first chunk only', () => {
    const [a, b, c] = ids.map((id) => buildPlan(id));
    expect(a.chunks[0].positive_styles).not.toEqual(b.chunks[0].positive_styles);
    expect(b.chunks[0].positive_styles).not.toEqual(c.chunks[0].positive_styles);
    expect(a.chunks[0].positive_styles).not.toEqual(c.chunks[0].positive_styles);
    expect(a.chunks.slice(1)).toEqual(b.chunks.slice(1));
    expect(b.chunks.slice(1)).toEqual(c.chunks.slice(1));
  });

  it('A is a hybrid trailer, B electronic, C percussive', () => {
    const first = (id: VariantId) => buildPlan(id).chunks[0].positive_styles.join(' | ');
    expect(first('A')).toMatch(/orchestral strings/);
    expect(first('A')).toMatch(/synth pads/);
    expect(first('A')).toMatch(/epic drums/);
    expect(first('A')).toMatch(/braams on the drop/);
    expect(first('B')).toMatch(/pulsing synth arps/);
    expect(first('B')).toMatch(/sub bass/);
    expect(first('B')).toMatch(/driving drums/);
    expect(first('C')).toMatch(/taiko/);
    expect(first('C')).toMatch(/big toms/);
    expect(first('C')).toMatch(/stomps/);
    expect(first('C')).toMatch(/minimal synth/);
  });

  it('carry a generic quality style and enough styles to set the direction', () => {
    for (const id of ids) {
      const styles = buildPlan(id).chunks[0].positive_styles;
      expect(styles).toContain('great production quality');
      expect(styles.length).toBeGreaterThanOrEqual(7);
    }
  });
});

describe('checkPlan', () => {
  it('accepts every built plan', () => {
    for (const id of ids) expect(checkPlan(buildPlan(id))).toEqual([]);
  });

  it('flags a chunk under 3000 ms', () => {
    const plan = buildPlan('A');
    plan.chunks[2].duration_ms = 2500;
    plan.chunks[3].duration_ms += 500;
    expect(checkPlan(plan).join('\n')).toMatch(/chunk 3.*3000/);
  });

  it('flags a total that is not 80 000 ms', () => {
    const plan = buildPlan('A');
    plan.chunks[0].duration_ms -= 1000;
    expect(checkPlan(plan).join('\n')).toMatch(/79000.*80000/);
  });

  it('flags a missing negative style', () => {
    const plan = buildPlan('B');
    plan.chunks[4].negative_styles = plan.chunks[4].negative_styles.filter((s) => s !== 'choir');
    expect(checkPlan(plan).join('\n')).toMatch(/chunk 5.*choir/);
  });

  it('flags a line of plain text, which the model would sing', () => {
    const plan = buildPlan('C');
    plan.chunks[1].text += '\nmake it epic';
    expect(checkPlan(plan).join('\n')).toMatch(/chunk 2.*plain text/);
  });

  it('flags a first chunk without the tempo', () => {
    const plan = buildPlan('A');
    plan.chunks[0].positive_styles = plan.chunks[0].positive_styles.filter((s) => s !== '120 BPM');
    expect(checkPlan(plan).join('\n')).toMatch(/120 BPM/);
  });
});

describe('the request', () => {
  it('uses the newest model and a composition plan, never a prompt', () => {
    expect(MODEL_ID).toBe('music_v2_5');
    const body = requestBody('A');
    expect(body.model_id).toBe('music_v2_5');
    expect(body.composition_plan.chunks).toHaveLength(7);
    expect(Object.keys(body).sort()).toEqual(['composition_plan', 'model_id']);
  });

  it('asks for the best format the plan may download: 128 kbps mp3 on Starter, 192 kbps from Pro', () => {
    expect(outputFormatFor('free')).toBe('mp3_44100_128');
    expect(outputFormatFor('starter')).toBe('mp3_44100_128');
    expect(outputFormatFor('creator')).toBe('mp3_44100_128');
    expect(outputFormatFor('pro')).toBe('mp3_44100_192');
    expect(outputFormatFor('scale')).toBe('mp3_44100_192');
  });
});
