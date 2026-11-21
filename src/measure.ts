/**
 * Measuring how evenly a clip moves.
 *
 * Each frame is differenced against the one before it
 * (`tblend=all_mode=difference`), and `signalstats` reports the mean luma of
 * that difference (YAVG). For a steady move over a detailed picture the series
 * is even: every frame changes by about as much as its neighbours. A
 * stair-stepping zoompan shows up as frames that barely change (stalls,
 * YAVG near 0) followed by frames that catch up all at once (spikes).
 */

import { runFfmpeg, type RunOptions } from './render.js';

/** The filter the measurement runs. Prints one YAVG per frame pair to stdout. */
export const FRAME_DIFF_FILTER =
  'tblend=all_mode=difference,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-';

/**
 * Per-frame difference series of a video: element i is the mean luma
 * difference between frame i+1 and frame i (0 to 255 for 8-bit video).
 */
export async function measureFrameDiffs(video: string, options: RunOptions = {}): Promise<number[]> {
  const stdout = await runFfmpeg(['-i', video, '-map', '0:v:0', '-vf', FRAME_DIFF_FILTER, '-f', 'null', '-'], options);
  const diffs: number[] = [];
  for (const m of stdout.matchAll(/lavfi\.signalstats\.YAVG=([\d.eE+-]+)/g)) diffs.push(Number(m[1]));
  return diffs;
}

export interface SmoothnessReport {
  /** Number of frame differences (one fewer than the frames). */
  count: number;
  mean: number;
  min: number;
  max: number;
  /** Standard deviation over mean. Low for a steady move; eases raise it. */
  cv: number;
  /**
   * Mean distance of each difference from the average of its two neighbours,
   * over the mean difference. Ignores slow changes in speed (so eases score
   * low too) and catches frame-to-frame unevenness. 0 is perfectly even.
   */
  roughness: number;
  /** Frames that moved less than `stallBelow` of their neighbourhood's mean. */
  stalls: number;
  /** Frames that moved more than `spikeAbove` times their neighbourhood's mean. */
  spikes: number;
}

export interface SmoothnessOptions {
  /** Frames either side that make up a frame's neighbourhood. Default 4. */
  radius?: number;
  /** Default 0.5. */
  stallBelow?: number;
  /** Default 1.5. */
  spikeAbove?: number;
}

/** Summarise a difference series from measureFrameDiffs. */
export function smoothness(diffs: readonly number[], options: SmoothnessOptions = {}): SmoothnessReport {
  const radius = options.radius ?? 4;
  const stallBelow = options.stallBelow ?? 0.5;
  const spikeAbove = options.spikeAbove ?? 1.5;
  const n = diffs.length;
  if (n === 0) return { count: 0, mean: 0, min: 0, max: 0, cv: 0, roughness: 0, stalls: 0, spikes: 0 };

  const mean = diffs.reduce((s, d) => s + d, 0) / n;
  const variance = diffs.reduce((s, d) => s + (d - mean) ** 2, 0) / n;
  const cv = mean > 0 ? Math.sqrt(variance) / mean : 0;

  let rough = 0;
  for (let i = 1; i < n - 1; i++) rough += Math.abs(diffs[i]! - (diffs[i - 1]! + diffs[i + 1]!) / 2);
  const roughness = n > 2 && mean > 0 ? rough / (n - 2) / mean : 0;

  let stalls = 0;
  let spikes = 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let k = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(n - 1, i + radius); j++) {
      sum += diffs[j]!;
      k++;
    }
    const local = sum / k;
    // A neighbourhood that is not moving at all has nothing to compare against.
    if (local < 1e-3) continue;
    if (diffs[i]! < stallBelow * local) stalls++;
    else if (diffs[i]! > spikeAbove * local) spikes++;
  }

  return { count: n, mean, min: Math.min(...diffs), max: Math.max(...diffs), cv, roughness, stalls, spikes };
}
