/**
 * A tiny evaluator for the subset of ffmpeg expression syntax the motion
 * builder emits. Test-only.
 *
 * It lets the tests compare what a filter COMPUTES rather than how it is
 * spelled. String equality would fail on a harmless reshuffle and would still
 * pass if a preview and the export drifted apart.
 */

export interface FilterParts {
  scaleW: number;
  scaleH: number;
  z: string;
  x: string;
  y: string;
  outW: number;
  outH: number;
  fps: number;
}

const FILTER_RE =
  /^scale=(\d+):(\d+)(?::flags=\w+)?,zoompan=z='(.*)':x='(.*)':y='(.*)':d=1:s=(\d+)x(\d+):fps=([\d.]+)$/;

/** Parse a motionFilter() result. */
export function parseFilter(filter: string): FilterParts {
  const m = FILTER_RE.exec(filter);
  if (!m) throw new Error(`unparsed motion filter: ${filter}`);
  return {
    scaleW: Number(m[1]),
    scaleH: Number(m[2]),
    z: m[3]!,
    x: m[4]!,
    y: m[5]!,
    outW: Number(m[6]),
    outH: Number(m[7]),
    fps: Number(m[8]),
  };
}

/** Translate one ffmpeg expression into a JS function of (on, iw, ih, zoom). */
export function compile(expr: string): (on: number, iw: number, ih: number, zoom: number) => number {
  const js = expr
    .replace(/\bif\(/g, 'iff(')
    .replace(/\bsin\(/g, 'Math.sin(')
    .replace(/\bcos\(/g, 'Math.cos(')
    .replace(/\bpow\(/g, 'Math.pow(')
    .replace(/\bmin\(/g, 'Math.min(')
    .replace(/\bmax\(/g, 'Math.max(');
  const fn = new Function('on', 'iw', 'ih', 'zoom', 'iff', 'lt', `"use strict"; return (${js});`) as (
    on: number,
    iw: number,
    ih: number,
    zoom: number,
    iff: unknown,
    lt: unknown
  ) => number;
  const iff = (c: boolean, a: number, b: number) => (c ? a : b);
  const lt = (a: number, b: number) => a < b;
  return (on, iw, ih, zoom) => fn(on, iw, ih, zoom, iff, lt);
}

/**
 * The crop window a filter produces at one output frame, in -1..1 offsets from
 * the centre plus the scale. This is the shape the preview also speaks, so the
 * two are directly comparable.
 */
export function windowAt(parts: FilterParts, on: number): { zoom: number; dx: number; dy: number } {
  const iw = parts.scaleW;
  const ih = parts.scaleH;
  const zoom = compile(parts.z)(on, iw, ih, 1);
  const x = compile(parts.x)(on, iw, ih, zoom);
  const y = compile(parts.y)(on, iw, ih, zoom);
  const spanX = iw - iw / zoom;
  const spanY = ih - ih / zoom;
  return {
    zoom,
    dx: spanX === 0 ? 0 : x / (spanX / 2) - 1,
    dy: spanY === 0 ? 0 : y / (spanY / 2) - 1,
  };
}
