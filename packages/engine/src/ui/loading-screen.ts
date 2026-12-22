import type { AssetLoadProgress, AssetRegistry } from '../core/asset-registry';
import type { GameplaySession } from '../gameplay/gameplay-session';
import type { AtmosphereSystem } from '../rendering/atmosphere/atmosphere-system';
import type { CloudSystem } from '../rendering/clouds/cloud-system';
import type { ForestSystem } from '../rendering/foliage/forest-system';
import type { GrassSystem } from '../rendering/foliage/grass-compute';
import type { SparseFoliageSystem } from '../rendering/foliage/sparse-foliage';
import type { TerrainSystem } from '../rendering/terrain/terrain-system';
import type { TerrainMaterial, TerrainRecipe } from '@free-world/shared';
import type { VegetationProfile } from '@free-world/shared';
import { runTerrainWorker, type TerrainWorkerSuccess } from '../workers/terrain.worker';

export type BootStageKey =
  | 'engine'
  | 'terrainWorker'
  | 'terrainTextures'
  | 'clouds'
  | 'forest'
  | 'actors'
  | 'warmup';

export type BootStageStatus = 'pending' | 'loading' | 'done';

export interface BootLoaderSnapshot {
  phase: 'booting' | 'loading' | 'warmup' | 'ready' | 'error';
  progress01: number;
  percent: number;
  loadedBytes: number;
  expectedRawBytes: number;
  stageLabel: string;
  warmupFramesRendered: number;
  ready: boolean;
  stages: Record<BootStageKey, BootStageStatus>;
}

declare global {
  interface Window {
    __BOOT_LOADER_STATE__?: BootLoaderSnapshot;
  }
}

export const FIRST_SCREEN_CORE_RAW_BYTES = 7_707_600;
export const FIRST_SCREEN_ASSET_RAW_BYTES = 38_104_364;
export const FIRST_SCREEN_TOTAL_RAW_BYTES =
  FIRST_SCREEN_CORE_RAW_BYTES + FIRST_SCREEN_ASSET_RAW_BYTES;
const WARMUP_TARGET_FRAMES = 2;

const STAGE_WEIGHTS: Record<BootStageKey, number> = {
  engine: 0.08,
  terrainWorker: 0.14,
  terrainTextures: 0.1,
  clouds: 0.14,
  forest: 0.28,
  actors: 0.21,
  warmup: 0.05,
};

const NON_ENGINE_DATA_WEIGHT = 1 - STAGE_WEIGHTS.engine - STAGE_WEIGHTS.warmup;

const DATA_STAGES: readonly BootStageKey[] = [
  'engine',
  'terrainWorker',
  'terrainTextures',
  'clouds',
  'forest',
  'actors',
];

export class BootLoadTracker {
  private readonly stages: Record<BootStageKey, BootStageStatus> = {
    engine: 'loading',
    terrainWorker: 'pending',
    terrainTextures: 'pending',
    clouds: 'pending',
    forest: 'pending',
    actors: 'pending',
    warmup: 'pending',
  };
  private streamedAssetBytes = 0;
  private maxDisplayedBytes = FIRST_SCREEN_CORE_RAW_BYTES;
  private maxProgress01 = 0.06;
  private warmupFrames = 0;
  private fatalError = false;

  setStage(stage: BootStageKey, status: BootStageStatus): BootLoaderSnapshot {
    this.stages[stage] = status;
    if (this.allDataStagesDone() && this.stages.warmup === 'pending') {
      this.stages.warmup = 'loading';
    }
    return this.getSnapshot();
  }

  updateAssetProgress(progress: AssetLoadProgress): BootLoaderSnapshot {
    this.streamedAssetBytes = Math.max(this.streamedAssetBytes, progress.loadedBytes);
    return this.getSnapshot();
  }

  recordRenderedFrame(): BootLoaderSnapshot {
    if (this.stages.warmup === 'loading') {
      this.warmupFrames = Math.min(WARMUP_TARGET_FRAMES, this.warmupFrames + 1);
      if (this.warmupFrames >= WARMUP_TARGET_FRAMES) {
        this.stages.warmup = 'done';
      }
    }
    return this.getSnapshot();
  }

  forceReady(): BootLoaderSnapshot {
    for (const key of DATA_STAGES) this.stages[key] = 'done';
    this.stages.warmup = 'done';
    this.warmupFrames = WARMUP_TARGET_FRAMES;
    return this.getSnapshot();
  }

  markFatalError(): BootLoaderSnapshot {
    this.fatalError = true;
    return this.getSnapshot();
  }

  allDataStagesDone(): boolean {
    return DATA_STAGES.every((k) => this.stages[k] === 'done');
  }

  getSnapshot(): BootLoaderSnapshot {
    const ready = !this.fatalError && this.stages.warmup === 'done';
    let stageSum = 0;
    for (const key of DATA_STAGES) {
      const st = this.stages[key];
      if (st === 'done') stageSum += STAGE_WEIGHTS[key];
      else if (st === 'loading') stageSum += STAGE_WEIGHTS[key] * 0.22;
    }

    const byteFrac = Math.min(1, this.streamedAssetBytes / FIRST_SCREEN_ASSET_RAW_BYTES);
    const assetStagesStarted = DATA_STAGES.slice(1).some((k) => this.stages[k] !== 'pending');
    let rawProgress = stageSum;
    if (this.allDataStagesDone()) {
      const warmFrac = this.warmupFrames / WARMUP_TARGET_FRAMES;
      rawProgress = 0.95 + STAGE_WEIGHTS.warmup * warmFrac;
    } else if (assetStagesStarted) {
      const blended =
        stageSum * 0.62 + (STAGE_WEIGHTS.engine + NON_ENGINE_DATA_WEIGHT * byteFrac) * 0.38;
      rawProgress = Math.min(0.94, Math.max(stageSum, blended));
    }

    if (ready) rawProgress = 1;
    this.maxProgress01 = Math.max(this.maxProgress01, Math.min(1, rawProgress));

    const assetStageSum = Math.max(0, stageSum - STAGE_WEIGHTS.engine);
    const stageImpliedBytes =
      FIRST_SCREEN_CORE_RAW_BYTES +
      Math.round(
        Math.min(1, assetStageSum / NON_ENGINE_DATA_WEIGHT) * FIRST_SCREEN_ASSET_RAW_BYTES * 0.92,
      );
    const rawBytes = ready
      ? FIRST_SCREEN_TOTAL_RAW_BYTES
      : this.allDataStagesDone()
        ? FIRST_SCREEN_TOTAL_RAW_BYTES
        : Math.min(
            FIRST_SCREEN_TOTAL_RAW_BYTES,
            Math.max(FIRST_SCREEN_CORE_RAW_BYTES + this.streamedAssetBytes, stageImpliedBytes),
          );
    this.maxDisplayedBytes = Math.max(this.maxDisplayedBytes, rawBytes);

    const phase: BootLoaderSnapshot['phase'] = this.fatalError
      ? 'error'
      : ready
        ? 'ready'
        : this.stages.warmup === 'loading'
          ? 'warmup'
          : this.stages.engine === 'done'
            ? 'loading'
            : 'booting';

    const percent = Math.round(this.maxProgress01 * 100);
    const stageLabel =
      ready || phase === 'warmup'
        ? '即将进入...'
        : percent < 25
          ? '正在准备世界...'
          : '正在加载场景...';

    return {
      phase,
      progress01: Number(this.maxProgress01.toFixed(4)),
      percent,
      loadedBytes: this.maxDisplayedBytes,
      expectedRawBytes: FIRST_SCREEN_TOTAL_RAW_BYTES,
      stageLabel,
      warmupFramesRendered: this.warmupFrames,
      ready,
      stages: { ...this.stages },
    };
  }
}

export class BootLoadingScreen {
  readonly tracker = new BootLoadTracker();
  private readonly root: HTMLElement | null;
  private readonly pctEl: HTMLElement | null;
  private readonly fillEl: HTMLElement | null;
  private readonly stageEl: HTMLElement | null;
  private completed = false;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(doc: Document = document) {
    this.root = doc.getElementById('boot-loader');
    this.pctEl = doc.getElementById('boot-pct');
    this.fillEl = doc.getElementById('boot-bar-fill');
    this.stageEl = doc.getElementById('boot-stage-text');
    this.render(this.tracker.getSnapshot());
    this.fallbackTimer = setTimeout(() => {
      if (!this.completed) this.render(this.tracker.forceReady());
    }, 22_000);
  }

  markStage(stage: BootStageKey, status: BootStageStatus): void {
    if (this.completed) return;
    this.render(this.tracker.setStage(stage, status));
  }

  onAssetProgress(progress: AssetLoadProgress): void {
    if (this.completed) return;
    this.render(this.tracker.updateAssetProgress(progress));
  }

  notifyFrameRendered(): void {
    if (this.completed) return;
    if (this.tracker.allDataStagesDone()) {
      this.render(this.tracker.recordRenderedFrame());
    }
  }

  isCompleted(): boolean {
    return this.completed;
  }

  abortForFatalError(): void {
    this.clearTimers();
    this.completed = true;
    const snap = this.tracker.markFatalError();
    if (typeof window !== 'undefined') window.__BOOT_LOADER_STATE__ = snap;
    this.root?.classList.add('is-hidden', 'hidden');
  }

  dispose(): void {
    this.clearTimers();
  }

  private clearTimers(): void {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (this.fallbackTimer !== null) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  private render(snap: BootLoaderSnapshot): void {
    if (typeof window !== 'undefined') window.__BOOT_LOADER_STATE__ = snap;
    if (!this.root) return;

    this.root.dataset['phase'] = snap.phase;
    if (this.pctEl) this.pctEl.textContent = `${snap.percent}%`;
    if (this.fillEl) this.fillEl.style.width = `${Math.max(6, snap.percent)}%`;
    if (this.stageEl) this.stageEl.textContent = snap.stageLabel;

    if (snap.ready && !this.completed) {
      this.completed = true;
      if (this.fallbackTimer !== null) {
        clearTimeout(this.fallbackTimer);
        this.fallbackTimer = null;
      }
      this.root.classList.add('is-complete', 'opacity-0', 'pointer-events-none');
      this.hideTimer = setTimeout(() => {
        this.root?.classList.add('is-hidden', 'hidden');
      }, 440);
    }
  }
}

export interface WorldBootOrchestrationContext {
  bootLoader: BootLoadingScreen;
  assets: AssetRegistry;
  terrainRecipe: TerrainRecipe;
  vegetationProfile: VegetationProfile;
  terrainMaterial: TerrainMaterial;
  terrainSystem: TerrainSystem;
  cloudSystem: CloudSystem;
  grassSystem: GrassSystem;
  forestSystem: ForestSystem;
  sparseFoliageSystem: SparseFoliageSystem;
  atmosphere: AtmosphereSystem;
  gameplaySession: GameplaySession;
  signal: AbortSignal;
  onTerrainApplied: (res: TerrainWorkerSuccess) => void;
  onBootAssetsReady?: (() => void) | undefined;
}

export function orchestrateWorldBoot(ctx: WorldBootOrchestrationContext): () => void {
  const { bootLoader, assets, signal } = ctx;
  bootLoader.markStage('engine', 'done');
  for (const key of ['terrainWorker', 'terrainTextures', 'clouds', 'forest', 'actors'] as const) {
    bootLoader.markStage(key, 'loading');
  }

  const unsubAssets = assets.subscribeProgress((p) => bootLoader.onAssetProgress(p));
  const track = <T>(key: BootStageKey, label: string, task: Promise<T>): Promise<void> =>
    task
      .then(() => {
        if (!signal.aborted) bootLoader.markStage(key, 'done');
      })
      .catch((err) => {
        if (!signal.aborted) {
          console.error(`[World Boot:${label}]`, err);
          bootLoader.markStage(key, 'done');
        }
      });

  void Promise.all([
    track(
      'terrainTextures',
      'terrainTextures',
      ctx.terrainSystem.loadTextures(assets, ctx.terrainMaterial),
    ),
    track('clouds', 'clouds', ctx.cloudSystem.generateTextures(undefined, signal)),
    track('forest', 'forest', ctx.forestSystem.loadAssets(assets)),
    track(
      'actors',
      'actorsAndFoliage',
      Promise.all([ctx.sparseFoliageSystem.loadAssets(assets), ctx.gameplaySession.readyPromise]),
    ),
    track(
      'terrainWorker',
      'terrainWorker',
      runTerrainWorker(ctx.terrainRecipe, ctx.vegetationProfile, ctx.terrainMaterial, {
        signal,
      }).then((res) => {
        if (signal.aborted) return;
        ctx.terrainSystem.applyWorkerResponse(res);
        const fields = ctx.grassSystem.applyTerrainData(res);
        ctx.forestSystem.applyTrees(res.trees, res.treeCount);
        ctx.sparseFoliageSystem.applyTerrainData(res, fields);
        ctx.atmosphere.setTerrainHeightfield({
          heights: res.heights513,
          originXzM: [res.domain.originX, res.domain.originZ],
          extentM: [res.domain.extentX, res.domain.extentZ],
          resolution: [res.domain.samplesX, res.domain.samplesZ],
        });
        ctx.gameplaySession.onTerrainReady({
          heights513: res.heights513,
          samplesX: res.domain.samplesX,
          samplesZ: res.domain.samplesZ,
          extentX: res.domain.extentX,
          extentZ: res.domain.extentZ,
          trees: res.trees,
          treeCount: res.treeCount,
          rocks: ctx.sparseFoliageSystem.getRockMetadata(),
          sampleHeightAt: (x, z) => ctx.terrainSystem.sampleHeightAt(x, z),
        });
        ctx.onTerrainApplied(res);
      }),
    ),
  ]).finally(() => {
    unsubAssets();
    if (!signal.aborted) {
      ctx.onBootAssetsReady?.();
    }
  });

  return () => {
    unsubAssets();
    bootLoader.dispose();
  };
}
