// ffmpeg and ffprobe helpers shared by the trailer edit and mix.
import { spawn } from 'node:child_process';

export interface FfmpegOptions {
  /** Called with the key/value pairs of each `-progress` block (frame, out_time_us, speed...). */
  onProgress?: (kv: Record<string, string>) => void;
  /** Return the full stderr as well as stdout (loudness measurements print there). */
  cwd?: string;
}

export interface Ran { stdout: string; stderr: string }

/** Runs ffmpeg (or ffprobe, `file`) and resolves when it exits 0; rejects with the tail of stderr otherwise. */
export function runTool(file: string, args: string[], o: FfmpegOptions = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const full = file === 'ffmpeg' ? ['-hide_banner', '-nostdin', '-y', ...(o.onProgress ? ['-progress', 'pipe:1', '-nostats'] : []), ...args] : args;
    const child = spawn(file, full, { cwd: o.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    let block: Record<string, string> = {};
    child.stdout.on('data', (d: Buffer) => {
      if (!o.onProgress) {
        stdout += d.toString();
        return;
      }
      for (const line of d.toString().split('\n')) {
        const eq = line.indexOf('=');
        if (eq < 0) continue;
        block[line.slice(0, eq)] = line.slice(eq + 1).trim();
        if (line.startsWith('progress=')) {
          o.onProgress(block);
          block = {};
        }
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 4_000_000) stderr = stderr.slice(-2_000_000);
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${file} exited with ${code}: ${stderr.trim().split('\n').slice(-8).join(' | ')}`));
    });
  });
}

export const ffmpeg = (args: string[], o?: FfmpegOptions): Promise<Ran> => runTool('ffmpeg', args, o);

/** `ffprobe -of json` with the given selection arguments. */
export async function ffprobeJson<T = Record<string, unknown>>(file: string, ...select: string[]): Promise<T> {
  const { stdout } = await runTool('ffprobe', ['-v', 'error', ...select, '-of', 'json', file]);
  return JSON.parse(stdout) as T;
}

/** Duration of a media file in seconds, from the container. */
export async function durationOf(file: string): Promise<number> {
  const j = await ffprobeJson<{ format: { duration: string } }>(file, '-show_entries', 'format=duration');
  return Number(j.format.duration);
}

/** `a/b` as a number. */
export function ratio(r: string): number {
  const [a, b] = r.split('/').map(Number);
  return b ? a / b : a;
}

/** A readable `3m 12s`. */
export function hms(seconds: number): string {
  const s = Math.round(seconds);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}
