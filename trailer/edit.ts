// The trailer edit (docs/specs/design_marketing-trailer.md, "Edit", "Look" and "Format"; docs/specs/design_trailer-v2.md, "Edit").
//
//   npx tsx trailer/edit.ts --run trailer/build/<run-id> [--run <another>] [--cut v1|v2] [--score score.wav --beats beats.json]
//                           [--preview [--allow-missing]] --out trailer/build/<new dir>
//
// Assembles the film from capture runs' windows in the cut list's order (cut = window minus its 30-frame handles): v1's 78 s
// (the default) or `--cut v2`'s 95 s. Adds the editorial segments S10 and S11, the cards and the S4 to S9 wipe, writes
// edit.json (what came from where: every segment names its run, the run's manifest hash, the clip's hash and the source
// frames) and renders the silent video: 2560x1440 60 fps H.264 CRF 14 BT.709, or with --preview 960x540 30 fps, from preview
// runs' clips or from full-quality ones (every second frame, scaled). A window no run has becomes a labelled slate, and a
// missing bill part is left out, only with --preview --allow-missing. trailer/mix.ts adds the sound.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCards, type CardJob } from './cards/render';
import { BILL_COUNT_FRAMES, billAt, formatBill } from './bill';
import { S7F_IDS, V1_CUT, V2_CUT, parseBeats, type Beats, type CutList, type S7fId } from './cuts';
import { parseEditArgs } from './edit-args';
import { runsJson, segmentJson, type RunRecord } from './editjson';
import { contactSheet, sha256 } from './encode';
import { buildVideoArgs } from './graph';
import { durationOf, ffmpeg, ffprobeJson, hms, ratio } from './media';
import { planEdit, type S7fOverrides, type WindowInfo } from './plan';
import { claimWindows } from './runs';
import { SCORE_FADE_SECONDS, checkScoreLength, scoreRules } from './score';
import { windowsC } from './shots-c';
import { windowsN } from './shots-n';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The source range (window frames, 60 Hz, handles included, `end` exclusive; exactly 60 frames) of each S7f cut. `null`
 * takes the default: 60 frames centred on the first blast hit listed in the window's stats.json, clamped inside the
 * window's cut. T3 replaces a `null` with the range it locks.
 */
export const S7F_RANGES: S7fOverrides = { 'S7f-1': null, 'S7f-2': null, 'S7f-3': null };

// ---- command line ------------------------------------------------------------------------------------------------

export const parseArgs = parseEditArgs;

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
  dir: string;
  manifestSha256: string;
  windows: Map<string, WindowInfo>;
}

/** The output of an edit: a preview is 960x540 at 30 fps whatever the runs hold, a final the full-quality 2560x1440 at 60. */
export const outputFor = (preview: boolean) => (preview
  ? { width: 960, height: 540, fps: 30, stride: 2 }
  : { width: 2560, height: 1440, fps: 60, stride: 1 });

/** Reads a run's manifest and refuses one that cannot be proven or does not suit the mode. */
async function readManifest(runDir: string, preview: boolean): Promise<{ manifest: Manifest; manifestSha256: string }> {
  const manifestFile = path.join(runDir, 'manifest.json');
  const manifest = await readJson<Manifest>(manifestFile);
  if (manifest.probe) throw new Error(`${runDir} is a probe run; it holds no clips`);
  if (manifest.failures?.length) throw new Error(`the capture run ${manifest.runId} failed its own checks, so its footage is not proven: ${manifest.failures.join('; ')}`);
  if (!preview && manifest.preview) throw new Error(`${manifest.runId} holds 960x540 preview clips: a final needs a full-quality run (or pass --preview)`);
  return { manifest, manifestSha256: await sha256(manifestFile) };
}

/** Hashes and probes the clips `ids` of one run (the ones it was assigned), and refuses one that does not match what its manifest says. */
async function loadRun(runDir: string, manifest: Manifest, manifestSha256: string, ids: readonly string[]): Promise<LoadedRun> {
  // a preview run holds 960x540 clips at 30 fps with stride 2, a full-quality one 2560x1440 at 60 with stride 1
  const size = manifest.preview ? { width: 960, height: 540 } : { width: 2560, height: 1440 };
  const fps = manifest.clipFps;
  const stride = manifest.stride;
  const windows = new Map<string, WindowInfo>();
  await Promise.all(ids.map(async (id) => {
    const entry = manifest.clips.find((c) => c.id === id)!;
    const dir = path.join(runDir, path.dirname(entry.file));
    const clip = path.join(runDir, entry.file);
    const statsFile = path.join(dir, 'stats.json');
    const [stats, hash, statsHash, v] = await Promise.all([readJson<Stats>(statsFile), sha256(clip), sha256(statsFile), probeVideo(clip)]);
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
      clip: path.relative(ROOT, clip), clipSha256: hash, clipFrames: entry.frames, clipStride: stride, size,
      run: manifest.runId, runManifestSha256: manifestSha256, statsSha256: statsHash,
      firstBlastRel: hits[0]?.rel, bill: stats.statsLastFrame?.bill,
    });
  }));
  return { manifest, dir: runDir, manifestSha256, windows };
}

/** Reads every run, decides which run each window of the cut comes from (one only), and hashes and probes just those clips. */
async function loadRuns(runDirs: readonly string[], list: CutList, o: { preview: boolean; allowMissing: boolean }): Promise<LoadedRun[]> {
  const manifests = await Promise.all(runDirs.map(async (dir) => ({ dir, ...(await readManifest(dir, o.preview)) })));
  const claim = claimWindows(manifests.map((m) => ({ id: m.manifest.runId, clipIds: m.manifest.clips.map((c) => c.id) })));
  const need = list.order.filter((id) => id !== 'S10' && id !== 'S11');
  const missing = need.filter((id) => !claim.has(id));
  if (missing.length && !o.allowMissing) {
    throw new Error(`no run has a clip for ${missing.join(', ')}; only a preview run with --allow-missing may put a slate there`);
  }
  return Promise.all(manifests.map((m) => loadRun(
    m.dir, m.manifest, m.manifestSha256, need.filter((id) => claim.get(id) === m.manifest.runId),
  )));
}

// ---- the render --------------------------------------------------------------------------------------------------

interface VideoFacts {
  codec: string; profile?: string; width: number; height: number; fps: number; frames: number; duration: number; pixFmt: string;
  colorSpace?: string; colorPrimaries?: string; colorTransfer?: string; colorRange?: string; bytes: number; sha256: string;
}

async function verifyVideo(file: string, want: { width: number; height: number; fps: number; frames: number; seconds: number }): Promise<VideoFacts> {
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
  if (Math.abs(facts.duration - want.seconds) > 0.01) problems.push(`${facts.duration} s, want ${want.seconds}`);
  if (facts.pixFmt !== 'yuv420p') problems.push(`pixel format ${facts.pixFmt}`);
  for (const [k, val] of [['colorSpace', facts.colorSpace], ['colorPrimaries', facts.colorPrimaries], ['colorTransfer', facts.colorTransfer]] as const) {
    if (val !== 'bt709') problems.push(`${k} is ${val ?? 'untagged'}, want bt709`);
  }
  if (facts.colorRange !== 'tv') problems.push(`range ${facts.colorRange ?? 'untagged'}, want tv`);
  if (problems.length) throw new Error(`the rendered video is wrong: ${problems.join('; ')}`);
  return facts;
}

/** PSNR (dB) between the output's first frame and S1's in-point frame (scaled to the output's size if the clip is bigger): the film must open on it, with no fade. */
async function firstFramePsnr(video: string, clip: string, clipFrame: number, size: { width: number; height: number }): Promise<number> {
  const { stderr } = await ffmpeg([
    '-i', video, '-i', clip, '-filter_complex',
    `[0:v]trim=start_frame=0:end_frame=1,setpts=PTS-STARTPTS,format=yuv420p[a];[1:v]trim=start_frame=${clipFrame}:end_frame=${clipFrame + 1},setpts=PTS-STARTPTS,scale=${size.width}:${size.height}:flags=area,format=yuv420p[b];[a][b]psnr`,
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

/** What a slate says it stands in for: the shot file's label, if the window has one. */
const slateLabel = (id: string): string => [...windowsN(), ...windowsC()].find((w) => w.id === id)?.label ?? id;

async function main(): Promise<void> {
  const opts = parseEditArgs(process.argv.slice(2));
  const runDirs = opts.runs.map((r) => path.resolve(r));
  const outDir = path.resolve(opts.out);
  const list: CutList = opts.cut === 'v2' ? V2_CUT : V1_CUT;
  const out = outputFor(opts.preview);
  const outSize = { width: out.width, height: out.height };
  const existing = await readdir(outDir).catch(() => [] as string[]);
  if (existing.length) throw new Error(`--out ${opts.out} is not empty; give a new directory`);
  await mkdir(outDir, { recursive: true });

  log(`reading ${runDirs.map((d) => path.relative(ROOT, d)).join(', ')} (${opts.preview ? 'preview' : 'final'} mode, ${list.name} cut${opts.allowMissing ? ', slates allowed' : ''})`);
  const runs = await loadRuns(runDirs, list, { preview: opts.preview, allowMissing: opts.allowMissing });
  const windows = new Map<string, WindowInfo>();
  for (const r of runs) for (const [id, w] of r.windows) windows.set(id, w);
  for (const r of runs) log(`${r.manifest.runId}: ${r.windows.size} windows hashed and probed (${r.manifest.preview ? '960x540 preview' : '2560x1440 full-quality'} clips, stride ${r.manifest.stride})`);
  log(`output ${out.width}x${out.height} at ${out.fps} fps, stride ${out.stride}`);

  let beats: Beats | undefined;
  let beatsInfo: unknown = null;
  if (opts.beats) {
    beats = parseBeats(await readJson<unknown>(opts.beats));
    beatsInfo = { file: path.relative(ROOT, path.resolve(opts.beats)), sha256: await sha256(opts.beats), beats: beats.beats.length, hits: beats.hits.length };
  }
  let scoreInfo: unknown = null;
  if (opts.score) {
    const seconds = await durationOf(opts.score);
    const verdict = checkScoreLength(seconds, list);
    if (!verdict.ok) throw new Error(verdict.reason);
    const { filmSeconds } = scoreRules(list);
    scoreInfo = { file: path.relative(ROOT, path.resolve(opts.score)), sha256: await sha256(opts.score), seconds, filmSeconds, trimmedWithFade: verdict.trim };
    log(`score ${seconds.toFixed(2)} s: ${verdict.trim ? `will be trimmed to ${filmSeconds} s with a ${SCORE_FADE_SECONDS} s fade-out` : 'fits as it is'}`);
  }

  const plan = planEdit({ windows, stride: out.stride, beats, s7fOverrides: S7F_RANGES, cutList: list, allowMissing: opts.allowMissing });
  if (plan.totalOutFrames * out.stride !== list.total) throw new Error(`the plan fills ${plan.totalOutFrames * out.stride} frames, not ${list.total}`);
  const seconds = list.total / 60;
  for (const id of S7F_IDS as readonly S7fId[]) if (plan.s7f[id]) log(`${id}: window frames ${plan.s7f[id]!.range.first}..${plan.s7f[id]!.range.end - 1} (${plan.s7f[id]!.basis})`);
  const slates = plan.segments.filter((s) => s.kind === 'slate');
  if (slates.length) log(`slates for ${slates.map((s) => s.id).join(', ')}`);
  if (beats) {
    log(`${plan.cuts.filter((c) => c.shift !== 0).length} of ${plan.cuts.length} cuts moved to a beat`);
    for (const line of plan.log) log(`  ${line}`);
  }
  for (const part of plan.billParts) log(`bill part ${part.session}/${part.window}: ${part.value === undefined ? `left out (${part.missing})` : formatBill(part.value)}`);
  log(`S10 bill ${plan.bill.text}`);

  const runRecords: RunRecord[] = runs.map((r) => ({
    id: r.manifest.runId, dir: path.relative(ROOT, r.dir), buildSha: r.manifest.buildSha, manifestSha256: r.manifestSha256, preview: r.manifest.preview, stride: r.manifest.stride,
  }));
  const baseJson = {
    version: 2,
    createdAt: new Date().toISOString(),
    mode: opts.preview ? 'preview' : 'final',
    cut: list.name,
    allowMissing: opts.allowMissing,
    /** The run, when the edit takes only one (what trailer/mix.ts reads); `runs` lists every run in the order given. */
    run: runRecords.length === 1 ? { id: runRecords[0].id, dir: runRecords[0].dir, buildSha: runRecords[0].buildSha, manifestSha256: runRecords[0].manifestSha256 } : null,
    runs: runsJson(runRecords, plan),
    output: { width: out.width, height: out.height, fps: out.fps, stride: out.stride, frames: plan.totalOutFrames, seconds, video: 'video.mp4' },
    score: scoreInfo,
    beats: beatsInfo,
    cuts: plan.cuts.map((c) => ({ before: c.before, after: c.after, nominalFrame: c.nominal, frame: c.at, shiftFrames: c.shift })),
    unmovedCuts: plan.log,
    s7f: plan.s7f,
    cards: plan.cards.map((c) => ({ id: c.id, text: c.text, style: c.style ?? 'title', fromFrame: c.from, toFrame: c.to, fromSeconds: c.from / 60, toSeconds: c.to / 60, fadeFrames: 12 })),
    slates: slates.map((s) => ({ id: s.id, frames: s.outEnd - s.outFirst, seconds: (s.outEnd - s.outFirst) / 60, fromFrame: s.outFirst, toFrame: s.outEnd })),
    bill: { ...plan.bill, source: `sum of ${list.billParts.map((p) => `${p.window} stats.json statsLastFrame.bill`).join(' + ')}`, parts: plan.billParts },
    segments: segmentJson(plan, out.stride),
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
    ...plan.cards.map((c): CardJob => (c.style === 'caption' ? { file: `${c.id}.png`, kind: 'caption', text: c.text } : { file: `${c.id}.png`, kind: 'text', text: c.text })),
    ...slates.map((s): CardJob => ({
      file: `slate-${s.id}.png`, kind: 'slate', title: s.id, sub: slateLabel(s.id),
      note: `Slate: no footage for this window yet. ${((s.outEnd - s.outFirst) / 60).toFixed(1)} s.`,
    })),
    { file: 'bill-%d.png', kind: 'bill', texts: billTexts },
    { file: 'end-bg.png', kind: 'end-bg', frame: backdropFile },
    { file: 'end.png', kind: 'end' },
  ];
  const tc = Date.now();
  const written = await renderCards(cardsDir, outSize, jobs);
  log(`${written.length} card images rendered in ${hms((Date.now() - tc) / 1000)}`);

  // video
  const video = path.join(outDir, 'video.mp4');
  const { args, frames } = buildVideoArgs({
    plan, stride: out.stride, fps: out.fps, size: outSize, root: ROOT, out: video, preset: opts.preset,
    cards: {
      dir: cardsDir, textFile: (id) => `${id}.png`, slateFile: (id) => `slate-${id}.png`,
      billPattern: path.join(cardsDir, 'bill-%03d.png'), end: 'end.png', endBg: 'end-bg.png',
    },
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

  const facts = await verifyVideo(video, { width: out.width, height: out.height, fps: out.fps, frames, seconds });
  const s1 = plan.segments[0];
  let psnr: number | null = null;
  if (s1.window) {
    psnr = await firstFramePsnr(video, path.resolve(ROOT, s1.window.clip), s1.clipFrames!.first, outSize);
    if (psnr < 35) throw new Error(`the first frame is not S1's in-point frame (PSNR ${psnr.toFixed(1)} dB)`);
  }
  log(`video verified: ${facts.width}x${facts.height} ${facts.fps} fps, ${facts.frames} frames, ${facts.duration.toFixed(3)} s${psnr === null ? '' : `, first frame PSNR ${psnr.toFixed(1)} dB against S1's in-point`}`);
  await contactSheet(video, path.join(outDir, 'contact.jpg'), { seconds, cols: 12, tileWidth: 240, fps: list.name === 'v2' ? 1 : 2 });

  await writeFile(path.join(outDir, 'edit.json'), JSON.stringify({
    ...baseJson,
    endCardBackdropRoundTripPsnr: Number(backdropPsnr.toFixed(2)),
    video: { file: 'video.mp4', ...facts, firstFramePsnrAgainstS1InPoint: psnr === null ? null : Number(psnr.toFixed(2)), renderSeconds: Number(renderSeconds.toFixed(1)) },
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
