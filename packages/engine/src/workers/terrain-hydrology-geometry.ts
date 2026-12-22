import type { OceanConfig, RiverNode, WaterOpticalPresetId } from '@free-world/shared';
import type { TerrainDomainBounds } from './terrain-noise';

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (e0: number, e1: number, v: number): number => {
  const t = e0 === e1 ? (v < e0 ? 0 : 1) : clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

export const DRY_NO_WATER_SURFACE_Y = -10000.0;
const DILATION_PASS_COUNT = 8;
const MAX_SHORE_SIGNED_DIST_M = 400.0;
const SPLINE_ALPHA = 0.5;
export const RIVER_RESAMPLE_STEP_M = 2.0;

export interface BoundingBox2D {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface RiverSamplePoint {
  x: number;
  z: number;
  tx: number;
  tz: number;
  arcM: number;
  halfWidthM: number;
  depthM: number;
  elevationOffsetM: number;
  curvature: number;
  waterY: number;
  hydraulicSlope: number;
  centerSpeedMps: number;
}

export interface RiverSegmentChunk {
  startIdx: number;
  endIdx: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  maxHalfWidthM: number;
  minWaterY: number;
  maxWaterY: number;
}

export interface ClosestRiverSampleQuery {
  distAbsM: number;
  signedLatM: number;
  halfWidthM: number;
  depthM: number;
  waterY: number;
  tx: number;
  tz: number;
  curvature: number;
  centerSpeedMps: number;
  arcM: number;
}

const PRESET_CHANNEL_MAP: Readonly<Record<WaterOpticalPresetId, number>> = {
  AlpineClear: 0,
  MountainStream: 1,
  SiltyRiver: 2,
  DeepOcean: 3,
};

export function waterPresetIdToChannel(preset: WaterOpticalPresetId): number {
  return PRESET_CHANNEL_MAP[preset];
}

export function catmullRomCentripetalPoint(
  p0: readonly [number, number],
  p1: readonly [number, number],
  p2: readonly [number, number],
  p3: readonly [number, number],
  u: number,
): [number, number] {
  const dt01 = Math.max(1e-4, Math.pow(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), SPLINE_ALPHA));
  const dt12 = Math.max(1e-4, Math.pow(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), SPLINE_ALPHA));
  const dt23 = Math.max(1e-4, Math.pow(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]), SPLINE_ALPHA));
  const t0 = 0;
  const t1 = dt01;
  const t2 = t1 + dt12;
  const t3 = t2 + dt23;
  const t = t1 + (t2 - t1) * u;

  const a1x = ((t1 - t) / (t1 - t0)) * p0[0] + ((t - t0) / (t1 - t0)) * p1[0];
  const a1z = ((t1 - t) / (t1 - t0)) * p0[1] + ((t - t0) / (t1 - t0)) * p1[1];
  const a2x = ((t2 - t) / (t2 - t1)) * p1[0] + ((t - t1) / (t2 - t1)) * p2[0];
  const a2z = ((t2 - t) / (t2 - t1)) * p1[1] + ((t - t1) / (t2 - t1)) * p2[1];
  const a3x = ((t3 - t) / (t3 - t2)) * p2[0] + ((t - t2) / (t3 - t2)) * p3[0];
  const a3z = ((t3 - t) / (t3 - t2)) * p2[1] + ((t - t2) / (t3 - t2)) * p3[1];

  const b1x = ((t2 - t) / (t2 - t0)) * a1x + ((t - t0) / (t2 - t0)) * a2x;
  const b1z = ((t2 - t) / (t2 - t0)) * a1z + ((t - t0) / (t2 - t0)) * a2z;
  const b2x = ((t3 - t) / (t3 - t1)) * a2x + ((t - t1) / (t3 - t1)) * a3x;
  const b2z = ((t3 - t) / (t3 - t1)) * a2z + ((t - t1) / (t3 - t1)) * a3z;

  const cx = ((t2 - t) / (t2 - t1)) * b1x + ((t - t1) / (t2 - t1)) * b2x;
  const cz = ((t2 - t) / (t2 - t1)) * b1z + ((t - t1) / (t2 - t1)) * b2z;
  return [cx, cz];
}

export function sampleClosedCatmullRom(
  controlPoints: readonly (readonly [number, number])[],
  targetSegmentM = 2.5,
): Array<[number, number]> {
  const n = controlPoints.length;
  if (n < 3) return controlPoints.map((pt) => [pt[0], pt[1]]);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const p0 = controlPoints[(i - 1 + n) % n];
    const p1 = controlPoints[i];
    const p2 = controlPoints[(i + 1) % n];
    const p3 = controlPoints[(i + 2) % n];
    if (!p0 || !p1 || !p2 || !p3) continue;
    const chordM = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const steps = Math.max(6, Math.min(64, Math.ceil(chordM / Math.max(0.5, targetSegmentM))));
    for (let s = 0; s < steps; s++) {
      out.push(catmullRomCentripetalPoint(p0, p1, p2, p3, s / steps));
    }
  }
  return out;
}

export function signedDistanceToClosedPolygon(
  px: number,
  pz: number,
  polygon: readonly (readonly [number, number])[],
): number {
  const n = polygon.length;
  if (n < 3) return MAX_SHORE_SIGNED_DIST_M;
  let minDistSq = Infinity;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = polygon[j];
    const b = polygon[i];
    if (!a || !b) continue;
    const ax = a[0];
    const az = a[1];
    const bx = b[0];
    const bz = b[1];

    if (az > pz !== bz > pz && px < ((bx - ax) * (pz - az)) / (bz - az) + ax) {
      inside = !inside;
    }

    const sx = bx - ax;
    const sz = bz - az;
    const l2 = sx * sx + sz * sz;
    const t = l2 <= 1e-12 ? 0 : clamp01(((px - ax) * sx + (pz - az) * sz) / l2);
    const dx = px - (ax + sx * t);
    const dz = pz - (az + sz * t);
    const dSq = dx * dx + dz * dz;
    if (dSq < minDistSq) minDistSq = dSq;
  }
  const dist = Math.sqrt(minDistSq);
  return inside ? -dist : dist;
}

export function computePolygonBounds(
  polygon: readonly (readonly [number, number])[],
  padM: number,
): BoundingBox2D {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const pt of polygon) {
    if (pt[0] < minX) minX = pt[0];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minZ) minZ = pt[1];
    if (pt[1] > maxZ) maxZ = pt[1];
  }
  return { minX: minX - padM, minZ: minZ - padM, maxX: maxX + padM, maxZ: maxZ + padM };
}

export function bilinearSampleGrid(
  field: Float32Array,
  domain: TerrainDomainBounds,
  wx: number,
  wz: number,
): number {
  const fx = clamp(
    ((wx - domain.originX) / domain.extentX) * (domain.samplesX - 1),
    0,
    domain.samplesX - 1,
  );
  const fz = clamp(
    ((wz - domain.originZ) / domain.extentZ) * (domain.samplesZ - 1),
    0,
    domain.samplesZ - 1,
  );
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(domain.samplesX - 1, x0 + 1);
  const z1 = Math.min(domain.samplesZ - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;
  const top =
    (field[z0 * domain.samplesX + x0] ?? 0) * (1 - tx) +
    (field[z0 * domain.samplesX + x1] ?? 0) * tx;
  const bot =
    (field[z1 * domain.samplesX + x0] ?? 0) * (1 - tx) +
    (field[z1 * domain.samplesX + x1] ?? 0) * tx;
  return top * (1 - tz) + bot * tz;
}

export function sampleOpenRiverNodes(
  nodes: readonly RiverNode[],
  stepM = RIVER_RESAMPLE_STEP_M,
): RiverSamplePoint[] {
  const n = nodes.length;
  if (n < 2) return [];
  const pts = nodes.map((node) => node.xzM);
  const first = pts[0];
  const second = pts[1];
  const prevLast = pts[n - 2];
  const last = pts[n - 1];
  if (!first || !second || !prevLast || !last) return [];

  const phantomStart: [number, number] = [2 * first[0] - second[0], 2 * first[1] - second[1]];
  const phantomEnd: [number, number] = [2 * last[0] - prevLast[0], 2 * last[1] - prevLast[1]];

  const rawPoints: Array<{
    x: number;
    z: number;
    halfWidthM: number;
    depthM: number;
    elevationOffsetM: number;
  }> = [];

  for (let i = 0; i < n - 1; i++) {
    const p0 = i === 0 ? phantomStart : (pts[i - 1] ?? first);
    const p1 = pts[i] ?? first;
    const p2 = pts[i + 1] ?? last;
    const p3 = i + 2 < n ? (pts[i + 2] ?? last) : phantomEnd;
    const nodeA = nodes[i];
    const nodeB = nodes[i + 1];
    if (!nodeA || !nodeB) continue;

    const chordM = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const steps = Math.max(4, Math.min(256, Math.ceil(chordM / Math.max(0.5, stepM))));
    const startStep = i === 0 ? 0 : 1;
    for (let s = startStep; s <= steps; s++) {
      const u = s / steps;
      const [x, z] = catmullRomCentripetalPoint(p0, p1, p2, p3, u);
      const su = smoothstep(0, 1, u);
      rawPoints.push({
        x,
        z,
        halfWidthM: nodeA.halfWidthM + (nodeB.halfWidthM - nodeA.halfWidthM) * su,
        depthM: nodeA.depthM + (nodeB.depthM - nodeA.depthM) * su,
        elevationOffsetM:
          nodeA.elevationOffsetM + (nodeB.elevationOffsetM - nodeA.elevationOffsetM) * su,
      });
    }
  }

  const samples: RiverSamplePoint[] = [];
  let arcM = 0;
  for (let i = 0; i < rawPoints.length; i++) {
    const cur = rawPoints[i];
    if (!cur) continue;
    if (i > 0) {
      const prev = rawPoints[i - 1];
      if (prev) arcM += Math.hypot(cur.x - prev.x, cur.z - prev.z);
    }
    const pPrev = rawPoints[Math.max(0, i - 1)] ?? cur;
    const pNext = rawPoints[Math.min(rawPoints.length - 1, i + 1)] ?? cur;
    const dx = pNext.x - pPrev.x;
    const dz = pNext.z - pPrev.z;
    const len = Math.hypot(dx, dz) || 1;
    samples.push({
      x: cur.x,
      z: cur.z,
      tx: dx / len,
      tz: dz / len,
      arcM,
      halfWidthM: cur.halfWidthM,
      depthM: cur.depthM,
      elevationOffsetM: cur.elevationOffsetM,
      curvature: 0,
      waterY: 0,
      hydraulicSlope: 0.0025,
      centerSpeedMps: 0.6,
    });
  }

  for (let i = 0; i < samples.length; i++) {
    const prev = samples[Math.max(0, i - 2)];
    const cur = samples[i];
    const next = samples[Math.min(samples.length - 1, i + 2)];
    if (!prev || !cur || !next) continue;
    const ds = Math.max(1.0, next.arcM - prev.arcM);
    const crossZ = prev.tx * next.tz - prev.tz * next.tx;
    cur.curvature = clamp(crossZ / ds, -0.06, 0.06);
  }
  return samples;
}

export function buildRiverSegmentChunks(samples: readonly RiverSamplePoint[]): RiverSegmentChunk[] {
  const chunks: RiverSegmentChunk[] = [];
  const segCount = samples.length - 1;
  const chunkSize = 16;
  for (let start = 0; start < segCount; start += chunkSize) {
    const end = Math.min(segCount, start + chunkSize);
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    let maxHalfWidthM = 0;
    let minWaterY = Infinity;
    let maxWaterY = -Infinity;
    for (let i = start; i <= end; i++) {
      const s = samples[i];
      if (!s) continue;
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.z < minZ) minZ = s.z;
      if (s.z > maxZ) maxZ = s.z;
      if (s.halfWidthM > maxHalfWidthM) maxHalfWidthM = s.halfWidthM;
      if (s.waterY < minWaterY) minWaterY = s.waterY;
      if (s.waterY > maxWaterY) maxWaterY = s.waterY;
    }
    chunks.push({
      startIdx: start,
      endIdx: end,
      minX,
      minZ,
      maxX,
      maxZ,
      maxHalfWidthM,
      minWaterY,
      maxWaterY,
    });
  }
  return chunks;
}

export function pointToAabbDistSq(
  px: number,
  pz: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
): number {
  const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
  const dz = pz < minZ ? minZ - pz : pz > maxZ ? pz - maxZ : 0;
  return dx * dx + dz * dz;
}

export const MAX_RIVER_BANK_REACH_M = 180.0;

export function queryClosestRiverSample(
  wx: number,
  wz: number,
  samples: readonly RiverSamplePoint[],
  chunks: readonly RiverSegmentChunk[],
  baseH: number,
  bankBlendM: number,
  canyonSlopeRatio: number,
  out: ClosestRiverSampleQuery,
): boolean {
  const n = samples.length;
  if (n < 2) return false;
  let bestDistSq = Infinity;
  let bestIdx = -1;
  let bestT = 0;
  for (const chunk of chunks) {
    const chunkReachM =
      chunk.maxHalfWidthM * 1.55 +
      Math.min(
        MAX_RIVER_BANK_REACH_M,
        Math.max(bankBlendM, Math.max(0, baseH - (chunk.minWaterY + 0.16)) * canyonSlopeRatio),
      ) +
      4.0;
    const limitSq = Math.min(bestDistSq, chunkReachM * chunkReachM);
    const adx = wx < chunk.minX ? chunk.minX - wx : wx > chunk.maxX ? wx - chunk.maxX : 0;
    const adz = wz < chunk.minZ ? chunk.minZ - wz : wz > chunk.maxZ ? wz - chunk.maxZ : 0;
    if (adx * adx + adz * adz >= limitSq) {
      continue;
    }
    for (let i = chunk.startIdx; i < chunk.endIdx; i++) {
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
  if (bestIdx < 0) return false;
  const a = samples[bestIdx];
  const b = samples[bestIdx + 1];
  if (!a || !b) return false;
  const cx = a.x + (b.x - a.x) * bestT;
  const cz = a.z + (b.z - a.z) * bestT;
  const txRaw = a.tx + (b.tx - a.tx) * bestT;
  const tzRaw = a.tz + (b.tz - a.tz) * bestT;
  const tLen = Math.hypot(txRaw, tzRaw) || 1;
  const tx = txRaw / tLen;
  const tz = tzRaw / tLen;
  const rx = -tz;
  const rz = tx;
  out.distAbsM = Math.sqrt(bestDistSq);
  out.signedLatM = (wx - cx) * rx + (wz - cz) * rz;
  out.halfWidthM = a.halfWidthM + (b.halfWidthM - a.halfWidthM) * bestT;
  out.depthM = a.depthM + (b.depthM - a.depthM) * bestT;
  out.waterY = a.waterY + (b.waterY - a.waterY) * bestT;
  out.tx = tx;
  out.tz = tz;
  out.curvature = a.curvature + (b.curvature - a.curvature) * bestT;
  out.centerSpeedMps = a.centerSpeedMps + (b.centerSpeedMps - a.centerSpeedMps) * bestT;
  out.arcM = a.arcM + (b.arcM - a.arcM) * bestT;
  return true;
}

function edt1D(
  input: Float32Array,
  output: Float32Array,
  n: number,
  v: Int32Array,
  z: Float32Array,
): void {
  let k = -1;
  for (let q = 0; q < n; q++) {
    const fq = input[q] as number;
    if (fq >= 1e11) continue;
    if (k < 0) {
      k = 0;
      v[0] = q;
      z[0] = -Infinity;
      z[1] = Infinity;
      continue;
    }
    let s = 0;
    while (true) {
      const vk = v[k] as number;
      const fvk = input[vk] as number;
      s = (fq + q * q - (fvk + vk * vk)) / (2 * q - 2 * vk);
      if (s <= (z[k] as number) && k > 0) {
        k--;
      } else {
        break;
      }
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  if (k < 0) {
    output.fill(1e12, 0, n);
    return;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while ((z[k + 1] as number) < q) k++;
    const vk = v[k] as number;
    const d = q - vk;
    output[q] = d * d + (input[vk] as number);
  }
}

export function computeExactEuclideanDistanceGrid(
  mask: Uint8Array,
  targetValue: number,
  sx: number,
  sz: number,
): Float32Array {
  const inf = 1e12;
  const total = sx * sz;
  const distSq = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    distSq[i] = (mask[i] as number) === targetValue ? 0 : inf;
  }
  const maxDim = Math.max(sx, sz);
  const fBuf = new Float32Array(maxDim);
  const dBuf = new Float32Array(maxDim);
  const vBuf = new Int32Array(maxDim);
  const zBuf = new Float32Array(maxDim + 1);

  for (let z = 0; z < sz; z++) {
    const row = z * sx;
    for (let x = 0; x < sx; x++) fBuf[x] = distSq[row + x] as number;
    edt1D(fBuf, dBuf, sx, vBuf, zBuf);
    for (let x = 0; x < sx; x++) distSq[row + x] = dBuf[x] as number;
  }

  for (let x = 0; x < sx; x++) {
    for (let z = 0; z < sz; z++) fBuf[z] = distSq[z * sx + x] as number;
    edt1D(fBuf, dBuf, sz, vBuf, zBuf);
    for (let z = 0; z < sz; z++) {
      const val = dBuf[z] as number;
      distSq[z * sx + x] = val > 0 ? Math.sqrt(val) : 0;
    }
  }
  return distSq;
}

export function floodBorderConnectedOcean(
  heights: Float32Array,
  seaY: number,
  sx: number,
  sz: number,
): Uint8Array {
  const count = sx * sz;
  const oceanVisited = new Uint8Array(count);
  const bfsQueue = new Int32Array(count);
  let qHead = 0;
  let qTail = 0;
  const tryEnqueue = (cellIdx: number): void => {
    if ((oceanVisited[cellIdx] ?? 0) === 1) return;
    if ((heights[cellIdx] ?? 0) > seaY) return;
    oceanVisited[cellIdx] = 1;
    bfsQueue[qTail++] = cellIdx;
  };
  for (let x = 0; x < sx; x++) {
    tryEnqueue(x);
    tryEnqueue((sz - 1) * sx + x);
  }
  for (let z = 1; z < sz - 1; z++) {
    tryEnqueue(z * sx);
    tryEnqueue(z * sx + (sx - 1));
  }
  while (qHead < qTail) {
    const curIdx = bfsQueue[qHead++] ?? 0;
    const cx = curIdx % sx;
    const cz = (curIdx - cx) / sx;
    if (cx > 0) tryEnqueue(curIdx - 1);
    if (cx + 1 < sx) tryEnqueue(curIdx + 1);
    if (cz > 0) tryEnqueue(curIdx - sx);
    if (cz + 1 < sz) tryEnqueue(curIdx + sx);
  }
  return oceanVisited;
}

export interface DilatedHydrologyOutputs {
  waterField513: Float32Array;
  waterPreset513: Uint8Array;
  sediment513: Uint8Array;
  capillaryMoisture513: Float32Array;
  wetMask513: Uint8Array;
}

export function finalizeDilatedWaterAndSedimentFields(params: {
  heights: Float32Array;
  waterSurfaceY: Float32Array;
  flowVx: Float32Array;
  flowVz: Float32Array;
  presetWeights: Float32Array;
  riverInfluenceMask: Float32Array;
  lakeInfluenceMask: Float32Array;
  deltaFanMask: Float32Array;
  deltaFanZone?: Float32Array | undefined;
  ocean: OceanConfig;
  domain: TerrainDomainBounds;
}): DilatedHydrologyOutputs {
  const {
    heights,
    waterSurfaceY,
    flowVx,
    flowVz,
    presetWeights,
    riverInfluenceMask,
    lakeInfluenceMask,
    deltaFanMask,
    deltaFanZone,
    ocean,
    domain,
  } = params;
  const { samplesX: sx, samplesZ: sz, extentX: ex, extentZ: ez } = domain;
  const count = sx * sz;
  const dxM = ex / (sx - 1);
  const dzM = ez / (sz - 1);
  const cellM = 0.5 * (dxM + dzM);

  const wetMask513 = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const wy = waterSurfaceY[i] ?? DRY_NO_WATER_SURFACE_Y;
    const ty = heights[i] ?? 0;
    if (wy > DRY_NO_WATER_SURFACE_Y + 1.0 && wy > ty) {
      wetMask513[i] = 1;
    } else {
      waterSurfaceY[i] = DRY_NO_WATER_SURFACE_Y;
      flowVx[i] = 0;
      flowVz[i] = 0;
    }
  }

  const distToDryCells = computeExactEuclideanDistanceGrid(wetMask513, 0, sx, sz);
  const distToWetCells = computeExactEuclideanDistanceGrid(wetMask513, 1, sx, sz);
  const shoreSignedDist = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const isWet = (wetMask513[i] ?? 0) === 1;
    const rawDistM = isWet
      ? -Math.max(0.15, ((distToDryCells[i] ?? 0) - 0.5) * cellM)
      : Math.max(0.15, ((distToWetCells[i] ?? 0) - 0.5) * cellM);
    shoreSignedDist[i] = clamp(rawDistM, -MAX_SHORE_SIGNED_DIST_M, MAX_SHORE_SIGNED_DIST_M);
  }

  const validMask = new Uint8Array(wetMask513);
  const curWaterY = waterSurfaceY;
  const curVx = flowVx;
  const curVz = flowVz;
  const curPreset = presetWeights;

  const invSqr2 = Math.SQRT1_2;
  const offDx = new Int8Array([-1, 1, 0, 0, -1, 1, -1, 1]);
  const offDz = new Int8Array([0, 0, -1, 1, -1, -1, 1, 1]);
  const offW = new Float32Array([1, 1, 1, 1, invSqr2, invSqr2, invSqr2, invSqr2]);

  const queuedMask = new Uint8Array(count);
  let frontier = new Int32Array(count);
  let nextFrontier = new Int32Array(count);
  let frontierLen = 0;

  for (let z = 0; z < sz; z++) {
    const zC = z * sx;
    for (let x = 0; x < sx; x++) {
      const idx = zC + x;
      if ((validMask[idx] as number) === 1) continue;
      const hasWetNeighbor =
        (x > 0 && (validMask[idx - 1] as number) === 1) ||
        (x + 1 < sx && (validMask[idx + 1] as number) === 1) ||
        (z > 0 && (validMask[idx - sx] as number) === 1) ||
        (z + 1 < sz && (validMask[idx + sx] as number) === 1) ||
        (x > 0 && z > 0 && (validMask[idx - sx - 1] as number) === 1) ||
        (x + 1 < sx && z > 0 && (validMask[idx - sx + 1] as number) === 1) ||
        (x > 0 && z + 1 < sz && (validMask[idx + sx - 1] as number) === 1) ||
        (x + 1 < sx && z + 1 < sz && (validMask[idx + sx + 1] as number) === 1);
      if (hasWetNeighbor) {
        queuedMask[idx] = 1;
        frontier[frontierLen++] = idx;
      }
    }
  }

  const accIdx = new Int32Array(count);
  const accY = new Float32Array(count);
  const accVx = new Float32Array(count);
  const accVz = new Float32Array(count);
  const accP0 = new Float32Array(count);
  const accP1 = new Float32Array(count);
  const accP2 = new Float32Array(count);
  const accP3 = new Float32Array(count);

  for (let pass = 0; pass < DILATION_PASS_COUNT && frontierLen > 0; pass++) {
    let acceptedLen = 0;
    for (let f = 0; f < frontierLen; f++) {
      const idx = frontier[f] as number;
      if ((validMask[idx] as number) === 1) continue;
      const x = idx % sx;
      const z = (idx - x) / sx;
      let wSum = 0;
      let ySum = 0;
      let vxSum = 0;
      let vzSum = 0;
      let p0 = 0;
      let p1 = 0;
      let p2 = 0;
      let p3 = 0;
      for (let d = 0; d < 8; d++) {
        const nx = x + (offDx[d] as number);
        const nz = z + (offDz[d] as number);
        if (nx < 0 || nx >= sx || nz < 0 || nz >= sz) continue;
        const nIdx = nz * sx + nx;
        if ((validMask[nIdx] as number) === 0) continue;
        const weight = offW[d] as number;
        wSum += weight;
        ySum += (curWaterY[nIdx] as number) * weight;
        vxSum += (curVx[nIdx] as number) * weight;
        vzSum += (curVz[nIdx] as number) * weight;
        const n4 = nIdx * 4;
        p0 += (curPreset[n4] as number) * weight;
        p1 += (curPreset[n4 + 1] as number) * weight;
        p2 += (curPreset[n4 + 2] as number) * weight;
        p3 += (curPreset[n4 + 3] as number) * weight;
      }
      if (wSum > 0) {
        const invW = 1 / wSum;
        const avgWaterY = ySum * invW;
        const cellH = heights[idx] as number;
        const cellShoreDistM = shoreSignedDist[idx] as number;
        if (cellH >= avgWaterY || cellShoreDistM <= 14.0) {
          accIdx[acceptedLen] = idx;
          accY[acceptedLen] =
            cellH >= avgWaterY
              ? avgWaterY
              : Math.min(avgWaterY, cellH - 0.02 - 0.22 * Math.max(0, cellShoreDistM));
          accVx[acceptedLen] = vxSum * invW * 0.88;
          accVz[acceptedLen] = vzSum * invW * 0.88;
          accP0[acceptedLen] = p0 * invW;
          accP1[acceptedLen] = p1 * invW;
          accP2[acceptedLen] = p2 * invW;
          accP3[acceptedLen] = p3 * invW;
          acceptedLen++;
        }
      }
    }

    let nextFrontierLen = 0;
    for (let a = 0; a < acceptedLen; a++) {
      const idx = accIdx[a] as number;
      validMask[idx] = 1;
      curWaterY[idx] = accY[a] as number;
      curVx[idx] = accVx[a] as number;
      curVz[idx] = accVz[a] as number;
      const o4 = idx * 4;
      curPreset[o4] = accP0[a] as number;
      curPreset[o4 + 1] = accP1[a] as number;
      curPreset[o4 + 2] = accP2[a] as number;
      curPreset[o4 + 3] = accP3[a] as number;
    }
    if (pass + 1 < DILATION_PASS_COUNT) {
      for (let a = 0; a < acceptedLen; a++) {
        const idx = accIdx[a] as number;
        const x = idx % sx;
        const z = (idx - x) / sx;
        for (let d = 0; d < 8; d++) {
          const nx = x + (offDx[d] as number);
          const nz = z + (offDz[d] as number);
          if (nx < 0 || nx >= sx || nz < 0 || nz >= sz) continue;
          const nIdx = nz * sx + nx;
          if ((validMask[nIdx] as number) === 1 || (queuedMask[nIdx] as number) === 1) continue;
          queuedMask[nIdx] = 1;
          nextFrontier[nextFrontierLen++] = nIdx;
        }
      }
    }
    const swap = frontier;
    frontier = nextFrontier;
    nextFrontier = swap;
    frontierLen = nextFrontierLen;
  }

  const waterField513 = new Float32Array(count * 4);
  const waterPreset513 = new Uint8Array(count * 4);
  const sediment513 = new Uint8Array(count * 4);
  const capillaryMoisture513 = new Float32Array(count);
  const defaultOceanCh = waterPresetIdToChannel(ocean.opticalPreset);
  const coastalBeachW = Math.max(4.0, ocean.coastalBeachWidthM);

  const inv2Dx = 1 / (2 * dxM);
  const inv2Dz = 1 / (2 * dzM);
  const radToDeg = 180 / Math.PI;
  const baseMaxSedDistM = Math.max(coastalBeachW, 18.0);
  const fanMaxSedDistM = Math.max(coastalBeachW, 56.0);

  for (let z = 0; z < sz; z++) {
    const zP = (z > 0 ? z - 1 : 0) * sx;
    const zC = z * sx;
    const zN = (z + 1 < sz ? z + 1 : sz - 1) * sx;
    for (let x = 0; x < sx; x++) {
      const idx = zC + x;
      const o4 = idx * 4;
      const vx = curVx[idx] as number;
      const vz = curVz[idx] as number;
      const wy = curWaterY[idx] as number;
      const h = heights[idx] as number;

      let sd = shoreSignedDist[idx] as number;
      const isWet = (wetMask513[idx] as number) === 1;
      const needSubCell =
        (isWet && (distToDryCells[idx] as number) <= 1.5) ||
        (!isWet && (distToWetCells[idx] as number) <= 1.5 && wy > DRY_NO_WATER_SURFACE_Y + 1.0);
      const deltaFan = deltaFanMask[idx] as number;
      const maxSedDistM = deltaFan > 0.05 ? fanMaxSedDistM : baseMaxSedDistM;
      const needSed = ((validMask[idx] as number) === 1 || deltaFan > 0.08) && sd <= maxSedDistM;

      let slope = 0;
      if (needSubCell || needSed) {
        const hL = heights[zC + (x > 0 ? x - 1 : 0)] as number;
        const hR = heights[zC + (x + 1 < sx ? x + 1 : sx - 1)] as number;
        const hU = heights[zP + x] as number;
        const hD = heights[zN + x] as number;
        const gdx = (hR - hL) * inv2Dx;
        const gdz = (hD - hU) * inv2Dz;
        slope = Math.sqrt(gdx * gdx + gdz * gdz);
        if (needSubCell) {
          const subCellM = clamp(Math.abs(wy - h) / Math.max(0.18, slope), 0.12, cellM);
          const absRaw = Math.abs(sd);
          const refined = Math.max(0.12, Math.min(absRaw, subCellM * 0.72 + absRaw * 0.28));
          sd = isWet ? -refined : refined;
          shoreSignedDist[idx] = sd;
        }
      }

      waterField513[o4] = vx;
      waterField513[o4 + 1] = vz;
      waterField513[o4 + 2] = wy;
      waterField513[o4 + 3] = sd;

      const pw0 = curPreset[o4] as number;
      const pw1 = curPreset[o4 + 1] as number;
      const pw2 = curPreset[o4 + 2] as number;
      const pw3 = curPreset[o4 + 3] as number;
      const pSum = pw0 + pw1 + pw2 + pw3;
      if (pSum > 1e-5) {
        const invP = 255 / pSum;
        waterPreset513[o4] = Math.round(pw0 * invP);
        waterPreset513[o4 + 1] = Math.round(pw1 * invP);
        waterPreset513[o4 + 2] = Math.round(pw2 * invP);
        waterPreset513[o4 + 3] = Math.round(pw3 * invP);
      } else {
        waterPreset513[o4 + defaultOceanCh] = 255;
      }

      if (sd > 0 && sd < 24.0) {
        capillaryMoisture513[idx] =
          0.32 *
          Math.exp(-sd * 0.1) *
          smoothstep(0.5, 3.5, sd) *
          (1.0 - smoothstep(18.0, 24.0, sd));
      }

      if (!needSed) continue;

      const riverBand = riverInfluenceMask[idx] as number;
      const lakeBand = lakeInfluenceMask[idx] as number;
      if (
        isWet &&
        sd < -24.0 &&
        deltaFan <= 1e-4 &&
        riverBand <= 1e-4 &&
        lakeBand <= 1e-4 &&
        wy - h > 6.0 &&
        vx * vx + vz * vz <= 0.02
      ) {
        if (slope <= 0.286) {
          sediment513[o4] = 0;
          sediment513[o4 + 1] = 0;
          sediment513[o4 + 2] = 255;
          sediment513[o4 + 3] = 255;
        } else {
          const deepSlopeDeg = Math.atan(slope) * radToDeg;
          const deepCliff = 1.0 - smoothstep(20.0, 29.0, deepSlopeDeg);
          const deepSilt = (1.0 - smoothstep(16.0, 28.0, deepSlopeDeg)) * deepCliff;
          if (deepSilt > 0.01) {
            sediment513[o4] = 0;
            sediment513[o4 + 1] = 0;
            sediment513[o4 + 2] = 255;
            sediment513[o4 + 3] = Math.round(deepSilt * 255);
          }
        }
        continue;
      }

      const fanRadial = deltaFanZone ? (deltaFanZone[idx] as number) : 0;
      const slopeDeg = Math.atan(slope) * radToDeg;
      const depthM = wy > DRY_NO_WATER_SURFACE_Y + 1.0 ? wy - h : -Math.max(0, h - ocean.seaLevelM);
      const aboveWaterM = -depthM;
      const flowSpeed = Math.sqrt(vx * vx + vz * vz);

      const cliffRockMask = 1.0 - smoothstep(20.0, 29.0, slopeDeg);
      const beachSlopeMask = 1.0 - smoothstep(11.5, 19.5, slopeDeg);
      const shoreVertEnvelope = 1.0 - smoothstep(0.45, 3.2, aboveWaterM);
      const oceanBandReach = ocean.enabled ? 1.0 - smoothstep(0, coastalBeachW, sd) : 0.0;
      const shoreReach = Math.max(
        oceanBandReach,
        lakeBand * (1.0 - smoothstep(0, 12.5, sd)),
        riverBand * (1.0 - smoothstep(0, 10.5, sd)),
        deltaFan * 0.96,
      );

      const fanPebbleBoost =
        deltaFan *
        Math.max(
          (1.0 - smoothstep(0.2, 0.54, fanRadial)) * (1.0 - smoothstep(1.6, 3.2, depthM)),
          smoothstep(0.28, 0.62, flowSpeed) * (1.0 - smoothstep(0.55, 0.85, fanRadial)),
        );
      const fanSandBoost =
        deltaFan *
        smoothstep(0.24, 0.46, fanRadial) *
        (1.0 - smoothstep(0.74, 0.92, fanRadial)) *
        (1.0 - smoothstep(0.95, 1.9, depthM)) *
        (1.0 - smoothstep(0.48, 0.96, flowSpeed));
      const fanSiltBoost =
        deltaFan *
        smoothstep(0.68, 0.86, fanRadial) *
        smoothstep(0.75, 1.7, depthM) *
        (1.0 - smoothstep(0.32, 0.72, flowSpeed));

      const sandScore =
        beachSlopeMask *
        shoreVertEnvelope *
        Math.max(
          (1.0 - smoothstep(0.2, 0.58, flowSpeed)) *
            (1.0 - smoothstep(1.4, 3.0, depthM)) *
            Math.max(oceanBandReach, lakeBand * 0.95),
          fanSandBoost * 1.35,
        );
      const pebbleScore =
        cliffRockMask *
        shoreVertEnvelope *
        Math.max(
          smoothstep(0.22, 0.52, flowSpeed),
          riverBand * (1.0 - smoothstep(2.2, 4.2, depthM)),
          fanPebbleBoost * 1.45,
        );
      const siltScore =
        (1.0 - smoothstep(16.0, 28.0, slopeDeg)) *
        Math.max(
          smoothstep(1.15, 2.5, depthM) * (1.0 - smoothstep(0.16, 0.36, flowSpeed)),
          fanSiltBoost * 1.5,
        );

      const rawSum = sandScore + pebbleScore + siltScore;
      const totalBlend = clamp01(
        rawSum *
          cliffRockMask *
          Math.max(shoreReach, smoothstep(-0.35, 0.35, depthM)) *
          shoreVertEnvelope,
      );

      if (totalBlend > 0.01 && rawSum > 1e-5) {
        const invRaw = 255 / rawSum;
        sediment513[o4] = Math.round(sandScore * invRaw);
        sediment513[o4 + 1] = Math.round(pebbleScore * invRaw);
        sediment513[o4 + 2] = Math.round(siltScore * invRaw);
        sediment513[o4 + 3] = Math.round(totalBlend * 255);
      }
    }
  }

  return { waterField513, waterPreset513, sediment513, capillaryMoisture513, wetMask513 };
}
