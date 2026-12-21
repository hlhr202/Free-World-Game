import type {
  IslandWaterBody,
  LakeShelfProfile,
  LakeWaterBody,
  OceanConfig,
  RiverWaterBody,
} from '@free-world/shared';
import {
  bilinearSampleGrid,
  computePolygonBounds,
  pointToAabbDistSq,
  sampleClosedCatmullRom,
  signedDistanceToClosedPolygon,
  waterPresetIdToChannel,
  type BoundingBox2D,
  type PolygonPrincipalAxis,
  type RiverSamplePoint,
  type RiverSegmentChunk,
} from './terrain-hydrology-geometry';
import {
  clamp,
  clamp01,
  smoothstep,
  type OpenSimplex2,
  type TerrainDomainBounds,
} from './terrain-noise';

export const MANNING_ROUGHNESS = 0.038;
export const MAX_HYDRAULIC_SLOPE = 0.85;
export const CANYON_SLOPE_RATIO = 1.45;
export const LAKE_AUTO_RIM_FREEBOARD_M = 0.28;
export const LAKE_MANUAL_RIM_FREEBOARD_M = 0.22;
export const LAKE_SHORE_BEVEL_FLOOR_OFFSET_M = 0.18;
export const LAKE_SHORE_INDENT_AMP_M = 3.8;
export const ISLAND_SHORE_INDENT_AMP_M = 1.65;

export interface ConfluenceTarget {
  kind: 'Lake' | 'Ocean';
  id: string;
  name: string;
  surfaceElevationM: number;
}

export interface PreparedLake {
  body: LakeWaterBody;
  polygon: Array<[number, number]>;
  tightBounds: BoundingBox2D;
  bounds: BoundingBox2D;
  surfaceY: number;
  presetIndex: number;
  interiorMask: Uint8Array;
  interiorSignedD: Float32Array;
  maskMinX: number;
  maskMinZ: number;
  maskWidth: number;
  maskHeight: number;
}

export interface PreparedIsland {
  body: IslandWaterBody;
  polygon: Array<[number, number]>;
  bounds: BoundingBox2D;
  axis: PolygonPrincipalAxis;
}

export interface PreparedRiver {
  body: RiverWaterBody;
  samples: RiverSamplePoint[];
  chunks: RiverSegmentChunk[];
  tightBounds: BoundingBox2D;
  bounds: BoundingBox2D;
  maxHalfWidthM: number;
  minWaterY: number;
  maxWaterY: number;
  presetIndex: number;
  headLake: PreparedLake | null;
  confluence: ConfluenceTarget | null;
}

export function sampleShoreIndentationM(
  noise: OpenSimplex2,
  wx: number,
  wz: number,
  ampM: number,
  signedD: number,
  junctionPoints: readonly (readonly [number, number])[],
): number {
  const bandFade = 1.0 - smoothstep(9.0, 28.0, Math.abs(signedD));
  if (bandFade <= 1e-4) return 0;
  let junctionKeep = 1.0;
  for (const pt of junctionPoints) {
    const d = Math.hypot(wx - pt[0], wz - pt[1]);
    if (d < 24.0) {
      junctionKeep = Math.min(junctionKeep, smoothstep(8.0, 24.0, d));
    }
  }
  if (junctionKeep <= 1e-4) return 0;
  const fbm =
    noise.noise2D(wx / 26.0, wz / 26.0) * 0.56 +
    noise.noise2D(wx / 11.5 + 17.3, wz / 11.5 - 9.1) * 0.3 +
    noise.noise2D(wx / 5.2 - 31.7, wz / 5.2 + 23.4) * 0.14;
  return fbm * ampM * bandFade * junctionKeep;
}

export function resolveLakeSurfaceElevationFromRim(
  lake: LakeWaterBody,
  polygon: readonly (readonly [number, number])[],
  heights: Float32Array,
  domain: TerrainDomainBounds,
): number {
  let minRimH = Infinity;
  for (const pt of polygon) {
    const h = bilinearSampleGrid(heights, domain, pt[0], pt[1]);
    if (h < minRimH) minRimH = h;
  }
  if (!Number.isFinite(minRimH)) return lake.surfaceElevationM;
  if (lake.elevationMode === 'AutoBasinFit') {
    return minRimH - LAKE_AUTO_RIM_FREEBOARD_M;
  }
  return Math.min(lake.surfaceElevationM, minRimH - LAKE_MANUAL_RIM_FREEBOARD_M);
}

export function evaluateLakeShelfDepthFraction(
  inwardDistM: number,
  shelfWidthM: number,
  profile: LakeShelfProfile,
): number {
  const shelf = Math.max(1.5, shelfWidthM);
  if (profile === 'AlpineTarn') {
    const u = clamp01(inwardDistM / (shelf * 0.6));
    return Math.pow(smoothstep(0, 1, u), 0.72);
  }
  if (profile === 'TerracedFord') {
    const shallowBench = smoothstep(0, shelf * 0.45, inwardDistM);
    const centralDrop = smoothstep(shelf * 0.85, shelf * 2.0, inwardDistM);
    return 0.22 * shallowBench + 0.78 * centralDrop;
  }
  const gentleBeach = smoothstep(0, shelf, inwardDistM);
  const deepBasin = smoothstep(shelf * 0.65, shelf * 2.4, inwardDistM);
  return 0.28 * gentleBeach + 0.72 * deepBasin;
}

export function prepareContainedLake(params: {
  body: LakeWaterBody;
  preHydrologyHeights: Float32Array;
  domain: TerrainDomainBounds;
  domainMaxH: number;
  shoreNoise: OpenSimplex2;
  riverJunctionEndpoints: readonly (readonly [number, number])[];
}): PreparedLake | null {
  const { body, preHydrologyHeights, domain, domainMaxH, shoreNoise, riverJunctionEndpoints } =
    params;
  const { originX: ox, originZ: oz, extentX: ex, extentZ: ez, samplesX: sx, samplesZ: sz } = domain;
  const dxM = ex / (sx - 1);
  const dzM = ez / (sz - 1);

  const polygon = sampleClosedCatmullRom(body.pointsXzM, 4.2);
  const tightBounds = computePolygonBounds(polygon, 0);
  const maskBounds = computePolygonBounds(polygon, LAKE_SHORE_INDENT_AMP_M + 8.0);
  const maskMinX = Math.max(0, Math.floor((maskBounds.minX - ox) / dxM));
  const maskMaxX = Math.min(sx - 1, Math.ceil((maskBounds.maxX - ox) / dxM));
  const maskMinZ = Math.max(0, Math.floor((maskBounds.minZ - oz) / dzM));
  const maskMaxZ = Math.min(sz - 1, Math.ceil((maskBounds.maxZ - oz) / dzM));
  const maskWidth = Math.max(1, maskMaxX - maskMinX + 1);
  const maskHeight = Math.max(1, maskMaxZ - maskMinZ + 1);
  const interiorMask = new Uint8Array(maskWidth * maskHeight);
  const interiorSignedD = new Float32Array(maskWidth * maskHeight);

  let interiorCellCount = 0;
  for (let lz = 0; lz < maskHeight; lz++) {
    const gz = maskMinZ + lz;
    const wz = oz + dzM * gz;
    for (let lx = 0; lx < maskWidth; lx++) {
      const gx = maskMinX + lx;
      const wx = ox + dxM * gx;
      const rawD = signedDistanceToClosedPolygon(wx, wz, polygon);
      const indentM = sampleShoreIndentationM(
        shoreNoise,
        wx,
        wz,
        LAKE_SHORE_INDENT_AMP_M,
        rawD,
        riverJunctionEndpoints,
      );
      const signedD = rawD + indentM;
      interiorSignedD[lz * maskWidth + lx] = signedD;
      if (signedD < 0) {
        interiorMask[lz * maskWidth + lx] = 1;
        interiorCellCount++;
      }
    }
  }
  if (interiorCellCount === 0) return null;

  let minGridRimH = Infinity;
  for (let lz = 0; lz < maskHeight; lz++) {
    const gz = maskMinZ + lz;
    for (let lx = 0; lx < maskWidth; lx++) {
      if ((interiorMask[lz * maskWidth + lx] ?? 0) === 1) continue;
      let touchesInterior = false;
      for (let dzOff = -1; dzOff <= 1 && !touchesInterior; dzOff++) {
        const nlz = lz + dzOff;
        if (nlz < 0 || nlz >= maskHeight) continue;
        for (let dxOff = -1; dxOff <= 1; dxOff++) {
          const nlx = lx + dxOff;
          if (nlx < 0 || nlx >= maskWidth) continue;
          if ((interiorMask[nlz * maskWidth + nlx] ?? 0) === 1) {
            touchesInterior = true;
            break;
          }
        }
      }
      if (!touchesInterior) continue;
      const gx = maskMinX + lx;
      const rimH = preHydrologyHeights[gz * sx + gx] ?? 0;
      if (rimH < minGridRimH) minGridRimH = rimH;
    }
  }

  const fallbackY = resolveLakeSurfaceElevationFromRim(body, polygon, preHydrologyHeights, domain);
  const surfaceY = Number.isFinite(minGridRimH)
    ? body.elevationMode === 'AutoBasinFit'
      ? minGridRimH - LAKE_AUTO_RIM_FREEBOARD_M
      : Math.min(body.surfaceElevationM, minGridRimH - LAKE_MANUAL_RIM_FREEBOARD_M)
    : fallbackY;

  const bevelSlopeRatio = clamp(body.embankmentSlopeRatio, 1.1, 3.2);
  const maxPad =
    Math.max(body.shelfWidthM, 28.0) +
    Math.max(
      40.0,
      Math.max(0, domainMaxH - surfaceY) * Math.max(CANYON_SLOPE_RATIO, bevelSlopeRatio) + 12.0,
    );
  return {
    body,
    polygon,
    tightBounds,
    bounds: computePolygonBounds(polygon, maxPad),
    surfaceY,
    presetIndex: waterPresetIdToChannel(body.opticalPreset),
    interiorMask,
    interiorSignedD,
    maskMinX,
    maskMinZ,
    maskWidth,
    maskHeight,
  };
}

export function solveRiverHydraulicProfile(
  river: RiverWaterBody,
  samples: RiverSamplePoint[],
  preparedLakes: readonly PreparedLake[],
  ocean: OceanConfig,
  heights: Float32Array,
  domain: TerrainDomainBounds,
): { headLake: PreparedLake | null; confluence: ConfluenceTarget | null } {
  const count = samples.length;
  if (count === 0) return { headLake: null, confluence: null };

  const first = samples[0];
  const last = samples[count - 1];
  if (!first || !last) return { headLake: null, confluence: null };

  let headLake: PreparedLake | null = null;
  for (const lake of preparedLakes) {
    if (
      first.x >= lake.bounds.minX &&
      first.x <= lake.bounds.maxX &&
      first.z >= lake.bounds.minZ &&
      first.z <= lake.bounds.maxZ &&
      signedDistanceToClosedPolygon(first.x, first.z, lake.polygon) <= 8.0
    ) {
      headLake = lake;
      break;
    }
  }

  let confluence: ConfluenceTarget | null = null;
  let confluenceLake: PreparedLake | null = null;
  for (const lake of preparedLakes) {
    if (headLake && lake.body.id === headLake.body.id) continue;
    if (
      last.x >= lake.bounds.minX &&
      last.x <= lake.bounds.maxX &&
      last.z >= lake.bounds.minZ &&
      last.z <= lake.bounds.maxZ &&
      signedDistanceToClosedPolygon(last.x, last.z, lake.polygon) <= 8.0
    ) {
      confluenceLake = lake;
      confluence = {
        kind: 'Lake',
        id: lake.body.id,
        name: lake.body.name,
        surfaceElevationM: lake.surfaceY,
      };
      break;
    }
  }
  if (!confluence && ocean.enabled) {
    const endGroundY = bilinearSampleGrid(heights, domain, last.x, last.z);
    if (endGroundY <= ocean.seaLevelM + 2.5) {
      confluence = {
        kind: 'Ocean',
        id: 'ocean',
        name: '环岛海洋',
        surfaceElevationM: ocean.seaLevelM,
      };
    }
  }

  const insideHead = new Uint8Array(count);
  const insideConf = new Uint8Array(count);
  const upperBoundY = new Float32Array(count);
  const minIncision = Math.max(0.28, river.incisionDepthM * 0.48);

  for (let i = 0; i < count; i++) {
    const s = samples[i];
    if (!s) continue;
    const hC = bilinearSampleGrid(heights, domain, s.x, s.z);
    const rx = -s.tz;
    const rz = s.tx;
    const bankProbeM = Math.max(2.0, s.halfWidthM * 0.92);
    const hL = bilinearSampleGrid(heights, domain, s.x + rx * bankProbeM, s.z + rz * bankProbeM);
    const hR = bilinearSampleGrid(heights, domain, s.x - rx * bankProbeM, s.z - rz * bankProbeM);
    const localBankSill = Math.min(hC, hL, hR);

    if (headLake && signedDistanceToClosedPolygon(s.x, s.z, headLake.polygon) <= 2.5) {
      insideHead[i] = 1;
    }
    if (confluenceLake && signedDistanceToClosedPolygon(s.x, s.z, confluenceLake.polygon) <= 2.5) {
      insideConf[i] = 1;
    } else if (confluence?.kind === 'Ocean' && hC <= ocean.seaLevelM + 0.35) {
      insideConf[i] = 1;
    }

    if ((insideHead[i] ?? 0) === 1 && headLake) {
      upperBoundY[i] = headLake.surfaceY;
    } else if ((insideConf[i] ?? 0) === 1 && confluence) {
      upperBoundY[i] = confluence.surfaceElevationM;
    } else {
      const targetNatural =
        Math.min(hC - river.incisionDepthM, localBankSill - minIncision) + s.elevationOffsetM;
      upperBoundY[i] = Math.min(targetNatural, localBankSill - 0.24);
    }
  }

  const smoothedUpperY = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    let cnt = 0;
    const wStart = Math.max(0, i - 3);
    const wEnd = Math.min(count - 1, i + 3);
    for (let j = wStart; j <= wEnd; j++) {
      sum += upperBoundY[j] ?? 0;
      cnt++;
    }
    const avg = cnt > 0 ? sum / cnt : (upperBoundY[i] ?? 0);
    smoothedUpperY[i] = Math.min(upperBoundY[i] ?? avg, avg);
  }

  first.waterY = headLake ? headLake.surfaceY : (smoothedUpperY[0] ?? 0);
  for (let i = 1; i < count; i++) {
    const prev = samples[i - 1];
    const cur = samples[i];
    if (!prev || !cur) continue;
    if ((insideHead[i] ?? 0) === 1 && headLake) {
      cur.waterY = headLake.surfaceY;
      continue;
    }
    const ds = Math.max(0.01, cur.arcM - prev.arcM);
    const outletSlopeScale = headLake ? smoothstep(0, 18.0, cur.arcM) : 1.0;
    const monotonicCapY = prev.waterY - river.minHydraulicSlope * outletSlopeScale * ds;
    const maxDropFloorY = prev.waterY - MAX_HYDRAULIC_SLOPE * ds;
    const boundY = smoothedUpperY[i] ?? monotonicCapY;
    const clampedTarget = Math.min(monotonicCapY, boundY);
    cur.waterY = Math.min(upperBoundY[i] ?? clampedTarget, Math.max(maxDropFloorY, clampedTarget));
  }

  if (confluence) {
    const targetY = confluence.surfaceElevationM;
    const totalArcM = last.arcM;
    const backwaterLenM = Math.min(92.0, Math.max(30.0, totalArcM * 0.26));
    let bwStartIdx = count - 1;
    for (let i = 0; i < count; i++) {
      const s = samples[i];
      if (s && totalArcM - s.arcM <= backwaterLenM) {
        bwStartIdx = i;
        break;
      }
    }
    const bwStartSample = samples[bwStartIdx];
    const bwStartY = bwStartSample ? bwStartSample.waterY : first.waterY;
    const bwSpanM = Math.max(1.0, totalArcM - (bwStartSample?.arcM ?? 0));

    if (bwStartY > targetY) {
      for (let i = bwStartIdx; i < count; i++) {
        const s = samples[i];
        if (!s) continue;
        const u = clamp01((totalArcM - s.arcM) / bwSpanM);
        const tangentialY = targetY + (bwStartY - targetY) * Math.pow(u, 1.75);
        s.waterY = Math.min(s.waterY, tangentialY);
      }
    }

    for (let i = 1; i < count; i++) {
      const prev = samples[i - 1];
      const cur = samples[i];
      if (!prev || !cur) continue;
      if (cur.waterY > prev.waterY) cur.waterY = prev.waterY;
      const canHoldTarget =
        (insideConf[i] ?? 0) === 1 || targetY <= (upperBoundY[i] ?? -Infinity) + 0.05;
      if (canHoldTarget && cur.waterY < targetY) {
        cur.waterY = targetY;
      }
    }
    if ((insideConf[count - 1] ?? 0) === 1 || targetY <= (upperBoundY[count - 1] ?? -Infinity)) {
      last.waterY = targetY;
    }
  }

  for (let i = 0; i < count; i++) {
    const prev = samples[Math.max(0, i - 2)];
    const cur = samples[i];
    const next = samples[Math.min(count - 1, i + 2)];
    if (!prev || !cur || !next) continue;
    const ds = Math.max(0.5, next.arcM - prev.arcM);
    const localSlope = Math.max(river.minHydraulicSlope, (prev.waterY - next.waterY) / ds);
    cur.hydraulicSlope = localSlope;
    const widthM = cur.halfWidthM * 2.0;
    const hydraulicRadius = (widthM * cur.depthM) / Math.max(0.25, widthM + 2.0 * cur.depthM);
    const manningRaw =
      (1.0 / MANNING_ROUGHNESS) *
      Math.pow(hydraulicRadius, 2 / 3) *
      Math.sqrt(localSlope) *
      0.42 *
      river.flowSpeedScale;
    cur.centerSpeedMps = clamp(manningRaw, 0.34 * river.flowSpeedScale, 4.2 * river.flowSpeedScale);
  }

  if (confluence && count >= 4) {
    const upstreamRef = samples[Math.max(0, count - 8)];
    if (upstreamRef) {
      const mouthMinSpeed = Math.max(last.centerSpeedMps, upstreamRef.centerSpeedMps * 0.78);
      for (let i = Math.max(0, count - 8); i < count; i++) {
        const s = samples[i];
        if (s && s.centerSpeedMps < mouthMinSpeed) s.centerSpeedMps = mouthMinSpeed;
      }
    }
  }
  if (headLake && count >= 4) {
    const downstreamRef = samples[Math.min(count - 1, 6)];
    if (downstreamRef) {
      const throatSpeed = Math.max(first.centerSpeedMps, downstreamRef.centerSpeedMps * 0.85);
      for (let i = 0; i < Math.min(count, 6); i++) {
        const s = samples[i];
        if (s && s.centerSpeedMps < throatSpeed) s.centerSpeedMps = throatSpeed;
      }
    }
  }

  return { headLake, confluence };
}

export function computeRiverRowXSpans(params: {
  river: PreparedRiver;
  postLakeHeights: Float32Array;
  domain: TerrainDomainBounds;
  isOceanConfluence: boolean;
  estuaryZoneRadiusSq: number;
  sinkReachM: number;
  plumeLenM: number;
  mouthWidthM: number;
  rowMinX: Int32Array;
  rowMaxX: Int32Array;
}): void {
  const {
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
  } = params;
  const { originX: ox, originZ: oz, extentX: ex, extentZ: ez, samplesX: sx, samplesZ: sz } = domain;
  const dxM = ex / (sx - 1);
  const dzM = ez / (sz - 1);
  const firstSample = river.samples[0];
  const lastSample = river.samples[river.samples.length - 1];

  rowMinX.fill(sx);
  rowMaxX.fill(-1);
  const expandBox = (bMinX: number, bMinZ: number, bMaxX: number, bMaxZ: number): void => {
    const gx0 = Math.max(0, Math.floor((bMinX - ox) / dxM));
    const gx1 = Math.min(sx - 1, Math.ceil((bMaxX - ox) / dxM));
    const gz0 = Math.max(0, Math.floor((bMinZ - oz) / dzM));
    const gz1 = Math.min(sz - 1, Math.ceil((bMaxZ - oz) / dzM));
    for (let gz = gz0; gz <= gz1; gz++) {
      if (gx0 < (rowMinX[gz] ?? sx)) rowMinX[gz] = gx0;
      if (gx1 > (rowMaxX[gz] ?? -1)) rowMaxX[gz] = gx1;
    }
  };

  for (const chunk of river.chunks) {
    const cx0 = Math.max(0, Math.floor((chunk.minX - 64.0 - ox) / dxM));
    const cx1 = Math.min(sx - 1, Math.ceil((chunk.maxX + 64.0 - ox) / dxM));
    const cz0 = Math.max(0, Math.floor((chunk.minZ - 64.0 - oz) / dzM));
    const cz1 = Math.min(sz - 1, Math.ceil((chunk.maxZ + 64.0 - oz) / dzM));
    let localMaxH = chunk.maxWaterY;
    for (let gz = cz0; gz <= cz1; gz += 4) {
      const zOff = gz * sx;
      for (let gx = cx0; gx <= cx1; gx += 4) {
        const h = postLakeHeights[zOff + gx] ?? chunk.maxWaterY;
        if (h > localMaxH) localMaxH = h;
      }
    }
    const chunkBankPad = Math.max(
      river.body.bankBlendM,
      Math.max(0, localMaxH - chunk.minWaterY) * CANYON_SLOPE_RATIO + 10.0,
    );
    const nearEstuaryChunk =
      isOceanConfluence &&
      lastSample !== undefined &&
      pointToAabbDistSq(
        lastSample.x,
        lastSample.z,
        chunk.minX,
        chunk.minZ,
        chunk.maxX,
        chunk.maxZ,
      ) <= estuaryZoneRadiusSq;
    const chunkPad =
      chunk.maxHalfWidthM * (nearEstuaryChunk ? 2.4 : 1.55) + Math.min(180.0, chunkBankPad) + 4.0;
    expandBox(
      chunk.minX - chunkPad,
      chunk.minZ - chunkPad,
      chunk.maxX + chunkPad,
      chunk.maxZ + chunkPad,
    );
  }
  if (river.headLake && firstSample) {
    expandBox(
      firstSample.x - sinkReachM,
      firstSample.z - sinkReachM,
      firstSample.x + sinkReachM,
      firstSample.z + sinkReachM,
    );
  }
  if (river.confluence && lastSample) {
    const pPad = plumeLenM + mouthWidthM * 2.5;
    expandBox(lastSample.x - pPad, lastSample.z - pPad, lastSample.x + pPad, lastSample.z + pPad);
  }
}

export function expandBorderConnectedOcean(
  oceanVisited: Uint8Array,
  heights: Float32Array,
  seaY: number,
  sx: number,
  sz: number,
): void {
  const count = sx * sz;
  const expandQueue = new Int32Array(count);
  let qHead = 0;
  let qTail = 0;
  const tryExpand = (cellIdx: number): void => {
    if ((oceanVisited[cellIdx] ?? 0) === 1) return;
    if ((heights[cellIdx] ?? 0) > seaY) return;
    oceanVisited[cellIdx] = 1;
    expandQueue[qTail++] = cellIdx;
  };
  for (let z = 0; z < sz; z++) {
    const zC = z * sx;
    for (let x = 0; x < sx; x++) {
      const idx = zC + x;
      if ((oceanVisited[idx] ?? 0) === 1 || (heights[idx] ?? 0) > seaY) continue;
      const bordersOcean =
        (x > 0 && (oceanVisited[idx - 1] ?? 0) === 1) ||
        (x + 1 < sx && (oceanVisited[idx + 1] ?? 0) === 1) ||
        (z > 0 && (oceanVisited[idx - sx] ?? 0) === 1) ||
        (z + 1 < sz && (oceanVisited[idx + sx] ?? 0) === 1);
      if (bordersOcean) tryExpand(idx);
    }
  }
  while (qHead < qTail) {
    const curIdx = expandQueue[qHead++] ?? 0;
    const cx = curIdx % sx;
    const cz = (curIdx - cx) / sx;
    if (cx > 0) tryExpand(curIdx - 1);
    if (cx + 1 < sx) tryExpand(curIdx + 1);
    if (cz > 0) tryExpand(curIdx - sx);
    if (cz + 1 < sz) tryExpand(curIdx + sx);
  }
}
