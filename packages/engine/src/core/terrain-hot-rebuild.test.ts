import { createDocumentStore } from '@free-world/shared';
import { describe, expect, it, vi } from 'vite-plus/test';
import { subscribeRuntimeSync } from './runtime-sync';
import {
  createTerrainHotRebuildController,
  type TerrainBuildState,
  type TerrainWorkerRunner,
} from './terrain-hot-rebuild';
import type { TerrainWorkerSuccess } from '../workers/terrain.worker';

function makeDummyWorkerSuccess(seed: number, buildTimeMs = 88.4): TerrainWorkerSuccess {
  const heights513 = new Float32Array(513 * 513).fill(seed * 0.01);
  return {
    requestId: 1,
    ok: true,
    buildTimeMs,
    recipeHashHex: `hash-${seed}`,
    domain: {
      originX: -200,
      originZ: -200,
      extentX: 400,
      extentZ: 400,
      samplesX: 513,
      samplesZ: 513,
      minHeight: 0,
      maxHeight: 50,
    },
    playableCore: {
      originX: -100,
      originZ: -100,
      extentX: 200,
      extentZ: 200,
      samplesX: 129,
      samplesZ: 129,
      heights: new Float32Array(129 * 129),
    },
    heights513,
    heightMips: [heights513],
    normals513: new Float32Array(513 * 513 * 3),
    semantic513: new Uint8Array(513 * 513 * 4),
    macro513: new Uint8Array(513 * 513 * 4),
    vegMacro513: new Uint8Array(513 * 513 * 4),
    moisture513: new Uint8Array(513 * 513),
    exposure513: new Uint8Array(513 * 513),
    gameplayMask513: new Uint8Array(513 * 513),
    waterField513: new Float32Array(513 * 513 * 4),
    waterPreset513: new Uint8Array(513 * 513 * 4),
    sediment513: new Uint8Array(513 * 513 * 4),
    trees: new Float32Array(16),
    treeCount: 2,
    sparseFoliage: new Float32Array(16),
    sparseCount: 2,
  };
}

describe('300ms debounced TerrainRecipe hot-rebuild & Edit-mode actor sync', () => {
  it('coalesces rapid terrainRecipe edits with 300ms debounce, aborts in-flight worker, and hot-applies to all systems', async () => {
    vi.useFakeTimers();
    try {
      const store = createDocumentStore();
      const appliedHashes: string[] = [];
      let forestAppliedCount = 0;
      let gameplayTerrainCount = 0;
      const abortedSignals: AbortSignal[] = [];
      const pendingResolvers: Array<{
        seed: number;
        signal?: AbortSignal | undefined;
        resolve: (res: TerrainWorkerSuccess) => void;
      }> = [];

      const workerRunner: TerrainWorkerRunner = (recipe, _veg, _mat, opts) =>
        new Promise<TerrainWorkerSuccess>((resolve, reject) => {
          const signal = opts?.signal;
          signal?.addEventListener(
            'abort',
            () => {
              abortedSignals.push(signal);
              reject(new Error('Terrain worker request aborted'));
            },
            { once: true },
          );
          pendingResolvers.push({ seed: recipe.rootSeed, signal, resolve });
        });

      const terrainSystem = {
        applyWorkerResponse: (res: TerrainWorkerSuccess) => appliedHashes.push(res.recipeHashHex),
        applyMaterialConfig: () => {},
        sampleHeightAt: () => 4.5,
      };
      const grassSystem = { applyTerrainData: () => {}, applyVegetationProfile: () => {} };
      const forestSystem = {
        applyTrees: (_t: Float32Array, c: number) => {
          forestAppliedCount = c;
        },
      };
      const sparseFoliageSystem = {
        applyTerrainData: () => {},
        applyVegetationProfile: () => {},
        getRockMetadata: () => [],
      };
      const atmosphere = {
        setTerrainHeightfield: () => {},
        setSkyProfile: () => {},
        setTimeOfDayProfile: () => {},
      };

      let editActorsSynced = 0;
      let oceanSyncCount = 0;
      let waterAppliedCount = 0;
      const waterSystem = {
        applyWorkerResponse: () => {
          waterAppliedCount++;
        },
        applyRecipe: () => {},
        applyWind: () => {},
      };
      const gameplaySession = {
        isEditMode: () => true,
        isPaused: () => true,
        onTerrainReady: () => {
          gameplayTerrainCount++;
        },
        syncOceanConfig: () => {
          oceanSyncCount++;
        },
        syncWaterWind: () => {},
        syncEditModeActorsFromLevel: () => {
          editActorsSynced++;
        },
        worldProps: {
          syncFromLevel: () => {},
          getBeaconMaterials: () => [],
        },
        encounterSystem: {
          setTriggerVolumesFromLevel: () => {},
          setBeaconMaterials: () => {},
        },
        player: { setProfile: () => {} },
        cameraRig: { setConfig: () => {} },
        enemySystem: { setArchetypes: () => {} },
      };

      const controller = createTerrainHotRebuildController({
        store,
        terrainSystem: terrainSystem as never,
        waterSystem: waterSystem as never,
        grassSystem: grassSystem as never,
        forestSystem: forestSystem as never,
        sparseFoliageSystem: sparseFoliageSystem as never,
        atmosphere: atmosphere as never,
        gameplaySession: gameplaySession as never,
        debounceMs: 300,
        workerRunner,
      });

      const states: TerrainBuildState[] = [];
      const unsubState = controller.subscribe((s) => states.push(s));
      const unsubSync = subscribeRuntimeSync(store, {
        atmosphere: atmosphere as never,
        cloudSystem: { setCatalog: () => {}, setProfile: () => {} } as never,
        terrainSystem: terrainSystem as never,
        waterSystem: waterSystem as never,
        grassSystem: grassSystem as never,
        forestSystem: forestSystem as never,
        sparseFoliageSystem: sparseFoliageSystem as never,
        gameplaySession: gameplaySession as never,
        terrainRebuild: controller,
        isEditMode: () => true,
      });

      for (const nextSeed of [101, 102, 103]) {
        store.getState().updateDraft(
          'terrainRecipe',
          (draft) => {
            const firstRecipe = Object.values(draft.recipes)[0];
            if (!firstRecipe) throw new Error('Expected default terrain recipe');
            firstRecipe.rootSeed = nextSeed;
          },
          `seed ${nextSeed}`,
        );
        vi.advanceTimersByTime(100);
      }
      expect(pendingResolvers).toHaveLength(0);

      vi.advanceTimersByTime(210);
      expect(pendingResolvers).toHaveLength(1);
      expect(pendingResolvers[0]?.seed).toBe(103);
      expect(controller.getState().status).toBe('building');

      store.getState().updateDraft(
        'terrainRecipe',
        (draft) => {
          const firstRecipe = Object.values(draft.recipes)[0];
          if (!firstRecipe) throw new Error('Expected default terrain recipe');
          firstRecipe.rootSeed = 204;
        },
        'seed 204',
      );
      expect(abortedSignals).toHaveLength(1);

      vi.advanceTimersByTime(300);
      expect(pendingResolvers).toHaveLength(2);
      expect(pendingResolvers[1]?.seed).toBe(204);

      const secondPending = pendingResolvers[1];
      if (!secondPending) throw new Error('Expected second terrain worker request');
      secondPending.resolve(makeDummyWorkerSuccess(204, 65.2));
      await Promise.resolve();
      await Promise.resolve();

      expect(appliedHashes).toEqual(['hash-204']);
      expect(waterAppliedCount).toBe(1);
      expect(oceanSyncCount).toBeGreaterThanOrEqual(4);
      expect(forestAppliedCount).toBe(2);
      expect(gameplayTerrainCount).toBe(1);
      expect(controller.getState()).toEqual({
        status: 'idle',
        lastBuildTimeMs: 65.2,
        error: null,
      });

      store.getState().updateDraft(
        'level',
        (draft) => {
          const first = draft.instances[0];
          if (first) first.transform.translation[0] += 2;
        },
        'move marker',
      );
      expect(editActorsSynced).toBe(1);

      unsubState();
      unsubSync();
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
