import {
  BufferGeometry,
  Float32BufferAttribute,
  Uint32BufferAttribute,
  type Camera,
} from 'three/webgpu';
import {
  CDLOD_DOMAIN_EXTENT_XZ,
  CDLOD_DOMAIN_ORIGIN_XZ,
  CDLOD_FRUSTUM_GUARD_BAND_M_V1,
  CDLOD_MAX_NEIGHBOR_PASSES,
  CDLOD_PATCH_QUADS_PER_AXIS,
  CDLOD_SAMPLES_PER_AXIS,
  computeMorphRange,
  extractCdlodCameraInput,
  type CdlodCameraInput,
  type SelectedCdlodPatch,
} from '../terrain/cdlod-quadtree';

export const WATER_CDLOD_BASE_MAX_DEPTH = 4;
export const WATER_CDLOD_NEAR_MAX_DEPTH = 7;
export const WATER_CDLOD_NEAR_SUBDIVIDE_RADIUS_M = 40.0;
export const WATER_HORIZON_SKIRT_MAX_RADIUS_M = 24_000.0;
export const WATER_HORIZON_SKIRT_RING_COUNT = 6;
export const WATER_HORIZON_SKIRT_SEGMENTS_PER_SIDE = 128;
export const WATER_HORIZON_SKIRT_INNER_OVERLAP_M = 12.0;
export const WATER_HORIZON_SKIRT_OUTER_STEP_M = 8.0;
export const WATER_HORIZON_SKIRT_OVERLAP_RECESS_M = -0.08;

export const WATER_ROOT_TARGET_QUADS_PER_AXIS = 256;
const WATER_MIN_ROOT_TILES_PER_AXIS = 2;
const WATER_SHORE_GUARD_MARGIN_M = 0.25;
const WATER_VERTICAL_WAVE_MARGIN_M = 3.0;
const WATER_SHORELINE_SPLIT_SCALE = 1.48;
const WATER_SHORELINE_DIST_BAND_M = 14.0;
const WATER_SHORELINE_SHALLOW_DEPTH_M = 2.4;

export interface WaterQuadtreeNode {
  id: number;
  depth: number;
  originXZ: readonly [number, number];
  sizeM: number;
  gridRect: readonly [number, number, number, number];
  minWaterY: number;
  maxWaterY: number;
  maxWaterDepthM: number;
  hasShoreline: boolean;
  children: readonly [number, number, number, number] | null;
}

export interface WaterCdlodHierarchy {
  originXZ: readonly [number, number];
  extentXZ: readonly [number, number];
  samplesPerAxis: number;
  rootTilesPerAxis: number;
  roots: readonly number[];
  nodes: readonly WaterQuadtreeNode[];
  prunedSubtreeCount: number;
}

export function resolveWaterRootTilesPerAxis(quadsPerAxis: number): number {
  const safeQuads = Math.max(1, Math.floor(quadsPerAxis));
  const derivedTiles = Math.ceil(safeQuads / WATER_ROOT_TARGET_QUADS_PER_AXIS);
  return Math.min(safeQuads, Math.max(WATER_MIN_ROOT_TILES_PER_AXIS, derivedTiles));
}

interface DynamicWaterLeaf {
  depth: number;
  originXZ: readonly [number, number];
  sizeM: number;
  gridX: number;
  gridZ: number;
  gridSpan: number;
  minY: number;
  maxY: number;
  hasShoreline: boolean;
}

export interface WaterCdlodSelectionResult {
  patches: SelectedCdlodPatch[];
  prunedDryNodes: number;
  culledNodes: number;
  minNearSpacingM: number;
}

function axisDistance(value: number, minBound: number, maxBound: number): number {
  return value < minBound ? minBound - value : value > maxBound ? value - maxBound : 0;
}

function isBoxInFrustum(
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  minY: number,
  maxY: number,
  view: CdlodCameraInput,
): boolean {
  for (const plane of view.frustumPlanes) {
    const px = plane.nx >= 0 ? maxX : minX;
    const py = plane.ny >= 0 ? maxY : minY;
    const pz = plane.nz >= 0 ? maxZ : minZ;
    if (plane.nx * px + plane.ny * py + plane.nz * pz + plane.d < -CDLOD_FRUSTUM_GUARD_BAND_M_V1) {
      return false;
    }
  }
  const fx = (view.forward[0] >= 0 ? maxX : minX) - view.position[0];
  const fy = (view.forward[1] >= 0 ? maxY : minY) - view.position[1];
  const fz = (view.forward[2] >= 0 ? maxZ : minZ) - view.position[2];
  return fx * view.forward[0] + fy * view.forward[1] + fz * view.forward[2] > 0;
}

export function buildWaterCdlodHierarchy(options: {
  heights513: Float32Array;
  waterField513: Float32Array | null;
  originXZ?: readonly [number, number] | undefined;
  extentXZ?: readonly [number, number] | undefined;
  samplesPerAxis?: number | undefined;
  oceanEnabled: boolean;
  seaLevelM: number;
}): WaterCdlodHierarchy {
  const originXZ = options.originXZ ?? CDLOD_DOMAIN_ORIGIN_XZ;
  const extentXZ = options.extentXZ ?? CDLOD_DOMAIN_EXTENT_XZ;
  const samples = options.samplesPerAxis ?? CDLOD_SAMPLES_PER_AXIS;
  const quadsPerAxis = samples - 1;
  const cellX = extentXZ[0] / quadsPerAxis;
  const cellZ = extentXZ[1] / quadsPerAxis;
  const rootTilesPerAxis = resolveWaterRootTilesPerAxis(quadsPerAxis);
  const rootSampleSpan = quadsPerAxis / rootTilesPerAxis;
  const fineGridResolution = 1 << WATER_CDLOD_NEAR_MAX_DEPTH;
  const rootFineSpan = fineGridResolution;

  const nodes: WaterQuadtreeNode[] = [];
  const roots: number[] = [];
  let prunedSubtreeCount = 0;

  const hasWaterField =
    options.waterField513 !== null && options.waterField513.length >= samples * samples * 4;

  const sampleRegionWaterBounds = (
    sx0: number,
    sz0: number,
    sx1: number,
    sz1: number,
  ): { minWaterY: number; maxWaterY: number; maxWaterDepthM: number; hasShoreline: boolean } => {
    const xStart = Math.max(0, Math.floor(sx0) - 1);
    const zStart = Math.max(0, Math.floor(sz0) - 1);
    const xEnd = Math.min(quadsPerAxis, Math.ceil(sx1) + 1);
    const zEnd = Math.min(quadsPerAxis, Math.ceil(sz1) + 1);
    let minWaterY = Infinity;
    let maxWaterY = -Infinity;
    let maxWaterDepthM = -Infinity;
    let minDepthM = Infinity;
    let minShoreDist = Infinity;
    let maxShoreDist = -Infinity;

    for (let z = zStart; z <= zEnd; z++) {
      const row = z * samples;
      for (let x = xStart; x <= xEnd; x++) {
        const idx = row + x;
        const terrainY = options.heights513[idx] ?? 0;
        let surfaceY = -1e6;
        let shoreDist = 1e6;
        if (hasWaterField && options.waterField513) {
          const base = idx * 4;
          surfaceY = options.waterField513[base + 2] ?? -1e6;
          shoreDist = options.waterField513[base + 3] ?? 1e6;
        }
        if (options.oceanEnabled && options.seaLevelM > surfaceY) {
          surfaceY = options.seaLevelM;
        }
        const depthM = surfaceY - terrainY;
        const effectiveDepthM =
          shoreDist <= 6.25 ? Math.max(depthM, depthM + WATER_SHORE_GUARD_MARGIN_M) : depthM;
        if (effectiveDepthM > maxWaterDepthM) {
          maxWaterDepthM = effectiveDepthM;
        }
        if (depthM < minDepthM) {
          minDepthM = depthM;
        }
        if (shoreDist < minShoreDist) {
          minShoreDist = shoreDist;
        }
        if (shoreDist > maxShoreDist) {
          maxShoreDist = shoreDist;
        }
        if (depthM > -WATER_SHORE_GUARD_MARGIN_M && surfaceY > -1e5) {
          if (surfaceY < minWaterY) minWaterY = surfaceY;
          if (surfaceY > maxWaterY) maxWaterY = surfaceY;
        }
      }
    }

    if (!Number.isFinite(minWaterY)) {
      minWaterY = options.seaLevelM;
      maxWaterY = options.seaLevelM;
    }
    const resolvedMaxDepth = Number.isFinite(maxWaterDepthM) ? maxWaterDepthM : -1;
    const hasShoreline =
      resolvedMaxDepth > 0 &&
      ((minShoreDist <= WATER_SHORELINE_DIST_BAND_M &&
        maxShoreDist >= -WATER_SHORELINE_DIST_BAND_M) ||
        minDepthM < WATER_SHORELINE_SHALLOW_DEPTH_M);
    return {
      minWaterY: minWaterY - WATER_VERTICAL_WAVE_MARGIN_M,
      maxWaterY: maxWaterY + WATER_VERTICAL_WAVE_MARGIN_M,
      maxWaterDepthM: resolvedMaxDepth,
      hasShoreline,
    };
  };

  const buildNode = (
    depth: number,
    sx: number,
    sz: number,
    sw: number,
    sh: number,
    gx: number,
    gz: number,
    gSpan: number,
  ): number => {
    const bounds = sampleRegionWaterBounds(sx, sz, sx + sw, sz + sh);
    const id = nodes.length;
    const node: WaterQuadtreeNode = {
      id,
      depth,
      originXZ: [originXZ[0] + sx * cellX, originXZ[1] + sz * cellZ],
      sizeM: Math.max(sw * cellX, sh * cellZ),
      gridRect: [gx, gz, gSpan, gSpan],
      minWaterY: bounds.minWaterY,
      maxWaterY: bounds.maxWaterY,
      maxWaterDepthM: bounds.maxWaterDepthM,
      hasShoreline: bounds.hasShoreline,
      children: null,
    };
    nodes.push(node);

    if (bounds.maxWaterDepthM <= 0) {
      prunedSubtreeCount += 1;
      return id;
    }

    if (depth < WATER_CDLOD_BASE_MAX_DEPTH) {
      const hw = sw * 0.5;
      const hh = sh * 0.5;
      const halfGrid = gSpan >> 1;
      nodes[id] = {
        ...node,
        children: [
          buildNode(depth + 1, sx, sz, hw, hh, gx, gz, halfGrid),
          buildNode(depth + 1, sx + hw, sz, hw, hh, gx + halfGrid, gz, halfGrid),
          buildNode(depth + 1, sx, sz + hh, hw, hh, gx, gz + halfGrid, halfGrid),
          buildNode(depth + 1, sx + hw, sz + hh, hw, hh, gx + halfGrid, gz + halfGrid, halfGrid),
        ],
      };
    }

    return id;
  };

  for (let rz = 0; rz < rootTilesPerAxis; rz++) {
    for (let rx = 0; rx < rootTilesPerAxis; rx++) {
      const rootId = buildNode(
        0,
        rx * rootSampleSpan,
        rz * rootSampleSpan,
        rootSampleSpan,
        rootSampleSpan,
        rx * rootFineSpan,
        rz * rootFineSpan,
        rootFineSpan,
      );
      roots.push(rootId);
    }
  }

  return {
    originXZ,
    extentXZ,
    samplesPerAxis: samples,
    rootTilesPerAxis,
    roots,
    nodes,
    prunedSubtreeCount,
  };
}

function desiredWaterSplitDistanceM(
  patchSizeM: number,
  nearDetailScale: number,
  hasShoreline: boolean,
): number {
  const shoreScale = hasShoreline ? WATER_SHORELINE_SPLIT_SCALE : 1.0;
  if (patchSizeM <= 13.0) {
    return WATER_CDLOD_NEAR_SUBDIVIDE_RADIUS_M * 0.62 * nearDetailScale * shoreScale;
  }
  if (patchSizeM <= 26.0) {
    return WATER_CDLOD_NEAR_SUBDIVIDE_RADIUS_M * 1.15 * nearDetailScale * shoreScale;
  }
  if (patchSizeM <= 52.0) {
    return WATER_CDLOD_NEAR_SUBDIVIDE_RADIUS_M * 2.1 * nearDetailScale * shoreScale;
  }
  return patchSizeM * 2.35 * (hasShoreline ? 1.25 : 1.0);
}

function leavesAdjacent(a: DynamicWaterLeaf, b: DynamicWaterLeaf): boolean {
  const xTouch =
    (a.gridX + a.gridSpan === b.gridX || b.gridX + b.gridSpan === a.gridX) &&
    a.gridZ < b.gridZ + b.gridSpan &&
    b.gridZ < a.gridZ + a.gridSpan;
  const zTouch =
    (a.gridZ + a.gridSpan === b.gridZ || b.gridZ + b.gridSpan === a.gridZ) &&
    a.gridX < b.gridX + b.gridSpan &&
    b.gridX < a.gridX + a.gridSpan;
  return xTouch || zTouch;
}

function splitLeaf(
  leaf: DynamicWaterLeaf,
): [DynamicWaterLeaf, DynamicWaterLeaf, DynamicWaterLeaf, DynamicWaterLeaf] {
  const halfSize = leaf.sizeM * 0.5;
  const halfSpan = leaf.gridSpan >> 1;
  const nextDepth = leaf.depth + 1;
  return [
    {
      depth: nextDepth,
      originXZ: [leaf.originXZ[0], leaf.originXZ[1]],
      sizeM: halfSize,
      gridX: leaf.gridX,
      gridZ: leaf.gridZ,
      gridSpan: halfSpan,
      minY: leaf.minY,
      maxY: leaf.maxY,
      hasShoreline: leaf.hasShoreline,
    },
    {
      depth: nextDepth,
      originXZ: [leaf.originXZ[0] + halfSize, leaf.originXZ[1]],
      sizeM: halfSize,
      gridX: leaf.gridX + halfSpan,
      gridZ: leaf.gridZ,
      gridSpan: halfSpan,
      minY: leaf.minY,
      maxY: leaf.maxY,
      hasShoreline: leaf.hasShoreline,
    },
    {
      depth: nextDepth,
      originXZ: [leaf.originXZ[0], leaf.originXZ[1] + halfSize],
      sizeM: halfSize,
      gridX: leaf.gridX,
      gridZ: leaf.gridZ + halfSpan,
      gridSpan: halfSpan,
      minY: leaf.minY,
      maxY: leaf.maxY,
      hasShoreline: leaf.hasShoreline,
    },
    {
      depth: nextDepth,
      originXZ: [leaf.originXZ[0] + halfSize, leaf.originXZ[1] + halfSize],
      sizeM: halfSize,
      gridX: leaf.gridX + halfSpan,
      gridZ: leaf.gridZ + halfSpan,
      gridSpan: halfSpan,
      minY: leaf.minY,
      maxY: leaf.maxY,
      hasShoreline: leaf.hasShoreline,
    },
  ];
}

export function selectWaterCdlodPatches(
  hierarchy: WaterCdlodHierarchy,
  cameraOrInput: Camera | CdlodCameraInput,
  options?: {
    viewportHeightPx?: number | undefined;
    maxDepth?: number | undefined;
    nearDetailScale?: number | undefined;
  },
): WaterCdlodSelectionResult {
  const view =
    'frustumPlanes' in cameraOrInput
      ? cameraOrInput
      : extractCdlodCameraInput(cameraOrInput, options?.viewportHeightPx);
  const maxDepth = Math.min(
    WATER_CDLOD_NEAR_MAX_DEPTH,
    Math.max(WATER_CDLOD_BASE_MAX_DEPTH, options?.maxDepth ?? WATER_CDLOD_NEAR_MAX_DEPTH),
  );
  const nearDetailScale = options?.nearDetailScale ?? 1.0;

  let prunedDryNodes = 0;
  let culledNodes = 0;
  let leaves: DynamicWaterLeaf[] = [];

  const subdivideNearLeaf = (leaf: DynamicWaterLeaf): void => {
    const [minX, minZ] = leaf.originXZ;
    if (
      !isBoxInFrustum(minX, minZ, minX + leaf.sizeM, minZ + leaf.sizeM, leaf.minY, leaf.maxY, view)
    ) {
      culledNodes += 1;
      return;
    }
    const dx = axisDistance(view.position[0], minX, minX + leaf.sizeM);
    const dy = axisDistance(view.position[1], leaf.minY, leaf.maxY);
    const dz = axisDistance(view.position[2], minZ, minZ + leaf.sizeM);
    const distM = Math.hypot(dx, dy, dz);
    if (
      leaf.depth < maxDepth &&
      leaf.gridSpan > 1 &&
      distM < desiredWaterSplitDistanceM(leaf.sizeM, nearDetailScale, leaf.hasShoreline)
    ) {
      for (const child of splitLeaf(leaf)) {
        subdivideNearLeaf(child);
      }
      return;
    }
    leaves.push(leaf);
  };

  const visitStatic = (nodeId: number): void => {
    const node = hierarchy.nodes[nodeId];
    if (!node) return;
    if (node.maxWaterDepthM <= 0) {
      prunedDryNodes += 1;
      return;
    }
    const [minX, minZ] = node.originXZ;
    if (
      !isBoxInFrustum(
        minX,
        minZ,
        minX + node.sizeM,
        minZ + node.sizeM,
        node.minWaterY,
        node.maxWaterY,
        view,
      )
    ) {
      culledNodes += 1;
      return;
    }
    const dx = axisDistance(view.position[0], minX, minX + node.sizeM);
    const dy = axisDistance(view.position[1], node.minWaterY, node.maxWaterY);
    const dz = axisDistance(view.position[2], minZ, minZ + node.sizeM);
    const distM = Math.hypot(dx, dy, dz);
    const shouldSplit =
      distM < desiredWaterSplitDistanceM(node.sizeM, nearDetailScale, node.hasShoreline);

    if (shouldSplit && node.children) {
      for (const childId of node.children) {
        visitStatic(childId);
      }
      return;
    }

    const leaf: DynamicWaterLeaf = {
      depth: node.depth,
      originXZ: node.originXZ,
      sizeM: node.sizeM,
      gridX: node.gridRect[0],
      gridZ: node.gridRect[1],
      gridSpan: node.gridRect[2],
      minY: node.minWaterY,
      maxY: node.maxWaterY,
      hasShoreline: node.hasShoreline,
    };

    if (shouldSplit && node.depth < maxDepth && leaf.gridSpan > 1) {
      subdivideNearLeaf(leaf);
    } else {
      leaves.push(leaf);
    }
  };

  for (const rootId of hierarchy.roots) {
    visitStatic(rootId);
  }

  for (let pass = 0; pass < CDLOD_MAX_NEIGHBOR_PASSES; pass++) {
    const toSplit = new Set<number>();
    for (let i = 0; i < leaves.length; i++) {
      const a = leaves[i];
      if (!a) continue;
      for (let j = i + 1; j < leaves.length; j++) {
        const b = leaves[j];
        if (!b) continue;
        if (leavesAdjacent(a, b) && Math.abs(a.depth - b.depth) > 1) {
          toSplit.add(a.depth < b.depth ? i : j);
        }
      }
    }
    if (toSplit.size === 0) break;
    const expanded: DynamicWaterLeaf[] = [];
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i];
      if (!leaf) continue;
      if (toSplit.has(i) && leaf.gridSpan > 1) {
        expanded.push(...splitLeaf(leaf));
      } else {
        expanded.push(leaf);
      }
    }
    leaves = expanded;
  }

  const edgeMasks = new Uint8Array(leaves.length);
  for (let i = 0; i < leaves.length; i++) {
    const a = leaves[i];
    if (!a) continue;
    for (let j = i + 1; j < leaves.length; j++) {
      const b = leaves[j];
      if (!b || !leavesAdjacent(a, b)) continue;
      if (b.depth < a.depth) {
        let mask = edgeMasks[i] ?? 0;
        if (b.gridZ + b.gridSpan === a.gridZ) mask |= 1;
        if (b.gridX === a.gridX + a.gridSpan) mask |= 2;
        if (b.gridZ === a.gridZ + a.gridSpan) mask |= 4;
        if (b.gridX + b.gridSpan === a.gridX) mask |= 8;
        edgeMasks[i] = mask;
      } else if (a.depth < b.depth) {
        let mask = edgeMasks[j] ?? 0;
        if (a.gridZ + a.gridSpan === b.gridZ) mask |= 1;
        if (a.gridX === b.gridX + b.gridSpan) mask |= 2;
        if (a.gridZ === b.gridZ + b.gridSpan) mask |= 4;
        if (a.gridX + a.gridSpan === b.gridX) mask |= 8;
        edgeMasks[j] = mask;
      }
    }
  }

  let minNearSpacingM = Infinity;
  const patches: SelectedCdlodPatch[] = leaves.map((leaf, index) => {
    const lodLevel = Math.max(0, maxDepth - leaf.depth);
    const [morphStart, morphEnd] = computeMorphRange(lodLevel);
    const spacingM = leaf.sizeM / CDLOD_PATCH_QUADS_PER_AXIS;
    if (spacingM < minNearSpacingM) minNearSpacingM = spacingM;
    return {
      nodeId: index,
      originXZ: leaf.originXZ,
      sizeM: leaf.sizeM,
      lodLevel,
      depth: leaf.depth,
      edgeMask: edgeMasks[index] ?? 0,
      morphLockMask: 0,
      morphStart,
      morphEnd,
    };
  });

  return {
    patches,
    prunedDryNodes,
    culledNodes,
    minNearSpacingM: Number.isFinite(minNearSpacingM) ? minNearSpacingM : 0,
  };
}

export function buildHorizonOceanSkirtGeometry(options?: {
  domainOriginXZ?: readonly [number, number] | undefined;
  domainExtentXZ?: readonly [number, number] | undefined;
  maxRadiusM?: number | undefined;
  ringCount?: number | undefined;
  segmentsPerSide?: number | undefined;
}): BufferGeometry {
  const originXZ = options?.domainOriginXZ ?? CDLOD_DOMAIN_ORIGIN_XZ;
  const extentXZ = options?.domainExtentXZ ?? CDLOD_DOMAIN_EXTENT_XZ;
  const maxRadiusM = options?.maxRadiusM ?? WATER_HORIZON_SKIRT_MAX_RADIUS_M;
  const ringCount = options?.ringCount ?? WATER_HORIZON_SKIRT_RING_COUNT;
  const segmentsPerSide = options?.segmentsPerSide ?? WATER_HORIZON_SKIRT_SEGMENTS_PER_SIDE;

  const centerX = originXZ[0] + extentXZ[0] * 0.5;
  const centerZ = originXZ[1] + extentXZ[1] * 0.5;
  const innerHalfX = extentXZ[0] * 0.5;
  const innerHalfZ = extentXZ[1] * 0.5;
  const innerRadius = Math.max(innerHalfX, innerHalfZ);

  const innerOverlapM = Math.min(WATER_HORIZON_SKIRT_INNER_OVERLAP_M, innerRadius * 0.05);
  const overlapInnerRadius = innerRadius - innerOverlapM;
  const seamOuterRadius = innerRadius + WATER_HORIZON_SKIRT_OUTER_STEP_M;
  const ringRadii: number[] = [overlapInnerRadius];
  if (ringCount === 1) {
    ringRadii.push(maxRadiusM);
  } else {
    ringRadii.push(Math.min(maxRadiusM, seamOuterRadius));
    const outerRings = ringCount - 1;
    const radialGrowth = Math.pow(maxRadiusM / seamOuterRadius, 1 / outerRings);
    for (let r = 2; r <= ringCount; r++) {
      ringRadii.push(
        r === ringCount ? maxRadiusM : seamOuterRadius * Math.pow(radialGrowth, r - 1),
      );
    }
  }

  const perimeterCount = segmentsPerSide * 4;
  const vertexCount = (ringCount + 1) * (perimeterCount + 1);
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const cdlodRect = new Float32Array(vertexCount * 4);
  const cdlodParams = new Float32Array(vertexCount * 4);

  const sampleSquarePerimeter = (edgeIndex: number): [number, number] => {
    const wrapped = edgeIndex % perimeterCount;
    const side = Math.floor(wrapped / segmentsPerSide);
    const t = (wrapped % segmentsPerSide) / segmentsPerSide;
    if (side === 0) return [-1 + 2 * t, -1];
    if (side === 1) return [1, -1 + 2 * t];
    if (side === 2) return [1 - 2 * t, 1];
    return [-1, 1 - 2 * t];
  };

  let vCursor = 0;
  for (let r = 0; r <= ringCount; r++) {
    const radius = ringRadii[r] ?? maxRadiusM;
    const scaleX = (radius / innerRadius) * innerHalfX;
    const scaleZ = (radius / innerRadius) * innerHalfZ;
    const radialT = r / ringCount;
    for (let p = 0; p <= perimeterCount; p++) {
      const [sx, sz] = sampleSquarePerimeter(p);
      const wx = centerX + sx * scaleX;
      const wz = centerZ + sz * scaleZ;
      const pOff = vCursor * 3;
      positions[pOff] = wx;
      positions[pOff + 1] = 0;
      positions[pOff + 2] = wz;
      const uOff = vCursor * 2;
      uvs[uOff] = p / perimeterCount;
      uvs[uOff + 1] = radialT;
      const rOff = vCursor * 4;
      cdlodRect[rOff] = wx;
      cdlodRect[rOff + 1] = wz;
      cdlodRect[rOff + 2] = 0;
      cdlodRect[rOff + 3] = 1.0;
      cdlodParams[rOff] = 0;
      cdlodParams[rOff + 1] = 1;
      cdlodParams[rOff + 2] = r === 0 ? WATER_HORIZON_SKIRT_OVERLAP_RECESS_M : 0;
      cdlodParams[rOff + 3] = 0;
      vCursor += 1;
    }
  }

  const indices: number[] = [];
  const stride = perimeterCount + 1;
  for (let r = 0; r < ringCount; r++) {
    for (let p = 0; p < perimeterCount; p++) {
      const a = r * stride + p;
      const b = a + 1;
      const c = (r + 1) * stride + p;
      const d = c + 1;
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aCdlodRect', new Float32BufferAttribute(cdlodRect, 4));
  geo.setAttribute('aCdlodParams', new Float32BufferAttribute(cdlodParams, 4));
  geo.setIndex(new Uint32BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

export function isHorizonOceanSkirtInFrustum(
  camera: Camera,
  domainOriginXZ: readonly [number, number],
  domainExtentXZ: readonly [number, number],
  seaLevelM: number,
  maxRadiusM = WATER_HORIZON_SKIRT_MAX_RADIUS_M,
  innerOverlapM = WATER_HORIZON_SKIRT_INNER_OVERLAP_M,
): boolean {
  const view = extractCdlodCameraInput(camera);
  const centerX = domainOriginXZ[0] + domainExtentXZ[0] * 0.5;
  const centerZ = domainOriginXZ[1] + domainExtentXZ[1] * 0.5;
  const innerHalfX = Math.max(16, domainExtentXZ[0] * 0.5 - innerOverlapM);
  const innerHalfZ = Math.max(16, domainExtentXZ[1] * 0.5 - innerOverlapM);
  const innerRadius = Math.min(innerHalfX, innerHalfZ);
  const outerRadius = Math.max(maxRadiusM, innerRadius + 64);
  const outerHalfX = (outerRadius / innerRadius) * innerHalfX;
  const outerHalfZ = (outerRadius / innerRadius) * innerHalfZ;

  const outerMinX = centerX - outerHalfX;
  const outerMaxX = centerX + outerHalfX;
  const outerMinZ = centerZ - outerHalfZ;
  const outerMaxZ = centerZ + outerHalfZ;
  const innerMinX = centerX - innerHalfX;
  const innerMaxX = centerX + innerHalfX;
  const innerMinZ = centerZ - innerHalfZ;
  const innerMaxZ = centerZ + innerHalfZ;
  const minY = seaLevelM - 10.0;
  const maxY = seaLevelM + 10.0;

  return (
    isBoxInFrustum(outerMinX, outerMinZ, outerMaxX, innerMinZ, minY, maxY, view) ||
    isBoxInFrustum(outerMinX, innerMaxZ, outerMaxX, outerMaxZ, minY, maxY, view) ||
    isBoxInFrustum(outerMinX, innerMinZ, innerMinX, innerMaxZ, minY, maxY, view) ||
    isBoxInFrustum(innerMaxX, innerMinZ, outerMaxX, innerMaxZ, minY, maxY, view)
  );
}
