import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error the script is plain .mjs without type declarations
import { DEFAULTS, loadPrompts, parseArgs, runGenAudio } from '../../scripts/gen-audio.mjs';

const REAL_PROMPTS = new URL('../../scripts/audio-prompts.json', import.meta.url);
const NEW_NAMES = ['satchel_throw', 'airstrike_whistle', 'cannon_fire', 'meteor_incoming', 'meteor_impact'];

interface Row { event: string; call: number; name: string; http_status?: number | null; result?: string; purpose?: string }
type Probe = (path: string, target: number) => { result: string; duration?: number; probeJson?: string };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A throwaway audio dir, ledger dir and prompt list. Nothing here touches the worktree or the network. */
function sandbox(names: string[] = ['alpha', 'beta', 'gamma']) {
  const dir = mkdtempSync(join(tmpdir(), 'gen-audio-'));
  dirs.push(dir);
  const audioDir = join(dir, 'audio');
  const evidence = join(dir, 'evidence');
  mkdirSync(audioDir);
  mkdirSync(evidence);
  const promptsPath = join(dir, 'prompts.json');
  writeFileSync(promptsPath, JSON.stringify(Object.fromEntries(names.map((n) => [n, { duration: 1, text: `sound of ${n}` }]))));
  const ledger = join(evidence, 'spend.jsonl');
  const lock = join(evidence, '.generation-lock');
  const rows = (): Row[] =>
    existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { dir, audioDir, evidence, promptsPath, ledger, lock, rows };
}

const accept: Probe = (_p, target) => ({ result: 'accepted', duration: target, probeJson: '{}' });

/** A caller that records which sound each request asked for and answers with `respond`. */
function fakeCaller(respond: (n: number) => Response = () => new Response(Buffer.from('fake-mp3'), { status: 200 })) {
  const asked: string[] = [];
  const caller = async (_url: string, init: { body: string }) => {
    asked.push(JSON.parse(init.body).text.replace(/^sound of (\w+).*$/, '$1'));
    return respond(asked.length);
  };
  return { caller, asked };
}

function run(sb: ReturnType<typeof sandbox>, args: string[], caller: unknown, probe: Probe = accept) {
  return runGenAudio({
    argv: ['--ledger', sb.ledger, ...args],
    caller,
    probe,
    apiKey: 'test-key',
    audioDir: sb.audioDir,
    promptsPath: sb.promptsPath,
    log: () => {},
  });
}

describe('gen-audio arguments', () => {
  it('keeps the plain-run defaults: T11 ledger, 30 calls, every prompt', () => {
    const a = parseArgs([]);
    expect(a.only).toBeNull();
    expect(a.maxCalls).toBe(30);
    expect(a.ledger).toBe(DEFAULTS.ledger);
    expect(DEFAULTS.ledger.replaceAll('\\', '/')).toMatch(/\.handoff\/evidence\/T11\/spend\.jsonl$/);
  });

  it('parses --only, --ledger and --max-calls and rejects bad values', () => {
    const a = parseArgs(['--only', 'a,b', '--ledger', 'x/y.jsonl', '--max-calls', '5']);
    expect(a.only).toEqual(['a', 'b']);
    expect(a.maxCalls).toBe(5);
    expect(a.ledger.replaceAll('\\', '/')).toMatch(/x\/y\.jsonl$/);
    expect(() => parseArgs(['--max-calls', '0'])).toThrow();
    expect(() => parseArgs(['--max-calls', 'abc'])).toThrow();
    expect(() => parseArgs(['--bogus'])).toThrow();
    expect(() => parseArgs(['--only'])).toThrow();
  });
});

describe('audio-prompts.json', () => {
  it('validates without a fixed count and includes the five new tool sounds', () => {
    const prompts = loadPrompts(REAL_PROMPTS) as [string, { duration: number; text: string }][];
    const names = prompts.map(([n]) => n);
    expect(prompts.length).toBeGreaterThanOrEqual(19);
    for (const n of NEW_NAMES) expect(names).toContain(n);
    for (const n of NEW_NAMES) {
      const p = prompts.find(([name]) => name === n)![1];
      expect(p.text.length).toBeGreaterThan(40);
      expect(p.duration).toBeGreaterThanOrEqual(0.5);
    }
  });

  it('accepts a list of any size', () => {
    const sb = sandbox(['solo']);
    expect(loadPrompts(sb.promptsPath)).toHaveLength(1);
  });
});

describe('runGenAudio with a fake caller', () => {
  it('--only generates just the named sounds', async () => {
    const sb = sandbox();
    const { caller, asked } = fakeCaller();
    await run(sb, ['--only', 'beta,gamma'], caller);
    expect(asked).toEqual(['beta', 'gamma']);
    expect(existsSync(join(sb.audioDir, 'beta.mp3'))).toBe(true);
    expect(existsSync(join(sb.audioDir, 'gamma.mp3'))).toBe(true);
    expect(existsSync(join(sb.audioDir, 'alpha.mp3'))).toBe(false);
  });

  it('rejects an --only name that is not in the prompt list, before any request', async () => {
    const sb = sandbox();
    const { caller, asked } = fakeCaller();
    await expect(run(sb, ['--only', 'alpha,nope'], caller)).rejects.toThrow(/nope/);
    expect(asked).toEqual([]);
    expect(sb.rows()).toEqual([]);
  });

  it('skips a file that already exists and never overwrites it', async () => {
    const sb = sandbox();
    writeFileSync(join(sb.audioDir, 'alpha.mp3'), 'original');
    const { caller, asked } = fakeCaller();
    await run(sb, [], caller);
    expect(asked).toEqual(['beta', 'gamma']);
    expect(readFileSync(join(sb.audioDir, 'alpha.mp3'), 'utf8')).toBe('original');
    // asking for it by name changes nothing either
    await run(sb, ['--only', 'alpha'], caller);
    expect(asked).toEqual(['beta', 'gamma']);
    expect(readFileSync(join(sb.audioDir, 'alpha.mp3'), 'utf8')).toBe('original');
  });

  it('stops before the request that would exceed --max-calls, retries included', async () => {
    const sb = sandbox();
    const { caller, asked } = fakeCaller();
    const rejectAll: Probe = () => ({ result: 'decode_failed' });
    await expect(run(sb, ['--only', 'alpha', '--max-calls', '2'], caller, rejectAll)).rejects.toThrow(/limit/i);
    expect(asked).toEqual(['alpha', 'alpha']); // first try plus one retry, no third request
    const rows = sb.rows();
    expect(rows.filter((r) => r.event === 'attempt')).toHaveLength(2);
    expect(rows[2].purpose ?? rows[2].event).toBeDefined();
    expect(existsSync(join(sb.audioDir, 'alpha.mp3'))).toBe(false);
    expect(existsSync(sb.lock)).toBe(false);
  });

  it('counts calls already in the ledger against --max-calls', async () => {
    const sb = sandbox();
    const { caller, asked } = fakeCaller();
    await run(sb, ['--only', 'alpha', '--max-calls', '2'], caller);
    await run(sb, ['--only', 'beta', '--max-calls', '2'], caller);
    await expect(run(sb, ['--only', 'gamma', '--max-calls', '2'], caller)).rejects.toThrow(/limit/i);
    expect(asked).toEqual(['alpha', 'beta']);
  });

  it('records the outcome of every attempt, accepted or not', async () => {
    const sb = sandbox();
    const { caller } = fakeCaller();
    let probes = 0;
    const flaky: Probe = (p, t) => (++probes === 1 ? { result: 'decode_failed' } : accept(p, t));
    await run(sb, ['--only', 'alpha'], caller, flaky);
    const rows = sb.rows();
    expect(rows.map((r) => [r.event, r.call, r.name])).toEqual([
      ['attempt', 1, 'alpha'], ['outcome', 1, 'alpha'],
      ['attempt', 2, 'alpha'], ['outcome', 2, 'alpha'],
    ]);
    expect(rows[1]).toMatchObject({ http_status: 200, result: 'decode_failed' });
    expect(rows[2]).toMatchObject({ purpose: 'retry_decode_failed' });
    expect(rows[3]).toMatchObject({ http_status: 200, result: 'accepted' });
  });

  it('records an HTTP error as an outcome and writes no file', async () => {
    const sb = sandbox();
    const { caller } = fakeCaller(() => new Response('{}', { status: 500 }));
    await expect(run(sb, ['--only', 'alpha'], caller)).rejects.toThrow(/500/);
    expect(sb.rows().map((r) => [r.event, r.http_status ?? null, r.result ?? null])).toEqual([
      ['attempt', null, null],
      ['outcome', 500, 'http_error'],
    ]);
    expect(existsSync(join(sb.audioDir, 'alpha.mp3'))).toBe(false);
    expect(existsSync(sb.lock)).toBe(false);
  });

  it('keeps the lock beside the ledger while running and removes it after', async () => {
    const sb = sandbox();
    let lockSeen = false;
    const { caller } = fakeCaller();
    await run(sb, ['--only', 'alpha'], async (u: string, i: { body: string }) => {
      lockSeen = existsSync(sb.lock);
      return caller(u, i);
    });
    expect(lockSeen).toBe(true);
    expect(existsSync(sb.lock)).toBe(false);
  });

  it('two concurrent runs sharing one ledger with one call left spend it exactly once', async () => {
    const sb = sandbox();
    // 2 calls already spent, cap 3: one call left
    writeFileSync(
      sb.ledger,
      [1, 2].flatMap((call) => [
        { event: 'attempt', service: 'elevenlabs', call, name: 'old', purpose: 'generate_missing_audio' },
        { event: 'outcome', service: 'elevenlabs', call, name: 'old', purpose: 'generate_missing_audio', http_status: 200, bytes_written: 1, result: 'accepted' },
      ]).map((r) => JSON.stringify(r)).join('\n') + '\n',
    );
    const { caller, asked } = fakeCaller();
    const slow = async (u: string, i: { body: string }) => {
      await new Promise((r) => setTimeout(r, 40)); // lets the other run reach the lock while this one is mid-request
      return caller(u, i);
    };
    const results = await Promise.allSettled([
      run(sb, ['--only', 'alpha', '--max-calls', '3'], slow),
      run(sb, ['--only', 'beta', '--max-calls', '3'], slow),
    ]);
    expect(asked).toHaveLength(1);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(failed.reason.message)).toMatch(/limit/i);
    expect(sb.rows().filter((r) => r.event === 'attempt')).toHaveLength(3);
    expect(existsSync(sb.lock)).toBe(false);
  });
});
