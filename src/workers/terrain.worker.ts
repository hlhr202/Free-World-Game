import { DEFAULT_TERRAIN_MATERIAL_CATALOG } from '../data/terrain';
import { DEFAULT_VEGETATION_CATALOG } from '../data/vegetation';
import type { TerrainMaterial, TerrainRecipe } from '../schemas/terrain';
import type { VegetationProfile } from '../schemas/vegetation';
import { generateEcosystemPlacements } from './terrain-ecosystem';
import {
  clamp01,
  generateTerrainSnapshot,
  smootherstep,
  type PlayableCoreField,
  type TerrainDomainMeta,
  type TerrainSnapshotResult,
} from './terrain-noise';

export interface TerrainWorkerRequest {
  requestId: number;
  recipe: TerrainRecipe;
  vegetation?: VegetationProfile;
  material?: TerrainMaterial;
}

export interface TerrainWorkerSuccess {
  requestId: number;
  ok: true;
  buildTimeMs: number;
  recipeHashHex: string;
  domain: TerrainDomainMeta;
  playableCore: PlayableCoreField;
  /** Row-major (z * samplesX + x, +X East, +Z South) 513x513 heightfield in metres. */
  heights513: Float32Array;
  /** CDLOD mip hierarchy: [513x513, 257x257, 129x129, 65x65, 33x33, 17x17]. */
  heightMips: Float32Array[];
  /** Row-major 513x513x3 unit Y-up normals [nx, ny, nz]. */
  normals513: Float32Array;
  /** Row-major 513x513x4 RGBA8 semantic weights [Grass, Dirt, Rock, Damp] in 0..255. */
  semantic513: Uint8Array;
  /** Row-major 513x513x4 RGBA8 macro surface [srgbR, srgbG, srgbB, linearRoughness]. */
  macro513: Uint8Array;
  /** Row-major 513x513x4 RGBA8 [rawGrassCov, grassEligibleCov, treeCanopyCov, gameplayMask]. */
  vegMacro513: Uint8Array;
  /** Row-major 513x513 R8 normalized moisture [0..255]. */
  moisture513: Uint8Array;
  /** Row-major 513x513 R8 normalized exposure [0..255]. */
  exposure513: Uint8Array;
  /** Row-major 513x513 R8 gameplay/road carve mask [0..255]. */
  gameplayMask513: Uint8Array;
  /** Compact tree placement table, stride 8: [x, y, z, yaw, scaleXZ, scaleY, variantIndex, seed]. */
  trees: Float32Array;
  treeCount: number;
  /** Sparse foliage & mossy rock table, stride 8: [x, y, z, yaw, scaleXZ, scaleY, speciesIndex, variantIndex]. */
  sparseFoliage: Float32Array;
  sparseCount: number;
}

export interface TerrainWorkerError {
  requestId: number;
  ok: false;
  error: string;
}

export type TerrainWorkerResponse = TerrainWorkerSuccess | TerrainWorkerError;

export interface TerrainWorkerRunOptions {
  forceSync?: boolean;
  signal?: AbortSignal;
}

const linearToSrgbByte = (v: number): number => {
  const c = clamp01(v);
  return Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255);
};

function macroNoiseBand(wx: number, wz: number, cellM: number, seed: number): number {
  const x = wx / cellM;
  const z = wz / cellM;
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = smootherstep(0, 1, x - x0);
  const tz = smootherstep(0, 1, z - z0);
  const lat = (lx: number, lz: number): number => {
    let h = (seed ^ Math.imul(lx, 0x85ebca6b) ^ Math.imul(lz, 0x27d4eb2f)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
    return (((h ^ (h >>> 16)) >>> 0) / 0xffffffff) * 2 - 1;
  };
  const a = lat(x0, z0);
  const b = lat(x0 + 1, z0);
  const c = lat(x0, z0 + 1);
  const d = lat(x0 + 1, z0 + 1);
  const u = a + (b - a) * tx;
  return u + (c + (d - c) * tx - u) * tz;
}

function buildMacroSurface513(snap: TerrainSnapshotResult, material: TerrainMaterial): Uint8Array {
  const { originX, originZ, extentX, extentZ, samplesX, samplesZ } = snap.domain;
  const macro513 = new Uint8Array(samplesX * samplesZ * 4);
  const pal = [
    material.macroSurface.grass.colorLinear,
    material.macroSurface.dirt.colorLinear,
    material.macroSurface.rock.colorLinear,
    material.macroSurface.damp.colorLinear,
  ] as const;
  const rgh = [
    material.macroSurface.grass.roughness,
    material.macroSurface.dirt.roughness,
    material.macroSurface.rock.roughness,
    material.macroSurface.damp.roughness,
  ] as const;

  for (let z = 0; z < samplesZ; z++) {
    const wz = originZ + (extentZ * z) / (samplesZ - 1);
    const zP = Math.max(0, z - 1) * samplesX;
    const zC = z * samplesX;
    const zN = Math.min(samplesZ - 1, z + 1) * samplesX;
    for (let x = 0; x < samplesX; x++) {
      const wx = originX + (extentX * x) / (samplesX - 1);
      const idx = zC + x;
      const o4 = idx * 4;
      const h = snap.heights513[idx]!;
      const mean =
        (snap.heights513[zC + Math.max(0, x - 1)]! +
          snap.heights513[zC + Math.min(samplesX - 1, x + 1)]! +
          snap.heights513[zP + x]! +
          snap.heights513[zN + x]!) *
        0.25;
      const curv = mean - h;
      const relElev = h - mean;
      const w0 = snap.semanticWeights513[o4]!;
      const w1 = snap.semanticWeights513[o4 + 1]!;
      const w2 = snap.semanticWeights513[o4 + 2]!;
      const w3 = snap.semanticWeights513[o4 + 3]!;
      const moist = snap.signals513[o4 + 1]!;
      const exp = snap.signals513[o4 + 2]!;
      const ny = Math.max(1e-4, snap.normals513[idx * 3 + 1]!);
      const slope = Math.sqrt(Math.max(0, 1 / (ny * ny) - 1));
      const flow = snap.signals513[o4 + 3]!;

      const n128 = macroNoiseBand(wx * 0.91 + wz * 0.41, wz * 0.91 - wx * 0.41, 128, 0x51ed270b);
      const n256 = macroNoiseBand(wx * 0.62 - wz * 0.78, wz * 0.62 + wx * 0.78, 256, 0x9e3779b9);
      const n512 = macroNoiseBand(wx * 0.33 + wz * 0.94, wz * 0.33 - wx * 0.94, 512, 0xc2b2ae35);
      const broad = n128 * 0.012 + n256 * 0.02 + n512 * 0.03;
      const elevTint = Math.max(-0.08, Math.min(0.12, relElev * 0.0025));
      // Natural alpine granite/slate contrast: dark weathered faces, crisp crests & shadowed couloirs
      const n44 = macroNoiseBand(wx * 0.77 - wz * 0.64, wz * 0.77 + wx * 0.64, 44, 0x27d4eb2f);
      const alpineFactor = clamp01((h - 58) / 135) * w2;
      const ridgeCrest = clamp01(-curv / 1.8) * w2;
      const gullyAo = clamp01(curv / 1.7 + Math.log1p(Math.max(0, flow)) * 0.2) * w2;
      // Pale scree/frost collects only inside concave high-altitude cirque pockets (curv > 0.25), never blanketing whole cones
      const cirqueScree =
        clamp01((h - 128) / 55) *
        clamp01((curv - 0.18) / 1.2) *
        clamp01(1 - (slope - 0.55) / 0.45) *
        w2;
      const rockLift =
        -alpineFactor * 0.045 +
        n44 * 0.028 * w2 +
        ridgeCrest * 0.075 -
        gullyAo * 0.125 +
        cirqueScree * 0.22;

      const mr =
        pal[0][0] * w0 +
        pal[1][0] * w1 +
        pal[2][0] * w2 +
        pal[3][0] * w3 +
        broad +
        exp * 0.028 +
        elevTint +
        rockLift;
      const mg =
        pal[0][1] * w0 +
        pal[1][1] * w1 +
        pal[2][1] * w2 +
        pal[3][1] * w3 +
        broad * 0.75 +
        moist * 0.032 -
        exp * 0.016 +
        rockLift * 0.98 +
        cirqueScree * 0.02;
      const mb =
        pal[0][2] * w0 +
        pal[1][2] * w1 +
        pal[2][2] * w2 +
        pal[3][2] * w3 +
        broad * 0.35 +
        Math.min(1, flow) * 0.016 -
        moist * 0.008 +
        rockLift * 1.08 +
        alpineFactor * 0.022 +
        cirqueScree * 0.045;
      const rough =
        rgh[0] * w0 +
        rgh[1] * w1 +
        rgh[2] * w2 +
        rgh[3] * w3 +
        moist * 0.045 -
        Math.min(1, slope) * 0.06 -
        exp * 0.035 +
        Math.max(-0.03, Math.min(0.03, n256 * 0.012 + n512 * 0.018));

      macro513[o4] = linearToSrgbByte(mr);
      macro513[o4 + 1] = linearToSrgbByte(mg);
      macro513[o4 + 2] = linearToSrgbByte(mb);
      macro513[o4 + 3] = Math.round(clamp01(rough) * 255);
    }
  }
  return macro513;
}

export function buildTerrainWorkerPayload(req: TerrainWorkerRequest): TerrainWorkerSuccess {
  const t0 = performance.now();
  const material = req.material ?? DEFAULT_TERRAIN_MATERIAL_CATALOG.materials.default!;
  const vegetation = req.vegetation ?? DEFAULT_VEGETATION_CATALOG.profiles.default!;
  const snap = generateTerrainSnapshot(req.recipe, vegetation);
  const eco = generateEcosystemPlacements(req.recipe, snap, vegetation);
  const macro513 = buildMacroSurface513(snap, material);
  const n = snap.heights513.length;
  const moisture513 = new Uint8Array(n);
  const exposure513 = new Uint8Array(n);
  const gameplayMask513 = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    gameplayMask513[i] = Math.round(clamp01(snap.signals513[i * 4]!) * 255);
    moisture513[i] = Math.round(clamp01(snap.signals513[i * 4 + 1]!) * 255);
    exposure513[i] = Math.round(clamp01(snap.signals513[i * 4 + 2]!) * 255);
  }
  const buildTimeMs = performance.now() - t0;

  return {
    requestId: req.requestId,
    ok: true,
    buildTimeMs,
    recipeHashHex: snap.recipeHashHex,
    domain: snap.domain,
    playableCore: snap.playableCore,
    heights513: snap.heights513,
    heightMips: snap.heightMips,
    normals513: snap.normals513,
    semantic513: snap.semantic513,
    macro513,
    vegMacro513: eco.vegMacro513,
    moisture513,
    exposure513,
    gameplayMask513,
    trees: eco.trees,
    treeCount: eco.treeCount,
    sparseFoliage: eco.sparseFoliage,
    sparseCount: eco.sparseCount,
  };
}

export function collectTerrainTransferables(res: TerrainWorkerSuccess): Transferable[] {
  const set = new Set<ArrayBuffer>();
  const add = (view: ArrayBufferView): void => {
    if (view.buffer instanceof ArrayBuffer) set.add(view.buffer);
  };
  add(res.playableCore.heights);
  add(res.heights513);
  for (let i = 0; i < res.heightMips.length; i++) add(res.heightMips[i]!);
  add(res.normals513);
  add(res.semantic513);
  add(res.macro513);
  add(res.vegMacro513);
  add(res.moisture513);
  add(res.exposure513);
  add(res.gameplayMask513);
  add(res.trees);
  add(res.sparseFoliage);
  return Array.from(set);
}

interface PendingJob {
  resolve: (value: TerrainWorkerSuccess) => void;
  reject: (reason: unknown) => void;
}

export class TerrainWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private pending = new Map<number, PendingJob>();
  private disposed = false;

  private getWorker(): Worker {
    if (this.disposed) throw new Error('TerrainWorkerClient has been disposed');
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<TerrainWorkerResponse>) => {
      const msg = event.data;
      const job = this.pending.get(msg.requestId);
      if (!job) return;
      this.pending.delete(msg.requestId);
      if (msg.ok) job.resolve(msg);
      else job.reject(new Error(msg.error));
    };
    worker.onerror = (err) => {
      const error =
        err instanceof ErrorEvent ? new Error(err.message) : new Error('Terrain worker error');
      for (const job of this.pending.values()) job.reject(error);
      this.pending.clear();
    };
    this.worker = worker;
    return worker;
  }

  run(
    recipe: TerrainRecipe,
    vegetation?: VegetationProfile,
    material?: TerrainMaterial,
    options?: TerrainWorkerRunOptions,
  ): Promise<TerrainWorkerSuccess> {
    if (this.disposed) return Promise.reject(new Error('TerrainWorkerClient has been disposed'));
    if (options?.signal?.aborted)
      return Promise.reject(new Error('Terrain worker request aborted'));

    const requestId = this.nextRequestId++;
    const req: TerrainWorkerRequest = { requestId, recipe, vegetation, material };

    if (options?.forceSync || typeof Worker === 'undefined') {
      return Promise.resolve().then(() => buildTerrainWorkerPayload(req));
    }

    const worker = this.getWorker();
    return new Promise<TerrainWorkerSuccess>((resolve, reject) => {
      const onAbort = (): void => {
        if (this.pending.delete(requestId)) {
          reject(new Error('Terrain worker request aborted'));
        }
      };
      options?.signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(requestId, {
        resolve: (val) => {
          options?.signal?.removeEventListener('abort', onAbort);
          resolve(val);
        },
        reject: (err) => {
          options?.signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      });
      worker.postMessage(req);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const job of this.pending.values()) {
      job.reject(new Error('TerrainWorkerClient disposed'));
    }
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

export async function runTerrainWorker(
  recipe: TerrainRecipe,
  vegetation?: VegetationProfile,
  material?: TerrainMaterial,
  options?: TerrainWorkerRunOptions,
): Promise<TerrainWorkerSuccess> {
  if (options?.forceSync || typeof Worker === 'undefined') {
    if (options?.signal?.aborted) throw new Error('Terrain worker request aborted');
    return buildTerrainWorkerPayload({ requestId: 1, recipe, vegetation, material });
  }
  const client = new TerrainWorkerClient();
  try {
    return await client.run(recipe, vegetation, material, options);
  } finally {
    client.dispose();
  }
}

declare const WorkerGlobalScope: undefined | (new () => unknown);

const isWorkerScope =
  typeof WorkerGlobalScope !== 'undefined' &&
  typeof self !== 'undefined' &&
  self instanceof WorkerGlobalScope;

if (isWorkerScope) {
  const scope = self as unknown as {
    onmessage: ((event: MessageEvent<TerrainWorkerRequest>) => void) | null;
    postMessage: (message: TerrainWorkerResponse, transfer?: Transferable[]) => void;
  };
  scope.onmessage = (event: MessageEvent<TerrainWorkerRequest>) => {
    const req = event.data;
    try {
      const payload = buildTerrainWorkerPayload(req);
      const transferables = collectTerrainTransferables(payload);
      scope.postMessage(payload, transferables);
    } catch (err) {
      scope.postMessage({
        requestId: req?.requestId ?? 0,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
}
