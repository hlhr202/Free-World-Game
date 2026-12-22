from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import math
from pathlib import Path
from random import Random
from tempfile import TemporaryDirectory

from PIL import Image

from vegetation_mesh import (
    MeshBuilder, Vec3, encode_ktx2_from_png, resolve_toktx_binary, serialize_glb,
    v_add, v_cross, v_norm, v_scale, v_sub,
)

ROOT = Path(__file__).resolve().parents[2] / 'assets/environment/vegetation'
GOLDEN_ANGLE = math.pi * (3 - math.sqrt(5))
ORIGIN = (0., 0., 0.)
ATLAS_GUTTER = 6
VARIANTS = 6
SCANS = {
    'fern_02': ['Rico Cilliers', 'Rob Tuytel'],
    'shrub_03': ['Rico Cilliers'],
    'grass_medium_01': ['Rico Cilliers', 'Rob Tuytel'],
    'weed_plant_02': ['Rico Cilliers', 'Rob Tuytel'],
    'shrub_sorrel_01': ['Rico Cilliers'],
}


@dataclass(frozen=True)
class Leaf:
    scan: str
    crop: tuple[int, int, int, int]
    root_u: float = 0.5
    root_v: float = 1.0


FERN = [Leaf('fern_02', (88, 110, 280, 976), 0.46), Leaf('fern_02', (321, 22, 488, 783), 0.47),
        Leaf('fern_02', (727, 107, 899, 919), 0.55)]
SHRUB = [Leaf('shrub_03', (47, 55, 278, 316), 0.74), Leaf('shrub_03', (315, 132, 536, 379), 0.38),
         Leaf('shrub_03', (12, 317, 321, 634), 0.52), Leaf('shrub_03', (461, 649, 789, 950), 0.68)]
SEED = [Leaf('grass_medium_01', (933, 20, 1027, 245), 0.24), Leaf('grass_medium_01', (554, 277, 611, 548), 0.54)]
HERBS = [Leaf('weed_plant_02', (22, 51, 266, 563), 0.65),
         Leaf('shrub_sorrel_01', (0, 0, 422, 375), 0.46, 0.48),
         Leaf('shrub_sorrel_01', (0, 446, 447, 818), 0.47, 0.48)]


def bake_atlas(leaves, size, stem_color, directory):
    files = {}
    cell_width = size[0] // len(leaves)
    for target, source, color_space in [('albedo', 'diff_alpha', 'srgb'), ('normal_roughness', 'normal_roughness', 'linear')]:
        normal = target == 'normal_roughness'
        atlas = Image.new('RGBA', size, (128, 128, 255, 210) if normal else (*stem_color, 255))
        for index, leaf in enumerate(leaves):
            folder = ROOT / 'source-candidates/external/polyhaven' / leaf.scan / '1k/derived'
            with Image.open(folder / f'{leaf.scan}_{source}_1k.png') as image:
                organ = image.crop(leaf.crop)
                if leaf.scan == 'weed_plant_02':
                    organ = organ.transpose(Image.Transpose.ROTATE_180)
                    if normal:
                        red, green, blue, roughness = organ.split()
                        organ = Image.merge('RGBA', (red.point(lambda v: 255-v), green.point(lambda v: 255-v), blue, roughness))
                if leaf.scan == 'shrub_03' and not normal:
                    red, green, blue, alpha = organ.split()
                    organ = Image.merge('RGBA', (red.point(lambda v: v*0.72), green.point(lambda v: v*0.84), blue, alpha))
                inner_size = (cell_width - 2*ATLAS_GUTTER, size[1] - 4*ATLAS_GUTTER)
                atlas.paste(organ.resize(inner_size, Image.Resampling.LANCZOS), (index*cell_width + ATLAS_GUTTER, ATLAS_GUTTER))
        png = directory / f'atlas_{target}.png'
        atlas.save(png)
        texture = png.with_suffix('.ktx2')
        encode_ktx2_from_png(resolve_toktx_binary(), png, texture, oetf=color_space)
        files[f'textures/{texture.name}'] = texture.read_bytes()
    return files


def radial(angle: float, radius: float, height: float) -> Vec3:
    return radius * math.cos(angle), height, radius * math.sin(angle)


class Plant(MeshBuilder):
    def __init__(self, leaves, size, near):
        super().__init__()
        self.leaves = leaves
        self.size = size
        self.near = near

    def vertex(self, point, normal, uv):
        return self.add_vertex(point, normal, uv, (max(0., point[1]), 0., 0., 0.))

    def stem(self, start, end, radius):
        axis = v_norm(v_sub(end, start))
        side = v_norm(v_cross(axis, (0., 0., 1.)))
        front = v_cross(side, axis)
        first = len(self.positions)
        sides = 3 if self.near else 2
        for i in range(sides):
            angle = i * math.tau / sides
            normal = v_add(v_scale(side, math.cos(angle)), v_scale(front, math.sin(angle)))
            self.vertex(v_add(start, v_scale(normal, radius)), normal, (0.45, 0.99))
            self.vertex(v_add(end, v_scale(normal, radius*0.78)), normal, (0.55, 0.99))
        for i in range(3 if self.near else 1):
            a, b = first + 2*i, first + 2*((i+1) % sides)
            self.add_tri(a, a+1, b)
            self.add_tri(b, a+1, b+1)

    def blade(self, start, angle, reach, rise, droop, width, leaf_index, segments, twist=0., ridge=False):
        across = radial(angle + math.pi/2, 1., 0.)
        columns = 3 if ridge and self.near else 2
        first = len(self.positions)
        leaf = self.leaves[leaf_index]
        atlas_width, atlas_height = self.size
        cell = atlas_width // len(self.leaves)
        for row in range(segments+1):
            v = row/segments
            t = v + leaf.root_v - 1
            center = v_add(start, radial(angle, reach*t, rise*t - droop*t*t))
            tangent = v_norm(radial(angle, reach, rise-2*droop*t))
            normal = v_norm(v_cross(across, tangent))
            tilt = twist * t
            side = v_add(v_scale(across, math.cos(tilt)), v_scale(normal, math.sin(tilt)))
            for col in range(columns):
                u = col/(columns-1)
                offset = (u - 0.5 + (0.5-leaf.root_u)*(1-v))*width
                point = v_add(center, v_scale(side, offset))
                if columns == 3 and col == 1:
                    point = v_add(point, v_scale(normal, -0.09*width*math.sin(math.pi*v)))
                tex_u = (leaf_index*cell + ATLAS_GUTTER + u*(cell-2*ATLAS_GUTTER))/atlas_width
                tex_v = (ATLAS_GUTTER + (1-v)*(atlas_height-4*ATLAS_GUTTER))/atlas_height
                if leaf_index < 0:
                    tex_u, tex_v = 0.45+0.1*u, 0.98+0.01*v
                self.vertex(point, v_cross(side, tangent), (tex_u, tex_v))
                if row and col:
                    end = first + row*columns+col
                    self.add_tri(end-columns-1, end-columns, end-1)
                    self.add_tri(end-1, end-columns, end)


def fern(plant, rng, variant):
    count = 13 + variant
    for i in range(count):
        age = (i+0.5)/count
        angle = GOLDEN_ANGLE*i + rng.uniform(-0.29, 0.29)
        spread = math.sin(age * math.pi / 2)
        reach = (0.075 + spread*0.68)*rng.uniform(0.83, 1.10)
        tip_height = rng.uniform(0.56, 0.72)*(1 - 0.79*age**1.45)
        droop = rng.uniform(1.04, 1.36)*spread
        rise = tip_height + droop
        width = rng.uniform(0.10, 0.155)*(0.76+age*0.52)
        plant.blade(ORIGIN, angle, reach, rise, droop, width, i%3, 7 if plant.near else 4,
                    rng.uniform(-0.8, 0.8), True)


def shrub(plant, rng, variant):
    for branch in range(5+variant%4):
        angle = branch*GOLDEN_ANGLE + rng.uniform(-0.27, 0.27)
        height = rng.uniform(0.32, 0.66)*(1+0.04*variant)
        reach = rng.uniform(0.2, 0.45)
        fork = radial(angle, reach*0.32, height*0.55)
        plant.stem(ORIGIN, fork, 0.012)
        for sign in [-1, 1]:
            azimuth = angle + sign*rng.uniform(0.26, 0.84)
            tip = v_add(fork, radial(azimuth, reach*0.72, height*rng.uniform(0.23, 0.56)))
            plant.stem(fork, tip, 0.006)
            for node in range(6):
                base = v_add(fork, v_scale(v_sub(tip, fork), (node+1)/6))
                direction = azimuth + (-1)**node*rng.uniform(0.4, 1.65)
                length = rng.uniform(0.11, 0.21)
                lift = rng.uniform(0.045, 0.17)
                twist = rng.uniform(-0.9, 0.9)
                plant.blade(base, direction, length, lift, 0.07, length*0.79, (node+branch)%4,
                            2 if plant.near else 1, twist, node%2 == 0)


def seed_grass(plant, rng, variant):
    for i in range(13+variant):
        angle = GOLDEN_ANGLE*i
        plant.blade(ORIGIN, angle, rng.uniform(0.08, 0.24), rng.uniform(0.31, 0.47),
                    rng.uniform(0.1, 0.29), 0.014, -1, 4 if plant.near else 2, 0.9)
    for i in range(4+variant%3):
        angle = GOLDEN_ANGLE*i
        base = radial(angle, rng.uniform(0.04, 0.16), rng.uniform(0.34, 0.56))
        plant.stem(ORIGIN, base, 0.003)
        plant.blade(base, angle, rng.uniform(0.015, 0.09), 0.2, 0.04, 0.064, i%2,
                    3 if plant.near else 2, 0.6)


def herbs(plant, rng, variant):
    sorrel = variant%2 == 1
    for i in range(8+variant):
        angle = GOLDEN_ANGLE*i
        if sorrel:
            tip = radial(angle, rng.uniform(0.04, 0.22), rng.uniform(0.12, 0.25))
            plant.stem(ORIGIN, tip, 0.002)
            plant.blade(tip, angle, 0.14, 0.026, 0.045, 0.16, 1+i%2, 2, 0.34, True)
        else:
            plant.blade(ORIGIN, angle, rng.uniform(0.12, 0.29), rng.uniform(0.25, 0.42),
                        0.16, rng.uniform(0.075, 0.14), 0, 4 if plant.near else 2, 0.68, True)


def bake(family, builder, leaves, size, stem_color):
    with TemporaryDirectory() as folder:
        files = bake_atlas(leaves, size, stem_color, Path(folder))
    for variant in range(VARIANTS):
        for detail in ('near', 'mid'):
            plant = Plant(leaves, size, detail == 'near')
            builder(plant, Random(f'{family}-{variant}'), variant)
            peak = max(point[1] for point in plant.positions)
            plant.ground_wind = [(height/peak, 0., variant/VARIANTS, 0.) for height, *_ in plant.ground_wind]
            name = f'variant_{variant+1:02d}-{detail}'
            files[f'prototypes/{name}.glb'] = serialize_glb(plant, name, generator='bake_understory.py',
                material=family, cutoff=0.38, extras={'family':family})
    fingerprint = hashlib.sha256(b''.join(files.values())).hexdigest()
    destination = ROOT / 'families' / family / fingerprint
    for path, payload in files.items():
        output = destination / path
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(payload)
    provenance = {'license':'CC0 1.0 Universal', 'license_url':'https://polyhaven.com/license', 'attribution_required':False,
                  'sources':[{'url':f'https://polyhaven.com/a/{scan}', 'authors':', '.join(SCANS[scan])} for scan in sorted({leaf.scan for leaf in leaves})]}
    (destination/'source-registration.json').write_text(json.dumps(provenance, indent=2)+'\n')
    print(family, fingerprint)


if __name__ == '__main__':
    bake('forest_fern_broadleaf_v1', fern, FERN, (600, 960), (78, 103, 37))
    bake('woodland_low_shrub_v1', shrub, SHRUB, (1024, 320), (90, 72, 40))
    bake('meadow_seed_grass_v1', seed_grass, SEED, (192, 352), (113, 128, 57))
    bake('woodland_herbs', herbs, HERBS, (936, 456), (68, 108, 44))
