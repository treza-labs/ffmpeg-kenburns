"""Build docs/comparison.gif: naive zoompan next to ffmpeg-kenburns.

Both halves are the same push-in on docs/test-card.png, rendered by this
package's CLI. The only difference is the oversample: 1 (zoompan straight at
the output size, the naive way) against the default 4x.

    npm run build
    python3 scripts/make_comparison.py

Needs ffmpeg on PATH and Pillow (for the labels).
"""

import os
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLI = os.path.join(ROOT, "dist", "cli.js")
CARD = os.path.join(ROOT, "docs", "test-card.png")
OUT = os.path.join(ROOT, "docs", "comparison.gif")

SIZE = 280  # each panel, square
FPS = 25
DURATION = 4
LABEL_H = 34
GAP = 4
MOVE = ["--motion", "zoomIn", "--strength", "0.1", "--ease", "linear"]


def run(cmd):
    subprocess.run(cmd, check=True)


def render(out, oversample):
    run(
        ["node", CLI, CARD, out, "--size", f"{SIZE}x{SIZE}", "--fps", str(FPS), "--duration", str(DURATION), "--crf", "10", "-y"]
        + MOVE
        + ["--oversample", str(oversample)]
    )


def labels(path):
    w = SIZE * 2 + GAP
    img = Image.new("RGB", (w, LABEL_H), (16, 20, 24))
    d = ImageDraw.Draw(img)
    font = ImageFont.load_default(size=17)
    for i, text in enumerate(["naive zoompan", "ffmpeg-kenburns (4x oversample)"]):
        x0 = i * (SIZE + GAP)
        tw = d.textlength(text, font=font)
        d.text((x0 + (SIZE - tw) / 2, 8), text, font=font, fill=(232, 237, 242))
    img.save(path)


def main():
    with tempfile.TemporaryDirectory() as tmp:
        naive = os.path.join(tmp, "naive.mp4")
        smooth = os.path.join(tmp, "smooth.mp4")
        label = os.path.join(tmp, "label.png")
        render(naive, 1)
        render(smooth, 4)
        labels(label)
        graph = (
            f"[0:v]pad={SIZE + GAP}:{SIZE}:0:0:color=0x101418[a];"
            f"[a][1:v]hstack=inputs=2[row];"
            f"[2:v][row]vstack=inputs=2:shortest=1,split[s0][s1];"
            f"[s0]palettegen=max_colors=48:stats_mode=full[p];"
            f"[s1][p]paletteuse=dither=none"
        )
        run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", naive, "-i", smooth, "-loop", "1", "-i", label,
             "-filter_complex", graph, "-frames:v", str(FPS * DURATION), "-loop", "0", OUT]
        )
    print(OUT, os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    sys.exit(main())
