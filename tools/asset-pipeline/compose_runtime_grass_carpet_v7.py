#!/usr/bin/env python3
"""Compose darker source-splayed sectors with mip-resilient leaf fibres."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

from PIL import Image

import compose_runtime_grass_carpet_v6 as previous


base = previous.base
shape_blade = previous.previous.shape_blade


def grade_blade(blade: Image.Image, variation: float, texture_seed: int) -> Image.Image:
    """Apply a restrained olive gradient and continuous longitudinal structure."""
    result = blade.copy()
    pixels = result.load()
    for y in range(result.height):
        visible = [x for x in range(result.width) if pixels[x, y][3] > 8]
        if not visible:
            continue
        left = visible[0]
        right = visible[-1]
        span = max(1, right - left)
        tip = 1.0 - y / max(1, result.height - 1)
        base_color = (
            38.0 + 38.0 * tip,
            58.0 + 44.0 * tip,
            22.0 + 23.0 * tip,
        )
        height_fibre = math.sin(y * 0.045 + texture_seed * 0.71) * 1.35
        for x in visible:
            red, green, blue, alpha = pixels[x, y]
            across = (x - left) / span
            source_luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722
            source_detail = max(-4.5, min(4.5, (source_luminance - 118.0) * 0.08))
            midrib = 9.0 * math.exp(-((across - 0.5) / 0.034) ** 2)
            central_grooves = -6.0 * (
                math.exp(-((across - 0.42) / 0.035) ** 2)
                + math.exp(-((across - 0.58) / 0.035) ** 2)
            )
            side_ribs = 4.5 * (
                math.exp(-((across - 0.29) / 0.040) ** 2)
                + math.exp(-((across - 0.71) / 0.040) ** 2)
            )
            side_grooves = -3.5 * (
                math.exp(-((across - 0.22) / 0.032) ** 2)
                + math.exp(-((across - 0.78) / 0.032) ** 2)
            )
            edge_rolloff = -7.0 * (abs(across - 0.5) * 2.0) ** 2
            fibre = math.sin(across * math.tau * 4.0 + texture_seed * 0.43) * 1.8
            detail = (
                source_detail
                + midrib
                + central_grooves
                + side_ribs
                + side_grooves
                + edge_rolloff
                + fibre
                + height_fibre
            )
            pixels[x, y] = (
                round(max(0.0, min(255.0, base_color[0] * variation + detail * 0.62))),
                round(max(0.0, min(255.0, base_color[1] * variation + detail))),
                round(max(0.0, min(255.0, base_color[2] * variation + detail * 0.36))),
                alpha,
            )
    return result


def transformed_blade(
    blade: Image.Image,
    *,
    root_x: int,
    root_y: int,
    height: int,
    width_scale: float,
    angle_degrees: float,
    curve_pixels: int,
    color_variation: float,
    texture_seed: int,
) -> Image.Image:
    width = max(2, round(blade.width * height / blade.height * width_scale))
    scaled = blade.resize((width * 2, height * 2), Image.Resampling.LANCZOS)
    graded = grade_blade(scaled, color_variation, texture_seed)
    shaped = shape_blade(graded, curve_pixels * 2)
    shaped = shaped.resize(
        (max(2, shaped.width // 2), height),
        Image.Resampling.LANCZOS,
    )
    layer = Image.new("RGBA", base.CANVAS_SIZE, (0, 0, 0, 0))
    layer.alpha_composite(shaped, (root_x - shaped.width // 2, root_y - height))
    angle = math.radians(angle_degrees)
    cosine = math.cos(angle)
    sine = math.sin(angle)
    inverse = (
        cosine,
        sine,
        root_x - cosine * root_x - sine * root_y,
        -sine,
        cosine,
        root_y + sine * root_x - cosine * root_y,
    )
    return layer.transform(
        base.CANVAS_SIZE,
        Image.Transform.AFFINE,
        inverse,
        resample=Image.Resampling.BICUBIC,
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    arguments = parser.parse_args()

    source_paths = [
        arguments.input_dir / f"runtime_grass_blade_v1-{index:02}.png"
        for index in range(base.SOURCE_COUNT)
    ]
    missing = [path for path in source_paths if not path.is_file()]
    if missing:
        raise SystemExit(f"Missing Runtime blade inputs: {missing}")
    blades = [base.load_blade(path) for path in source_paths]

    plans = []
    spans = []
    for sector in range(base.SECTOR_COUNT):
        plan = previous.sector_plan(sector)
        for leaf in plan:
            leaf["angle_degrees"] = round(float(leaf["angle_degrees"]) * 1.03, 3)
        canvas = Image.new("RGBA", base.CANVAS_SIZE, (0, 0, 0, 0))
        for leaf_index, leaf in enumerate(plan):
            leaf["color_variation"] = round(
                0.92 + ((sector * 11 + leaf_index * 7) % 8) * 0.02,
                3,
            )
            layer = transformed_blade(
                blades[int(leaf["source"])],
                root_x=int(leaf["root_x"]),
                root_y=int(leaf["root_y"]),
                height=int(leaf["height"]),
                width_scale=float(leaf["width_scale"]),
                angle_degrees=float(leaf["angle_degrees"]),
                curve_pixels=int(leaf["curve_pixels"]),
                color_variation=float(leaf["color_variation"]),
                texture_seed=int(leaf["texture_seed"]),
            )
            canvas = Image.alpha_composite(canvas, layer)
        output = arguments.output_dir / f"runtime_grass_sector_v7-{sector:02}.png"
        previous.save_sector_png(canvas, output)
        plans.append({"id": f"runtime_grass_sector_v7_{sector:02}", "leaves": plan})
        spans.append(
            {
                "id": f"runtime_grass_sector_v7_{sector:02}",
                "root_span_fraction": round(previous.alpha_span_fraction(canvas, 475, 512), 6),
                "upper_span_fraction": round(previous.alpha_span_fraction(canvas, 70, 350), 6),
            }
        )

    dependency_path = Path(previous.__file__)
    derivation = {
        "schema": "runtime-grass-carpet-derivation-v6",
        "canvas_size": list(base.CANVAS_SIZE),
        "composer": {"path": str(Path(__file__)), "sha256": base.sha256(Path(__file__))},
        "algorithm_dependency": {
            "path": str(dependency_path),
            "sha256": base.sha256(dependency_path),
        },
        "source_files": [
            {"path": str(path), "sha256": base.sha256(path)} for path in source_paths
        ],
        "constraints": {
            "leaf_count_per_sector": [8, 11],
            "source_width_scale": [0.52, 0.68],
            "root_position_span_fraction": 0.20,
            "leaf_angle_degrees": [-14.5, 14.5],
            "leaf_width_envelope": {"root": 0.78, "middle": 1.03, "tip": 0.62},
            "individual_curve_pixels": [-4, 4],
            "internal_supersampling": 2,
            "transform_fringe_alpha_clear_max": 15,
            "longitudinal_material_bands": 7,
            "nominal_midrib_to_groove_green_contrast": 15,
            "root_rgb": [38, 58, 22],
            "tip_rgb": [76, 102, 45],
            "color_variation": [0.92, 1.06],
            "independent_blade_row": False,
            "color_grade": "dark-root-restrained-tip-mip-veins-v1",
        },
        "measured_alpha_spans": spans,
        "sector_plans": plans,
    }
    (arguments.output_dir.parent / "derivation.json").write_text(
        json.dumps(derivation, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
