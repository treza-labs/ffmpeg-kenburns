// Renders the test card through every linear move at several strengths, once
// per oversample factor, and measures how evenly each clip moves. Prints a
// Markdown table for the README.
//
//   npm run build && node scripts/benchmark.mjs [image] [WxH]

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { measureFrameDiffs, renderKenBurns, smoothness } from '../dist/index.js';

const image = process.argv[2] ?? new URL('../docs/test-card.png', import.meta.url).pathname;
const [width, height] = (process.argv[3] ?? '1080x1920').split('x').map(Number);
const fps = 30;
const duration = 5;
const motions = ['zoomIn', 'zoomOut', 'panLeft', 'panRight', 'panUp', 'panDown'];
const strengths = [0.08, 0.12, 0.2];
const factors = [1, 2, 3, 4];

const dir = mkdtempSync(join(tmpdir(), 'kenburns-bench-'));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

const rows = [];
try {
  for (const oversample of factors) {
    const reports = [];
    let ms = 0;
    for (const motion of motions) {
      for (const strength of strengths) {
        const output = join(dir, `${motion}-${strength}-${oversample}x.mp4`);
        const t0 = Date.now();
        await renderKenBurns({ input: image, output, width, height, fps, duration, motion, strength, oversample, overwrite: true });
        ms += Date.now() - t0;
        const report = smoothness(await measureFrameDiffs(output));
        reports.push({ motion, strength, ...report });
        process.stderr.write(
          `${oversample}x ${motion} ${strength}: roughness ${report.roughness.toFixed(3)} stalls ${report.stalls} spikes ${report.spikes}\n`
        );
      }
    }
    const frames = reports.reduce((s, r) => s + r.count, 0);
    rows.push({
      oversample,
      clipsWithStalls: reports.filter((r) => r.stalls > 0).length,
      stalls: reports.reduce((s, r) => s + r.stalls, 0),
      spikes: reports.reduce((s, r) => s + r.spikes, 0),
      frames,
      medianRoughness: median(reports.map((r) => r.roughness)),
      worstRoughness: Math.max(...reports.map((r) => r.roughness)),
      secondsPerClip: ms / reports.length / 1000,
      clips: reports.length,
    });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(
  `${width}x${height}, ${duration} s at ${fps} fps, linear; ${motions.join(', ')} at strength ${strengths.join(', ')} (${rows[0].clips} clips per row)\n`
);
console.log('| Oversample | Clips with a stall | Stalled frames | Spiked frames | Median roughness | Worst roughness | Render time per clip |');
console.log('|---|---|---|---|---|---|---|');
for (const r of rows) {
  const label = r.oversample === 1 ? '1x (naive)' : `${r.oversample}x${r.oversample === 4 ? ' (this package)' : ''}`;
  console.log(
    `| ${label} | ${r.clipsWithStalls} of ${r.clips} | ${r.stalls} of ${r.frames} | ${r.spikes} of ${r.frames} | ${r.medianRoughness.toFixed(3)} | ${r.worstRoughness.toFixed(3)} | ${r.secondsPerClip.toFixed(1)} s |`
  );
}
