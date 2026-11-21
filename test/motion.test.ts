// The filter a move emits, its easing, and the wandering moves.

import { describe, expect, it } from 'vitest';
import {
  easeProgress,
  HANDHELD_MAX_SPEED,
  HANDHELD_WAVES,
  handheldOffset,
  isEase,
  isMotion,
  kenBurnsFilter,
  motionFilter,
  oversampleFactor,
  oversampledZoomFilter,
  previewTransform,
  REFRAME_EVERY_SEC,
  REFRAME_MAX_STEPS,
  REFRAME_POSITIONS,
  REFRAME_SETTLE_SEC,
  reframeOffsetAt,
  reframeSteps,
  zoompanFilter,
} from '../src/index.js';
import { parseFilter, windowAt } from './motion-expr.js';

const frame = { width: 1920, height: 1080, fps: 30, duration: 4 };

describe('motionFilter', () => {
  it('emits nothing for a static clip', () => {
    expect(motionFilter({ ...frame, motion: 'none' })).toBe('');
  });

  it('defaults to a push in', () => {
    expect(motionFilter(frame)).toContain("z='1+0.12*on/119'");
  });

  it('oversamples 4x with lanczos before zoompan so slow moves do not step', () => {
    // zoompan quantises its window origin and size to whole input pixels; at
    // 2x a 0.1 push over 4 s still reverses direction on ~1 frame in 5.
    const f = motionFilter({ ...frame, motion: 'zoomIn' });
    expect(f.startsWith('scale=7680:4320:flags=lanczos,')).toBe(true);
    expect(f).toContain('s=1920x1080');
    const portrait = motionFilter({ ...frame, width: 1080, height: 1920, motion: 'zoomIn' });
    expect(portrait.startsWith('scale=4320:7680:flags=lanczos,')).toBe(true);
    expect(portrait).toContain('s=1080x1920');
  });

  it('caps the intermediate so 4K output does not quadruple frame memory', () => {
    expect(oversampleFactor(1920, 1080)).toBe(4);
    expect(oversampleFactor(1080, 1920)).toBe(4);
    expect(oversampleFactor(1280, 720)).toBe(4);
    expect(oversampleFactor(1440, 2560)).toBe(3);
    expect(oversampleFactor(2160, 3840)).toBe(2);
    // Never below the 2x floor, even for absurd outputs.
    expect(oversampleFactor(8000, 8000)).toBe(2);
    const uhd = motionFilter({ ...frame, width: 3840, height: 2160, motion: 'zoomIn' });
    expect(uhd.startsWith('scale=7680:4320:')).toBe(true);
  });

  it('takes an explicit oversample, including 1 for the naive comparison', () => {
    expect(motionFilter({ ...frame, oversample: 1 }).startsWith('scale=1920:1080:')).toBe(true);
    expect(motionFilter({ ...frame, oversample: 2 }).startsWith('scale=3840:2160:')).toBe(true);
    expect(() => motionFilter({ ...frame, oversample: 0 })).toThrow(RangeError);
    expect(() => motionFilter({ ...frame, oversample: 2.5 })).toThrow(RangeError);
  });

  it('pins d=1 so each input frame yields exactly one output frame', () => {
    // zoompan's default d=90 would hold every frame for three seconds.
    expect(motionFilter({ ...frame, motion: 'panLeft' })).toContain(':d=1:');
  });

  it('drives progress off the real frame count', () => {
    expect(motionFilter({ ...frame, motion: 'zoomIn' })).toContain('on/119'); // 4s * 30fps - 1
  });

  it('zooms in from 1 and out to 1', () => {
    expect(motionFilter({ ...frame, motion: 'zoomIn', strength: 0.2 })).toContain("z='1+0.2*on/119'");
    expect(motionFilter({ ...frame, motion: 'zoomOut', strength: 0.2 })).toContain("z='1.2-0.2*on/119'");
  });

  it('holds a fixed crop for pans and slides it in the right direction', () => {
    // Asserted on where the window LANDS, not on how the expression is spelled.
    const left = parseFilter(motionFilter({ ...frame, motion: 'panLeft', strength: 0.2 }));
    const right = parseFilter(motionFilter({ ...frame, motion: 'panRight', strength: 0.2 }));
    const up = parseFilter(motionFilter({ ...frame, motion: 'panUp', strength: 0.2 }));
    const down = parseFilter(motionFilter({ ...frame, motion: 'panDown', strength: 0.2 }));
    expect(windowAt(left, 0).zoom).toBeCloseTo(1.2, 9);
    expect(windowAt(right, 0).zoom).toBeCloseTo(1.2, 9);
    // Panning left starts against the high edge and ends against the low one.
    expect(windowAt(left, 0).dx).toBeCloseTo(1, 9);
    expect(windowAt(left, 119).dx).toBeCloseTo(-1, 9);
    expect(windowAt(right, 0).dx).toBeCloseTo(-1, 9);
    expect(windowAt(right, 119).dx).toBeCloseTo(1, 9);
    expect(windowAt(up, 0).dy).toBeCloseTo(1, 9);
    expect(windowAt(up, 119).dy).toBeCloseTo(-1, 9);
    expect(windowAt(down, 0).dy).toBeCloseTo(-1, 9);
    expect(windowAt(down, 119).dy).toBeCloseTo(1, 9);
  });

  it('keeps the off-axis coordinate centred', () => {
    expect(motionFilter({ ...frame, motion: 'panLeft' })).toContain("y='ih/2-(ih/zoom/2)'");
    expect(motionFilter({ ...frame, motion: 'panUp' })).toContain("x='iw/2-(iw/zoom/2)'");
  });

  it('gives up on clips too short to move across', () => {
    // 3 frames: the progress denominator collapses and the move pops.
    expect(motionFilter({ ...frame, duration: 0.1, motion: 'zoomIn' })).toBe('');
  });

  it('returns just the zoompan from zoompanFilter', () => {
    const f = motionFilter(frame);
    expect(zoompanFilter(frame)).toBe(f.slice(f.indexOf('zoompan=')));
  });
});

describe('options', () => {
  it('rejects unknown moves and curves rather than rendering something else', () => {
    expect(() => motionFilter({ ...frame, motion: 'spin' as never })).toThrow(TypeError);
    expect(() => motionFilter({ ...frame, ease: 'bouncy' as never })).toThrow(TypeError);
    expect(isMotion('zoomIn')).toBe(true);
    expect(isMotion('none')).toBe(true);
    expect(isMotion('spin')).toBe(false);
    expect(isMotion(undefined)).toBe(false);
    expect(isEase('easeInOut')).toBe(true);
    expect(isEase('bouncy')).toBe(false);
  });

  it('bounds the strength', () => {
    expect(motionFilter({ ...frame, strength: 0.02 })).toContain("z='1+0.02*");
    expect(motionFilter({ ...frame, strength: 0.6 })).toContain("z='1+0.6*");
    for (const strength of [0.001, 0.61, 5, 0, -1, Number.NaN]) {
      expect(() => motionFilter({ ...frame, strength })).toThrow(RangeError);
    }
  });

  it('needs a positive duration, frame rate and size', () => {
    expect(() => motionFilter({ ...frame, duration: 0 })).toThrow(RangeError);
    expect(() => motionFilter({ ...frame, fps: -1 })).toThrow(RangeError);
    expect(() => motionFilter({ ...frame, width: 0 })).toThrow(RangeError);
    expect(() => motionFilter({ ...frame, height: Number.NaN })).toThrow(RangeError);
  });
});

describe('easing', () => {
  it('leaves linear exactly what it was without an ease', () => {
    const plain = motionFilter({ ...frame, motion: 'zoomIn', strength: 0.2 });
    expect(motionFilter({ ...frame, motion: 'zoomIn', strength: 0.2, ease: 'linear' })).toBe(plain);
    expect(plain).toContain("z='1+0.2*on/119'");
  });

  it('wraps the progress term rather than the travel, so endpoints hold', () => {
    const out = motionFilter({ ...frame, motion: 'zoomIn', strength: 0.2, ease: 'easeOut' });
    expect(out).toContain("z='1+0.2*(1-pow(1-(on/119),3))'");
    const inOut = motionFilter({ ...frame, motion: 'zoomIn', strength: 0.2, ease: 'easeInOut' });
    expect(inOut).toContain('if(lt(on/119,0.5)');
  });

  it('eases a pan along the same curve', () => {
    const eased = parseFilter(motionFilter({ ...frame, motion: 'panRight', strength: 0.2, ease: 'easeOut' }));
    const linear = parseFilter(motionFilter({ ...frame, motion: 'panRight', strength: 0.2 }));
    // Same endpoints, and the eased one is further along a quarter of the way in.
    expect(windowAt(eased, 0).dx).toBeCloseTo(windowAt(linear, 0).dx, 9);
    expect(windowAt(eased, 119).dx).toBeCloseTo(windowAt(linear, 119).dx, 9);
    expect(windowAt(eased, 30).dx).toBeGreaterThan(windowAt(linear, 30).dx);
    // The held crop is unaffected by the curve.
    expect(windowAt(eased, 30).zoom).toBeCloseTo(1.2, 9);
  });

  it('matches the JS curve frame for frame', () => {
    for (const ease of ['linear', 'easeOut', 'easeInOut'] as const) {
      const parts = parseFilter(motionFilter({ ...frame, motion: 'zoomIn', strength: 0.2, ease }));
      for (const on of [0, 17, 59, 60, 101, 119]) {
        expect(windowAt(parts, on).zoom, `${ease} at ${on}`).toBeCloseTo(1 + 0.2 * easeProgress(on / 119, ease), 9);
      }
    }
  });

  it('starts at 0 and ends at 1 on every curve', () => {
    for (const ease of ['linear', 'easeOut', 'easeInOut'] as const) {
      expect(easeProgress(0, ease)).toBeCloseTo(0, 10);
      expect(easeProgress(1, ease)).toBeCloseTo(1, 10);
    }
    // easeInOut is symmetric about its midpoint; easeOut is front-loaded.
    expect(easeProgress(0.5, 'easeInOut')).toBeCloseTo(0.5, 10);
    expect(easeProgress(0.5, 'easeOut')).toBeGreaterThan(0.5);
  });

  it('never reverses, so a slow push cannot stutter', () => {
    for (const ease of ['linear', 'easeOut', 'easeInOut'] as const) {
      let prev = -1;
      for (let i = 0; i <= 120; i++) {
        const v = easeProgress(i / 120, ease);
        expect(v).toBeGreaterThanOrEqual(prev);
        prev = v;
      }
    }
  });

  it('moves the preview onto the same curve as the export', () => {
    // Half way through an eased push the preview must already be past half the
    // travel, or the scrub head lies about the cut.
    const move = { motion: 'zoomIn', strength: 0.2, ease: 'easeOut', duration: 4 } as const;
    expect(previewTransform(move, 0.5)).toBe(`scale(${1 + 0.2 * (1 - Math.pow(0.5, 3))})`);
    expect(previewTransform(move, 0)).toBe('scale(1)');
    expect(previewTransform(move, 1)).toBe('scale(1.2)');
  });
});

describe('wandering moves', () => {
  it('holds a fixed crop and moves BOTH axes, unlike a pan', () => {
    for (const motion of ['handheld', 'reframe'] as const) {
      const f = motionFilter({ ...frame, motion, strength: 0.2 });
      expect(f).toContain("z='1.2'");
      expect(f).not.toContain("x='iw/2-(iw/zoom/2)'");
      expect(f).not.toContain("y='ih/2-(ih/zoom/2)'");
      expect(f).toContain('(iw-iw/zoom)/2*');
      expect(f).toContain('(ih-ih/zoom)/2*');
    }
  });

  it('keeps the window inside the frame at every offset', () => {
    for (let t = 0; t < 30; t += 0.05) {
      const h = handheldOffset(t);
      expect(Math.abs(h.dx)).toBeLessThanOrEqual(1);
      expect(Math.abs(h.dy)).toBeLessThanOrEqual(1);
      const r = reframeOffsetAt(t, 30);
      expect(Math.abs(r.dx)).toBeLessThanOrEqual(1);
      expect(Math.abs(r.dy)).toBeLessThanOrEqual(1);
    }
    for (const [dx, dy] of REFRAME_POSITIONS) {
      expect(Math.abs(dx)).toBeLessThanOrEqual(1);
      expect(Math.abs(dy)).toBeLessThanOrEqual(1);
    }
  });

  it('drifts without a visible loop on handheld', () => {
    // Two frequencies per axis that share no common period; if the pair ever
    // collapsed to one wave the drift would visibly repeat.
    const primary = HANDHELD_WAVES.x[0]![1];
    const a = handheldOffset(3);
    const b = handheldOffset(3 + 1 / primary);
    expect(Math.abs(a.dx - b.dx)).toBeGreaterThan(0.01);
  });

  it('holds the float slow enough to read as a camera, not a shove', () => {
    let peak = 0;
    for (let i = 1; i <= 6000; i++) {
      const now = handheldOffset(i / 100);
      const before = handheldOffset((i - 1) / 100);
      peak = Math.max(peak, Math.abs(now.dx - before.dx) * 100, Math.abs(now.dy - before.dy) * 100);
    }
    expect(peak).toBeLessThanOrEqual(HANDHELD_MAX_SPEED);
    // It still has to be alive: a float that never moves is just a crop.
    expect(peak).toBeGreaterThan(0.15);
  });

  it('keeps the two waves on an axis from adding at the start', () => {
    for (const axis of ['x', 'y'] as const) {
      const [primary, secondary] = HANDHELD_WAVES[axis] as [readonly [number, number, number], readonly [number, number, number]];
      // Weights sum to 1, which is what keeps the window inside the frame.
      expect(primary[0] + secondary[0]).toBeCloseTo(1, 10);
      // The faster wave is the smaller one, or the drift reads as jitter.
      expect(secondary[0]).toBeLessThan(primary[0]);
      expect(secondary[1]).toBeGreaterThan(primary[1]);
      // Opposed opening velocities, so they cancel at t=0 rather than stack.
      const vel = (w: readonly [number, number, number]) => w[0] * w[1] * Math.cos(w[2]);
      expect(Math.sign(vel(primary))).not.toBe(Math.sign(vel(secondary)));
    }
  });

  it('starts the float on the true framing', () => {
    const start = handheldOffset(0);
    expect(start.dx).toBeCloseTo(0, 10);
    expect(start.dy).toBeCloseTo(0, 10);
  });

  it('builds the float expression from the same table the preview reads', () => {
    const f = motionFilter({ ...frame, motion: 'handheld', strength: 0.2 });
    for (const axis of ['x', 'y'] as const) {
      for (const [w, freq] of HANDHELD_WAVES[axis]) {
        expect(f).toContain(`${w}*sin(`);
        expect(f).toContain(`*${freq}*(on/30)`);
      }
    }
  });

  it('opens centred and walks to each position in turn', () => {
    const steps = reframeSteps(12);
    expect(steps.length).toBeGreaterThan(5);
    expect(reframeOffsetAt(0, 12)).toEqual({ dx: 0, dy: 0 });
    const first = steps[0]!;
    // Just before the first move it is still centred; once settled it is there.
    expect(reframeOffsetAt(first.at - 0.01, 12).dx).toBe(0);
    const landed = reframeOffsetAt(first.at + REFRAME_SETTLE_SEC, 12);
    expect(landed.dx).toBeCloseTo(first.dx, 6);
    expect(landed.dy).toBeCloseTo(first.dy, 6);
    // Part way through the settle it is between the two, not at either.
    const mid = reframeOffsetAt(first.at + REFRAME_SETTLE_SEC / 2, 12);
    expect(Math.abs(mid.dx)).toBeGreaterThan(0);
    expect(Math.abs(mid.dx)).toBeLessThan(Math.abs(first.dx));
  });

  it('varies the gap so the cadence does not tick', () => {
    const steps = reframeSteps(20);
    const gaps = steps.slice(1).map((s, i) => Math.round((s.at - steps[i]!.at) * 1000) / 1000);
    expect(new Set(gaps).size).toBeGreaterThan(1);
    for (const g of gaps) {
      expect(g).toBeGreaterThan(REFRAME_EVERY_SEC * 0.5);
      expect(g).toBeLessThan(REFRAME_EVERY_SEC * 1.5);
    }
  });

  it('never starts a reframe it cannot finish', () => {
    for (const len of [3, 5, 8, 12.5]) {
      for (const step of reframeSteps(len)) {
        expect(step.at + REFRAME_SETTLE_SEC).toBeLessThan(len);
      }
    }
  });

  it('is deterministic, so a re-render matches and a preview can follow', () => {
    expect(reframeSteps(10)).toEqual(reframeSteps(10));
    expect(handheldOffset(4.2)).toEqual(handheldOffset(4.2));
  });

  it('caps the nesting depth on a long clip', () => {
    expect(reframeSteps(3600).length).toBe(REFRAME_MAX_STEPS);
  });

  it('leaves a clip too short to reframe alone', () => {
    expect(reframeSteps(1)).toEqual([]);
    expect(motionFilter({ ...frame, duration: 1, motion: 'reframe' })).toBe('');
    expect(previewTransform({ duration: 1, motion: 'reframe' }, 0.5)).toBeUndefined();
    // Handheld has no schedule to run out of, so it still moves.
    expect(motionFilter({ ...frame, duration: 1, motion: 'handheld' })).not.toBe('');
  });

  it('schedules the reframe in seconds, never in whole frames', () => {
    const steps = reframeSteps(8);
    const f = motionFilter({ ...frame, duration: 8, motion: 'reframe' });
    expect(f).toContain(`/${REFRAME_SETTLE_SEC},1)`);
    for (const step of steps) expect(f).toContain(`lt((on/30),${step.at})`);
    // 4.5s at 30fps is frame 135; seeing that number would mean frames crept in.
    expect(f).not.toContain('lt(on,135)');
  });

  it('previews both axes', () => {
    const t = previewTransform({ motion: 'reframe', strength: 0.2, duration: 8 }, 0.5)!;
    expect(t).toContain('translateX(');
    expect(t).toContain('translateY(');
    expect(t).toContain('scale(1.2)');
  });

  it('moves the picture opposite the window, as the pans do', () => {
    // Probed well in: the float opens dead centre and builds slowly.
    const t = previewTransform({ motion: 'handheld', strength: 0.2, duration: 20 }, 0.4)!;
    const dx = handheldOffset(8).dx;
    expect(Math.abs(dx)).toBeGreaterThan(0.1);
    const shown = Number(/translateX\(([-\d.]+)%\)/.exec(t)![1]);
    expect(Math.sign(shown)).toBe(-Math.sign(dx));
  });
});

describe('kenBurnsFilter', () => {
  it('oversamples 4x with lanczos, renders straight to the output size, and holds d=1', () => {
    const f = kenBurnsFilter({ width: 1080, height: 1920, duration: 4, fps: 24 });
    expect(f.startsWith('scale=4320:7680:force_original_aspect_ratio=increase:flags=lanczos,crop=4320:7680,')).toBe(true);
    expect(f).toContain(':d=1:s=1080x1920:fps=24');
    expect(f.endsWith(',setsar=1,format=yuv420p')).toBe(true);
  });

  it('scales the still once and repeats it once per output frame', () => {
    // 4 s at 30 fps: the first frame and 119 repeats, so the stream ends on its own.
    const f = kenBurnsFilter({ width: 1080, height: 1920, duration: 4 });
    expect(f.indexOf('loop=loop=119:size=1')).toBeGreaterThan(f.indexOf('crop='));
    expect(f.indexOf('loop=loop=119:size=1')).toBeLessThan(f.indexOf('zoompan='));
    expect(kenBurnsFilter({ width: 640, height: 360, duration: 3, motion: 'none' })).toContain('loop=loop=89:size=1');
  });

  it('runs zoompan in 4:4:4 so its window is not snapped to the chroma grid', () => {
    const f = kenBurnsFilter({ width: 1080, height: 1920, duration: 4 });
    expect(f.indexOf('format=yuv444p')).toBeLessThan(f.indexOf('zoompan='));
  });

  it('carries the same move as motionFilter', () => {
    const opts = { width: 720, height: 1280, duration: 5, motion: 'panLeft', ease: 'easeInOut' } as const;
    const zp = zoompanFilter(opts);
    expect(kenBurnsFilter(opts)).toContain(zp);
  });

  it('renders an odd size one pixel larger, since 4:2:0 needs even sizes', () => {
    expect(kenBurnsFilter({ width: 1079, height: 1919, duration: 4 })).toContain('s=1080x1920');
  });

  it('holds a static still at the output size', () => {
    const f = kenBurnsFilter({ width: 1280, height: 720, duration: 3, motion: 'none', fps: 25 });
    expect(f).toContain("zoompan=z='1':x='0':y='0':d=1:s=1280x720:fps=25");
    expect(f.startsWith('scale=1280:720:')).toBe(true);
  });
});

describe('oversampledZoomFilter', () => {
  it('oversamples to what oversampleFactor allows and zooms about the centre', () => {
    expect(oversampledZoomFilter({ width: 1080, height: 1920, fps: 30, zoom: '1+0.1*it' })).toBe(
      "scale=4320:7680:flags=lanczos,zoompan=z='1+0.1*it':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=30"
    );
    expect(oversampledZoomFilter({ width: 3840, height: 2160, fps: '29.97', zoom: '1' })).toMatch(
      /^scale=7680:4320:.*:fps=29\.97$/
    );
  });

  it('takes an explicit factor and scaler', () => {
    expect(oversampledZoomFilter({ width: 1080, height: 1920, fps: 30, zoom: '1', factor: 2, flags: 'bicubic' })).toMatch(
      /^scale=2160:3840:flags=bicubic,/
    );
  });
});

describe('previewTransform', () => {
  it('is absent when there is nothing to animate', () => {
    expect(previewTransform({ motion: 'none', duration: 4 }, 0.5)).toBeUndefined();
  });

  it('grows on a push and shrinks on a pull, matching the export direction', () => {
    expect(previewTransform({ motion: 'zoomIn', strength: 0.2, duration: 4 }, 0)).toBe('scale(1)');
    expect(previewTransform({ motion: 'zoomIn', strength: 0.2, duration: 4 }, 1)).toBe('scale(1.2)');
    expect(previewTransform({ motion: 'zoomOut', strength: 0.2, duration: 4 }, 0)).toBe('scale(1.2)');
  });

  it('clamps progress outside the clip', () => {
    expect(previewTransform({ motion: 'zoomIn', strength: 0.2, duration: 4 }, -3)).toBe('scale(1)');
    expect(previewTransform({ motion: 'zoomIn', strength: 0.2, duration: 4 }, 9)).toBe('scale(1.2)');
  });
});
