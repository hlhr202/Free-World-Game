import type {
  DocumentStore,
  TerrainMaterial,
  TerrainRecipe,
  VegetationProfile,
} from '@free-world/shared';
import type { GameplaySession } from '../gameplay/gameplay-session';
import type { AtmosphereSystem } from '../rendering/atmosphere/atmosphere-system';
import type { ForestSystem } from '../rendering/foliage/forest-system';
import type { GrassSystem } from '../rendering/foliage/grass-compute';
import type { SparseFoliageSystem } from '../rendering/foliage/sparse-foliage';
import type { TerrainSystem } from '../rendering/terrain/terrain-system';
import type { WaterSystem } from '../rendering/water/water-system';
import {
  runTerrainWorker,
  type TerrainWorkerRunOptions,
  type TerrainWorkerSuccess,
} from '../workers/terrain.worker';

export type TerrainBuildStatus = 'idle' | 'building' | 'error';

export interface TerrainBuildState {
  status: TerrainBuildStatus;
  lastBuildTimeMs: number | null;
  error: string | null;
}

export type TerrainWorkerRunner = (
  recipe: TerrainRecipe,
  vegetation?: VegetationProfile,
  material?: TerrainMaterial,
  options?: TerrainWorkerRunOptions,
) => Promise<TerrainWorkerSuccess>;

export interface TerrainHotRebuildOptions {
  store: DocumentStore;
  terrainSystem: TerrainSystem;
  waterSystem?: WaterSystem | null | undefined;
  grassSystem: GrassSystem;
  forestSystem?: ForestSystem | null | undefined;
  sparseFoliageSystem: SparseFoliageSystem;
  atmosphere: AtmosphereSystem;
  gameplaySession: GameplaySession;
  debounceMs?: number | undefined;
  workerRunner?: TerrainWorkerRunner | undefined;
  onTerrainApplied?: ((res: TerrainWorkerSuccess) => void) | undefined;
}

export interface TerrainHotRebuildController {
  getState(): TerrainBuildState;
  subscribe(listener: (state: TerrainBuildState) => void): () => void;
  setAutoRebuildEnabled(enabled: boolean): void;
  isAutoRebuildEnabled(): boolean;
  scheduleRebuild(): void;
  rebuildNow(): Promise<void>;
  recordInitialBuildTime(buildTimeMs: number): void;
  dispose(): void;
}

function requireCatalogEntry<T>(entries: Record<string, T>, domainName: string): T {
  const firstEntry = Object.values(entries)[0];
  if (firstEntry === undefined) {
    throw new Error(`Missing default entry in ${domainName} catalog`);
  }
  return firstEntry;
}

function resolveActiveTerrainInputs(store: DocumentStore): {
  recipe: TerrainRecipe;
  vegetation: VegetationProfile;
  material: TerrainMaterial;
} {
  const storeState = store.getState();
  const recipeCat = storeState.getEffectiveState('terrainRecipe');
  const activeRecipeKey = (recipeCat as { activeRecipe?: string }).activeRecipe;
  const recipe =
    (activeRecipeKey ? recipeCat.recipes[activeRecipeKey] : undefined) ??
    recipeCat.recipes['showcase/cdlod'] ??
    requireCatalogEntry(recipeCat.recipes, 'terrainRecipe');

  const vegCat = storeState.getEffectiveState('vegetation');
  const vegetation =
    vegCat.profiles[vegCat.activeProfile] ??
    vegCat.profiles['default'] ??
    requireCatalogEntry(vegCat.profiles, 'vegetation');

  const matCat = storeState.getEffectiveState('terrainMaterial');
  const material =
    matCat.materials[matCat.activeMaterial] ??
    matCat.materials['default'] ??
    requireCatalogEntry(matCat.materials, 'terrainMaterial');

  return { recipe, vegetation, material };
}

export function applyTerrainWorkerResultToSystems(
  res: TerrainWorkerSuccess,
  opts: Pick<
    TerrainHotRebuildOptions,
    | 'terrainSystem'
    | 'waterSystem'
    | 'grassSystem'
    | 'forestSystem'
    | 'sparseFoliageSystem'
    | 'atmosphere'
    | 'gameplaySession'
    | 'onTerrainApplied'
  >,
  recipe?: TerrainRecipe,
): void {
  opts.terrainSystem.applyWorkerResponse(res);
  opts.waterSystem?.applyWorkerResponse(res);
  if (recipe) {
    opts.waterSystem?.applyRecipe(recipe);
  }
  const fields = opts.grassSystem.applyTerrainData(res);
  opts.forestSystem?.applyTrees(res.trees, res.treeCount);
  opts.sparseFoliageSystem.applyTerrainData(res, fields);
  opts.atmosphere.setTerrainHeightfield({
    heights: res.heights513,
    originXzM: [res.domain.originX, res.domain.originZ],
    extentM: [res.domain.extentX, res.domain.extentZ],
    resolution: [res.domain.samplesX, res.domain.samplesZ],
  });
  opts.gameplaySession.onTerrainReady({
    heights513: res.heights513,
    waterField513: res.waterField513,
    originX: res.domain.originX,
    originZ: res.domain.originZ,
    samplesX: res.domain.samplesX,
    samplesZ: res.domain.samplesZ,
    extentX: res.domain.extentX,
    extentZ: res.domain.extentZ,
    ocean: recipe?.ocean,
    trees: res.trees,
    treeCount: res.treeCount,
    rocks: opts.sparseFoliageSystem.getRockMetadata(),
    sampleHeightAt: (x, z) => opts.terrainSystem.sampleHeightAt(x, z),
  });
  opts.onTerrainApplied?.(res);
}

export function createTerrainHotRebuildController(
  options: TerrainHotRebuildOptions,
): TerrainHotRebuildController {
  const debounceMs = options.debounceMs ?? 300;
  const runner: TerrainWorkerRunner = options.workerRunner ?? runTerrainWorker;
  const listeners = new Set<(state: TerrainBuildState) => void>();

  let state: TerrainBuildState = {
    status: 'idle',
    lastBuildTimeMs: null,
    error: null,
  };
  let autoRebuildEnabled = true;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let activeAbort: AbortController | null = null;
  let generation = 0;
  let disposed = false;

  const setState = (next: TerrainBuildState): void => {
    state = next;
    const snap = { ...state };
    for (const listener of listeners) listener(snap);
  };

  const cancelPending = (): void => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (activeAbort !== null) {
      activeAbort.abort();
      activeAbort = null;
    }
  };

  const executeRebuild = async (): Promise<void> => {
    if (disposed) return;
    cancelPending();
    const gen = ++generation;
    const controller = new AbortController();
    activeAbort = controller;

    setState({
      status: 'building',
      lastBuildTimeMs: state.lastBuildTimeMs,
      error: null,
    });

    try {
      const { recipe, vegetation, material } = resolveActiveTerrainInputs(options.store);
      const res = await runner(recipe, vegetation, material, { signal: controller.signal });
      if (disposed || controller.signal.aborted || gen !== generation) return;
      activeAbort = null;
      applyTerrainWorkerResultToSystems(res, options, recipe);
      setState({
        status: 'idle',
        lastBuildTimeMs: Math.round(res.buildTimeMs * 10) / 10,
        error: null,
      });
    } catch (err) {
      if (disposed || controller.signal.aborted || gen !== generation) return;
      activeAbort = null;
      setState({
        status: 'error',
        lastBuildTimeMs: state.lastBuildTimeMs,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return {
    getState: () => ({ ...state }),
    subscribe: (listener) => {
      listeners.add(listener);
      listener({ ...state });
      return () => {
        listeners.delete(listener);
      };
    },
    setAutoRebuildEnabled: (enabled) => {
      autoRebuildEnabled = enabled;
      if (!enabled && debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    },
    isAutoRebuildEnabled: () => autoRebuildEnabled,
    scheduleRebuild: () => {
      if (disposed || !autoRebuildEnabled) return;
      cancelPending();
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void executeRebuild();
      }, debounceMs);
    },
    rebuildNow: () => executeRebuild(),
    recordInitialBuildTime: (buildTimeMs) => {
      if (disposed || state.status === 'building') return;
      setState({
        status: 'idle',
        lastBuildTimeMs: Math.round(buildTimeMs * 10) / 10,
        error: null,
      });
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelPending();
      listeners.clear();
    },
  };
}
