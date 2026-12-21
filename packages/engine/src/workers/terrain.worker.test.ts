import { describe, expect, it } from 'vite-plus/test';
import { DEFAULT_TERRAIN_RECIPE_CATALOG } from '@free-world/shared';
import {
  generateEcosystemPlacements,
  getDefaultVegetationProfile,
  SPARSE_SPECIES_IDS,
  SPARSE_STRIDE,
  TREE_RESIDENT_CAP,
  TREE_STRIDE,
} from './terrain-ecosystem';
import {
  bilinearSampleField,
  CanonicalEncoder,
  classifySurfaceWeightsV1,
  deriveNodeSeed,
  generateTerrainSnapshot,
  hashFloat32ArrayFnv1a,
  OpenSimplex2,
} from './terrain-noise';
import {
  buildTerrainWorkerPayload,
  collectTerrainTransferables,
  runTerrainWorker,
} from './terrain.worker';

describe('terrain-noise & 7-stage pipeline', () => {
  const recipe = DEFAULT_TERRAIN_RECIPE_CATALOG.recipes['showcase/cdlod'];
  const vegetation = getDefaultVegetationProfile();

  it('derives deterministic 4-lane FNV-1a node seeds and bounded OpenSimplex2 samples', () => {
    const s1 = deriveNodeSeed(recipe.rootSeed, 'base', 'base_landform', 1, 'octave_0');
    const s2 = deriveNodeSeed(recipe.rootSeed, 'base', 'base_landform', 1, 'octave_0');
    const s3 = deriveNodeSeed(recipe.rootSeed, 'base', 'base_landform', 1, 'octave_1');
    expect(s1).toBe(s2);
    expect(s1).not.toBe(s3);

    const enc = new CanonicalEncoder('terrain.test.v1');
    enc.writeU16(1);
    enc.writeU32(42);
    enc.writeF32(-0.0);
    const enc2 = new CanonicalEncoder('terrain.test.v1');
    enc2.writeU16(1);
    enc2.writeU32(42);
    enc2.writeF32(0.0);
    expect(enc.finish()).toEqual(enc2.finish());

    const noise = new OpenSimplex2(s1);
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < 10000; i++) {
      const v = noise.noise2D((i % 100) * 0.17 - 8.5, Math.floor(i / 100) * 0.19 - 9.1);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
      if (v < min) min = v;
      if (v > max) max = v;
    }
    expect(max - min).toBeGreaterThan(1.0);
  });

  it('is strictly deterministic for identical rootSeed and diverges for different rootSeed', () => {
    const a = generateTerrainSnapshot(recipe);
    const b = generateTerrainSnapshot(recipe);
    expect(a.recipeHashHex).toBe(b.recipeHashHex);
    expect(hashFloat32ArrayFnv1a(a.heights513)).toBe(hashFloat32ArrayFnv1a(b.heights513));

    const alt = generateTerrainSnapshot({ ...recipe, rootSeed: recipe.rootSeed + 1 });
    expect(alt.recipeHashHex).not.toBe(a.recipeHashHex);
  }, 15_000);

  it('builds CDLOD mip chain (513->257->129->65->33->17) and 200x200m playable core', () => {
    const snap = generateTerrainSnapshot(recipe);
    const expectedDims = [513, 257, 129, 65, 33, 17] as const;
    expect(snap.heightMips).toHaveLength(expectedDims.length);
    for (const [index, dim] of expectedDims.entries()) {
      expect(snap.heightMips[index]?.length).toBe(dim * dim);
    }
    expect(snap.heights513.length).toBe(513 * 513);
    expect(snap.normals513.length).toBe(513 * 513 * 3);
    expect(snap.semantic513.length).toBe(513 * 513 * 4);

    expect(snap.playableCore.samplesX).toBe(129);
    expect(snap.playableCore.samplesZ).toBe(129);
    expect(snap.playableCore.extentX).toBe(200);
    expect(snap.playableCore.extentZ).toBe(200);
    expect(snap.playableCore.heights.length).toBe(129 * 129);

    const centerIdx = 64 * 129 + 64;
    const hCenter = bilinearSampleField(snap.heights513, snap.domain, 0, 0);
    expect(snap.playableCore.heights[centerIdx]).toBeCloseTo(hCenter, 5);
  });

  it('carves showcase_entry_road near 0.0m, applies PlateauDownfold, and normalizes semantic weights', () => {
    const snap = generateTerrainSnapshot(recipe);
    const { samplesX, samplesZ } = snap.domain;

    for (const [rx, rz] of [
      [-120, -80],
      [0, -20],
      [140, 50],
    ] as const) {
      const h = bilinearSampleField(snap.heights513, snap.domain, rx, rz);
      expect(Math.abs(h)).toBeLessThan(0.25);
    }

    const outerBoundaryHeightM = snap.heights513[0] ?? 0;
    const innerPlateauHeightM = bilinearSampleField(snap.heights513, snap.domain, 0, 0);
    expect(outerBoundaryHeightM).toBeLessThan(innerPlateauHeightM - 50);

    const total = samplesX * samplesZ;
    let maxWeightErr = 0;
    let maxNormalErr = 0;
    for (let i = 0; i < total; i++) {
      const w0 = snap.semanticWeights513[i * 4] ?? -1;
      const w1 = snap.semanticWeights513[i * 4 + 1] ?? -1;
      const w2 = snap.semanticWeights513[i * 4 + 2] ?? -1;
      const w3 = snap.semanticWeights513[i * 4 + 3] ?? -1;
      if (w0 < 0 || w1 < 0 || w2 < 0 || w3 < 0) throw new Error('Negative semantic weight');
      maxWeightErr = Math.max(maxWeightErr, Math.abs(w0 + w1 + w2 + w3 - 1.0));

      const nx = snap.normals513[i * 3] ?? 0;
      const ny = snap.normals513[i * 3 + 1] ?? 0;
      const nz = snap.normals513[i * 3 + 2] ?? 0;
      if (ny <= 0) throw new Error('Non-upward terrain normal');
      maxNormalErr = Math.max(maxNormalErr, Math.abs(Math.hypot(nx, ny, nz) - 1.0));
    }
    expect(maxWeightErr).toBeLessThanOrEqual(1e-5);
    expect(maxNormalErr).toBeLessThan(1e-4);

    const fallbackW = classifySurfaceWeightsV1(
      { slope: Number.NaN, curvature: 0, flow: 0, moisture: 0.5, elevation: 0, exposure: 0.2 },
      0,
    );
    expect(fallbackW[0] + fallbackW[1] + fallbackW[2] + fallbackW[3]).toBeCloseTo(1, 6);
  });

  it('places deterministic trees <= 6144 respecting bounds, road, and arena exclusions', () => {
    const snap = generateTerrainSnapshot(recipe);
    const ecoA = generateEcosystemPlacements(recipe, snap, vegetation);
    const ecoB = generateEcosystemPlacements(recipe, snap, vegetation);

    expect(ecoA.treeCount).toBeGreaterThan(100);
    expect(ecoA.treeCount).toBeLessThanOrEqual(TREE_RESIDENT_CAP);
    expect(ecoA.trees.length).toBe(ecoA.treeCount * TREE_STRIDE);
    expect(hashFloat32ArrayFnv1a(ecoA.trees)).toBe(hashFloat32ArrayFnv1a(ecoB.trees));

    const arenaOriginExclusionRadiusM = 18.5;
    const playerSpawnExclusionRadiusM = 11.0;

    for (let i = 0; i < ecoA.treeCount; i++) {
      const o = i * TREE_STRIDE;
      const x = ecoA.trees[o] ?? Number.NaN;
      const y = ecoA.trees[o + 1] ?? Number.NaN;
      const z = ecoA.trees[o + 2] ?? Number.NaN;
      const yaw = ecoA.trees[o + 3] ?? Number.NaN;
      const sXZ = ecoA.trees[o + 4] ?? Number.NaN;
      const sY = ecoA.trees[o + 5] ?? Number.NaN;
      const variant = ecoA.trees[o + 6] ?? Number.NaN;

      expect(x).toBeGreaterThanOrEqual(-800);
      expect(x).toBeLessThanOrEqual(800);
      expect(z).toBeGreaterThanOrEqual(-800);
      expect(z).toBeLessThanOrEqual(800);
      expect(Number.isFinite(y)).toBe(true);
      expect(yaw).toBeGreaterThanOrEqual(0);
      expect(yaw).toBeLessThanOrEqual(Math.PI * 2 + 1e-4);
      expect(sXZ).toBeGreaterThanOrEqual(0.9);
      expect(sXZ).toBeLessThanOrEqual(1.1);
      expect(sY).toBeGreaterThanOrEqual(0.92);
      expect(sY).toBeLessThanOrEqual(1.08);
      expect(Number.isInteger(variant)).toBe(true);
      expect(variant).toBeGreaterThanOrEqual(0);
      expect(variant).toBeLessThan(6);
      expect(Math.hypot(x, z)).toBeGreaterThanOrEqual(arenaOriginExclusionRadiusM);
      expect(Math.hypot(x, z + 14)).toBeGreaterThanOrEqual(playerSpawnExclusionRadiusM);
    }

    expect(ecoA.sparseCount).toBeGreaterThan(50);
    expect(ecoA.sparseFoliage.length).toBe(ecoA.sparseCount * SPARSE_STRIDE);
    for (let i = 0; i < ecoA.sparseCount; i++) {
      const sp = ecoA.sparseFoliage[i * SPARSE_STRIDE + 6] ?? -1;
      expect(sp).toBeGreaterThanOrEqual(0);
      expect(sp).toBeLessThan(SPARSE_SPECIES_IDS.length);
    }
    expect(ecoA.vegMacro513.length).toBe(513 * 513 * 4);
  });

  it('produces unique transferable ArrayBuffers and runs via runTerrainWorker fallback', async () => {
    const payload = buildTerrainWorkerPayload({ requestId: 7, recipe, vegetation });
    expect(payload.ok).toBe(true);
    expect(payload.requestId).toBe(7);
    expect(payload.macro513.length).toBe(513 * 513 * 4);

    const transferables = collectTerrainTransferables(payload);
    const unique = new Set(transferables);
    expect(unique.size).toBe(transferables.length);
    expect(transferables.length).toBeGreaterThanOrEqual(16);

    const asyncRes = await runTerrainWorker(recipe, vegetation, undefined, { forceSync: true });
    expect(asyncRes.recipeHashHex).toBe(payload.recipeHashHex);
    expect(asyncRes.treeCount).toBe(payload.treeCount);
  });

  it('produces C1-smooth slope surface weight gradients and spike-free alpine massifs', () => {
    let prev = classifySurfaceWeightsV1(
      { slope: 0, curvature: 0, flow: 0.2, moisture: 0.5, elevation: 6, exposure: 0.25 },
      0,
    );
    let maxStepDelta = 0;
    for (let i = 1; i <= 60; i++) {
      const slope = i * 0.02;
      const cur = classifySurfaceWeightsV1(
        {
          slope,
          curvature: 0,
          flow: 0.2,
          moisture: 0.5,
          elevation: 6 + slope * 18,
          exposure: Math.min(1, 0.25 + slope * 0.45),
        },
        0,
      );
      for (const channel of [0, 1, 2, 3] as const) {
        maxStepDelta = Math.max(maxStepDelta, Math.abs(cur[channel] - prev[channel]));
      }
      prev = cur;
    }
    expect(maxStepDelta).toBeLessThan(0.055);

    const highCliff = classifySurfaceWeightsV1(
      { slope: 1.05, curvature: -2, flow: 0, moisture: 0.4, elevation: 85, exposure: 0.9 },
      0,
    );
    expect(highCliff[0]).toBe(0);
    expect(highCliff[2]).toBeGreaterThan(0.95);

    const snap = generateTerrainSnapshot(recipe);
    expect(snap.domain.maxHeight).toBeGreaterThan(140);
    expect(snap.domain.maxHeight).toBeLessThan(280);

    const { samplesX, samplesZ, extentX } = snap.domain;
    const cellM = extentX / (samplesX - 1);
    let maxInnerDomainSlope = 0;
    for (let z = 48; z < samplesZ - 48; z++) {
      for (let x = 48; x < samplesX - 48; x++) {
        const centerH = snap.heights513[z * samplesX + x] ?? 0;
        const rightH = snap.heights513[z * samplesX + x + 1] ?? 0;
        const downH = snap.heights513[(z + 1) * samplesX + x] ?? 0;
        maxInnerDomainSlope = Math.max(
          maxInnerDomainSlope,
          Math.abs(centerH - rightH) / cellM,
          Math.abs(centerH - downH) / cellM,
        );
      }
    }
    expect(maxInnerDomainSlope).toBeLessThan(2.25);
  });
});
