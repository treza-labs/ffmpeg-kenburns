#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import {
  DEFAULT_EASE,
  DEFAULT_FPS,
  DEFAULT_MOTION,
  DEFAULT_STRENGTH,
  EASES,
  MAX_STRENGTH,
  MIN_STRENGTH,
  MOTIONS,
  type Ease,
  type Motion,
} from './motion.js';
import { kenBurnsCommand, renderKenBurns } from './render.js';
import { measureFrameDiffs, smoothness } from './measure.js';

const DEFAULT_SIZE = '1920x1080';
const DEFAULT_DURATION = 5;

const HELP = `Usage: ffmpeg-kenburns <image> <output.mp4> [options]

Animates a still with a smooth Ken Burns move (oversampled zoompan).

Options:
  -m, --motion <name>    ${MOTIONS.join(', ')}
                         (default: ${DEFAULT_MOTION})
  -d, --duration <sec>   length in seconds (default: ${DEFAULT_DURATION})
  -s, --size <WxH>       output size (default: ${DEFAULT_SIZE})
  -r, --fps <n>          frame rate (default: ${DEFAULT_FPS})
  -e, --ease <name>      ${EASES.join(', ')} (default: ${DEFAULT_EASE})
      --strength <n>     travel as a fraction of the frame, ${MIN_STRENGTH} to ${MAX_STRENGTH}
                         (default: ${DEFAULT_STRENGTH})
      --crf <n>          x264 quality, lower is better (default: 16)
      --oversample <n>   override the oversample factor; 1 renders the naive,
                         stair-stepping zoompan for comparison
      --ffmpeg <path>    ffmpeg binary (default: ffmpeg on PATH)
  -y, --overwrite        overwrite the output file
      --print            print the ffmpeg command instead of running it
      --measure <video>  print how evenly a video moves, frame to frame, and exit
      --json             with --measure, print the report and the series as JSON
  -h, --help             show this help
  -v, --version          show the version

Example:
  npx ffmpeg-kenburns photo.jpg out.mp4 --motion zoomIn --duration 5 --size 1080x1920 --ease easeInOut
`;

const VALUE_FLAGS: Record<string, string> = {
  '-m': 'motion',
  '--motion': 'motion',
  '-d': 'duration',
  '--duration': 'duration',
  '-s': 'size',
  '--size': 'size',
  '-r': 'fps',
  '--fps': 'fps',
  '-e': 'ease',
  '--ease': 'ease',
  '--strength': 'strength',
  '--crf': 'crf',
  '--oversample': 'oversample',
  '--ffmpeg': 'ffmpeg',
  '--measure': 'measure',
};
const BOOL_FLAGS: Record<string, string> = {
  '-y': 'overwrite',
  '--overwrite': 'overwrite',
  '--print': 'print',
  '--json': 'json',
  '-h': 'help',
  '--help': 'help',
  '-v': 'version',
  '--version': 'version',
};

class UsageError extends Error {}

function parse(argv: string[]): { positional: string[]; values: Record<string, string>; flags: Set<string> } {
  const positional: string[] = [];
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i]!;
    let inline: string | undefined;
    if (arg.startsWith('--') && arg.includes('=')) {
      inline = arg.slice(arg.indexOf('=') + 1);
      arg = arg.slice(0, arg.indexOf('='));
    }
    if (arg in VALUE_FLAGS) {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new UsageError(`${arg} needs a value.`);
      values[VALUE_FLAGS[arg]!] = value;
    } else if (arg in BOOL_FLAGS) {
      flags.add(BOOL_FLAGS[arg]!);
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new UsageError(`Unknown option ${arg}.`);
    } else {
      positional.push(arg);
    }
  }
  return { positional, values, flags };
}

function num(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n)) throw new UsageError(`--${name} must be a number, got "${value}".`);
  return n;
}

function size(value: string): { width: number; height: number } {
  const m = /^(\d+)[x:](\d+)$/i.exec(value.trim());
  if (!m) throw new UsageError(`--size must look like 1080x1920, got "${value}".`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}

const fix = (n: number, d = 2) => (Math.round(n * 10 ** d) / 10 ** d).toFixed(d);

async function main(argv: string[]): Promise<number> {
  const { positional, values, flags } = parse(argv);
  if (flags.has('help')) {
    process.stdout.write(HELP);
    return 0;
  }
  if (flags.has('version')) {
    process.stdout.write(`${version()}\n`);
    return 0;
  }
  const ffmpegPath = values.ffmpeg;

  if (values.measure !== undefined) {
    const diffs = await measureFrameDiffs(values.measure, { ffmpegPath });
    const report = smoothness(diffs);
    if (flags.has('json')) {
      process.stdout.write(`${JSON.stringify({ ...report, diffs }, null, 2)}\n`);
    } else {
      process.stdout.write(
        `${values.measure}: ${report.count} frame differences\n` +
          `  mean ${fix(report.mean)}  min ${fix(report.min)}  max ${fix(report.max)}  (YAVG of tblend difference)\n` +
          `  roughness ${fix(report.roughness, 3)}  cv ${fix(report.cv, 3)}  stalls ${report.stalls}  spikes ${report.spikes}\n`
      );
    }
    return 0;
  }

  if (positional.length !== 2) throw new UsageError('Give an input image and an output file.');
  const [input, output] = positional as [string, string];
  const { width, height } = size(values.size ?? DEFAULT_SIZE);
  const options = {
    input,
    output,
    width,
    height,
    motion: (values.motion ?? DEFAULT_MOTION) as Motion,
    ease: (values.ease ?? DEFAULT_EASE) as Ease,
    duration: num('duration', values.duration, DEFAULT_DURATION),
    fps: num('fps', values.fps, DEFAULT_FPS),
    strength: num('strength', values.strength, DEFAULT_STRENGTH),
    crf: num('crf', values.crf, 16),
    oversample: values.oversample === undefined ? undefined : num('oversample', values.oversample, 4),
    overwrite: flags.has('overwrite'),
    ffmpegPath,
  };

  if (flags.has('print')) {
    process.stdout.write(`${kenBurnsCommand(options)}\n`);
    return 0;
  }
  const result = await renderKenBurns(options);
  process.stdout.write(`${result.output}: ${result.frames} frames, ${width}x${height}, ${options.motion} ${options.ease}\n`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`ffmpeg-kenburns: ${message}\n`);
    const usage = err instanceof UsageError || err instanceof RangeError || err instanceof TypeError;
    if (usage) process.stderr.write('Run ffmpeg-kenburns --help for usage.\n');
    process.exitCode = usage ? 2 : 1;
  }
);
