from __future__ import annotations

import json
import math
from pathlib import Path
import shutil
import struct
import subprocess


Vec3 = tuple[float, float, float]


def v_add(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def v_sub(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def v_scale(v: Vec3, s: float) -> Vec3:
    return (v[0] * s, v[1] * s, v[2] * s)


def v_cross(a: Vec3, b: Vec3) -> Vec3:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def v_norm(v: Vec3) -> Vec3:
    length = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    return (0.0, 1.0, 0.0) if length <= 1e-8 else (v[0] / length, v[1] / length, v[2] / length)


class MeshBuilder:
    def __init__(self) -> None:
        self.positions: list[Vec3] = []
        self.normals: list[Vec3] = []
        self.uvs: list[tuple[float, float]] = []
        self.ground_wind: list[tuple[float, float, float, float]] = []
        self.indices: list[int] = []

    def add_vertex(self, pos: Vec3, normal: Vec3, uv: tuple[float, float], wind: tuple[float, float, float, float]) -> int:
        idx = len(self.positions)
        self.positions.append(pos)
        self.normals.append(v_norm(normal))
        self.uvs.append(uv)
        self.ground_wind.append(wind)
        return idx

    def add_tri(self, a: int, b: int, c: int) -> None:
        self.indices.extend((a, b, c))

    def triangle_count(self) -> int:
        return len(self.indices) // 3


def serialize_glb(mesh: MeshBuilder, name: str, *, generator: str, material: str, cutoff: float, extras: dict) -> bytes:
    vert_count = len(mesh.positions)
    if vert_count == 0 or vert_count >= 65535:
        raise RuntimeError(f"invalid vertex count for {name}: {vert_count}")
    pos_buf, nrm_buf, uv_buf, gw_buf, idx_buf = bytearray(), bytearray(), bytearray(), bytearray(), bytearray()
    min_p = [math.inf, math.inf, math.inf]
    max_p = [-math.inf, -math.inf, -math.inf]
    for p, n, uv, gw in zip(mesh.positions, mesh.normals, mesh.uvs, mesh.ground_wind):
        for axis in range(3):
            min_p[axis] = min(min_p[axis], p[axis])
            max_p[axis] = max(max_p[axis], p[axis])
        pos_buf.extend(struct.pack("<3f", *p))
        nrm_buf.extend(struct.pack("<3f", *n))
        uv_buf.extend(struct.pack("<2f", *uv))
        gw_buf.extend(struct.pack("<4f", *gw))
    for idx in mesh.indices:
        idx_buf.extend(struct.pack("<H", idx))
    while len(idx_buf) % 4 != 0:
        idx_buf.append(0)
    offsets = [0, len(pos_buf), len(pos_buf) + len(nrm_buf), len(pos_buf) + len(nrm_buf) + len(uv_buf), len(pos_buf) + len(nrm_buf) + len(uv_buf) + len(gw_buf)]
    bin_payload = bytes(pos_buf + nrm_buf + uv_buf + gw_buf + idx_buf)
    gltf = {
        "asset": {"generator": generator, "version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": name}],
        "materials": [{"alphaCutoff": cutoff, "alphaMode": "MASK", "doubleSided": True, "name": material}],
        "meshes": [{"name": f"{name}_mesh", "primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2, "_GROUND_WIND": 3}, "indices": 4, "material": 0, "mode": 4}]}],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": vert_count, "min": min_p, "max": max_p, "type": "VEC3"},
            {"bufferView": 1, "componentType": 5126, "count": vert_count, "type": "VEC3"},
            {"bufferView": 2, "componentType": 5126, "count": vert_count, "type": "VEC2"},
            {"bufferView": 3, "componentType": 5126, "count": vert_count, "type": "VEC4"},
            {"bufferView": 4, "componentType": 5123, "count": len(mesh.indices), "type": "SCALAR"},
        ],
        "bufferViews": [
            {"buffer": 0, "byteOffset": offsets[0], "byteLength": len(pos_buf)},
            {"buffer": 0, "byteOffset": offsets[1], "byteLength": len(nrm_buf)},
            {"buffer": 0, "byteOffset": offsets[2], "byteLength": len(uv_buf)},
            {"buffer": 0, "byteOffset": offsets[3], "byteLength": len(gw_buf)},
            {"buffer": 0, "byteOffset": offsets[4], "byteLength": len(mesh.indices) * 2},
        ],
        "buffers": [{"byteLength": len(bin_payload)}],
        "extras": extras,
    }
    json_bytes = json.dumps(gltf, separators=(",", ":"), sort_keys=True).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "
    header = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(json_bytes) + 8 + len(bin_payload))
    return header + struct.pack("<I4s", len(json_bytes), b"JSON") + json_bytes + struct.pack("<I4s", len(bin_payload), b"BIN\x00") + bin_payload


def resolve_toktx_binary() -> str:
    found = shutil.which("toktx")
    if found:
        return found
    homebrew_path = Path("/opt/homebrew/bin/toktx")
    if homebrew_path.exists():
        return str(homebrew_path)
    raise RuntimeError("toktx binary not found on PATH or /opt/homebrew/bin/toktx")


def encode_ktx2_from_png(toktx_bin: str, input_png: Path, output_ktx2: Path, *, oetf: str) -> list[str]:
    args = ["--t2", "--encode", "uastc", "--uastc_quality", "3", "--uastc_rdo_l", "1.0", "--uastc_rdo_m", "--zcmp", "18", "--genmipmap", "--threads", "1", "--target_type", "RGBA", "--assign_oetf", oetf]
    subprocess.run([toktx_bin, *args, str(output_ktx2), str(input_png)], check=True, capture_output=True, text=True)
    return args
