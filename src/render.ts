/**
 * Turning a move into an ffmpeg command line, and running it.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { frameCount, kenBurnsFilter, resolveMove, type FrameOptions } from './motion.js';

export interface RenderOptions extends FrameOptions {
  /** The still image to animate. */
  input: string;
  /** The video file to write. */
  output: string;
  /** Video encoder. Default 'libx264'. */
  codec?: string;
  /** Encoder quality (lower is better). Default 16. Set null to leave it out. */
  crf?: number | null;
  /** x264/x265 preset, e.g. 'slow'. Left out by default. */
  preset?: string;
  /** true adds -y, false adds -n. Left out by default (ffmpeg then asks). */
  overwrite?: boolean;
}

/**
 * The ffmpeg arguments (argv, without the `ffmpeg` itself) that render a
 * still into a Ken Burns clip. Pass them to spawn/execFile unchanged.
 */
export function kenBurnsArgs(options: RenderOptions): string[] {
  const { input, output } = options;
  if (typeof input !== 'string' || input === '') throw new TypeError('input must be a file path.');
  if (typeof output !== 'string' || output === '') throw new TypeError('output must be a file path.');
  const { duration, fps } = resolveMove(options);
  const filter = kenBurnsFilter(options);
  const crf = options.crf === undefined ? 16 : options.crf;
  const args: string[] = [];
  if (options.overwrite === true) args.push('-y');
  if (options.overwrite === false) args.push('-n');
  args.push('-i', input, '-filter_complex', `[0:v]${filter}[v]`, '-map', '[v]');
  // A frame count rather than -t, so the clip ends exactly on the move's last frame.
  args.push('-frames:v', String(frameCount(duration, fps)));
  args.push('-c:v', options.codec ?? 'libx264');
  if (crf !== null) args.push('-crf', String(crf));
  if (options.preset) args.push('-preset', options.preset);
  args.push(output);
  return args;
}

/** Quote one argument for a POSIX shell, readably. */
export function shellQuote(arg: string): string {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  if (!/["\\$`!]/.test(arg)) return `"${arg}"`;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** The same render as a copy-pasteable shell command. */
export function kenBurnsCommand(options: RenderOptions & { ffmpegPath?: string }): string {
  return [options.ffmpegPath ?? 'ffmpeg', ...kenBurnsArgs(options)].map(shellQuote).join(' ');
}

export interface RunOptions {
  /** ffmpeg binary. Default 'ffmpeg' (found on PATH). */
  ffmpegPath?: string;
  /** Cancels the render. */
  signal?: AbortSignal;
}

export interface RenderResult {
  output: string;
  /** The arguments ffmpeg was run with. */
  args: string[];
  /** Number of frames written. */
  frames: number;
}

/** Run ffmpeg with `args`, resolving with stdout. Rejects with stderr's tail on failure. */
export function runFfmpeg(args: readonly string[], options: RunOptions = {}): Promise<string> {
  const bin = options.ffmpegPath ?? 'ffmpeg';
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        signal: options.signal,
      });
    } catch (err) {
      reject(err);
      return;
    }
    const out: Buffer[] = [];
    let err = '';
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.stderr.on('data', (b: Buffer) => {
      err = (err + b.toString()).slice(-8000);
    });
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') {
        reject(new Error(`ffmpeg was not found ("${bin}"). Install it, or pass ffmpegPath.`));
      } else {
        reject(e);
      }
    });
    child.on('close', (code, signal) => {
      if (code === 0) resolve(Buffer.concat(out).toString());
      else reject(new Error(`ffmpeg exited with ${code ?? signal}${err.trim() ? `:\n${err.trim()}` : ''}`));
    });
  });
}

/**
 * Render a still into a Ken Burns clip with the ffmpeg on PATH (or
 * `ffmpegPath`). Fails if the output exists unless `overwrite` is true.
 */
export async function renderKenBurns(options: RenderOptions & RunOptions): Promise<RenderResult> {
  const args = kenBurnsArgs({ ...options, overwrite: options.overwrite ?? false });
  // Checked here as well as with -n: some ffmpeg builds exit 0 when -n declines.
  if (!options.overwrite && existsSync(options.output)) {
    throw new Error(`${options.output} already exists. Pass overwrite: true (or -y) to replace it.`);
  }
  await runFfmpeg(args, options);
  const { duration, fps } = resolveMove(options);
  return { output: options.output, args, frames: frameCount(duration, fps) };
}
