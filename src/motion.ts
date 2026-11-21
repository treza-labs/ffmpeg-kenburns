/**
 * Ken Burns moves for FFmpeg's zoompan filter.
 *
 * A still held on screen reads as a slideshow; a slow push or drift across it
 * reads as camera. Two things make zoompan do that badly by default:
 *
 *  - zoompan quantises its x/y window origin AND the window size to whole
 *    INPUT pixels (int truncation, then a chroma-grid mask), and resamples the
 *    window with a plain integer-anchored sws_scale. So the frame it reads from
 *    sets the finest step a move can take: at output resolution a slow push
 *    stair-steps, and at 2x it still reverses direction on roughly one frame
 *    in five (a 0.1 push over 4 s moves an edge ~0.35 px/frame, against a
 *    0.5 px quantum). Oversampling to 4x first brings the quantum down to a
 *    quarter output pixel, below the per-frame travel of any realistic move,
 *    and measured per-frame motion is then even. The intermediate is sized
 *    from the OUTPUT frame (never `iw*4`) so it stays predictable for any
 *    source, and its long side is capped so a 4K output does not balloon
 *    memory. See oversampleFactor.
 *  - zoompan's `d` is frames emitted PER INPUT FRAME and defaults to 90. The
 *    filters here hand it a stream that is already the right length, so it is
 *    pinned to 1 or every frame would be held for three seconds.
 *
 * Easing shapes the move without changing where it starts or ends. A linear
 * ramp reads as a slider being dragged; a real operator accelerates out of
 * rest and settles into the final framing, which is what `easeInOut` does and
 * why it is the one to reach for on a push that has to read as camera.
 * `easeOut` covers most of the travel early and drifts to a stop.
 */

export type Motion =
  | 'none'
  | 'zoomIn'
  | 'zoomOut'
  | 'panLeft'
  | 'panRight'
  | 'panUp'
  | 'panDown'
  | 'handheld'
  | 'reframe';

/**
 * How the travel is distributed across the clip. Endpoints are identical for
 * all three; only the speed along the way differs.
 */
export type Ease = 'linear' | 'easeOut' | 'easeInOut';

export const MOTIONS: readonly Motion[] = [
  'zoomIn',
  'zoomOut',
  'panLeft',
  'panRight',
  'panUp',
  'panDown',
  'handheld',
  'reframe',
  'none',
];

export const EASES: readonly Ease[] = ['linear', 'easeOut', 'easeInOut'];

export const DEFAULT_MOTION: Motion = 'zoomIn';
export const DEFAULT_EASE: Ease = 'linear';
/** Travel as a fraction of the frame: 0.12 pushes in 12% over the clip. */
export const DEFAULT_STRENGTH = 0.12;
export const MIN_STRENGTH = 0.02;
export const MAX_STRENGTH = 0.6;
export const DEFAULT_FPS = 30;
/** Under a handful of frames the expressions divide by ~0 and the move pops. */
export const MIN_FRAMES = 4;

/** What a move does over time. Size-independent. */
export interface MoveOptions {
  /** Default 'zoomIn'. */
  motion?: Motion;
  /** Default 'linear'. */
  ease?: Ease;
  /** Travel as a fraction of the frame, 0.02 to 0.6. Default 0.12. */
  strength?: number;
  /** Output frame rate. Default 30. */
  fps?: number;
  /** Length of the clip in seconds. */
  duration: number;
}

/** A move rendered into a frame of a given size. */
export interface FrameOptions extends MoveOptions {
  /** Output width in pixels. */
  width: number;
  /** Output height in pixels. */
  height: number;
  /**
   * Override the oversample factor (an integer, 1 to 8). Leave it unset: the
   * default is 4x, stepping down to 2x for very large outputs. 1 reproduces
   * the naive, stair-stepping zoompan, which is only useful for comparison.
   */
  oversample?: number;
}

export function isMotion(v: unknown): v is Motion {
  return typeof v === 'string' && (MOTIONS as readonly string[]).includes(v);
}

export function isEase(v: unknown): v is Ease {
  return typeof v === 'string' && (EASES as readonly string[]).includes(v);
}

/** Options with defaults applied, or a TypeError/RangeError naming the bad one. */
export function resolveMove(options: MoveOptions): Required<MoveOptions> {
  const motion = options.motion ?? DEFAULT_MOTION;
  if (!isMotion(motion)) {
    throw new TypeError(`Unknown motion "${String(motion)}". Use one of: ${MOTIONS.join(', ')}.`);
  }
  const ease = options.ease ?? DEFAULT_EASE;
  if (!isEase(ease)) {
    throw new TypeError(`Unknown ease "${String(ease)}". Use one of: ${EASES.join(', ')}.`);
  }
  const strength = options.strength ?? DEFAULT_STRENGTH;
  if (typeof strength !== 'number' || !Number.isFinite(strength) || strength < MIN_STRENGTH || strength > MAX_STRENGTH) {
    throw new RangeError(`strength must be a number from ${MIN_STRENGTH} to ${MAX_STRENGTH}, got ${String(strength)}.`);
  }
  const fps = options.fps ?? DEFAULT_FPS;
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`fps must be a positive number, got ${String(fps)}.`);
  }
  const duration = options.duration;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(`duration must be a positive number of seconds, got ${String(duration)}.`);
  }
  return { motion, ease, strength, fps, duration };
}

function resolveSize(width: number, height: number): { width: number; height: number } {
  for (const [name, v] of [
    ['width', width],
    ['height', height],
  ] as const) {
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.round(v) < 2) {
      throw new RangeError(`${name} must be a number of pixels (2 or more), got ${String(v)}.`);
    }
  }
  return { width: Math.round(width), height: Math.round(height) };
}

/** Number of frames a clip of `duration` seconds has at `fps`. */
export function frameCount(duration: number, fps: number): number {
  return Math.round(duration * fps);
}

/**
 * How much larger than the output frame the still is scaled before zoompan
 * crops into it. 4x measured even on line art at 1080p (see the header note);
 * 2x is the floor the cap falls back to for very large outputs.
 */
const OVERSAMPLE_FACTOR = 4;
const OVERSAMPLE_MIN_FACTOR = 2;
/**
 * Longest side the intermediate may reach. 7680 keeps a 1080x1920 or
 * 1920x1080 output at the full 4x while a 4K output drops to 2x rather than
 * quadrupling the memory each in-flight frame takes.
 */
export const OVERSAMPLE_MAX_SIDE = 7680;

/**
 * Integer oversample factor for an output frame: 4x when the long side allows
 * it, stepping down (never below 2x) so the intermediate's long side stays
 * within OVERSAMPLE_MAX_SIDE.
 */
export function oversampleFactor(width: number, height: number): number {
  const longSide = Math.max(Math.round(width), Math.round(height), 1);
  const fits = Math.floor(OVERSAMPLE_MAX_SIDE / longSide);
  return Math.max(OVERSAMPLE_MIN_FACTOR, Math.min(OVERSAMPLE_FACTOR, fits));
}

function resolveOversample(override: number | undefined, width: number, height: number): number {
  if (override === undefined) return oversampleFactor(width, height);
  if (!Number.isInteger(override) || override < 1 || override > 8) {
    throw new RangeError(`oversample must be an integer from 1 to 8, got ${String(override)}.`);
  }
  return override;
}

/** The next even number at or above n. 4:2:0 frames need even sizes. */
export const evenPx = (n: number) => n + (n % 2);

/**
 * The eased progress as an ffmpeg expression, wrapping a raw 0..1 progress
 * expression. Linear returns it untouched.
 */
export function easeExpression(progress: string, ease: Ease): string {
  switch (ease) {
    case 'easeOut':
      // Cubic ease-out.
      return `(1-pow(1-(${progress}),3))`;
    case 'easeInOut':
      // Cubic ease-in-out: accelerate out of rest, decelerate into the end.
      return `(if(lt(${progress},0.5),4*pow(${progress},3),1-pow(2-2*(${progress}),3)/2))`;
    default:
      return progress;
  }
}

/** The same curves in JS, so a preview can match the export. */
export function easeProgress(progress: number, ease: Ease): number {
  const p = Math.min(Math.max(progress, 0), 1);
  switch (ease) {
    case 'easeOut':
      return 1 - Math.pow(1 - p, 3);
    case 'easeInOut':
      return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(2 - 2 * p, 3) / 2;
    default:
      return p;
  }
}

/**
 * The wandering moves hold a fixed crop and move it around inside the frame
 * on both axes, instead of travelling once from one edge to the other. Both
 * are deterministic: the same clip renders the same wander every time, and a
 * preview can walk the identical path, so nothing here needs a seed.
 *
 *  - `handheld` sums two sine waves per axis at frequencies that do not share
 *    a common period, so the drift never visibly loops. It reads as an
 *    operator holding the camera rather than as an effect. The waves are slow
 *    on purpose: the primary takes over 20 seconds to come round and the
 *    secondary about 10, so a typical shot sees a fraction of a cycle and
 *    simply drifts. What the eye judges is not the period but the SPEED those
 *    periods produce, so the tuning is pinned by HANDHELD_MAX_SPEED and
 *    checked by a test. Both axes start at the centre, so the opening framing
 *    is always the true one.
 *  - `reframe` snaps to a new part of the frame every so often and settles
 *    into it, the restless look reality TV and podcast clips use to keep a
 *    locked-off shot alive. Positions and gaps walk two lists of different
 *    lengths, so the combination takes 24 steps to repeat.
 */

/** Positions the restless reframe visits, as -1..1 offsets from the centre. */
export const REFRAME_POSITIONS: ReadonlyArray<readonly [number, number]> = [
  [-0.85, 0.25],
  [0.7, -0.45],
  [-0.35, -0.9],
  [0.9, 0.55],
  [-0.7, 0.8],
  [0.25, -0.7],
  [-0.95, -0.3],
  [0.55, 0.9],
];
/** Multipliers on the base gap, so the cadence does not tick like a metronome. */
export const REFRAME_GAPS: readonly number[] = [1, 0.72, 1.28, 0.85, 1.15, 0.65];
/** Base seconds between reframes. */
export const REFRAME_EVERY_SEC = 0.9;
/** How long a reframe takes to settle into its new position. */
export const REFRAME_SETTLE_SEC = 0.35;
/** Nested-if depth the reframe expressions are allowed to reach. */
export const REFRAME_MAX_STEPS = 64;

export interface ReframeStep {
  /** Second the move to this position begins. */
  at: number;
  /** Target offsets from the centre, each -1..1. */
  dx: number;
  dy: number;
}

/**
 * Where the restless reframe goes and when. The clip opens centred; the
 * returned steps are the moves away from that.
 */
export function reframeSteps(durationSec: number): ReframeStep[] {
  const steps: ReframeStep[] = [];
  if (!Number.isFinite(durationSec) || durationSec <= 0) return steps;
  let at = 0;
  for (let i = 0; i < REFRAME_MAX_STEPS; i++) {
    at += REFRAME_EVERY_SEC * REFRAME_GAPS[i % REFRAME_GAPS.length]!;
    // A move that cannot finish before the clip ends reads as a lurch, so the
    // walk stops rather than starting one it has no room for.
    if (at + REFRAME_SETTLE_SEC >= durationSec) break;
    const [dx, dy] = REFRAME_POSITIONS[i % REFRAME_POSITIONS.length]!;
    steps.push({ at: Math.round(at * 1000) / 1000, dx, dy });
  }
  return steps;
}

/** [weight, frequency in Hz, phase] per wave, per axis. */
export const HANDHELD_WAVES: Record<'x' | 'y', ReadonlyArray<readonly [number, number, number]>> = {
  // The weights sum to 1 on each axis, which keeps the window inside the
  // frame at its furthest excursion. Phases are chosen so the two waves on an
  // axis pull APART at t=0 rather than adding; starting both at phase 0 made
  // the drift cross half the frame's slack in 0.54 s, which reads as a shove.
  x: [
    [0.72, 0.04, 0],
    [0.28, 0.095, Math.PI],
  ],
  y: [
    [0.72, 0.047, Math.PI],
    [0.28, 0.106, 0],
  ],
};

/** Fastest the float is allowed to travel, in frame-slack per second. */
export const HANDHELD_MAX_SPEED = 0.4;

/** The handheld drift at a given second, as -1..1 offsets from the centre. */
export function handheldOffset(timeSec: number): { dx: number; dy: number } {
  const t = Number.isFinite(timeSec) ? timeSec : 0;
  const tau = Math.PI * 2;
  const axis = (waves: ReadonlyArray<readonly [number, number, number]>) =>
    waves.reduce((sum, [w, f, phase]) => sum + w * Math.sin(tau * f * t + phase), 0);
  return { dx: axis(HANDHELD_WAVES.x), dy: axis(HANDHELD_WAVES.y) };
}

/** Where the restless reframe sits at a given second. */
export function reframeOffsetAt(timeSec: number, durationSec: number): { dx: number; dy: number } {
  const steps = reframeSteps(durationSec);
  let from = { dx: 0, dy: 0 };
  for (const step of steps) {
    if (timeSec < step.at) return from;
    const prog = Math.min(Math.max((timeSec - step.at) / REFRAME_SETTLE_SEC, 0), 1);
    const eased = 1 - Math.pow(1 - prog, 3);
    const at = { dx: from.dx + (step.dx - from.dx) * eased, dy: from.dy + (step.dy - from.dy) * eased };
    if (prog < 1) return at;
    from = { dx: step.dx, dy: step.dy };
  }
  return from;
}

const fmt3 = (n: number) => String(Math.round(n * 1000) / 1000);
/**
 * Trig constants need more than three decimals. At three, a phase of pi is
 * emitted as 3.142, whose sine is -4e-4 rather than 0, and the export parts
 * company with its JS twin in the fourth decimal.
 */
const fmt9 = (n: number) => String(Math.round(n * 1e9) / 1e9);

/**
 * A -1..1 offset expression turned into a zoompan window coordinate. -1 puts
 * the window against the low edge, 0 centres it, 1 against the high edge. The
 * held crop is what creates the slack it moves inside.
 */
function offsetToWindow(offset: string, axis: 'x' | 'y'): string {
  const dim = axis === 'x' ? 'iw' : 'ih';
  if (offset === '0') return `${dim}/2-(${dim}/zoom/2)`;
  return `(${dim}-${dim}/zoom)/2*(1+${offset})`;
}

/** The handheld drift as an ffmpeg expression over the frame index. */
function handheldExpression(axis: 'x' | 'y', fps: number): string {
  const t = `(on/${fmt3(fps)})`;
  const tau = fmt9(Math.PI * 2);
  // Read from the same table handheldOffset uses, so the two cannot drift apart.
  let sum = '';
  for (const [w, f, phase] of HANDHELD_WAVES[axis]) {
    // A phase of pi is a sign flip. Writing it that way is exact and shorter.
    const flipped = Math.abs(phase - Math.PI) < 1e-9;
    const rest = flipped || phase === 0 ? '' : `+${fmt9(phase)}`;
    const body = `${fmt9(w)}*sin(${tau}*${fmt9(f)}*${t}${rest})`;
    sum += (sum === '' ? (flipped ? '-' : '') : flipped ? '-' : '+') + body;
  }
  return `(${sum})`;
}

/**
 * The restless reframe as a nested-if expression: hold a position, then ease
 * into the next over REFRAME_SETTLE_SEC.
 */
function reframeExpression(steps: ReframeStep[], axis: 'x' | 'y', fps: number): string {
  const key = axis === 'x' ? 'dx' : 'dy';
  const startOf = (k: number) => (k === 0 ? 0 : steps[k - 1]![key]);
  // Seconds, never frames. Quantising the step time or the settle length to
  // whole frames would put the export a few hundredths ahead of a preview in
  // the middle of a move, which is exactly where the eye is.
  const t = `(on/${fmt3(fps)})`;
  const segment = (k: number) => {
    const from = startOf(k);
    const to = steps[k]![key];
    if (from === to) return fmt3(to);
    // Cubic ease-out from `from` to `to`, clamped so it holds after it lands.
    const prog = `min((${t}-${fmt3(steps[k]!.at)})/${REFRAME_SETTLE_SEC},1)`;
    return `(${fmt3(from)}+(${fmt3(to - from)})*(1-pow(1-${prog},3)))`;
  };
  let expr = segment(steps.length - 1);
  for (let k = steps.length - 1; k >= 0; k--) {
    const before = k === 0 ? '0' : segment(k - 1);
    expr = `if(lt(${t},${fmt3(steps[k]!.at)}),${before},${expr})`;
  }
  return `(${expr})`;
}

/**
 * One animated value, as the pair that must never disagree: the ffmpeg
 * expression that renders it, and the JS that previews it. They are produced
 * at the same site so they cannot drift apart.
 */
export interface MotionChannel {
  /** ffmpeg expression over `on`, the output frame index. */
  expr: string;
  /** The same value at a fraction (0..1) of the way through the clip. */
  at: (progress: number) => number;
}

/**
 * Everything a move does to a clip: how far the crop is scaled in, and where
 * that window sits, as -1..1 offsets from the centre on each axis.
 */
export interface MotionChannels {
  zoom: MotionChannel;
  dx: MotionChannel;
  dy: MotionChannel;
}

const constantChannel = (v: number): MotionChannel => ({ expr: fmt9(v), at: () => v });
const STILL = constantChannel(0);

/**
 * The channels a move produces, or null when it should sit still ('none', or
 * a reframe too short to land a single step). `fps` only shapes the
 * expressions; `at` never reads it.
 */
export function motionChannels(options: MoveOptions): MotionChannels | null {
  const { motion, ease, strength: a, fps, duration } = resolveMove(options);
  if (motion === 'none') return null;

  const frames = frameCount(duration, fps);
  // Progress across the clip, 0..1. The ease reshapes it in place, so the
  // endpoints hold whichever curve is picked.
  const pExpr = easeExpression(`on/${frames - 1}`, ease);
  const pAt = (progress: number) => easeProgress(progress, ease);
  // The wanders are laid out in seconds, so they convert progress themselves.
  const seconds = (progress: number) => Math.min(Math.max(progress, 0), 1) * duration;
  const held = constantChannel(1 + a);

  switch (motion) {
    case 'zoomIn':
      return {
        zoom: { expr: `1+${a}*${pExpr}`, at: (p) => 1 + a * pAt(p) },
        dx: STILL,
        dy: STILL,
      };
    case 'zoomOut':
      return {
        zoom: { expr: `${1 + a}-${a}*${pExpr}`, at: (p) => 1 + a - a * pAt(p) },
        dx: STILL,
        dy: STILL,
      };
    case 'handheld':
      return {
        zoom: held,
        dx: { expr: handheldExpression('x', fps), at: (p) => handheldOffset(seconds(p)).dx },
        dy: { expr: handheldExpression('y', fps), at: (p) => handheldOffset(seconds(p)).dy },
      };
    case 'reframe': {
      const steps = reframeSteps(duration);
      // Too short to land even one reframe: leave the shot alone rather than
      // crop in for a move that never arrives.
      if (steps.length === 0) return null;
      return {
        zoom: held,
        dx: { expr: reframeExpression(steps, 'x', fps), at: (p) => reframeOffsetAt(seconds(p), duration).dx },
        dy: { expr: reframeExpression(steps, 'y', fps), at: (p) => reframeOffsetAt(seconds(p), duration).dy },
      };
    }
    default: {
      // Pans hold a fixed crop and slide it from one edge to the other, so the
      // framing stays tight enough for the move to be visible at all.
      const toHigh: MotionChannel = { expr: `2*${pExpr}-1`, at: (p) => 2 * pAt(p) - 1 };
      const toLow: MotionChannel = { expr: `1-2*${pExpr}`, at: (p) => 1 - 2 * pAt(p) };
      if (motion === 'panLeft') return { zoom: held, dx: toLow, dy: STILL };
      if (motion === 'panRight') return { zoom: held, dx: toHigh, dy: STILL };
      if (motion === 'panUp') return { zoom: held, dx: STILL, dy: toLow };
      return { zoom: held, dx: STILL, dy: toHigh };
    }
  }
}

interface Stage {
  /** Output size. */
  width: number;
  height: number;
  /** Oversampled intermediate size. */
  ow: number;
  oh: number;
  fps: number;
  frames: number;
  /** The zoompan filter, or null when the clip sits still. */
  zoompan: string | null;
}

function motionStage(options: FrameOptions): Stage {
  const move = resolveMove(options);
  const { width, height } = resolveSize(options.width, options.height);
  const frames = frameCount(move.duration, move.fps);
  const factor = resolveOversample(options.oversample, width, height);
  // The chain runs in 4:2:0, so the intermediate must stay even-sized (an odd
  // width with a 3x factor would otherwise force a format renegotiation).
  const ow = evenPx(width * factor);
  const oh = evenPx(height * factor);
  const base = { width, height, ow, oh, fps: move.fps, frames };

  const channels = frames < MIN_FRAMES ? null : motionChannels(move);
  if (!channels) return { ...base, zoompan: null };
  return {
    ...base,
    zoompan:
      `zoompan=z='${channels.zoom.expr}':` +
      `x='${offsetToWindow(channels.dx.expr, 'x')}':` +
      `y='${offsetToWindow(channels.dy.expr, 'y')}':` +
      `d=1:s=${width}x${height}:fps=${move.fps}`,
  };
}

/**
 * Just the zoompan filter for a move, reading from a frame `oversample` times
 * the output size (you supply that scale). Empty string when the clip should
 * sit still.
 */
export function zoompanFilter(options: FrameOptions): string {
  return motionStage(options).zoompan ?? '';
}

/**
 * The filter chain that animates a stream that is ALREADY `width`x`height`:
 * an oversampling lanczos scale, then zoompan back down to the same size,
 * one frame out per frame in. Pass the stream's own rate as `fps`. Empty
 * string when the clip should sit still. Use kenBurnsFilter for a still of
 * any size or shape.
 */
export function motionFilter(options: FrameOptions): string {
  const stage = motionStage(options);
  return stage.zoompan ? `scale=${stage.ow}:${stage.oh}:flags=lanczos,${stage.zoompan}` : '';
}

/**
 * The full filter chain for a single still image of any size or shape:
 * cover-fit it straight to the oversampled size with lanczos, repeat that one
 * scaled frame with `loop` once per output frame, run the zoompan move down to
 * `width`x`height`, and finish as yuv420p. Feed it one image (`-i photo.jpg`,
 * no `-loop 1`). The stream it produces ends after exactly
 * frameCount(duration, fps) frames, so it can feed xfade or concat directly.
 *
 * The still is decoded and scaled once. `-loop 1` would decode and rescale it
 * for every output frame: the same pixels, about twice as slow (2.2x on a
 * 12 MP JPEG into 1080x1920).
 *
 * zoompan runs in 4:4:4. In 4:2:0 it also snaps the window origin to the
 * chroma grid, every second pixel, which doubles the step the oversample just
 * shrank. The final format=yuv420p is unchanged.
 */
export function kenBurnsFilter(options: FrameOptions): string {
  const stage = motionStage(options);
  const fit = (fw: number, fh: number) =>
    `scale=${fw}:${fh}:force_original_aspect_ratio=increase:flags=lanczos,crop=${fw}:${fh}`;
  const w = evenPx(stage.width);
  const h = evenPx(stage.height);
  // The first frame plus frames-1 repeats.
  const repeat = `loop=loop=${Math.max(stage.frames - 1, 0)}:size=1`;
  if (stage.zoompan && w === stage.width && h === stage.height) {
    return `${fit(stage.ow, stage.oh)},format=yuv444p,${repeat},${stage.zoompan},setsar=1,format=yuv420p`;
  }
  if (stage.zoompan) {
    // An odd output size cannot be encoded as 4:2:0; render one pixel larger.
    return kenBurnsFilter({ ...options, width: w, height: h });
  }
  // Static: same pipeline with the window held, so timing matches a move.
  return (
    `${fit(w, h)},${repeat},` +
    `zoompan=z='1':x='0':y='0':d=1:s=${w}x${h}:fps=${stage.fps},setsar=1,format=yuv420p`
  );
}

/**
 * A zoom about the frame centre that follows `zoom`, any ffmpeg expression
 * (in `on`, `it`, `time`...) that stays >= 1, oversampled like the moves above
 * and emitted at `width`x`height`, one frame out per frame in. For curves the
 * presets do not cover.
 */
export function oversampledZoomFilter(params: {
  width: number;
  height: number;
  fps: number | string;
  zoom: string;
  factor?: number;
  flags?: string;
}): string {
  const { width: w, height: h } = resolveSize(params.width, params.height);
  const factor = resolveOversample(params.factor, w, h);
  const flags = params.flags ?? 'lanczos';
  return (
    `scale=${evenPx(w * factor)}:${evenPx(h * factor)}:flags=${flags},` +
    `zoompan=z='${params.zoom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${w}x${h}:fps=${params.fps}`
  );
}

/**
 * A CSS transform that approximates the same move at `progress` (0..1), for a
 * browser preview of an `object-fit: cover` image. Matches direction and
 * travel, so what you scrub is what you export. Undefined when nothing moves.
 */
export function previewTransform(options: MoveOptions, progress: number): string | undefined {
  const move = resolveMove(options);
  if (move.motion === 'none') return undefined;
  const a = move.strength;
  const channels = motionChannels(move);
  // A reframe too short to land a step renders still, so it previews still.
  if (!channels) return undefined;
  const p = Math.min(Math.max(progress, 0), 1);
  const zoom = channels.zoom.at(p);
  const dx = channels.dx.at(p);
  const dy = channels.dy.at(p);
  if (dx === 0 && dy === 0) return `scale(${zoom})`;
  // An offset of +1 means the window sits against the high edge, so the
  // picture has to move the other way by half the slack.
  const shift = (v: number) => (-v * (a / 2) * 100).toFixed(3);
  return `scale(${zoom}) translateX(${shift(dx)}%) translateY(${shift(dy)}%)`;
}
