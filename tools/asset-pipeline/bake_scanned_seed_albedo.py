#!/usr/bin/env python3
"""Grade scanned seed-grass albedo highlights into restrained olive/straw tones."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from PIL import Image


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise SystemExit(f"immutable derived seed package collision: {args.output}")

    source = Image.open(args.input).convert("RGBA")
    graded = Image.new("RGBA", source.size)
    pixels = []
    changed = 0
    visible = 0
    for red, green, blue, alpha in source.getdata():
        if alpha == 0:
            pixels.append((0, 0, 0, 0))
            continue
        visible += 1
        luminance = (54 * red + 183 * green + 19 * blue) // 256
        spread = max(red, green, blue) - min(red, green, blue)
        if luminance > 125 and spread < 72:
            strength = min(0.82, 0.42 + (luminance - 125) / 180.0)
            straw = (126, 116, 68)
            red = round(red * (1.0 - strength) + straw[0] * strength)
            green = round(green * (1.0 - strength) + straw[1] * strength)
            blue = round(blue * (1.0 - strength) + straw[2] * strength)
            changed += 1
        luminance = max(1, (54 * red + 183 * green + 19 * blue) // 256)
        if luminance > 148:
            scale = 148.0 / luminance
            red = round(red * scale)
            green = round(green * scale)
            blue = round(blue * scale)
            changed += 1
        pixels.append((red, green, blue, alpha))
    graded.putdata(pixels)

    args.output.mkdir(parents=True)
    albedo = args.output / "grass_medium_01_diff_alpha_olive_straw.png"
    graded.save(albedo, format="PNG", optimize=False, compress_level=9)
    report = {
        "schema": "scanned-seed-albedo-grade-v1",
        "source_path": str(args.input),
        "source_sha256": sha256(args.input),
        "output_path": albedo.name,
        "output_sha256": sha256(albedo),
        "dimensions": list(source.size),
        "visible_pixels": visible,
        "graded_pixels": changed,
        "intent": "remove baked achromatic highlights while retaining scanned alpha topology",
    }
    (args.output / "report.json").write_text(
        json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    print(albedo)
    print(report["output_sha256"])
    return 0


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


if __name__ == "__main__":
    raise SystemExit(main())
