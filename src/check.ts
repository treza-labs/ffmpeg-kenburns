/**
 * A lint for hand-written ffmpeg commands: find a zoompan that is not
 * oversampled enough to move smoothly, and say what scale would fix it.
 */

import { evenPx, oversampleFactor } from './motion.js';

/**
 * Pre-scale has to reach this multiple of the zoompan output before a move
 * reads smooth. 2x still reverses direction on about one frame in five, 4x is
 * what this package renders, and 3x is the line between them. Large outputs
 * are held only to what oversampleFactor itself allows, so a 4K frame at the
 * capped 2x is not flagged.
 */
const ZOOMPAN_MIN_OVERSAMPLE = 3;

export interface ZoompanUndersample {
  /** The zoompan output size, when its `s=` could be read. */
  output: { width: number; height: number } | null;
  /** How many times larger the pre-scale is than the output; null when there is no scale before zoompan. */
  ratio: number | null;
  /** The pre-scale that would oversample it properly, when the output size is known. */
  suggestedScale: string | null;
}

/**
 * Split a command the way a POSIX shell would (quotes, backslashes, line
 * continuations), without running one. Returns an error for anything only a
 * shell can do (pipes, redirects, `;`, `&&`, `$()`).
 */
export function splitCommand(command: string): string[] | { error: string } {
  const src = command.replace(/\\\r?\n/g, ' ');
  const tokens: string[] = [];
  let cur = '';
  let inToken = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      if (inToken) tokens.push(cur);
      cur = '';
      inToken = false;
      i++;
      continue;
    }
    inToken = true;
    if (ch === "'") {
      const end = src.indexOf("'", i + 1);
      if (end === -1) return { error: 'The command has an unclosed single quote.' };
      cur += src.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let closed = false;
      while (j < src.length) {
        const c = src[j]!;
        if (c === '\\' && j + 1 < src.length && '"\\$`'.includes(src[j + 1]!)) {
          cur += src[j + 1];
          j += 2;
          continue;
        }
        if (c === '"') {
          closed = true;
          break;
        }
        cur += c;
        j++;
      }
      if (!closed) return { error: 'The command has an unclosed double quote.' };
      i = j + 1;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < src.length) cur += src[i + 1];
      i += 2;
      continue;
    }
    if ('|&;<>`'.includes(ch) || (ch === '$' && src[i + 1] === '(')) {
      return { error: `"${ch}" outside quotes: this is a shell feature, not part of an ffmpeg command.` };
    }
    cur += ch;
    i++;
  }
  if (inToken) tokens.push(cur);
  return tokens;
}

/**
 * The first zoompan in an ffmpeg command (a shell-style string, or an argv
 * array) that is not oversampled enough to move smoothly, or null. Reads each
 * filtergraph as text and stays quiet whenever it cannot tell: a zoompan with
 * a scale before it is only flagged when both the scale and zoompan's `s=` are
 * plain pixel sizes.
 */
export function checkZoompan(command: string | readonly string[]): ZoompanUndersample | null {
  let args: readonly string[];
  if (Array.isArray(command)) {
    args = command;
  } else {
    if (typeof command !== 'string') return null;
    // Shell quoting off first, so each filtergraph is one argument.
    const tokens = splitCommand(command);
    args = Array.isArray(tokens) ? tokens : [command];
  }
  for (const arg of args) {
    const found = typeof arg === 'string' && arg.includes('zoompan') ? undersampledInGraph(arg) : null;
    if (found) return found;
  }
  return null;
}

function undersampledInGraph(graph: string): ZoompanUndersample | null {
  const zoompanRe = /(?<![\w-])zoompan\b/g;
  let from = 0;
  for (let m = zoompanRe.exec(graph); m; m = zoompanRe.exec(graph)) {
    const output = zoompanOutputSize(graph.slice(m.index + m[0].length));
    const scaleArgs = lastScaleArgs(graph.slice(from, m.index));
    from = m.index + m[0].length;
    const suggestedScale = output ? oversampledScale(output.width, output.height) : null;
    if (scaleArgs === null) return { output, ratio: null, suggestedScale };
    const scaled = parseScaleSize(scaleArgs);
    if (!output || !scaled) continue;
    const ratios = [
      scaled.width !== undefined ? scaled.width / output.width : null,
      scaled.height !== undefined ? scaled.height / output.height : null,
    ].filter((r): r is number => r !== null);
    if (ratios.length === 0) continue;
    const ratio = Math.min(...ratios);
    const needed = Math.min(ZOOMPAN_MIN_OVERSAMPLE, oversampleFactor(output.width, output.height));
    if (ratio < needed) return { output, ratio, suggestedScale };
  }
  return null;
}

function oversampledScale(width: number, height: number): string {
  const factor = oversampleFactor(width, height);
  return `scale=${evenPx(width * factor)}:${evenPx(height * factor)}:flags=lanczos`;
}

/** The arguments of the last `scale=` filter in a stretch of command, or null. */
function lastScaleArgs(text: string): string | null {
  let last: string | null = null;
  for (const m of text.matchAll(/(?<![\w-])scale=([^,;[\]]*)/g)) last = m[1]!;
  return last;
}

/** zoompan's `s=`/`size=` as pixels, read up to the end of the filter. */
function zoompanOutputSize(rest: string): { width: number; height: number } | null {
  // The filter ends at the first `,` `;` or `[` outside its quoted expressions.
  let end = rest.length;
  let quoted = false;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === "'") quoted = !quoted;
    else if (!quoted && (ch === ',' || ch === ';' || ch === '[')) {
      end = i;
      break;
    }
  }
  const m = /[=:](?:s|size)=(\d+)x(\d+)(?![\w.])/.exec(rest.slice(0, end));
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The pixel width and/or height a scale filter's arguments name. */
function parseScaleSize(args: string): { width?: number; height?: number } | null {
  const px = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) && Number(v) > 0 ? Number(v) : undefined);
  let width: number | undefined;
  let height: number | undefined;
  args.split(':').forEach((part, i) => {
    const eq = part.indexOf('=');
    const key = eq === -1 ? (i === 0 ? 'w' : i === 1 ? 'h' : '') : part.slice(0, eq);
    const value = eq === -1 ? part : part.slice(eq + 1);
    const size = /^(\d+)x(\d+)$/.exec(value);
    if (size && (key === 's' || key === 'size' || (eq === -1 && i === 0))) {
      width = px(size[1]);
      height = px(size[2]);
    } else if (key === 'w' || key === 'width') width = px(value);
    else if (key === 'h' || key === 'height') height = px(value);
  });
  return width === undefined && height === undefined ? null : { width, height };
}

/** A one-line explanation of a checkZoompan finding, for a CLI or a log. */
export function describeUndersample(found: ZoompanUndersample): string {
  const size = found.output ? `${found.output.width}x${found.output.height}` : 'its';
  const why =
    found.ratio === null
      ? 'there is no scale before zoompan'
      : `the still is only ${Math.round(found.ratio * 100) / 100}x its ${size} output`;
  const fix = found.suggestedScale
    ? `Put ${found.suggestedScale} before zoompan (and keep d=1).`
    : 'Scale the still to 4x the zoompan output size with lanczos before zoompan (and keep d=1).';
  return `zoompan will stair-step: ${why}. ${fix}`;
}
