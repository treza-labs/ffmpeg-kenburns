// checkZoompan: the lint for hand-written zoompan commands, and the shell
// splitter it reads them with.

import { describe, expect, it } from 'vitest';
import { checkZoompan, describeUndersample, kenBurnsArgs, splitCommand } from '../src/index.js';

const push = "zoompan=z='1+0.10*on/(95)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1";

describe('checkZoompan', () => {
  it('flags a 2x pre-scale (1440x2560 into s=720x1280)', () => {
    const found = checkZoompan(`ffmpeg -loop 1 -i in.jpg -vf "scale=1440:2560,${push}:s=720x1280:fps=24" -t 4 -c:v libx264 out.mp4`);
    expect(found).toEqual({
      output: { width: 720, height: 1280 },
      ratio: 2,
      suggestedScale: 'scale=2880:5120:flags=lanczos',
    });
    const message = describeUndersample(found!);
    expect(message).toContain('only 2x its 720x1280 output');
    expect(message).toContain('scale=2880:5120:flags=lanczos');
    expect(message).toContain('d=1');
  });

  it('flags a zoompan with nothing scaled before it', () => {
    const found = checkZoompan(`-loop 1 -i in.jpg -vf "${push}:s=1080x1920:fps=24" -t 4 out.mp4`);
    expect(found?.ratio).toBeNull();
    expect(found?.suggestedScale).toBe('scale=4320:7680:flags=lanczos');
    expect(describeUndersample(found!)).toContain('there is no scale before zoompan');
  });

  it('passes a 4x lanczos pre-scale', () => {
    expect(
      checkZoompan(
        `-loop 1 -i in.jpg -filter_complex "[0:v]scale=4320:7680:flags=lanczos,${push}:s=1080x1920:fps=24,format=yuv420p[v]" -map "[v]" -t 4 -c:v libx264 -crf 16 out.mp4`
      )
    ).toBeNull();
  });

  it('passes a 4K output at the capped 2x, and stays quiet when the sizes cannot be read', () => {
    expect(checkZoompan(`-loop 1 -i in.jpg -vf "scale=7680:4320,${push}:s=3840x2160" -t 4 out.mp4`)).toBeNull();
    expect(checkZoompan(`-loop 1 -i in.jpg -vf "scale=iw*2:-1,${push}:s=1080x1920" -t 4 out.mp4`)).toBeNull();
    expect(checkZoompan(`-loop 1 -i in.jpg -vf "scale=4320:7680,${push}" -t 4 out.mp4`)).toBeNull();
  });

  it('reads named scale options and w/h keys', () => {
    expect(checkZoompan(`-vf "scale=w=1080:h=1920,${push}:s=1080x1920"`)?.ratio).toBe(1);
    expect(checkZoompan(`-vf "scale=size=4320x7680,${push}:s=1080x1920"`)).toBeNull();
  });

  it('never flags a command without zoompan', () => {
    expect(checkZoompan('-i in.mp4 -vf "scale=720:1280,reverse" -af areverse out.mp4')).toBeNull();
    expect(checkZoompan('-i in.mp4 -vf scale=1080:-2 out.mp4')).toBeNull();
  });

  it('reads an argv array as well as a command string', () => {
    expect(checkZoompan(['-i', 'in.jpg', '-vf', `scale=1440:2560,${push}:s=720x1280`, 'out.mp4'])?.ratio).toBe(2);
  });

  it('passes everything this package renders', () => {
    for (const motion of ['zoomIn', 'zoomOut', 'panLeft', 'panUp', 'handheld'] as const) {
      for (const [width, height] of [
        [1080, 1920],
        [1920, 1080],
        [3840, 2160],
        [720, 720],
      ] as const) {
        const args = kenBurnsArgs({ input: 'in.jpg', output: 'out.mp4', width, height, duration: 5, motion });
        expect(checkZoompan(args), `${motion} ${width}x${height}`).toBeNull();
      }
    }
  });

  it('flags the naive comparison render', () => {
    const args = kenBurnsArgs({ input: 'in.jpg', output: 'out.mp4', width: 1080, height: 1920, duration: 5, oversample: 1 });
    expect(checkZoompan(args)?.ratio).toBe(1);
  });
});

describe('splitCommand', () => {
  it('splits the way a shell would', () => {
    expect(splitCommand(`-i in.mp4 -vf "scale=1080:-2,setsar=1" -metadata title='A B' out.mp4`)).toEqual([
      '-i',
      'in.mp4',
      '-vf',
      'scale=1080:-2,setsar=1',
      '-metadata',
      'title=A B',
      'out.mp4',
    ]);
  });

  it('keeps escapes and joins continued lines', () => {
    expect(splitCommand('-i in.mp4 \\\n -vf drawtext=text=a\\ b out.mp4')).toEqual([
      '-i',
      'in.mp4',
      '-vf',
      'drawtext=text=a b',
      'out.mp4',
    ]);
    expect(splitCommand('-vf "say \\"hi\\""')).toEqual(['-vf', 'say "hi"']);
  });

  it('refuses shell operators outside quotes, and allows them quoted', () => {
    expect(splitCommand('-i in.mp4 out.mp4 | cat')).toHaveProperty('error');
    expect(splitCommand('-i in.mp4 out.mp4 && rm x')).toHaveProperty('error');
    expect(splitCommand('-i in.mp4 out.mp4; ls')).toHaveProperty('error');
    expect(splitCommand('-i in.mp4 $(id) out.mp4')).toHaveProperty('error');
    expect(splitCommand('-i in.mp4 out.mp4 > log')).toHaveProperty('error');
    expect(splitCommand(`-filter_complex "[0:v]split[a][b];[a][b]hstack" out.mp4`)).not.toHaveProperty('error');
  });

  it('refuses unclosed quotes', () => {
    expect(splitCommand(`-vf "scale=1`)).toHaveProperty('error');
    expect(splitCommand(`-vf 'scale=1`)).toHaveProperty('error');
  });
});
