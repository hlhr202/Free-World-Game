#!/usr/bin/env python3
"""Split the approved shrub organ sheet into model-matched branchlet cells.

The source image is a four-by-four sheet of complete leafy branchlets on a
magenta key.  Earlier experiments treated the entire sheet as one UV cell,
which made the local branchlet cards sample unrelated organs.  This tool keeps
the project-bound generated pixels intact, emits twelve independent branchlet
cells, and derives one narrow bark support cell for the 3D branch skeleton.
"""

from __future__ import annotations

import argparse
from collections import deque
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image


SELECTED_CELLS = (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 15)
MAGENTA = np.array([255, 0, 255], dtype=np.uint8)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def grid_bounds(length: int, index: int) -> tuple[int, int]:
    return round(length * index / 4), round(length * (index + 1) / 4)


def visible_mask(rgb: np.ndarray) -> np.ndarray:
    delta = rgb.astype(np.float32) - MAGENTA.astype(np.float32)
    return np.sqrt(np.square(delta).sum(axis=2)) > 72.0


def key_rgba(image: Image.Image, *, grade_foliage_green: bool) -> Image.Image:
    """Extract a smooth matte and extend opaque organ colour into its edge.

    The generated source has a few mixed key/foreground edge pixels.  Solving
    those pixels as straight colour amplifies tiny errors into neon fringes.
    Instead, this routine derives alpha from key distance and propagates colour
    from connected opaque organ pixels into only the antialiased edge.  Isolated
    key noise has no opaque seed and is discarded.
    """

    rgb = np.asarray(image.convert("RGB"), dtype=np.float32)
    key = MAGENTA.astype(np.float32)
    distance = np.sqrt(np.square(rgb - key).sum(axis=2))
    alpha = np.clip((distance - 70.0) / 170.0, 0.0, 1.0)
    alpha = alpha * alpha * (3.0 - 2.0 * alpha)
    target = alpha > 0.0
    # A valid propagation seed must also be non-magenta-dominant.  This keeps
    # mixed purple matte pixels from becoming the colour source for an edge.
    non_magenta = np.minimum(rgb[..., 0], rgb[..., 2]) <= rgb[..., 1] + 12.0
    filled = (alpha >= 0.45) & non_magenta
    foreground = rgb.copy()
    queue = deque(zip(*np.nonzero(filled)))
    height, width = alpha.shape
    while queue:
        y, x = queue.popleft()
        for dy, dx in ((-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)):
            ny, nx = y + dy, x + dx
            if (
                0 <= ny < height
                and 0 <= nx < width
                and target[ny, nx]
                and not filled[ny, nx]
            ):
                foreground[ny, nx] = foreground[y, x]
                filled[ny, nx] = True
                queue.append((ny, nx))
    alpha[~filled] = 0.0
    if grade_foliage_green:
        luminance = (
            foreground[..., 0] * 0.2126
            + foreground[..., 1] * 0.7152
            + foreground[..., 2] * 0.0722
        )
        graded = np.stack(
            [
                luminance * 0.55 + 5.0,
                luminance * 1.05 + 5.0,
                luminance * 0.42 + 4.0,
            ],
            axis=2,
        )
        foreground = foreground * 0.20 + graded * 0.80
    foreground[alpha == 0.0] = 0.0
    rgba = np.concatenate(
        [foreground, np.rint(alpha[..., None] * 255.0)], axis=2
    ).astype(np.uint8)
    return Image.fromarray(rgba)


def fit_cell(cell: np.ndarray, size: int) -> tuple[Image.Image, float]:
    mask = visible_mask(cell)
    ys, xs = np.nonzero(mask)
    if not len(xs):
        raise RuntimeError("branchlet grid cell contains no non-key pixels")
    pad = 6
    left = max(0, int(xs.min()) - pad)
    right = min(cell.shape[1], int(xs.max()) + pad + 1)
    top = max(0, int(ys.min()) - pad)
    bottom = min(cell.shape[0], int(ys.max()) + pad + 1)
    crop = Image.fromarray(cell[top:bottom, left:right])
    extent = int(size * 0.88)
    scale = min(extent / crop.width, extent / crop.height)
    resized = crop.resize(
        (max(1, round(crop.width * scale)), max(1, round(crop.height * scale))),
        Image.Resampling.LANCZOS,
    )
    output = Image.new("RGB", (size, size), tuple(int(value) for value in MAGENTA))
    x = (size - resized.width) // 2
    # Bottom alignment makes the generated attachment base coincide with the
    # model-space card anchor instead of floating around the cell centre.
    y = size - resized.height - round(size * 0.055)
    output.paste(resized, (x, y))
    return output, float(mask.mean())


def bark_support(rgb: np.ndarray, size: int) -> tuple[Image.Image, int]:
    visible = rgb[visible_mask(rgb)]
    # Retain only subdued woody pixels.  Every emitted colour is sampled from
    # the project-bound organ sheet; the tool does not invent a bark palette.
    woody = visible[
        (visible[:, 0] >= visible[:, 1] * 0.72)
        & (visible[:, 0] <= visible[:, 1] * 1.85)
        & (visible[:, 1] < 115)
        & (visible[:, 2] < 105)
    ]
    if len(woody) < 64:
        raise RuntimeError("organ sheet did not provide enough woody support pixels")
    order = np.argsort(woody.sum(axis=1), kind="stable")
    woody = woody[order]
    output = np.broadcast_to(MAGENTA, (size, size, 3)).copy()
    half_width = max(8, round(size * 0.055))
    center = size // 2
    for y in range(round(size * 0.025), round(size * 0.97)):
        taper = 1.0 - 0.28 * y / size
        width = max(6, round(half_width * taper))
        for x in range(center - width, center + width + 1):
            rank = (y * 37 + x * 17 + (x - center) ** 2 * 3) % len(woody)
            output[y, x] = woody[rank]
    return Image.fromarray(output), int(len(woody))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--size", default=512, type=int)
    args = parser.parse_args()

    source = np.asarray(Image.open(args.source).convert("RGB"))
    args.output_dir.mkdir(parents=True, exist_ok=True)

    support, woody_sample_count = bark_support(source, args.size)
    support_path = args.output_dir / "branch-support.png"
    key_rgba(support, grade_foliage_green=False).save(support_path)
    outputs = [
        {
            "id": "branch-support",
            "source_cell": None,
            "path": support_path.name,
            "sha256": sha256(support_path),
        }
    ]

    for output_index, cell_index in enumerate(SELECTED_CELLS):
        row, column = divmod(cell_index, 4)
        left, right = grid_bounds(source.shape[1], column)
        top, bottom = grid_bounds(source.shape[0], row)
        output, source_coverage = fit_cell(source[top:bottom, left:right], args.size)
        path = args.output_dir / f"branchlet-{output_index}.png"
        key_rgba(output, grade_foliage_green=True).save(path)
        outputs.append(
            {
                "id": f"branchlet-{output_index}",
                "source_cell": cell_index,
                "source_cell_alpha_proxy_coverage": source_coverage,
                "path": path.name,
                "sha256": sha256(path),
            }
        )

    report = {
        "schema": "generated-shrub-branchlet-split-report-v2",
        "algorithm": "four-by-four-complete-organ-split-bottom-anchor-premultiplied-key-v2",
        "source": str(args.source),
        "source_sha256": sha256(args.source),
        "selected_cells": list(SELECTED_CELLS),
        "woody_support_sample_count": woody_sample_count,
        "outputs": outputs,
    }
    (args.output_dir / "split-report.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


if __name__ == "__main__":
    main()
