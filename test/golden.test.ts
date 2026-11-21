/**
 * The filters this package emits must put the crop window exactly where the
 * implementation it was extracted from puts it, frame for frame. The fixture
 * is that implementation's output (Treza, in production) for every preset
 * that had shipped, across four frame sizes and four strengths.
 *
 * These compare what a filter COMPUTES, not how it is spelled. A string
 * comparison would fail on a harmless reshuffle (or the added lanczos flag)
 * and would still pass if the export and a preview drifted apart.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseFilter, windowAt } from './motion-expr.js';
import { handheldOffset, motionFilter, MOTIONS, previewTransform, reframeOffsetAt } from '../src/index.js';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/motion-filters.golden.json', import.meta.url), 'utf8')
) as Record<string, string>;

const FRAMES = [
  { width: 1920, height: 1080, fps: 30, duration: 4 },
  { width: 1080, height: 1920, fps: 30, duration: 8 },
  { width: 1080, height: 1920, fps: 24, duration: 6.5 },
  { width: 3840, height: 2160, fps: 60, duration: 3 },
];
const STRENGTHS = [0.05, 0.12, 0.22, 0.6];

function currentFilters(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of FRAMES)
    for (const motion of MOTIONS)
      for (const strength of STRENGTHS) {
        const key = `${f.width}x${f.height}@${f.fps}/${f.duration}s ${motion} ${strength}`;
        out[key] = motionFilter({ ...f, motion, strength });
      }
  return out;
}

describe('motion filter goldens', () => {
  it('covers every preset in the fixture', () => {
    expect(Object.keys(fixture).length).toBe(112);
    // Presets added since (handheld, reframe) add keys rather than break any.
    const now = currentFilters();
    for (const key of Object.keys(fixture)) expect(now).toHaveProperty(key);
  });

  it('still emits nothing for exactly the cases that emitted nothing', () => {
    const now = currentFilters();
    for (const [key, was] of Object.entries(fixture)) {
      expect(`${key}: ${now[key] === '' ? 'empty' : 'filter'}`).toBe(`${key}: ${was === '' ? 'empty' : 'filter'}`);
    }
  });

  it('puts the crop window in the same place, frame for frame', () => {
    const now = currentFilters();
    for (const [key, was] of Object.entries(fixture)) {
      if (!was) continue;
      const before = parseFilter(was);
      const after = parseFilter(now[key]!);
      // The oversample, output size and rate are part of the contract too.
      expect(`${key} ${after.scaleW}x${after.scaleH}@${after.fps}->${after.outW}x${after.outH}`).toBe(
        `${key} ${before.scaleW}x${before.scaleH}@${before.fps}->${before.outW}x${before.outH}`
      );
      const lastFrame = Math.round(Number(/\/([\d.]+)s /.exec(key)![1]) * before.fps) - 1;
      for (const on of [0, 1, Math.floor(lastFrame / 3), Math.floor(lastFrame / 2), lastFrame - 1, lastFrame]) {
        if (on < 0) continue;
        const b = windowAt(before, on);
        const a = windowAt(after, on);
        expect(a.zoom, `${key} zoom at frame ${on}`).toBeCloseTo(b.zoom, 9);
        expect(a.dx, `${key} dx at frame ${on}`).toBeCloseTo(b.dx, 9);
        expect(a.dy, `${key} dy at frame ${on}`).toBeCloseTo(b.dy, 9);
      }
    }
  });
});

describe('preview and export agree', () => {
  const previewScale = (css: string) => Number(/scale\(([\d.]+)\)/.exec(css)![1]);
  const previewShift = (css: string, axis: 'X' | 'Y') => {
    const m = new RegExp(`translate${axis}\\(([-\\d.]+)%\\)`).exec(css);
    return m ? Number(m[1]) : 0;
  };

  // The two sides are sampled at the SAME instant on purpose. A travelling
  // move reaches the end of its ramp on the last FRAME, at (frames-1)/fps, a
  // hair before the clip's final second.
  const f = { width: 1080, height: 1920, fps: 30, duration: 8 };
  const lastFrame = f.duration * f.fps - 1;

  it('scales identically on every preset', () => {
    for (const motion of MOTIONS) {
      if (motion === 'none') continue;
      const filter = motionFilter({ ...f, motion, strength: 0.2 });
      const parts = parseFilter(filter);
      for (const on of [0, 40, 119, 180, lastFrame]) {
        const css = previewTransform({ motion, strength: 0.2, duration: f.duration }, on / lastFrame)!;
        expect(previewScale(css), `${motion} scale at frame ${on}`).toBeCloseTo(windowAt(parts, on).zoom, 6);
      }
    }
  });

  it('pans the preview the same way the export pans', () => {
    const strength = 0.2;
    for (const motion of ['panLeft', 'panRight', 'panUp', 'panDown'] as const) {
      const parts = parseFilter(motionFilter({ ...f, motion, strength }));
      for (const on of [0, 60, 150, lastFrame]) {
        const win = windowAt(parts, on);
        const css = previewTransform({ motion, strength, duration: f.duration }, on / lastFrame)!;
        expect(previewShift(css, 'X'), `${motion} css x at frame ${on}`).toBeCloseTo(-win.dx * (strength / 2) * 100, 3);
        expect(previewShift(css, 'Y'), `${motion} css y at frame ${on}`).toBeCloseTo(-win.dy * (strength / 2) * 100, 3);
      }
    }
    // panLeft opens against the high edge, so the picture starts shifted left.
    const left = parseFilter(motionFilter({ ...f, motion: 'panLeft', strength }));
    expect(windowAt(left, 0).dx).toBeCloseTo(1, 9);
    const css = previewTransform({ motion: 'panLeft', strength, duration: f.duration }, 0)!;
    expect(Number(/translateX\(([-\d.]+)%\)/.exec(css)![1])).toBeLessThan(0);
  });

  it('positions the wanders identically', () => {
    const strength = 0.2;
    for (const motion of ['handheld', 'reframe'] as const) {
      const parts = parseFilter(motionFilter({ ...f, motion, strength }));
      for (const on of [0, 12, 60, 137, 140, 200, lastFrame]) {
        // The wanders are laid out in seconds, so the instant is on/fps.
        const t = on / f.fps;
        const expected = motion === 'handheld' ? handheldOffset(t) : reframeOffsetAt(t, f.duration);
        const got = windowAt(parts, on);
        expect(got.dx, `${motion} dx at frame ${on}`).toBeCloseTo(expected.dx, 6);
        expect(got.dy, `${motion} dy at frame ${on}`).toBeCloseTo(expected.dy, 6);
        const css = previewTransform({ motion, strength, duration: f.duration }, t / f.duration)!;
        expect(previewShift(css, 'X'), `${motion} css x at frame ${on}`).toBeCloseTo(-expected.dx * (strength / 2) * 100, 2);
        expect(previewShift(css, 'Y'), `${motion} css y at frame ${on}`).toBeCloseTo(-expected.dy * (strength / 2) * 100, 2);
      }
    }
  });
});
