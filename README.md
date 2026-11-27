# ffmpeg-kenburns

Ken Burns moves (push-in, pull-out, pans) on still images with FFmpeg's `zoompan` filter, without the stair-step jitter. TypeScript, no runtime dependencies, a CLI and an API.

![Naive zoompan on the left, ffmpeg-kenburns on the right](https://raw.githubusercontent.com/treza-labs/ffmpeg-kenburns/main/docs/comparison.gif)

*The same 10% push-in over 4 seconds on the same still. Left: zoompan run at the output size. Right: this package (4x oversample). Watch the rings and the small text. Measured on the GIF itself, the left half stalls on 72 of its 99 frame steps and the right half on 1.*

## The problem

`zoompan` snaps its crop window to whole input pixels. For every frame it works out the window (`x`, `y`, and a size of `iw/zoom` by `ih/zoom`), truncates each number to an integer, crops, and scales the crop to the output size. In 4:2:0 video it also rounds the window's origin down to an even pixel.

A slow move travels less than a pixel per frame. A 10% push-in over 5 s at 30 fps on a 1080-wide frame moves each side edge 1080 × (1 − 1/1.1) / 2 ≈ 49 px in 149 frames: about a third of a pixel per frame. If the still is the same size as the output, most frames land on the same whole-pixel window as the frame before, so the picture stands still, and then a frame jumps a full pixel to catch up. The image ticks forward instead of gliding. That is the stair-step.

The second trap is `d`: the number of output frames zoompan makes from each input frame. It defaults to 90. With a looped still or a video stream there is already one input frame per output frame, so anything but `d=1` turns every input frame into `d` output frames (a video input gets each frame held for three seconds) and the clip length stops following the input.

## The fix

1. **Oversample first.** Scale the still to 4x the output frame with lanczos before zoompan, so one input pixel is a quarter of an output pixel. Size it from the output (`scale=4320:7680` for a 1080x1920 output), never `iw*4`, so the intermediate is the same whatever the source resolution. Cap the long side at 7680: a 4K output drops to 2x.
2. **Render zoompan straight to the final size** (`s=1080x1920`), not to a smaller size that gets scaled up later.
3. **Always set `d=1`**, and drive the move from `on`, the output frame number.

By hand, for a 1080x1920 clip at 24 fps (`FRAMES` = `SECONDS` × 24):

```sh
ffmpeg -loop 1 -i IN -filter_complex "[0:v]scale=4320:7680:flags=lanczos,zoompan=z='1+0.10*on/(FRAMES-1)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=24,format=yuv420p[v]" -map "[v]" -t SECONDS -c:v libx264 -crf 16 OUT
```

This package builds that filter for you, for every move and easing below, and adds three things:

- **Cover-fit.** `force_original_aspect_ratio=increase` plus a crop, so a still of any shape fills the frame instead of being stretched.
- **The still is scaled once.** It is decoded and scaled a single time and repeated with the `loop` filter, where `-loop 1` decodes and rescales it for every output frame. The output is identical (PSNR infinite) and 2.2x faster on a 12 MP JPEG into 1080x1920. The stream also ends after exactly the right number of frames, so it can feed `xfade` or `concat` directly.
- **zoompan runs in 4:4:4** (`format=yuv444p` before it), so the window origin is not rounded to even pixels. On the test card at 1080x1920 that took roughness (see [How we measured it](#how-we-measured-it)) from 0.162 to 0.113 on a push-in and from 0.410 to 0.237 on a pan, for about 55% more render time.

## Install

ffmpeg-kenburns is not on npm yet; the npm package is coming. Until then, build it from GitHub:

```sh
git clone https://github.com/treza-labs/ffmpeg-kenburns
cd ffmpeg-kenburns
npm install
npm run build
npm link    # puts the ffmpeg-kenburns command on your PATH
```

To use the API in a project, run `npm install /path/to/ffmpeg-kenburns` there after the build.

Node 18 or later. Rendering needs `ffmpeg` on your PATH (or pass `ffmpegPath`); the filter builders do not.

## CLI

```sh
ffmpeg-kenburns photo.jpg out.mp4 --motion zoomIn --duration 5 --size 1080x1920 --ease easeInOut
```

| Option | Default | |
|---|---|---|
| `-m, --motion` | `zoomIn` | `zoomIn`, `zoomOut`, `panLeft`, `panRight`, `panUp`, `panDown`, `handheld`, `reframe`, `none` |
| `-d, --duration` | `5` | seconds |
| `-s, --size` | `1920x1080` | output size, `WxH` |
| `-r, --fps` | `30` | frame rate |
| `-e, --ease` | `linear` | `linear`, `easeOut`, `easeInOut` |
| `--strength` | `0.12` | travel as a fraction of the frame, 0.02 to 0.6 |
| `--crf` | `16` | x264 quality, lower is better |
| `--oversample` | 4 (2 to 4 by size) | `1` renders the naive, stair-stepping version, for comparison |
| `--ffmpeg` | `ffmpeg` | path to the ffmpeg binary |
| `-y, --overwrite` | off | replace the output file |
| `--print` | | print the ffmpeg command instead of running it |
| `--measure <video>` | | print how evenly a video moves (see below); add `--json` for the full series |

```sh
# See the ffmpeg command it would run
ffmpeg-kenburns photo.jpg out.mp4 --motion panLeft --size 1080x1920 --print

# Check how evenly any video moves, frame to frame
ffmpeg-kenburns --measure out.mp4
```

## API

```ts
import { renderKenBurns } from 'ffmpeg-kenburns';

await renderKenBurns({
  input: 'photo.jpg',
  output: 'out.mp4',
  width: 1080,
  height: 1920,
  duration: 5,
  motion: 'zoomIn',
  ease: 'easeInOut',
});
```

Or take the pieces and run ffmpeg yourself:

```ts
import { execFileSync } from 'node:child_process';
import { kenBurnsArgs, kenBurnsFilter } from 'ffmpeg-kenburns';

// The whole command line, as argv.
execFileSync('ffmpeg', kenBurnsArgs({ input: 'photo.jpg', output: 'out.mp4', width: 1920, height: 1080, duration: 4, motion: 'panRight' }));

// Or one stage of a bigger filtergraph: two stills joined with a crossfade.
const a = kenBurnsFilter({ width: 1920, height: 1080, duration: 4, motion: 'zoomIn' });
const b = kenBurnsFilter({ width: 1920, height: 1080, duration: 4, motion: 'panLeft' });
execFileSync('ffmpeg', [
  '-i', 'one.jpg', '-i', 'two.jpg',
  '-filter_complex', `[0:v]${a}[a];[1:v]${b}[b];[a][b]xfade=transition=fade:duration=1:offset=3[v]`,
  '-map', '[v]', '-c:v', 'libx264', '-crf', '16', 'show.mp4',
]);
```

### Options

| Option | Default | |
|---|---|---|
| `width`, `height` | required | output size in pixels (an odd size renders one pixel larger, since 4:2:0 needs even sizes) |
| `duration` | required | seconds |
| `motion` | `'zoomIn'` | see [Motions](#motions) |
| `ease` | `'linear'` | `'linear'`, `'easeOut'`, `'easeInOut'` |
| `strength` | `0.12` | travel as a fraction of the frame, 0.02 to 0.6 |
| `fps` | `30` | |
| `oversample` | 4, or 2 to 3 for large outputs | integer 1 to 8; leave it unset. `1` reproduces the naive render |

`renderKenBurns`, `kenBurnsArgs` and `kenBurnsCommand` also take `input`, `output`, `codec` (`'libx264'`), `crf` (`16`, or `null` to leave it out), `preset` and `overwrite`. `renderKenBurns` also takes `ffmpegPath` and an `AbortSignal` as `signal`, and refuses to replace an existing file unless `overwrite: true`.

Bad options throw: a `TypeError` for an unknown motion or ease, a `RangeError` for a number out of range.

### Motions

| Motion | What it does |
|---|---|
| `zoomIn` | Push in from the full frame to 1 + strength. |
| `zoomOut` | Pull out from 1 + strength to the full frame. |
| `panLeft`, `panRight`, `panUp`, `panDown` | Hold the crop at 1 + strength and slide it from one edge to the other. |
| `handheld` | Hold the crop and let it drift on both axes, two slow sine waves per axis. Starts centred and does not visibly loop. |
| `reframe` | Hold the crop and snap to a new framing about every 0.9 s, settling in 0.35 s. A clip too short for one step stays still. |
| `none` | No move. |

`linear` moves at constant speed. `easeOut` covers most of the travel early and drifts to a stop. `easeInOut` accelerates out of rest and settles into the final framing, which is what reads as a camera operator. Easing never changes where a move starts or ends.

### Functions

| Function | Returns |
|---|---|
| `renderKenBurns(options)` | Renders with ffmpeg. Resolves `{ output, args, frames }`. |
| `kenBurnsArgs(options)` | The ffmpeg arguments (argv without `ffmpeg`). |
| `kenBurnsCommand(options)` | The same as a shell command string. |
| `kenBurnsFilter(options)` | The filter chain for a still of any size: fit, oversample, loop, zoompan, yuv420p. |
| `motionFilter(options)` | Oversample and zoompan for a stream that is already `width`x`height`, such as a video clip. |
| `zoompanFilter(options)` | Just the zoompan stage. |
| `oversampledZoomFilter({ width, height, fps, zoom })` | An oversampled, centred zoompan with your own zoom expression. |
| `oversampleFactor(width, height)` | 4, stepping down to 2 so the long side stays within 7680. |
| `checkZoompan(command)` | The first under-oversampled zoompan in a command string or argv: `{ output, ratio, suggestedScale }`, or `null`. |
| `describeUndersample(found)` | A one-line explanation of a `checkZoompan` result. |
| `measureFrameDiffs(video)` | The per-frame difference series described below. |
| `smoothness(diffs)` | `{ count, mean, min, max, cv, roughness, stalls, spikes }`. |
| `previewTransform(move, progress)` | A CSS transform that matches the export at `progress` (0 to 1), for a browser preview. |
| `easeProgress`, `motionChannels`, `handheldOffset`, `reframeSteps`, `reframeOffsetAt` | The curves in JavaScript, the same ones the filters are built from. |

`checkZoompan` is a lint for zoompan commands written by hand:

```ts
import { checkZoompan, describeUndersample } from 'ffmpeg-kenburns';

const found = checkZoompan(`ffmpeg -loop 1 -i in.jpg -vf "scale=1440:2560,zoompan=z='1+0.1*on/95':d=1:s=720x1280" out.mp4`);
if (found) console.warn(describeUndersample(found));
// zoompan will stair-step: the still is only 2x its 720x1280 output. Put scale=2880:5120:flags=lanczos before zoompan (and keep d=1).
```

## How we measured it

Each frame is differenced against the one before it, and the mean luma of that difference (YAVG, 0 to 255) is read per frame:

```sh
ffmpeg -i out.mp4 -vf "tblend=all_mode=difference,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-" -f null -
```

`ffmpeg-kenburns --measure out.mp4` runs the same thing. For a steady move across a detailed picture the series is even: each frame changes about as much as its neighbours. A stair-stepping move shows frames that barely change (the window did not move) followed by frames that change a lot (it caught up). From the series:

- **stall**: a frame whose difference is under half the mean of the 9 frames around it
- **spike**: a frame whose difference is over 1.5 times that mean
- **roughness**: the mean distance of each difference from the average of its two neighbours, divided by the overall mean. 0 is perfectly even. It ignores gradual changes of speed, so eases are not penalised.

All renders below are of [docs/test-card.png](https://github.com/treza-labs/ffmpeg-kenburns/blob/main/docs/test-card.png), measured with ffmpeg 8.1.2 on macOS. "Naive" is the same filter with `oversample: 1`: zoompan reading a still that is already at the output size.

**Integration test** (`test/integration.test.ts`, runs whenever ffmpeg is on PATH): 270x480, 2 s at 24 fps, strength 0.1, linear.

| Move | Render | Stalls | Spikes | Roughness | YAVG min / mean / max |
|---|---|---|---|---|---|
| push-in | naive | 2 | 0 | 0.434 | 0.01 / 9.94 / 15.92 |
| push-in | ffmpeg-kenburns | 0 | 0 | 0.104 | 4.25 / 5.33 / 6.78 |
| pan right | naive | 23 | 24 | 1.871 | 0.00 / 7.80 / 15.49 |
| pan right | ffmpeg-kenburns | 0 | 0 | 0.096 | 8.61 / 9.57 / 13.25 |

The test requires no stalls, no spikes and a roughness under 0.2 from this package, and from the naive render at least twice that roughness and at least one stall or spike.

**Full size** (`scripts/benchmark.mjs`): 1080x1920, 5 s at 30 fps, linear; `zoomIn`, `zoomOut` and the four pans, each at strength 0.08, 0.12 and 0.2. That is 18 clips, 2682 frame differences, per row.

| Oversample | Clips with a stall | Stalled frames | Spiked frames | Median roughness | Worst roughness | Render time per clip |
|---|---|---|---|---|---|---|
| 1x (naive) | 8 of 18 | 232 | 222 | 0.276 | 1.727 | 2.0 s |
| 2x | 0 of 18 | 0 | 24 | 0.113 | 0.501 | 2.6 s |
| 3x | 0 of 18 | 0 | 0 | 0.099 | 0.468 | 3.9 s |
| 4x (this package) | 0 of 18 | 0 | 0 | 0.066 | 0.128 | 5.1 s |

Render times are wall-clock on an Apple M4 Pro running an x86_64 ffmpeg build under Rosetta, and include libx264 encoding at CRF 16. Read them as ratios.

What the numbers do and do not say:

- 4x does not make every step the same size. The window still moves in whole input pixels, so the per-frame step alternates between neighbouring pixel counts, a quarter of an output pixel apart. That is the roughness left in the 4x row. No frame stands still and none jumps.
- At 2x or 3x, how even one particular move comes out depends on how its speed lines up with the pixel grid, so a lower factor can do well on a given speed. 4x was even on all 18 clips.
- Eased moves begin and end slower than any pixel grid can follow. In a 10%, 5 s `easeInOut` push-in at 1080x1920, 19 frames near the two ends do not move at all at 4x, against 46 at 1x. Away from the ends it is as even as a linear move: roughness 0.106 over the whole clip, against 0.113 for the same push without easing.
- The 7680 cap exists because a 4320x7680 frame in 4:4:4 is about 100 MB and a render keeps a few in flight. A 4K output at 4x would be four times that, so it drops to 2x.

## Development

```sh
npm install
npm test                                # unit tests, plus the integration test if ffmpeg is installed
npm run build
node scripts/benchmark.mjs              # the full-size table above
python3 scripts/make_test_card.py       # docs/test-card.png (needs Pillow)
python3 scripts/make_comparison.py      # docs/comparison.gif (needs Pillow and a build)
```

The test card and the comparison GIF are drawn and rendered by those scripts; they contain no third-party images. The card's text uses Pillow's bundled Aileron font (CC0).

## Credit

Extracted from Treza (https://www.trezalabs.com), the node editor for generative media.

## License

MIT
