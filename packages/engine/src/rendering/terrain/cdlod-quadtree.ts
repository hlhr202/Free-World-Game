import {
  BufferGeometry,
  Float32BufferAttribute,
  Frustum,
  Matrix4,
  type PerspectiveCamera,
  Uint16BufferAttribute,
  Vector3,
  type Camera,
} from 'three/webgpu';
import type { ResolvedQualityPolicy } from '../quality';
import { isCdlodNodeShadowRelevant, type CdlodShadowCasterBounds } from './cdlod-shadow-casters';

export const CDLOD_FRUSTUM_GUARD_BAND_M_V1 = 16;
export const CDLOD_PATCH_QUADS_PER_AXIS = 32;
export const CDLOD_PATCH_STRIDE = CDLOD_PATCH_QUADS_PER_AXIS + 1;
export const CDLOD_BASE_DEPTH = 3;
export const CDLOD_MAX_DEPTH = 5;
export const CDLOD_NEAR_SUBDIV_RADIUS_M = 90;
export const CDLOD_NEAR_SUBDIV_DEPTH4_SPLIT_M = 52;
export const CDLOD_NEAR_SUBDIV_DEPTH4_MERGE_M = 62;
export const CDLOD_NEAR_SUBDIV_DEPTH5_SPLIT_M = 24;
export const CDLOD_NEAR_SUBDIV_DEPTH5_MERGE_M = 30;
export const CDLOD_NEAR_SUBDIV_MIN_RELIEF_M = 0.15;
export const CDLOD_SAMPLES_PER_AXIS = 513;
export const CDLOD_DOMAIN_ORIGIN_XZ: readonly [number, number] = [-800, -800];
export const CDLOD_DOMAIN_EXTENT_XZ: readonly [number, number] = [1600, 1600];
export const CDLOD_ORDINARY_SSE = [4, 2, 1] as const;
export const CDLOD_SKYLINE_SSE = [2, 1, 0.5] as const;
export const CDLOD_SPLIT_MULTIPLIER = 1.0;
export const CDLOD_MERGE_MULTIPLIER = 0.75;
export const CDLOD_MAX_NEIGHBOR_PASSES = 8;

export const CdlodEdgeMaskV1 = {
  NONE: 0,
  TOP: 1,
  RIGHT: 2,
  BOTTOM: 4,
  LEFT: 8,
  NORTH: 1,
  EAST: 2,
  SOUTH: 4,
  WEST: 8,
} as const;

export const CdlodMorphLockMask = {
  NONE: 0,
  TOP: 1,
  RIGHT: 2,
  BOTTOM: 4,
  LEFT: 8,
  TOP_LEFT: 16,
  TOP_RIGHT: 32,
  BOTTOM_RIGHT: 64,
  BOTTOM_LEFT: 128,
} as const;

export interface CdlodNode {
  id: number;
  depth: number;
  lodLevel: number;
  quadRect: readonly [number, number, number, number];
  originXZ: readonly [number, number];
  sizeM: number;
  minY: number;
  maxY: number;
  ordinaryError: number;
  skylineError: number;
  children: readonly [number, number, number, number] | null;
}

export interface CdlodHierarchy {
  originXZ: readonly [number, number];
  extentXZ: readonly [number, number];
  samplesPerAxis: number;
  maxDepth: number;
  roots: readonly number[];
  nodes: readonly CdlodNode[];
}

export interface CdlodCameraInput {
  position: readonly [number, number, number];
  forward: readonly [number, number, number];
  frustumPlanes: ReadonlyArray<{ nx: number; ny: number; nz: number; d: number }>;
  verticalFovRad: number;
  viewportHeightPx: number;
  nearDistance: number;
  orthoHalfHeightM?: number | null | undefined;
}

export interface CdlodSelectionPolicy {
  ordinarySsePx: number;
  skylineSsePx: number;
  splitMultiplier?: number | undefined;
  mergeMultiplier?: number | undefined;
}

export interface SelectedCdlodPatch {
  nodeId: number;
  originXZ: readonly [number, number];
  sizeM: number;
  lodLevel: number;
  depth: number;
  edgeMask: number;
  morphLockMask: number;
  morphStart: number;
  morphEnd: number;
}

export interface CdlodSelectionDiagnostics {
  patchCount: number;
  coverageHoles: number;
  maxNeighborDelta: number;
  culledNodes: number;
  splitCount: number;
  mergeCount: number;
  neighborPasses: number;
  shadowCasters: number;
}

export interface CdlodSelectionResult {
  patches: SelectedCdlodPatch[];
  diagnostics: CdlodSelectionDiagnostics;
}

export function computeMorphRange(lodLevel: number): [number, number] {
  const morphEnd = 160 * 2 ** Math.floor(lodLevel);
  return [morphEnd * 0.65, morphEnd];
}

export function evaluateMorphFactor(distM: number, start: number, end: number): number {
  const t = (distM - start) / Math.max(end - start, 1e-4);
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

function stitchedVertexIndex(x: number, z: number, mask: number): number {
  const last = CDLOD_PATCH_QUADS_PER_AXIS;
  let sx = x;
  let sz = z;
  if (sz === 0 && (mask & 1) !== 0 && sx % 2 === 1) sx -= 1;
  if (sx === last && (mask & 2) !== 0 && sz % 2 === 1) sz -= 1;
  if (sz === last && (mask & 4) !== 0 && sx % 2 === 1) sx -= 1;
  if (sx === 0 && (mask & 8) !== 0 && sz % 2 === 1) sz -= 1;
  return sz * CDLOD_PATCH_STRIDE + sx;
}

export function buildStitchedPatchIndices(edgeMask: number): Uint16Array {
  const indices: number[] = [];
  const pushTri = (a: number, b: number, c: number): void => {
    const ax = a % CDLOD_PATCH_STRIDE;
    const az = (a / CDLOD_PATCH_STRIDE) | 0;
    const bx = b % CDLOD_PATCH_STRIDE;
    const bz = (b / CDLOD_PATCH_STRIDE) | 0;
    const cx = c % CDLOD_PATCH_STRIDE;
    const cz = (c / CDLOD_PATCH_STRIDE) | 0;
    if ((bx - ax) * (cz - az) - (bz - az) * (cx - ax) !== 0) indices.push(a, b, c);
  };
  for (let z = 0; z < CDLOD_PATCH_QUADS_PER_AXIS; z++) {
    for (let x = 0; x < CDLOD_PATCH_QUADS_PER_AXIS; x++) {
      const a = stitchedVertexIndex(x, z, edgeMask);
      const b = stitchedVertexIndex(x + 1, z, edgeMask);
      const c = stitchedVertexIndex(x, z + 1, edgeMask);
      const d = stitchedVertexIndex(x + 1, z + 1, edgeMask);
      pushTri(a, c, b);
      pushTri(b, c, d);
    }
  }
  return new Uint16Array(indices);
}

export function buildAllStitchedPatchGeometries(): BufferGeometry[] {
  const count = CDLOD_PATCH_STRIDE * CDLOD_PATCH_STRIDE;
  const pos = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  let p = 0;
  let u = 0;
  for (let z = 0; z < CDLOD_PATCH_STRIDE; z++) {
    const nz = z / CDLOD_PATCH_QUADS_PER_AXIS;
    for (let x = 0; x < CDLOD_PATCH_STRIDE; x++) {
      const nx = x / CDLOD_PATCH_QUADS_PER_AXIS;
      pos[p++] = nx;
      pos[p++] = 0;
      pos[p++] = nz;
      uv[u++] = nx;
      uv[u++] = nz;
    }
  }
  const posAttr = new Float32BufferAttribute(pos, 3);
  const uvAttr = new Float32BufferAttribute(uv, 2);
  return Array.from({ length: 16 }, (_, mask) => {
    const geo = new BufferGeometry();
    geo.setAttribute('position', posAttr);
    geo.setAttribute('uv', uvAttr);
    geo.setIndex(new Uint16BufferAttribute(buildStitchedPatchIndices(mask), 1));
    geo.computeBoundingSphere();
    return geo;
  });
}

export function buildCdlodHierarchy(
  heights?: Float32Array,
  originXZ: readonly [number, number] = CDLOD_DOMAIN_ORIGIN_XZ,
  extentXZ: readonly [number, number] = CDLOD_DOMAIN_EXTENT_XZ,
  samplesPerAxis = CDLOD_SAMPLES_PER_AXIS,
): CdlodHierarchy {
  const sampleCount = samplesPerAxis * samplesPerAxis;
  const grid = heights && heights.length === sampleCount ? heights : new Float32Array(sampleCount);
  const quadsPerAxis = samplesPerAxis - 1;
  const rootSpan = CDLOD_PATCH_QUADS_PER_AXIS * (1 << CDLOD_BASE_DEPTH);
  const cellX = extentXZ[0] / quadsPerAxis;
  const cellZ = extentXZ[1] / quadsPerAxis;
  const nodes: CdlodNode[] = [];
  const roots: number[] = [];

  const buildNode = (depth: number, rx: number, rz: number, rw: number, rh: number): number => {
    const lx = rx + rw;
    const lz = rz + rh;
    const h00 = grid[rz * samplesPerAxis + rx] ?? 0;
    const h10 = grid[rz * samplesPerAxis + lx] ?? 0;
    const h01 = grid[lz * samplesPerAxis + rx] ?? 0;
    const h11 = grid[lz * samplesPerAxis + lx] ?? 0;
    let minY = Infinity;
    let maxY = -Infinity;
    let ordinaryError = 0;
    let skylineError = 0;
    for (let z = rz; z <= lz; z++) {
      const tz = rh === 0 ? 0 : (z - rz) / rh;
      const row = z * samplesPerAxis;
      const onZ = z === rz || z === lz;
      for (let x = rx; x <= lx; x++) {
        const v = grid[row + x] ?? 0;
        if (v < minY) minY = v;
        if (v > maxY) maxY = v;
        const tx = rw === 0 ? 0 : (x - rx) / rw;
        const bi = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
        const dev = Math.abs(v - bi);
        if (dev > ordinaryError) ordinaryError = dev;
        if ((onZ || x === rx || x === lx) && dev > skylineError) skylineError = dev;
      }
    }
    const id = nodes.length;
    const node: CdlodNode = {
      id,
      depth,
      lodLevel: CDLOD_BASE_DEPTH - depth,
      quadRect: [rx, rz, rw, rh],
      originXZ: [originXZ[0] + rx * cellX, originXZ[1] + rz * cellZ],
      sizeM: Math.max(rw * cellX, rh * cellZ),
      minY,
      maxY,
      ordinaryError,
      skylineError: Math.max(skylineError, ordinaryError),
      children: null,
    };
    nodes.push(node);
    if (depth < CDLOD_MAX_DEPTH && rw >= 2 && rh >= 2) {
      const hw = Math.ceil(rw / 2);
      const hh = Math.ceil(rh / 2);
      nodes[id] = {
        ...node,
        children: [
          buildNode(depth + 1, rx, rz, hw, hh),
          buildNode(depth + 1, rx + hw, rz, rw - hw, hh),
          buildNode(depth + 1, rx, rz + hh, hw, rh - hh),
          buildNode(depth + 1, rx + hw, rz + hh, rw - hw, rh - hh),
        ],
      };
    }
    return id;
  };

  for (let rz = 0; rz < Math.ceil(quadsPerAxis / rootSpan); rz++) {
    for (let rx = 0; rx < Math.ceil(quadsPerAxis / rootSpan); rx++) {
      const fx = rx * rootSpan;
      const fz = rz * rootSpan;
      const rw = Math.min(rootSpan, quadsPerAxis - fx);
      const rh = Math.min(rootSpan, quadsPerAxis - fz);
      roots.push(buildNode(0, fx, fz, rw, rh));
    }
  }
  return { originXZ, extentXZ, samplesPerAxis, maxDepth: CDLOD_MAX_DEPTH, roots, nodes };
}

const _projScreen = new Matrix4();
const _frustum = new Frustum();
const _forward = new Vector3();

export function extractCdlodCameraInput(camera: Camera, viewportHeightPx = 1080): CdlodCameraInput {
  camera.updateMatrixWorld();
  _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  _frustum.setFromProjectionMatrix(_projScreen);
  _forward.set(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
  const p = camera as PerspectiveCamera;
  const planes = _frustum.planes.map((pl) => ({
    nx: pl.normal.x,
    ny: pl.normal.y,
    nz: pl.normal.z,
    d: pl.constant,
  }));
  const projElements = camera.projectionMatrix.elements;
  const isOrthographicProjection = Math.abs(projElements[11] ?? -1) < 1e-5;
  const orthoScaleY = Math.abs(projElements[5] ?? 0);
  const orthoHalfHeightM = isOrthographicProjection && orthoScaleY > 1e-6 ? 1 / orthoScaleY : null;
  return {
    position: [camera.position.x, camera.position.y, camera.position.z],
    forward: [_forward.x, _forward.y, _forward.z],
    frustumPlanes: planes,
    verticalFovRad: typeof p.fov === 'number' ? (p.fov * Math.PI) / 180 : (55 * Math.PI) / 180,
    viewportHeightPx: Math.max(1, viewportHeightPx),
    nearDistance: typeof p.near === 'number' && p.near > 0 ? p.near : 0.1,
    orthoHalfHeightM,
  };
}

function isNodeInsideFrustum(
  node: CdlodNode,
  view: CdlodCameraInput,
  guardBandM = CDLOD_FRUSTUM_GUARD_BAND_M_V1,
): boolean {
  const [minX, minZ] = node.originXZ;
  const maxX = minX + node.sizeM;
  const maxZ = minZ + node.sizeM;
  for (const p of view.frustumPlanes) {
    const px = p.nx >= 0 ? maxX : minX;
    const py = p.ny >= 0 ? node.maxY : node.minY;
    const pz = p.nz >= 0 ? maxZ : minZ;
    if (p.nx * px + p.ny * py + p.nz * pz + p.d < -guardBandM) return false;
  }
  const fx = (view.forward[0] >= 0 ? maxX : minX) - view.position[0];
  const fy = (view.forward[1] >= 0 ? node.maxY : node.minY) - view.position[1];
  const fz = (view.forward[2] >= 0 ? maxZ : minZ) - view.position[2];
  return fx * view.forward[0] + fy * view.forward[1] + fz * view.forward[2] > 0;
}

function nodesAdjacent(a: CdlodNode, b: CdlodNode): boolean {
  const [ax1, az1, aw, ah] = a.quadRect;
  const [bx1, bz1, bw, bh] = b.quadRect;
  const xTouch = (ax1 + aw === bx1 || bx1 + bw === ax1) && az1 < bz1 + bh && bz1 < az1 + ah;
  const zTouch = (az1 + ah === bz1 || bz1 + bh === az1) && ax1 < bx1 + bw && bx1 < ax1 + aw;
  return xTouch || zTouch;
}

function requireCdlodNode(nodes: readonly CdlodNode[], nodeId: number): CdlodNode {
  const node = nodes[nodeId];
  if (!node) {
    throw new Error(`Missing CDLOD quadtree node ${nodeId}.`);
  }
  return node;
}

function applyFinerNeighborSeamMasks(
  finer: CdlodNode,
  finerIdx: number,
  coarser: CdlodNode,
  coarserIdx: number,
  edgeMasks: Uint8Array,
  morphLockMasks: Uint8Array,
): void {
  const [fx, fz, fw, fh] = finer.quadRect;
  const [cx, cz, cw, ch] = coarser.quadRect;
  const fx2 = fx + fw;
  const fz2 = fz + fh;
  const cx2 = cx + cw;
  const cz2 = cz + ch;
  if (fx > cx2 || cx > fx2 || fz > cz2 || cz > fz2) return;

  const xOverlap = fx < cx2 && cx < fx2;
  const zOverlap = fz < cz2 && cz < fz2;
  if (cz2 === fz && xOverlap) {
    edgeMasks[finerIdx] = (edgeMasks[finerIdx] ?? 0) | CdlodEdgeMaskV1.TOP;
    morphLockMasks[coarserIdx] = (morphLockMasks[coarserIdx] ?? 0) | CdlodMorphLockMask.BOTTOM;
  } else if (cx === fx2 && zOverlap) {
    edgeMasks[finerIdx] = (edgeMasks[finerIdx] ?? 0) | CdlodEdgeMaskV1.RIGHT;
    morphLockMasks[coarserIdx] = (morphLockMasks[coarserIdx] ?? 0) | CdlodMorphLockMask.LEFT;
  } else if (cz === fz2 && xOverlap) {
    edgeMasks[finerIdx] = (edgeMasks[finerIdx] ?? 0) | CdlodEdgeMaskV1.BOTTOM;
    morphLockMasks[coarserIdx] = (morphLockMasks[coarserIdx] ?? 0) | CdlodMorphLockMask.TOP;
  } else if (cx2 === fx && zOverlap) {
    edgeMasks[finerIdx] = (edgeMasks[finerIdx] ?? 0) | CdlodEdgeMaskV1.LEFT;
    morphLockMasks[coarserIdx] = (morphLockMasks[coarserIdx] ?? 0) | CdlodMorphLockMask.RIGHT;
  } else if (fx2 === cx && fz2 === cz) {
    morphLockMasks[coarserIdx] = (morphLockMasks[coarserIdx] ?? 0) | CdlodMorphLockMask.TOP_LEFT;
  } else if (fx === cx2 && fz2 === cz) {
    morphLockMasks[coarserIdx] = (morphLockMasks[coarserIdx] ?? 0) | CdlodMorphLockMask.TOP_RIGHT;
  } else if (fx === cx2 && fz === cz2) {
    morphLockMasks[coarserIdx] =
      (morphLockMasks[coarserIdx] ?? 0) | CdlodMorphLockMask.BOTTOM_RIGHT;
  } else if (fx2 === cx && fz === cz2) {
    morphLockMasks[coarserIdx] = (morphLockMasks[coarserIdx] ?? 0) | CdlodMorphLockMask.BOTTOM_LEFT;
  }
}

function balanceAndComputeEdges(
  nodes: readonly CdlodNode[],
  initialSelectedIds: readonly number[],
  nextSplit: Set<number>,
) {
  let workingIds = [...initialSelectedIds];
  let neighborPasses = 0;
  for (let pass = 0; pass < CDLOD_MAX_NEIGHBOR_PASSES; pass++) {
    const toSplit = new Set<number>();
    for (const [i, idA] of workingIds.entries()) {
      const a = requireCdlodNode(nodes, idA);
      for (let j = i + 1; j < workingIds.length; j++) {
        const idB = workingIds[j];
        if (idB === undefined) continue;
        const b = requireCdlodNode(nodes, idB);
        if (nodesAdjacent(a, b) && Math.abs(a.depth - b.depth) > 1) {
          toSplit.add(a.depth < b.depth ? a.id : b.id);
        }
      }
    }
    if (toSplit.size === 0) break;
    neighborPasses = pass + 1;
    const expanded: number[] = [];
    for (const id of workingIds) {
      const candidate = requireCdlodNode(nodes, id);
      if (toSplit.has(id) && candidate.children) {
        expanded.push(...candidate.children);
        nextSplit.add(id);
      } else {
        expanded.push(id);
      }
    }
    workingIds = expanded;
  }
  const sortedSelectedIds = workingIds.toSorted((a, b) => a - b);
  const edgeMasks = new Uint8Array(sortedSelectedIds.length);
  const morphLockMasks = new Uint8Array(sortedSelectedIds.length);
  let maxNeighborDelta = 0;
  for (const [i, idA] of sortedSelectedIds.entries()) {
    const a = requireCdlodNode(nodes, idA);
    for (let j = i + 1; j < sortedSelectedIds.length; j++) {
      const idB = sortedSelectedIds[j];
      if (idB === undefined) continue;
      const b = requireCdlodNode(nodes, idB);
      if (nodesAdjacent(a, b)) {
        maxNeighborDelta = Math.max(maxNeighborDelta, Math.abs(a.depth - b.depth));
      }
      if (b.depth < a.depth) {
        applyFinerNeighborSeamMasks(a, i, b, j, edgeMasks, morphLockMasks);
      } else if (a.depth < b.depth) {
        applyFinerNeighborSeamMasks(b, j, a, i, edgeMasks, morphLockMasks);
      }
    }
  }
  return { sortedSelectedIds, edgeMasks, morphLockMasks, maxNeighborDelta, neighborPasses };
}

const axisDist = (v: number, lo: number, hi: number): number =>
  v < lo ? lo - v : v > hi ? v - hi : 0;

export class CdlodQuadtreeSelector {
  private hierarchy: CdlodHierarchy;
  private splitNodes = new Set<number>();

  constructor(hierarchy?: CdlodHierarchy) {
    this.hierarchy = hierarchy ?? buildCdlodHierarchy();
  }
  setHierarchy(hierarchy: CdlodHierarchy): void {
    this.hierarchy = hierarchy;
    this.splitNodes.clear();
  }
  getHierarchy(): CdlodHierarchy {
    return this.hierarchy;
  }
  resetHysteresis(): void {
    this.splitNodes.clear();
  }

  select(
    cameraOrInput: Camera | CdlodCameraInput,
    policyInput: ResolvedQualityPolicy | CdlodSelectionPolicy,
    options?: {
      includeCoarseShadowCasters?: boolean | undefined;
      viewportHeightPx?: number | undefined;
      shadowCasterBounds?: CdlodShadowCasterBounds | null | undefined;
    },
  ): CdlodSelectionResult {
    const view =
      'frustumPlanes' in cameraOrInput
        ? cameraOrInput
        : extractCdlodCameraInput(cameraOrInput, options?.viewportHeightPx);
    const isResolved = 'cdlod' in policyInput;
    const ordSse = isResolved ? policyInput.cdlod.ordinarySsePx : policyInput.ordinarySsePx;
    const skySse = isResolved ? policyInput.cdlod.skylineSsePx : policyInput.skylineSsePx;
    const splitMult = isResolved
      ? CDLOD_SPLIT_MULTIPLIER
      : (policyInput.splitMultiplier ?? CDLOD_SPLIT_MULTIPLIER);
    const mergeMult = isResolved
      ? CDLOD_MERGE_MULTIPLIER
      : (policyInput.mergeMultiplier ?? CDLOD_MERGE_MULTIPLIER);
    const includeShadow = options?.includeCoarseShadowCasters ?? true;
    const scb = options?.shadowCasterBounds ?? null;
    const keepOffscreen = (n: CdlodNode) =>
      includeShadow && (!scb || isCdlodNodeShadowRelevant(n, view, scb));
    const nextSplit = new Set<number>();
    const selectedIds: number[] = [];
    let culledNodes = 0;
    let shadowCasters = 0;
    const projDenom = 2 * Math.max(Math.tan(view.verticalFovRad * 0.5), 1e-4);

    const visit = (nodeId: number): void => {
      const node = this.hierarchy.nodes[nodeId];
      if (!node) return;
      const inFrustum = isNodeInsideFrustum(node, view);
      if (!inFrustum && !keepOffscreen(node)) {
        culledNodes++;
        return;
      }
      const [minX, minZ] = node.originXZ;
      const dx = axisDist(view.position[0], minX, minX + node.sizeM);
      const dy = axisDist(view.position[1], node.minY, node.maxY);
      const dz = axisDist(view.position[2], minZ, minZ + node.sizeM);
      const safeDist = Math.max(Math.hypot(dx, dy, dz), Math.max(view.nearDistance, 1e-4));
      const wasSplit = this.splitNodes.has(nodeId);
      const midX = minX + node.sizeM * 0.5;
      const midZ = minZ + node.sizeM * 0.5;
      const fwdHorizLen = Math.hypot(view.forward[0], view.forward[2]);
      const forwardDotM =
        fwdHorizLen > 1e-4
          ? ((midX - view.position[0]) * view.forward[0] +
              (midZ - view.position[2]) * view.forward[2]) /
            fwdHorizLen
          : 0;
      const inNearView =
        scb === null
          ? true
          : isNodeInsideFrustum(node, view, 0) && forwardDotM > -node.sizeM * 0.15;
      const nearSubdivEligible =
        inNearView &&
        safeDist < CDLOD_NEAR_SUBDIV_RADIUS_M &&
        node.maxY - node.minY >= CDLOD_NEAR_SUBDIV_MIN_RELIEF_M;
      let shouldSplit = false;
      if (node.children) {
        if (node.depth < CDLOD_BASE_DEPTH) {
          const scale =
            view.orthoHalfHeightM !== null &&
            view.orthoHalfHeightM !== undefined &&
            view.orthoHalfHeightM > 0
              ? view.viewportHeightPx / Math.max(2 * view.orthoHalfHeightM, 1e-4)
              : view.viewportHeightPx / (projDenom * safeDist);
          const norm = Math.max(
            (node.ordinaryError * scale) / Math.max(ordSse, 1e-4),
            (node.skylineError * scale) / Math.max(skySse, 1e-4),
          );
          const nearForceDist = wasSplit
            ? CDLOD_NEAR_SUBDIV_DEPTH4_MERGE_M
            : CDLOD_NEAR_SUBDIV_DEPTH4_SPLIT_M;
          shouldSplit =
            norm > (wasSplit ? mergeMult : splitMult) ||
            (nearSubdivEligible && safeDist < nearForceDist);
        } else if (nearSubdivEligible) {
          const nearThresholdM =
            node.depth === CDLOD_BASE_DEPTH
              ? wasSplit
                ? CDLOD_NEAR_SUBDIV_DEPTH4_MERGE_M
                : CDLOD_NEAR_SUBDIV_DEPTH4_SPLIT_M
              : wasSplit
                ? CDLOD_NEAR_SUBDIV_DEPTH5_MERGE_M
                : CDLOD_NEAR_SUBDIV_DEPTH5_SPLIT_M;
          shouldSplit = safeDist < nearThresholdM;
        }
      }
      if (node.children && shouldSplit) {
        nextSplit.add(nodeId);
        for (const childId of node.children) visit(childId);
      } else {
        selectedIds.push(nodeId);
        if (!inFrustum) shadowCasters++;
      }
    };

    for (const rootId of this.hierarchy.roots) visit(rootId);
    let splitCount = 0;
    for (const id of nextSplit) if (!this.splitNodes.has(id)) splitCount++;
    let mergeCount = 0;
    for (const id of this.splitNodes) if (!nextSplit.has(id)) mergeCount++;

    const { sortedSelectedIds, edgeMasks, morphLockMasks, maxNeighborDelta, neighborPasses } =
      balanceAndComputeEdges(this.hierarchy.nodes, selectedIds, nextSplit);
    this.splitNodes = nextSplit;
    const selectedSet = new Set(sortedSelectedIds);
    const countHoles = (id: number): number => {
      if (selectedSet.has(id)) return 0;
      const n = requireCdlodNode(this.hierarchy.nodes, id);
      if (!isNodeInsideFrustum(n, view) && !keepOffscreen(n)) return 0;
      return n.children ? n.children.reduce((acc, c) => acc + countHoles(c), 0) : 1;
    };
    const coverageHoles = this.hierarchy.roots.reduce((sum, id) => sum + countHoles(id), 0);
    const patches: SelectedCdlodPatch[] = sortedSelectedIds.map((id, i) => {
      const n = requireCdlodNode(this.hierarchy.nodes, id);
      const [morphStart, morphEnd] = computeMorphRange(n.lodLevel);
      return {
        nodeId: id,
        originXZ: n.originXZ,
        sizeM: n.sizeM,
        lodLevel: n.lodLevel,
        depth: n.depth,
        edgeMask: edgeMasks[i] ?? 0,
        morphLockMask: morphLockMasks[i] ?? 0,
        morphStart,
        morphEnd,
      };
    });

    return {
      patches,
      diagnostics: {
        patchCount: patches.length,
        coverageHoles,
        maxNeighborDelta,
        culledNodes,
        splitCount,
        mergeCount,
        neighborPasses,
        shadowCasters,
      },
    };
  }
}
