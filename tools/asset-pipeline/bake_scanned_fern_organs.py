#!/usr/bin/env python3
"""Bake twelve complete scanned fern fronds plus one stipe support cell."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

from bake_scanned_flower_organs import (
    connected_components,
    load_accessor,
    rasterize,
    sha256,
    support_strip,
)


def component_basis(
    points: np.ndarray,
) -> tuple[tuple[np.ndarray, np.ndarray, np.ndarray], np.ndarray]:
    horizontal_radius = np.linalg.norm(points[:, [0, 2]], axis=1)
    root_index = int(np.argmin(horizontal_radius + np.maximum(points[:, 1], 0.0) * 0.2))
    root = points[root_index]
    tip_index = int(np.argmax(np.linalg.norm(points - root, axis=1)))
    up = points[tip_index] - root
    up /= np.linalg.norm(up)
    centered = points - points.mean(axis=0)
    _, _, vh = np.linalg.svd(centered, full_matrices=False)
    forward = vh[-1]
    forward /= np.linalg.norm(forward)
    right = np.cross(up, forward)
    right /= np.linalg.norm(right)
    forward = np.cross(right, up)
    forward /= np.linalg.norm(forward)
    attachment = points[int(np.argmin(points @ up))]
    return (
        (right.astype(np.float32), up.astype(np.float32), forward.astype(np.float32)),
        attachment,
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--gltf", required=True, type=Path)
    parser.add_argument("--binary", required=True, type=Path)
    parser.add_argument("--albedo", required=True, type=Path)
    parser.add_argument("--normal-roughness", required=True, type=Path)
    parser.add_argument("--size", type=int, default=512)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()

    document = json.loads(args.gltf.read_text())
    binary = args.binary.read_bytes()
    albedo = np.asarray(Image.open(args.albedo).convert("RGBA"))
    normal_roughness = np.asarray(Image.open(args.normal_roughness).convert("RGBA"))
    args.output_dir.mkdir(parents=True, exist_ok=True)

    donors = []
    all_uvs = []
    for mesh_index, mesh in enumerate(document["meshes"]):
        primitive = mesh["primitives"][0]
        positions = load_accessor(
            document, binary, primitive["attributes"]["POSITION"]
        ).astype(np.float32)
        uvs = load_accessor(
            document, binary, primitive["attributes"]["TEXCOORD_0"]
        ).astype(np.float32)
        indices = load_accessor(document, binary, primitive["indices"]).reshape(-1)
        triangles = indices.astype(np.int32).reshape(-1, 3)
        components = connected_components(positions, uvs, triangles, albedo)
        ranked = sorted(
            enumerate(components),
            key=lambda item: (
                len(item[1].triangle_indices),
                float(np.linalg.norm((item[1].bounds_max - item[1].bounds_min)[[0, 2]])),
            ),
            reverse=True,
        )
        for component_index, component in ranked[:3]:
            donors.append(
                (
                    mesh_index,
                    component_index,
                    positions,
                    uvs,
                    triangles,
                    component,
                )
            )
        all_uvs.append(uvs)
    if len(donors) != 12:
        raise RuntimeError(f"expected exactly twelve complete frond donors, found {len(donors)}")

    outputs = []
    support_color, support_material, support_metrics = support_strip(
        albedo, normal_roughness, np.concatenate(all_uvs), args.size
    )
    support_color_path = args.output_dir / "stipe-support-albedo.png"
    support_material_path = args.output_dir / "stipe-support-normal-roughness.png"
    support_color.save(support_color_path)
    support_material.save(support_material_path)
    outputs.append(
        {
            "id": "stipe-support",
            "kind": "CompoundFrondSupport",
            "albedo": support_color_path.name,
            "normal_roughness": support_material_path.name,
            **support_metrics,
        }
    )

    for output_index, (
        mesh_index,
        component_index,
        positions,
        uvs,
        triangles,
        component,
    ) in enumerate(donors):
        vertex_indices = np.unique(
            triangles[component.triangle_indices].reshape(-1)
        )
        basis, anchor_position = component_basis(positions[vertex_indices])
        color, material, metrics = rasterize(
            positions,
            uvs,
            triangles,
            component.triangle_indices,
            albedo,
            normal_roughness,
            args.size,
            0.0,
            0.0,
            padding_ratio=0.06,
            basis=basis,
            anchor_position=anchor_position,
        )
        organ_id = f"frond-{output_index}"
        color_path = args.output_dir / f"{organ_id}-albedo.png"
        material_path = args.output_dir / f"{organ_id}-normal-roughness.png"
        color.save(color_path)
        material.save(material_path)
        outputs.append(
            {
                "id": organ_id,
                "kind": "CompoundFrond",
                "mesh_index": mesh_index,
                "component_index": component_index,
                "albedo": color_path.name,
                "normal_roughness": material_path.name,
                **metrics,
            }
        )

    report = {
        "schema": "scanned-fern-organ-raster-report-v1",
        "algorithm": "three-complete-connected-fronds-per-age-donor-pca-projection-v2",
        "inputs": {
            "gltf": str(args.gltf),
            "gltf_sha256": sha256(args.gltf),
            "binary": str(args.binary),
            "binary_sha256": sha256(args.binary),
            "albedo": str(args.albedo),
            "albedo_sha256": sha256(args.albedo),
            "normal_roughness": str(args.normal_roughness),
            "normal_roughness_sha256": sha256(args.normal_roughness),
        },
        "outputs": outputs,
    }
    (args.output_dir / "raster-report.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


if __name__ == "__main__":
    main()
