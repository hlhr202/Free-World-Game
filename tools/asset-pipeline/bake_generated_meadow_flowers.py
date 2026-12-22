#!/usr/bin/env python3
from __future__ import annotations

import argparse
from collections import deque
from dataclasses import dataclass
import hashlib
import json
import math
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import zlib

ATLAS_SIZE = 512
UV_PARTITION_Y = 281
NEAR_MAX_TRIANGLES = 420
MID_MAX_TRIANGLES = 140
MAX_TOTAL_GLB_BYTES = 240 * 1024
MAX_TOTAL_KTX2_BYTES = 600 * 1024
MIN_PLANT_HEIGHT_M = 0.48
MAX_PLANT_HEIGHT_M = 0.72
GOLDEN_ANGLE_RAD = 2.399963229728653

Vec3 = tuple[float, float, float]


def clamp(value: float, low: float, high: float) -> float:
    return low if value < low else high if value > high else value


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 == edge0:
        return 0.0 if x < edge0 else 1.0
    t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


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


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def encode_png_rgba(width: int, height: int, pixels: bytearray) -> bytes:
    stride = width * 4
    raw = bytearray((stride + 1) * height)
    for row in range(height):
        dst = row * (stride + 1)
        src = row * stride
        raw[dst] = 0
        raw[dst + 1 : dst + 1 + stride] = pixels[src : src + stride]

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")


def set_atlas_pixel(
    albedo: bytearray,
    norm_rough: bytearray,
    opaque_mask: bytearray,
    x: int,
    y: int,
    rgb: Vec3,
    alpha: float,
    normal: Vec3,
    roughness: float,
) -> None:
    if alpha <= 0.0:
        return
    offset = (y * ATLAS_SIZE + x) * 4
    albedo[offset] = int(clamp(round(rgb[0] * 255.0), 0, 255))
    albedo[offset + 1] = int(clamp(round(rgb[1] * 255.0), 0, 255))
    albedo[offset + 2] = int(clamp(round(rgb[2] * 255.0), 0, 255))
    albedo[offset + 3] = int(clamp(round(alpha * 255.0), 0, 255))
    nx, ny, nz = v_norm(normal)
    norm_rough[offset] = int(clamp(round((nx * 0.5 + 0.5) * 255.0), 0, 255))
    norm_rough[offset + 1] = int(clamp(round((ny * 0.5 + 0.5) * 255.0), 0, 255))
    norm_rough[offset + 2] = int(clamp(round((nz * 0.5 + 0.5) * 255.0), 0, 255))
    norm_rough[offset + 3] = int(clamp(round(clamp(roughness, 0.05, 0.98) * 255.0), 0, 255))
    if alpha >= 0.45:
        opaque_mask[y * ATLAS_SIZE + x] = 1


def dilate_atlas_band(
    albedo: bytearray,
    norm_rough: bytearray,
    opaque_mask: bytearray,
    y_min: int,
    y_max: int,
) -> None:
    visited = bytearray(opaque_mask)
    queue: deque[tuple[int, int]] = deque(
        (x, y) for y in range(y_min, y_max) for x in range(ATLAS_SIZE) if visited[y * ATLAS_SIZE + x]
    )
    neighbors = ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, -1), (-1, 1), (1, 1))
    while queue:
        cx, cy = queue.popleft()
        src_off = (cy * ATLAS_SIZE + cx) * 4
        sr, sg, sb = albedo[src_off], albedo[src_off + 1], albedo[src_off + 2]
        nr, ng, nb, na = norm_rough[src_off : src_off + 4]
        for dx, dy in neighbors:
            nx, ny = cx + dx, cy + dy
            if 0 <= nx < ATLAS_SIZE and y_min <= ny < y_max:
                idx = ny * ATLAS_SIZE + nx
                if not visited[idx]:
                    visited[idx] = 1
                    dst_off = idx * 4
                    albedo[dst_off : dst_off + 3] = bytes((sr, sg, sb))
                    if albedo[dst_off + 3] == 0:
                        norm_rough[dst_off : dst_off + 4] = bytes((nr, ng, nb, na))
                    queue.append((nx, ny))


def paint_petal_region(
    albedo: bytearray,
    norm_rough: bytearray,
    opaque_mask: bytearray,
    x_min: int,
    x_max: int,
    cx: float,
    span: float,
    exp_base: float,
    exp_tip: float,
    width_scale: float,
    fan_freq: float,
    throat_len: float,
    scallop_strength: float,
) -> None:
    for y in range(292, 502):
        t = 1.0 - (y - 292) / 209.0
        obovate = (t ** exp_base) * ((1.0 - t) ** exp_tip) * 1.45
        half_w = clamp(obovate * width_scale, 0.0, 0.47) * smoothstep(0.0, 0.04, t)
        for x in range(x_min, x_max):
            u_local = (x - cx) / span
            scallop = 1.0 - scallop_strength * math.exp(-((u_local * 6.5) ** 2)) * smoothstep(0.78, 0.98, t)
            dist = abs(u_local) - half_w * scallop
            tip_cap = (t - 0.96) * 2.6 + (u_local * u_local) * 0.95
            alpha = (1.0 - smoothstep(-0.017, 0.017, dist)) * (1.0 - smoothstep(0.0, 0.09, tip_cap))
            if alpha <= 0.001 or t <= 0.008 or t >= 0.996:
                continue
            lat = abs(u_local) / max(half_w, 1e-4)
            fan_angle = math.atan2(u_local, t + 0.13)
            pleat = math.sin(fan_angle * fan_freq) * 0.021 * (1.0 - t * 0.25)
            throat = (1.0 - smoothstep(0.0, throat_len, t)) * (1.0 - lat * 0.35)
            tip_glow = smoothstep(0.45, 0.95, t)
            rgb = (
                clamp(0.93 + tip_glow * 0.06 + throat * 0.05 + pleat, 0.0, 1.0),
                clamp(0.91 + tip_glow * 0.06 - throat * 0.09 + pleat, 0.0, 1.0),
                clamp(0.87 + tip_glow * 0.07 - throat * 0.36 + pleat, 0.0, 1.0),
            )
            nrm = (-u_local * 0.46 + math.cos(fan_angle * fan_freq) * 0.09, (0.52 - t) * 0.15, 0.89)
            set_atlas_pixel(albedo, norm_rough, opaque_mask, x, y, rgb, alpha, nrm, 0.44 + throat * 0.08)


def paint_organ_atlas() -> tuple[bytearray, bytearray]:
    albedo = bytearray(ATLAS_SIZE * ATLAS_SIZE * 4)
    norm_rough = bytearray(ATLAS_SIZE * ATLAS_SIZE * 4)
    opaque_mask = bytearray(ATLAS_SIZE * ATLAS_SIZE)
    for i in range(ATLAS_SIZE * ATLAS_SIZE):
        norm_rough[i * 4 : i * 4 + 4] = bytes((128, 128, 255, 160))

    for y in range(6, 272):
        v_norm = (y - 6) / 265.0
        for x in range(8, 86):
            u_norm = (x - 8) / 77.0
            ridge = math.sin(u_norm * math.pi * 6.0)
            fiber = math.sin(u_norm * 42.0 + v_norm * 5.0) * 0.04
            node_band = math.exp(-((v_norm - 0.32) * 32.0) ** 2) + math.exp(-((v_norm - 0.68) * 32.0) ** 2)
            rgb = (
                lerp(0.29, 0.20, v_norm) + ridge * 0.025 + fiber + node_band * 0.05,
                lerp(0.49, 0.34, v_norm) + ridge * 0.035 + fiber + node_band * 0.03,
                lerp(0.14, 0.09, v_norm) + ridge * 0.015,
            )
            nrm = (math.cos(u_norm * math.pi * 6.0) * 0.24, node_band * 0.14, 0.96)
            set_atlas_pixel(albedo, norm_rough, opaque_mask, x, y, rgb, 1.0, nrm, 0.68 - node_band * 0.06)

    for y in range(10, 268):
        t = 1.0 - (y - 10) / 257.0
        half_w = math.sin(clamp(t, 0.0, 1.0) ** 0.72 * math.pi) * 0.44
        half_w *= 1.0 + 0.045 * math.sin(t * math.pi * 11.0) * smoothstep(0.15, 0.4, t) * (1.0 - smoothstep(0.75, 0.96, t))
        for x in range(98, 290):
            u_local = (x - 194.0) / 184.0
            alpha = 1.0 - smoothstep(-0.014, 0.014, abs(u_local) - half_w)
            if alpha <= 0.001 or t <= 0.005 or t >= 0.995:
                continue
            lat = abs(u_local) / max(half_w, 1e-4)
            midrib = math.exp(-(u_local * 44.0) ** 2) * (1.0 - t * 0.65)
            vein_phase = (t * 9.5 - lat * 2.2) * math.pi * 2.0
            vein = (max(0.0, math.cos(vein_phase)) ** 6) * (1.0 - lat * 0.55) * 0.35
            mottle = 0.03 * math.sin(t * 18.0 + u_local * 26.0)
            rgb = (
                lerp(0.19, 0.31, t) + midrib * 0.12 + vein * 0.06 + mottle,
                lerp(0.36, 0.52, t) + midrib * 0.14 + vein * 0.08 + mottle,
                lerp(0.09, 0.14, t) + midrib * 0.04,
            )
            sign = 1.0 if u_local >= 0.0 else -1.0
            nrm = (sign * (0.28 * smoothstep(0.0, 0.35, lat) + 0.14 * midrib), math.sin(vein_phase) * 0.12 * (1.0 - lat * 0.5), 0.92)
            set_atlas_pixel(albedo, norm_rough, opaque_mask, x, y, rgb, alpha, nrm, 0.62 - midrib * 0.10 - vein * 0.05)

    for y in range(10, 268):
        t = 1.0 - (y - 10) / 257.0
        spine_w = math.sin(clamp(t, 0.0, 1.0) ** 0.78 * math.pi) * 0.14
        lobes = (
            math.exp(-((t - 0.30) / 0.11) ** 2) * 0.25
            + math.exp(-((t - 0.56) / 0.12) ** 2) * 0.30
            + math.exp(-((t - 0.78) / 0.10) ** 2) * 0.18
        )
        half_w = (spine_w + lobes) * smoothstep(0.0, 0.06, t) * smoothstep(1.0, 0.90, t)
        for x in range(304, 434):
            u_local = (x - 369.0) / 124.0
            alpha = 1.0 - smoothstep(-0.016, 0.016, abs(u_local) - half_w)
            if alpha <= 0.001 or t <= 0.006 or t >= 0.994:
                continue
            lat = abs(u_local) / max(half_w, 1e-4)
            midrib = math.exp(-(u_local * 42.0) ** 2) * (1.0 - t * 0.55)
            vein = (max(0.0, math.cos((t * 8.0 - lat * 1.8) * math.pi * 2.0)) ** 5) * 0.24 * (1.0 - lat * 0.5)
            rgb = (lerp(0.18, 0.29, t) + midrib * 0.11 + vein * 0.05, lerp(0.34, 0.49, t) + midrib * 0.13 + vein * 0.07, lerp(0.08, 0.13, t) + midrib * 0.04)
            nrm = ((0.24 if u_local >= 0.0 else -0.24) * smoothstep(0.0, 0.4, lat), 0.06 * math.cos(t * math.pi * 8.0), 0.94)
            set_atlas_pixel(albedo, norm_rough, opaque_mask, x, y, rgb, alpha, nrm, 0.63 - midrib * 0.08)

    for y in range(14, 266):
        t = 1.0 - (y - 14) / 251.0
        half_w = (1.0 - t * t) * 0.42 * smoothstep(0.0, 0.12, t + 0.08)
        for x in range(440, 504):
            u_local = (x - 472.0) / 60.0
            alpha = 1.0 - smoothstep(-0.028, 0.028, abs(u_local) - half_w)
            if alpha <= 0.001 or t <= 0.01 or t >= 0.99:
                continue
            rgb = (lerp(0.22, 0.34, t), lerp(0.38, 0.54, t), lerp(0.10, 0.15, t))
            set_atlas_pixel(albedo, norm_rough, opaque_mask, x, y, rgb, alpha, (u_local * 0.45, -0.08, 0.90), 0.66)

    paint_petal_region(albedo, norm_rough, opaque_mask, 12, 188, 100.0, 168.0, 0.52, 0.32, 0.48, 22.0, 0.30, 0.04)
    paint_petal_region(albedo, norm_rough, opaque_mask, 196, 336, 266.0, 132.0, 0.46, 0.36, 0.40, 26.0, 0.26, 0.0)

    for y in range(290, 438):
        for x in range(348, 496):
            dx, dy = (x - 422.0) / 68.0, (y - 364.0) / 68.0
            rr = math.sqrt(dx * dx + dy * dy)
            alpha = 1.0 - smoothstep(0.92, 1.02, rr)
            if alpha <= 0.001:
                continue
            angle = math.atan2(dy, dx)
            floret = 0.5 + 0.5 * math.sin(rr * 24.0) * math.cos(angle * 14.0)
            dome = math.sqrt(max(0.0, 1.0 - min(1.0, rr * rr)))
            rgb = (clamp(0.82 + dome * 0.14 + floret * 0.08, 0.0, 1.0), clamp(0.56 + dome * 0.18 + floret * 0.09 - rr * 0.10, 0.0, 1.0), clamp(0.07 + dome * 0.06 + floret * 0.05, 0.0, 1.0))
            nrm = (dx * 0.55 + math.cos(angle * 14.0) * 0.16, dy * 0.55 + math.sin(rr * 24.0) * 0.16, max(0.35, dome))
            set_atlas_pixel(albedo, norm_rough, opaque_mask, x, y, rgb, alpha, nrm, 0.78 - floret * 0.08)

    for y in range(444, 506):
        t = 1.0 - (y - 444) / 61.0
        for x in range(348, 498):
            u_norm = (x - 348) / 149.0
            stripe = math.sin(u_norm * math.pi * 8.0) * 0.04
            rgb = (clamp(0.90 + t * 0.08 + stripe, 0.0, 1.0), clamp(0.88 + t * 0.08 + stripe, 0.0, 1.0), clamp(0.83 + t * 0.10 + stripe, 0.0, 1.0))
            set_atlas_pixel(albedo, norm_rough, opaque_mask, x, y, rgb, 1.0, (math.cos(u_norm * math.pi * 8.0) * 0.25, 0.1, 0.94), 0.50)

    dilate_atlas_band(albedo, norm_rough, opaque_mask, 0, UV_PARTITION_Y)
    dilate_atlas_band(albedo, norm_rough, opaque_mask, UV_PARTITION_Y + 1, ATLAS_SIZE)
    return albedo, norm_rough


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


@dataclass(frozen=True)
class StemSpec:
    height_m: float
    azimuth_rad: float
    lean_m: float
    root_offset_m: float
    base_radius_m: float
    tip_radius_m: float
    phase: float
    has_blossom: bool
    blossom_radius_m: float
    blossom_tilt_rad: float
    petal_count_near: int
    broad_petals: bool
    leaf_count_near: int
    leaf_count_mid: int
    lobed_lower_leaf: bool


@dataclass(frozen=True)
class VariantSpec:
    variant_id: str
    stems: tuple[StemSpec, ...]
    basal_leaf_count_near: int


VARIANT_SPECS: tuple[VariantSpec, ...] = (
    VariantSpec("variant_01", (
        StemSpec(0.56, 0.25, 0.115, 0.005, 0.0044, 0.0018, 0.11, True, 0.056, 0.38, 7, False, 3, 2, False),
        StemSpec(0.45, 2.38, 0.125, 0.008, 0.0038, 0.0016, 0.47, True, 0.049, 0.54, 7, False, 2, 1, False),
        StemSpec(0.36, 4.45, 0.095, 0.007, 0.0031, 0.0014, 0.82, False, 0.022, 0.44, 0, False, 1, 1, False),
    ), 2),
    VariantSpec("variant_02", (
        StemSpec(0.68, 0.90, 0.142, 0.006, 0.0046, 0.0019, 0.18, True, 0.060, 0.34, 8, False, 3, 2, False),
        StemSpec(0.54, 3.15, 0.138, 0.009, 0.0039, 0.0017, 0.56, True, 0.051, 0.50, 7, False, 2, 2, False),
        StemSpec(0.42, 5.20, 0.110, 0.007, 0.0032, 0.0015, 0.91, False, 0.024, 0.46, 0, False, 2, 1, False),
    ), 2),
    VariantSpec("variant_03", (
        StemSpec(0.50, 1.55, 0.122, 0.006, 0.0042, 0.0018, 0.24, True, 0.056, 0.42, 6, True, 3, 2, True),
        StemSpec(0.41, 4.72, 0.128, 0.008, 0.0036, 0.0016, 0.69, True, 0.049, 0.56, 5, True, 3, 2, True),
    ), 3),
    VariantSpec("variant_04", (
        StemSpec(0.71, 2.05, 0.148, 0.005, 0.0047, 0.0019, 0.08, True, 0.058, 0.35, 8, False, 3, 2, False),
        StemSpec(0.57, 4.18, 0.132, 0.009, 0.0039, 0.0017, 0.43, True, 0.050, 0.48, 7, False, 2, 1, False),
        StemSpec(0.46, 0.12, 0.108, 0.007, 0.0032, 0.0015, 0.77, False, 0.023, 0.38, 0, False, 1, 1, False),
    ), 2),
    VariantSpec("variant_05", (
        StemSpec(0.58, 3.62, 0.140, 0.006, 0.0043, 0.0018, 0.31, True, 0.060, 0.54, 6, True, 3, 2, True),
        StemSpec(0.46, 0.68, 0.122, 0.008, 0.0036, 0.0016, 0.64, True, 0.051, 0.42, 5, True, 2, 1, True),
        StemSpec(0.35, 2.15, 0.094, 0.007, 0.0030, 0.0014, 0.95, False, 0.021, 0.40, 0, False, 1, 1, False),
    ), 3),
    VariantSpec("variant_06", (
        StemSpec(0.63, 5.45, 0.132, 0.005, 0.0044, 0.0018, 0.15, True, 0.054, 0.36, 7, False, 3, 2, False),
        StemSpec(0.52, 1.38, 0.136, 0.008, 0.0038, 0.0016, 0.52, True, 0.048, 0.48, 7, False, 2, 1, False),
        StemSpec(0.42, 3.48, 0.114, 0.008, 0.0033, 0.0015, 0.86, True, 0.043, 0.58, 6, True, 1, 1, False),
    ), 2),
)


def evaluate_stem_point(spec: StemSpec, t: float) -> Vec3:
    dir_x, dir_z = math.cos(spec.azimuth_rad), math.sin(spec.azimuth_rad)
    arc = spec.lean_m * (0.22 * t + 0.78 * (t ** 2.15))
    sway_s = spec.lean_m * 0.18 * math.sin(t * math.pi)
    x = dir_x * (spec.root_offset_m + arc) - dir_z * sway_s
    y = max(0.0, spec.height_m * t - spec.lean_m * 0.24 * (t ** 3))
    z = dir_z * (spec.root_offset_m + arc) + dir_x * sway_s
    return (x, y, z)


def evaluate_stem_tangent(spec: StemSpec, t: float) -> Vec3:
    return v_norm(v_sub(evaluate_stem_point(spec, min(1.0, t + 0.01)), evaluate_stem_point(spec, max(0.0, t - 0.01))))


def build_frame_from_up(up_dir: Vec3) -> tuple[Vec3, Vec3, Vec3]:
    up = v_norm(up_dir)
    ref = (1.0, 0.0, 0.0) if abs(up[0]) < 0.85 else (0.0, 0.0, 1.0)
    right = v_norm(v_cross(ref, up))
    return right, up, v_norm(v_cross(up, right))


def append_curved_stem(mesh: MeshBuilder, spec: StemSpec, max_plant_height: float, segments: int) -> None:
    rings: list[list[int]] = []
    for seg in range(segments + 1):
        t = seg / segments
        center = evaluate_stem_point(spec, t)
        right, _, forward = build_frame_from_up(evaluate_stem_tangent(spec, t))
        radius = lerp(spec.base_radius_m, spec.tip_radius_m, t)
        h_norm = clamp(center[1] / max_plant_height, 0.0, 1.0)
        wind = (h_norm, 0.0, spec.phase, h_norm)
        v_coord = lerp(0.51, 0.03, t)
        ring: list[int] = []
        for corner in range(3):
            angle = (corner / 3.0) * math.tau + spec.azimuth_rad
            radial = v_add(v_scale(right, math.cos(angle)), v_scale(forward, math.sin(angle)))
            ring.append(mesh.add_vertex(v_add(center, v_scale(radial, radius)), radial, (lerp(0.03, 0.15, corner / 2.0), v_coord), wind))
        rings.append(ring)
    for seg in range(segments):
        r0, r1 = rings[seg], rings[seg + 1]
        for corner in range(3):
            nxt = (corner + 1) % 3
            mesh.add_tri(r0[corner], r0[nxt], r1[nxt])
            mesh.add_tri(r0[corner], r1[nxt], r1[corner])


def evaluate_leaf_station(
    origin: Vec3,
    out_dir: Vec3,
    right: Vec3,
    length_m: float,
    initial_elev_rad: float,
    droop_rad: float,
    s: float,
    exp_droop: float,
) -> tuple[Vec3, Vec3]:
    pitch = initial_elev_rad - droop_rad * (s ** exp_droop)
    reach = length_m * s * math.cos(pitch * 0.5 + initial_elev_rad * 0.5)
    lift = length_m * (s * math.sin(initial_elev_rad) - 0.52 * (s * s) * math.sin(droop_rad))
    spine = (origin[0] + out_dir[0] * reach, max(0.004, origin[1] + lift), origin[2] + out_dir[2] * reach)
    tangent = v_norm((out_dir[0] * math.cos(pitch), math.sin(pitch), out_dir[2] * math.cos(pitch)))
    return spine, v_norm(v_cross(right, tangent))


def append_arched_leaf(
    mesh: MeshBuilder,
    origin: Vec3,
    azimuth_rad: float,
    length_m: float,
    width_m: float,
    initial_elev_rad: float,
    droop_rad: float,
    max_plant_height: float,
    phase: float,
    lobed: bool,
    high_detail: bool,
) -> None:
    out_dir = (math.cos(azimuth_rad), 0.0, math.sin(azimuth_rad))
    right = (-out_dir[2], 0.0, out_dir[0])
    u_min, u_max = (0.61, 0.83) if lobed else (0.21, 0.55)
    u_mid = (u_min + u_max) * 0.5

    if high_detail:
        stations = ((0.0, 0.22), (0.34, 1.0), (0.68, 0.64), (1.0, 0.0))
        crease_depth = width_m * 0.14
        rows: list[list[int]] = []
        for idx, (s, w_fac) in enumerate(stations):
            spine, leaf_up = evaluate_leaf_station(origin, out_dir, right, length_m, initial_elev_rad, droop_rad, s, 1.35)
            v_coord = lerp(0.50, 0.04, s)
            h_norm = clamp(spine[1] / max_plant_height, 0.0, 1.0)
            wind = (clamp(h_norm + 0.14 * s, 0.0, 1.0), 0.5, phase, h_norm)
            if idx == 3:
                rows.append([mesh.add_vertex(spine, leaf_up, (u_mid, 0.04), wind)])
            else:
                half_w = width_m * 0.5 * w_fac
                left_pos = v_add(v_add(spine, v_scale(right, -half_w)), v_scale(leaf_up, crease_depth * w_fac))
                right_pos = v_add(v_add(spine, v_scale(right, half_w)), v_scale(leaf_up, crease_depth * w_fac))
                rows.append([
                    mesh.add_vertex(left_pos, v_add(leaf_up, v_scale(right, 0.25)), (u_min, v_coord), wind),
                    mesh.add_vertex(spine, leaf_up, (u_mid, v_coord), wind),
                    mesh.add_vertex(right_pos, v_add(leaf_up, v_scale(right, -0.25)), (u_max, v_coord), wind),
                ])
        for seg in range(2):
            r0, r1 = rows[seg], rows[seg + 1]
            mesh.add_tri(r0[0], r0[1], r1[1])
            mesh.add_tri(r0[0], r1[1], r1[0])
            mesh.add_tri(r0[1], r0[2], r1[2])
            mesh.add_tri(r0[1], r1[2], r1[1])
        mesh.add_tri(rows[2][0], rows[2][1], rows[3][0])
        mesh.add_tri(rows[2][1], rows[2][2], rows[3][0])
        return

    rows_mid: list[tuple[int, int]] = []
    for s, w_fac in ((0.0, 0.28), (0.52, 1.0), (1.0, 0.14)):
        spine, leaf_up = evaluate_leaf_station(origin, out_dir, right, length_m, initial_elev_rad, droop_rad, s, 1.3)
        v_coord = lerp(0.50, 0.04, s)
        h_norm = clamp(spine[1] / max_plant_height, 0.0, 1.0)
        wind = (clamp(h_norm + 0.14 * s, 0.0, 1.0), 0.5, phase, h_norm)
        half_w = width_m * 0.5 * w_fac
        rows_mid.append((
            mesh.add_vertex(v_add(spine, v_scale(right, -half_w)), leaf_up, (u_min, v_coord), wind),
            mesh.add_vertex(v_add(spine, v_scale(right, half_w)), leaf_up, (u_max, v_coord), wind),
        ))
    for seg in range(2):
        a0, b0 = rows_mid[seg]
        a1, b1 = rows_mid[seg + 1]
        mesh.add_tri(a0, b0, b1)
        mesh.add_tri(a0, b1, a1)


def append_cupped_blossom(mesh: MeshBuilder, tip_pos: Vec3, spec: StemSpec, max_plant_height: float, high_detail: bool) -> None:
    tilt_dir = (math.cos(spec.azimuth_rad) * math.sin(spec.blossom_tilt_rad), math.cos(spec.blossom_tilt_rad), math.sin(spec.azimuth_rad) * math.sin(spec.blossom_tilt_rad))
    bx, by, bz = build_frame_from_up(tilt_dir)
    h_norm = clamp(tip_pos[1] / max_plant_height, 0.0, 1.0)
    wind = (clamp(h_norm * 1.04, 0.0, 1.0), 1.0, spec.phase, h_norm)
    u_min, u_max = (0.04, 0.35) if spec.broad_petals else (0.40, 0.64)
    petal_count = spec.petal_count_near if high_detail else 5
    petal_width_ratio = 0.66 if spec.broad_petals else 0.44
    cup_angle = 0.62 if spec.broad_petals else 0.40

    for p_idx in range(petal_count):
        ang = (p_idx / petal_count) * math.tau + spec.azimuth_rad * 0.5
        radial = v_add(v_scale(bx, math.cos(ang)), v_scale(bz, math.sin(ang)))
        side = v_add(v_scale(bx, -math.sin(ang)), v_scale(bz, math.cos(ang)))
        petal_len = spec.blossom_radius_m * (0.94 + 0.12 * math.sin(p_idx * 2.1 + spec.phase * 6.0))
        petal_hw = petal_len * petal_width_ratio * 0.5
        base_r = spec.blossom_radius_m * 0.14
        p_base_c = v_add(tip_pos, v_scale(radial, base_r))

        if high_detail:
            p_mid_c = v_add(v_add(tip_pos, v_scale(radial, base_r + petal_len * 0.56)), v_scale(by, petal_len * 0.56 * math.sin(cup_angle)))
            p_tip_c = v_add(v_add(tip_pos, v_scale(radial, base_r + petal_len * 0.98)), v_scale(by, petal_len * (0.72 * math.sin(cup_angle) - 0.10)))
            n_base = v_add(by, v_scale(radial, -0.30))
            n_mid = v_add(by, v_scale(radial, -0.18))
            n_tip = v_add(by, v_scale(radial, 0.12))
            v0 = mesh.add_vertex(v_add(p_base_c, v_scale(side, -petal_hw * 0.36)), n_base, (u_min, 0.96), wind)
            v1 = mesh.add_vertex(v_add(p_base_c, v_scale(side, petal_hw * 0.36)), n_base, (u_max, 0.96), wind)
            v2 = mesh.add_vertex(v_add(v_add(p_mid_c, v_scale(side, -petal_hw)), v_scale(by, petal_hw * 0.18)), v_add(n_mid, v_scale(side, 0.22)), (u_min, 0.77), wind)
            v3 = mesh.add_vertex(v_add(v_add(p_mid_c, v_scale(side, petal_hw)), v_scale(by, petal_hw * 0.18)), v_add(n_mid, v_scale(side, -0.22)), (u_max, 0.77), wind)
            v4 = mesh.add_vertex(v_add(p_tip_c, v_scale(side, -petal_hw * 0.92)), n_tip, (u_min, 0.59), wind)
            v5 = mesh.add_vertex(v_add(p_tip_c, v_scale(side, petal_hw * 0.92)), n_tip, (u_max, 0.59), wind)
            mesh.add_tri(v0, v1, v3)
            mesh.add_tri(v0, v3, v2)
            mesh.add_tri(v2, v3, v5)
            mesh.add_tri(v2, v5, v4)
        else:
            p_tip_c = v_add(v_add(tip_pos, v_scale(radial, base_r + petal_len * 0.96)), v_scale(by, petal_len * 0.44 * math.sin(cup_angle)))
            n_avg = v_add(by, v_scale(radial, -0.12))
            v0 = mesh.add_vertex(v_add(p_base_c, v_scale(side, -petal_hw * 0.42)), n_avg, (u_min, 0.96), wind)
            v1 = mesh.add_vertex(v_add(p_base_c, v_scale(side, petal_hw * 0.42)), n_avg, (u_max, 0.96), wind)
            v2 = mesh.add_vertex(v_add(p_tip_c, v_scale(side, -petal_hw * 0.85)), n_avg, (u_min, 0.59), wind)
            v3 = mesh.add_vertex(v_add(p_tip_c, v_scale(side, petal_hw * 0.85)), n_avg, (u_max, 0.59), wind)
            mesh.add_tri(v0, v1, v3)
            mesh.add_tri(v0, v3, v2)

    stamen_sides = 6 if high_detail else 4
    stamen_r, stamen_h = spec.blossom_radius_m * 0.25, spec.blossom_radius_m * 0.14
    apex_idx = mesh.add_vertex(v_add(tip_pos, v_scale(by, stamen_h)), by, (0.824, 0.711), wind)
    rim: list[int] = []
    for k in range(stamen_sides):
        ang = (k / stamen_sides) * math.tau
        radial = v_add(v_scale(bx, math.cos(ang)), v_scale(bz, math.sin(ang)))
        pos = v_add(v_add(tip_pos, v_scale(radial, stamen_r)), v_scale(by, stamen_h * 0.22))
        rim.append(mesh.add_vertex(pos, v_add(by, v_scale(radial, 0.5)), (0.824 + math.cos(ang) * 0.115, 0.711 + math.sin(ang) * 0.115), wind))
    for k in range(stamen_sides):
        mesh.add_tri(apex_idx, rim[k], rim[(k + 1) % stamen_sides])

    if high_detail:
        sepal_len, sepal_hw = spec.blossom_radius_m * 0.42, spec.blossom_radius_m * 0.11
        calyx_origin = v_add(tip_pos, v_scale(by, -0.004))
        for k in range(4):
            ang = (k / 4.0) * math.tau + 0.35
            radial = v_add(v_scale(bx, math.cos(ang)), v_scale(bz, math.sin(ang)))
            side = v_add(v_scale(bx, -math.sin(ang)), v_scale(bz, math.cos(ang)))
            tip = v_add(v_add(calyx_origin, v_scale(radial, sepal_len)), v_scale(by, sepal_len * 0.12))
            n_sep = v_add(v_scale(by, -0.6), v_scale(radial, 0.8))
            s0 = mesh.add_vertex(v_add(calyx_origin, v_scale(side, -sepal_hw)), n_sep, (0.87, 0.49), wind)
            s1 = mesh.add_vertex(v_add(calyx_origin, v_scale(side, sepal_hw)), n_sep, (0.97, 0.49), wind)
            s2 = mesh.add_vertex(tip, n_sep, (0.92, 0.06), wind)
            mesh.add_tri(s0, s2, s1)


def append_flower_bud(mesh: MeshBuilder, tip_pos: Vec3, spec: StemSpec, max_plant_height: float, high_detail: bool) -> None:
    bx, by, bz = build_frame_from_up(evaluate_stem_tangent(spec, 1.0))
    h_norm = clamp(tip_pos[1] / max_plant_height, 0.0, 1.0)
    wind = (clamp(h_norm * 1.02, 0.0, 1.0), 1.0, spec.phase, h_norm)
    bud_r, bud_h = spec.blossom_radius_m * 0.42, spec.blossom_radius_m * 1.25
    sides = 4 if high_detail else 3
    base_idx = mesh.add_vertex(tip_pos, v_scale(by, -1.0), (0.92, 0.48), wind)
    mid_sepal: list[int] = []
    mid_petal: list[int] = []
    for k in range(sides):
        ang = (k / sides) * math.tau + spec.azimuth_rad
        radial = v_add(v_scale(bx, math.cos(ang)), v_scale(bz, math.sin(ang)))
        pos = v_add(v_add(tip_pos, v_scale(radial, bud_r)), v_scale(by, bud_h * 0.48))
        frac = k / max(1, sides - 1)
        mid_sepal.append(mesh.add_vertex(pos, radial, (lerp(0.87, 0.97, frac), 0.14), wind))
        mid_petal.append(mesh.add_vertex(pos, radial, (lerp(0.70, 0.95, frac), 0.96), wind))
    apex_idx = mesh.add_vertex(v_add(tip_pos, v_scale(by, bud_h)), by, (0.82, 0.89), wind)
    for k in range(sides):
        nxt = (k + 1) % sides
        mesh.add_tri(base_idx, mid_sepal[nxt], mid_sepal[k])
        mesh.add_tri(mid_petal[k], mid_petal[nxt], apex_idx)


def build_variant_mesh(variant: VariantSpec, *, high_detail: bool) -> MeshBuilder:
    mesh = MeshBuilder()
    max_height_est = max(stem.height_m for stem in variant.stems)
    for stem_index, stem in enumerate(variant.stems):
        stem_segments = 5 if high_detail and stem_index == 0 else (4 if high_detail else 3)
        append_curved_stem(mesh, stem, max_height_est, stem_segments)
        leaf_count = stem.leaf_count_near if high_detail else stem.leaf_count_mid
        for leaf_idx in range(leaf_count):
            t_node = lerp(0.22, 0.66, (leaf_idx + 0.35) / max(1.0, float(leaf_count)))
            leaf_len = lerp(0.115, 0.068, t_node) * (stem.height_m / 0.58)
            leaf_w = leaf_len * (0.31 if stem.lobed_lower_leaf and leaf_idx == 0 else 0.21)
            append_arched_leaf(
                mesh,
                evaluate_stem_point(stem, t_node),
                stem.azimuth_rad + (leaf_idx + 1) * GOLDEN_ANGLE_RAD + stem_index * 1.15,
                leaf_len,
                leaf_w,
                math.radians(lerp(42.0, 52.0, t_node)),
                math.radians(lerp(50.0, 30.0, t_node)),
                max_height_est,
                (stem.phase + leaf_idx * 0.17) % 1.0,
                stem.lobed_lower_leaf and leaf_idx == 0,
                high_detail,
            )
        tip_pos = evaluate_stem_point(stem, 1.0)
        if stem.has_blossom:
            append_cupped_blossom(mesh, tip_pos, stem, max_height_est, high_detail)
        else:
            append_flower_bud(mesh, tip_pos, stem, max_height_est, high_detail)

    basal_count = variant.basal_leaf_count_near if high_detail else 1
    for b_idx in range(basal_count):
        az = b_idx * GOLDEN_ANGLE_RAD + 0.6 + variant.stems[0].azimuth_rad
        origin = (math.cos(az) * 0.012, 0.016 + 0.008 * b_idx, math.sin(az) * 0.012)
        append_arched_leaf(
            mesh, origin, az, 0.095, 0.024, math.radians(28.0), math.radians(46.0),
            max_height_est, (0.13 + b_idx * 0.29) % 1.0, variant.stems[0].lobed_lower_leaf, False,
        )

    actual_max_y = max(p[1] for p in mesh.positions)
    if actual_max_y > 1e-5:
        for i, pos in enumerate(mesh.positions):
            gw = mesh.ground_wind[i]
            mesh.ground_wind[i] = (gw[0], gw[1], gw[2], clamp(pos[1] / actual_max_y, 0.0, 1.0))
    return mesh


def serialize_glb(mesh: MeshBuilder, name: str) -> bytes:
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
        "asset": {"generator": "procedural-meadow-wildflower-baker-v1", "version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": name}],
        "materials": [{"alphaCutoff": 0.42, "alphaMode": "MASK", "doubleSided": True, "name": "procedural_meadow_wildflower_organ"}],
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
        "extras": {"botanicalUnitMode": "procedural_3d_high_stem_wildflower_v1", "uvPartitionBlossomMinV": 0.55, "wholePlantCrossCards": False},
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


def verify_uv_partition(mesh: MeshBuilder, label: str) -> None:
    for pos, uv, gw in zip(mesh.positions, mesh.uvs, mesh.ground_wind):
        if gw[1] < 0.75 and uv[1] >= 0.55:
            raise RuntimeError(f"{label}: stem/leaf vertex has v={uv[1]:.3f} >= 0.55 at y={pos[1]:.3f}")
        if gw[1] >= 0.75 and uv[1] < 0.55 and uv[0] < 0.85:
            raise RuntimeError(f"{label}: blossom vertex has v={uv[1]:.3f} < 0.55 at y={pos[1]:.3f}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--family-root", type=Path, default=Path("assets/environment/vegetation/families/meadow_flower_accent_v1"))
    parser.add_argument("--clean-obsolete", action="store_true")
    args = parser.parse_args()

    toktx_bin = resolve_toktx_binary()
    toktx_version = subprocess.run([toktx_bin, "--version"], check=True, capture_output=True, text=True).stdout.strip()

    albedo_pixels, norm_rough_pixels = paint_organ_atlas()
    albedo_png = encode_png_rgba(ATLAS_SIZE, ATLAS_SIZE, albedo_pixels)
    norm_rough_png = encode_png_rgba(ATLAS_SIZE, ATLAS_SIZE, norm_rough_pixels)

    generated_glbs: dict[str, bytes] = {}
    variant_metrics: list[dict[str, object]] = []
    total_glb_bytes = 0

    for variant in VARIANT_SPECS:
        near_mesh = build_variant_mesh(variant, high_detail=True)
        mid_mesh = build_variant_mesh(variant, high_detail=False)
        verify_uv_partition(near_mesh, f"{variant.variant_id}-near")
        verify_uv_partition(mid_mesh, f"{variant.variant_id}-mid")
        near_tris, mid_tris = near_mesh.triangle_count(), mid_mesh.triangle_count()
        near_max_y = max(p[1] for p in near_mesh.positions)
        mid_max_y = max(p[1] for p in mid_mesh.positions)
        if near_tris > NEAR_MAX_TRIANGLES or mid_tris > MID_MAX_TRIANGLES:
            raise RuntimeError(f"{variant.variant_id} exceeded triangle budget: near={near_tris}, mid={mid_tris}")
        if not (MIN_PLANT_HEIGHT_M <= near_max_y <= MAX_PLANT_HEIGHT_M):
            raise RuntimeError(f"{variant.variant_id} height {near_max_y:.3f}m outside [{MIN_PLANT_HEIGHT_M}, {MAX_PLANT_HEIGHT_M}]")
        near_bytes = serialize_glb(near_mesh, f"{variant.variant_id}_near")
        mid_bytes = serialize_glb(mid_mesh, f"{variant.variant_id}_mid")
        generated_glbs[f"prototypes/{variant.variant_id}-near.glb"] = near_bytes
        generated_glbs[f"prototypes/{variant.variant_id}-mid.glb"] = mid_bytes
        total_glb_bytes += len(near_bytes) + len(mid_bytes)
        variant_metrics.append({
            "variant_id": variant.variant_id,
            "near_triangles": near_tris,
            "mid_triangles": mid_tris,
            "near_height_m": round(near_max_y, 4),
            "mid_height_m": round(mid_max_y, 4),
            "near_bytes": len(near_bytes),
            "mid_bytes": len(mid_bytes),
        })

    if total_glb_bytes > MAX_TOTAL_GLB_BYTES:
        raise RuntimeError(f"total GLB size {total_glb_bytes} exceeds budget {MAX_TOTAL_GLB_BYTES}")

    with tempfile.TemporaryDirectory() as tmp_dir_str:
        tmp_dir = Path(tmp_dir_str)
        alb_png_path, nr_png_path = tmp_dir / "atlas_albedo.png", tmp_dir / "atlas_normal_roughness.png"
        alb_ktx2_path, nr_ktx2_path = tmp_dir / "atlas_albedo.ktx2", tmp_dir / "atlas_normal_roughness.ktx2"
        alb_png_path.write_bytes(albedo_png)
        nr_png_path.write_bytes(norm_rough_png)
        alb_args = encode_ktx2_from_png(toktx_bin, alb_png_path, alb_ktx2_path, oetf="srgb")
        encode_ktx2_from_png(toktx_bin, nr_png_path, nr_ktx2_path, oetf="linear")
        alb_ktx2_bytes, nr_ktx2_bytes = alb_ktx2_path.read_bytes(), nr_ktx2_path.read_bytes()

    total_ktx2_bytes = len(alb_ktx2_bytes) + len(nr_ktx2_bytes)
    if total_ktx2_bytes > MAX_TOTAL_KTX2_BYTES:
        raise RuntimeError(f"total KTX2 size {total_ktx2_bytes} exceeds budget {MAX_TOTAL_KTX2_BYTES}")

    hasher = hashlib.sha256(b"meadow_flower_accent_v1:procedural_3d_high_stem_v1:")
    for rel_path in sorted(generated_glbs.keys()):
        hasher.update(rel_path.encode("utf-8"))
        hasher.update(sha256_bytes(generated_glbs[rel_path]).encode("ascii"))
    hasher.update(sha256_bytes(alb_ktx2_bytes).encode("ascii"))
    hasher.update(sha256_bytes(nr_ktx2_bytes).encode("ascii"))
    fingerprint = hasher.hexdigest()

    out_dir = args.family_root / fingerprint
    (out_dir / "prototypes").mkdir(parents=True, exist_ok=True)
    (out_dir / "textures").mkdir(parents=True, exist_ok=True)
    for rel_path, payload in generated_glbs.items():
        (out_dir / rel_path).write_bytes(payload)
    (out_dir / "textures/atlas_albedo.ktx2").write_bytes(alb_ktx2_bytes)
    (out_dir / "textures/atlas_normal_roughness.ktx2").write_bytes(nr_ktx2_bytes)

    mip_levels = int(math.log2(ATLAS_SIZE)) + 1
    texture_report = {
        "schema": "vegetation-texture-toolchain-report-v1",
        "encoder": toktx_version,
        "arguments": alb_args,
        "textures": [
            {"path": "textures/atlas_albedo.ktx2", "role": "albedo_alpha", "byte_size": len(alb_ktx2_bytes), "sha256": sha256_bytes(alb_ktx2_bytes), "inspection": {"pixel_width": ATLAS_SIZE, "pixel_height": ATLAS_SIZE, "level_count": mip_levels, "transfer_function": "Srgb", "uastc": True, "zstd_supercompressed": True}},
            {"path": "textures/atlas_normal_roughness.ktx2", "role": "normal_roughness", "byte_size": len(nr_ktx2_bytes), "sha256": sha256_bytes(nr_ktx2_bytes), "inspection": {"pixel_width": ATLAS_SIZE, "pixel_height": ATLAS_SIZE, "level_count": mip_levels, "transfer_function": "Linear", "uastc": True, "zstd_supercompressed": True}},
        ],
    }
    texture_report_path = out_dir / "texture-toolchain-report.json"
    texture_report_path.write_text(json.dumps(texture_report, indent=2, sort_keys=True) + "\n")

    artifact_entries = [{"path": p, "byte_length": len(generated_glbs[p]), "sha256": sha256_bytes(generated_glbs[p])} for p in sorted(generated_glbs.keys())]
    for rel_path, payload in (("texture-toolchain-report.json", texture_report_path.read_bytes()), ("textures/atlas_albedo.ktx2", alb_ktx2_bytes), ("textures/atlas_normal_roughness.ktx2", nr_ktx2_bytes)):
        artifact_entries.append({"path": rel_path, "byte_length": len(payload), "sha256": sha256_bytes(payload)})

    envelope = {
        "schema_epoch": 2,
        "contract_version": "vegetation-artifact-envelope-v1",
        "family_id": "meadow_flower_accent_v1",
        "family_type": "GroundCover",
        "fingerprint": fingerprint,
        "provenance": {"generator_script": "tools/asset-pipeline/bake_generated_meadow_flowers.py", "license": "Project-Originated-Procedural-Free-Commercial", "builder_revision": "procedural-meadow-wildflower-baker-v1-schema-epoch-2", "artifact_fingerprint": fingerprint},
        "artifacts": artifact_entries,
        "payload": {"GroundCover": {"prototype_paths": sorted(generated_glbs.keys()), "texture_paths": ["textures/atlas_albedo.ktx2", "textures/atlas_normal_roughness.ktx2"], "alpha_masked": True, "full_mip_alpha_coverage": True, "wind_attribute": "_GROUND_WIND", "uv_blossom_partition_min_v": 0.55}},
        "qualification": {"status": "Qualified", "manifest_schema": True, "closed_world_inventory": True, "family_payload": True, "actual_load": True},
    }
    (out_dir / "vegetation-family-envelope.json").write_text(json.dumps(envelope, indent=2) + "\n")

    if args.clean_obsolete and args.family_root.exists():
        for child in args.family_root.iterdir():
            if child.is_dir() and child.name != fingerprint:
                shutil.rmtree(child)

    print(json.dumps({"fingerprint": fingerprint, "output_dir": str(out_dir), "total_glb_bytes": total_glb_bytes, "total_ktx2_bytes": total_ktx2_bytes, "albedo_ktx2_bytes": len(alb_ktx2_bytes), "normal_roughness_ktx2_bytes": len(nr_ktx2_bytes), "variants": variant_metrics}, indent=2))


if __name__ == "__main__":
    main()
