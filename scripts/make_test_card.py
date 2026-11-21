"""Draw the test card used for the README comparison (docs/test-card.png).

Thin lines, circles and small text on a flat background: the kind of detail
where a stair-stepping zoompan is easiest to see. Everything is drawn here, so
the image carries no third-party rights. Text uses Pillow's bundled Aileron
font (CC0).

    python3 scripts/make_test_card.py docs/test-card.png
"""

import math
import sys

from PIL import Image, ImageDraw, ImageFont

W = H = 2400
BG = (16, 20, 24)
MINOR = (38, 48, 59)
MAJOR = (64, 80, 98)
INK = (232, 237, 242)
ACCENTS = [(228, 87, 46), (243, 167, 18), (41, 191, 18), (0, 165, 207), (123, 44, 191), (232, 237, 242)]


def font(size):
    return ImageFont.load_default(size=size)


def main(out):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    for x in range(0, W + 1, 60):
        d.line([(x, 0), (x, H)], fill=MINOR, width=2)
    for y in range(0, H + 1, 60):
        d.line([(0, y), (W, y)], fill=MINOR, width=2)
    for x in range(0, W + 1, 300):
        d.line([(x, 0), (x, H)], fill=MAJOR, width=4)
    for y in range(0, H + 1, 300):
        d.line([(0, y), (W, y)], fill=MAJOR, width=4)

    # Rulers along every edge.
    small = font(22)
    for i in range(0, W + 1, 60):
        long = i % 300 == 0
        n = 36 if long else 18
        d.line([(i, 0), (i, n)], fill=INK, width=3)
        d.line([(i, H - n), (i, H)], fill=INK, width=3)
        d.line([(0, i), (n, i)], fill=INK, width=3)
        d.line([(W - n, i), (W, i)], fill=INK, width=3)
        if long and 0 < i < W:
            d.text((i + 6, 40), str(i), font=small, fill=INK)
            d.text((44, i + 4), str(i), font=small, fill=INK)

    # Concentric rings, alternating ink and accent.
    cx, cy = W // 2, H // 2 + 120
    for k, r in enumerate(range(80, 1000, 80)):
        color = INK if k % 2 == 0 else ACCENTS[(k // 2) % 5]
        d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=color, width=4)

    # A fan of thin spokes: slanted edges show stepping first.
    for k in range(48):
        a = k * math.pi / 24
        r0, r1 = 90, 470
        d.line(
            [(cx + r0 * math.cos(a), cy + r0 * math.sin(a)), (cx + r1 * math.cos(a), cy + r1 * math.sin(a))],
            fill=INK,
            width=3,
        )

    # Title block.
    title = font(150)
    text = "ffmpeg-kenburns"
    tw = d.textlength(text, font=title)
    d.rectangle([W / 2 - tw / 2 - 40, 150, W / 2 + tw / 2 + 40, 360], fill=BG, outline=INK, width=4)
    d.text((W / 2 - tw / 2, 175), text, font=title, fill=INK)

    # Lines of text in falling sizes, on a panel.
    d.rectangle([180, 1980, W - 180, 2300], fill=BG, outline=MAJOR, width=4)
    y = 2000
    for size in (56, 40, 30, 22):
        f = font(size)
        d.text((220, y), "zoompan snaps its crop window to whole input pixels: oversample 4x, d=1", font=f, fill=INK)
        y += size + 22

    # Colour swatches with thin borders.
    for k, color in enumerate(ACCENTS):
        x0 = 330 + k * 300
        d.rectangle([x0, 420, x0 + 180, 600], fill=color, outline=INK, width=3)
        d.rectangle([x0 + 30, 450, x0 + 150, 570], outline=BG, width=4)

    img.save(out, optimize=True)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "docs/test-card.png")
