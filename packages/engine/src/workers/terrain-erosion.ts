import type {
  TerrainConstraint,
  TerrainConstraintNode,
  TerrainOperator,
  TerrainRecipe,
} from '@free-world/shared';
import {
  catmullRomCentripetalPoint,
  computeExactEuclideanDistanceGrid,
  sampleClosedCatmullRom,
} from './terrain-hydrology-geometry';
import { OpenSimplex2, deriveNodeSeed, type TerrainDomainBounds } from './terrain-noise';

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (e0: number, e1: number, v: number): number => {
  const t = e0 === e1 ? (v < e0 ? 0 : 1) : clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const smootherstep = (e0: number, e1: number, v: number): number => {
  const t = e0 === e1 ? (v < e0 ? 0 : 1) : clamp01((v - e0) / (e1 - e0));
  return t * t * t * (t * (t * 6 - 15) + 10);
};
const aabbDistSq = (
  px: number,
  pz: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
): number => {
  const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
  const dz = pz < minZ ? minZ - pz : pz > maxZ ? pz - maxZ : 0;
  return dx * dx + dz * dz;
};

type ErosionConfig = Extract<TerrainOperator, { kind: 'DeterministicErosion' }>['config'];
type RidgeBandConfig = Extract<
  TerrainOperator,
  { kind: 'MaskedRidges' }
>['config']['bands'][number];

export interface GradientNoise2D {
  noise2D(x: number, y: number): number;
  noise2DGrad(x: number, y: number): [number, number, number];
  noise2DGradOut(x: number, y: number, out: Float64Array): void;
}

const MAX_REPOSE_DROP = 2.95;
const MAX_REPOSE_DROP_DIAG = MAX_REPOSE_DROP / Math.SQRT1_2;
const FOOTHILL_CONCAVE_EXPONENT = 1.32;
const MASSIF_CONCAVE_EXPONENT = 1.68;
const SUMMIT_CONCAVE_EXPONENT = 2.35;
const SKYLINE_COL_BASE_RATIO = 0.39;
const MIN_PYRAMIDAL_FACET_WAVELENGTH_M = 126.0;
const TALUS_CREST_PROTECTION = 0.2;
const TALUS_FLANK_RELAXATION = 0.78;
const MAX_THERMAL_STEP_M = 0.45;
const QUINN_MFD_DIAG_WEIGHT = Math.pow(Math.SQRT1_2, 1.25);
const MAX_FLUVIAL_INCISION_STEP_M = -0.28;
const MAX_CONSTRAINT_GRADE_WIDTH_M = 110.0;
const GRAD_SCRATCH = new Float64Array(3);
const LOG1P_LUT_SCALE = 100;
const LOG1P_LUT_MAX_X = 40;
const LOG1P_LUT_SIZE = LOG1P_LUT_MAX_X * LOG1P_LUT_SCALE + 1;
const LOG1P_LUT = new Float32Array(LOG1P_LUT_SIZE);
for (let i = 0; i < LOG1P_LUT_SIZE; i++) {
  LOG1P_LUT[i] = Math.log(1 + i / LOG1P_LUT_SCALE);
}

const POW_LUT_SIZE = 1025;
const POW_LUT_MAX = POW_LUT_SIZE - 1;
const FOOTHILL_POW_LUT = new Float32Array(POW_LUT_SIZE);
const MASSIF_POW_LUT = new Float32Array(POW_LUT_SIZE);
const SUMMIT_POW_LUT = new Float32Array(POW_LUT_SIZE);
const CIRQUE_POW_LUT = new Float32Array(POW_LUT_SIZE);
const CIRQUE_HOLLOW_POW_LUT = new Float32Array(POW_LUT_SIZE);
for (let i = 0; i < POW_LUT_SIZE; i++) {
  const x = i / POW_LUT_MAX;
  FOOTHILL_POW_LUT[i] = Math.pow(x, FOOTHILL_CONCAVE_EXPONENT);
  MASSIF_POW_LUT[i] = Math.pow(x, MASSIF_CONCAVE_EXPONENT);
  SUMMIT_POW_LUT[i] = Math.pow(x, SUMMIT_CONCAVE_EXPONENT);
  CIRQUE_POW_LUT[i] = Math.pow(x, 2.6);
  CIRQUE_HOLLOW_POW_LUT[i] = Math.pow(x, 1.6);
}

export function evaluateAlpineMassifHeight(
  px: number,
  pz: number,
  mask: number,
  amplitudeM: number,
  bands: readonly { b: RidgeBandConfig; n: GradientNoise2D }[],
  ridgeSum: number,
): number {
  if (mask <= 0) return 0;

  const b0 = bands[0];
  const b1 = bands[1] ?? bands[0];
  const b2 = bands[2] ?? b1;
  if (!b0 || !b1 || !b2) return 0;

  const mIdx = mask >= 1 ? POW_LUT_MAX : (mask * POW_LUT_MAX + 0.5) | 0;
  const foothillProfile = FOOTHILL_POW_LUT[mIdx] as number;
  const massifProfile = MASSIF_POW_LUT[mIdx] as number;
  const summitProfile = SUMMIT_POW_LUT[mIdx] as number;

  const w0 = b0.b.wavelengthM;
  b0.n.noise2DGradOut(px / w0, pz / w0, GRAD_SCRATCH);
  const v0 = GRAD_SCRATCH[0] as number;
  const r0 = Math.sqrt(v0 * v0 + 0.022);
  const p0 = Math.pow(Math.max(0, 1 - r0 + 0.14832397), b0.b.sharpness * 0.92);
  const d0s = -v0 / r0;
  const dx0 = d0s * (GRAD_SCRATCH[1] as number);
  const dz0 = d0s * (GRAD_SCRATCH[2] as number);

  const rx = (px * 0.78 - pz * 0.625) / (w0 * 0.66) + 13.7;
  const rz = (px * 0.625 + pz * 0.78) / (w0 * 0.66) - 9.4;
  b0.n.noise2DGradOut(rx, rz, GRAD_SCRATCH);
  const v0b = GRAD_SCRATCH[0] as number;
  const r0b = Math.sqrt(v0b * v0b + 0.024);
  const p0b = Math.pow(Math.max(0, 1 - r0b + 0.15491933), b0.b.sharpness * 0.96);
  const d0bs = -v0b / r0b;
  const dx0b = d0bs * (GRAD_SCRATCH[1] as number);
  const dz0b = d0bs * (GRAD_SCRATCH[2] as number);

  const skylineSpine = SKYLINE_COL_BASE_RATIO + SKYLINE_COL_BASE_RATIO * p0 + 0.25 * p0b;
  let sgx = dx0 * 0.65 + dx0b * 0.32;
  let sgz = dz0 * 0.65 + dz0b * 0.32;

  const flankFactor = 1 - summitProfile * 0.58;
  const cirqueZone = (1 - (CIRQUE_POW_LUT[mIdx] as number)) * 1.18;
  const w1 = b1.b.wavelengthM * 0.96;
  const px1 = px + sgx * 21.0;
  const pz1 = pz + sgz * 21.0;
  b1.n.noise2DGradOut(
    (px1 * 0.84 + pz1 * 0.54) / w1 - 5.1,
    (pz1 * 0.84 - px1 * 0.54) / w1 + 8.3,
    GRAD_SCRATCH,
  );
  const v1 = GRAD_SCRATCH[0] as number;
  const r1 = Math.sqrt(v1 * v1 + 0.015);
  const rawSpur = Math.pow(Math.max(0, 1 - r1 + 0.12247449), b1.b.sharpness);
  const d1s = -v1 / r1;
  const damp1 = 1 / (1 + 0.34 * (sgx * sgx + sgz * sgz));
  const lateralButtressSpur = rawSpur * damp1 * flankFactor;
  const hollowBase = rawSpur < 1 ? 1 - rawSpur : 0;
  const cirqueHollowDepth =
    (CIRQUE_HOLLOW_POW_LUT[(hollowBase * POW_LUT_MAX + 0.5) | 0] as number) * 0.165 * cirqueZone;

  sgx += d1s * (GRAD_SCRATCH[1] as number) * 0.4;
  sgz += d1s * (GRAD_SCRATCH[2] as number) * 0.4;

  const w2 = Math.max(MIN_PYRAMIDAL_FACET_WAVELENGTH_M, b2.b.wavelengthM);
  const px2 = px1 + sgx * 8.5;
  const pz2 = pz1 + sgz * 8.5;
  const v2 = b2.n.noise2D(px2 / w2, pz2 / w2);
  const r2 = Math.sqrt(v2 * v2 + 0.016);
  const rawCrag = Math.pow(Math.max(0, 1 - r2 + 0.12649111), b2.b.sharpness * 0.95);
  const pyramidalCrag =
    (rawCrag / (1 + 0.48 * (sgx * sgx + sgz * sgz))) * (1 - summitProfile * 0.38);

  const normStruct =
    (skylineSpine * b0.b.amplitudeWeight +
      lateralButtressSpur * b1.b.amplitudeWeight * 1.08 +
      pyramidalCrag * b2.b.amplitudeWeight * 0.88) /
    ridgeSum;

  const total =
    foothillProfile * (0.13 + 0.11 * rawSpur * damp1) +
    massifProfile * Math.max(0, normStruct - cirqueHollowDepth) +
    summitProfile * (0.13 * p0 + 0.05 * p0b);

  return amplitudeM * Math.max(0, total);
}

function runSingleErosionIteration(
  srcH: Float32Array,
  dstH: Float32Array,
  flow: Float32Array,
  routed: Float32Array,
  rowStart: Int32Array,
  rowEnd: Int32Array,
  activeMinZ: number,
  activeMaxZ: number,
  sx: number,
  thermalRate: number,
  incisionScale: number,
  submergedSkipElevationM: number,
  diagonalFlowPass: boolean,
): void {
  const invSqrt2 = Math.SQRT1_2;

  for (let z = activeMinZ; z <= activeMaxZ; z++) {
    const x0 = rowStart[z] as number;
    const x1 = rowEnd[z] as number;
    if (x0 > x1) continue;
    const zC = z * sx;
    const endIdx = zC + x1;
    for (let idx = zC + x0; idx <= endIdx; idx++) {
      const c = srcH[idx] as number;
      if (c < submergedSkipElevationM) {
        dstH[idx] = c;
        continue;
      }
      const hL = srcH[idx - 1] as number;
      const hR = srcH[idx + 1] as number;
      const hU = srcH[idx - sx] as number;
      const hD = srcH[idx + sx] as number;
      const hUL = srcH[idx - sx - 1] as number;
      const hUR = srcH[idx - sx + 1] as number;
      const hDL = srcH[idx + sx - 1] as number;
      const hDR = srcH[idx + sx + 1] as number;
      const lap = (hL + hR + hU + hD) * 0.17 + (hUL + hUR + hDL + hDR) * 0.08 - c;

      let talus = 0;
      const hi = c + MAX_REPOSE_DROP;
      const lo = c - MAX_REPOSE_DROP;
      if (hL > hi || hL < lo || hR > hi || hR < lo || hU > hi || hU < lo || hD > hi || hD < lo) {
        const dL = hL - c;
        if (dL > MAX_REPOSE_DROP) talus += (dL - MAX_REPOSE_DROP) * 0.12;
        else if (dL < -MAX_REPOSE_DROP) talus += (dL + MAX_REPOSE_DROP) * 0.12;
        const dR = hR - c;
        if (dR > MAX_REPOSE_DROP) talus += (dR - MAX_REPOSE_DROP) * 0.12;
        else if (dR < -MAX_REPOSE_DROP) talus += (dR + MAX_REPOSE_DROP) * 0.12;
        const dU = hU - c;
        if (dU > MAX_REPOSE_DROP) talus += (dU - MAX_REPOSE_DROP) * 0.12;
        else if (dU < -MAX_REPOSE_DROP) talus += (dU + MAX_REPOSE_DROP) * 0.12;
        const dD = hD - c;
        if (dD > MAX_REPOSE_DROP) talus += (dD - MAX_REPOSE_DROP) * 0.12;
        else if (dD < -MAX_REPOSE_DROP) talus += (dD + MAX_REPOSE_DROP) * 0.12;
        const dUL = hUL - c;
        if (dUL > MAX_REPOSE_DROP_DIAG) talus += (dUL * invSqrt2 - MAX_REPOSE_DROP) * 0.12;
        else if (dUL < -MAX_REPOSE_DROP_DIAG) talus += (dUL * invSqrt2 + MAX_REPOSE_DROP) * 0.12;
        const dUR = hUR - c;
        if (dUR > MAX_REPOSE_DROP_DIAG) talus += (dUR * invSqrt2 - MAX_REPOSE_DROP) * 0.12;
        else if (dUR < -MAX_REPOSE_DROP_DIAG) talus += (dUR * invSqrt2 + MAX_REPOSE_DROP) * 0.12;
        const dDL = hDL - c;
        if (dDL > MAX_REPOSE_DROP_DIAG) talus += (dDL * invSqrt2 - MAX_REPOSE_DROP) * 0.12;
        else if (dDL < -MAX_REPOSE_DROP_DIAG) talus += (dDL * invSqrt2 + MAX_REPOSE_DROP) * 0.12;
        const dDR = hDR - c;
        if (dDR > MAX_REPOSE_DROP_DIAG) talus += (dDR * invSqrt2 - MAX_REPOSE_DROP) * 0.12;
        else if (dDR < -MAX_REPOSE_DROP_DIAG) talus += (dDR * invSqrt2 + MAX_REPOSE_DROP) * 0.12;
      }

      const rawThermal =
        lap * thermalRate * (lap < 0 ? TALUS_CREST_PROTECTION : TALUS_FLANK_RELAXATION);
      const clampedThermal =
        rawThermal < -MAX_THERMAL_STEP_M
          ? -MAX_THERMAL_STEP_M
          : rawThermal > MAX_THERMAL_STEP_M
            ? MAX_THERMAL_STEP_M
            : rawThermal;
      dstH[idx] = c + clampedThermal + talus;
    }
  }

  const off0 = diagonalFlowPass ? -sx - 1 : -1;
  const off1 = diagonalFlowPass ? -sx + 1 : 1;
  const off2 = diagonalFlowPass ? sx - 1 : -sx;
  const off3 = diagonalFlowPass ? sx + 1 : sx;
  const slopeScale = diagonalFlowPass ? QUINN_MFD_DIAG_WEIGHT : 1.0;

  for (let z = activeMinZ; z <= activeMaxZ; z++) {
    const x0 = rowStart[z] as number;
    const x1 = rowEnd[z] as number;
    if (x0 > x1) continue;
    const zC = z * sx;
    const endIdx = zC + x1;
    for (let idx = zC + x0; idx <= endIdx; idx++) {
      const c = dstH[idx] as number;
      if (c < submergedSkipElevationM) continue;
      const n0 = idx + off0;
      const n1 = idx + off1;
      const n2 = idx + off2;
      const n3 = idx + off3;
      const d0 = c - (dstH[n0] as number);
      const d1 = c - (dstH[n1] as number);
      const d2 = c - (dstH[n2] as number);
      const d3 = c - (dstH[n3] as number);
      const w0 = d0 > 0 ? d0 : 0;
      const w1 = d1 > 0 ? d1 : 0;
      const w2 = d2 > 0 ? d2 : 0;
      const w3 = d3 > 0 ? d3 : 0;
      const wSum = (w0 + w1 + w2 + w3) * slopeScale;
      if (wSum > 1e-6) {
        const carry = ((1 + (flow[idx] as number) * 0.62) * slopeScale) / (1.2 + wSum);
        routed[n0] = (routed[n0] as number) + carry * w0;
        routed[n1] = (routed[n1] as number) + carry * w1;
        routed[n2] = (routed[n2] as number) + carry * w2;
        routed[n3] = (routed[n3] as number) + carry * w3;
      }
    }
  }

  for (let z = activeMinZ; z <= activeMaxZ; z++) {
    const x0 = rowStart[z] as number;
    const x1 = rowEnd[z] as number;
    if (x0 > x1) continue;
    const zC = z * sx;
    const endIdx = zC + x1;
    for (let idx = zC + x0; idx <= endIdx; idx++) {
      const routedVal = routed[idx] as number;
      routed[idx] = 0;
      const h = dstH[idx] as number;
      if (h < submergedSkipElevationM) {
        flow[idx] = 0;
        continue;
      }
      const nextFlow = (flow[idx] as number) * 0.5 + routedVal;
      flow[idx] = nextFlow;
      if (nextFlow > 0) {
        const logVal =
          nextFlow < LOG1P_LUT_MAX_X
            ? (LOG1P_LUT[(nextFlow * LOG1P_LUT_SCALE) | 0] as number)
            : Math.log(1 + nextFlow);
        const rawIncision = logVal * incisionScale;
        dstH[idx] =
          h +
          (rawIncision < MAX_FLUVIAL_INCISION_STEP_M ? MAX_FLUVIAL_INCISION_STEP_M : rawIncision);
      }
    }
  }
}

export function runStructurePreservingErosion(
  curH: Float32Array,
  sx: number,
  sz: number,
  cfg: ErosionConfig,
  submergedSkipElevationM = -Infinity,
): Float32Array {
  const count = sx * sz;
  let activeH: Float32Array = curH;
  let scratchH: Float32Array = new Float32Array(count);
  const flow = new Float32Array(count);
  const routed = new Float32Array(count);
  const thermalRate = cfg.thermalRate;
  const incisionScale = cfg.incisionRate * -0.105;

  const rowStart = new Int32Array(sz);
  const rowEnd = new Int32Array(sz);
  let activeMinZ = sz;
  let activeMaxZ = -1;
  for (let z = 1; z < sz - 1; z++) {
    const zC = z * sx;
    let firstX = sx;
    let lastX = -1;
    for (let x = 1; x < sx - 1; x++) {
      if ((activeH[zC + x] as number) >= submergedSkipElevationM) {
        if (firstX === sx) firstX = x;
        lastX = x;
      }
    }
    rowStart[z] = firstX;
    rowEnd[z] = lastX;
    if (firstX <= lastX) {
      if (z < activeMinZ) activeMinZ = z;
      if (z > activeMaxZ) activeMaxZ = z;
    }
  }
  scratchH.set(activeH);
  if (activeMinZ > activeMaxZ) return flow;

  for (let iter = 0; iter < cfg.iterations; iter++) {
    runSingleErosionIteration(
      activeH,
      scratchH,
      flow,
      routed,
      rowStart,
      rowEnd,
      activeMinZ,
      activeMaxZ,
      sx,
      thermalRate,
      incisionScale,
      submergedSkipElevationM,
      (iter & 1) === 1,
    );
    const swapBuf = activeH;
    activeH = scratchH;
    scratchH = swapBuf;
  }
  if (activeH !== curH) {
    curH.set(activeH);
  }
  return flow;
}

interface SegmentChunk2D {
  startIdx: number;
  endIdx: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

function buildClosedPolygonChunks(
  polygon: readonly (readonly [number, number])[],
): SegmentChunk2D[] {
  const n = polygon.length;
  const chunks: SegmentChunk2D[] = [];
  const chunkSize = 16;
  for (let start = 0; start < n; start += chunkSize) {
    const end = Math.min(n, start + chunkSize);
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (let i = start; i < end; i++) {
      const a = polygon[i];
      const b = polygon[(i + 1) % n];
      if (!a || !b) continue;
      if (a[0] < minX) minX = a[0];
      if (a[0] > maxX) maxX = a[0];
      if (a[1] < minZ) minZ = a[1];
      if (a[1] > maxZ) maxZ = a[1];
      if (b[0] < minX) minX = b[0];
      if (b[0] > maxX) maxX = b[0];
      if (b[1] < minZ) minZ = b[1];
      if (b[1] > maxZ) maxZ = b[1];
    }
    chunks.push({ startIdx: start, endIdx: end, minX, minZ, maxX, maxZ });
  }
  return chunks;
}

function exactUnsignedDistToClosedPolygon(
  wx: number,
  wz: number,
  polygon: readonly (readonly [number, number])[],
  chunks: readonly SegmentChunk2D[],
): number {
  const n = polygon.length;
  let bestDistSq = Infinity;
  for (const ch of chunks) {
    if (aabbDistSq(wx, wz, ch.minX, ch.minZ, ch.maxX, ch.maxZ) >= bestDistSq) continue;
    for (let i = ch.startIdx; i < ch.endIdx; i++) {
      const a = polygon[i];
      const b = polygon[(i + 1) % n];
      if (!a || !b) continue;
      const sx = b[0] - a[0];
      const sz = b[1] - a[1];
      const l2 = sx * sx + sz * sz;
      const t = l2 <= 1e-12 ? 0 : clamp01(((wx - a[0]) * sx + (wz - a[1]) * sz) / l2);
      const dx = wx - (a[0] + sx * t);
      const dz = wz - (a[1] + sz * t);
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) bestDistSq = dSq;
    }
  }
  return Math.sqrt(bestDistSq);
}

export function computeCoastlineSignedDistanceField(
  coastlinePointsXzM: readonly (readonly [number, number])[],
  microPerturbM: number,
  rootSeed: number,
  domain: TerrainDomainBounds,
): Float32Array {
  const { originX: ox, originZ: oz, extentX: ex, extentZ: ez, samplesX: sx, samplesZ: sz } = domain;
  const dxM = ex / (sx - 1);
  const dzM = ez / (sz - 1);
  const cellM = 0.5 * (dxM + dzM);
  const count = sx * sz;
  const polygon = sampleClosedCatmullRom(coastlinePointsXzM, 9.0);
  const polyLen = polygon.length;
  const insideMask = new Uint8Array(count);
  const intersections: number[] = [];

  for (let z = 0; z < sz; z++) {
    const wz = oz + dzM * z;
    intersections.length = 0;
    for (let i = 0, j = polyLen - 1; i < polyLen; j = i++) {
      const a = polygon[j];
      const b = polygon[i];
      if (!a || !b) continue;
      if (a[1] > wz !== b[1] > wz) {
        intersections.push(a[0] + ((b[0] - a[0]) * (wz - a[1])) / (b[1] - a[1]));
      }
    }
    if (intersections.length < 2) continue;
    intersections.sort((a, b) => a - b);
    const zRow = z * sx;
    for (let k = 0; k + 1 < intersections.length; k += 2) {
      const xStart = intersections[k] ?? 0;
      const xEnd = intersections[k + 1] ?? 0;
      const gx0 = Math.max(0, Math.ceil((xStart - ox) / dxM));
      const gx1 = Math.min(sx - 1, Math.floor((xEnd - ox) / dxM));
      for (let gx = gx0; gx <= gx1; gx++) insideMask[zRow + gx] = 1;
    }
  }

  const distToSeaCells = computeExactEuclideanDistanceGrid(insideMask, 0, sx, sz);
  const distToLandCells = computeExactEuclideanDistanceGrid(insideMask, 1, sx, sz);
  const chunks = buildClosedPolygonChunks(polygon);
  const microNoiseA = new OpenSimplex2(
    deriveNodeSeed(rootSeed, 'natural_boundary', 'coastline_micro', 1, 'coarse'),
  );
  const microNoiseB = new OpenSimplex2(
    deriveNodeSeed(rootSeed, 'natural_boundary', 'coastline_micro', 1, 'fine'),
  );
  const signedDist = new Float32Array(count);
  const refineBandM = Math.max(9.0, cellM * 3.0);

  for (let z = 0; z < sz; z++) {
    const wz = oz + dzM * z;
    const zRow = z * sx;
    for (let x = 0; x < sx; x++) {
      const wx = ox + dxM * x;
      const idx = zRow + x;
      const isLand = (insideMask[idx] ?? 0) === 1;
      let distM = isLand
        ? -Math.max(0, ((distToSeaCells[idx] ?? 0) - 0.5) * cellM)
        : Math.max(0, ((distToLandCells[idx] ?? 0) - 0.5) * cellM);
      if (Math.abs(distM) <= refineBandM) {
        const exactDist = exactUnsignedDistToClosedPolygon(wx, wz, polygon, chunks);
        distM = isLand ? -exactDist : exactDist;
      }
      if (microPerturbM > 0 && Math.abs(distM) < 260.0) {
        const fade = 1.0 - smoothstep(140.0, 260.0, Math.abs(distM));
        const micro =
          (microNoiseA.noise2D(wx / 145.0, wz / 145.0) * 0.65 +
            microNoiseB.noise2D(wx / 58.0 + 13.7, wz / 58.0 - 9.2) * 0.35) *
          microPerturbM *
          fade;
        distM += micro;
      }
      signedDist[idx] = distM;
    }
  }
  return signedDist;
}

export function applySplineCoastalProfile(
  heights: Float32Array,
  coastSignedDist: Float32Array,
  seaCliffMask: Float32Array | null,
  domain: TerrainDomainBounds,
  recipe: TerrainRecipe,
): void {
  const nb = recipe.naturalBoundary;
  if (!nb || nb.dropM <= 0) return;

  const { originX: ox, originZ: oz, extentX: ex, extentZ: ez, samplesX: sx, samplesZ: sz } = domain;
  const dxM = ex / (sx - 1);
  const dzM = ez / (sz - 1);
  const maxX = ox + ex;
  const maxZ = oz + ez;
  const seaRefY = recipe.ocean.enabled ? recipe.ocean.seaLevelM : -28.0;
  const beachBandHalfW = Math.max(24.0, 2.2 * recipe.ocean.coastalBeachWidthM);
  const lowlandWidthM = Math.max(beachBandHalfW + 30.0, recipe.ocean.coastalLowlandWidthM);
  const shelfDropSpanM = Math.max(95.0, nb.bandWidthM * 0.95);
  const beachSlopeLand = 0.068;
  const beachSlopeSea = 0.05;
  const beachInnerY = seaRefY + beachBandHalfW * beachSlopeLand;
  const beachOuterY = seaRefY - beachBandHalfW * beachSlopeSea;
  const safeEdgeFloorY = seaRefY - 34.0;

  const shelfNoise = new OpenSimplex2(
    deriveNodeSeed(
      recipe.rootSeed,
      'natural_boundary',
      'island_coast',
      nb.algorithmVersion,
      'shelf',
    ),
  );

  for (let z = 0; z < sz; z++) {
    const wz = oz + dzM * z;
    const zRow = z * sx;
    for (let x = 0; x < sx; x++) {
      const wx = ox + dxM * x;
      const idx = zRow + x;
      const dCoast = coastSignedDist[idx] ?? -1000;
      const edgeDistM = Math.max(0, Math.min(wx - ox, maxX - wx, wz - oz, maxZ - wz));
      if (dCoast <= -lowlandWidthM && edgeDistM >= 90.0) continue;

      const rawH = heights[idx] ?? 0;
      const cliffKeep = seaCliffMask ? clamp01(seaCliffMask[idx] ?? 0) : 0;
      let shapedH = rawH;

      if (dCoast < -beachBandHalfW) {
        const inlandDist = -dCoast;
        const lowlandT = smootherstep(beachBandHalfW, lowlandWidthM, inlandDist);
        const microRelief = shelfNoise.noise2D(wx / 140.0 + 4.2, wz / 140.0 - 6.1) * 1.4;
        const piedmontY = beachInnerY + (inlandDist - beachBandHalfW) * 0.095 + microRelief;
        const blendedLowlandY = piedmontY + (rawH - piedmontY) * lowlandT;
        shapedH = blendedLowlandY + (rawH - blendedLowlandY) * cliffKeep;
      } else if (dCoast <= beachBandHalfW) {
        const localSlope =
          beachSlopeSea + (beachSlopeLand - beachSlopeSea) * smoothstep(14.0, -14.0, dCoast);
        const beachRipple =
          shelfNoise.noise2D(wx / 65.0 - 3.1, wz / 65.0 + 8.4) *
          0.12 *
          (1.0 - Math.exp(-(dCoast * dCoast) / 144.0));
        const beachY = seaRefY - dCoast * localSlope + beachRipple;
        const coastalValleyY = dCoast <= 0 ? Math.min(rawH, beachY) : beachY;
        const cliffFactor = dCoast <= 0 ? cliffKeep : cliffKeep * (1.0 - smoothstep(0, 28, dCoast));
        shapedH = coastalValleyY + (rawH - coastalValleyY) * cliffFactor;
      } else {
        const shelfT = smootherstep(beachBandHalfW, beachBandHalfW + shelfDropSpanM, dCoast);
        const deepNoise = shelfNoise.noise2D(wx / 170.0, wz / 170.0) * 3.0;
        const deepShelfY =
          seaRefY -
          40.0 -
          12.0 *
            smoothstep(
              beachBandHalfW + shelfDropSpanM,
              beachBandHalfW + shelfDropSpanM + 180.0,
              dCoast,
            ) +
          deepNoise;
        shapedH = beachOuterY + (deepShelfY - beachOuterY) * shelfT;
      }

      if (edgeDistM < 90.0 && shapedH > safeEdgeFloorY) {
        const edgeLockT = 1.0 - smootherstep(18.0, 90.0, edgeDistM);
        shapedH += (safeEdgeFloorY - shapedH) * edgeLockT;
      }

      heights[idx] = shapedH;
    }
  }
}

interface ConstraintSplineSample {
  x: number;
  z: number;
  elevationM: number;
  halfWidthM: number;
}

function sampleConstraintSplineNodes(
  nodes: readonly TerrainConstraintNode[],
  stepM = 2.0,
): ConstraintSplineSample[] {
  const n = nodes.length;
  if (n === 0) return [];
  const firstNode = nodes[0];
  if (!firstNode) return [];
  if (n === 1) {
    return [
      {
        x: firstNode.xzM[0],
        z: firstNode.xzM[1],
        elevationM: firstNode.elevationM,
        halfWidthM: firstNode.halfWidthM,
      },
    ];
  }
  const secondNode = nodes[1] ?? firstNode;
  const prevLastNode = nodes[n - 2] ?? firstNode;
  const lastNode = nodes[n - 1] ?? firstNode;
  const phantomStart: [number, number] = [
    2 * firstNode.xzM[0] - secondNode.xzM[0],
    2 * firstNode.xzM[1] - secondNode.xzM[1],
  ];
  const phantomEnd: [number, number] = [
    2 * lastNode.xzM[0] - prevLastNode.xzM[0],
    2 * lastNode.xzM[1] - prevLastNode.xzM[1],
  ];

  const out: ConstraintSplineSample[] = [];
  for (let i = 0; i < n - 1; i++) {
    const nA = nodes[i];
    const nB = nodes[i + 1];
    if (!nA || !nB) continue;
    const p0 = i === 0 ? phantomStart : (nodes[i - 1]?.xzM ?? nA.xzM);
    const p1 = nA.xzM;
    const p2 = nB.xzM;
    const p3 = i + 2 < n ? (nodes[i + 2]?.xzM ?? nB.xzM) : phantomEnd;
    const e0 =
      i === 0 ? 2 * nA.elevationM - nB.elevationM : (nodes[i - 1]?.elevationM ?? nA.elevationM);
    const e1 = nA.elevationM;
    const e2 = nB.elevationM;
    const e3 =
      i + 2 < n ? (nodes[i + 2]?.elevationM ?? nB.elevationM) : 2 * nB.elevationM - nA.elevationM;
    const w0 =
      i === 0 ? 2 * nA.halfWidthM - nB.halfWidthM : (nodes[i - 1]?.halfWidthM ?? nA.halfWidthM);
    const w1 = nA.halfWidthM;
    const w2 = nB.halfWidthM;
    const w3 =
      i + 2 < n ? (nodes[i + 2]?.halfWidthM ?? nB.halfWidthM) : 2 * nB.halfWidthM - nA.halfWidthM;

    const chordM = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const steps = Math.max(4, Math.min(256, Math.ceil(chordM / Math.max(0.5, stepM))));
    const startStep = i === 0 ? 0 : 1;
    for (let s = startStep; s <= steps; s++) {
      const u = s / steps;
      const [x, z] = catmullRomCentripetalPoint(p0, p1, p2, p3, u);
      const u2 = u * u;
      const u3 = u2 * u;
      const elevM =
        0.5 *
        (2 * e1 +
          (-e0 + e2) * u +
          (2 * e0 - 5 * e1 + 4 * e2 - e3) * u2 +
          (-e0 + 3 * e1 - 3 * e2 + e3) * u3);
      const halfW = Math.max(
        0.5,
        0.5 *
          (2 * w1 +
            (-w0 + w2) * u +
            (2 * w0 - 5 * w1 + 4 * w2 - w3) * u2 +
            (-w0 + 3 * w1 - 3 * w2 + w3) * u3),
      );
      out.push({ x, z, elevationM: elevM, halfWidthM: halfW });
    }
  }
  return out;
}

function buildConstraintSplineChunks(samples: readonly ConstraintSplineSample[]): SegmentChunk2D[] {
  const chunks: SegmentChunk2D[] = [];
  const segCount = samples.length - 1;
  const chunkSize = 16;
  for (let start = 0; start < segCount; start += chunkSize) {
    const end = Math.min(segCount, start + chunkSize);
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (let i = start; i <= end; i++) {
      const s = samples[i];
      if (!s) continue;
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.z < minZ) minZ = s.z;
      if (s.z > maxZ) maxZ = s.z;
    }
    chunks.push({ startIdx: start, endIdx: end, minX, minZ, maxX, maxZ });
  }
  return chunks;
}

function queryClosestConstraintSample(
  wx: number,
  wz: number,
  samples: readonly ConstraintSplineSample[],
  chunks: readonly SegmentChunk2D[],
  maxSearchDistM: number,
): { distM: number; elevationM: number; halfWidthM: number } | null {
  if (samples.length === 0) return null;
  if (samples.length === 1) {
    const only = samples[0];
    if (!only) return null;
    const distM = Math.hypot(wx - only.x, wz - only.z);
    return distM <= maxSearchDistM
      ? { distM, elevationM: only.elevationM, halfWidthM: only.halfWidthM }
      : null;
  }
  let bestDistSq = maxSearchDistM * maxSearchDistM;
  let bestIdx = -1;
  let bestT = 0;
  for (const ch of chunks) {
    if (aabbDistSq(wx, wz, ch.minX, ch.minZ, ch.maxX, ch.maxZ) >= bestDistSq) continue;
    for (let i = ch.startIdx; i < ch.endIdx; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      if (!a || !b) continue;
      const sx = b.x - a.x;
      const sz = b.z - a.z;
      const l2 = sx * sx + sz * sz;
      const t = l2 <= 1e-12 ? 0 : clamp01(((wx - a.x) * sx + (wz - a.z) * sz) / l2);
      const dx = wx - (a.x + sx * t);
      const dz = wz - (a.z + sz * t);
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
        bestT = t;
      }
    }
  }
  if (bestIdx < 0) return null;
  const a = samples[bestIdx];
  const b = samples[bestIdx + 1];
  if (!a || !b) return null;
  return {
    distM: Math.sqrt(bestDistSq),
    elevationM: a.elevationM + (b.elevationM - a.elevationM) * bestT,
    halfWidthM: a.halfWidthM + (b.halfWidthM - a.halfWidthM) * bestT,
  };
}

function computeLowPassBoxHeights(
  heights: Float32Array,
  sx: number,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  radiusCells: number,
): Float32Array {
  const bw = x1 - x0 + 1;
  const bh = z1 - z0 + 1;
  const cur = new Float32Array(bw * bh);
  const scratch = new Float32Array(bw * bh);
  const prefix = new Float64Array(Math.max(bw, bh) + 1);
  for (let lz = 0; lz < bh; lz++) {
    const gRow = (z0 + lz) * sx;
    const lRow = lz * bw;
    for (let lx = 0; lx < bw; lx++) cur[lRow + lx] = heights[gRow + x0 + lx] ?? 0;
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let lz = 0; lz < bh; lz++) {
      const lRow = lz * bw;
      prefix[0] = 0;
      for (let lx = 0; lx < bw; lx++) {
        prefix[lx + 1] = (prefix[lx] as number) + (cur[lRow + lx] as number);
      }
      for (let lx = 0; lx < bw; lx++) {
        const rx0 = lx > radiusCells ? lx - radiusCells : 0;
        const rx1 = lx + radiusCells < bw ? lx + radiusCells : bw - 1;
        scratch[lRow + lx] =
          ((prefix[rx1 + 1] as number) - (prefix[rx0] as number)) / (rx1 - rx0 + 1);
      }
    }
    for (let lx = 0; lx < bw; lx++) {
      prefix[0] = 0;
      for (let lz = 0; lz < bh; lz++) {
        prefix[lz + 1] = (prefix[lz] as number) + (scratch[lz * bw + lx] as number);
      }
      for (let lz = 0; lz < bh; lz++) {
        const rz0 = lz > radiusCells ? lz - radiusCells : 0;
        const rz1 = lz + radiusCells < bh ? lz + radiusCells : bh - 1;
        cur[lz * bw + lx] =
          ((prefix[rz1 + 1] as number) - (prefix[rz0] as number)) / (rz1 - rz0 + 1);
      }
    }
  }
  return cur;
}

export function applyGameplayCarveConstraints(
  constraints: readonly TerrainConstraint[],
  smoothingM: number,
  heights: Float32Array,
  signals513: Float32Array,
  domain: TerrainDomainBounds,
): void {
  if (constraints.length === 0) return;
  const { originX: ox, originZ: oz, extentX: ex, extentZ: ez, samplesX: sx, samplesZ: sz } = domain;
  const dxM = ex / (sx - 1);
  const dzM = ez / (sz - 1);
  const blurRadiusCells = Math.max(2, Math.round(12.0 / Math.max(1.0, 0.5 * (dxM + dzM))));

  for (const cst of constraints) {
    const samples = sampleConstraintSplineNodes(cst.nodes, 2.0);
    if (samples.length === 0) continue;
    const chunks = buildConstraintSplineChunks(samples);
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    let maxHalfW = 0;
    for (const s of samples) {
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.z < minZ) minZ = s.z;
      if (s.z > maxZ) maxZ = s.z;
      if (s.halfWidthM > maxHalfW) maxHalfW = s.halfWidthM;
    }

    const bPaint = Math.max(1e-6, Math.max(cst.blendM, smoothingM));
    const maxGradeW = Math.max(bPaint, MAX_CONSTRAINT_GRADE_WIDTH_M);
    const probePad = maxHalfW + maxGradeW + cst.roundingM * 1.6 + 12.0;
    const x0 = Math.max(0, Math.floor((minX - probePad - ox) / dxM));
    const x1 = Math.min(sx - 1, Math.ceil((maxX + probePad - ox) / dxM));
    const z0 = Math.max(0, Math.floor((minZ - probePad - oz) / dzM));
    const z1 = Math.min(sz - 1, Math.ceil((maxZ + probePad - oz) / dzM));
    if (x0 > x1 || z0 > z1) continue;

    const bw = x1 - x0 + 1;
    const bh = z1 - z0 + 1;
    const smoothBaseH = computeLowPassBoxHeights(heights, sx, x0, x1, z0, z1, blurRadiusCells);
    const maxSearchDistM = maxHalfW + maxGradeW + cst.roundingM * 1.5 + 4.0;
    const relaxWeights = cst.roundingM > 0.25 ? new Float32Array(bw * bh) : null;

    for (let lz = 0; lz < bh; lz++) {
      const gz = z0 + lz;
      const wz = oz + dzM * gz;
      const gRow = gz * sx;
      const lRow = lz * bw;
      for (let lx = 0; lx < bw; lx++) {
        const gx = x0 + lx;
        const wx = ox + dxM * gx;
        const hit = queryClosestConstraintSample(wx, wz, samples, chunks, maxSearchDistM);
        if (!hit) continue;

        const gIdx = gRow + gx;
        const lIdx = lRow + lx;
        const rawH = heights[gIdx] ?? 0;
        const barH = smoothBaseH[lIdx] ?? rawH;
        const infPaint = 1.0 - smootherstep(hit.halfWidthM, hit.halfWidthM + bPaint, hit.distM);
        if (infPaint > (signals513[gIdx * 4] ?? 0)) signals513[gIdx * 4] = infPaint;

        const deltaBarH = barH - hit.elevationM;
        const slopeRatio = deltaBarH >= 0 ? cst.cutSlopeRatio : cst.fillSlopeRatio;
        const gradeWidthM = Math.min(maxGradeW, Math.max(bPaint, Math.abs(deltaBarH) * slopeRatio));
        const outerEdgeM = hit.halfWidthM + gradeWidthM;

        if (hit.distM < outerEdgeM) {
          const u = clamp01((hit.distM - hit.halfWidthM) / Math.max(1e-6, gradeWidthM));
          const infGrade = 1.0 - smootherstep(0, 1, u);
          const suppressedBaseH = barH + (rawH - barH) * smootherstep(0.0, 0.85, u);
          heights[gIdx] = suppressedBaseH + (hit.elevationM - suppressedBaseH) * infGrade;
        }

        if (
          relaxWeights &&
          hit.distM > hit.halfWidthM + 0.4 &&
          hit.distM < outerEdgeM + cst.roundingM * 1.4
        ) {
          const shoulderProtect = smoothstep(
            hit.halfWidthM + 0.4,
            hit.halfWidthM + Math.max(2.0, cst.roundingM * 0.35),
            hit.distM,
          );
          const outerFade =
            1.0 - smoothstep(outerEdgeM, outerEdgeM + cst.roundingM * 1.4, hit.distM);
          relaxWeights[lIdx] = clamp01(shoulderProtect * outerFade * 0.44);
        }
      }
    }

    if (relaxWeights) {
      const nextBox = new Float32Array(bw * bh);
      for (let pass = 0; pass < 3; pass++) {
        for (let lz = 0; lz < bh; lz++) {
          const gz = z0 + lz;
          const zP = Math.max(0, gz - 1) * sx;
          const zC = gz * sx;
          const zN = Math.min(sz - 1, gz + 1) * sx;
          const lRow = lz * bw;
          for (let lx = 0; lx < bw; lx++) {
            const gx = x0 + lx;
            const gIdx = zC + gx;
            const w = relaxWeights[lRow + lx] ?? 0;
            const cur = heights[gIdx] ?? 0;
            if (w <= 1e-4) {
              nextBox[lRow + lx] = cur;
              continue;
            }
            const xL = Math.max(0, gx - 1);
            const xR = Math.min(sx - 1, gx + 1);
            const avg8 =
              ((heights[zC + xL] ?? cur) +
                (heights[zC + xR] ?? cur) +
                (heights[zP + gx] ?? cur) +
                (heights[zN + gx] ?? cur)) *
                0.17 +
              ((heights[zP + xL] ?? cur) +
                (heights[zP + xR] ?? cur) +
                (heights[zN + xL] ?? cur) +
                (heights[zN + xR] ?? cur)) *
                0.08;
            nextBox[lRow + lx] = cur + (avg8 - cur) * w;
          }
        }
        for (let lz = 0; lz < bh; lz++) {
          const gRow = (z0 + lz) * sx;
          const lRow = lz * bw;
          for (let lx = 0; lx < bw; lx++) {
            if ((relaxWeights[lRow + lx] ?? 0) > 1e-4) {
              heights[gRow + x0 + lx] = nextBox[lRow + lx] ?? heights[gRow + x0 + lx] ?? 0;
            }
          }
        }
      }
    }
  }
}
