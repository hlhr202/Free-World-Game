import {
  DEFAULT_VEGETATION_CATALOG,
  type TerrainConstraint,
  type TerrainRecipe,
  type TreeSpecies,
  type VegetationProfile,
} from '@free-world/shared';
import {
  bilinearSampleField,
  CanonicalEncoder,
  OpenSimplex2,
  clamp01,
  smoothstep,
  stableHashBytes,
  type TerrainSnapshotResult,
} from './terrain-noise';
import { INLAND_ROCK_SHAPES, SHORE_ROCK_SHAPES, rockShape } from './rock-shapes';

type EcologyFilter = VegetationProfile['tree']['layers'][number]['intent']['ecology'];

export const TREE_STRIDE = 8;
export const TREE_RESIDENT_CAP = 6144;
export const SPARSE_STRIDE = 8;
const COLONY_CENTER_CAP = 3400;
const FERN_SHORE_CLEARANCE_M = 5;
const SHRUB_SHORE_CLEARANCE_M = 3.5;
const ROCK_GRID_M = 10;
const WATER_ROCK_BUDGET = 128;
const SHORE_ROCK_BAND_M = 3.2;
const MIN_EXPOSED_ROCK_M = 0.18;
const HILLSIDE_ROCK_BUDGET = 560;
const ROOT_ROCK_BUDGET = 190;
const HILLSIDE_MIN_SLOPE_DEG = 18;
const FOOTHILL_ELEVATION_M = 5;
const CANOPY_RADIUS_M = 7.5;
const HABITAT_WAVELENGTH_M = 30;
const PATCH_WAVELENGTH_M = 9;
const CLUMP_MIN_SPACING_M = 1.35;
const CLUMP_SPACING_SPAN_M = 1.75;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const SHORE_INFLUENCE_M = 16;
export const STRUCTURAL_ROCK_CAP = 1024;

const ALPINE_TIMBERLINE_MAX_ELEVATION_M = 96.0;
const SUBALPINE_TREELINE_UPPER_BAND_M = 66.0;
const DENSE_GRASS_ALPINE_CAP_M = 112.0;
const TREE_MIN_ABOVE_WATER_M = 0.25;
const TREE_MIN_SHORE_SIGNED_DIST_M = 2.0;
const SPARSE_MIN_ABOVE_WATER_M = 0.08;

export const SPARSE_SPECIES_IDS = [
  'woodland_low_shrub_v1',
  'forest_fern_broadleaf_v1',
  'meadow_seed_grass_v1',
  'meadow_flower_accent_v1',
  'rock_moss_set_01_v1',
  'woodland_herbs',
] as const;

export type SparseSpeciesId = (typeof SPARSE_SPECIES_IDS)[number];

export interface EcosystemPlacementResult {
  trees: Float32Array;
  treeCount: number;
  sparseFoliage: Float32Array;
  sparseCount: number;
  vegMacro513: Uint8Array;
}

export function getDefaultVegetationProfile(): VegetationProfile {
  const profile = DEFAULT_VEGETATION_CATALOG.profiles['default'];
  if (!profile) {
    throw new Error('Missing required default vegetation profile in DEFAULT_VEGETATION_CATALOG');
  }
  return profile;
}

function getPrimaryTreeSpecies(): TreeSpecies {
  const species = DEFAULT_VEGETATION_CATALOG.treeSpecies[0];
  if (!species) {
    throw new Error('Missing required primary tree species in DEFAULT_VEGETATION_CATALOG');
  }
  return species;
}

function mixHashU32(value: number): number {
  let mixed = Math.imul(value ^ (value >>> 16), 0x7feb352d) >>> 0;
  mixed = Math.imul(mixed ^ (mixed >>> 15), 0x846ca68b) >>> 0;
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

function hashCellSlot(
  seed: number,
  layerTag: number,
  cx: number,
  cz: number,
  slot: number,
): [number, number, number, number] {
  const h0 =
    (seed ^
      Math.imul(layerTag, 0x9e3779b1) ^
      Math.imul(cx, 0x85ebca6b) ^
      Math.imul(cz, 0xc2b2ae35) ^
      Math.imul(slot, 0x27d4eb2f)) >>>
    0;
  return [
    mixHashU32(h0),
    mixHashU32(h0 ^ 0x68bc21eb),
    mixHashU32(h0 ^ 0x02e5be93),
    mixHashU32(h0 ^ 0x967a889b),
  ];
}

const toUnit = (u32: number): number => (u32 >>> 8) / 16777216;
const inRange = (v: number, r: readonly [number, number]): boolean => v >= r[0] && v <= r[1];

function minDistToConstraints(
  wx: number,
  wz: number,
  constraints: readonly TerrainConstraint[],
): number {
  let best = Infinity;
  for (const constraint of constraints) {
    const nodes = constraint.nodes;
    const firstNode = nodes[0];
    if (!firstNode) continue;
    if (nodes.length === 1) {
      best = Math.min(
        best,
        Math.hypot(wx - firstNode.xzM[0], wz - firstNode.xzM[1]) - firstNode.halfWidthM,
      );
    } else {
      for (let j = 0; j < nodes.length - 1; j++) {
        const nodeA = nodes[j];
        const nodeB = nodes[j + 1];
        if (!nodeA || !nodeB) continue;
        const [ax, az] = nodeA.xzM;
        const [bx, bz] = nodeB.xzM;
        const sx = bx - ax;
        const sz = bz - az;
        const l2 = sx * sx + sz * sz;
        const t =
          l2 <= 1e-12 ? 0 : Math.max(0, Math.min(1, ((wx - ax) * sx + (wz - az) * sz) / l2));
        const halfWidthM = nodeA.halfWidthM + (nodeB.halfWidthM - nodeA.halfWidthM) * t;
        best = Math.min(best, Math.hypot(wx - (ax + sx * t), wz - (az + sz * t)) - halfWidthM);
      }
    }
  }
  return best;
}

function isInsideArena(wx: number, wz: number, rOrigin: number, rSpawn: number): boolean {
  return Math.hypot(wx, wz) < rOrigin || Math.hypot(wx, wz + 14) < rSpawn;
}

function sampleEcologyAt(
  snap: TerrainSnapshotResult,
  wx: number,
  wz: number,
  vegetation?: Uint8Array,
) {
  const { originX, originZ, extentX, extentZ, samplesX, samplesZ } = snap.domain;
  const fx = Math.max(0, Math.min(samplesX - 1, ((wx - originX) / extentX) * (samplesX - 1)));
  const fz = Math.max(0, Math.min(samplesZ - 1, ((wz - originZ) / extentZ) * (samplesZ - 1)));
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(samplesX - 1, x0 + 1);
  const z1 = Math.min(samplesZ - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;
  const i00 = z0 * samplesX + x0;
  const i10 = z0 * samplesX + x1;
  const i01 = z1 * samplesX + x0;
  const i11 = z1 * samplesX + x1;
  const w00 = (1 - tx) * (1 - tz);
  const w10 = tx * (1 - tz);
  const w01 = (1 - tx) * tz;
  const w11 = tx * tz;
  const ny =
    (snap.normals513[i00 * 3 + 1] ?? 0) * w00 +
    (snap.normals513[i10 * 3 + 1] ?? 0) * w10 +
    (snap.normals513[i01 * 3 + 1] ?? 0) * w01 +
    (snap.normals513[i11 * 3 + 1] ?? 0) * w11;
  const bilerp4 = (arr: Float32Array | Uint8Array, ch: number): number =>
    (arr[i00 * 4 + ch] ?? 0) * w00 +
    (arr[i10 * 4 + ch] ?? 0) * w10 +
    (arr[i01 * 4 + ch] ?? 0) * w01 +
    (arr[i11 * 4 + ch] ?? 0) * w11;
  const y = bilinearSampleField(snap.heights513, snap.domain, wx, wz);
  const waterSurfaceY = bilerp4(snap.waterField513, 2);
  const shoreSignedDistM = bilerp4(snap.waterField513, 3);
  return {
    canopy: vegetation ? bilerp4(vegetation, 2) / 255 : 0,
    y,
    aboveWaterM: y - waterSurfaceY,
    shoreSignedDistM,
    slopeDeg: Math.acos(Math.max(-1, Math.min(1, ny))) * (180 / Math.PI),
    moisture: bilerp4(snap.signals513, 1),
    exposure: bilerp4(snap.signals513, 2),
    gameplay: bilerp4(snap.signals513, 0),
    grass: bilerp4(snap.semanticWeights513, 0),
    dirt: bilerp4(snap.semanticWeights513, 1),
    rock: bilerp4(snap.semanticWeights513, 2),
    damp: bilerp4(snap.semanticWeights513, 3),
  };
}

function softBand(v: number, lo: number, hi: number, feather: number): number {
  const f = Math.max(1e-5, feather);
  return smoothstep(lo - f * 0.4, lo + f, v) * (1 - smoothstep(hi - f, hi + f * 0.4, v));
}

function passesEcology(s: ReturnType<typeof sampleEcologyAt>, eco: EcologyFilter): boolean {
  return (
    inRange(s.y, eco.heightM) &&
    inRange(s.slopeDeg, eco.slopeDegrees) &&
    inRange(s.grass, eco.grassWeight) &&
    inRange(s.dirt, eco.dirtWeight) &&
    inRange(s.rock, eco.rockWeight) &&
    inRange(s.damp, eco.dampWeight) &&
    inRange(s.moisture, eco.moisture) &&
    inRange(s.exposure, eco.exposure) &&
    s.gameplay <= eco.gameplayMaskMax
  );
}

function passesPlantEcology(sample: ReturnType<typeof sampleEcologyAt>, eco: EcologyFilter) {
  return sample.y <= ALPINE_TIMBERLINE_MAX_ELEVATION_M && passesEcology(sample, eco);
}

export function deriveEcosystemSeed(rootSeed: number | bigint, vegSeed: number): number {
  const enc = new CanonicalEncoder('vegetation.ecosystem-seed.v1');
  enc.writeU64(rootSeed);
  enc.writeU32(vegSeed >>> 0);
  return new DataView(stableHashBytes(enc.finish()).buffer).getUint32(0, true);
}

interface SparseCandidate {
  p: number;
  priority: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  sXZ: number;
  sY: number;
  sp: number;
  vr: number;
}

function selectColonySpecies(sample: ReturnType<typeof sampleEcologyAt>, draw: number): number {
  if (sample.shoreSignedDistM < SHRUB_SHORE_CLEARANCE_M) return 2;
  const edge = 4 * sample.canopy * (1 - sample.canopy);
  const shrub = 0.1 + edge * 0.92 + sample.rock * 0.4;
  const seedGrass = (1 - sample.canopy) ** 2 * sample.grass;
  return draw * (shrub + seedGrass) < shrub ? 0 : 2;
}

function colonyAxis(snap: TerrainSnapshotResult, center: SparseCandidate): number {
  const { originX, originZ, extentX, extentZ, samplesX, samplesZ } = snap.domain;
  const dx = extentX / (samplesX - 1);
  const dz = extentZ / (samplesZ - 1);
  const x = Math.round((center.x - originX) / dx);
  const z = Math.round((center.z - originZ) / dz);
  const index = z * samplesX + x;
  const shore = (offset: number) => snap.waterField513[(index + offset) * 4 + 3] ?? 0;
  if (
    Math.abs(shore(0)) < SHORE_INFLUENCE_M &&
    x > 0 &&
    z > 0 &&
    x < samplesX - 1 &&
    z < samplesZ - 1
  ) {
    const gradientX = (shore(1) - shore(-1)) / dx;
    const gradientZ = (shore(samplesX) - shore(-samplesX)) / dz;
    if (Math.hypot(gradientX, gradientZ) > 0.1) return Math.atan2(gradientX, -gradientZ);
  }
  const nx = snap.normals513[index * 3] ?? 0;
  const nz = snap.normals513[index * 3 + 2] ?? 0;
  return Math.hypot(nx, nz) > 0.06 ? Math.atan2(nx, -nz) : center.yaw;
}

function growColony(
  center: SparseCandidate,
  snap: TerrainSnapshotResult,
  vegetation: Uint8Array,
  eco: EcologyFilter,
  canPlant: (x: number, z: number) => boolean,
  out: number[],
): void {
  const [branchSeed, turnSeed, spacingSeed, sideSeed] = hashCellSlot(center.p, 7, 0, 0, 0);
  const clumpCount = 2 + (branchSeed % 3);
  const axis = colonyAxis(snap, center) + (toUnit(turnSeed) - 0.5) * 0.65;
  const spacing = CLUMP_MIN_SPACING_M + toUnit(spacingSeed) * CLUMP_SPACING_SPAN_M;
  const direction = (sideSeed & 1) === 0 ? 1 : -1;
  for (let clump = 0; clump < clumpCount; clump++) {
    const [bend, spread, abundance, rotation] = hashCellSlot(center.p, 8, clump, 0, 0);
    const step = Math.ceil(clump / 2) * (clump % 2 === 0 ? -1 : 1);
    const along = direction * step * spacing * (0.75 + 0.5 * toUnit(mixHashU32(bend)));
    const across = clump === 0 ? 0 : (toUnit(bend) - 0.5) * spacing * 1.45;
    const originX = center.x + Math.cos(axis) * along - Math.sin(axis) * across;
    const originZ = center.z + Math.sin(axis) * along + Math.cos(axis) * across;
    const radius = 0.85 + toUnit(spread) * 1.25;
    const count = 4 + (abundance % 5);
    for (let slot = 0; slot < count; slot++) {
      const [jitter, growth, species, variant] = hashCellSlot(center.p, 9, clump, slot, 0);
      const angle =
        toUnit(rotation) * Math.PI * 2 + GOLDEN_ANGLE * slot + (toUnit(jitter) - 0.5) * 0.55;
      const edge = Math.sqrt((slot + 0.5) / count);
      const distance = radius * edge * (0.72 + 0.56 * toUnit(mixHashU32(jitter)));
      const x = originX + Math.cos(angle) * distance;
      const z = originZ + Math.sin(angle) * distance;
      if (!canPlant(x, z)) continue;
      const member = sampleEcologyAt(snap, x, z, vegetation);
      if (member.aboveWaterM < SPARSE_MIN_ABOVE_WATER_M || !passesPlantEcology(member, eco))
        continue;
      const herbChance = center.sp === 2 ? 0.08 : 0.16 + 0.42 * edge;
      const draw = toUnit(species);
      const family =
        draw < herbChance
          ? 5
          : draw < herbChance + 0.17
            ? selectColonySpecies(member, toUnit(mixHashU32(species)))
            : center.sp;
      if (family === 0 && member.shoreSignedDistM < SHRUB_SHORE_CLEARANCE_M) continue;
      const scale = (1.13 - 0.52 * edge + (toUnit(growth) - 0.5) * 0.48) * (clump === 0 ? 1 : 0.9);
      const width = scale * (0.9 + toUnit(mixHashU32(growth)) * 0.28);
      out.push(
        x,
        member.y,
        z,
        toUnit(mixHashU32(variant)) * Math.PI * 2,
        width,
        scale,
        family,
        variant % 6,
      );
    }
  }
}

interface RootOrRock {
  x: number;
  z: number;
  yaw: number;
  halfX: number;
  halfZ: number;
  rock: boolean;
}

function shoreShape(draw: number) {
  return INLAND_ROCK_SHAPES.length + (draw % SHORE_ROCK_SHAPES.length);
}

function shallow(sample: ReturnType<typeof sampleEcologyAt>) {
  return Math.abs(sample.shoreSignedDistM) < SHORE_ROCK_BAND_M && sample.aboveWaterM < 0.46;
}

function placeRocksAndRoots(
  recipe: TerrainRecipe,
  snap: TerrainSnapshotResult,
  vegetation: VegetationProfile,
  trees: Float32Array,
  ecoSeed: number,
  edgeMargin: number,
) {
  const { originX, originZ, extentX, extentZ } = snap.domain;
  const anchors: RootOrRock[] = [];
  const rocks: number[] = [];
  const grid = new Map<number, RootOrRock[]>();
  const columns = Math.ceil(extentX / ROCK_GRID_M) + 2;
  const cell = (x: number, z: number) =>
    Math.floor((z - originZ) / ROCK_GRID_M) * columns + Math.floor((x - originX) / ROCK_GRID_M);
  const add = (anchor: RootOrRock) => {
    anchors.push(anchor);
    const key = cell(anchor.x, anchor.z);
    const bucket = grid.get(key);
    if (bucket) bucket.push(anchor);
    else grid.set(key, [anchor]);
  };
  const clear = (x: number, z: number, radius: number) => {
    const key = cell(x, z);
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const nearby = grid.get(key + dz * columns + dx);
        if (!nearby) continue;
        for (const anchor of nearby) {
          const ox = x - anchor.x,
            oz = z - anchor.z;
          if (ox * ox + oz * oz > (radius + Math.max(anchor.halfX, anchor.halfZ)) ** 2) continue;
          const c = Math.cos(anchor.yaw),
            s = Math.sin(anchor.yaw);
          if (
            ((ox * c - oz * s) / (anchor.halfX + radius)) ** 2 +
              ((ox * s + oz * c) / (anchor.halfZ + radius)) ** 2 <
            1
          )
            return false;
        }
      }
    return true;
  };
  for (let i = 0; i < trees.length; i += TREE_STRIDE) {
    const radius = 0.44 * (trees[i + 4] ?? 1);
    add({
      x: trees[i] ?? 0,
      z: trees[i + 2] ?? 0,
      yaw: 0,
      halfX: radius,
      halfZ: radius,
      rock: false,
    });
  }
  const layer = vegetation.structural.enabled ? vegetation.structural.layers[0] : undefined;
  if (!layer) return { anchors, rocks, clear };
  const eco = layer.intent.ecology;
  const nearWater: SparseCandidate[] = [];
  const woodland: SparseCandidate[] = [];
  const hillside: SparseCandidate[] = [];
  const upland: SparseCandidate[] = [];
  const validSite = (
    x: number,
    z: number,
    radius: number,
    sample: ReturnType<typeof sampleEcologyAt>,
  ) =>
    sample.gameplay <= eco.gameplayMaskMax &&
    inRange(sample.slopeDeg, eco.slopeDegrees) &&
    inRange(sample.y, eco.heightM) &&
    Math.min(x - originX, z - originZ, originX + extentX - x, originZ + extentZ - z) >=
      edgeMargin + radius &&
    !isInsideArena(x, z, 18 + radius, 10 + radius) &&
    minDistToConstraints(x, z, recipe.constraints) >= layer.intent.authoredClearanceM + radius;
  for (let cz = 0; cz < Math.floor((extentZ - 2 * edgeMargin) / ROCK_GRID_M); cz++) {
    for (let cx = 0; cx < Math.floor((extentX - 2 * edgeMargin) / ROCK_GRID_M); cx++) {
      const [offsetX, offsetZ, seed, accept] = hashCellSlot(ecoSeed, 5, cx, cz, 0);
      if (toUnit(accept) >= layer.value.density) continue;
      const x = originX + edgeMargin + (cx + toUnit(offsetX)) * ROCK_GRID_M;
      const z = originZ + edgeMargin + (cz + toUnit(offsetZ)) * ROCK_GRID_M;
      const sample = sampleEcologyAt(snap, x, z);
      const wet = shallow(sample);
      const byRoot =
        !wet &&
        sample.shoreSignedDistM > FERN_SHORE_CLEARANCE_M &&
        sample.grass > 0.18 &&
        sample.slopeDeg < 32;
      const rocky = passesEcology(sample, eco) && sample.aboveWaterM >= SPARSE_MIN_ABOVE_WATER_M;
      if (!rocky && !wet && !byRoot) continue;
      const [angle, size, aspect, form] = hashCellSlot(seed, 6, cx, cz, 0);
      const vr = wet ? shoreShape(form) : form % INLAND_ROCK_SHAPES.length;
      const [hx, hy, hz] = rockShape(vr).halfSizeM;
      const sizeDraw = toUnit(size);
      const sXZ = wet
        ? 0.65 + 0.78 * sizeDraw + 0.93 * sizeDraw ** 7
        : 0.34 + 0.94 * sizeDraw + 1.28 * sizeDraw ** 10;
      const sY = sXZ * (wet ? 0.8 + 0.32 * toUnit(aspect) : 0.73 + 0.68 * toUnit(aspect));
      const radius = Math.hypot(hx, hz) * sXZ;
      if (wet && sample.aboveWaterM + hy * sY < MIN_EXPOSED_ROCK_M) continue;
      if (
        !wet &&
        (sample.aboveWaterM < SPARSE_MIN_ABOVE_WATER_M ||
          sample.shoreSignedDistM < SHORE_ROCK_BAND_M + radius)
      )
        continue;
      if (!validSite(x, z, radius, sample)) continue;
      const besideTree = byRoot && !clear(x, z, Math.max(hx, hz) * sXZ + 1.65);
      if (!besideTree && !wet && !rocky) continue;
      const onSlope =
        sample.slopeDeg >= HILLSIDE_MIN_SLOPE_DEG &&
        sample.y >= FOOTHILL_ELEVATION_M &&
        sample.y < ALPINE_TIMBERLINE_MAX_ELEVATION_M;
      const bucket = wet ? nearWater : besideTree ? woodland : onSlope ? hillside : upland;
      bucket.push({
        p: seed,
        priority: seed,
        x,
        y: sample.y,
        z,
        yaw: toUnit(angle) * Math.PI * 2,
        sXZ,
        sY,
        vr,
        sp: 4,
      });
    }
  }
  const place = (rock: SparseCandidate) => {
    const [hx, , hz] = rockShape(rock.vr).halfSizeM;
    const halfX = hx * rock.sXZ,
      halfZ = hz * rock.sXZ;
    if (!clear(rock.x, rock.z, Math.max(halfX, halfZ))) return false;
    add({ x: rock.x, z: rock.z, yaw: rock.yaw, halfX, halfZ, rock: true });
    rocks.push(rock.x, rock.y, rock.z, rock.yaw, rock.sXZ, rock.sY, 4, rock.vr);
    return true;
  };
  for (const center of nearWater.toSorted((a, b) => b.priority - a.priority)) {
    if (rocks.length >= WATER_ROCK_BUDGET * SPARSE_STRIDE) break;
    if (!place(center)) continue;
    const axis = colonyAxis(snap, center);
    const [hx, , hz] = rockShape(center.vr).halfSizeM;
    const longRadius = Math.max(hx, hz) * center.sXZ;
    const groupSize = 3 + (center.p % 4);
    let placed = 1;
    for (
      let slot = 0;
      slot < 14 && placed < groupSize && rocks.length < WATER_ROCK_BUDGET * SPARSE_STRIDE;
      slot++
    ) {
      const [turn, spacing, size, form] = hashCellSlot(center.p, 12, slot, 0, 0);
      const vr = shoreShape(form);
      const [sx, sy, sz] = rockShape(vr).halfSizeM;
      const sXZ = 0.22 + toUnit(size) ** 1.6 * Math.min(0.8, center.sXZ * 0.62);
      const sY = sXZ * (0.83 + 0.26 * toUnit(mixHashU32(form)));
      const angle = axis + (slot % 2) * Math.PI + (toUnit(turn) - 0.5) * 2.15;
      const distance = longRadius + Math.max(sx, sz) * sXZ + toUnit(spacing) ** 2 * 1.55;
      const x = center.x + Math.cos(angle) * distance,
        z = center.z + Math.sin(angle) * distance;
      const sample = sampleEcologyAt(snap, x, z);
      if (
        !shallow(sample) ||
        sample.aboveWaterM + sy * sY < MIN_EXPOSED_ROCK_M ||
        !validSite(x, z, Math.hypot(sx, sz) * sXZ, sample)
      )
        continue;
      if (place({ ...center, x, y: sample.y, z, yaw: angle, sXZ, sY, vr })) placed++;
    }
  }
  for (const [candidates, budget] of [
    [woodland, ROOT_ROCK_BUDGET],
    [hillside, HILLSIDE_ROCK_BUDGET],
    [upland, STRUCTURAL_ROCK_CAP],
  ] as const) {
    let remaining = budget;
    for (const rock of candidates.toSorted((a, b) => b.priority - a.priority)) {
      if (!remaining || rocks.length >= STRUCTURAL_ROCK_CAP * SPARSE_STRIDE) break;
      if (place(rock)) remaining--;
    }
  }
  return { anchors, rocks, clear };
}

function growRootFerns(
  anchors: RootOrRock[],
  snap: TerrainSnapshotResult,
  vegetation: Uint8Array,
  ecoSeed: number,
  eco: EcologyFilter,
  density: number,
  canPlace: (x: number, z: number) => boolean,
  out: number[],
) {
  for (const [index, anchor] of anchors.entries()) {
    const [accept, start, arc, abundance] = hashCellSlot(ecoSeed, 10, index, 0, 0);
    const habitat = sampleEcologyAt(snap, anchor.x, anchor.z, vegetation);
    const affinity =
      0.2 + habitat.moisture * 0.37 + (1 - habitat.exposure) * 0.18 + (anchor.rock ? 0.32 : 0);
    if (toUnit(accept) >= density * affinity) continue;
    const count = 6 + (abundance % 7);
    const sweep = 1.5 + toUnit(arc) * 2.55;
    for (let slot = 0; slot < count; slot++) {
      const [angleSeed, offset, growth, variant] = hashCellSlot(ecoSeed, 11, index, slot, 0);
      const t = (slot + toUnit(angleSeed)) / count;
      const angle = toUnit(start) * Math.PI * 2 + sweep * t;
      const gap = 0.14 + toUnit(offset) ** 2 * 1.12;
      const localX = Math.cos(angle) * (anchor.halfX + gap);
      const localZ = Math.sin(angle) * (anchor.halfZ + gap);
      const x = anchor.x + localX * Math.cos(anchor.yaw) + localZ * Math.sin(anchor.yaw);
      const z = anchor.z - localX * Math.sin(anchor.yaw) + localZ * Math.cos(anchor.yaw);
      if (!canPlace(x, z)) continue;
      const sample = sampleEcologyAt(snap, x, z, vegetation);
      if (
        sample.shoreSignedDistM < FERN_SHORE_CLEARANCE_M ||
        sample.aboveWaterM < SPARSE_MIN_ABOVE_WATER_M ||
        !passesPlantEcology(sample, eco)
      )
        continue;
      const scale = 0.51 + 0.45 * toUnit(growth) + 0.24 * Math.sin(Math.PI * t) - gap * 0.12;
      const species = gap > 0.7 && variant % 3 === 0 ? 5 : 1;
      out.push(
        x,
        sample.y,
        z,
        toUnit(mixHashU32(variant)) * Math.PI * 2,
        scale,
        scale,
        species,
        (variant >>> 8) % 6,
      );
    }
  }
}

function sampleSparseLattice(
  recipe: TerrainRecipe,
  snap: TerrainSnapshotResult,
  ecoSeed: number,
  edgeMargin: number,
  layer: VegetationProfile['sparse']['layers'][number],
  vegetation: Uint8Array,
  obstacles: ReturnType<typeof placeRocksAndRoots>,
  out: number[],
): void {
  const spacingM = 5;
  const tag = 3;
  const acceptProb = Math.min(1, layer.value.density * 1.35);
  const eco = layer.intent.ecology;
  const { originX, originZ, extentX, extentZ } = snap.domain;
  const minX = originX + edgeMargin;
  const minZ = originZ + edgeMargin;
  const cellsX = Math.floor((extentX - edgeMargin * 2) / spacingM);
  const cellsZ = Math.floor((extentZ - edgeMargin * 2) / spacingM);
  const candidates: SparseCandidate[] = [];
  const patchNoise = new OpenSimplex2(ecoSeed);
  const canPlace = (x: number, z: number) =>
    x >= minX &&
    z >= minZ &&
    x <= originX + extentX - edgeMargin &&
    z <= originZ + extentZ - edgeMargin &&
    !isInsideArena(x, z, 13, 7) &&
    minDistToConstraints(x, z, recipe.constraints) >= layer.intent.authoredClearanceM &&
    obstacles.clear(x, z, 0.04);
  growRootFerns(obstacles.anchors, snap, vegetation, ecoSeed, eco, acceptProb, canPlace, out);
  for (let cz = 0; cz < cellsZ; cz++) {
    for (let cx = 0; cx < cellsX; cx++) {
      const [h0, h1, h2, h3] = hashCellSlot(ecoSeed, tag, cx, cz, 0);
      if (toUnit(h3) >= acceptProb) continue;
      const wx = minX + (cx + toUnit(h0)) * spacingM;
      const wz = minZ + (cz + toUnit(h1)) * spacingM;
      if (!canPlace(wx, wz)) continue;
      const [v0, v1, v2, v3] = hashCellSlot(ecoSeed, tag + 1, cx, cz, h2 & 0xff);
      const sample = sampleEcologyAt(snap, wx, wz, vegetation);
      const sp = selectColonySpecies(sample, toUnit(v3));
      if (sample.aboveWaterM < SPARSE_MIN_ABOVE_WATER_M || !passesPlantEcology(sample, eco))
        continue;
      const habitat = patchNoise.noise2D(wx / HABITAT_WAVELENGTH_M, wz / HABITAT_WAVELENGTH_M);
      const patch = patchNoise.noise2D(wx / PATCH_WAVELENGTH_M, wz / PATCH_WAVELENGTH_M);
      const shore = 1 - smoothstep(0, SHORE_INFLUENCE_M, Math.abs(sample.shoreSignedDistM));
      const suitability = smoothstep(
        -0.44,
        0.76,
        habitat * 0.7 + patch * 0.3 + shore * 0.26 + sample.canopy * 0.18,
      );
      if (suitability === 0) continue;
      const priority = h2 * (0.18 + suitability);
      candidates.push({
        p: h2,
        priority,
        x: wx,
        y: sample.y,
        z: wz,
        yaw: toUnit(v0) * Math.PI * 2,
        sXZ: 0.78 + toUnit(v1) * 0.44,
        sY: 0.78 + toUnit(v2) * 0.44,
        sp,
        vr: (v3 >>> 8) % 6,
      });
    }
  }
  const sortedCandidates = candidates.toSorted(
    (a, b) => b.priority - a.priority || a.x - b.x || a.z - b.z,
  );
  for (const candidate of sortedCandidates.slice(0, COLONY_CENTER_CAP)) {
    out.push(
      candidate.x,
      candidate.y,
      candidate.z,
      candidate.yaw,
      candidate.sXZ,
      candidate.sY,
      candidate.sp,
      candidate.vr,
    );
    growColony(candidate, snap, vegetation, eco, canPlace, out);
  }
}

export function generateEcosystemPlacements(
  recipe: TerrainRecipe,
  snapshot: TerrainSnapshotResult,
  vegetation: VegetationProfile = getDefaultVegetationProfile(),
): EcosystemPlacementResult {
  const ecoSeed = deriveEcosystemSeed(recipe.rootSeed, vegetation.seed);
  const { originX, originZ, extentX, extentZ, samplesX, samplesZ } = snapshot.domain;
  const edgeMargin = recipe.naturalBoundary ? recipe.naturalBoundary.bandWidthM * 0.35 : 8.0;

  let trees = new Float32Array(0);
  let treeCount = 0;
  const treeLayer = vegetation.tree.enabled ? vegetation.tree.layers[0] : undefined;
  const speciesSpec = getPrimaryTreeSpecies();
  if (treeLayer) {
    const cap = Math.min(TREE_RESIDENT_CAP, treeLayer.value.residentBudget);
    const eco = treeLayer.intent.ecology;
    const clearanceM = Math.max(
      treeLayer.intent.authoredClearanceM,
      vegetation.exclusion.platformClearanceM,
    );
    const spacingM = Math.max(
      5.5,
      Math.sqrt(10000 / Math.max(1, treeLayer.value.layers[0]?.densityPerHectare ?? 90)),
    );
    const cellsX = Math.floor((extentX - edgeMargin * 2) / spacingM);
    const cellsZ = Math.floor((extentZ - edgeMargin * 2) / spacingM);
    const minX = originX + edgeMargin;
    const minZ = originZ + edgeMargin;
    const [rMin, rMax] = speciesSpec.runtimeScale.radialXz;
    const [hMin, hMax] = speciesSpec.runtimeScale.heightY;
    const variantCount = Math.max(1, speciesSpec.variantSeeds.length);
    const cands: Array<{
      p: number;
      x: number;
      y: number;
      z: number;
      yaw: number;
      sXZ: number;
      sY: number;
      v: number;
      s24: number;
    }> = [];

    for (let cz = 0; cz < cellsZ; cz++) {
      for (let cx = 0; cx < cellsX; cx++) {
        const [h0, h1, h2, h3] = hashCellSlot(ecoSeed, 1, cx, cz, 0);
        const wx = minX + (cx + toUnit(h0)) * spacingM;
        const wz = minZ + (cz + toUnit(h1)) * spacingM;
        if (isInsideArena(wx, wz, 18.5, 11.0)) continue;
        if (minDistToConstraints(wx, wz, recipe.constraints) < clearanceM) continue;
        const sample = sampleEcologyAt(snapshot, wx, wz);
        if (
          sample.aboveWaterM < TREE_MIN_ABOVE_WATER_M ||
          sample.shoreSignedDistM < TREE_MIN_SHORE_SIGNED_DIST_M
        ) {
          continue;
        }
        if (!passesPlantEcology(sample, eco)) continue;
        const soilCover = sample.grass + sample.damp;
        const subalpineTreeAffinity =
          softBand(sample.y, eco.heightM[0], SUBALPINE_TREELINE_UPPER_BAND_M, 20.0) *
          smoothstep(0.52, 0.18, sample.rock) *
          smoothstep(0.24, 0.56, soilCover);
        const [v0, v1, v2, v3] = hashCellSlot(ecoSeed, 2, cx, cz, h2 & 0xff);
        if (subalpineTreeAffinity < 0.06 || toUnit((v2 ^ v3) >>> 0) > subalpineTreeAffinity)
          continue;
        cands.push({
          p: h2,
          x: wx,
          y: sample.y,
          z: wz,
          yaw: toUnit(v0) * Math.PI * 2,
          sXZ: rMin + toUnit(v1) * (rMax - rMin),
          sY: hMin + toUnit(v2) * (hMax - hMin),
          v: h3 % variantCount,
          s24: v3 >>> 8,
        });
      }
    }
    const sortedCandidates = cands.toSorted((a, b) => b.p - a.p || a.x - b.x || a.z - b.z);

    const minSpacingSq = 4.8 * 4.8;
    const gridW = Math.ceil(extentX / 5) + 1;
    const buckets = new Map<number, number[]>();
    const accepted: typeof cands = [];
    for (const cand of sortedCandidates) {
      if (accepted.length >= cap) break;
      const gx = Math.floor((cand.x - originX) / 5);
      const gz = Math.floor((cand.z - originZ) / 5);
      let tooClose = false;
      for (let dz = -1; dz <= 1 && !tooClose; dz++) {
        for (let dx = -1; dx <= 1 && !tooClose; dx++) {
          const list = buckets.get((gz + dz) * gridW + (gx + dx));
          if (!list) continue;
          for (const existingIdx of list) {
            const existing = accepted[existingIdx];
            if (
              existing &&
              (existing.x - cand.x) ** 2 + (existing.z - cand.z) ** 2 < minSpacingSq
            ) {
              tooClose = true;
              break;
            }
          }
        }
      }
      if (tooClose) continue;
      const idx = accepted.length;
      accepted.push(cand);
      const key = gz * gridW + gx;
      const arr = buckets.get(key);
      if (arr) arr.push(idx);
      else buckets.set(key, [idx]);
    }

    treeCount = accepted.length;
    trees = new Float32Array(treeCount * TREE_STRIDE);
    for (const [index, t] of accepted.entries()) {
      trees.set([t.x, t.y, t.z, t.yaw, t.sXZ, t.sY, t.v, t.s24], index * TREE_STRIDE);
    }
  }

  const vegMacro513 = new Uint8Array(samplesX * samplesZ * 4);
  const cellX = extentX / (samplesX - 1);
  const cellZ = extentZ / (samplesZ - 1);
  const radiusX = Math.ceil(CANOPY_RADIUS_M / cellX);
  const radiusZ = Math.ceil(CANOPY_RADIUS_M / cellZ);
  for (let i = 0; i < treeCount; i++) {
    const centerX = ((trees[i * TREE_STRIDE] ?? 0) - originX) / cellX;
    const centerZ = ((trees[i * TREE_STRIDE + 2] ?? 0) - originZ) / cellZ;
    for (
      let z = Math.max(0, Math.ceil(centerZ - radiusZ));
      z <= Math.min(samplesZ - 1, centerZ + radiusZ);
      z++
    ) {
      for (
        let x = Math.max(0, Math.ceil(centerX - radiusX));
        x <= Math.min(samplesX - 1, centerX + radiusX);
        x++
      ) {
        const distance = Math.hypot((x - centerX) * cellX, (z - centerZ) * cellZ);
        const shade = Math.round(255 * (1 - smoothstep(0, CANOPY_RADIUS_M, distance)));
        const channel = (z * samplesX + x) * 4 + 2;
        vegMacro513[channel] = Math.max(vegMacro513[channel] ?? 0, shade);
      }
    }
  }
  const sparseOut: number[] = [];
  const obstacles = placeRocksAndRoots(recipe, snapshot, vegetation, trees, ecoSeed, edgeMargin);
  const sparseLayer = vegetation.sparse.enabled ? vegetation.sparse.layers[0] : undefined;
  if (sparseLayer) {
    sampleSparseLattice(
      recipe,
      snapshot,
      ecoSeed,
      edgeMargin,
      sparseLayer,
      vegMacro513,
      obstacles,
      sparseOut,
    );
  }
  sparseOut.push(...obstacles.rocks);
  const sparseFoliage = new Float32Array(sparseOut);
  const sparseCount = sparseFoliage.length / SPARSE_STRIDE;
  for (let offset = 0; offset < sparseFoliage.length; offset += SPARSE_STRIDE) {
    const species = sparseFoliage[offset + 6];
    if (species === 4) continue;
    const width = sparseFoliage[offset + 4] ?? 0;
    const footprint = species === 1 ? 0.66 : species === 0 ? 0.48 : 0.22;
    const coverage = Math.min(1, footprint * width * width);
    const centerX = ((sparseFoliage[offset] ?? 0) - originX) / cellX;
    const centerZ = ((sparseFoliage[offset + 2] ?? 0) - originZ) / cellZ;
    for (let z = Math.floor(centerZ); z <= Math.ceil(centerZ); z++) {
      for (let x = Math.floor(centerX); x <= Math.ceil(centerX); x++) {
        const weight = (1 - Math.abs(x - centerX)) * (1 - Math.abs(z - centerZ));
        const channel = (z * samplesX + x) * 4;
        const covered = vegMacro513[channel] ?? 0;
        vegMacro513[channel] = covered + Math.round(weight * coverage * (255 - covered));
      }
    }
  }

  const denseEco = vegetation.dense.enabled
    ? vegetation.dense.layers[0]?.intent.ecology
    : undefined;
  for (let i = 0; i < samplesX * samplesZ; i++) {
    const slope =
      Math.acos(Math.max(-1, Math.min(1, snapshot.normals513[i * 3 + 1] ?? 1))) * (180 / Math.PI);
    const gp = snapshot.signals513[i * 4] ?? 0;
    const gw = snapshot.semanticWeights513[i * 4] ?? 0;
    const dw = snapshot.semanticWeights513[i * 4 + 1] ?? 0;
    const rw = snapshot.semanticWeights513[i * 4 + 2] ?? 0;
    const mw = snapshot.semanticWeights513[i * 4 + 3] ?? 0;
    const moist = snapshot.signals513[i * 4 + 1] ?? 0;
    const exp = snapshot.signals513[i * 4 + 2] ?? 0;
    let featheredDenseCoverage = 0;
    if (denseEco) {
      const hFade = softBand(
        snapshot.heights513[i] ?? 0,
        denseEco.heightM[0],
        Math.min(denseEco.heightM[1], DENSE_GRASS_ALPINE_CAP_M),
        22.0,
      );
      const sFade =
        1 -
        smoothstep(Math.max(18, denseEco.slopeDegrees[1] - 24), denseEco.slopeDegrees[1], slope);
      const gFade = smoothstep(denseEco.grassWeight[0] * 0.4, denseEco.grassWeight[0] + 0.2, gw);
      const dFade =
        1 -
        smoothstep(
          Math.max(0.32, denseEco.dirtWeight[1] - 0.24),
          Math.min(1, denseEco.dirtWeight[1] + 0.08),
          dw,
        );
      const rFade =
        1 -
        smoothstep(
          Math.max(0.28, denseEco.rockWeight[1] - 0.28),
          Math.min(1, denseEco.rockWeight[1] + 0.08),
          rw,
        );
      const mFade = softBand(moist, denseEco.moisture[0], denseEco.moisture[1], 0.14);
      const eFade =
        1 -
        smoothstep(
          Math.max(0.45, denseEco.exposure[1] - 0.24),
          Math.min(1, denseEco.exposure[1] + 0.06),
          exp,
        );
      const gpFade = Math.pow(1 - clamp01(gp), 1.6);
      const aboveWaterM =
        (snapshot.heights513[i] ?? 0) - (snapshot.waterField513[i * 4 + 2] ?? -10000);
      const waterFade = smoothstep(0.08, 0.65, aboveWaterM);
      featheredDenseCoverage = clamp01(
        hFade * sFade * gFade * dFade * rFade * mFade * eFade * gpFade * waterFade,
      );
    }
    vegMacro513[i * 4 + 1] = Math.round(featheredDenseCoverage * clamp01(gw + 0.35 * mw) * 255);
    vegMacro513[i * 4 + 3] = Math.round(clamp01(gp) * 255);
  }

  return { trees, treeCount, sparseFoliage, sparseCount, vegMacro513 };
}
