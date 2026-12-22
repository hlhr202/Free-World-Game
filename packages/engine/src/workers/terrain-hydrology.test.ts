import { describe, expect, it } from 'vite-plus/test';
import {
  DEFAULT_TERRAIN_RECIPE_CATALOG,
  type IslandWaterBody,
  type LakeWaterBody,
  type TerrainRecipe,
} from '@free-world/shared';
import {
  applyHydrologyToTerrain,
  detectRiverConfluenceTarget,
  traceSpringRiverValley,
} from './terrain-hydrology';
import {
  DRY_NO_WATER_SURFACE_Y,
  sampleClosedCatmullRom,
  signedDistanceToClosedPolygon,
} from './terrain-hydrology-geometry';
import { isPointInsideAlluvialFanFootprint } from './terrain-hydrology-fan';
import {
  ISLAND_SHORE_INDENT_AMP_M,
  evaluateCompositeRiverbankFraction,
} from './terrain-hydrology-solvers';
import { bilinearSampleField, generateTerrainSnapshot } from './terrain-noise';
import { rockShape } from './rock-shapes';
import {
  generateEcosystemPlacements,
  getDefaultVegetationProfile,
  SPARSE_STRIDE,
  TREE_STRIDE,
} from './terrain-ecosystem';

describe('terrain-hydrology', () => {
  const baseRecipe = DEFAULT_TERRAIN_RECIPE_CATALOG.recipes['showcase/cdlod'];
  let cachedBaseSnap: ReturnType<typeof generateTerrainSnapshot> | null = null;
  const getBaseSnap = () => {
    cachedBaseSnap ??= generateTerrainSnapshot(baseRecipe);
    return cachedBaseSnap;
  };

  it('computes closed centripetal Catmull-Rom SDF with negative interior and positive exterior', () => {
    const poly = sampleClosedCatmullRom(
      [
        [0, 20],
        [20, 0],
        [0, -20],
        [-20, 0],
      ],
      2.0,
    );
    expect(poly.length).toBeGreaterThan(24);
    expect(signedDistanceToClosedPolygon(0, 0, poly)).toBeLessThan(-12);
    expect(signedDistanceToClosedPolygon(40, 0, poly)).toBeGreaterThan(15);
  });

  it('never artificially raises terrain outside Island and AlluvialFan footprints across all 769x769 cells', () => {
    const preSnap = generateTerrainSnapshot({ ...baseRecipe, waterBodies: [] });
    const preHeights = new Float32Array(preSnap.heights513);
    const postHeights = new Float32Array(preSnap.heights513);
    const hydrology = applyHydrologyToTerrain(baseRecipe, postHeights, preSnap.domain);

    const islandPolys: Array<{
      polygon: Array<[number, number]>;
      reachM: number;
    }> = [];
    for (const body of baseRecipe.waterBodies) {
      if (body.kind === 'Island' && body.enabled) {
        const island: IslandWaterBody = body;
        islandPolys.push({
          polygon: sampleClosedCatmullRom(island.pointsXzM, 2.0),
          reachM: island.shoreFalloffM + ISLAND_SHORE_INDENT_AMP_M + 2.0,
        });
      }
    }

    const { originX, originZ, extentX, extentZ, samplesX, samplesZ } = preSnap.domain;
    const dxM = extentX / (samplesX - 1);
    const dzM = extentZ / (samplesZ - 1);
    let raisedOutsideAllowedCount = 0;
    let raisedInsideFanCount = 0;
    let maxRaiseM = 0;
    let maxRaiseCoords: [number, number] = [0, 0];

    for (let z = 0; z < samplesZ; z++) {
      const wz = originZ + dzM * z;
      for (let x = 0; x < samplesX; x++) {
        const wx = originX + dxM * x;
        const idx = z * samplesX + x;
        const delta = (postHeights[idx] ?? 0) - (preHeights[idx] ?? 0);
        if (delta <= 1e-4) continue;
        let insideAllowedFootprint = false;
        for (const isl of islandPolys) {
          if (signedDistanceToClosedPolygon(wx, wz, isl.polygon) <= isl.reachM) {
            insideAllowedFootprint = true;
            break;
          }
        }
        if (!insideAllowedFootprint) {
          for (const fan of hydrology.alluvialFans) {
            if (isPointInsideAlluvialFanFootprint(wx, wz, fan)) {
              insideAllowedFootprint = true;
              raisedInsideFanCount++;
              break;
            }
          }
        }
        if (!insideAllowedFootprint) {
          raisedOutsideAllowedCount++;
          if (delta > maxRaiseM) {
            maxRaiseM = delta;
            maxRaiseCoords = [wx, wz];
          }
        }
      }
    }
    expect(hydrology.alluvialFans.length).toBeGreaterThanOrEqual(1);
    expect(raisedInsideFanCount).toBeGreaterThan(400);
    expect(
      raisedOutsideAllowedCount,
      `Raised ${raisedOutsideAllowedCount} cells outside Island U AlluvialFan; maxRaise=${maxRaiseM} at ${maxRaiseCoords[0]},${maxRaiseCoords[1]}`,
    ).toBe(0);
  }, 15_000);

  it('carves organic alpine_basin_lake, asymmetric islet, inlet/outlet junctions, and submerged outer shelf', () => {
    const snap = getBaseSnap();
    const { originX, originZ, extentX, extentZ, samplesX, samplesZ } = snap.domain;
    expect(snap.waterField513.length).toBe(samplesX * samplesZ * 4);
    expect(snap.waterPreset513.length).toBe(samplesX * samplesZ * 4);
    expect(snap.sediment513.length).toBe(samplesX * samplesZ * 4);

    const sampleWater = (wx: number, wz: number) => {
      const gx = Math.round(((wx - originX) / extentX) * (samplesX - 1));
      const gz = Math.round(((wz - originZ) / extentZ) * (samplesZ - 1));
      const idx =
        Math.max(0, Math.min(samplesZ - 1, gz)) * samplesX +
        Math.max(0, Math.min(samplesX - 1, gx));
      return {
        terrainY: snap.heights513[idx] ?? 0,
        vx: snap.waterField513[idx * 4] ?? 0,
        vz: snap.waterField513[idx * 4 + 1] ?? 0,
        waterY: snap.waterField513[idx * 4 + 2] ?? DRY_NO_WATER_SURFACE_Y,
        shoreDist: snap.waterField513[idx * 4 + 3] ?? 0,
        sedBlend: (snap.sediment513[idx * 4 + 3] ?? 0) / 255,
        deepOceanPresetWeight: (snap.waterPreset513[idx * 4 + 3] ?? 0) / 255,
      };
    };

    const lakeEastBay = sampleWater(-120, 140);
    expect(lakeEastBay.waterY).toBeGreaterThan(-4.0);
    expect(lakeEastBay.waterY).toBeLessThan(8.0);
    expect(lakeEastBay.terrainY).toBeLessThan(lakeEastBay.waterY - 1.0);
    expect(lakeEastBay.shoreDist).toBeLessThan(0);

    const isletHead = sampleWater(-160, 146);
    expect(isletHead.terrainY).toBeGreaterThan(lakeEastBay.waterY + 0.7);
    expect(isletHead.shoreDist).toBeGreaterThan(0);

    const isletTail = sampleWater(-152, 120);
    expect(isletTail.terrainY).toBeGreaterThan(lakeEastBay.waterY + 0.1);
    expect(isletHead.terrainY).toBeGreaterThan(isletTail.terrainY);

    const inletPlume = sampleWater(-168, 176);
    expect(inletPlume.waterY).toBeCloseTo(lakeEastBay.waterY, 1);
    expect(Math.hypot(inletPlume.vx, inletPlume.vz)).toBeGreaterThan(0.2);
    expect(inletPlume.vz).toBeLessThan(0);

    const outletFunnel = sampleWater(-146, 94);
    expect(outletFunnel.waterY).toBeCloseTo(lakeEastBay.waterY, 1);
    expect(Math.hypot(outletFunnel.vx, outletFunnel.vz)).toBeGreaterThan(0.12);
    expect(outletFunnel.vz).toBeLessThan(0);

    const fordCenter = sampleWater(-42, -36);
    expect(fordCenter.waterY).toBeGreaterThan(DRY_NO_WATER_SURFACE_Y + 10);
    expect(fordCenter.waterY).toBeLessThan(lakeEastBay.waterY);
    expect(fordCenter.terrainY).toBeLessThan(fordCenter.waterY);
    const fordDepthM = fordCenter.waterY - fordCenter.terrainY;
    expect(fordDepthM).toBeGreaterThan(0.45);
    expect(fordDepthM).toBeLessThan(0.85);
    expect(Math.hypot(fordCenter.vx, fordCenter.vz)).toBeGreaterThan(0.15);

    const centerArena = sampleWater(0, 0);
    expect(centerArena.terrainY - centerArena.waterY).toBeGreaterThan(10);
    expect(centerArena.sedBlend).toBe(0);

    const cellM = extentX / (samplesX - 1);
    let maxOuterShelfY = -Infinity;
    for (let z = 0; z < samplesZ; z++) {
      const wz = originZ + z * cellM;
      for (let x = 0; x < samplesX; x++) {
        const wx = originX + x * cellM;
        if (Math.max(Math.abs(wx), Math.abs(wz)) >= 1215.0) {
          const h = snap.heights513[z * samplesX + x] ?? 0;
          if (h > maxOuterShelfY) maxOuterShelfY = h;
        }
      }
    }
    expect(maxOuterShelfY).toBeLessThan(baseRecipe.ocean.seaLevelM - 30.0);

    for (const [ex, ez] of [
      [-1040, -1040],
      [-1100, -1100],
      [-1180, -1180],
      [-1240, -1240],
    ] as const) {
      const estuarySample = sampleWater(ex, ez);
      expect(estuarySample.terrainY).toBeLessThan(baseRecipe.ocean.seaLevelM);
      expect(estuarySample.waterY).toBeCloseTo(baseRecipe.ocean.seaLevelM, 1);
      expect(estuarySample.deepOceanPresetWeight).toBeGreaterThan(0.95);
      expect(Math.hypot(estuarySample.vx, estuarySample.vz)).toBeLessThan(0.12);
    }

    let maxSlope = 0;
    let maxPos: [number, number] = [0, 0];
    let pair: [number, number] = [0, 0];
    for (let z = 48; z < samplesZ - 48; z++) {
      for (let x = 48; x < samplesX - 48; x++) {
        const c = snap.heights513[z * samplesX + x] ?? 0;
        const r = snap.heights513[z * samplesX + x + 1] ?? 0;
        const d = snap.heights513[(z + 1) * samplesX + x] ?? 0;
        const sr = Math.abs(c - r) / cellM;
        const sd = Math.abs(c - d) / cellM;
        if (sr > maxSlope) {
          maxSlope = sr;
          maxPos = [originX + x * cellM, originZ + z * cellM];
          pair = [c, r];
        }
        if (sd > maxSlope) {
          maxSlope = sd;
          maxPos = [originX + x * cellM, originZ + z * cellM];
          pair = [c, d];
        }
      }
    }
    expect(
      maxSlope,
      `maxSlope at ${maxPos[0]},${maxPos[1]} pair=${pair[0]},${pair[1]}`,
    ).toBeLessThan(3.6);

    let ghostDrySubmergedCells = 0;
    let missingNearShoreDilationCells = 0;
    for (let i = 0; i < samplesX * samplesZ; i++) {
      const shoreDist = snap.waterField513[i * 4 + 3] ?? 0;
      const dilatedWaterY = snap.waterField513[i * 4 + 2] ?? DRY_NO_WATER_SURFACE_Y;
      const terrainY = snap.heights513[i] ?? 0;
      if (shoreDist > 0 && dilatedWaterY > terrainY + 1e-4) {
        ghostDrySubmergedCells++;
      }
      if (shoreDist > 0 && shoreDist <= 10.0 && dilatedWaterY <= DRY_NO_WATER_SURFACE_Y + 1.0) {
        missingNearShoreDilationCells++;
      }
    }
    expect(ghostDrySubmergedCells).toBe(0);
    expect(missingNearShoreDilationCells).toBe(0);
  }, 15_000);

  it('contains a hillside lake purely by natural spill-sill rim without raising outer terrain', () => {
    const hillsideLake: LakeWaterBody = {
      kind: 'Lake',
      id: 'hillside_test_lake',
      name: '半山测试湖',
      enabled: true,
      pointsXzM: [
        [200, 320],
        [240, 310],
        [235, 270],
        [195, 275],
      ],
      elevationMode: 'AutoBasinFit',
      surfaceElevationM: 0,
      maxDepthM: 4.0,
      shelfWidthM: 8.0,
      shelfProfile: 'AlpineTarn',
      embankmentSlopeRatio: 1.9,
      opticalPreset: 'AlpineClear',
      opticalOverride: null,
    };
    const preSnap = generateTerrainSnapshot({ ...baseRecipe, waterBodies: [] });
    const recipe: TerrainRecipe = {
      ...baseRecipe,
      waterBodies: [hillsideLake],
    };
    const snap = generateTerrainSnapshot(recipe);
    const { samplesX, samplesZ } = snap.domain;

    let raisedCells = 0;
    let uncontainedWetRimCells = 0;
    for (let z = 1; z < samplesZ - 1; z++) {
      for (let x = 1; x < samplesX - 1; x++) {
        const idx = z * samplesX + x;
        if ((snap.heights513[idx] ?? 0) > (preSnap.heights513[idx] ?? 0) + 1e-4) {
          raisedCells++;
        }
        const shoreDist = snap.waterField513[idx * 4 + 3] ?? 0;
        if (shoreDist < 0) {
          const waterY = snap.waterField513[idx * 4 + 2] ?? DRY_NO_WATER_SURFACE_Y;
          for (const nIdx of [idx - 1, idx + 1, idx - samplesX, idx + samplesX]) {
            const nShoreDist = snap.waterField513[nIdx * 4 + 3] ?? 0;
            if (nShoreDist > 0 && (snap.heights513[nIdx] ?? 0) < waterY) {
              uncontainedWetRimCells++;
            }
          }
        }
      }
    }
    expect(raisedCells).toBe(0);
    expect(uncontainedWetRimCells).toBe(0);
  }, 15_000);

  it('traces a downhill spring river valley via traceSpringRiverValley and detects confluence', () => {
    const snap = getBaseSnap();
    const traced = traceSpringRiverValley({
      startXzM: [-200, 340],
      heights513: snap.heights513,
      domain: snap.domain,
      ocean: baseRecipe.ocean,
      waterBodies: baseRecipe.waterBodies,
    });
    expect(traced.kind).toBe('River');
    expect(traced.nodes.length).toBeGreaterThanOrEqual(2);
    expect(traced.nodes.length).toBeLessThanOrEqual(8);
    const startNode = traced.nodes[0];
    const endNode = traced.nodes[traced.nodes.length - 1];
    expect(startNode).toBeDefined();
    expect(endNode).toBeDefined();
    if (startNode && endNode) {
      const startH = bilinearSampleField(
        snap.heights513,
        snap.domain,
        startNode.xzM[0],
        startNode.xzM[1],
      );
      const endH = bilinearSampleField(
        snap.heights513,
        snap.domain,
        endNode.xzM[0],
        endNode.xzM[1],
      );
      expect(endH).toBeLessThan(startH);
    }

    const lakeConf = detectRiverConfluenceTarget(
      [-169, 190],
      baseRecipe.ocean,
      baseRecipe.waterBodies,
      snap.heights513,
      snap.domain,
    );
    expect(lakeConf?.kind).toBe('Lake');
    expect(lakeConf?.id).toBe('alpine_basin_lake');

    const oceanConf = detectRiverConfluenceTarget(
      [-900, -900],
      baseRecipe.ocean,
      baseRecipe.waterBodies,
      snap.heights513,
      snap.domain,
    );
    expect(oceanConf?.kind).toBe('Ocean');
  });

  it('shapes gentle <= 26 deg composite riverbanks and a sorted SW coastal alluvial fan delta', () => {
    expect(evaluateCompositeRiverbankFraction(0)).toBeCloseTo(0, 5);
    expect(evaluateCompositeRiverbankFraction(0.35)).toBeCloseTo(0.17, 2);
    expect(evaluateCompositeRiverbankFraction(1)).toBeCloseTo(1, 5);

    const snap = getBaseSnap();
    const { originX, originZ, extentX, samplesX, samplesZ } = snap.domain;
    const cellM = extentX / (samplesX - 1);
    const sampleCell = (wx: number, wz: number) => {
      const gx = Math.max(0, Math.min(samplesX - 1, Math.round((wx - originX) / cellM)));
      const gz = Math.max(0, Math.min(samplesZ - 1, Math.round((wz - originZ) / cellM)));
      const idx = gz * samplesX + gx;
      return {
        h: snap.heights513[idx] ?? 0,
        ny: snap.normals513[idx * 3 + 1] ?? 1,
        vx: snap.waterField513[idx * 4] ?? 0,
        vz: snap.waterField513[idx * 4 + 1] ?? 0,
        waterY: snap.waterField513[idx * 4 + 2] ?? DRY_NO_WATER_SURFACE_Y,
        sand: snap.sediment513[idx * 4] ?? 0,
        pebble: snap.sediment513[idx * 4 + 1] ?? 0,
        silt: snap.sediment513[idx * 4 + 2] ?? 0,
        sedBlend: snap.sediment513[idx * 4 + 3] ?? 0,
      };
    };

    let maxBankSlopeDeg = 0;
    for (const [cx, cz] of [
      [-42, -36],
      [-130, -172],
      [-250, -280],
      [-385, -405],
      [-530, -540],
    ] as const) {
      for (let off = 14; off <= 36; off += 4) {
        for (const sign of [-1, 1] as const) {
          const cell = sampleCell(cx + sign * off * Math.SQRT1_2, cz - sign * off * Math.SQRT1_2);
          const slopeDeg = (Math.acos(Math.min(1, cell.ny)) * 180) / Math.PI;
          if (slopeDeg > maxBankSlopeDeg) maxBankSlopeDeg = slopeDeg;
        }
      }
    }
    expect(maxBankSlopeDeg).toBeLessThanOrEqual(26.0);

    const apex = sampleCell(-780, -780);
    const rightChannel = sampleCell(-888, -848);
    const mouthBar = sampleCell(-888, -888);
    const foreset = sampleCell(-932, -932);

    expect(apex.h).toBeLessThan(apex.waterY - 0.8);
    expect(apex.pebble).toBeGreaterThan(apex.sand);
    expect(apex.pebble).toBeGreaterThan(apex.silt);

    expect(rightChannel.h).toBeLessThan(rightChannel.waterY - 0.3);
    expect(Math.hypot(rightChannel.vx, rightChannel.vz)).toBeGreaterThan(0.25);

    expect(mouthBar.h).toBeGreaterThan(baseRecipe.ocean.seaLevelM);
    expect(mouthBar.h).toBeLessThan(baseRecipe.ocean.seaLevelM + 0.45);
    expect(mouthBar.sand).toBeGreaterThan(mouthBar.pebble);
    expect(mouthBar.sand).toBeGreaterThan(mouthBar.silt);
    expect(mouthBar.sedBlend).toBeGreaterThan(120);

    expect(foreset.h).toBeLessThan(baseRecipe.ocean.seaLevelM - 1.2);
    expect(foreset.silt).toBeGreaterThan(foreset.sand);
    expect(foreset.silt).toBeGreaterThan(foreset.pebble);
    expect(foreset.sedBlend).toBeGreaterThan(120);

    const visitedWet = new Uint8Array(samplesX * samplesZ);
    const startGx = Math.round((-680 - originX) / cellM);
    const startGz = Math.round((-685 - originZ) / cellM);
    const targetGx = Math.round((-960 - originX) / cellM);
    const targetGz = Math.round((-960 - originZ) / cellM);
    const startIdx = startGz * samplesX + startGx;
    const targetIdx = targetGz * samplesX + targetGx;
    const isNavigableWet = (cellIndex: number): boolean => {
      const wy = snap.waterField513[cellIndex * 4 + 2] ?? DRY_NO_WATER_SURFACE_Y;
      const th = snap.heights513[cellIndex] ?? 0;
      return wy > DRY_NO_WATER_SURFACE_Y + 1.0 && wy - th >= 0.2;
    };
    expect(isNavigableWet(startIdx)).toBe(true);
    expect(isNavigableWet(targetIdx)).toBe(true);
    const bfsQueue = [startIdx];
    visitedWet[startIdx] = 1;
    let head = 0;
    while (head < bfsQueue.length) {
      const cur = bfsQueue[head++] ?? 0;
      if (cur === targetIdx) break;
      const cx = cur % samplesX;
      const cz = (cur - cx) / samplesX;
      for (let dz = -1; dz <= 1; dz++) {
        const nz = cz + dz;
        if (nz < 0 || nz >= samplesZ) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dz === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= samplesX) continue;
          const nIdx = nz * samplesX + nx;
          if ((visitedWet[nIdx] ?? 0) === 1 || !isNavigableWet(nIdx)) continue;
          visitedWet[nIdx] = 1;
          bfsQueue.push(nIdx);
        }
      }
    }
    expect(visitedWet[targetIdx]).toBe(1);
  });

  it('keeps ferns and shrubs back from the shore and leaves the tops of shallow rocks exposed', () => {
    const snap = getBaseSnap();
    const eco = generateEcosystemPlacements(baseRecipe, snap, getDefaultVegetationProfile());
    const { originX, originZ, extentX, extentZ, samplesX, samplesZ } = snap.domain;

    const sampleWaterAt = (wx: number, wz: number) => {
      const fx = Math.max(0, Math.min(samplesX - 1, ((wx - originX) / extentX) * (samplesX - 1)));
      const fz = Math.max(0, Math.min(samplesZ - 1, ((wz - originZ) / extentZ) * (samplesZ - 1)));
      const x0 = Math.floor(fx);
      const z0 = Math.floor(fz);
      const x1 = Math.min(samplesX - 1, x0 + 1);
      const z1 = Math.min(samplesZ - 1, z0 + 1);
      const tx = fx - x0;
      const tz = fz - z0;
      const bilerp = (ch: number) =>
        ((snap.waterField513[(z0 * samplesX + x0) * 4 + ch] ?? 0) * (1 - tx) +
          (snap.waterField513[(z0 * samplesX + x1) * 4 + ch] ?? 0) * tx) *
          (1 - tz) +
        ((snap.waterField513[(z1 * samplesX + x0) * 4 + ch] ?? 0) * (1 - tx) +
          (snap.waterField513[(z1 * samplesX + x1) * 4 + ch] ?? 0) * tx) *
          tz;
      return { waterY: bilerp(2), shoreDist: bilerp(3) };
    };

    for (let i = 0; i < eco.treeCount; i++) {
      const x = eco.trees[i * TREE_STRIDE] ?? 0;
      const y = eco.trees[i * TREE_STRIDE + 1] ?? 0;
      const z = eco.trees[i * TREE_STRIDE + 2] ?? 0;
      const w = sampleWaterAt(x, z);
      expect(y - w.waterY).toBeGreaterThanOrEqual(0.24);
      expect(w.shoreDist).toBeGreaterThanOrEqual(1.99);
    }

    let emergingRockCount = 0;
    let largeRockCount = 0;
    let alpineRockCount = 0;
    let hillsideRockCount = 0;
    const shoreRocks: { x: number; z: number; span: number }[] = [];
    const rockForms = new Set<number>();
    for (let i = 0; i < eco.sparseCount; i++) {
      const x = eco.sparseFoliage[i * SPARSE_STRIDE] ?? 0;
      const y = eco.sparseFoliage[i * SPARSE_STRIDE + 1] ?? 0;
      const z = eco.sparseFoliage[i * SPARSE_STRIDE + 2] ?? 0;
      const sp = eco.sparseFoliage[i * SPARSE_STRIDE + 6] ?? 0;
      const w = sampleWaterAt(x, z);
      if (sp !== 4) {
        expect(y - w.waterY).toBeGreaterThanOrEqual(0.07);
        if (sp === 1) expect(w.shoreDist).toBeGreaterThanOrEqual(4.99);
        if (sp === 0) expect(w.shoreDist).toBeGreaterThanOrEqual(3.49);
      } else {
        const variant = eco.sparseFoliage[i * SPARSE_STRIDE + 7] ?? -1;
        const shape = rockShape(variant);
        const [hx, hy, hz] = shape.halfSizeM;
        const scale = eco.sparseFoliage[i * SPARSE_STRIDE + 4] ?? 0;
        const heightScale = eco.sparseFoliage[i * SPARSE_STRIDE + 5] ?? 0;
        rockForms.add(variant);
        if (shape.form === 'rounded') {
          expect(Math.abs(w.shoreDist)).toBeLessThan(3.21);
          shoreRocks.push({ x, z, span: 2 * Math.max(hx, hz) * scale });
        } else {
          expect(w.shoreDist - Math.hypot(hx, hz) * scale).toBeGreaterThan(3.19);
          if (y >= 96) alpineRockCount++;
          else if (y >= 5) {
            const col = Math.round(((x - originX) * (samplesX - 1)) / extentX);
            const row = Math.round(((z - originZ) * (samplesZ - 1)) / extentZ);
            if ((snap.normals513[(row * samplesX + col) * 3 + 1] ?? 1) < Math.cos(Math.PI / 10))
              hillsideRockCount++;
          }
        }
        if (Math.max(hx, hz) * scale > 3) largeRockCount++;
        if (y < w.waterY) {
          expect(y + hy * heightScale - w.waterY).toBeGreaterThan(0.16);
          emergingRockCount++;
        }
      }
    }
    expect(rockForms.size).toBeGreaterThan(6);
    expect(largeRockCount).toBeGreaterThan(0);
    expect(emergingRockCount).toBeGreaterThan(0);
    expect(shoreRocks.some((rock) => rock.span > 4)).toBe(true);
    const clustered = shoreRocks.filter((rock) =>
      shoreRocks.some(
        (other) => rock !== other && Math.hypot(rock.x - other.x, rock.z - other.z) < 6,
      ),
    );
    expect(clustered.length).toBeGreaterThan(shoreRocks.length * 0.8);
    expect(hillsideRockCount).toBeGreaterThan(shoreRocks.length * 3);
    expect(alpineRockCount).toBeGreaterThan(0);
  }, 15_000);
});
