/**
 * Renders real clips with the ffmpeg on PATH and measures them. Skipped when
 * ffmpeg is not installed.
 *
 * Each clip is 2 s at 24 fps and 270x480, small enough to be quick and small
 * enough that zoompan's whole-pixel steps are a large share of each frame's
 * travel. The naive render is the same filter with no oversample.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  kenBurnsFilter,
  measureFrameDiffs,
  renderKenBurns,
  runFfmpeg,
  smoothness,
  type Motion,
  type SmoothnessReport,
} from '../src/index.js';

function has(bin: string): boolean {
  try {
    execFileSync(bin, ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const hasFfmpeg = has('ffmpeg');
const card = new URL('../docs/test-card.png', import.meta.url).pathname;
const clip = { width: 270, height: 480, fps: 24, duration: 2, strength: 0.1 };
const dir = hasFfmpeg ? mkdtempSync(join(tmpdir(), 'kenburns-test-')) : '';
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function renderAndMeasure(motion: Motion, oversample?: number): Promise<{ file: string; diffs: number[]; report: SmoothnessReport }> {
  const file = join(dir, `${motion}-${oversample ?? 'default'}.mp4`);
  await renderKenBurns({ input: card, output: file, motion, oversample, overwrite: true, ...clip });
  const diffs = await measureFrameDiffs(file);
  return { file, diffs, report: smoothness(diffs) };
}

const fmt = (r: SmoothnessReport) =>
  `roughness ${r.roughness.toFixed(3)}, cv ${r.cv.toFixed(3)}, stalls ${r.stalls}, spikes ${r.spikes}, ` +
  `min ${r.min.toFixed(2)}, mean ${r.mean.toFixed(2)}, max ${r.max.toFixed(2)}`;

describe.skipIf(!hasFfmpeg)('rendering with ffmpeg', () => {
  for (const motion of ['zoomIn', 'panRight'] as const) {
    it(`renders ${motion} evenly, and evener than naive zoompan`, async () => {
      const fixed = await renderAndMeasure(motion);
      const naive = await renderAndMeasure(motion, 1);
      console.log(`${motion} 4x:    ${fmt(fixed.report)}\n${motion} naive: ${fmt(naive.report)}`);

      // 48 frames, so 47 differences: d=1 and the frame cap both held.
      expect(fixed.diffs).toHaveLength(clip.fps * clip.duration - 1);
      expect(naive.diffs).toHaveLength(clip.fps * clip.duration - 1);

      // Every frame moves, and no frame catches up on the ones before it.
      expect(fixed.report.stalls).toBe(0);
      expect(fixed.report.spikes).toBe(0);
      expect(fixed.report.min).toBeGreaterThan(0.5 * fixed.report.mean);
      expect(fixed.report.roughness).toBeLessThan(0.2);

      // The naive render stair-steps: frames that stand still or jump.
      expect(naive.report.stalls + naive.report.spikes).toBeGreaterThan(0);
      expect(naive.report.roughness).toBeGreaterThan(2 * fixed.report.roughness);
    }, 60_000);
  }

  it.skipIf(!has('ffprobe'))('writes the requested size, rate and length', async () => {
    const { file } = await renderAndMeasure('panUp');
    const probe = execFileSync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=width,height,r_frame_rate,nb_read_frames,pix_fmt', '-of', 'json', file],
      { encoding: 'utf8' }
    );
    const stream = (JSON.parse(probe) as { streams: Record<string, unknown>[] }).streams[0];
    expect(stream).toMatchObject({ width: 270, height: 480, r_frame_rate: '24/1', nb_read_frames: '48', pix_fmt: 'yuv420p' });
  }, 60_000);

  it('ends each clip on its own, so two can feed xfade without a frame cap', async () => {
    const a = kenBurnsFilter({ ...clip, motion: 'zoomIn' });
    const b = kenBurnsFilter({ ...clip, motion: 'panLeft' });
    const file = join(dir, 'xfade.mp4');
    await runFfmpeg([
      '-y', '-i', card, '-i', card,
      '-filter_complex', `[0:v]${a}[a];[1:v]${b}[b];[a][b]xfade=transition=fade:duration=0.5:offset=1.5[v]`,
      '-map', '[v]', '-c:v', 'libx264', file,
    ]);
    // 48 + 48 frames, overlapping by 12.
    expect(await measureFrameDiffs(file)).toHaveLength(84 - 1);
  }, 60_000);

  it('refuses to overwrite unless asked', async () => {
    const file = join(dir, 'exists.mp4');
    await renderKenBurns({ input: card, output: file, ...clip, overwrite: true });
    await expect(renderKenBurns({ input: card, output: file, ...clip })).rejects.toThrow(/already exists/);
  }, 60_000);

  it('says so when ffmpeg is missing', async () => {
    await expect(
      renderKenBurns({ input: card, output: join(dir, 'x.mp4'), ...clip, ffmpegPath: join(dir, 'no-such-ffmpeg') })
    ).rejects.toThrow(/not found/);
  });
});
