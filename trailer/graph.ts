// The ffmpeg command that renders the edit's video (docs/specs/design_marketing-trailer.md, "Edit" and "Format"):
// one filter graph, so every pixel is decoded once and encoded once. Clips (BT.709 YUV already) are trimmed to their source
// frames and concatenated; the wipe is a per-pixel blend; cards are RGBA PNGs put through the BT.709 matrix on the way in,
// faded and overlaid. Pure: it only builds the argument list.
import path from 'node:path';
import { BILL_COUNT_FRAMES } from './bill';
import { FADE_FRAMES, WIPE_FRAMES } from './cuts';
import type { EditPlan, PlannedSegment, WindowInfo } from './plan';
import { FPS } from './timeline';

export interface GraphInput {
  plan: EditPlan;
  stride: number;
  /** Output fps: 60 at full quality, 30 for a preview. */
  fps: number;
  size: { width: number; height: number };
  /** Directory the clips' paths in the plan are relative to (the repository root). */
  root: string;
  cards: {
    dir: string;
    /** File name (in `dir`) of a text card by its id. */
    textFile(id: string): string;
    /** Absolute printf-style pattern of the count-up frames, e.g. `/x/bill-%03d.png`. */
    billPattern: string;
    end: string;
    endBg: string;
    /** File name (in `dir`) of the slate picture for a window the runs do not have (previews only). */
    slateFile?(id: string): string;
  };
  out: string;
  crf?: number;
  preset?: string;
}

const num = (x: number): string => String(+x.toFixed(6));

/** RGB enters through the BT.709 matrix and limited range; the clips are YUV already. */
const RGB_TO_709 = 'scale=out_color_matrix=bt709:out_range=tv';
const FADE = FADE_FRAMES / FPS;

/** The filter chain for a text card's picture (its scrim included, since that is part of the picture): 12-frame fades in and out of its alpha, BT.709, placed `from` (60 Hz frames) into the film. */
export function cardChain(seconds: number, from: number): string {
  return `format=rgba,fade=t=in:st=0:d=${num(FADE)}:alpha=1,fade=t=out:st=${num(seconds - FADE)}:d=${num(FADE)}:alpha=1,${RGB_TO_709},format=yuva420p,setpts=PTS+${from}/(${FPS}*TB)`;
}

export function buildVideoArgs(g: GraphInput): { args: string[]; filter: string; frames: number } {
  const { plan, stride, fps } = g;
  const inputs: string[][] = [];
  const addInput = (a: string[]): number => inputs.push(a) - 1;
  const clipInput = (w: WindowInfo): number => addInput(['-i', path.resolve(g.root, w.clip)]);
  const loopInput = (file: string, frames: number): number => addInput(['-loop', '1', '-framerate', String(fps), '-t', num(frames / fps), '-i', file]);
  const filters: string[] = [];
  const outFrames = (s: { outFirst: number; outEnd: number }): number => (s.outEnd - s.outFirst) / stride;
  // A clip keeps every `clipStride`th window frame and the output every `stride`th: a full-quality clip in a preview drops
  // every second frame (laid out afresh at the output fps) and is scaled to the output's size.
  const conform = (w: WindowInfo, frames: 'many' | 'one' = 'many'): string => {
    const parts: string[] = [];
    const keep = stride / w.clipStride;
    if (!Number.isInteger(keep) || keep < 1) throw new Error(`${w.id}'s clip has stride ${w.clipStride}, the output ${stride}`);
    if (keep > 1 && frames === 'many') parts.push(`select='not(mod(n\\,${keep}))'`, `setpts=N/(${fps}*TB)`);
    if (w.size.width !== g.size.width || w.size.height !== g.size.height) parts.push(`scale=${g.size.width}:${g.size.height}:flags=area`);
    return parts.map((p) => `${p},`).join('');
  };
  const trim = (from: string, w: WindowInfo, first: number, end: number, to: string) =>
    filters.push(`[${from}]trim=start_frame=${first}:end_frame=${end},setpts=PTS-STARTPTS,${conform(w)}setsar=1,format=yuv420p[${to}]`);

  // S9 is read three times (the wipe's after side, the rest of the shot, the freeze under S10): one input, split.
  const s9 = plan.segments.find((s) => s.id === 'S9');
  const hasFreeze = plan.segments.some((s) => s.freeze);
  const s9Uses = s9?.wipe ? 1 + 1 + (hasFreeze ? 1 : 0) : 1 + (hasFreeze ? 1 : 0);
  const s9Taps: string[] = [];
  if (s9) {
    const i = clipInput(s9.window!);
    for (let k = 0; k < s9Uses; k++) s9Taps.push(`s9t${k}`);
    filters.push(`[${i}:v]split=${s9Uses}${s9Taps.map((t) => `[${t}]`).join('')}`);
  }

  const labels: string[] = [];
  plan.segments.forEach((seg: PlannedSegment, k) => {
    const label = `s${k}`;
    const frames = outFrames(seg);
    if (seg.id === 'S9' && seg.wipe) {
      const wf = WIPE_FRAMES / stride; // output frames
      const wc = WIPE_FRAMES / seg.window!.clipStride; // S9's clip frames
      const before = clipInput(seg.wipe.before.window);
      trim(`${before}:v`, seg.wipe.before.window, seg.wipe.before.clipFrames.first, seg.wipe.before.clipFrames.end, `wb${k}`);
      trim(s9Taps[0], seg.window!, seg.clipFrames!.first, seg.clipFrames!.first + wc, `wa${k}`);
      filters.push(`[wb${k}][wa${k}]blend=all_expr='if(gte(X/W,N/${wf}),A,B)'[wipe${k}]`);
      trim(s9Taps[1], seg.window!, seg.clipFrames!.first + wc, seg.clipFrames!.end, `rest${k}`);
      filters.push(`[wipe${k}][rest${k}]concat=n=2:v=1:a=0[${label}]`);
    } else if (seg.kind === 'window' && seg.clipFrames) {
      const i = clipInput(seg.window!);
      trim(`${i}:v`, seg.window!, seg.clipFrames.first, seg.clipFrames.end, label);
    } else if (seg.freeze) {
      const tap = s9Taps[s9Taps.length - 1];
      filters.push(`[${tap}]trim=start_frame=${seg.freeze.clipFrame}:end_frame=${seg.freeze.clipFrame + 1},setpts=PTS-STARTPTS,${conform(seg.freeze.window, 'one')}setsar=1,format=yuv420p,tpad=stop_mode=clone:stop=${frames - 1},setpts=N/(${fps}*TB)[${label}]`);
    } else if (seg.kind === 'slate') {
      if (!g.cards.slateFile) throw new Error(`segment ${seg.id} is a slate but no slate picture was given`);
      const i = loopInput(path.join(g.cards.dir, g.cards.slateFile(seg.id)), frames);
      filters.push(`[${i}:v]${RGB_TO_709},format=yuv420p,setsar=1,trim=end_frame=${frames},setpts=PTS-STARTPTS[${label}]`);
    } else if (seg.id === 'S11') {
      const i = loopInput(path.join(g.cards.dir, g.cards.endBg), frames);
      filters.push(`[${i}:v]${RGB_TO_709},format=yuv420p,setsar=1,trim=end_frame=${frames},setpts=PTS-STARTPTS[${label}]`);
    } else {
      throw new Error(`no way to render segment ${seg.id}`);
    }
    labels.push(`[${label}]`);
  });
  filters.push(`${labels.join('')}concat=n=${labels.length}:v=1:a=0[base]`);

  // Overlays, in time order: the four text cards, the count-up, the end card's content.
  let top = 'base';
  const overlay = (stream: string, name: string) => {
    filters.push(`[${top}][${stream}]overlay=eof_action=pass:format=yuv420[${name}]`);
    top = name;
  };
  const settle = (from: number) => `${RGB_TO_709},format=yuva420p,setpts=PTS+${from}/(${FPS}*TB)`;
  const cardStreams: { from: number; build: () => string }[] = [];

  plan.cards.forEach((c, k) => {
    cardStreams.push({
      from: c.from,
      build: () => {
        const frames = (c.to - c.from) / stride;
        const secs = (c.to - c.from) / FPS;
        const i = loopInput(path.join(g.cards.dir, g.cards.textFile(c.id)), frames);
        filters.push(`[${i}:v]${cardChain(secs, c.from)}[card${k}]`);
        return `card${k}`;
      },
    });
  });
  const s10 = plan.segments.find((s) => s.id === 'S10');
  if (s10) {
    cardStreams.push({
      from: s10.outFirst,
      build: () => {
        const seq = Math.floor(BILL_COUNT_FRAMES / stride) + 1;
        const hold = outFrames(s10) - seq;
        if (hold < 0) throw new Error(`S10 (${outFrames(s10)} frames) is shorter than the count-up (${seq} frames)`);
        const i = addInput(['-framerate', String(FPS), '-start_number', '0', '-i', g.cards.billPattern]);
        filters.push(`[${i}:v]fps=${fps},format=rgba,fade=t=in:st=0:d=${num(FADE)}:alpha=1,${RGB_TO_709},format=yuva420p,tpad=stop_mode=clone:stop=${hold},setpts=PTS+${s10.outFirst}/(${FPS}*TB)[bill]`);
        return 'bill';
      },
    });
  }
  const s11 = plan.segments.find((s) => s.id === 'S11');
  if (s11) {
    cardStreams.push({
      from: s11.outFirst,
      build: () => {
        const i = loopInput(path.join(g.cards.dir, g.cards.end), outFrames(s11));
        filters.push(`[${i}:v]format=rgba,fade=t=in:st=0:d=${num(FADE)}:alpha=1,${settle(s11.outFirst)}[endcard]`);
        return 'endcard';
      },
    });
  }
  cardStreams.sort((a, b) => a.from - b.from).forEach((c, k) => overlay(c.build(), `o${k}`));

  filters.push(`[${top}]fps=${fps},format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv[v]`);

  const filter = filters.join(';');
  const frames = plan.totalOutFrames;
  const args = [
    ...inputs.flat(),
    '-filter_complex', filter,
    '-map', '[v]', '-an',
    '-c:v', 'libx264', '-preset', g.preset ?? 'slow', '-crf', String(g.crf ?? 14), '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
    '-r', String(fps), '-fps_mode', 'cfr', '-frames:v', String(frames),
    '-movflags', '+faststart',
    g.out,
  ];
  return { args, filter, frames };
}

