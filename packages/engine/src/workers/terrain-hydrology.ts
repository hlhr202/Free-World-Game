import type {
  OceanConfig,
  RiverNode,
  RiverWaterBody,
  TerrainRecipe,
  WaterBody,
} from '@free-world/shared';
import {
  DRY_NO_WATER_SURFACE_Y,
  MAX_RIVER_BANK_REACH_M,
  RIVER_RESAMPLE_STEP_M,
  bilinearSampleGrid,
  buildRiverSegmentChunks,
  computePolygonBounds,
  finalizeDilatedWaterAndSedimentFields,
  floodBorderConnectedOcean,
  pointToAabbDistSq,
  queryClosestRiverSample,
  sampleClosedCatmullRom,
  sampleOpenRiverNodes,
  signedDistanceToClosedPolygon,
  waterPresetIdToChannel,
  type BoundingBox2D,
  type ClosestRiverSampleQuery,
  type DilatedHydrologyOutputs,
} from './terrain-hydrology-geometry';
import {
  applyAlluvialFanToTerrain,
  prepareRiverAlluvialFan,
  type PreparedAlluvialFan,
} from './terrain-hydrology-fan';
import {
  DEFAULT_RIVER_BANK_SLOPE_RATIO,
  ISLAND_SHORE_INDENT_AMP_M,
  LAKE_SHORE_BEVEL_FLOOR_OFFSET_M,
  LAKE_SHORE_INDENT_AMP_M,
  RIVER_BANK_SLOPE_MARGIN,
  RIVER_FLOODPLAIN_BENCH_U,
  computePolygonPrincipalAxis,
  computeRiverRowXSpans,
  evaluateCompositeRiverbankFraction,
  evaluateLakeShelfDepthFraction,
  prepareContainedLake,
  ramerDouglasPeucker,
  resolveLakeSurfaceElevationFromRim,
  sampleShoreIndentationM,
  solveRiverHydraulicProfile,
  type ConfluenceTarget,
  type PreparedIsland,
  type PreparedLake,
  type PreparedRiver,
} from './terrain-hydrology-solvers';
import { OpenSimplex2, deriveNodeSeed, type TerrainDomainBounds } from './terrain-noise';

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (e0: number, e1: number, v: number): number => {
  const t = e0 === e1 ? (v < e0 ? 0 : 1) : clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const smootherstep = (e0: number, e1: number, v: number): number => {
  const t = e0 === e1 ? (v < e0 ? 0 : 1) : clamp01((v - e0) / (e1 - e0));
  return t * t * t * (t * (t * 6 - 15) + 10);
};

export type HydrologyFieldResult = DilatedHydrologyOutputs & {
  alluvialFans: PreparedAlluvialFan[];
};
export type { ConfluenceTarget, PreparedAlluvialFan };

export interface TraceSpringRiverOptions {
  startXzM: readonly [number, number];
  heights513: Float32Array;
  domain: TerrainDomainBounds;
  ocean: OceanConfig;
  waterBodies: readonly WaterBody[];
  flowAccumulation513?: Float32Array | undefined;
  stepM?: number | undefined;
  maxLengthM?: number | undefined;
  id?: string | undefined;
  name?: string | undefined;
}

export function detectRiverConfluenceTarget(
  endpointXzM: readonly [number, number],
  ocean: OceanConfig,
  waterBodies: readonly WaterBody[],
  heights513: Float32Array,
  domain: TerrainDomainBounds,
): ConfluenceTarget | null {
  const [ex, ez] = endpointXzM;
  for (const body of waterBodies) {
    if (body.kind !== 'Lake' || !body.enabled) continue;
    const polygon = sampleClosedCatmullRom(body.pointsXzM, 3.0);
    const dist = signedDistanceToClosedPolygon(ex, ez, polygon);
    if (dist <= 6.0) {
      const surfaceElevationM = resolveLakeSurfaceElevationFromRim(
        body,
        polygon,
        heights513,
        domain,
      );
      return { kind: 'Lake', id: body.id, name: body.name, surfaceElevationM };
    }
  }
  if (ocean.enabled) {
    const groundY = bilinearSampleGrid(heights513, domain, ex, ez);
    if (groundY <= ocean.seaLevelM + 2.0) {
      return {
        kind: 'Ocean',
        id: 'ocean',
        name: '环岛海洋',
        surfaceElevationM: ocean.seaLevelM,
      };
    }
  }
  return null;
}

export function applyHydrologyToTerrain(
  recipe: TerrainRecipe,
  heights: Float32Array,
  domain: TerrainDomainBounds,
): HydrologyFieldResult {
  const { originX: ox, originZ: oz, extentX: ex, extentZ: ez, samplesX: sx, samplesZ: sz } = domain;
  const count = sx * sz;
  const dxM = ex / (sx - 1);
  const dzM = ez / (sz - 1);

  const preHydrologyHeights = new Float32Array(heights);
  let domainMaxH = -Infinity;
  for (let i = 0; i < count; i++) {
    const h = preHydrologyHeights[i] ?? 0;
    if (h > domainMaxH) domainMaxH = h;
  }

  const shoreNoise = new OpenSimplex2(
    deriveNodeSeed(recipe.rootSeed, 'hydrology', 'shore_indent', 1, 'fbm'),
  );
  const islandNoise = new OpenSimplex2(
    deriveNodeSeed(recipe.rootSeed, 'hydrology', 'island_relief', 1, 'fbm'),
  );

  const enabledRivers: RiverWaterBody[] = [];
  const riverJunctionEndpoints: Array<[number, number]> = [];
  for (const body of recipe.waterBodies) {
    if (!body.enabled || body.kind !== 'River') continue;
    enabledRivers.push(body);
    const firstNode = body.nodes[0];
    const lastNode = body.nodes[body.nodes.length - 1];
    if (firstNode) riverJunctionEndpoints.push([firstNode.xzM[0], firstNode.xzM[1]]);
    if (lastNode) riverJunctionEndpoints.push([lastNode.xzM[0], lastNode.xzM[1]]);
  }

  const preparedLakes: PreparedLake[] = [];
  const preparedIslands: PreparedIsland[] = [];
  for (const body of recipe.waterBodies) {
    if (!body.enabled) continue;
    if (body.kind === 'Lake') {
      const prepared = prepareContainedLake({
        body,
        preHydrologyHeights,
        domain,
        domainMaxH,
        shoreNoise,
        riverJunctionEndpoints,
      });
      if (prepared) preparedLakes.push(prepared);
    } else if (body.kind === 'Island') {
      const polygon = sampleClosedCatmullRom(body.pointsXzM, 2.0);
      preparedIslands.push({
        body,
        polygon,
        bounds: computePolygonBounds(polygon, body.shoreFalloffM + ISLAND_SHORE_INDENT_AMP_M + 6.0),
        axis: computePolygonPrincipalAxis(polygon),
      });
    }
  }

  const waterSurfaceY = new Float32Array(count);
  waterSurfaceY.fill(DRY_NO_WATER_SURFACE_Y);
  const flowVx = new Float32Array(count);
  const flowVz = new Float32Array(count);
  const presetWeights = new Float32Array(count * 4);
  const riverInfluenceMask = new Float32Array(count);
  const lakeInfluenceMask = new Float32Array(count);
  const deltaFanMask = new Float32Array(count);
  const deltaFanZone = new Float32Array(count);

  const aabbDist = pointToAabbDistSq;
  const queryRiver = queryClosestRiverSample;
  const evalBank = evaluateCompositeRiverbankFraction;
  const evalLakeDepth = evaluateLakeShelfDepthFraction;
  const evalShoreIndent = sampleShoreIndentationM;
  const evalPolySdf = signedDistanceToClosedPolygon;

  for (const lake of preparedLakes) {
    const xMin = Math.max(0, Math.floor((lake.bounds.minX - ox) / dxM));
    const xMax = Math.min(sx - 1, Math.ceil((lake.bounds.maxX - ox) / dxM));
    const zMin = Math.max(0, Math.floor((lake.bounds.minZ - oz) / dzM));
    const zMax = Math.min(sz - 1, Math.ceil((lake.bounds.maxZ - oz) / dzM));
    const shoreCutSlopeRatio = clamp(lake.body.embankmentSlopeRatio, 1.1, 3.2);

    for (let z = zMin; z <= zMax; z++) {
      const wz = oz + dzM * z;
      const zP = Math.max(0, z - 1) * sx;
      const zC = z * sx;
      const zN = Math.min(sz - 1, z + 1) * sx;
      for (let x = xMin; x <= xMax; x++) {
        const wx = ox + dxM * x;
        const idx = zC + x;
        const curH = heights[idx] ?? 0;
        const rawH = preHydrologyHeights[idx] ?? curH;

        const lx = x - lake.maskMinX;
        const lz = z - lake.maskMinZ;
        const inMaskBox = lx >= 0 && lx < lake.maskWidth && lz >= 0 && lz < lake.maskHeight;
        const maskIdx = inMaskBox ? lz * lake.maskWidth + lx : -1;
        const isInterior = maskIdx >= 0 && (lake.interiorMask[maskIdx] ?? 0) === 1;

        const localReachM =
          Math.max(
            lake.body.shelfWidthM,
            10.0,
            rawH > lake.surfaceY + 0.22 ? (rawH - lake.surfaceY) * shoreCutSlopeRatio : 0,
          ) +
          LAKE_SHORE_INDENT_AMP_M +
          4.0;
        if (
          !isInterior &&
          aabbDist(
            wx,
            wz,
            lake.tightBounds.minX,
            lake.tightBounds.minZ,
            lake.tightBounds.maxX,
            lake.tightBounds.maxZ,
          ) >
            localReachM * localReachM
        ) {
          continue;
        }

        const signedD =
          maskIdx >= 0
            ? (lake.interiorSignedD[maskIdx] ?? 0)
            : (() => {
                const rawSignedD = evalPolySdf(wx, wz, lake.polygon);
                return (
                  rawSignedD +
                  evalShoreIndent(
                    shoreNoise,
                    wx,
                    wz,
                    LAKE_SHORE_INDENT_AMP_M,
                    rawSignedD,
                    riverJunctionEndpoints,
                  )
                );
              })();

        if (isInterior) {
          const inDist = Math.max(0.15, -signedD);
          const depthFrac = evalLakeDepth(inDist, lake.body.shelfWidthM, lake.body.shelfProfile);
          const localAvg =
            ((preHydrologyHeights[zC + Math.max(0, x - 1)] ?? rawH) +
              (preHydrologyHeights[zC + Math.min(sx - 1, x + 1)] ?? rawH) +
              (preHydrologyHeights[zP + x] ?? rawH) +
              (preHydrologyHeights[zN + x] ?? rawH)) *
            0.25;
          const highFreqRelief = clamp(
            (rawH - localAvg) * 0.25,
            -0.35 * depthFrac * lake.body.maxDepthM,
            0.35 * depthFrac * lake.body.maxDepthM,
          );
          const targetBed = lake.surfaceY - depthFrac * lake.body.maxDepthM + highFreqRelief;
          const maxAllowedBed = lake.surfaceY - 0.1 * smoothstep(0, 2.5, inDist);
          heights[idx] = Math.min(curH, Math.min(targetBed, maxAllowedBed));
          if (lake.surfaceY > (waterSurfaceY[idx] ?? DRY_NO_WATER_SURFACE_Y)) {
            waterSurfaceY[idx] = lake.surfaceY;
          }
          presetWeights[idx * 4 + lake.presetIndex] =
            (presetWeights[idx * 4 + lake.presetIndex] ?? 0) + 1.0;
          lakeInfluenceMask[idx] = 1.0;
        } else {
          const outDist = Math.max(0.0, signedD);
          if (rawH > lake.surfaceY + 0.22) {
            const shoreBevelW = Math.max(6.0, (rawH - lake.surfaceY) * shoreCutSlopeRatio);
            if (outDist < shoreBevelW) {
              const bevelW = 1.0 - smootherstep(0, shoreBevelW, outDist);
              const beveledY =
                rawH + (lake.surfaceY + LAKE_SHORE_BEVEL_FLOOR_OFFSET_M - rawH) * bevelW;
              heights[idx] = Math.min(curH, beveledY);
            }
          }
          if (outDist < Math.max(8.0, lake.body.shelfWidthM)) {
            lakeInfluenceMask[idx] = Math.max(
              lakeInfluenceMask[idx] ?? 0,
              1.0 - smoothstep(0, Math.max(8.0, lake.body.shelfWidthM), outDist),
            );
          }
        }
      }
    }
  }

  const postLakeHeights = new Float32Array(heights);
  let postLakeMaxH = -Infinity;
  for (let i = 0; i < count; i++) {
    const h = postLakeHeights[i] ?? 0;
    if (h > postLakeMaxH) postLakeMaxH = h;
  }

  const preparedRivers: PreparedRiver[] = [];
  for (const river of enabledRivers) {
    const samples = sampleOpenRiverNodes(river.nodes, RIVER_RESAMPLE_STEP_M);
    if (samples.length < 2) continue;
    const { headLake, confluence } = solveRiverHydraulicProfile(
      river,
      samples,
      preparedLakes,
      recipe.ocean,
      postLakeHeights,
      domain,
    );
    let maxHalfW = 0;
    let minWaterY = Infinity;
    let maxWaterY = -Infinity;
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const s of samples) {
      if (s.halfWidthM > maxHalfW) maxHalfW = s.halfWidthM;
      if (s.waterY < minWaterY) minWaterY = s.waterY;
      if (s.waterY > maxWaterY) maxWaterY = s.waterY;
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.z < minZ) minZ = s.z;
      if (s.z > maxZ) maxZ = s.z;
    }
    const effectiveBankSlopeRatio = river.bankSlopeRatio * RIVER_BANK_SLOPE_MARGIN;
    const plumePad = confluence || headLake ? maxHalfW * 7.8 : 0;
    const canyonPad = Math.min(
      MAX_RIVER_BANK_REACH_M + 20.0,
      Math.max(40.0, Math.max(postLakeMaxH - minWaterY, 0) * effectiveBankSlopeRatio + 16.0),
    );
    const pad = Math.max(maxHalfW * 1.55 + river.bankBlendM + canyonPad, plumePad);
    preparedRivers.push({
      body: river,
      samples,
      chunks: buildRiverSegmentChunks(samples),
      tightBounds: { minX, minZ, maxX, maxZ },
      bounds: { minX: minX - pad, minZ: minZ - pad, maxX: maxX + pad, maxZ: maxZ + pad },
      maxHalfWidthM: maxHalfW,
      minWaterY,
      maxWaterY,
      presetIndex: waterPresetIdToChannel(river.opticalPreset),
      headLake,
      confluence,
    });
  }

  const oceanVisited = recipe.ocean.enabled
    ? floodBorderConnectedOcean(postLakeHeights, recipe.ocean.seaLevelM, sx, sz)
    : null;
  const q: ClosestRiverSampleQuery = {
    distAbsM: 0,
    signedLatM: 0,
    halfWidthM: 0,
    depthM: 0,
    waterY: 0,
    tx: 1,
    tz: 0,
    curvature: 0,
    centerSpeedMps: 0,
    arcM: 0,
  };

  const oceanPresetCh = waterPresetIdToChannel(recipe.ocean.opticalPreset);
  const rowMinX = new Int32Array(sz);
  const rowMaxX = new Int32Array(sz);

  for (const river of preparedRivers) {
    const zMin = Math.max(0, Math.floor((river.bounds.minZ - oz) / dzM));
    const zMax = Math.min(sz - 1, Math.ceil((river.bounds.maxZ - oz) / dzM));
    const firstSample = river.samples[0];
    const lastSample = river.samples[river.samples.length - 1];
    const headWidthM = firstSample ? firstSample.halfWidthM * 2.0 : 8.0;
    const mouthWidthM = lastSample ? lastSample.halfWidthM * 2.0 : 8.0;
    const sinkReachM = 3.5 * headWidthM;
    const isOceanConfluence = river.confluence?.kind === 'Ocean';
    const plumeLenM = isOceanConfluence ? 2.4 * mouthWidthM : 3.5 * mouthWidthM;
    const outletFlareLenM = Math.max(18.0, headWidthM * 1.45);
    const inletFlareLenM = Math.max(24.0, mouthWidthM * 1.85);
    const estuaryFadeLenM = 165.0;
    const estuaryZoneRadiusSq =
      (estuaryFadeLenM + river.maxHalfWidthM * 3.0) * (estuaryFadeLenM + river.maxHalfWidthM * 3.0);

    computeRiverRowXSpans({
      river,
      postLakeHeights,
      domain,
      isOceanConfluence,
      estuaryZoneRadiusSq,
      sinkReachM,
      plumeLenM,
      mouthWidthM,
      rowMinX,
      rowMaxX,
    });

    for (let z = zMin; z <= zMax; z++) {
      const xMin = rowMinX[z] ?? sx;
      const xMax = rowMaxX[z] ?? -1;
      if (xMin > xMax) continue;
      const wz = oz + dzM * z;
      const zC = z * sx;
      for (let x = xMin; x <= xMax; x++) {
        const wx = ox + dxM * x;
        const idx = zC + x;
        const curH = heights[idx] ?? 0;
        const baseH = postLakeHeights[idx] ?? curH;
        const oceanDepthM = recipe.ocean.enabled ? Math.max(0, recipe.ocean.seaLevelM - baseH) : 0;

        if (river.headLake && firstSample) {
          const lx = x - river.headLake.maskMinX;
          const lz = z - river.headLake.maskMinZ;
          const inHeadLake =
            lx >= 0 &&
            lx < river.headLake.maskWidth &&
            lz >= 0 &&
            lz < river.headLake.maskHeight &&
            (river.headLake.interiorMask[lz * river.headLake.maskWidth + lx] ?? 0) === 1;
          if (inHeadLake) {
            const dxHd = firstSample.x - wx;
            const dzHd = firstSample.z - wz;
            const distToThroatM = Math.hypot(dxHd, dzHd);
            if (distToThroatM <= sinkReachM) {
              const invR = distToThroatM > 1e-4 ? 1.0 / distToThroatM : 0;
              const radDirX = distToThroatM > 1e-4 ? dxHd * invR : firstSample.tx;
              const radDirZ = distToThroatM > 1e-4 ? dzHd * invR : firstSample.tz;
              const upstreamAlign =
                (wx - firstSample.x) * -firstSample.tx + (wz - firstSample.z) * -firstSample.tz;
              const coneW = smoothstep(-0.35, 0.25, upstreamAlign / Math.max(1.0, distToThroatM));
              const nearThroatBlend =
                1.0 - smoothstep(0, firstSample.halfWidthM * 1.4, distToThroatM);
              const dirMixX = radDirX * (1.0 - nearThroatBlend) + firstSample.tx * nearThroatBlend;
              const dirMixZ = radDirZ * (1.0 - nearThroatBlend) + firstSample.tz * nearThroatBlend;
              const dirLen = Math.hypot(dirMixX, dirMixZ) || 1;
              const radialFalloff =
                (1.0 - smoothstep(0, sinkReachM, distToThroatM)) /
                (1.0 +
                  Math.pow(distToThroatM / Math.max(4.0, firstSample.halfWidthM * 1.15), 1.35));
              const sinkWeight = clamp01(radialFalloff * (coneW + (1.0 - coneW) * nearThroatBlend));
              const sinkSpeed = firstSample.centerSpeedMps * sinkWeight;
              flowVx[idx] = (flowVx[idx] ?? 0) + (dirMixX / dirLen) * sinkSpeed;
              flowVz[idx] = (flowVz[idx] ?? 0) + (dirMixZ / dirLen) * sinkSpeed;
              presetWeights[idx * 4 + river.presetIndex] =
                (presetWeights[idx * 4 + river.presetIndex] ?? 0) + sinkWeight * 0.65;
              const funnelBedY =
                river.headLake.surfaceY -
                firstSample.depthM * (0.45 + 0.55 * nearThroatBlend) * sinkWeight;
              if (sinkWeight > 0.15) heights[idx] = Math.min(curH, funnelBedY);
            }
          }
        }

        if (river.confluence && lastSample) {
          const oceanPlumeFlowKeep = isOceanConfluence
            ? (1.0 - smootherstep(0.5, 10.5, oceanDepthM)) * 0.42
            : 1.0;
          const oceanPlumeOpticalKeep = isOceanConfluence
            ? (1.0 - smootherstep(0.2, 6.0, oceanDepthM)) * 0.35
            : 1.15;
          if (oceanPlumeFlowKeep > 1e-4) {
            const dxMth = wx - lastSample.x;
            const dzMth = wz - lastSample.z;
            const alongM = dxMth * lastSample.tx + dzMth * lastSample.tz;
            if (alongM > -lastSample.halfWidthM * 0.5 && alongM <= plumeLenM) {
              const signedPerpM = -dxMth * lastSample.tz + dzMth * lastSample.tx;
              const perpM = Math.abs(signedPerpM);
              const effAlong = Math.max(0, alongM);
              const sigmaM = isOceanConfluence
                ? lastSample.halfWidthM * (1.1 + 0.75 * (effAlong / mouthWidthM))
                : lastSample.halfWidthM * (0.62 + 0.34 * (effAlong / mouthWidthM));
              if (perpM <= sigmaM * 3.2) {
                const coreLenM = Math.max(4.0, mouthWidthM * 0.95);
                const axialDecay =
                  (1.0 / (1.0 + effAlong / coreLenM)) *
                  (1.0 - smoothstep(plumeLenM * 0.62, plumeLenM, effAlong));
                const gaussianLat = Math.exp(-(perpM * perpM) / (2.0 * sigmaM * sigmaM));
                const plumeW = clamp01(axialDecay * gaussianLat);
                if (plumeW > 1e-4) {
                  const fanAngle = clamp(
                    (signedPerpM / Math.max(1.0, sigmaM)) * (isOceanConfluence ? 0.24 : 0.16),
                    -0.42,
                    0.42,
                  );
                  const cA = Math.cos(fanAngle);
                  const sA = Math.sin(fanAngle);
                  const jetDirX = lastSample.tx * cA - lastSample.tz * sA;
                  const jetDirZ = lastSample.tx * sA + lastSample.tz * cA;
                  const plumeSpeed = lastSample.centerSpeedMps * plumeW * oceanPlumeFlowKeep;
                  flowVx[idx] = (flowVx[idx] ?? 0) + jetDirX * plumeSpeed;
                  flowVz[idx] = (flowVz[idx] ?? 0) + jetDirZ * plumeSpeed;
                  presetWeights[idx * 4 + river.presetIndex] =
                    (presetWeights[idx * 4 + river.presetIndex] ?? 0) +
                    plumeW * oceanPlumeOpticalKeep;
                  deltaFanMask[idx] = Math.max(deltaFanMask[idx] ?? 0, plumeW * oceanPlumeFlowKeep);
                  riverInfluenceMask[idx] = Math.max(
                    riverInfluenceMask[idx] ?? 0,
                    plumeW * 0.82 * oceanPlumeFlowKeep,
                  );
                }
              }
            }
          }
        }

        const inEstuaryZone =
          isOceanConfluence &&
          lastSample !== undefined &&
          (wx - lastSample.x) * (wx - lastSample.x) + (wz - lastSample.z) * (wz - lastSample.z) <=
            estuaryZoneRadiusSq;
        const effectiveBankSlopeRatio = river.body.bankSlopeRatio * RIVER_BANK_SLOPE_MARGIN;
        const quickReachM =
          river.maxHalfWidthM * (inEstuaryZone ? 2.4 : 1.55) +
          Math.min(
            MAX_RIVER_BANK_REACH_M,
            Math.max(
              river.body.bankBlendM,
              Math.max(0, baseH - (river.minWaterY + 0.16)) * effectiveBankSlopeRatio,
            ),
          ) +
          4.0;
        if (
          aabbDist(
            wx,
            wz,
            river.tightBounds.minX,
            river.tightBounds.minZ,
            river.tightBounds.maxX,
            river.tightBounds.maxZ,
          ) >
          quickReachM * quickReachM
        ) {
          continue;
        }

        if (
          !queryRiver(
            wx,
            wz,
            river.samples,
            river.chunks,
            baseH,
            river.body.bankBlendM,
            effectiveBankSlopeRatio,
            q,
          )
        ) {
          continue;
        }

        const nearOutletHead = river.headLake !== null && q.arcM <= outletFlareLenM;
        const remainingArcM = lastSample ? Math.max(0, lastSample.arcM - q.arcM) : Infinity;
        const nearConfluenceMouth =
          river.confluence !== null && lastSample !== undefined && remainingArcM <= inletFlareLenM;
        const outletFlareScale = nearOutletHead
          ? 1.0 + 0.45 * smootherstep(outletFlareLenM, 0, q.arcM)
          : 1.0;
        const inletFlareScale =
          nearConfluenceMouth && lastSample
            ? 1.0 + 0.48 * smootherstep(inletFlareLenM, 0, remainingArcM)
            : 1.0;
        const effHalfW = Math.max(0.25, q.halfWidthM * Math.max(outletFlareScale, inletFlareScale));

        const bankEdgeY = q.waterY + 0.16;
        const effectiveBankBlendM = Math.min(
          MAX_RIVER_BANK_REACH_M,
          Math.max(river.body.bankBlendM, Math.max(0, baseH - bankEdgeY) * effectiveBankSlopeRatio),
        );
        const estuaryFanReachM = inEstuaryZone ? effHalfW * 2.2 : 0;
        const bankReachM = Math.max(effHalfW + effectiveBankBlendM, estuaryFanReachM);

        if (q.distAbsM <= bankReachM) {
          const existingWaterY = waterSurfaceY[idx] ?? DRY_NO_WATER_SURFACE_Y;
          const inOceanBasin = (oceanVisited?.[idx] ?? 0) === 1;
          const insideExistingBasin = existingWaterY > DRY_NO_WATER_SURFACE_Y + 1.0 || inOceanBasin;

          const estuaryArcOpticalKeep = isOceanConfluence
            ? smootherstep(24.0, estuaryFadeLenM, remainingArcM)
            : 1.0;
          const estuaryArcFlowKeep = isOceanConfluence
            ? 0.12 + 0.88 * smootherstep(0.0, estuaryFadeLenM * 0.9, remainingArcM)
            : 1.0;
          const estuaryDepthOpticalKeep = isOceanConfluence
            ? 1.0 - smootherstep(0.2, 6.2, oceanDepthM)
            : 1.0;
          const estuaryDepthFlowKeep = isOceanConfluence
            ? 1.0 - smootherstep(0.6, 11.5, oceanDepthM)
            : 1.0;
          const estuaryOpticalW = estuaryArcOpticalKeep * estuaryDepthOpticalKeep;
          const estuaryFlowW = estuaryArcFlowKeep * estuaryDepthFlowKeep;

          if (q.distAbsM <= effHalfW) {
            const normLat = clamp(q.signedLatM / effHalfW, -1, 1);
            const radialNorm = clamp01(q.distAbsM / effHalfW);
            const axialExcessSq = Math.max(0, radialNorm * radialNorm - normLat * normLat);
            const endCapTaper =
              nearConfluenceMouth || nearOutletHead
                ? 1.0
                : Math.sqrt(Math.max(0, 1.0 - axialExcessSq));
            const u01 = (normLat + 1) * 0.5;
            const skewPow = Math.pow(2.0, clamp(q.curvature * 14.0, -0.45, 0.45));
            const skewedU = Math.pow(clamp01(u01), skewPow);
            const cosineProfile = Math.pow(Math.sin(Math.PI * skewedU) * endCapTaper, 1.35);
            const channelBedY = q.waterY - q.depthM * cosineProfile;
            heights[idx] = Math.min(curH, channelBedY);

            const basinWaterY = inOceanBasin
              ? Math.max(existingWaterY, recipe.ocean.seaLevelM)
              : existingWaterY;
            const effWaterY = insideExistingBasin ? Math.max(basinWaterY, q.waterY) : q.waterY;
            waterSurfaceY[idx] = effWaterY;

            const radialSoftEnv =
              isOceanConfluence && inOceanBasin
                ? Math.exp(-Math.pow(q.distAbsM / Math.max(1.0, effHalfW * 0.78), 2))
                : 1.0;
            const speed =
              q.centerSpeedMps * (0.35 + 0.65 * cosineProfile) * estuaryFlowW * radialSoftEnv;
            flowVx[idx] = (flowVx[idx] ?? 0) + q.tx * speed;
            flowVz[idx] = (flowVz[idx] ?? 0) + q.tz * speed;
            presetWeights[idx * 4 + river.presetIndex] =
              (presetWeights[idx * 4 + river.presetIndex] ?? 0) +
              (0.6 + 0.4 * cosineProfile) *
                estuaryOpticalW *
                (inOceanBasin ? radialSoftEnv * 0.55 : 1.0);
            if (isOceanConfluence && (inOceanBasin || remainingArcM < estuaryFadeLenM)) {
              const oceanDilutionW =
                (1.0 - estuaryOpticalW) * (0.85 + 2.4 * smoothstep(0.0, 5.5, oceanDepthM));
              presetWeights[idx * 4 + oceanPresetCh] =
                (presetWeights[idx * 4 + oceanPresetCh] ?? 0) + oceanDilutionW;
            }
            riverInfluenceMask[idx] = Math.max(
              riverInfluenceMask[idx] ?? 0,
              inOceanBasin ? estuaryFlowW * radialSoftEnv : 1.0,
            );
          } else {
            if (!insideExistingBasin && baseH > bankEdgeY) {
              const bankU = clamp01((q.distAbsM - effHalfW) / Math.max(0.5, effectiveBankBlendM));
              const bankFrac = evalBank(bankU);
              const benchReliefM =
                bankU < RIVER_FLOODPLAIN_BENCH_U
                  ? shoreNoise.noise2D(wx / 18.0, wz / 18.0) *
                    0.12 *
                    Math.sin(Math.PI * (bankU / RIVER_FLOODPLAIN_BENCH_U)) *
                    smoothstep(0.6, 3.0, baseH - bankEdgeY)
                  : 0;
              const gradedY = Math.min(
                baseH,
                bankEdgeY + (baseH - bankEdgeY) * bankFrac + benchReliefM,
              );
              heights[idx] = Math.min(curH, gradedY);
            }
            if (isOceanConfluence && inOceanBasin && q.distAbsM <= estuaryFanReachM) {
              const tailEnv =
                Math.exp(-Math.pow(q.distAbsM / Math.max(1.0, effHalfW * 0.78), 2)) *
                (1.0 - smoothstep(effHalfW * 1.35, estuaryFanReachM, q.distAbsM));
              const tailSpeed = q.centerSpeedMps * 0.35 * estuaryFlowW * tailEnv;
              flowVx[idx] = (flowVx[idx] ?? 0) + q.tx * tailSpeed;
              flowVz[idx] = (flowVz[idx] ?? 0) + q.tz * tailSpeed;
              presetWeights[idx * 4 + river.presetIndex] =
                (presetWeights[idx * 4 + river.presetIndex] ?? 0) +
                0.35 * estuaryOpticalW * tailEnv;
              deltaFanMask[idx] = Math.max(deltaFanMask[idx] ?? 0, estuaryFlowW * tailEnv);
            }
            const paintBankT = smootherstep(0, river.body.bankBlendM, q.distAbsM - effHalfW);
            riverInfluenceMask[idx] = Math.max(
              riverInfluenceMask[idx] ?? 0,
              (1.0 - paintBankT) * (inOceanBasin ? estuaryFlowW : 1.0),
            );
          }
        }
      }
    }
  }

  const alluvialFans: PreparedAlluvialFan[] = [];
  for (const river of preparedRivers) {
    const fan = prepareRiverAlluvialFan(river);
    if (!fan) continue;
    alluvialFans.push(fan);
    applyAlluvialFanToTerrain({
      fan,
      heights,
      postLakeHeights,
      waterSurfaceY,
      flowVx,
      flowVz,
      presetWeights,
      riverInfluenceMask,
      deltaFanMask,
      deltaFanZone,
      fanNoise: shoreNoise,
      domain,
    });
  }

  if (recipe.ocean.enabled) {
    const seaY = recipe.ocean.seaLevelM;
    const finalOceanVisited = floodBorderConnectedOcean(heights, seaY, sx, sz);
    for (let i = 0; i < count; i++) {
      if ((finalOceanVisited[i] ?? 0) === 0) continue;
      const curW = waterSurfaceY[i] ?? DRY_NO_WATER_SURFACE_Y;
      if (seaY > curW) {
        waterSurfaceY[i] = seaY;
      }
      if (curW <= seaY + 0.25) {
        const oceanDepthM = Math.max(0, seaY - (heights[i] ?? seaY));
        presetWeights[i * 4 + oceanPresetCh] =
          (presetWeights[i * 4 + oceanPresetCh] ?? 0) +
          1.0 +
          4.0 * smoothstep(0.5, 8.0, oceanDepthM);
      }
    }
  }

  for (const island of preparedIslands) {
    const cxIdx = clamp(Math.round((island.axis.centroidX - ox) / dxM), 0, sx - 1);
    const czIdx = clamp(Math.round((island.axis.centroidZ - oz) / dzM), 0, sz - 1);
    let refWaterY = waterSurfaceY[czIdx * sx + cxIdx] ?? DRY_NO_WATER_SURFACE_Y;
    if (refWaterY <= DRY_NO_WATER_SURFACE_Y + 1.0 && recipe.ocean.enabled) {
      refWaterY = recipe.ocean.seaLevelM;
    }
    if (refWaterY <= DRY_NO_WATER_SURFACE_Y + 1.0) continue;

    const xMin = Math.max(0, Math.floor((island.bounds.minX - ox) / dxM));
    const xMax = Math.min(sx - 1, Math.ceil((island.bounds.maxX - ox) / dxM));
    const zMin = Math.max(0, Math.floor((island.bounds.minZ - oz) / dzM));
    const zMax = Math.min(sz - 1, Math.ceil((island.bounds.maxZ - oz) / dzM));
    const falloffM = Math.max(0.5, island.body.shoreFalloffM);
    const projSpan = Math.max(1.0, island.axis.maxProjM - island.axis.minProjM);

    for (let z = zMin; z <= zMax; z++) {
      const wz = oz + dzM * z;
      const zC = z * sx;
      for (let x = xMin; x <= xMax; x++) {
        const wx = ox + dxM * x;
        const rawSignedD = signedDistanceToClosedPolygon(wx, wz, island.polygon);
        const indentM =
          (islandNoise.noise2D(wx / 14.0, wz / 14.0) * 0.65 +
            islandNoise.noise2D(wx / 6.2 + 9.4, wz / 6.2 - 5.1) * 0.35) *
          ISLAND_SHORE_INDENT_AMP_M *
          (1.0 - smoothstep(4.0, 14.0, Math.abs(rawSignedD)));
        const signedD = rawSignedD + indentM;
        if (signedD > falloffM) continue;

        const idx = zC + x;
        const curH = heights[idx] ?? 0;
        const projM =
          (wx - island.axis.centroidX) * island.axis.axisX +
          (wz - island.axis.centroidZ) * island.axis.axisZ;
        const upstreamFrac = clamp01((projM - island.axis.minProjM) / projSpan);
        const spitCrestScale = 0.36 + 0.78 * smoothstep(0.08, 0.85, upstreamFrac);
        const rockyRelief =
          islandNoise.noise2D(wx / 11.0 - 14.2, wz / 11.0 + 7.6) * 0.24 * upstreamFrac;

        let islandY: number;
        if (signedD <= 0) {
          const domeT = smoothstep(0, Math.max(2.6, island.axis.approxRadiusM * 0.65), -signedD);
          islandY =
            refWaterY +
            0.14 +
            (island.body.crestAboveWaterM * spitCrestScale + rockyRelief) * domeT;
        } else {
          const shoreT = 1.0 - smootherstep(0, falloffM, signedD);
          const submergedBaseY = Math.min(curH, refWaterY - 2.2);
          islandY = submergedBaseY + (refWaterY + 0.14 - submergedBaseY) * shoreT;
        }
        if (islandY > curH) heights[idx] = islandY;
      }
    }
  }

  const finalized = finalizeDilatedWaterAndSedimentFields({
    heights,
    waterSurfaceY,
    flowVx,
    flowVz,
    presetWeights,
    riverInfluenceMask,
    lakeInfluenceMask,
    deltaFanMask,
    deltaFanZone,
    ocean: recipe.ocean,
    domain,
  });
  return { ...finalized, alluvialFans };
}

export function traceSpringRiverValley(options: TraceSpringRiverOptions): RiverWaterBody {
  const {
    startXzM,
    heights513,
    domain,
    ocean,
    waterBodies,
    flowAccumulation513,
    stepM = 4.0,
    maxLengthM = 1200.0,
    id = 'spring_valley_river',
    name = '泉眼顺谷溪流',
  } = options;

  const lakes: Array<{ polygon: Array<[number, number]>; bounds: BoundingBox2D }> = [];
  for (const body of waterBodies) {
    if (body.kind !== 'Lake' || !body.enabled) continue;
    const polygon = sampleClosedCatmullRom(body.pointsXzM, 3.0);
    lakes.push({ polygon, bounds: computePolygonBounds(polygon, 6.0) });
  }

  const minX = domain.originX + 16.0;
  const maxX = domain.originX + domain.extentX - 16.0;
  const minZ = domain.originZ + 16.0;
  const maxZ = domain.originZ + domain.extentZ - 16.0;
  const gradProbeM = Math.max(2.0, domain.extentX / Math.max(1, domain.samplesX - 1));

  let cx = clamp(startXzM[0], minX, maxX);
  let cz = clamp(startXzM[1], minZ, maxZ);
  const path: Array<[number, number]> = [[cx, cz]];

  let dirX = 0;
  let dirZ = 0;
  let stalledSteps = 0;
  const maxSteps = Math.max(8, Math.floor(maxLengthM / Math.max(1.0, stepM)));

  for (let step = 0; step < maxSteps; step++) {
    const hCenter = bilinearSampleGrid(heights513, domain, cx, cz);
    const hE = bilinearSampleGrid(heights513, domain, cx + gradProbeM, cz);
    const hW = bilinearSampleGrid(heights513, domain, cx - gradProbeM, cz);
    const hS = bilinearSampleGrid(heights513, domain, cx, cz + gradProbeM);
    const hN = bilinearSampleGrid(heights513, domain, cx, cz - gradProbeM);

    let gx = -(hE - hW) / (2 * gradProbeM);
    let gz = -(hS - hN) / (2 * gradProbeM);

    if (flowAccumulation513) {
      const fE = bilinearSampleGrid(flowAccumulation513, domain, cx + gradProbeM, cz);
      const fW = bilinearSampleGrid(flowAccumulation513, domain, cx - gradProbeM, cz);
      const fS = bilinearSampleGrid(flowAccumulation513, domain, cx, cz + gradProbeM);
      const fN = bilinearSampleGrid(flowAccumulation513, domain, cx, cz - gradProbeM);
      const fx = (fE - fW) / (2 * gradProbeM);
      const fz = (fS - fN) / (2 * gradProbeM);
      const fLen = Math.hypot(fx, fz);
      if (fLen > 1e-4) {
        gx += (fx / fLen) * 0.22;
        gz += (fz / fLen) * 0.22;
      }
    }

    const gLen = Math.hypot(gx, gz);
    if (gLen > 1e-5) {
      const ndx = gx / gLen;
      const ndz = gz / gLen;
      if (step === 0) {
        dirX = ndx;
        dirZ = ndz;
      } else {
        const blendX = dirX * 0.62 + ndx * 0.38;
        const blendZ = dirZ * 0.62 + ndz * 0.38;
        const bLen = Math.hypot(blendX, blendZ);
        if (bLen > 1e-5) {
          dirX = blendX / bLen;
          dirZ = blendZ / bLen;
        }
      }
    } else if (step === 0) {
      dirX = 0;
      dirZ = -1;
    }

    const nx = cx + dirX * stepM;
    const nz = cz + dirZ * stepM;
    if (nx <= minX || nx >= maxX || nz <= minZ || nz >= maxZ) {
      path.push([clamp(nx, minX, maxX), clamp(nz, minZ, maxZ)]);
      break;
    }

    const nextH = bilinearSampleGrid(heights513, domain, nx, nz);
    cx = nx;
    cz = nz;
    path.push([cx, cz]);

    if (nextH >= hCenter - 0.015) {
      stalledSteps++;
      if (stalledSteps >= 5) break;
    } else {
      stalledSteps = 0;
    }

    let hitLake = false;
    for (const lake of lakes) {
      if (
        cx >= lake.bounds.minX &&
        cx <= lake.bounds.maxX &&
        cz >= lake.bounds.minZ &&
        cz <= lake.bounds.maxZ &&
        signedDistanceToClosedPolygon(cx, cz, lake.polygon) <= -4.0
      ) {
        hitLake = true;
        break;
      }
    }
    if (hitLake) break;

    if (ocean.enabled && nextH <= ocean.seaLevelM - 1.5) break;
  }

  let simplified = path;
  if (path.length > 8) {
    let lo = 0.5;
    let hi = 120.0;
    for (let iter = 0; iter < 16; iter++) {
      const mid = 0.5 * (lo + hi);
      const cand = ramerDouglasPeucker(path, mid);
      if (cand.length > 8) {
        lo = mid;
      } else if (cand.length < 5) {
        hi = mid;
      } else {
        simplified = cand;
        break;
      }
      simplified = cand;
    }
  }
  if (simplified.length < 2) {
    simplified = [
      [startXzM[0], startXzM[1]],
      [startXzM[0] + 24.0, startXzM[1] - 24.0],
    ];
  }

  const denom = Math.max(1, simplified.length - 1);
  const nodes: RiverNode[] = simplified.map((pt, index) => {
    const t = index / denom;
    return {
      xzM: [Number(pt[0].toFixed(2)), Number(pt[1].toFixed(2))],
      halfWidthM: Number((2.8 + t * 5.2).toFixed(2)),
      depthM: Number((0.55 + t * 0.95).toFixed(2)),
      elevationOffsetM: 0.0,
    };
  });

  return {
    kind: 'River',
    id,
    name,
    enabled: true,
    nodes,
    minHydraulicSlope: 0.0025,
    incisionDepthM: 0.85,
    bankBlendM: 24.0,
    bankSlopeRatio: DEFAULT_RIVER_BANK_SLOPE_RATIO,
    alluvialFanScale: 1.0,
    flowSpeedScale: 1.0,
    opticalPreset: 'MountainStream',
    opticalOverride: null,
  };
}
