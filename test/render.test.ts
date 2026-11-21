// The ffmpeg command line a render runs, and the smoothness summary.

import { describe, expect, it } from 'vitest';
import { kenBurnsArgs, kenBurnsCommand, kenBurnsFilter, shellQuote, smoothness, splitCommand } from '../src/index.js';

const base = { input: 'photo.jpg', output: 'out.mp4', width: 1080, height: 1920, duration: 5 };

describe('kenBurnsArgs', () => {
  it('feeds one image through the filter and caps the output by frame count', () => {
    const args = kenBurnsArgs(base);
    expect(args).toEqual([
      '-i',
      'photo.jpg',
      '-filter_complex',
      `[0:v]${kenBurnsFilter(base)}[v]`,
      '-map',
      '[v]',
      '-frames:v',
      '150',
      '-c:v',
      'libx264',
      '-crf',
      '16',
      'out.mp4',
    ]);
    // One image in, no -loop 1: the filter repeats the scaled frame itself.
    expect(args).not.toContain('-loop');
  });

  it('counts frames from the duration and rate', () => {
    expect(kenBurnsArgs({ ...base, duration: 6.5, fps: 24 })).toContain('156');
  });

  it('adds -y or -n only when asked', () => {
    expect(kenBurnsArgs({ ...base, overwrite: true })[0]).toBe('-y');
    expect(kenBurnsArgs({ ...base, overwrite: false })[0]).toBe('-n');
    expect(kenBurnsArgs(base)[0]).toBe('-i');
  });

  it('takes a codec, quality and preset', () => {
    const args = kenBurnsArgs({ ...base, codec: 'libx265', crf: 20, preset: 'slow' });
    expect(args.join(' ')).toContain('-c:v libx265 -crf 20 -preset slow out.mp4');
    expect(kenBurnsArgs({ ...base, crf: null })).not.toContain('-crf');
  });

  it('refuses a missing input or output', () => {
    expect(() => kenBurnsArgs({ ...base, input: '' })).toThrow(TypeError);
    expect(() => kenBurnsArgs({ ...base, output: '' })).toThrow(TypeError);
  });
});

describe('kenBurnsCommand', () => {
  it('quotes so a shell hands ffmpeg exactly the same argv', () => {
    const opts = { ...base, input: "my photo's.jpg", output: 'out dir/clip.mp4', motion: 'panLeft', ease: 'easeInOut' } as const;
    const cmd = kenBurnsCommand(opts);
    expect(cmd.startsWith('ffmpeg -i ')).toBe(true);
    expect(splitCommand(cmd)).toEqual(['ffmpeg', ...kenBurnsArgs(opts)]);
  });

  it('keeps the filtergraph readable in double quotes', () => {
    expect(kenBurnsCommand(base)).toContain(`-filter_complex "[0:v]scale=4320:7680:`);
  });

  it('quotes only what needs it', () => {
    expect(shellQuote('out.mp4')).toBe('out.mp4');
    expect(shellQuote('a b')).toBe('"a b"');
    expect(shellQuote('$HOME')).toBe("'$HOME'");
    expect(shellQuote("it's $1")).toBe(`'it'\\''s $1'`);
  });
});

describe('smoothness', () => {
  it('scores a steady series as even', () => {
    const r = smoothness(Array.from({ length: 40 }, () => 5));
    expect(r).toMatchObject({ count: 40, mean: 5, min: 5, max: 5, cv: 0, roughness: 0, stalls: 0, spikes: 0 });
  });

  it('finds the stalls and catch-up spikes of a stair-stepping move', () => {
    // Two frames that do not move, then one that does all of it.
    const r = smoothness(Array.from({ length: 45 }, (_, i) => (i % 3 === 2 ? 9 : 0)));
    expect(r.stalls).toBe(30);
    expect(r.spikes).toBe(15);
    expect(r.roughness).toBeGreaterThan(1);
  });

  it('does not count an ease as uneven', () => {
    // A smooth ramp up and down, like an easeInOut move's speed.
    const r = smoothness(Array.from({ length: 60 }, (_, i) => 1 + 4 * Math.sin((Math.PI * i) / 59)));
    expect(r.stalls).toBe(0);
    expect(r.spikes).toBe(0);
    expect(r.roughness).toBeLessThan(0.01);
  });

  it('handles an empty series', () => {
    expect(smoothness([])).toMatchObject({ count: 0, stalls: 0, spikes: 0 });
  });
});
