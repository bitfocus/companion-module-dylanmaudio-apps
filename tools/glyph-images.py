#!/usr/bin/python3
"""
Vendors the styled-key glyphs into the module, from the marketing repo's
export, as base64 PNG plus the typed map that says which control wears which.

    /usr/bin/python3 tools/glyph-images.py [path/to/dylanmaudio-marketing]

Writes two files, deliberately separate:

    src/control/looks/glyph-images.ts   the 59 payloads (~68 KB of base64)
    src/control/looks/glyph-map.ts      which control wears which glyph

A mapping change is then reviewable on its own, instead of arriving inside
68 KB of base64 nobody can read a diff of.

SOURCE OF TRUTH is the marketing repo: icons/companion/glyphs/{*.png,map.json},
authored there with the drafts (store-assets/companion_key_drafts.py). This
repo's copies are DOWNSTREAM -- regenerate, never hand-edit, the same rule
fixtures/api/ lives under (CLAUDE.md, "Fixtures sync in two directions").

Two invariants this tool enforces rather than trusts, because both fail
silently and only on someone's show:

  * Every glyph the map names exists, and every glyph exported is named.
    An unmapped PNG is 1 KB of dead payload; a missing one is a blank key.
  * Every glyph is white where it is not transparent. The design rule is
    that colour NEVER touches the glyph -- the ring and panel carry state,
    and `unavailable` dims the image with its own opacity. A glyph that
    arrived tinted would fight the ring instead of sitting in it, and the
    key would look broken in exactly one state.

The PNGs are copied BYTE FOR BYTE: they are already 96 px square, and
`sips -Z` re-encodes even when it does not resize, which would churn the
generated file on every run and hide the real changes (learned the hard
way on the app logos, 126dcc3).

This writes one entry per line and prettier wraps the long ones, so it runs
the repo's own prettier over both files before it finishes. Leaving that to
the caller meant a regeneration that changed nothing still failed lint,
which is a trap for whoever runs it next rather than a decision anyone
wants to make.
"""
import base64
import json
import struct
import subprocess
import sys
import zlib
from pathlib import Path

GLYPH_PX = 96
MODULE = Path(__file__).resolve().parent.parent
MARKETING = Path(sys.argv[1]) if len(sys.argv) > 1 else MODULE.parent / "dylanmaudio-marketing"
SRC = MARKETING / "icons" / "companion" / "glyphs"
OUT_IMG = MODULE / "src" / "control" / "looks" / "glyph-images.ts"
OUT_MAP = MODULE / "src" / "control" / "looks" / "glyph-map.ts"


def rgba(png: bytes) -> tuple[int, int, bytes]:
    """Width, height and raw RGBA rows of an 8-bit RGBA PNG, stdlib only.

    Enough of a decoder for our own export (colour type 6, depth 8, no
    interlace) and it refuses anything else rather than guessing.
    """
    if png[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    pos, idat, w, h = 8, bytearray(), 0, 0
    while pos < len(png):
        (length,) = struct.unpack(">I", png[pos : pos + 4])
        kind = png[pos + 4 : pos + 8]
        body = png[pos + 8 : pos + 8 + length]
        if kind == b"IHDR":
            w, h, depth, ctype, _, _, interlace = struct.unpack(">IIBBBBB", body)
            if (depth, ctype, interlace) != (8, 6, 0):
                raise ValueError(f"expected 8-bit RGBA, non-interlaced; got {depth=} {ctype=} {interlace=}")
        elif kind == b"IDAT":
            idat += body
        elif kind == b"IEND":
            break
        pos += 12 + length
    raw, out, stride, prev = zlib.decompress(bytes(idat)), bytearray(), w * 4, bytes(w * 4)
    for y in range(h):
        f = raw[y * (stride + 1)]
        row = bytearray(raw[y * (stride + 1) + 1 : (y + 1) * (stride + 1)])
        for i in range(stride):
            a = row[i - 4] if i >= 4 else 0
            b = prev[i]
            c = prev[i - 4] if i >= 4 else 0
            if f == 1:
                row[i] = (row[i] + a) & 0xFF
            elif f == 2:
                row[i] = (row[i] + b) & 0xFF
            elif f == 3:
                row[i] = (row[i] + (a + b) // 2) & 0xFF
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                row[i] = (row[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 0xFF
            elif f != 0:
                raise ValueError(f"unknown PNG filter {f}")
        out += row
        prev = bytes(row)
    return w, h, bytes(out)


def check(name: str, png: bytes) -> None:
    w, h, px = rgba(png)
    if (w, h) != (GLYPH_PX, GLYPH_PX):
        sys.exit(f"{name}.png is {w}x{h}, not {GLYPH_PX} square")
    for i in range(0, len(px), 4):
        r, g, b, a = px[i], px[i + 1], px[i + 2], px[i + 3]
        # Anti-aliased edges are white at a low alpha, so judge colour only
        # where the pixel is actually visible.
        if a > 8 and not (r == g == b == 255):
            sys.exit(
                f"{name}.png is not white: pixel {(i // 4) % w},{(i // 4) // w} "
                f"is rgba({r},{g},{b},{a}). Glyphs carry no colour -- the ring and panel do."
            )


def ts(value: object, indent: int = 0) -> str:
    """A JSON-ish literal with tabs, single quotes and no dangling spaces."""
    pad = "\t" * indent
    if isinstance(value, dict):
        if not value:
            return "{}"
        inner = "".join(f"{pad}\t{quote(k)}: {ts(v, indent + 1)},\n" for k, v in value.items())
        return "{\n" + inner + pad + "}"
    if value is None:
        return "null"
    return f"'{value}'"


def quote(key: str) -> str:
    return key if key.isidentifier() else f"'{key}'"


def main() -> None:
    if not SRC.is_dir():
        sys.exit(f"glyph export not found: {SRC}")
    m = json.loads((SRC / "map.json").read_text())
    pngs = {p.stem: p.read_bytes() for p in sorted(SRC.glob("*.png"))}

    named: set[str] = set(m["controls"].values())
    for d in m["choices"].values():
        named.update(d.values())
    for d in m["display_only"].values():
        named.update(d.values())
    named.update(m["badges"].values())
    named.update(v for v in m["native"].values() if v)
    named.update(m["spare"].keys())

    if missing := sorted(named - set(pngs)):
        sys.exit(f"map.json names glyphs with no PNG: {missing}")
    if orphan := sorted(set(pngs) - named):
        sys.exit(f"exported glyphs nothing maps to: {orphan} (add to map.json, or to its 'spare')")
    for name, png in pngs.items():
        check(name, png)

    union = " | ".join(f"'{n}'" for n in sorted(pngs))
    img = [
        "// Generated by tools/glyph-images.py from dylanmaudio-marketing — do not edit.",
        "// icons/companion/glyphs/*.png, copied byte for byte at 96 px square.",
        "",
        "/** Every glyph the styled keys can wear. */",
        f"export type GlyphName = {union}",
        "",
        "/**",
        " * Each glyph as a 96 px PNG, base64. White on transparent, always:",
        " * state is the ring and the panel, and `unavailable` dims the image.",
        " */",
        "export const GLYPH_PNG: Record<GlyphName, string> = {",
    ]
    img += [f"\t{quote(n)}: '{base64.b64encode(pngs[n]).decode()}'," for n in sorted(pngs)]
    img += ["}", ""]

    mp = [
        "// Generated by tools/glyph-images.py from dylanmaudio-marketing — do not edit.",
        "// icons/companion/glyphs/map.json — which control wears which glyph.",
        "",
        "import type { GlyphName } from './glyph-images.js'",
        "",
        f"/** {m['about'].split('. ')[0]}. */",
        f"export const GLYPH_FOR_CONTROL: Record<string, GlyphName> = {ts(m['controls'])}",
        "",
        "/** A control whose glyph depends on the value it would set. */",
        f"export const GLYPH_FOR_CHOICE: Record<string, Record<string, GlyphName>> = {ts(m['choices'])}",
        "",
        "/** State with no action behind it: a readout, not a key you press. */",
        f"export const GLYPH_DISPLAY_ONLY: Record<string, Record<string, GlyphName>> = {ts(m['display_only'])}",
        "",
        "/** A readout's small glyph, beside its value. */",
        f"export const GLYPH_BADGE: Record<string, GlyphName> = {ts(m['badges'])}",
        "",
        "/** The module's own Console Bridge presets (src/presets.ts); null keeps a name. */",
        f"export const GLYPH_NATIVE: Record<string, GlyphName | null> = {ts(m['native'])}",
        "",
        "/** Keys whose face is a word, set as text rather than drawn as an image. */",
        f"export const GLYPH_WORD: Record<string, string | Record<string, string>> = {ts(m['words'])}",
        "",
    ]

    OUT_IMG.write_text("\n".join(img))
    OUT_MAP.write_text("\n".join(mp))

    # Written one entry per line; prettier wraps them. Run it here so the tool
    # is idempotent -- a regeneration that changes nothing leaves a clean tree.
    prettier = MODULE / "node_modules" / ".bin" / "prettier"
    if prettier.is_file():
        subprocess.run([str(prettier), "--write", str(OUT_IMG), str(OUT_MAP)], check=True, capture_output=True)
    else:
        print("prettier not installed here; run it over the two files or lint will fail")

    # A section the module never reads is dead artwork, and the orphan check
    # above cannot see it: that one only compares the PNGs against the map.
    # 20 entries sat vendored and unread before anyone noticed, so say so.
    SECTIONS = {
        "controls": "GLYPH_FOR_CONTROL",
        "choices": "GLYPH_FOR_CHOICE",
        "display_only": "GLYPH_DISPLAY_ONLY",
        "badges": "GLYPH_BADGE",
        "native": "GLYPH_NATIVE",
        "words": "GLYPH_WORD",
    }
    src = MODULE / "src"
    readers = {}
    for name in SECTIONS.values():
        hits = [
            f
            for f in src.rglob("*.ts")
            if f.name not in {"glyph-map.ts", "glyph-images.ts"}
            and not f.name.endswith(".test.ts")
            and name in f.read_text()
        ]
        readers[name] = hits
    unread = [sec for sec, name in SECTIONS.items() if not readers[name]]
    if unread:
        print("NOT READ by the module (dead artwork until something wires it):")
        for sec in unread:
            print(f"  {sec}: {len(m[sec])} entries, {SECTIONS[sec]}")
    raw = sum(len(p) for p in pngs.values())
    print(
        f"wrote {OUT_IMG.relative_to(MODULE)}: {OUT_IMG.stat().st_size // 1024} KB "
        f"({len(pngs)} glyphs, {raw / 1024:.1f} KB raw)\n"
        f"wrote {OUT_MAP.relative_to(MODULE)}: {OUT_MAP.stat().st_size // 1024} KB "
        f"({len(m['controls'])} controls, {len(m['words'])} words, {len(m['spare'])} spare)"
    )


if __name__ == "__main__":
    main()
