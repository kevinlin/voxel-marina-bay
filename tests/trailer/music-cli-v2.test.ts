import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { V1_CUT, V2_CUT } from '../../trailer/cuts';
import { contextFor, parseArgs, resolveKey } from '../../trailer/music';
import { HIT_BOUNDARIES_S, TOTAL_MS, V2_HIT_BOUNDARIES_S, V2_SECTIONS, V2_TOTAL_MS } from '../../trailer/music-plan';
import { CAPS, V2_CAPS } from '../../trailer/music-spend';
import { checkScoreLength } from '../../trailer/score';

const ROOT = path.resolve(__dirname, '..', '..');
const rel = (p: string) => path.relative(ROOT, p);

describe('--cut on the music command', () => {
  it('defaults to v1 and takes v2 as --cut v2 or --cut=v2', () => {
    expect(parseArgs(['generate', 'A', 'B', 'C']).cut).toBe('v1');
    expect(parseArgs(['generate', 'A', 'B', 'C', '--cut', 'v2'])).toMatchObject({ command: 'generate', variants: ['A', 'B', 'C'], cut: 'v2' });
    expect(parseArgs(['analyze', 'A', '--cut=v2']).cut).toBe('v2');
    expect(parseArgs(['check', '--cut', 'v2']).cut).toBe('v2');
  });

  it('refuses a cut that is not v1 or v2, and a --cut with no value', () => {
    expect(() => parseArgs(['plan', 'A', '--cut', 'v3'])).toThrow(/cut/);
    expect(() => parseArgs(['plan', 'A', '--cut'])).toThrow(/cut/);
  });

  it('keeps the other arguments as they were', () => {
    expect(parseArgs(['generate', 'A', '--dry-run', '--reroll', '--cut', 'v2'])).toMatchObject({ dryRun: true, reroll: true, variants: ['A'] });
    expect(() => parseArgs(['generate'])).toThrow(/name the variants/);
    expect(() => parseArgs(['generate', 'D'])).toThrow(/unknown argument/);
  });
});

describe('what each cut writes, reads and spends', () => {
  it("v1: trailer/build/score/<variant>, T5's evidence and ledger, US$12, 80 s, 78 s film", () => {
    const c = contextFor('v1');
    expect(rel(c.scoreDir('A'))).toBe(path.join('trailer', 'build', 'score', 'A'));
    expect(rel(c.evidenceDir)).toBe(path.join('.handoff', 'evidence', 'T5'));
    expect(rel(c.ledger)).toBe(path.join('.handoff', 'evidence', 'T5', 'spend.jsonl'));
    expect(c.caps).toBe(CAPS);
    expect([c.totalMs, c.hitBoundariesS, c.film]).toEqual([TOTAL_MS, HIT_BOUNDARIES_S, V1_CUT]);
  });

  it('v2: trailer/build/score-v2/<variant>, V6 evidence and ledger, US$5, 97 s, 95 s film', () => {
    const c = contextFor('v2');
    expect(rel(c.scoreDir('B'))).toBe(path.join('trailer', 'build', 'score-v2', 'B'));
    expect(rel(c.evidenceDir)).toBe(path.join('.handoff', 'evidence', 'V6'));
    expect(rel(c.ledger)).toBe(path.join('.handoff', 'evidence', 'V6', 'spend.jsonl'));
    expect(c.caps).toBe(V2_CAPS);
    expect([c.totalMs, c.hitBoundariesS, c.film, c.sections]).toEqual([V2_TOTAL_MS, V2_HIT_BOUNDARIES_S, V2_CUT, V2_SECTIONS]);
  });

  it("v2 never writes into v1's score folder", () => {
    const v1 = contextFor('v1').scoreDir('A');
    for (const v of ['A', 'B', 'C'] as const) {
      const away = path.relative(path.dirname(v1), contextFor('v2').scoreDir(v));
      expect(away.startsWith('..')).toBe(true);
      expect(contextFor('v2').scoreDir(v).startsWith(`${path.dirname(v1)}${path.sep}`)).toBe(false);
    }
  });

  it("measures a v2 score against the 95 s film's 95-98 s, and a v1 score against 78-81 s", () => {
    expect(checkScoreLength(96.9, contextFor('v2').film).ok).toBe(true);
    expect(checkScoreLength(80, contextFor('v2').film).ok).toBe(false);
    expect(checkScoreLength(80, contextFor('v1').film).ok).toBe(true);
  });
});

describe('where the key comes from', () => {
  it('v2 reads ELEVENLABS_API_KEY from the environment and touches no .env file', () => {
    const readEnvLocal = vi.fn(() => 'ELEVENLABS_API_KEY=from-file');
    expect(resolveKey('v2', { ELEVENLABS_API_KEY: 'from-env' }, readEnvLocal)).toBe('from-env');
    expect(readEnvLocal).not.toHaveBeenCalled();
  });

  it('v2 without the variable stops, and still touches no .env file', () => {
    const readEnvLocal = vi.fn(() => 'ELEVENLABS_API_KEY=from-file');
    expect(() => resolveKey('v2', {}, readEnvLocal)).toThrow(/ELEVENLABS_API_KEY.*environment/);
    expect(() => resolveKey('v2', { ELEVENLABS_API_KEY: '' }, readEnvLocal)).toThrow(/ELEVENLABS_API_KEY/);
    expect(readEnvLocal).not.toHaveBeenCalled();
  });

  it("v1 keeps reading .env.local when the environment has no key", () => {
    expect(resolveKey('v1', {}, () => 'OTHER=1\nELEVENLABS_API_KEY=from-file\n')).toBe('from-file');
    expect(() => resolveKey('v1', {}, () => undefined)).toThrow(/\.env\.local/);
  });
});
