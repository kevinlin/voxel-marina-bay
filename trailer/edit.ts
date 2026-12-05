// The trailer edit (docs/specs/design_marketing-trailer.md, "Edit", "Look" and "Format").
//
//   npx tsx trailer/edit.ts --run trailer/build/<run-id> [--score score.wav --beats beats.json] [--preview] --out trailer/build/<new dir>
//
// Assembles the 78 s cut from a capture run's windows in shot-table order (cut = window minus its 30-frame handles),
// adds the editorial segments S10 and S11, the cards and the S4 to S9 wipe, writes edit.json (what came from where) and
// renders the silent video: 2560x1440 60 fps H.264 CRF 14 BT.709, or with --preview 960x540 30 fps from a preview run's
// clips. trailer/mix.ts adds the sound.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCards, type CardJob } from './cards/render';
import { BILL_COUNT_FRAMES, billAt, formatBill } from './bill';
import { S7F_IDS, SHOT_ORDER, TOTAL_FRAMES, parseBeats, type Beats, type S7fId, type SourceRange } from './cuts';
import { contactSheet, sha256 } from './encode';
import { buildVideoArgs } from './graph';
import { durationOf, ffmpeg, ffprobeJson, hms, ratio } from './media';
import { planEdit, type EditPlan, type S7fOverrides, type WindowInfo } from './plan';
import { checkScoreLength } from './score';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The source range (window frames, 60 Hz, handles included, `end` exclusive; exactly 60 frames) of each S7f cut. `null`
 * takes the default: 60 frames centred on the first blast hit listed in the window's stats.json, clamped inside the
 * window's cut. T3 replaces a `null` with the range it locks.
 */
export const S7F_RANGES: S7fOverrides = { 'S7f-1': null, 'S7f-2': null, 'S7f-3': null };

// ---- command line ------------------------------------------------------------------------------------------------

interface Options { run: string; out: string; preview: boolean; score?: string; beats?: string; preset?: string }

export function parseArgs(argv: string[]): Options {
  const o: Partial<Options> = { preview: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split('=');
    const value = () => inline ?? argv[++i];
    switch (flag) {
      case '--run': o.run = value(); break;
      case '--out': o.out = value(); break;
      case '--score': o.score = value(); break;
      case '--beats': o.beats = value(); break;
      case '--preset': o.preset = value(); break;
      case '--preview': o.preview = true; break;
      default: throw new Error(`unknown argument "${argv[i]}"\nusage: npx tsx trailer/edit.ts --run <capture-run-dir> [--score <audio> --beats <beats.json>] [--preview] --out <new dir>`);
    }
  }
  if (!o.run || !o.out) throw new Error('--run <capture-run-dir> and --out <new dir> are required');
  return o as Options;
}

const t0 = Date.now();
const log = (msg: string) => console.log(`[edit +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

// ---- reading the capture run -------------------------------------------------------------------------------------

interface ManifestClip { id: string; session: string; file: string; sha256: string; frames: number; fps: number; windowFrames: number; stride: number }
interface Manifest { runId: string; preview: boolean; probe: boolean; buildSha: string; stride: number; clipFps: number; viewport: [number, number]; clips: ManifestClip[]; failures: string[] }
interface Stats {
  id: string; session: string; start: number; cutFrames: number; windowFrames: number; stride: number; pass: boolean;
  checks: { name: string; hits?: { rel: number }[] }[];
  statsLastFrame?: { bill?: number };
}
interface StreamProbe {
  codec_name: string; width: number; height: number; r_frame_rate: string; nb_frames?: string; pix_fmt: string;
  color_space?: string; color_range?: string; color_primaries?: string; color_transfer?: string; profile?: string;
}

const readJson = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, 'utf8')) as T;

async function probeVideo(file: string): Promise<StreamProbe> {
  const j = await ffprobeJson<{ streams: StreamProbe[] }>(file, '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,profile,width,height,r_frame_rate,nb_frames,pix_fmt,color_space,color_range,color_primaries,color_transfer');
  return j.streams[0];
}

interface LoadedRun {
  manifest: Manifest;
  manifestSha256: string;
  windows: Map<string, WindowInfo>;
  stride: number;
  size: { width: number; height: number };
  fps: number;
}

/** Reads, hashes and probes every clip the edit needs, and refuses a run that cannot be proven or does not match the mode. */
async function loadRun(runDir: string, preview: boolean): Promise<LoadedRun> {
  const manifestFile = path.join(runDir, 'manifest.json');
  const manifest = await readJson<Manifest>(manifestFile);
  if (manifest.probe) throw new Error(`${runDir} is a probe run; it holds no clips`);
  if (manifest.failures?.length) throw new Error(`the capture run failed its own checks, so its footage is not proven: ${manifest.failures.join('; ')}`);
  if (manifest.preview !== preview) {
    throw new Error(manifest.preview
      ? 'this run holds 960x540 preview clips: pass --preview to cut a preview from it (a final needs a full-quality run)'
      : 'this run holds full-quality clips: drop --preview to cut the final from it');
  }
  const size = { width: preview ? 960 : 2560, height: preview ? 540 : 1440 };
  const fps = manifest.clipFps;
  const stride = manifest.stride;
  const need = SHOT_ORDER.filter((id) => id !== 'S10' && id !== 'S11');
  const missing = need.filter((id) => !manifest.clips.some((c) => c.id === id));
  if (missing.length) throw new Error(`the run has no clip for ${missing.join(', ')}; it holds ${manifest.clips.map((c) => c.id).join(', ')}`);

  const windows = new Map<string, WindowInfo>();
  await Promise.all(need.map(async (id) => {
    const entry = manifest.clips.find((c) => c.id === id)!;
    const dir = path.join(runDir, path.dirname(entry.file));
    const clip = path.join(runDir, entry.file);
    const [stats, hash, v] = await Promise.all([readJson<Stats>(path.join(dir, 'stats.json')), sha256(clip), probeVideo(clip)]);
    if (hash !== entry.sha256) throw new Error(`${id}: ${entry.file} hashes to ${hash}, but the manifest says ${entry.sha256}: the clip was changed after capture`);
    if (!stats.pass) throw new Error(`${id}: stats.json says the window failed its payoff checks`);
    const problems: string[] = [];
    if (v.width !== size.width || v.height !== size.height) problems.push(`is ${v.width}x${v.height}, not ${size.width}x${size.height}`);
    if (Math.abs(ratio(v.r_frame_rate) - fps) > 1e-6) problems.push(`runs at ${v.r_frame_rate}, not ${fps} fps`);
    if (v.pix_fmt !== 'yuv420p') problems.push(`is ${v.pix_fmt}, not yuv420p`);
    if (v.color_space !== 'bt709') problems.push(`is tagged ${v.color_space ?? 'untagged'}, not bt709`);
    if (Number(v.nb_frames) !== entry.frames) problems.push(`has ${v.nb_frames} frames, the manifest says ${entry.frames}`);
    if (stats.stride !== stride || entry.windowFrames / stride !== entry.frames) problems.push('does not match the run\'s stride');
    if (problems.length) throw new Error(`${id}'s clip ${problems.join('; ')}`);
    const hits = stats.checks.flatMap((c) => c.hits ?? []);
    windows.set(id, {
      id, session: stats.session, cutFrames: stats.cutFrames, windowFrames: stats.windowFrames, start: stats.start,
      clip: path.relative(ROOT, clip), clipSha256: hash, clipFrames: entry.frames,
      firstBlastRel: hits[0]?.rel, bill: stats.statsLastFrame?.bill,
    });
  }));
  return { manifest, manifestSha256: await sha256(manifestFile), windows, stride, size, fps };
}

// ---- edit.json -----------------------------------------------------------------------------------------------------

const rangeOf = (r: SourceRange | undefined, divide = 1) => (r ? { first: r.first / divide, end: r.end / divide } : null);

function segmentJson(plan: EditPlan, stride: number) {
  return plan.segments.map((s) => {
    const src = s.window;
    return {
      id: s.id,
      kind: s.kind,
      window: s.freeze ? s.freeze.window.id : src?.id ?? null,
      clip: s.freeze ? s.freeze.window.clip : src?.clip ?? null,
      clipSha256: s.freeze ? s.freeze.window.clipSha256 : src?.clipSha256 ?? null,
      /** Window frames (60 Hz, handles included), `end` exclusive. A freeze is the one frame it holds. */
      sourceFrames: s.freeze ? { first: s.freeze.frame, end: s.freeze.frame + 1 } : rangeOf(s.source),
      /** The same range as clip frame numbers (window frame / stride). */
      sourceClipFrames: s.freeze ? { first: s.freeze.clipFrame, end: s.freeze.clipFrame + 1 } : rangeOf(s.clipFrames),
      /** Where the segment sits in the film, in 60 Hz frames, `end` exclusive. */
      cutFrames: { first: s.outFirst, end: s.outEnd },
      cutSeconds: { from: s.outFirst / 60, to: s.outEnd / 60 },
      outputFrames: { first: s.outFirst / stride, end: s.outEnd / stride },
      /** Frames the cut into and out of this segment moved to reach a beat (60 Hz). */
      beatShiftFrames: { in: s.shiftIn, out: s.shiftOut },
      ...(s.freeze ? { freeze: true } : {}),
      ...(s.background ? {
        /** The end card's backdrop: this real frame, scaled to fill, under navy #0b1220 at 75%. */
        background: {
          window: s.background.window.id,
          clip: s.background.window.clip,
          clipSha256: s.background.window.clipSha256,
          sourceFrame: s.background.frame,
          sourceClipFrame: s.background.clipFrame,
          image: 'cards/end-frame.png',
        },
      } : {}),
      ...(s.wipe ? {
        wipe: {
          frames: s.wipe.after.end - s.wipe.after.first,
          beforeWindow: s.wipe.before.window.id,
          beforeClip: s.wipe.before.window.clip,
          beforeClipSha256: s.wipe.before.window.clipSha256,
          beforeSourceFrames: s.wipe.before.source,
          beforeSourceClipFrames: s.wipe.before.clipFrames,
          afterSourceFrames: s.wipe.after,
        },
      } : {}),
    };
  });
}

// ---- the render --------------------------------------------------------------------------------------------------

interface VideoFacts {
  codec: string; profile?: string; width: number; height: number; fps: number; frames: number; duration: number; pixFmt: string;
  colorSpace?: string; colorPrimaries?: string; colorTransfer?: string; colorRange?: string; bytes: number; sha256: string;
}

async function verifyVideo(file: string, want: { width: number; height: number; fps: number; frames: number }): Promise<VideoFacts> {
  const j = await ffprobeJson<{ streams: (StreamProbe & { nb_read_frames?: string; duration?: string })[]; format: { duration: string; size: string } }>(
    file, '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,profile,width,height,r_frame_rate,pix_fmt,color_space,color_range,color_primaries,color_transfer,nb_read_frames:format=duration,size');
  const v = j.streams[0];
  const facts: VideoFacts = {
    codec: v.codec_name, profile: v.profile, width: v.width, height: v.height, fps: ratio(v.r_frame_rate), frames: Number(v.nb_read_frames), duration: Number(j.format.duration),
    pixFmt: v.pix_fmt, colorSpace: v.color_space, colorPrimaries: v.color_primaries, colorTransfer: v.color_transfer, colorRange: v.color_range,
    bytes: Number(j.format.size), sha256: await sha256(file),
  };
  const problems: string[] = [];
  if (facts.codec !== 'h264' || facts.profile !== 'High') problems.push(`codec ${facts.codec} ${facts.profile}, want h264 High`);
  if (facts.width !== want.width || facts.height !== want.height) problems.push(`${facts.width}x${facts.height}, want ${want.width}x${want.height}`);
  if (Math.abs(facts.fps - want.fps) > 1e-6) problems.push(`${facts.fps} fps, want ${want.fps}`);
  if (facts.frames !== want.frames) problems.push(`${facts.frames} frames, want ${want.frames}`);
  if (Math.abs(facts.duration - 78) > 0.01) problems.push(`${facts.duration} s, want 78`);
  if (facts.pixFmt !== 'yuv420p') problems.push(`pixel format ${facts.pixFmt}`);
  for (const [k, val] of [['colorSpace', facts.colorSpace], ['colorPrimaries', facts.colorPrimaries], ['colorTransfer', facts.colorTransfer]] as const) {
    if (val !== 'bt709') problems.push(`${k} is ${val ?? 'untagged'}, want bt709`);
  }
  if (facts.colorRange !== 'tv') problems.push(`range ${facts.colorRange ?? 'untagged'}, want tv`);
  if (problems.length) throw new Error(`the rendered video is wrong: ${problems.join('; ')}`);
  return facts;
}

/** PSNR (dB) between the output's first frame and S1's in-point frame: the film must open on it, with no fade. */
async function firstFramePsnr(video: string, clip: string, clipFrame: number): Promise<number> {
  const { stderr } = await ffmpeg([
    '-i', video, '-i', clip, '-filter_complex',
    `[0:v]trim=start_frame=0:end_frame=1,setpts=PTS-STARTPTS,format=yuv420p[a];[1:v]trim=start_frame=${clipFrame}:end_frame=${clipFrame + 1},setpts=PTS-STARTPTS,format=yuv420p[b];[a][b]psnr`,
    '-f', 'null', '-',
  ]);
  const m = /average:(inf|[\d.]+)/.exec(stderr);
  if (!m) throw new Error('could not read the PSNR of the first frame');
  return m[1] === 'inf' ? Infinity : Number(m[1]);
}

/** One frame of a clip as an RGB PNG, read through the BT.709 matrix the clips are tagged with. */
async function extractFrame(clip: string, frame: number, out: string): Promise<void> {
  await ffmpeg(['-i', clip, '-vf', `select=eq(n\\,${frame}),scale=in_range=tv:in_color_matrix=bt709:out_range=pc,format=rgb24`, '-frames:v', '1', out]);
}

/** PSNR (dB) between an extracted frame taken back through the BT.709 matrix and the clip frame it came from: low if the colours were read with the wrong matrix. */
async function frameRoundTripPsnr(png: string, clip: string, frame: number): Promise<number> {
  const { stderr } = await ffmpeg([
    '-i', png, '-i', clip, '-filter_complex',
    `[0:v]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[a];[1:v]select=eq(n\\,${frame}),setpts=PTS-STARTPTS,format=yuv420p[b];[a][b]psnr`,
    '-f', 'null', '-',
  ]);
  const m = /average:(inf|[\d.]+)/.exec(stderr);
  if (!m) throw new Error('could not read the PSNR of the extracted frame');
  return m[1] === 'inf' ? Infinity : Number(m[1]);
}

// ---- main --------------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const runDir = path.resolve(opts.run);
  const outDir = path.resolve(opts.out);
  const existing = await readdir(outDir).catch(() => [] as string[]);
  if (existing.length) throw new Error(`--out ${opts.out} is not empty; give a new directory`);
  await mkdir(outDir, { recursive: true });

  log(`reading ${path.relative(ROOT, runDir)} (${opts.preview ? 'preview' : 'final'} mode)`);
  const run = await loadRun(runDir, opts.preview);
  log(`${run.windows.size} windows hashed and probed: ${run.size.width}x${run.size.height} at ${run.fps} fps, stride ${run.stride}`);

  let beats: Beats | undefined;
  let beatsInfo: unknown = null;
  if (opts.beats) {
    beats = parseBeats(await readJson<unknown>(opts.beats));
    beatsInfo = { file: path.relative(ROOT, path.resolve(opts.beats)), sha256: await sha256(opts.beats), beats: beats.beats.length, hits: beats.hits.length };
  }
  let scoreInfo: unknown = null;
  if (opts.score) {
    const seconds = await durationOf(opts.score);
    const verdict = checkScoreLength(seconds);
    if (!verdict.ok) throw new Error(verdict.reason);
    scoreInfo = { file: path.relative(ROOT, path.resolve(opts.score)), sha256: await sha256(opts.score), seconds, trimmedTo78WithFade: verdict.trim };
    log(`score ${seconds.toFixed(2)} s: ${verdict.trim ? 'will be trimmed to 78 s with a 1.5 s fade-out' : 'fits as it is'}`);
  }

  const plan = planEdit({ windows: run.windows, stride: run.stride, beats, s7fOverrides: S7F_RANGES });
  if (plan.totalOutFrames * run.stride !== TOTAL_FRAMES) throw new Error(`the plan fills ${plan.totalOutFrames * run.stride} frames, not ${TOTAL_FRAMES}`);
  for (const id of S7F_IDS as readonly S7fId[]) log(`${id}: window frames ${plan.s7f[id].range.first}..${plan.s7f[id].range.end - 1} (${plan.s7f[id].basis})`);
  if (beats) {
    log(`${plan.cuts.filter((c) => c.shift !== 0).length} of ${plan.cuts.length} cuts moved to a beat`);
    for (const line of plan.log) log(`  ${line}`);
  }
  log(`S10 bill ${plan.bill.text}`);

  const baseJson = {
    version: 1,
    createdAt: new Date().toISOString(),
    mode: opts.preview ? 'preview' : 'final',
    run: { id: run.manifest.runId, dir: path.relative(ROOT, runDir), buildSha: run.manifest.buildSha, manifestSha256: run.manifestSha256 },
    output: { width: run.size.width, height: run.size.height, fps: run.fps, stride: run.stride, frames: plan.totalOutFrames, seconds: 78, video: 'video.mp4' },
    score: scoreInfo,
    beats: beatsInfo,
    cuts: plan.cuts.map((c) => ({ before: c.before, after: c.after, nominalFrame: c.nominal, frame: c.at, shiftFrames: c.shift })),
    unmovedCuts: plan.log,
    s7f: plan.s7f,
    cards: plan.cards.map((c) => ({ id: c.id, text: c.text, fromFrame: c.from, toFrame: c.to, fromSeconds: c.from / 60, toSeconds: c.to / 60, fadeFrames: 12 })),
    bill: { ...plan.bill, source: `${run.windows.get('S9')!.id} stats.json statsLastFrame.bill` },
    segments: segmentJson(plan, run.stride),
  };
  await writeFile(path.join(outDir, 'edit.json'), JSON.stringify(baseJson, null, 1));

  // cards
  const cardsDir = path.join(outDir, 'cards');
  await mkdir(cardsDir, { recursive: true });
  const backdrop = plan.segments.find((s) => s.id === 'S11')!.background!;
  const backdropFile = path.join(cardsDir, 'end-frame.png');
  const backdropClip = path.resolve(ROOT, backdrop.window.clip);
  await extractFrame(backdropClip, backdrop.clipFrame, backdropFile);
  const backdropPsnr = await frameRoundTripPsnr(backdropFile, backdropClip, backdrop.clipFrame);
  if (backdropPsnr < 38) throw new Error(`the end card's backdrop frame (${backdrop.window.id} clip frame ${backdrop.clipFrame}) does not round-trip (PSNR ${backdropPsnr.toFixed(1)} dB): its colours were read wrongly`);
  log(`end card backdrop: ${backdrop.window.id} window frame ${backdrop.frame} (clip frame ${backdrop.clipFrame}), round-trip PSNR ${backdropPsnr.toFixed(1)} dB`);
  const billTexts = Array.from({ length: BILL_COUNT_FRAMES + 1 }, (_, f) => formatBill(billAt(f, plan.bill.value)));
  const jobs: CardJob[] = [
    ...plan.cards.map((c): CardJob => ({ file: `${c.id}.png`, kind: 'text', text: c.text })),
    { file: 'bill-%d.png', kind: 'bill', texts: billTexts },
    { file: 'end-bg.png', kind: 'end-bg', frame: backdropFile },
    { file: 'end.png', kind: 'end' },
  ];
  const tc = Date.now();
  const written = await renderCards(cardsDir, run.size, jobs);
  log(`${written.length} card images rendered in ${hms((Date.now() - tc) / 1000)}`);

  // video
  const video = path.join(outDir, 'video.mp4');
  const { args, frames } = buildVideoArgs({
    plan, stride: run.stride, fps: run.fps, size: run.size, root: ROOT, out: video, preset: opts.preset,
    cards: { dir: cardsDir, textFile: (id) => `${id}.png`, billPattern: path.join(cardsDir, 'bill-%03d.png'), end: 'end.png', endBg: 'end-bg.png' },
  });
  log(`rendering ${frames} frames`);
  const tr = Date.now();
  let lastLogged = 0;
  await ffmpeg(args, {
    onProgress: (kv) => {
      const now = Date.now();
      if (kv.progress === 'end' || now - lastLogged > 10_000) {
        lastLogged = now;
        const f = Number(kv.frame ?? 0);
        log(`render: frame ${f}/${frames} (${((f / frames) * 100).toFixed(0)}%), speed ${kv.speed ?? '?'}, ${hms((now - tr) / 1000)} elapsed`);
      }
    },
  });
  const renderSeconds = (Date.now() - tr) / 1000;
  log(`rendered in ${hms(renderSeconds)}`);

  const facts = await verifyVideo(video, { width: run.size.width, height: run.size.height, fps: run.fps, frames });
  const s1 = plan.segments[0];
  const psnr = await firstFramePsnr(video, path.resolve(ROOT, s1.window!.clip), s1.clipFrames!.first);
  if (psnr < 35) throw new Error(`the first frame is not S1's in-point frame (PSNR ${psnr.toFixed(1)} dB)`);
  log(`video verified: ${facts.width}x${facts.height} ${facts.fps} fps, ${facts.frames} frames, ${facts.duration.toFixed(3)} s, first frame PSNR ${psnr.toFixed(1)} dB against S1's in-point`);
  await contactSheet(video, path.join(outDir, 'contact.jpg'), { seconds: 78, cols: 12, tileWidth: 240 });

  await writeFile(path.join(outDir, 'edit.json'), JSON.stringify({
    ...baseJson,
    endCardBackdropRoundTripPsnr: Number(backdropPsnr.toFixed(2)),
    video: { file: 'video.mp4', ...facts, firstFramePsnrAgainstS1InPoint: Number(psnr.toFixed(2)), renderSeconds: Number(renderSeconds.toFixed(1)) },
  }, null, 1));
  log(`OK: ${path.relative(ROOT, outDir)}`);
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then(
    () => process.exit(0),
    (e: unknown) => {
      log(`EDIT FAILED: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}
