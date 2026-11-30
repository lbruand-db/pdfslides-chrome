"""Generate small test PDFs into tests/fixtures/ (no dependencies): python3 scripts/make_fixtures.py"""
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
COLORS = [(0.11, 0.37, 0.85), (0.85, 0.25, 0.2), (0.15, 0.6, 0.35), (0.55, 0.3, 0.75), (0.9, 0.55, 0.1)]


def esc(s):
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def write_pdf(path, pages):
    """pages: list of dicts {w, h, content(str), rotate?, links?[(rect, url|None, page_index|None)]}"""
    objs = []  # index 0 -> obj 1

    def add(body):
        objs.append(body)
        return len(objs)

    font = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
    pages_id = add(None)  # placeholder
    page_ids = []
    pending_links = []
    for p in pages:
        stream = p["content"].encode("latin-1")
        content = add(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
        page_id = add(None)
        page_ids.append(page_id)
        pending_links.append((page_id, p, content))
    for page_id, p, content in pending_links:
        annots = []
        for rect, url, target in p.get("links", []):
            r = " ".join(f"{v:.2f}" for v in rect)
            if url:
                a = f"<< /Type /Annot /Subtype /Link /Rect [{r}] /Border [0 0 0] /A << /S /URI /URI ({esc(url)}) >> >>"
            else:
                a = f"<< /Type /Annot /Subtype /Link /Rect [{r}] /Border [0 0 0] /Dest [{page_ids[target]} 0 R /Fit] >>"
            annots.append(add(a.encode()))
        annot_str = (" /Annots [" + " ".join(f"{i} 0 R" for i in annots) + "]") if annots else ""
        rot = f" /Rotate {p['rotate']}" if p.get("rotate") else ""
        objs[page_id - 1] = (
            f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 {p['w']} {p['h']}]"
            f" /Resources << /Font << /F1 {font} 0 R >> >> /Contents {content} 0 R{rot}{annot_str} >>"
        ).encode()
    kids = " ".join(f"{i} 0 R" for i in page_ids)
    objs[pages_id - 1] = f"<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>".encode()
    catalog = add(f"<< /Type /Catalog /Pages {pages_id} 0 R >>".encode())

    out = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root {catalog} 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    path.write_bytes(bytes(out))


def slide(w, h, n, total, title, extra=""):
    r, g, b = COLORS[(n - 1) % len(COLORS)]
    big = h * 0.42
    return {
        "w": w,
        "h": h,
        "content": "\n".join(
            [
                f"{r} {g} {b} rg 0 0 {w} {h} re f",  # colored background
                f"1 1 1 rg 0 0 {w} {h * 0.12:.1f} re f",  # white footer band
                f"BT /F1 {h * 0.07:.1f} Tf 1 1 1 rg {w * 0.06:.1f} {h * 0.82:.1f} Td ({esc(title)}) Tj ET",
                f"BT /F1 {big:.1f} Tf 1 1 1 rg {w * 0.06:.1f} {h * 0.3:.1f} Td ({n}) Tj ET",
                f"BT /F1 {h * 0.04:.1f} Tf 0.2 0.2 0.2 rg {w * 0.06:.1f} {h * 0.04:.1f} Td (Slide {n} of {total}{extra}) Tj ET",
                # thin lines to check sharpness
                f"0 0 0 RG 0.5 w {w * 0.6:.1f} {h * 0.2:.1f} m {w * 0.94:.1f} {h * 0.7:.1f} l S",
            ]
        ),
    }


def main():
    OUT.mkdir(parents=True, exist_ok=True)

    # 16:9 deck with links: slide 1 -> slide 5 (internal) and an external link.
    W, H = 960, 540
    pages = [slide(W, H, i, 12, f"16:9 deck: slide {i}") for i in range(1, 13)]
    pages[0]["content"] += f"\nBT /F1 24 Tf 1 1 0.6 rg {W * 0.55:.1f} {H * 0.55:.1f} Td (Go to slide 5 >) Tj ET"
    pages[0]["content"] += f"\nBT /F1 24 Tf 1 1 0.6 rg {W * 0.55:.1f} {H * 0.45:.1f} Td (example.com) Tj ET"
    pages[0]["links"] = [
        ((W * 0.55 - 4, H * 0.55 - 8, W * 0.55 + 220, H * 0.55 + 26), None, 4),
        ((W * 0.55 - 4, H * 0.45 - 8, W * 0.55 + 160, H * 0.45 + 26), "https://example.com/", None),
    ]
    write_pdf(OUT / "deck-16x9.pdf", pages)

    write_pdf(OUT / "deck-4x3.pdf", [slide(800, 600, i, 3, f"4:3 deck: slide {i}") for i in range(1, 4)])

    rot = [slide(960, 540, 1, 3, "Normal page"), slide(540, 960, 2, 3, "Portrait page"), slide(960, 540, 3, 3, "Rotated 90")]
    rot[2]["rotate"] = 90
    write_pdf(OUT / "mixed-rotation.pdf", rot)

    write_pdf(OUT / "deck-150.pdf", [slide(W, H, i, 150, f"Long deck: slide {i}") for i in range(1, 151)])


if __name__ == "__main__":
    main()
