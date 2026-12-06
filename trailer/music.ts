// The trailer score (docs/specs/design_marketing-trailer.md, "Audio" -> "Score"; handoff T5).
//
//   npm run trailer:music -- check                          free: plan tier and credits -> <evidence>/subscription.json
//   npm run trailer:music -- plan A B C                     free: writes plan.json per variant
//   npm run trailer:music -- generate A B C [--dry-run]     PAID: one POST /v1/music per variant, guarded and logged
//   npm run trailer:music -- analyze A B C                  free: ffprobe, beats, hits and spectrogram of an existing score
//
// Every command takes `--cut v1|v2` (default v1). v1 is the 78 s film: plan of 80 s, files in trailer/build/score/, evidence and
// ledger in .handoff/evidence/T5/, US$12. v2 is the 95 s film (design_trailer-v2.md): plan of 97 s, files in
// trailer/build/score-v2/, evidence and ledger in .handoff/evidence/V6/, US$5.
//
// `generate` spends money, so it needs the variants named, refuses one that already has a ledger entry (a re-roll is the
// driver's call: --reroll), and writes the ledger line before the call and the outcome after it. The only secret it reads is
// the ELEVENLABS_API_KEY: from the environment, and for v1 also from the .env.local line when the environment has none (v2
// never opens a .env file). The only place it sends the key is https://api.elevenlabs.io.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { ANALYSIS, analyzeBeats, bpmWithin, fitGrid, type Analysis } from './beats';
import { durationOf, ffmpeg, ffprobeJson } from './media';
import { V1_CUT, V2_CUT } from './cuts';
import {
  BPM, MODEL_ID, PLANS, VARIANTS, buildPlan, checkPlan, outputFormatFor, requestBody, type CutId, type PlanSpec, type VariantId,
} from './music-plan';
import {
  CAPS, V2_CAPS, checkSpend, musicApiAllowed, parseEnvKey, parseLedger, postLine, preLine, usdPerCredit, worstCaseUsd, type Caps,
} from './music-spend';
import { checkScoreLength, type FilmLength } from './score';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://api.elevenlabs.io';

/** What one cut writes, reads and may spend. */
export interface Context extends PlanSpec {
  cut: CutId;
  /** The cut list whose film length the score is checked against. */
  film: FilmLength;
  caps: Caps;
  scoreDir: (v: VariantId) => string;
  evidenceDir: string;
  ledger: string;
}

export function contextFor(cut: CutId): Context {
  const v2 = cut === 'v2';
  const evidenceDir = path.join(ROOT, '.handoff', 'evidence', v2 ? 'V6' : 'T5');
  return {
    ...PLANS[cut],
    cut,
    film: v2 ? V2_CUT : V1_CUT,
    caps: v2 ? V2_CAPS : CAPS,
    scoreDir: (v) => path.join(ROOT, 'trailer', 'build', v2 ? 'score-v2' : 'score', v),
    evidenceDir,
    ledger: path.join(evidenceDir, 'spend.jsonl'),
  };
}
/** Spec: "BPM within 2% of 120". */
const BPM_TOLERANCE = 0.02;

const t0 = Date.now();
const log = (msg: string) => console.log(`[music +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

// ---- the key and the API ---------------------------------------------------------------------------------------------

/**
 * The ElevenLabs key: the environment variable first. Without it, v1 falls back to the .env.local line (`readEnvLocal` returns
 * that file's text, or undefined when there is none); v2 stops, and `readEnvLocal` is never called, so no .env file is opened.
 */
export function resolveKey(cut: CutId, env: Record<string, string | undefined>, readEnvLocal: () => string | undefined): string {
  const fromEnv = env.ELEVENLABS_API_KEY;
  if (fromEnv) return fromEnv;
  if (cut === 'v2') throw new Error('ELEVENLABS_API_KEY is not set in the environment, and the v2 row reads no .env file: stop and report');
  const text = readEnvLocal();
  if (text === undefined) throw new Error('.env.local is missing');
  const fromFile = parseEnvKey(text, 'ELEVENLABS_API_KEY');
  if (!fromFile) throw new Error('.env.local has no ELEVENLABS_API_KEY line');
  return fromFile;
}

let apiKey: string | undefined;
let keyCut: CutId = 'v1';
function key(): string {
  if (apiKey) return apiKey;
  const file = path.join(ROOT, '.env.local');
  apiKey = resolveKey(keyCut, process.env, () => (existsSync(file) ? readFileSync(file, 'utf8') : undefined));
  return apiKey;
}
/** Anything printed goes through here, so the key cannot reach a log even inside an error message. */
const scrub = (text: string) => (apiKey ? text.split(apiKey).join('***') : text);

function request(pathAndQuery: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(pathAndQuery, ORIGIN);
  if (url.origin !== ORIGIN) throw new Error(`refusing to send the key to ${url.origin}`);
  return fetch(url, { ...init, redirect: 'error', headers: { ...init.headers, 'xi-api-key': key() } });
}

interface Subscription {
  tier: string; character_count: number; character_limit: number; status?: string;
  next_character_count_reset_unix?: number; pending_change?: unknown; billing_period?: string;
}

async function subscription(): Promise<Subscription> {
  const res = await request('/v1/user/subscription', { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`GET /v1/user/subscription answered ${res.status}`);
  return (await res.json()) as Subscription;
}

// ---- free checks -----------------------------------------------------------------------------------------------------

async function check(ctx: Context): Promise<Subscription> {
  const sub = await subscription();
  const record = {
    fetchedAt: new Date().toISOString(),
    endpoint: 'GET /v1/user/subscription',
    tier: sub.tier,
    status: sub.status,
    billingPeriod: sub.billing_period,
    creditsUsed: sub.character_count,
    creditsLimit: sub.character_limit,
    creditsRemaining: sub.character_limit - sub.character_count,
    nextResetUnix: sub.next_character_count_reset_unix,
    nextResetIso: sub.next_character_count_reset_unix ? new Date(sub.next_character_count_reset_unix * 1000).toISOString() : undefined,
    pendingChange: sub.pending_change,
    musicApiAllowed: musicApiAllowed(sub.tier),
    usdPerCredit: usdPerCredit(sub.tier),
  };
  mkdirSync(ctx.evidenceDir, { recursive: true });
  writeFileSync(path.join(ctx.evidenceDir, 'subscription.json'), `${JSON.stringify(record, null, 2)}\n`);
  log(`plan "${sub.tier}" (${sub.status}); ${record.creditsUsed}/${record.creditsLimit} credits used; Music API ${record.musicApiAllowed ? 'allowed' : 'NOT allowed'}`);
  if (!record.musicApiAllowed) throw new Error(`the "${sub.tier}" plan cannot use the Music API: stop and report`);
  return sub;
}

// ---- measuring a score -----------------------------------------------------------------------------------------------

const scoreFile = (ctx: Context, v: VariantId): string | undefined => {
  const dir = ctx.scoreDir(v);
  return existsSync(dir) ? readdirSync(dir).filter((f) => /^score\.(mp3|wav)$/.test(f)).map((f) => path.join(dir, f))[0] : undefined;
};

async function spectrogram(ctx: Context, file: string, out: string, analysis: Analysis) {
  const W = 1920, H = 720;
  const raw = `${out}.raw.png`;
  await ffmpeg(['-i', file, '-lavfi', `showspectrumpic=s=${W}x${H}:legend=0:mode=combined:fscale=log:scale=cbrt:color=magma`, '-frames:v', '1', raw]);
  const x = (t: number) => ((t / analysis.durationS) * W).toFixed(1);
  let at = 0;
  // Labels alternate between two rows: Hold is only 3 s wide.
  const sections = ctx.sections.map((s, i) => {
    const start = at;
    at += s.ms / 1000;
    return `<line x1="${x(start)}" y1="0" x2="${x(start)}" y2="${H}" stroke="#fff" stroke-opacity="0.85" stroke-dasharray="6 6"/>`
      + `<text x="${+x(start) + 6}" y="${26 + (i % 2) * 26}" font-size="22">${s.name} ${start}s</text>`;
  });
  const hits = analysis.hits.map((t) => `<line x1="${x(t)}" y1="0" x2="${x(t)}" y2="${H}" stroke="#00e5ff" stroke-width="3"/><text x="${+x(t) + 4}" y="${H - 40}" font-size="18" fill="#00e5ff">${t.toFixed(2)}</text>`);
  const beats = analysis.beats.map((t) => `<line x1="${x(t)}" y1="${H - 16}" x2="${x(t)}" y2="${H}" stroke="#ffd54a" stroke-width="1"/>`);
  const ticks = Array.from({ length: Math.floor(analysis.durationS / 10) + 1 }, (_, i) => `<text x="${+x(i * 10) + 3}" y="${H - 20}" font-size="18" fill="#ffd54a">${i * 10}s</text>`);
  const note = `<text x="10" y="${H - 64}" font-size="18">dashed: section start | cyan: hit | yellow: beat (${analysis.bpm} BPM)</text>`;
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg" font-family="Helvetica, Arial, sans-serif" fill="#fff">${[...sections, ...beats, ...hits, ...ticks, note].join('')}</svg>`;
  await sharp(raw).composite([{ input: Buffer.from(svg) }]).png().toFile(out);
  rmSync(raw);
}

export interface Measured {
  variant: VariantId; file: string; durationS: number; decodedS: number; delivered: boolean; lengthProblem?: string;
  bpm: number; bpmOk: boolean; offset: number; hits: number[]; beats: number;
}

/** ffprobe, beats, hits and spectrogram for a variant's score, written next to it. Free. */
async function analyze(ctx: Context, v: VariantId): Promise<Measured> {
  const file = scoreFile(ctx, v);
  if (!file) throw new Error(`variant ${v} has no score file in ${path.relative(ROOT, ctx.scoreDir(v))}`);
  const dir = ctx.scoreDir(v);

  const probe = await ffprobeJson(file, '-show_format', '-show_streams');
  writeFileSync(path.join(dir, 'ffprobe.json'), `${JSON.stringify(probe, null, 2)}\n`);
  const durationS = await durationOf(file);
  const verdict = checkScoreLength(durationS, ctx.film);

  const pcm = path.join(dir, 'analysis.f32');
  await ffmpeg(['-i', file, '-vn', '-ac', '1', '-ar', String(ANALYSIS.sampleRate), '-f', 'f32le', pcm]);
  const bytes = readFileSync(pcm);
  rmSync(pcm);
  const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const result = analyzeBeats(samples, ANALYSIS.sampleRate, { boundaries: ctx.hitBoundariesS });

  writeFileSync(path.join(dir, 'beats.json'), `${JSON.stringify({ beats: result.beats, hits: result.hits, bpm: result.bpm, offset: result.offset })}\n`);
  const starts = ctx.sections.reduce<number[]>((acc, s) => [...acc, acc[acc.length - 1] + s.ms / 1000], [0]);
  const nearestBeat = (t: number) => result.beats.reduce((best, b) => (Math.abs(b - t) < Math.abs(best - t) ? b : best));
  writeFileSync(path.join(dir, 'analysis.json'), `${JSON.stringify({
    tempoEstimate: result.tempoEstimate, tempoCandidates: result.tempoCandidates, bpm: result.bpm, targetBpm: BPM, bpmWithin2Percent: bpmWithin(result.bpm, BPM, BPM_TOLERANCE),
    decodedDurationS: result.durationS, ffprobeDurationS: durationS, hitDetails: result.hitDetails,
    sectionStartsOffBeatMs: Object.fromEntries(starts.slice(1, -1).map((s) => [`${s}s`, Math.round((nearestBeat(s) - s) * 1000)])),
    gridFit: fitGrid(result.beats),
  }, null, 2)}\n`);
  await spectrogram(ctx, file, path.join(dir, 'spectrogram.png'), result);

  const out: Measured = {
    variant: v, file, durationS, decodedS: result.durationS, delivered: verdict.ok, lengthProblem: verdict.ok ? undefined : verdict.reason,
    bpm: result.bpm, bpmOk: bpmWithin(result.bpm, BPM, BPM_TOLERANCE), offset: result.offset, hits: result.hits, beats: result.beats.length,
  };
  log(`${v}: ${durationS.toFixed(2)} s ${verdict.ok ? 'ok' : `NOT DELIVERED (${verdict.reason})`}; ${result.bpm} BPM (estimate ${result.tempoEstimate}) ${out.bpmOk ? 'within' : 'OUTSIDE'} 2% of ${BPM}; offset ${result.offset} s; ${result.beats.length} beats; hits ${result.hits.join(', ')}`);
  return out;
}

/** Copies what the driver reads into the evidence folder. */
function copyEvidence(ctx: Context, v: VariantId) {
  mkdirSync(ctx.evidenceDir, { recursive: true });
  for (const [name, as] of [['beats.json', 'beats.json'], ['ffprobe.json', 'ffprobe.json'], ['plan.json', 'plan.json'], ['spectrogram.png', 'spectrogram.png']]) {
    const from = path.join(ctx.scoreDir(v), name);
    if (existsSync(from)) copyFileSync(from, path.join(ctx.evidenceDir, `${v}-${as}`));
  }
}

// ---- the paid call ---------------------------------------------------------------------------------------------------

const readLedger = (ctx: Context) => parseLedger(existsSync(ctx.ledger) ? readFileSync(ctx.ledger, 'utf8') : '');
const append = (ctx: Context, line: object) => appendFileSync(ctx.ledger, `${JSON.stringify(line)}\n`, { flush: true });

/**
 * The subscription's credit count lags a generation by minutes (the first round read the same count 15 s later), so this only
 * catches a quick update. The ledger line is what the endpoint said then; usedUsd floors a successful call at the nominal rate,
 * and the settled count is read later by hand.
 */
async function creditsAfter(before: number): Promise<number | null> {
  let last: number | null = null;
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, i ? 3000 : 1500));
    try { last = (await subscription()).character_count; } catch { last = null; }
    if (last !== null && last !== before) return last;
  }
  return last;
}

async function generate(ctx: Context, v: VariantId, o: { dryRun: boolean; reroll: boolean }): Promise<Measured | null> {
  if (!existsSync(path.join(ctx.evidenceDir, 'terms.md'))) throw new Error(`${path.relative(ROOT, ctx.evidenceDir)}/terms.md is missing: record the music terms before any spend`);
  const problems = checkPlan(buildPlan(v, ctx.cut), ctx.cut);
  if (problems.length) throw new Error(`plan ${v} is invalid:\n  ${problems.join('\n  ')}`);

  const sub = await subscription();
  if (!musicApiAllowed(sub.tier)) throw new Error(`the "${sub.tier}" plan cannot use the Music API: stop and report`);
  const rate = usdPerCredit(sub.tier)!;
  const worst = worstCaseUsd(ctx.totalMs, sub.tier);
  const format = outputFormatFor(sub.tier);
  const calls = readLedger(ctx);
  if (!o.reroll && calls.some((c) => c.pre.variant === v)) throw new Error(`variant ${v} already has a ledger entry; a re-roll needs the driver (--reroll)`);
  const verdict = checkSpend(calls, worst, ctx.caps);
  if (!verdict.ok) throw new Error(`refusing to spend: ${verdict.reason}`);

  const dir = ctx.scoreDir(v);
  mkdirSync(dir, { recursive: true });
  const body = requestBody(v, ctx.cut);
  writeFileSync(path.join(dir, 'plan.json'), `${JSON.stringify(body, null, 2)}\n`);
  log(`${v} (${VARIANTS[v].label}): ${MODEL_ID}, ${format}, worst case US$${worst.toFixed(2)}, used so far US$${verdict.used.toFixed(2)}${o.dryRun ? ' [dry run, no call]' : ''}`);
  if (o.dryRun) return null;

  if (o.reroll && scoreFile(ctx, v)) {
    const prev = path.join(dir, `prev-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    mkdirSync(prev);
    for (const f of readdirSync(dir)) if (!f.startsWith('prev-') && f !== 'plan.json') renameSync(path.join(dir, f), path.join(prev, f));
  }

  const ext = format.startsWith('mp3') ? 'mp3' : 'wav';
  const purpose = `score variant ${v} (${VARIANTS[v].label}), ${ctx.cut}, ${ctx.totalMs / 1000} s, ${MODEL_ID}, ${format}`;
  append(ctx, preLine({ ts: new Date().toISOString(), purpose, variant: v, worstCaseUsd: worst }));

  let outcome = 'network_error', requestId: string | null = null, durationS: number | null = null, saved: string | undefined;
  try {
    const res = await request(`/v1/music?output_format=${format}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(900_000),
    });
    requestId = res.headers.get('song-id') ?? res.headers.get('request-id') ?? res.headers.get('x-request-id');
    if (res.ok) {
      const audio = Buffer.from(await res.arrayBuffer());
      saved = path.join(dir, `score.${ext}`);
      writeFileSync(saved, audio, { flag: 'wx' });
      durationS = await durationOf(saved).catch(() => null);
      outcome = audio.length ? 'ok' : 'empty_body';
    } else {
      const text = await res.text().catch(() => '');
      let code = '';
      try { const status = JSON.parse(text)?.detail?.status; if (typeof status === 'string' && /^[a-z0-9_]{1,64}$/.test(status)) code = `:${status}`; } catch { /* not JSON */ }
      outcome = `http_${res.status}${code}`;
      log(`the API said: ${scrub(text).slice(0, 400)}`);
    }
  } catch (error) {
    log(`call failed: ${scrub(error instanceof Error ? error.message : String(error))}`);
  }
  const after = await creditsAfter(sub.character_count);
  const line = postLine({
    ts: new Date().toISOString(), variant: v, requestId, outcome, durationS, creditsBefore: sub.character_count, creditsAfter: after, usdPerCredit: rate,
    requestedMs: ctx.totalMs,
  });
  append(ctx, line);
  log(`${v}: ${outcome}; request ${requestId ?? 'none'}; credits ${sub.character_count} -> ${after}; counted US$${(line.usedUsd ?? worst).toFixed(4)}`);
  if (outcome !== 'ok') throw new Error(`variant ${v} did not generate (${outcome}); stopping`);

  const measured = await analyze(ctx, v);
  copyEvidence(ctx, v);
  return measured;
}

// ---- command line ----------------------------------------------------------------------------------------------------

const USAGE = 'usage: npm run trailer:music -- check | plan A B C | generate A B C [--dry-run] [--reroll] | analyze A B C   (each with [--cut v1|v2])';

export function parseArgs(argv: string[]): { command: string; variants: VariantId[]; dryRun: boolean; reroll: boolean; cut: CutId } {
  const [command, ...rest] = argv;
  const out = { command: command ?? '', variants: [] as VariantId[], dryRun: false, reroll: false, cut: 'v1' as CutId };
  const cutOf = (value: string | undefined): CutId => {
    if (value !== 'v1' && value !== 'v2') throw new Error(`--cut takes v1 or v2, not "${value ?? ''}"\n${USAGE}`);
    return value;
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--reroll') out.reroll = true;
    else if (a === '--cut') out.cut = cutOf(rest[++i]);
    else if (a.startsWith('--cut=')) out.cut = cutOf(a.slice('--cut='.length));
    else if (a in VARIANTS && !out.variants.includes(a as VariantId)) out.variants.push(a as VariantId);
    else throw new Error(`unknown argument "${a}"\n${USAGE}`);
  }
  if (!['check', 'plan', 'generate', 'analyze'].includes(out.command)) throw new Error(USAGE);
  if (out.command !== 'check' && !out.variants.length) throw new Error(`name the variants (A, B, C)\n${USAGE}`);
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const ctx = contextFor(args.cut);
  keyCut = args.cut;
  if (args.command === 'check') {
    await check(ctx);
  } else if (args.command === 'plan') {
    for (const v of args.variants) {
      mkdirSync(ctx.scoreDir(v), { recursive: true });
      writeFileSync(path.join(ctx.scoreDir(v), 'plan.json'), `${JSON.stringify(requestBody(v, ctx.cut), null, 2)}\n`);
      log(`${v}: plan.json written, ${checkPlan(buildPlan(v, ctx.cut), ctx.cut).length} problems`);
    }
  } else if (args.command === 'analyze') {
    for (const v of args.variants) { await analyze(ctx, v); copyEvidence(ctx, v); }
  } else {
    for (const v of args.variants) await generate(ctx, v, args);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(scrub(error instanceof Error ? error.message : String(error)));
    process.exit(1);
  });
}
