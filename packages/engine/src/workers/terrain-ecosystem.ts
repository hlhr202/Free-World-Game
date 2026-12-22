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
  clamp01,
  smoothstep,
  stableHashBytes,
  type TerrainSnapshotResult,
} from './terrain-noise';

type EcologyFilter = VegetationProfile['tree']['layers'][number]['intent']['ecology'];

export const TREE_STRIDE = 8;
export const TREE_RESIDENT_CAP = 6144;
export const SPARSE_STRIDE = 8;
export const SPARSE_FOLIAGE_CAP = 8192;
export const STRUCTURAL_ROCK_CAP = 1024;

const ALPINE_TIMBERLINE_MAX_ELEVATION_M = 96.0;
const SUBALPINE_TREELINE_UPPER_BAND_M = 66.0;
const DENSE_GRASS_ALPINE_CAP_M = 112.0;
const TREE_MIN_ABOVE_WATER_M = 0.25;
const TREE_MIN_SHORE_SIGNED_DIST_M = 2.0;
const SPARSE_MIN_ABOVE_WATER_M = 0.08;
const RAPID_ROCK_MIN_ABOVE_WATER_M = -1.2;
const RAPID_ROCK_MAX_ABOVE_WATER_M = 0.4;
const RAPID_ROCK_MIN_FLOW_SPEED_MPS = 0.75;

export const SPARSE_SPECIES_IDS = [
  'woodland_low_shrub_v1',
  'forest_fern_broadleaf_v1',
  'meadow_seed_grass_v1',
  'meadow_flower_accent_v1',
  'rock_moss_set_01_v1',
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

function sampleEcologyAt(snap: TerrainSnapshotResult, wx: number, wz: number) {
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
  const bilerp4 = (arr: Float32Array, ch: number): number =>
    (arr[i00 * 4 + ch] ?? 0) * w00 +
    (arr[i10 * 4 + ch] ?? 0) * w10 +
    (arr[i01 * 4 + ch] ?? 0) * w01 +
    (arr[i11 * 4 + ch] ?? 0) * w11;
  const y = bilinearSampleField(snap.heights513, snap.domain, wx, wz);
  const flowVx = bilerp4(snap.waterField513, 0);
  const flowVz = bilerp4(snap.waterField513, 1);
  const waterSurfaceY = bilerp4(snap.waterField513, 2);
  const shoreSignedDistM = bilerp4(snap.waterField513, 3);
  return {
    y,
    aboveWaterM: y - waterSurfaceY,
    shoreSignedDistM,
    flowSpeedMps: Math.hypot(flowVx, flowVz),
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
  const maxTreeElev = Math.min(eco.heightM[1], ALPINE_TIMBERLINE_MAX_ELEVATION_M);
  return (
    inRange(s.y, [eco.heightM[0], maxTreeElev]) &&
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

export function deriveEcosystemSeed(rootSeed: number | bigint, vegSeed: number): number {
  const enc = new CanonicalEncoder('vegetation.ecosystem-seed.v1');
  enc.writeU64(rootSeed);
  enc.writeU32(vegSeed >>> 0);
  return new DataView(stableHashBytes(enc.finish()).buffer).getUint32(0, true);
}

interface SparseCandidate {
  p: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  sXZ: number;
  sY: number;
  sp: number;
  vr: number;
}

function sampleSparseLattice(
  recipe: TerrainRecipe,
  snap: TerrainSnapshotResult,
  ecoSeed: number,
  tag: number,
  spacingM: number,
  edgeMargin: number,
  acceptProb: number,
  arenaOrigin: number,
  arenaSpawn: number,
  clearanceM: number,
  eco: EcologyFilter,
  yOffset: number,
  cap: number,
  pickSpecies: (v3: number) => number,
  out: number[],
): void {
  const { originX, originZ, extentX, extentZ } = snap.domain;
  const minX = originX + edgeMargin;
  const minZ = originZ + edgeMargin;
  const cellsX = Math.floor((extentX - edgeMargin * 2) / spacingM);
  const cellsZ = Math.floor((extentZ - edgeMargin * 2) / spacingM);
  const candidates: SparseCandidate[] = [];
  for (let cz = 0; cz < cellsZ; cz++) {
    for (let cx = 0; cx < cellsX; cx++) {
      const [h0, h1, h2, h3] = hashCellSlot(ecoSeed, tag, cx, cz, 0);
      if (toUnit(h3) > acceptProb) continue;
      const wx = minX + (cx + toUnit(h0)) * spacingM;
      const wz = minZ + (cz + toUnit(h1)) * spacingM;
      if (isInsideArena(wx, wz, arenaOrigin, arenaSpawn)) continue;
      if (minDistToConstraints(wx, wz, recipe.constraints) < clearanceM) continue;
      const [v0, v1, v2, v3] = hashCellSlot(ecoSeed, tag + 1, cx, cz, h2 & 0xff);
      const sample = sampleEcologyAt(snap, wx, wz);
      const sp = pickSpecies(v3);
      if (sp === 4) {
        const isRapidInstreamBoulder =
          sample.aboveWaterM >= RAPID_ROCK_MIN_ABOVE_WATER_M &&
          sample.aboveWaterM <= RAPID_ROCK_MAX_ABOVE_WATER_M &&
          sample.flowSpeedMps >= RAPID_ROCK_MIN_FLOW_SPEED_MPS;
        if (!isRapidInstreamBoulder) {
          if (sample.aboveWaterM < SPARSE_MIN_ABOVE_WATER_M) continue;
          if (!passesEcology(sample, eco)) continue;
        }
      } else {
        if (sample.aboveWaterM < SPARSE_MIN_ABOVE_WATER_M) continue;
        if (!passesEcology(sample, eco)) continue;
      }
      candidates.push({
        p: h2,
        x: wx,
        y: sample.y + yOffset,
        z: wz,
        yaw: toUnit(v0) * Math.PI * 2,
        sXZ: 0.78 + toUnit(v1) * 0.44,
        sY: 0.78 + toUnit(v2) * 0.44,
        sp,
        vr: (v3 >>> 8) % 6,
      });
    }
  }
  const sortedCandidates = candidates.toSorted((a, b) => b.p - a.p || a.x - b.x || a.z - b.z);
  for (const candidate of sortedCandidates.slice(0, cap)) {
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
        if (!passesEcology(sample, eco)) continue;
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

  const sparseOut: number[] = [];
  const sparseLayer = vegetation.sparse.enabled ? vegetation.sparse.layers[0] : undefined;
  if (sparseLayer) {
    sampleSparseLattice(
      recipe,
      snapshot,
      ecoSeed,
      3,
      5.0,
      edgeMargin,
      Math.min(1, sparseLayer.value.density * 1.35),
      13.0,
      7.0,
      sparseLayer.intent.authoredClearanceM,
      sparseLayer.intent.ecology,
      0,
      SPARSE_FOLIAGE_CAP,
      (v3) => v3 % 3,
      sparseOut,
    );
  }
  const structLayer = vegetation.structural.enabled ? vegetation.structural.layers[0] : undefined;
  if (structLayer) {
    sampleSparseLattice(
      recipe,
      snapshot,
      ecoSeed,
      5,
      16.0,
      edgeMargin,
      0.35,
      18.0,
      10.0,
      structLayer.intent.authoredClearanceM,
      structLayer.intent.ecology,
      -0.12,
      STRUCTURAL_ROCK_CAP,
      () => 4,
      sparseOut,
    );
  }
  const sparseFoliage = new Float32Array(sparseOut);
  const sparseCount = sparseFoliage.length / SPARSE_STRIDE;

  const vegMacro513 = new Uint8Array(samplesX * samplesZ * 4);
  const denseEco = vegetation.dense.enabled
    ? vegetation.dense.layers[0]?.intent.ecology
    : undefined;
  const cellX = extentX / (samplesX - 1);
  const cellZ = extentZ / (samplesZ - 1);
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
    vegMacro513[i * 4] = Math.round(featheredDenseCoverage * 255);
    vegMacro513[i * 4 + 1] = Math.round(featheredDenseCoverage * clamp01(gw + 0.35 * mw) * 255);
    vegMacro513[i * 4 + 3] = Math.round(clamp01(gp) * 255);
  }
  for (let i = 0; i < treeCount; i++) {
    const cx = Math.round(((trees[i * TREE_STRIDE] ?? 0) - originX) / cellX);
    const cz = Math.round(((trees[i * TREE_STRIDE + 2] ?? 0) - originZ) / cellZ);
    for (let dz = -2; dz <= 2; dz++) {
      const pz = cz + dz;
      if (pz < 0 || pz >= samplesZ) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const px = cx + dx;
        if (px < 0 || px >= samplesX) continue;
        const v = Math.min(
          255,
          Math.round(Math.max(0, 1 - Math.hypot(dx * cellX, dz * cellZ) / 7.5) * 255),
        );
        const bIdx = (pz * samplesX + px) * 4 + 2;
        if (v > (vegMacro513[bIdx] ?? 0)) vegMacro513[bIdx] = v;
      }
    }
  }

  return { trees, treeCount, sparseFoliage, sparseCount, vegMacro513 };
}
