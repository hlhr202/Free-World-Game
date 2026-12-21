import * as THREE from 'three/webgpu';
import type { FrustumPlaneLike } from './foliage-direct-instancing';
import type { ForestUniformBag, TreeStandardNodeMaterial } from './tree-material';

export const TREE_LOD_ERRORS_M = [0.0, 0.045, 0.13, 0.22] as const;

export function selectTreeLodCpu(
  distM: number,
  scale: number,
  focalPx: number,
  curr: 0 | 1 | 2 | 3,
  sp = 0.55,
  mg = 0.4,
  err: readonly [number, number, number, number] = TREE_LOD_ERRORS_M,
): 0 | 1 | 2 | 3 {
  const proj = (focalPx * scale) / Math.max(distM, 0.5);
  if (proj * err[3] < (curr >= 3 ? sp : mg)) return 3;
  if (proj * err[2] < (curr >= 2 ? sp : mg)) return 2;
  return proj * err[1] < (curr >= 1 ? sp : mg) ? 1 : 0;
}

export interface ShadowCascadeSliceLike {
  readonly rowX: { readonly x: number; readonly y: number; readonly z: number; readonly w: number };
  readonly rowY: { readonly x: number; readonly y: number; readonly z: number; readonly w: number };
  readonly rect: { readonly x: number; readonly y: number; readonly z: number; readonly w: number };
}

export interface ForestCpuCullParams {
  treeData: Float32Array;
  treeCount: number;
  camX: number;
  camY: number;
  camZ: number;
  focalPx: number;
  splitPx: number;
  mergePx: number;
  densityLimit: number;
  dtSteps: number;
  lodErrors: readonly [number, number, number, number];
  planes: readonly FrustumPlaneLike[];
  sunVisibility: number;
  activeShadowCascades: number;
  shadowCascades: readonly ShadowCascadeSliceLike[];
  outSlots: Float32Array;
}

/**
 * Zero-allocation CPU counterpart to `buildForestCullCompute`, used on Safari / WebKit
 * so all 90 main + CSM shadow tree batches render via direct `drawIndexed(..., instanceCount)`
 * with contiguous `(treeId, dither)` slot ranges and zero `drawIndexedIndirect` calls.
 */
export class ForestCpuCuller {
  readonly bucketCounts: Uint32Array;
  readonly bucketOffsets: Uint32Array;
  private readonly cursors: Uint32Array;
  private readonly lodState: Float32Array;
  private readonly emitBuckets: Uint8Array;
  private readonly emitTreeIds: Uint16Array;
  private readonly emitDithers: Float32Array;
  private readonly residentCap: number;
  private readonly variantCount: number;
  private readonly lodCount: number;
  private readonly mainBucketCount: number;
  private readonly totalBuckets: number;

  constructor(options: {
    residentCap: number;
    variantCount: number;
    lodCount: number;
    maxShadowCascades: number;
  }) {
    this.residentCap = options.residentCap;
    this.variantCount = options.variantCount;
    this.lodCount = options.lodCount;
    this.mainBucketCount = options.variantCount * options.lodCount;
    this.totalBuckets = this.mainBucketCount + options.maxShadowCascades * options.variantCount;

    const maxEmissions = (2 + options.maxShadowCascades) * options.residentCap;
    this.bucketCounts = new Uint32Array(this.totalBuckets);
    this.bucketOffsets = new Uint32Array(this.totalBuckets);
    this.cursors = new Uint32Array(this.totalBuckets);
    this.lodState = new Float32Array(options.residentCap * 4);
    this.emitBuckets = new Uint8Array(maxEmissions);
    this.emitTreeIds = new Uint16Array(maxEmissions);
    this.emitDithers = new Float32Array(maxEmissions);
    this.resetLodState();
  }

  resetLodState(): void {
    for (let i = 0; i < this.residentCap; i++) {
      const o = i * 4;
      this.lodState[o] = 3;
      this.lodState[o + 1] = 3;
      this.lodState[o + 2] = 15;
      this.lodState[o + 3] = 0;
    }
  }

  cull(params: ForestCpuCullParams): number {
    const {
      treeData,
      camX,
      camY,
      camZ,
      focalPx,
      splitPx,
      mergePx,
      densityLimit,
      dtSteps,
      lodErrors,
      planes,
      sunVisibility,
      shadowCascades,
      outSlots,
    } = params;

    const count = Math.min(this.residentCap, Math.max(0, params.treeCount));
    const activeCascades =
      sunVisibility > 0.01 ? Math.min(shadowCascades.length, params.activeShadowCascades) : 0;

    this.bucketCounts.fill(0);
    let emitCount = 0;

    for (let i = 0; i < count; i++) {
      const base = i * 8;
      const seed = treeData[base + 7]!;
      const scaledSeed = seed * 0.0001234567;
      const densFrac = scaledSeed - Math.floor(scaledSeed);
      if (densFrac > densityLimit) continue;

      const sXZ = treeData[base + 4]!;
      const sY = treeData[base + 5]!;
      const scale = Math.max(sXZ, sY);
      const variant = Math.min(this.variantCount - 1, Math.max(0, Math.trunc(treeData[base + 6]!)));
      const cx = treeData[base]!;
      const cy = treeData[base + 1]! + sY * 7.5;
      const cz = treeData[base + 2]!;
      const rad = scale * 10.5;

      for (let c = 0; c < activeCascades; c++) {
        const sc = shadowCascades[c]!;
        const lx = sc.rowX.x * cx + sc.rowX.y * cy + sc.rowX.z * cz + sc.rowX.w;
        const ly = sc.rowY.x * cx + sc.rowY.y * cy + sc.rowY.z * cz + sc.rowY.w;
        if (
          lx + rad >= sc.rect.x &&
          lx - rad <= sc.rect.y &&
          ly + rad >= sc.rect.z &&
          ly - rad <= sc.rect.w
        ) {
          const sb = this.mainBucketCount + c * this.variantCount + variant;
          this.bucketCounts[sb]!++;
          this.emitBuckets[emitCount] = sb;
          this.emitTreeIds[emitCount] = i;
          this.emitDithers[emitCount] = 31.0;
          emitCount++;
        }
      }

      let visMain = true;
      for (let p = 0; p < planes.length; p++) {
        const pl = planes[p]!;
        if (pl.normal.x * cx + pl.normal.y * cy + pl.normal.z * cz + pl.constant < -rad) {
          visMain = false;
          break;
        }
      }
      if (!visMain) continue;

      const camDist = Math.hypot(cx - camX, cy - camY, cz - camZ);
      const stIdx = i * 4;
      const curr = this.lodState[stIdx]! as 0 | 1 | 2 | 3;
      const prev = this.lodState[stIdx + 1]! as 0 | 1 | 2 | 3;
      let prog = this.lodState[stIdx + 2]!;
      const target = selectTreeLodCpu(camDist, scale, focalPx, curr, splitPx, mergePx, lodErrors);

      let nC = curr;
      let nP = prev;
      if (prog >= 15.0 && target !== curr) {
        nP = curr;
        nC = target;
        prog = 0.0;
      } else {
        prog = Math.min(15.0, prog + dtSteps);
      }
      this.lodState[stIdx] = nC;
      this.lodState[stIdx + 1] = nP;
      this.lodState[stIdx + 2] = prog;
      this.lodState[stIdx + 3] = 1.0;

      const vBase = variant * this.lodCount;
      if (prog < 15.0 && nC !== nP) {
        const step = Math.floor(prog);
        const bCurr = vBase + nC;
        const bPrev = vBase + nP;
        this.bucketCounts[bCurr]!++;
        this.emitBuckets[emitCount] = bCurr;
        this.emitTreeIds[emitCount] = i;
        this.emitDithers[emitCount] = 16.0 + step;
        emitCount++;

        this.bucketCounts[bPrev]!++;
        this.emitBuckets[emitCount] = bPrev;
        this.emitTreeIds[emitCount] = i;
        this.emitDithers[emitCount] = step;
        emitCount++;
      } else {
        const bCurr = vBase + nC;
        this.bucketCounts[bCurr]!++;
        this.emitBuckets[emitCount] = bCurr;
        this.emitTreeIds[emitCount] = i;
        this.emitDithers[emitCount] = 31.0;
        emitCount++;
      }
    }

    let totalSlots = 0;
    for (let b = 0; b < this.totalBuckets; b++) {
      this.bucketOffsets[b] = totalSlots;
      this.cursors[b] = totalSlots;
      totalSlots += this.bucketCounts[b]!;
    }

    const maxWritableSlots = outSlots.length >>> 1;
    for (let k = 0; k < emitCount; k++) {
      const b = this.emitBuckets[k]!;
      const dst = this.cursors[b]!;
      this.cursors[b] = dst + 1;
      if (dst < maxWritableSlots) {
        const o = dst * 2;
        outSlots[o] = this.emitTreeIds[k]!;
        outSlots[o + 1] = this.emitDithers[k]!;
      }
    }

    return Math.min(totalSlots, maxWritableSlots);
  }
}

export interface DirectTreeBatch {
  mesh: THREE.Mesh;
  instGeo: THREE.InstancedBufferGeometry;
  mat: TreeStandardNodeMaterial;
  bucketIdx: number;
}

export function extractTreePrims(root: THREE.Group): {
  trunk?: THREE.BufferGeometry;
  foliage?: THREE.BufferGeometry;
  first?: THREE.BufferGeometry;
} {
  const res: {
    trunk?: THREE.BufferGeometry;
    foliage?: THREE.BufferGeometry;
    first?: THREE.BufferGeometry;
  } = {};
  root.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    if (!res.first) res.first = m.geometry;
    const mn = Array.isArray(m.material) ? '' : (m.material?.name ?? '').toLowerCase();
    const lb = String(m.userData?.label ?? m.name ?? '').toLowerCase();
    if (mn.includes('trunk') || mn.includes('bark') || lb.includes('trunk')) res.trunk = m.geometry;
    else if (mn.includes('foliage') || mn.includes('leaf') || lb.includes('foliage'))
      res.foliage = m.geometry;
    else if (!res.trunk) res.trunk = m.geometry;
    else if (!res.foliage) res.foliage = m.geometry;
  });
  return res;
}

export function syncDirectForestBatches(
  culler: ForestCpuCuller,
  batches: readonly DirectTreeBatch[],
  bucketSlotsAttr: THREE.StorageBufferAttribute,
  treeDataAttr: THREE.StorageBufferAttribute,
  treeCount: number,
  bag: ForestUniformBag,
  planes: readonly FrustumPlaneLike[],
): void {
  const cam = bag.cam.value;
  const lod = bag.lod.value;
  const totalSlots = culler.cull({
    treeData: treeDataAttr.array as Float32Array,
    treeCount,
    camX: cam.x,
    camY: cam.y,
    camZ: cam.z,
    focalPx: cam.w,
    splitPx: lod.y,
    mergePx: lod.z,
    densityLimit: lod.w,
    dtSteps: bag.dt.value,
    lodErrors: TREE_LOD_ERRORS_M,
    planes,
    sunVisibility: bag.sunDir?.value.w ?? 1,
    activeShadowCascades: bag.shadowCtl?.value.y ?? 0,
    shadowCascades: (bag.shadowCasc ?? []).map((sc) => ({
      rowX: sc.rowX.value,
      rowY: sc.rowY.value,
      rect: sc.rect.value,
    })),
    outSlots: bucketSlotsAttr.array as Float32Array,
  });
  if (totalSlots > 0) {
    bucketSlotsAttr.clearUpdateRanges();
    bucketSlotsAttr.addUpdateRange(0, totalSlots * 2);
    bucketSlotsAttr.needsUpdate = true;
  }
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i]!;
    const cnt = culler.bucketCounts[batch.bucketIdx]!;
    if (batch.mat.bucketBaseUniform) {
      batch.mat.bucketBaseUniform.value = culler.bucketOffsets[batch.bucketIdx]!;
    }
    batch.instGeo.instanceCount = cnt;
    batch.mesh.visible = cnt > 0;
  }
}

export function syncForestShadowCascades(
  camera: THREE.Camera,
  shadowCameras: readonly THREE.Camera[],
  maxCascades: number,
  bag: ForestUniformBag,
  state: {
    hasPrev: boolean;
    prevPos: THREE.Vector3;
    prevDir: THREE.Vector3;
    tmpDir: THREE.Vector3;
  },
): void {
  camera.getWorldDirection(state.tmpDir);
  const moved = state.hasPrev ? state.prevPos.distanceTo(camera.position) : 0;
  const turned = state.hasPrev ? state.prevDir.angleTo(state.tmpDir) : 0;
  state.prevPos.copy(camera.position);
  state.prevDir.copy(state.tmpDir);
  state.hasPrev = true;
  const count = Math.min(maxCascades, shadowCameras.length);
  bag.shadowCtl!.value.y = count;
  for (let c = 0; c < count; c++) {
    const cam = shadowCameras[c] as THREE.OrthographicCamera;
    const sc = bag.shadowCasc![c]!;
    const e = cam.matrixWorldInverse.elements;
    sc.rowX.value.set(e[0]!, e[4]!, e[8]!, e[12]!);
    sc.rowY.value.set(e[1]!, e[5]!, e[9]!, e[13]!);
    const half = Math.max(cam.right - cam.left, cam.top - cam.bottom) * 0.5;
    const g = 2 + moved + half * (0.05 + 2 * Math.min(turned, 0.5));
    sc.rect.value.set(cam.left - g, cam.right + g, cam.bottom - g, cam.top + g);
  }
}
