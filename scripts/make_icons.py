"""Generate the app icons into app/icons/. Requires Pillow: python3 scripts/make_icons.py"""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "app" / "icons"
BG = (16, 16, 20, 255)
SLIDE = (245, 245, 247, 255)
RED = (255, 59, 48, 255)
SS = 4  # supersampling for smooth edges


def draw(size, *, padding, rounded_bg, mono=False):
    S = size * SS
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    fg = (255, 255, 255, 255) if mono else SLIDE
    if not mono:
        if rounded_bg:
            d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=BG)
        else:
            d.rectangle([0, 0, S - 1, S - 1], fill=BG)
    # A 16:9 slide, centered in the safe area.
    inner = S * (1 - 2 * padding)
    w = inner
    h = inner * 9 / 16
    x0 = (S - w) / 2
    y0 = (S - h) / 2
    d.rounded_rectangle([x0, y0, x0 + w, y0 + h], radius=int(S * 0.04), fill=fg)
    # Title and text lines, plus a red laser-pointer dot.
    ink = (0, 0, 0, 0) if mono else (40, 40, 48, 255)
    soft = (0, 0, 0, 0) if mono else (170, 170, 180, 255)
    lx = x0 + w * 0.1
    lh = h * 0.1
    d.rounded_rectangle([lx, y0 + h * 0.16, lx + w * 0.55, y0 + h * 0.16 + lh * 1.2], radius=lh * 0.4, fill=ink)
    for i, frac in enumerate((0.7, 0.5)):
        ty = y0 + h * (0.46 + i * 0.2)
        d.rounded_rectangle([lx, ty, lx + w * frac, ty + lh * 0.8], radius=lh * 0.35, fill=soft)
    dot_r = h * 0.11
    dx, dy = x0 + w * 0.8, y0 + h * 0.7
    if not mono:
        for k, alpha in ((2.2, 50), (1.6, 90)):
            d.ellipse([dx - dot_r * k, dy - dot_r * k, dx + dot_r * k, dy + dot_r * k], fill=(255, 59, 48, alpha))
    d.ellipse([dx - dot_r, dy - dot_r, dx + dot_r, dy + dot_r], fill=(0, 0, 0, 0) if mono else RED)
    return img.resize((size, size), Image.LANCZOS)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    draw(192, padding=0.14, rounded_bg=True).save(OUT / "icon-192.png")
    draw(512, padding=0.14, rounded_bg=True).save(OUT / "icon-512.png")
    # Maskable: full-bleed background, content inside the 80% safe zone.
    draw(512, padding=0.2, rounded_bg=False).save(OUT / "maskable-512.png")
    draw(512, padding=0.14, rounded_bg=False, mono=True).save(OUT / "monochrome-512.png")
    draw(32, padding=0.06, rounded_bg=True).save(OUT / "favicon-32.png")


if __name__ == "__main__":
    main()
