// ffmpeg and file helpers for the trailer capture. Frames go to ffmpeg's stdin as PNGs and never touch the disk as a
// sequence (a 1440p PNG is about 5 MB; 4,700 of them would be over 20 GB).
import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { once } from 'node:events';
import type { Readable, Writable } from 'node:stream';
import sharp from 'sharp';

export interface EncodeOptions {
  out: string;
  /** Frame rate of the clip: 60 at full quality, 30 in preview (every second sim frame). */
  fps: number;
  ffmpeg?: string;
}

/**
 * Intermediate encode: H.264 CRF 10, yuv420p. ffmpeg's default RGB to YUV matrix is BT.601, so the scale filter is told
 * to use BT.709 limited range, and the stream is tagged to match. `format=yuv420p` after the scale makes the scale
 * filter the one that converts (otherwise an automatic converter does it later with the default matrix).
 * `setparams` puts the tags on the frames: with ffmpeg 9.1 the -color_primaries / -color_trc flags alone left the
 * primaries and transfer "unknown" in the file (the matrix was tagged by the scale filter).
 */
export function encodeArgs(o: EncodeOptions): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'image2pipe', '-framerate', String(o.fps), '-c:v', 'png', '-i', 'pipe:0',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '10', '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
    '-movflags', '+faststart', '-an',
    o.out,
  ];
}

/** One clip's encoder: `write()` each PNG, then `finish()`. */
export class FrameEncoder {
  private readonly child: ChildProcessByStdio<Writable, null, Readable>;
  private readonly exited: Promise<number | null>;
  private stderr = '';
  private failure: Error | undefined;
  private frames = 0;

  constructor(o: EncodeOptions) {
    this.child = spawn(o.ffmpeg ?? 'ffmpeg', encodeArgs(o), { stdio: ['pipe', 'ignore', 'pipe'] });
    this.child.stderr.on('data', (d: Buffer) => {
      this.stderr = (this.stderr + d.toString()).slice(-4000);
    });
    this.child.stdin.on('error', (e) => {
      this.failure ??= e; // EPIPE after ffmpeg died: finish() reports ffmpeg's own message
    });
    this.exited = new Promise((resolve) => {
      this.child.once('error', (e) => {
        this.failure ??= e;
        resolve(null);
      });
      this.child.once('close', (code) => resolve(code));
    });
  }

  /** Queues one PNG; waits when ffmpeg has fallen behind. */
  async write(png: Buffer): Promise<void> {
    if (this.failure) throw this.error('ffmpeg stopped accepting frames');
    this.frames++;
    if (!this.child.stdin.write(png)) await Promise.race([once(this.child.stdin, 'drain'), this.exited]);
  }

  /** Closes the input and waits for ffmpeg to finish the file. */
  async finish(): Promise<{ frames: number }> {
    this.child.stdin.end();
    const code = await this.exited;
    if (code !== 0 || this.failure) throw this.error(`ffmpeg exited with ${code}`);
    return { frames: this.frames };
  }

  abort(): void {
    this.child.kill('SIGKILL');
  }

  private error(what: string): Error {
    const tail = this.stderr.trim().split('\n').slice(-6).join(' | ');
    return new Error(`${what}${this.failure ? ` (${this.failure.message})` : ''}${tail ? `: ${tail}` : ''}`);
  }
}

/** Rows of a 2 fps contact sheet for a clip of `seconds`, `cols` tiles wide. */
export function contactSheetRows(seconds: number, cols: number, fps = 2): number {
  return Math.max(1, Math.ceil(Math.ceil(seconds * fps) / cols));
}

const run = (file: string, args: string[], maxBuffer = 1 << 28): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'buffer', maxBuffer }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${file} ${args.slice(0, 4).join(' ')}... failed: ${stderr.toString().trim().split('\n').slice(-4).join(' | ') || err.message}`));
      else resolve(stdout);
    });
  });

/** Two frames a second of the clip (`fps`, default 2) as one JPEG. The tiles go through ffmpeg as RGB and sharp writes the JPEG, so the colours are right. */
export async function contactSheet(clip: string, out: string, o: { seconds: number; cols?: number; tileWidth?: number; fps?: number; ffmpeg?: string }): Promise<void> {
  const cols = o.cols ?? 6;
  const rows = contactSheetRows(o.seconds, cols, o.fps ?? 2);
  const png = await run(o.ffmpeg ?? 'ffmpeg', [
    '-v', 'error', '-i', clip,
    '-vf', `fps=${o.fps ?? 2},scale=${o.tileWidth ?? 320}:-2,tile=${cols}x${rows}:padding=2:color=black`,
    '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'image2pipe', '-c:v', 'png', '-',
  ]);
  await sharp(png).jpeg({ quality: 85 }).toFile(out);
}

/** `ffprobe -show_streams -of json`, as the text ffprobe printed. */
export async function ffprobeText(file: string): Promise<string> {
  return (await run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file])).toString();
}

export interface ProbedStream {
  codec_name: string;
  pix_fmt: string;
  width: number;
  height: number;
  r_frame_rate: string;
  nb_frames?: string;
  color_space?: string;
  color_primaries?: string;
  color_transfer?: string;
  color_range?: string;
  [key: string]: unknown;
}

export async function ffprobeStreams(file: string): Promise<{ streams: ProbedStream[] }> {
  return JSON.parse(await ffprobeText(file));
}

export async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
