import type { WebGPURenderer, PerspectiveCamera } from 'three/webgpu';
import type { DocumentStore } from '@free-world/shared';
import type {
  EditorHandle,
  EditorMountContext,
  M2RuntimeSnapshot,
  SceneRuntimeSnapshot,
} from '../core/editor-host';
import {
  createLiveDebugBridge,
  type LiveDebugBridge,
  type LiveDebugSnapshot,
} from '../core/live-debug-bridge';
import { buildLiveDebugSnapshot, type DeferredScreenshotCapturer } from '../core/runtime-sync';
import type { GameplayDiagnosticsSnapshot } from '../gameplay/gameplay-session';
import type { AtmosphereSystem } from '../rendering/atmosphere/atmosphere-system';
import type { CelestialLightingState } from '../rendering/atmosphere/time-of-day';
import type { CloudSystem } from '../rendering/clouds/cloud-system';
import type { ForestSystem } from '../rendering/foliage/forest-system';
import type { GrassSystem, GrassSystemDiagnostics } from '../rendering/foliage/grass-compute';
import type { SparseFoliageSystem } from '../rendering/foliage/sparse-foliage';
import type { PostProcessingSystem } from '../rendering/post-processing';
import type { QualityTier, ResolvedQualityPolicy } from '../rendering/quality';
import type { CdlodSelectionResult } from '../rendering/terrain/cdlod-quadtree';
import type { TerrainSystem } from '../rendering/terrain/terrain-system';
import type { EngineHostController } from './engine-host';

export function updateWorldRenderSystems(params: {
  renderer: WebGPURenderer;
  camera: PerspectiveCamera;
  policy: ResolvedQualityPolicy;
  dt: number;
  elapsed: number;
  viewportHeight: number;
  foliageFocus: [number, number, number] | null;
  atmosphere: AtmosphereSystem;
  terrainSystem: TerrainSystem;
  cloudSystem: CloudSystem;
  grassSystem: GrassSystem;
  forestSystem: ForestSystem;
  sparseFoliageSystem: SparseFoliageSystem;
  postProcessing: PostProcessingSystem;
}): CelestialLightingState {
  const celestial = params.atmosphere.update(params.dt, params.elapsed);
  params.terrainSystem.syncCelestialShadowState(
    celestial.sunDirection,
    celestial.sunHorizonVisibility,
    params.atmosphere.getAppliedShadowDistanceM(),
    params.renderer,
  );
  params.cloudSystem.update(
    params.renderer,
    params.camera,
    params.atmosphere,
    params.policy,
    params.dt,
    params.elapsed,
  );
  params.grassSystem.update(
    params.renderer,
    params.camera,
    params.policy,
    params.elapsed,
    params.foliageFocus,
  );
  params.forestSystem.update(
    params.renderer,
    params.camera,
    params.policy,
    params.dt,
    params.elapsed,
    params.viewportHeight,
    celestial.sunDirection,
    celestial.sunHorizonVisibility,
    params.atmosphere.getCascadeShadowCameras(),
  );
  params.sparseFoliageSystem.update(
    params.policy,
    params.elapsed,
    params.camera,
    params.renderer,
    params.foliageFocus,
  );
  params.postProcessing.update(celestial);
  return celestial;
}

function requireFirstCatalogEntry<T>(entries: Record<string, T>, domainName: string): T {
  const firstEntry = Object.values(entries)[0];
  if (firstEntry === undefined) {
    throw new Error(`Expected at least one entry in ${domainName} catalog`);
  }
  return firstEntry;
}

export function resolveInitialCatalogProfiles(store: DocumentStore) {
  const storeState = store.getState();
  const envCatalog = storeState.getEffectiveState('environment');
  const terrainRecipeCatalog = storeState.getEffectiveState('terrainRecipe');
  const terrainMaterialCatalog = storeState.getEffectiveState('terrainMaterial');
  const vegetationCatalog = storeState.getEffectiveState('vegetation');
  return {
    envCatalog,
    terrainRecipe:
      terrainRecipeCatalog.recipes['showcase/cdlod'] ??
      requireFirstCatalogEntry(terrainRecipeCatalog.recipes, 'terrainRecipe'),
    terrainMaterial:
      terrainMaterialCatalog.materials['default'] ??
      requireFirstCatalogEntry(terrainMaterialCatalog.materials, 'terrainMaterial'),
    vegetationProfile:
      vegetationCatalog.profiles['default'] ??
      requireFirstCatalogEntry(vegetationCatalog.profiles, 'vegetation'),
  };
}

export function disposeAllDisposables(items: ReadonlyArray<{ dispose: () => void }>): void {
  for (const item of items) item.dispose();
}

export function createStudioLazyMountController(
  buildContext: () => EditorMountContext,
  engineHost: EngineHostController,
): {
  setEditorOpen: (desiredOpen?: boolean) => Promise<boolean>;
  destroyEditor: () => void;
} {
  let editorHandle: EditorHandle | null = null;
  let editorLoading = false;

  const setEditorOpen = async (desiredOpen?: boolean): Promise<boolean> => {
    if (editorLoading) return engineHost.isStudioOpen();
    if (editorHandle) {
      const currentlyOpen = engineHost.isStudioOpen();
      engineHost.setStudioOpen(desiredOpen ?? !currentlyOpen);
      return engineHost.isStudioOpen();
    }
    if (desiredOpen === false) return false;
    editorLoading = true;
    try {
      const { mountEditor } = await import('@free-world/studio');
      engineHost.setStudioOpen(true);
      const mounted = mountEditor(buildContext());
      editorHandle = mounted;
      engineHost.attachEditorHandle(mounted);
      return engineHost.isStudioOpen();
    } finally {
      editorLoading = false;
    }
  };

  return {
    setEditorOpen,
    destroyEditor: () => editorHandle?.destroy(),
  };
}

export function publishFrameRuntimeSnapshots(params: {
  qualityTier: QualityTier;
  terrainReady: boolean;
  terrainBuildTimeMs: number | null;
  selection: CdlodSelectionResult;
  treeCount: number;
  sparseCount: number;
  celestial: CelestialLightingState;
  atmosphere: AtmosphereSystem;
  cloudSystem: CloudSystem;
  grassDiag: GrassSystemDiagnostics;
  forestSystem: ForestSystem;
  sparseFoliageSystem: SparseFoliageSystem;
  gameplaySnap: GameplayDiagnosticsSnapshot;
  fps: number;
  frameMs: number;
  editorOpen: boolean;
  playMode: boolean;
}): LiveDebugSnapshot {
  const weather = params.cloudSystem.getWeatherState();
  const forestDiag = params.forestSystem.getDiagnostics();
  const sparseDiag = params.sparseFoliageSystem.getDiagnostics();
  const baseSnapshot: M2RuntimeSnapshot = {
    qualityTier: params.qualityTier,
    terrainReady: params.terrainReady,
    terrainBuildTimeMs: params.terrainBuildTimeMs,
    activePatches: params.selection.patches.length,
    coverageHoles: params.selection.diagnostics.coverageHoles,
    maxNeighborDelta: params.selection.diagnostics.maxNeighborDelta,
    treeCount: params.treeCount,
    sparseCount: params.sparseCount,
    normalizedTime: params.celestial.normalizedTime,
    activeAnchor: params.celestial.activeAnchor,
    sunElevationDeg: params.celestial.sunElevationDeg,
    horizonVisibility: params.atmosphere.getHorizonOcclusion().visibility,
  };
  const sceneSnapshot: SceneRuntimeSnapshot = {
    ...baseSnapshot,
    cloudPreset: weather.targetName,
    cloudCoverage: weather.target.coverage,
    cloudsReady: params.cloudSystem.isTexturesReady(),
    grass: params.grassDiag,
    forest: forestDiag,
    sparse: sparseDiag,
    gameplay: params.gameplaySnap,
  };
  window.__M2_STATE__ = baseSnapshot;
  window.__SCENE_STATE__ = sceneSnapshot;
  return buildLiveDebugSnapshot({
    ...sceneSnapshot,
    fps: params.fps,
    frameMs: params.frameMs,
    editorOpen: params.editorOpen,
    playMode: params.playMode,
  });
}

export interface DebugCameraOverridePose {
  position: [number, number, number];
  target: [number, number, number];
}

export interface DevDebugControllerOptions {
  canvas: HTMLCanvasElement;
  screenshotCapturer: DeferredScreenshotCapturer;
  getLatestSnapshot: () => LiveDebugSnapshot | null;
  engineHost: EngineHostController;
  atmosphere: AtmosphereSystem;
  cloudSystem: CloudSystem;
  sparseFoliageSystem: SparseFoliageSystem;
  setEditorOpen: (open?: boolean) => Promise<boolean>;
}

export interface DevDebugControllerHandle {
  getDebugCameraPose: () => DebugCameraOverridePose | null;
  dispose: () => void;
}

export function installDevDebugController(
  opts: DevDebugControllerOptions,
): DevDebugControllerHandle {
  let debugCameraPose: DebugCameraOverridePose | null = null;
  let debugBridge: LiveDebugBridge | null = null;

  if (import.meta.env.DEV) {
    debugBridge = createLiveDebugBridge({
      canvas: opts.canvas,
      captureCanvasDataUrl: opts.screenshotCapturer.captureNextFrame,
      getSnapshot: opts.getLatestSnapshot,
      setQuality: (tier) => (
        opts.engineHost.setQualityTier(tier),
        { qualityTier: opts.engineHost.getQualityTier() }
      ),
      setTimeOfDay: ({ normalizedTime, anchor, durationSeconds }) => {
        if (anchor) opts.atmosphere.transitionToAnchor(anchor, durationSeconds ?? 0);
        else if (normalizedTime !== undefined) opts.atmosphere.setNormalizedTime(normalizedTime);
        return opts.atmosphere.getCelestialState();
      },
      setCloudProfile: ({ profile, durationSeconds }) => (
        opts.cloudSystem.setProfile(profile, durationSeconds ?? 0),
        { profile }
      ),
      toggleEditor: async (open) => ({ open: await opts.setEditorOpen(open) }),
      togglePlayMode: async (playing) => {
        if (!opts.engineHost.isStudioOpen()) await opts.setEditorOpen(true);
        const nextMode =
          playing === undefined
            ? opts.engineHost.getMode() === 'play'
              ? 'edit'
              : 'play'
            : playing
              ? 'play'
              : 'edit';
        opts.engineHost.setMode(nextMode);
        return {
          editorOpen: opts.engineHost.isStudioOpen(),
          playMode: opts.engineHost.getMode() === 'play',
        };
      },
      resetEncounter: () => (opts.engineHost.resetCombatEncounter(), { reset: true }),
      handlers: {
        setCameraPose: (payload) => {
          const p = payload as Partial<DebugCameraOverridePose> | null;
          debugCameraPose =
            p && Array.isArray(p.position) && Array.isArray(p.target)
              ? { position: p.position, target: p.target }
              : null;
          return { debugCameraPose };
        },
      },
    });

    window.__DEBUG_CTRL__ = {
      setQuality: (t: QualityTier) => opts.engineHost.setQualityTier(t),
      setTod: (t: number) => opts.engineHost.setTimeOfDay(t),
      setCam: (p: DebugCameraOverridePose | null) => (debugCameraPose = p),
      getRocks: () => opts.sparseFoliageSystem.getRockMetadata(),
      engineHost: opts.engineHost,
    };
    debugBridge.start();
  }

  return {
    getDebugCameraPose: () => debugCameraPose,
    dispose: () => {
      debugBridge?.stop();
    },
  };
}
