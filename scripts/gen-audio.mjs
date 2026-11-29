import { spawnSync } from 'node:child_process';
import {
  appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  rmdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const ffprobe = '/opt/homebrew/bin/ffprobe';
const endpoint = 'https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128';

export const DEFAULTS = {
  ledger: join(root, '.handoff/evidence/T11/spend.jsonl'),
  maxCalls: 30,
  audioDir: join(root, 'public/audio'),
  prompts: new URL('audio-prompts.json', import.meta.url),
};

const LOCK_NAME = '.generation-lock';
const LOCK_WAIT_MS = 120_000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** `--only a,b`, `--ledger <path>`, `--max-calls <n>`. Anything else is an error: a typo must not spend money. */
export function parseArgs(argv, cwd = process.cwd()) {
  const args = { only: null, ledger: DEFAULTS.ledger, maxCalls: DEFAULTS.maxCalls };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value.`);
    if (flag === '--only') {
      args.only = value.split(',').map((name) => name.trim()).filter(Boolean);
      if (!args.only.length) throw new Error('--only needs at least one name.');
    } else if (flag === '--ledger') {
      args.ledger = resolve(cwd, value);
    } else if (flag === '--max-calls') {
      if (!/^\d+$/.test(value) || Number(value) < 1) throw new Error('--max-calls must be a positive integer.');
      args.maxCalls = Number(value);
    } else {
      throw new Error(`Unknown argument ${flag}.`);
    }
  }
  return args;
}

export function loadPrompts(path = DEFAULTS.prompts) {
  const prompts = Object.entries(JSON.parse(readFileSync(path, 'utf8')));
  if (!prompts.length || prompts.some(([name, { text, duration, loop } = {}]) =>
    !/^[a-z_]+$/.test(name) || typeof text !== 'string' || !text.trim() ||
    !Number.isFinite(duration) || duration < 0.5 || duration > 30 ||
    (loop !== undefined && typeof loop !== 'boolean')
  )) throw new Error('Invalid audio prompt list.');
  return prompts;
}

function probeAudio(path, target) {
  const result = spawnSync(ffprobe, [
    '-v', 'error', '-select_streams', 'a:0', '-count_frames',
    '-show_entries', 'stream=codec_name,nb_read_frames:format=duration',
    '-show_error', '-of', 'json', path,
  ], { encoding: 'utf8', env: {}, timeout: 15_000 });
  if (result.error) throw new Error('ffprobe could not complete.');
  if (result.status !== 0 || result.stderr) return { result: 'decode_failed' };

  const metadata = JSON.parse(result.stdout);
  const stream = metadata.streams?.[0];
  const duration = Number(metadata.format?.duration);
  if (stream?.codec_name !== 'mp3' || !(Number(stream.nb_read_frames) > 0)) {
    return { result: 'decode_failed' };
  }
  if (!Number.isFinite(duration) || duration < target * 0.5 || duration > target * 1.5) {
    return { result: 'duration_out_of_range', duration };
  }
  return { result: 'accepted', duration, probeJson: result.stdout };
}

/** The lock is a directory next to the ledger, so every run sharing a ledger shares it. A second run waits its turn. */
async function acquireLock(lockPath, waitMs) {
  const deadline = Date.now() + waitMs;
  while (true) {
    try {
      mkdirSync(lockPath);
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) {
        throw new Error(`Another run holds ${lockPath}. If none is running, delete that directory.`);
      }
      await sleep(25);
    }
  }
}

/**
 * Generates the missing sounds. `caller` is a fetch-compatible function (default: global fetch) and `probe` checks a
 * downloaded file (default: ffprobe), so a test can run the whole flow with fakes and no network.
 */
export async function runGenAudio({
  argv = [],
  caller = (...a) => fetch(...a),
  probe,
  apiKey = process.env.ELEVENLABS_API_KEY,
  audioDir = DEFAULTS.audioDir,
  promptsPath = DEFAULTS.prompts,
  cwd = process.cwd(),
  lockWaitMs = LOCK_WAIT_MS,
  log = console.log,
} = {}) {
  const { only, ledger: ledgerPath, maxCalls } = parseArgs(argv, cwd);
  const evidenceDir = dirname(ledgerPath);
  const lockPath = join(evidenceDir, LOCK_NAME);
  const audit = probe ?? probeAudio;

  const appendLedger = (entry) => appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, { flush: true });

  function priorCalls() {
    if (!existsSync(ledgerPath)) return 0;
    const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    let count = 0;
    for (let index = 0; index < rows.length; index += 2) {
      const [attempt, outcome] = rows.slice(index, index + 2);
      count += 1;
      if (attempt.event !== 'attempt' || attempt.call !== count ||
          outcome?.event !== 'outcome' || outcome.call !== count ||
          outcome.name !== attempt.name || !Number.isInteger(outcome.http_status)) {
        throw new Error(`Spend ledger has an unknown outcome or invalid record at call ${count}.`);
      }
    }
    return count;
  }

  async function generate(name, prompt, call, purpose, tempDir) {
    const { duration, text, loop = false } = prompt;
    const request = {
      method: 'POST',
      redirect: 'error',
      headers: { 'xi-api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        text: `${text} Natural sound effect only. No music or voices.`,
        duration_seconds: duration,
        prompt_influence: 0.45,
        loop,
        model_id: loop ? 'eleven_text_to_sound_v2' : 'eleven_text_to_sound_v3',
      }),
      signal: AbortSignal.timeout(90_000),
    };
    const entry = { service: 'elevenlabs', call, name, purpose };
    const outcome = { http_status: null, bytes_written: 0, result: 'unknown' };
    const tempPath = join(tempDir, `${call}.mp3`);

    appendLedger({ ...entry, event: 'attempt' });
    try {
      const response = await caller(endpoint, request);
      outcome.http_status = response.status;
      outcome.result = response.ok ? 'processing_failed' : 'http_error';
      for (const header of ['request-id', 'history-item-id', 'x-request-id']) {
        const id = response.headers.get(header);
        if (id && /^[\w-]{1,128}$/.test(id) && !id.includes(apiKey)) outcome[header] = id;
      }
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        const code = error?.detail?.status;
        if (typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) && !code.includes(apiKey)) {
          outcome.provider_error = code;
        }
        throw new Error(`HTTP ${response.status}${outcome.provider_error ? ` (${outcome.provider_error})` : ''}.`);
      }

      const audio = Buffer.from(await response.arrayBuffer());
      writeFileSync(tempPath, audio, { flag: 'wx' });
      outcome.bytes_written = audio.length;
      const verdict = audit(tempPath, duration);
      outcome.result = verdict.result;
      outcome.duration_seconds = verdict.duration;
      if (verdict.result === 'accepted') {
        outcome.result = 'publish_failed';
        const probePath = join(evidenceDir, `ffprobe-${name}.json`);
        if (!existsSync(probePath)) writeFileSync(probePath, verdict.probeJson, { flag: 'wx' });
        linkSync(tempPath, join(audioDir, `${name}.mp3`)); // fails if the file appeared meanwhile: never overwrites
        outcome.result = 'accepted';
      }
      return outcome;
    } catch (error) {
      if (outcome.http_status === null) throw new Error(`Call ${call} (${name}) has an unknown outcome.`);
      if (outcome.result === 'http_error') throw new Error(`${name}: ${error.message}`);
      throw new Error(`Call ${call} (${name}) returned HTTP ${outcome.http_status}, then failed during ${outcome.result}.`);
    } finally {
      appendLedger({ ...entry, event: 'outcome', ...outcome });
    }
  }

  const prompts = loadPrompts(promptsPath);
  if (only) {
    const unknown = only.filter((name) => !prompts.some(([known]) => known === name));
    if (unknown.length) throw new Error(`--only names not in the prompt list: ${unknown.join(', ')}.`);
  }
  const wanted = only ? prompts.filter(([name]) => only.includes(name)) : prompts;

  mkdirSync(evidenceDir, { recursive: true });
  mkdirSync(audioDir, { recursive: true });
  await acquireLock(lockPath, lockWaitMs);
  let tempDir;
  try {
    let calls = priorCalls();
    const missing = wanted.filter(([name]) => {
      if (!existsSync(join(audioDir, `${name}.mp3`))) return true;
      log(`Skipping ${name}: file exists.`);
      return false;
    });
    if (!missing.length) return;
    if (!apiKey) throw new Error('ELEVENLABS_API_KEY is missing.');
    if (!probe && spawnSync(ffprobe, ['-version'], { env: {}, timeout: 15_000 }).status !== 0) {
      throw new Error(`ffprobe is unavailable at ${ffprobe}.`);
    }
    tempDir = mkdtempSync(join(evidenceDir, '.audio-'));
    for (const [name, prompt] of missing) {
      let purpose = 'generate_missing_audio';
      while (true) {
        // Re-read under the lock before every request, retries included.
        calls = priorCalls();
        if (calls >= maxCalls) throw new Error(`Call limit ${maxCalls} reached before accepting ${name}.`);
        calls += 1;
        log(`Call ${calls}/${maxCalls}: ${name} (${purpose})`);
        const outcome = await generate(name, prompt, calls, purpose, tempDir);
        if (outcome.result === 'accepted') {
          log(`Accepted ${name}: ${outcome.duration_seconds.toFixed(3)} s.`);
          break;
        }
        purpose = `retry_${outcome.result}`;
        log(`Rejected ${name}: ${outcome.result}.`);
      }
    }
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true });
    rmdirSync(lockPath);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  runGenAudio({ argv: process.argv.slice(2) }).catch((error) => {
    console.error(apiKey ? error.message.replaceAll(apiKey, '[redacted]') : error.message);
    process.exitCode = 1;
  });
}
