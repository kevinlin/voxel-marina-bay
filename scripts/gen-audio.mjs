import { spawnSync } from 'node:child_process';
import {
  appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  rmdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidenceDir = join(root, '.handoff/evidence/T11');
const audioDir = join(root, 'public/audio');
const ledgerPath = join(evidenceDir, 'spend.jsonl');
const lockPath = join(evidenceDir, '.generation-lock');
const ffprobe = '/opt/homebrew/bin/ffprobe';
const endpoint = 'https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128';
const callLimit = 30;
const apiKey = process.env.ELEVENLABS_API_KEY;

function appendLedger(entry) {
  appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, { flush: true });
}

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
    const response = await fetch(endpoint, request);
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
    const probe = probeAudio(tempPath, duration);
    outcome.result = probe.result;
    outcome.duration_seconds = probe.duration;
    if (probe.result === 'accepted') {
      outcome.result = 'publish_failed';
      const probePath = join(evidenceDir, `ffprobe-${name}.json`);
      if (!existsSync(probePath)) writeFileSync(probePath, probe.probeJson, { flag: 'wx' });
      linkSync(tempPath, join(audioDir, `${name}.mp3`));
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

async function main() {
  const prompts = Object.entries(JSON.parse(readFileSync(new URL('audio-prompts.json', import.meta.url), 'utf8')));
  if (prompts.length !== 14 || prompts.some(([name, { text, duration, loop }]) =>
    !/^[a-z_]+$/.test(name) || typeof text !== 'string' || !text.trim() ||
    !Number.isFinite(duration) || duration < 0.5 || duration > 30 ||
    (loop !== undefined && typeof loop !== 'boolean')
  )) throw new Error('Invalid audio prompt list.');

  mkdirSync(evidenceDir, { recursive: true });
  mkdirSync(audioDir, { recursive: true });
  mkdirSync(lockPath);
  let tempDir;
  try {
    let calls = priorCalls();
    const missing = prompts.filter(([name]) => {
      if (!existsSync(join(audioDir, `${name}.mp3`))) return true;
      console.log(`Skipping ${name}: file exists.`);
      return false;
    });
    if (!missing.length) return;
    if (!apiKey) throw new Error('ELEVENLABS_API_KEY is missing.');
    if (spawnSync(ffprobe, ['-version'], { env: {}, timeout: 15_000 }).status !== 0) {
      throw new Error(`ffprobe is unavailable at ${ffprobe}.`);
    }
    tempDir = mkdtempSync(join(evidenceDir, '.audio-'));
    for (const [name, prompt] of missing) {
      let purpose = 'generate_missing_audio';
      while (true) {
        if (calls >= callLimit) throw new Error(`Call limit reached before accepting ${name}.`);
        calls += 1;
        console.log(`Call ${calls}/${callLimit}: ${name} (${purpose})`);
        const outcome = await generate(name, prompt, calls, purpose, tempDir);
        if (outcome.result === 'accepted') {
          console.log(`Accepted ${name}: ${outcome.duration_seconds.toFixed(3)} s.`);
          break;
        }
        purpose = `retry_${outcome.result}`;
        console.log(`Rejected ${name}: ${outcome.result}.`);
      }
    }
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true });
    rmdirSync(lockPath);
  }
}

main().catch((error) => {
  console.error(apiKey ? error.message.replaceAll(apiKey, '[redacted]') : error.message);
  process.exitCode = 1;
});
