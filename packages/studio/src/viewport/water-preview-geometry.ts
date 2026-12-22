import {
  BufferGeometry,
  Float32BufferAttribute,
  LineDashedMaterial,
  LineSegments,
  Vector3,
} from 'three/webgpu';

export interface PreviewRiverNode {
  readonly xzM: readonly [number, number];
  readonly halfWidthM: number;
  readonly depthM: number;
  readonly elevationOffsetM: number;
}

export interface SampledRiverPoint {
  readonly x: number;
  readonly z: number;
  readonly y: number;
  readonly tx: number;
  readonly tz: number;
  readonly halfWidthM: number;
  readonly speedMps: number;
  readonly arcLengthM: number;
}

export const FLOW_SPEED_SLOW_THRESHOLD_MPS = 0.8;
export const FLOW_SPEED_RAPID_THRESHOLD_MPS = 1.8;

export const FLOW_COLOR_SLOW_HEX = 0x38bdf8;
export const FLOW_COLOR_MODERATE_HEX = 0xf59e0b;
export const FLOW_COLOR_RAPID_HEX = 0xf8fafc;

export function classifyFlowSpeedColorHex(speedMps: number): number {
  if (speedMps > FLOW_SPEED_RAPID_THRESHOLD_MPS) return FLOW_COLOR_RAPID_HEX;
  if (speedMps >= FLOW_SPEED_SLOW_THRESHOLD_MPS) return FLOW_COLOR_MODERATE_HEX;
  return FLOW_COLOR_SLOW_HEX;
}

function catmullRomCentripetalSegment(
  p0: readonly [number, number],
  p1: readonly [number, number],
  p2: readonly [number, number],
  p3: readonly [number, number],
  tNorm: number,
): [number, number] {
  const alpha = 0.5;
  const distPow = (a: readonly [number, number], b: readonly [number, number]): number => {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return Math.pow(Math.max(d, 1e-4), alpha);
  };
  const t0 = 0;
  const t1 = t0 + distPow(p0, p1);
  const t2 = t1 + distPow(p1, p2);
  const t3 = t2 + distPow(p2, p3);
  const t = t1 + (t2 - t1) * tNorm;

  const lerpPt = (
    a: readonly [number, number],
    b: readonly [number, number],
    ta: number,
    tb: number,
  ): [number, number] => {
    const denom = tb - ta;
    if (Math.abs(denom) < 1e-6) return [a[0], a[1]];
    const w0 = (tb - t) / denom;
    const w1 = (t - ta) / denom;
    return [a[0] * w0 + b[0] * w1, a[1] * w0 + b[1] * w1];
  };

  const a1 = lerpPt(p0, p1, t0, t1);
  const a2 = lerpPt(p1, p2, t1, t2);
  const a3 = lerpPt(p2, p3, t2, t3);
  const b1 = lerpPt(a1, a2, t0, t2);
  const b2 = lerpPt(a2, a3, t1, t3);
  return lerpPt(b1, b2, t1, t2);
}

export function sampleCentripetalCatmullRom(
  pointsXzM: ReadonlyArray<readonly [number, number]>,
  closed: boolean,
  subdivisionsPerSegment = 10,
): Array<[number, number]> {
  const count = pointsXzM.length;
  if (count === 0) return [];
  if (count === 1) {
    const first = pointsXzM[0];
    return first ? [[first[0], first[1]]] : [];
  }
  if (count === 2) {
    const a = pointsXzM[0];
    const b = pointsXzM[1];
    if (!a || !b) return [];
    const out: Array<[number, number]> = [];
    for (let s = 0; s <= subdivisionsPerSegment; s += 1) {
      const f = s / subdivisionsPerSegment;
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
    }
    return out;
  }

  const out: Array<[number, number]> = [];
  const segCount = closed ? count : count - 1;
  const getPoint = (idx: number): readonly [number, number] => {
    if (closed) {
      const wrapped = ((idx % count) + count) % count;
      return pointsXzM[wrapped] ?? [0, 0];
    }
    if (idx < 0) {
      const p0 = pointsXzM[0] ?? [0, 0];
      const p1 = pointsXzM[1] ?? p0;
      return [p0[0] * 2 - p1[0], p0[1] * 2 - p1[1]];
    }
    if (idx >= count) {
      const pn = pointsXzM[count - 1] ?? [0, 0];
      const pm = pointsXzM[count - 2] ?? pn;
      return [pn[0] * 2 - pm[0], pn[1] * 2 - pm[1]];
    }
    return pointsXzM[idx] ?? [0, 0];
  };

  for (let seg = 0; seg < segCount; seg += 1) {
    const p0 = getPoint(seg - 1);
    const p1 = getPoint(seg);
    const p2 = getPoint(seg + 1);
    const p3 = getPoint(seg + 2);
    const maxStep =
      !closed && seg === segCount - 1 ? subdivisionsPerSegment : subdivisionsPerSegment - 1;
    for (let s = 0; s <= maxStep; s += 1) {
      out.push(catmullRomCentripetalSegment(p0, p1, p2, p3, s / subdivisionsPerSegment));
    }
  }
  return out;
}

export function pointInPolygonXz(
  x: number,
  z: number,
  polygon: ReadonlyArray<readonly [number, number]>,
): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pi = polygon[i];
    const pj = polygon[j];
    if (!pi || !pj) continue;
    const intersect =
      pi[1] > z !== pj[1] > z &&
      x < ((pj[0] - pi[0]) * (z - pi[1])) / (pj[1] - pi[1] + 1e-12) + pi[0];
    if (intersect) inside = !inside;
  }
  return inside;
}

export function computePolygonCentroidXz(
  polygon: ReadonlyArray<readonly [number, number]>,
): [number, number] {
  if (polygon.length === 0) return [0, 0];
  let sx = 0;
  let sz = 0;
  for (const [x, z] of polygon) {
    sx += x;
    sz += z;
  }
  return [sx / polygon.length, sz / polygon.length];
}

export function findClosestSegmentInsertion(
  x: number,
  z: number,
  points: ReadonlyArray<readonly [number, number]>,
  closed: boolean,
): { segmentIndex: number; distanceM: number; projectedXz: [number, number] } | null {
  const count = points.length;
  if (count < 2) return null;
  const segCount = closed ? count : count - 1;
  let bestIndex = -1;
  let bestDistSq = Infinity;
  let bestProj: [number, number] = [x, z];

  for (let i = 0; i < segCount; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % count];
    if (!a || !b) continue;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const lenSq = dx * dx + dz * dz;
    const t =
      lenSq > 1e-6 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / lenSq)) : 0;
    const px = a[0] + dx * t;
    const pz = a[1] + dz * t;
    const dSq = (x - px) ** 2 + (z - pz) ** 2;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIndex = i;
      bestProj = [px, pz];
    }
  }

  if (bestIndex < 0) return null;
  return { segmentIndex: bestIndex, distanceM: Math.sqrt(bestDistSq), projectedXz: bestProj };
}

export function buildClosedBasinPreviewGeometry(
  pointsXzM: ReadonlyArray<readonly [number, number]>,
  surfaceElevationM: number,
): BufferGeometry | null {
  const ring = sampleCentripetalCatmullRom(pointsXzM, true, 8);
  if (ring.length < 3) return null;
  const [cx, cz] = computePolygonCentroidXz(ring);
  const positions: number[] = [];
  const indices: number[] = [];

  positions.push(cx, surfaceElevationM, cz);
  for (const [x, z] of ring) {
    positions.push(x, surfaceElevationM, z);
  }
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const curr = i + 1;
    const next = ((i + 1) % n) + 1;
    indices.push(0, curr, next);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function sampleRiverPreviewCurve(params: {
  nodes: ReadonlyArray<PreviewRiverNode>;
  minHydraulicSlope: number;
  incisionDepthM: number;
  flowSpeedScale: number;
  sampleTerrainHeight: (x: number, z: number) => number;
  confluenceElevationM?: number | undefined;
  subdivisionsPerSegment?: number | undefined;
}): SampledRiverPoint[] {
  const {
    nodes,
    minHydraulicSlope,
    incisionDepthM,
    flowSpeedScale,
    sampleTerrainHeight,
    confluenceElevationM,
  } = params;
  const subdivisions = params.subdivisionsPerSegment ?? 10;
  if (nodes.length < 2) return [];

  const rawPoints = nodes.map((n) => n.xzM);
  const dense = sampleCentripetalCatmullRom(rawPoints, false, subdivisions);
  if (dense.length < 2) return [];

  const segCount = nodes.length - 1;
  const result: Array<{
    x: number;
    z: number;
    y: number;
    tx: number;
    tz: number;
    halfWidthM: number;
    depthM: number;
    arcLengthM: number;
    speedMps: number;
  }> = [];

  let cumulativeArcM = 0;
  let prevWaterY = Infinity;

  for (let i = 0; i < dense.length; i += 1) {
    const pt = dense[i];
    if (!pt) continue;
    const prevPt = dense[Math.max(0, i - 1)] ?? pt;
    const nextPt = dense[Math.min(dense.length - 1, i + 1)] ?? pt;
    const stepLen = i === 0 ? 0 : Math.hypot(pt[0] - prevPt[0], pt[1] - prevPt[1]);
    cumulativeArcM += stepLen;

    const u = (i / (dense.length - 1)) * segCount;
    const segIdx = Math.min(segCount - 1, Math.floor(u));
    const localT = Math.max(0, Math.min(1, u - segIdx));
    const nodeA = nodes[segIdx] ?? nodes[0];
    const nodeB = nodes[Math.min(nodes.length - 1, segIdx + 1)] ?? nodeA;
    if (!nodeA || !nodeB) continue;

    const halfWidthM = nodeA.halfWidthM + (nodeB.halfWidthM - nodeA.halfWidthM) * localT;
    const depthM = nodeA.depthM + (nodeB.depthM - nodeA.depthM) * localT;
    const elevOff =
      nodeA.elevationOffsetM + (nodeB.elevationOffsetM - nodeA.elevationOffsetM) * localT;
    const rawH = sampleTerrainHeight(pt[0], pt[1]);
    const targetY = rawH - incisionDepthM + elevOff;
    const waterY = i === 0 ? targetY : Math.min(prevWaterY - minHydraulicSlope * stepLen, targetY);
    prevWaterY = waterY;

    const dx = nextPt[0] - prevPt[0];
    const dz = nextPt[1] - prevPt[1];
    const tLen = Math.hypot(dx, dz) || 1;
    result.push({
      x: pt[0],
      z: pt[1],
      y: waterY,
      tx: dx / tLen,
      tz: dz / tLen,
      halfWidthM,
      depthM,
      arcLengthM: cumulativeArcM,
      speedMps: 0.4,
    });
  }

  if (confluenceElevationM !== undefined && result.length >= 2) {
    const tailBlendLengthM = Math.min(45, cumulativeArcM * 0.35);
    const tailStartArc = cumulativeArcM - tailBlendLengthM;
    for (const item of result) {
      if (item.arcLengthM >= tailStartArc && tailBlendLengthM > 1e-3) {
        const blend = (item.arcLengthM - tailStartArc) / tailBlendLengthM;
        const smooth = blend * blend * (3 - 2 * blend);
        item.y = item.y + (confluenceElevationM - item.y) * smooth;
      }
    }
  }

  for (let i = 0; i < result.length; i += 1) {
    const curr = result[i];
    const prev = result[Math.max(0, i - 1)];
    const next = result[Math.min(result.length - 1, i + 1)];
    if (!curr || !prev || !next) continue;
    const ds = Math.max(0.5, next.arcLengthM - prev.arcLengthM);
    const slope = Math.max(minHydraulicSlope, (prev.y - next.y) / ds);
    const widthM = Math.max(1.0, curr.halfWidthM * 2);
    const depthM = Math.max(0.15, curr.depthM);
    const hydraulicRadius = (widthM * depthM) / (widthM + 2 * depthM);
    const manningN = 0.042;
    const speedMps =
      (1 / manningN) * Math.pow(hydraulicRadius, 2 / 3) * Math.sqrt(slope) * flowSpeedScale;
    curr.speedMps = Math.max(0.15, Math.min(4.5, speedMps));
  }

  return result;
}

export function buildRiverRibbonPreviewGeometry(
  samples: ReadonlyArray<SampledRiverPoint>,
  yLiftM = 0.16,
): BufferGeometry | null {
  if (samples.length < 2) return null;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (!s) continue;
    const nx = -s.tz;
    const nz = s.tx;
    const y = s.y + yLiftM;
    positions.push(s.x + nx * s.halfWidthM, y, s.z + nz * s.halfWidthM);
    positions.push(s.x - nx * s.halfWidthM, y, s.z - nz * s.halfWidthM);
    if (i < samples.length - 1) {
      const base = i * 2;
      indices.push(base, base + 1, base + 2);
      indices.push(base + 1, base + 3, base + 2);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export interface RiverFlowChevronBatch {
  readonly slowPositions: number[];
  readonly moderatePositions: number[];
  readonly rapidPositions: number[];
}

export function buildRiverFlowChevrons(
  samples: ReadonlyArray<SampledRiverPoint>,
  scrollPhaseSec: number,
  spacingM = 11,
  yLiftM = 0.42,
): RiverFlowChevronBatch {
  const batch: RiverFlowChevronBatch = {
    slowPositions: [],
    moderatePositions: [],
    rapidPositions: [],
  };
  if (samples.length < 2) return batch;
  const totalLen = samples[samples.length - 1]?.arcLengthM ?? 0;
  if (totalLen < 3) return batch;

  const sampleAtArc = (targetArc: number): SampledRiverPoint | null => {
    let lo = 0;
    let hi = samples.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const item = samples[mid];
      if (!item || item.arcLengthM < targetArc) lo = mid + 1;
      else hi = mid;
    }
    return samples[lo] ?? null;
  };

  const firstSample = samples[0];
  const avgSpeed =
    samples.reduce((acc, s) => acc + s.speedMps, 0) / Math.max(1, samples.length) ||
    firstSample?.speedMps ||
    0.8;
  const scrollOffset =
    (((scrollPhaseSec * Math.max(0.6, avgSpeed) * 2.2) % spacingM) + spacingM) % spacingM;

  for (let arc = scrollOffset; arc < totalLen - 1.5; arc += spacingM) {
    const s = sampleAtArc(arc);
    if (!s) continue;
    const nx = -s.tz;
    const nz = s.tx;
    const wing = Math.max(0.9, Math.min(3.8, s.halfWidthM * 0.42));
    const back = wing * 1.15;
    const y = s.y + yLiftM;

    const targetList =
      s.speedMps > FLOW_SPEED_RAPID_THRESHOLD_MPS
        ? batch.rapidPositions
        : s.speedMps >= FLOW_SPEED_SLOW_THRESHOLD_MPS
          ? batch.moderatePositions
          : batch.slowPositions;

    for (let k = -1; k <= 1; k += 1) {
      const shift = k * wing * 0.65;
      const tipX = s.x + s.tx * shift;
      const tipZ = s.z + s.tz * shift;
      const leftX = tipX - s.tx * back + nx * wing;
      const leftZ = tipZ - s.tz * back + nz * wing;
      const rightX = tipX - s.tx * back - nx * wing;
      const rightZ = tipZ - s.tz * back - nz * wing;

      targetList.push(leftX, y, leftZ, tipX, y, tipZ);
      targetList.push(rightX, y, rightZ, tipX, y, tipZ);
    }
  }

  return batch;
}

export function buildOceanAirWallBoundaryLine(
  halfExtentM: number,
  seaLevelM: number,
): LineSegments {
  const bottomY = seaLevelM - 4;
  const topY = seaLevelM + 48;
  const e = halfExtentM;
  const corners: ReadonlyArray<readonly [number, number]> = [
    [-e, -e],
    [e, -e],
    [e, e],
    [-e, e],
  ];
  const coords: number[] = [];

  for (let i = 0; i < 4; i += 1) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    if (!a || !b) continue;
    coords.push(a[0], bottomY, a[1], b[0], bottomY, b[1]);
    coords.push(a[0], topY, a[1], b[0], topY, b[1]);
    coords.push(a[0], bottomY, a[1], a[0], topY, a[1]);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(coords, 3));
  const material = new LineDashedMaterial({
    color: 0x38bdf8,
    dashSize: 16,
    gapSize: 10,
    transparent: true,
    opacity: 0.82,
    depthTest: false,
  });
  const lines = new LineSegments(geometry, material);
  lines.computeLineDistances();
  lines.name = 'StudioOceanAirWallBoundary';
  return lines;
}

export function computeNodeLateralNormalXz(
  nodes: ReadonlyArray<readonly [number, number]>,
  nodeIndex: number,
): [number, number] {
  const count = nodes.length;
  if (count < 2) return [1, 0];
  const prev = nodes[Math.max(0, nodeIndex - 1)];
  const next = nodes[Math.min(count - 1, nodeIndex + 1)];
  if (!prev || !next) return [1, 0];
  const dx = next[0] - prev[0];
  const dz = next[1] - prev[1];
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) return [1, 0];
  return [-dz / len, dx / len];
}

export function projectPointOntoAxisDistance(
  originX: number,
  originZ: number,
  axisX: number,
  axisZ: number,
  pointX: number,
  pointZ: number,
): number {
  return (pointX - originX) * axisX + (pointZ - originZ) * axisZ;
}

export function buildRingPolygonPointsXz(
  centerX: number,
  centerZ: number,
  radiusXM: number,
  radiusZM: number,
  vertexCount = 6,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < vertexCount; i += 1) {
    const angle = (i / vertexCount) * Math.PI * 2;
    out.push([
      Math.round((centerX + Math.cos(angle) * radiusXM) * 10) / 10,
      Math.round((centerZ + Math.sin(angle) * radiusZM) * 10) / 10,
    ]);
  }
  return out;
}

export function computePointsBoundingSphere(
  pointsXzM: ReadonlyArray<readonly [number, number]>,
  getY: (x: number, z: number) => number,
): { center: Vector3; radius: number } | null {
  if (pointsXzM.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of pointsXzM) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const radius = Math.max(10, Math.hypot(maxX - minX, maxZ - minZ) * 0.58);
  return { center: new Vector3(cx, getY(cx, cz), cz), radius };
}

export interface PreviewConstraintNode {
  readonly xzM: readonly [number, number];
  readonly elevationM: number;
  readonly halfWidthM: number;
}

export interface SampledConstraintPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly tx: number;
  readonly tz: number;
  readonly halfWidthM: number;
}

type QuadTuple = readonly [number, number, number, number];

function catmullRomCentripetalQuadSegment(
  p0: QuadTuple,
  p1: QuadTuple,
  p2: QuadTuple,
  p3: QuadTuple,
  tNorm: number,
): [number, number, number, number] {
  const alpha = 0.5;
  const distPow = (a: QuadTuple, b: QuadTuple): number => {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return Math.pow(Math.max(d, 1e-4), alpha);
  };
  const t0 = 0;
  const t1 = t0 + distPow(p0, p1);
  const t2 = t1 + distPow(p1, p2);
  const t3 = t2 + distPow(p2, p3);
  const t = t1 + (t2 - t1) * tNorm;

  const lerpQuad = (
    a: QuadTuple,
    b: QuadTuple,
    ta: number,
    tb: number,
  ): [number, number, number, number] => {
    const denom = tb - ta;
    if (Math.abs(denom) < 1e-6) return [a[0], a[1], a[2], a[3]];
    const w0 = (tb - t) / denom;
    const w1 = (t - ta) / denom;
    return [
      a[0] * w0 + b[0] * w1,
      a[1] * w0 + b[1] * w1,
      a[2] * w0 + b[2] * w1,
      a[3] * w0 + b[3] * w1,
    ];
  };

  const a1 = lerpQuad(p0, p1, t0, t1);
  const a2 = lerpQuad(p1, p2, t1, t2);
  const a3 = lerpQuad(p2, p3, t2, t3);
  const b1 = lerpQuad(a1, a2, t0, t2);
  const b2 = lerpQuad(a2, a3, t1, t3);
  return lerpQuad(b1, b2, t1, t2);
}

export function sampleConstraintRibbonCurve(
  nodes: ReadonlyArray<PreviewConstraintNode>,
  subdivisionsPerSegment = 10,
): SampledConstraintPoint[] {
  const count = nodes.length;
  if (count < 2) return [];

  const quads: Array<[number, number, number, number]> = nodes.map((n) => [
    n.xzM[0],
    n.xzM[1],
    n.elevationM,
    n.halfWidthM,
  ]);
  const dense: Array<[number, number, number, number]> = [];

  if (count === 2) {
    const a = quads[0];
    const b = quads[1];
    if (!a || !b) return [];
    for (let s = 0; s <= subdivisionsPerSegment; s += 1) {
      const f = s / subdivisionsPerSegment;
      dense.push([
        a[0] + (b[0] - a[0]) * f,
        a[1] + (b[1] - a[1]) * f,
        a[2] + (b[2] - a[2]) * f,
        a[3] + (b[3] - a[3]) * f,
      ]);
    }
  } else {
    const getQuad = (idx: number): QuadTuple => {
      if (idx < 0) {
        const p0 = quads[0] ?? [0, 0, 0, 4];
        const p1 = quads[1] ?? p0;
        return [p0[0] * 2 - p1[0], p0[1] * 2 - p1[1], p0[2] * 2 - p1[2], p0[3]];
      }
      if (idx >= count) {
        const pn = quads[count - 1] ?? [0, 0, 0, 4];
        const pm = quads[count - 2] ?? pn;
        return [pn[0] * 2 - pm[0], pn[1] * 2 - pm[1], pn[2] * 2 - pm[2], pn[3]];
      }
      return quads[idx] ?? [0, 0, 0, 4];
    };

    const segCount = count - 1;
    for (let seg = 0; seg < segCount; seg += 1) {
      const p0 = getQuad(seg - 1);
      const p1 = getQuad(seg);
      const p2 = getQuad(seg + 1);
      const p3 = getQuad(seg + 2);
      const maxStep = seg === segCount - 1 ? subdivisionsPerSegment : subdivisionsPerSegment - 1;
      for (let s = 0; s <= maxStep; s += 1) {
        dense.push(catmullRomCentripetalQuadSegment(p0, p1, p2, p3, s / subdivisionsPerSegment));
      }
    }
  }

  const out: SampledConstraintPoint[] = [];
  for (let i = 0; i < dense.length; i += 1) {
    const cur = dense[i];
    if (!cur) continue;
    const prev = dense[Math.max(0, i - 1)] ?? cur;
    const next = dense[Math.min(dense.length - 1, i + 1)] ?? cur;
    const dx = next[0] - prev[0];
    const dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    out.push({
      x: cur[0],
      y: cur[2],
      z: cur[1],
      tx: dx / len,
      tz: dz / len,
      halfWidthM: Math.max(0.5, cur[3]),
    });
  }
  return out;
}

export function buildConstraintRibbonPreviewGeometry(
  samples: ReadonlyArray<SampledConstraintPoint>,
  yLiftM = 0.14,
): BufferGeometry | null {
  if (samples.length < 2) return null;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (!s) continue;
    const nx = -s.tz;
    const nz = s.tx;
    const y = s.y + yLiftM;
    positions.push(s.x + nx * s.halfWidthM, y, s.z + nz * s.halfWidthM);
    positions.push(s.x - nx * s.halfWidthM, y, s.z - nz * s.halfWidthM);
    if (i < samples.length - 1) {
      const base = i * 2;
      indices.push(base, base + 1, base + 2);
      indices.push(base + 1, base + 3, base + 2);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function buildCoastlineRibbonPreviewGeometry(
  pointsXzM: ReadonlyArray<readonly [number, number]>,
  seaLevelM: number,
  halfBandWidthM = 18,
  yLiftM = 0.25,
): BufferGeometry | null {
  const ring = sampleCentripetalCatmullRom(pointsXzM, true, 8);
  const count = ring.length;
  if (count < 4) return null;
  const positions: number[] = [];
  const indices: number[] = [];
  const y = seaLevelM + yLiftM;

  for (let i = 0; i < count; i += 1) {
    const prev = ring[(i - 1 + count) % count];
    const curr = ring[i];
    const next = ring[(i + 1) % count];
    if (!prev || !curr || !next) continue;
    const dx = next[0] - prev[0];
    const dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len;
    const nz = dx / len;
    positions.push(curr[0] + nx * halfBandWidthM, y, curr[1] + nz * halfBandWidthM);
    positions.push(curr[0] - nx * halfBandWidthM, y, curr[1] - nz * halfBandWidthM);
    const currBase = i * 2;
    const nextBase = ((i + 1) % count) * 2;
    indices.push(currBase, currBase + 1, nextBase);
    indices.push(currBase + 1, nextBase + 1, nextBase);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}
