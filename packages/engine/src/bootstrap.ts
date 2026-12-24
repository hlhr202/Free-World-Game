import { PerspectiveCamera, Scene, WebGPUCoordinateSystem } from 'three/webgpu';
import { documentStore } from '@free-world/shared';
import { AssetRegistry } from './core/asset-registry';
import type { EditorMountContext } from './core/editor-host';
import { InputManager } from './core/input';
import type { LiveDebugSnapshot } from './core/live-debug-bridge';
import {
  createDeferredScreenshotCapturer,
  hydrateAuthoredDomains,
  renderWebGPUDeviceLostOverlay,
  renderWebGPUFailureOverlay,
  subscribeRuntimeSync,
} from './core/runtime-sync';
import { createTerrainHotRebuildController } from './core/terrain-hot-rebuild';
import { clearTickHooks, resetWorld, runTickHooks } from './core/world';
import {
  createStudioLazyMountController,
  disposeAllDisposables,
  installDevDebugController,
  publishFrameRuntimeSnapshots,
  updateWorldRenderSystems,
} from './host/dev-debug-controller';
import { createEngineHost } from './host/engine-host';
import { RENDER_STAGES } from './rendering/render-stage-profiler';
import {
  assembleWorldSystems,
  computeFrameSimulationTiming,
  stepSingleGameplayFrame,
} from './host/world-systems-assembly';
import * as Q from './rendering/quality';
import type { QualityTier } from './rendering/quality';
import { WebGPURenderPipeline } from './rendering/render-pipeline';
import { BootLoadingScreen, orchestrateWorldBoot } from './ui/loading-screen';
import { traceSpringRiverValley } from './workers/terrain-hydrology';
import type { TerrainDomainBounds } from './workers/terrain-noise';

const TOD_ANCHOR_CYCLE = ['day', 'golden_hour', 'night'] as const;
const CLOUD_PRESET_CYCLE = ['fair', 'overcast', 'clear', 'best'] as const;
const FOLIAGE_FOCUS_MAX_DISTANCE_METERS = 28;

export interface BootstrapOptions {
  autoOpenStudio?: boolean;
}

export async function bootstrap(options?: BootstrapOptions): Promise<void> {
  const appEl = document.getElementById('app');
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  if (!appEl || !canvas) throw new Error('Missing #app or #game-canvas container in index.html');
  const bootLoader = new BootLoadingScreen();
  if (import.meta.env.DEV) await hydrateAuthoredDomains(documentStore);

  const overrides = Q.parseQualityOverrides(window.location.search);
  const resolveQualityPolicy = (t: QualityTier) =>
    Q.applyQualityOverrides(Q.resolveQualityPolicy(t), overrides);
  let qualityTier: QualityTier = overrides.tier ?? 'balanced';
  let policy = resolveQualityPolicy(qualityTier);

  const scene = new Scene();
  const camera = new PerspectiveCamera(
    55,
    Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight),
    0.25,
    32_000,
  );
  camera.coordinateSystem = WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  camera.position.set(0, 6.5, -22);
  camera.lookAt(0, 1.5, -14);

  let pipeline: WebGPURenderPipeline;
  try {
    const [w, h] = [window.innerWidth, window.innerHeight];
    pipeline = await WebGPURenderPipeline.create({
      canvas,
      scene,
      camera,
      quality: policy,
      width: w,
      height: h,
    });
  } catch (err) {
    bootLoader.abortForFatalError();
    renderWebGPUFailureOverlay(appEl, err);
    console.error('[WebGPU Gate]', err);
    return;
  }

  const assets = new AssetRegistry(pipeline.renderer, '/basis/');
  const input = new InputManager(canvas);
  const {
    terrainRecipe,
    terrainMaterial,
    vegetationProfile,
    atmosphere,
    dustVortexSystem,
    cloudSystem,
    terrainSystem,
    waterSystem,
    grassSystem,
    forestSystem,
    sparseFoliageSystem,
    postProcessing,
    gameplaySession,
    gpuAdvisory,
    touchControls,
  } = assembleWorldSystems({
    appEl,
    canvas,
    scene,
    camera,
    pipeline,
    assets,
    input,
    policy,
    store: documentStore,
  });

  let terrainReady = false;
  let terrainBuildTimeMs: number | null = null;
  let treeCount = 0;
  let sparseCount = 0;
  let latestDebugSnapshot: LiveDebugSnapshot | null = null;
  let latestTerrainField: { heights513: Float32Array; domain: TerrainDomainBounds } | null = null;
  let simElapsed = 0;

  const applyTerrainStats = (res: {
    buildTimeMs: number;
    treeCount: number;
    sparseCount: number;
    heights513: Float32Array;
    domain: TerrainDomainBounds;
  }) => {
    terrainReady = true;
    terrainBuildTimeMs = res.buildTimeMs;
    treeCount = res.treeCount;
    sparseCount = res.sparseCount;
    latestTerrainField = { heights513: res.heights513, domain: res.domain };
  };

  const terrainRebuild = createTerrainHotRebuildController({
    store: documentStore,
    terrainSystem,
    waterSystem,
    grassSystem,
    forestSystem,
    sparseFoliageSystem,
    atmosphere,
    gameplaySession,
    onTerrainApplied: applyTerrainStats,
  });

  const applyQualityTier = (nextTier: QualityTier): void => {
    qualityTier = nextTier;
    policy = resolveQualityPolicy(nextTier);
    pipeline.setQualityPolicy(policy);
  };

  const engineHost = createEngineHost({
    store: documentStore,
    defaultContainer: appEl,
    canvas,
    scene,
    camera,
    input,
    gameplaySession,
    atmosphere,
    cloudSystem,
    terrainSystem,
    waterSystem,
    traceSpringRiverValley: (startX, startZ) => {
      if (!latestTerrainField) return null;
      const cat = documentStore.getState().getEffectiveState('terrainRecipe');
      const activeRecipe = cat.recipes[cat.activeRecipe] ?? Object.values(cat.recipes)[0];
      if (!activeRecipe) return null;
      const traced = traceSpringRiverValley({
        startXzM: [startX, startZ],
        heights513: latestTerrainField.heights513,
        domain: latestTerrainField.domain,
        ocean: activeRecipe.ocean,
        waterBodies: activeRecipe.waterBodies,
      });
      return traced.nodes;
    },
    terrainRebuild,
    resizePipeline: (w, h, dpr) => pipeline.resize(w, h, dpr),
    getMaxPixelRatio: () => policy.post.maxPixelRatio,
    getQualityTier: () => qualityTier,
    setQualityTier: applyQualityTier,
    getDiagnosticsSnapshot: () => latestDebugSnapshot,
    onResetRenderProfilePeaks: () => pipeline.profiler.resetPeakMetrics(),
    onStepSingleFrame: (fixedDt) => {
      simElapsed += fixedDt;
      stepSingleGameplayFrame({
        fixedDt,
        simElapsed,
        engineHost,
        gameplaySession,
        grassSystem,
        terrainSystem,
        pipeline,
        input,
        treeCount,
        qualityTier,
      });
    },
  });

  const unsubscribeSync = subscribeRuntimeSync(documentStore, {
    atmosphere,
    dustVortexSystem,
    cloudSystem,
    terrainSystem,
    waterSystem,
    grassSystem,
    forestSystem,
    sparseFoliageSystem,
    gameplaySession,
    terrainRebuild,
    isEditMode: () => engineHost.isStudioOpen() && engineHost.getMode() === 'edit',
  });

  const bootstrapAbort = new AbortController();
  const disposeBoot = orchestrateWorldBoot({
    bootLoader,
    assets,
    terrainRecipe,
    vegetationProfile,
    terrainMaterial,
    terrainSystem,
    cloudSystem,
    grassSystem,
    forestSystem,
    sparseFoliageSystem,
    atmosphere,
    gameplaySession,
    signal: bootstrapAbort.signal,
    onTerrainApplied: (res) => {
      const cat = documentStore.getState().getEffectiveState('terrainRecipe');
      const activeRecipe =
        cat.recipes[cat.activeRecipe] ?? Object.values(cat.recipes)[0] ?? terrainRecipe;
      waterSystem.applyWorkerResponse(res);
      waterSystem.applyRecipe(activeRecipe);
      gameplaySession.syncWaterField({
        waterField513: res.waterField513,
        heights513: res.heights513,
        samplesX: res.domain.samplesX,
        samplesZ: res.domain.samplesZ,
        originX: res.domain.originX,
        originZ: res.domain.originZ,
        extentX: res.domain.extentX,
        extentZ: res.domain.extentZ,
      });
      gameplaySession.syncOceanConfig(activeRecipe.ocean);
      applyTerrainStats(res);
      terrainRebuild.recordInitialBuildTime(res.buildTimeMs);
    },
    onBootAssetsReady: () => {
      pipeline.requestScenePipelinePrewarm();
    },
  });

  let todCycleIndex = 0;
  let cloudCycleIndex = 0;

  const studioMount = createStudioLazyMountController(
    (): EditorMountContext => ({
      store: documentStore,
      engineHost,
      container: appEl,
      canvas,
      scene,
      camera,
      gameplaySession,
      atmosphere,
      cloudSystem,
      terrainSystem,
      waterSystem,
      grassSystem,
      forestSystem,
      sparseFoliageSystem,
      qualityTier,
      onQualityTierChange: (t) => engineHost.setQualityTier(t),
      onRequestClose: () => engineHost.setStudioOpen(false),
    }),
    engineHost,
  );
  const { setEditorOpen } = studioMount;

  const wantStudio =
    options?.autoOpenStudio || new URLSearchParams(window.location.search).get('studio') === '1';
  if (wantStudio) void setEditorOpen(true);

  const screenshotCapturer = createDeferredScreenshotCapturer();
  const devDebug = installDevDebugController({
    canvas,
    screenshotCapturer,
    getLatestSnapshot: () => latestDebugSnapshot,
    engineHost,
    gameplaySession,
    atmosphere,
    cloudSystem,
    sparseFoliageSystem,
    setEditorOpen,
  });

  let rafId = 0;
  let lastTimeMs = performance.now();
  let elapsed = 0;
  let smoothedFps = 60;
  let smoothedFrameMs = 16.67;
  let disposed = false;

  let prewarmTimerId: number | null = null;

  const unsubscribeDeviceLost = pipeline.onDeviceLost((report) => {
    window.cancelAnimationFrame(rafId);
    if (latestDebugSnapshot) {
      latestDebugSnapshot = {
        ...latestDebugSnapshot,
        deviceLost: report,
      };
    }
    if (window.__SCENE_STATE__) {
      window.__SCENE_STATE__ = {
        ...window.__SCENE_STATE__,
        deviceLost: report,
      };
    }
    const hasUnsavedDrafts = Object.values(documentStore.getState().domains).some(
      (domainDoc) => domainDoc.dirty,
    );
    renderWebGPUDeviceLostOverlay({
      container: appEl,
      report,
      hasUnsavedDrafts,
      isStudioOpen: engineHost.isStudioOpen(),
      onOpenStudio: () => {
        void setEditorOpen(true);
      },
    });
  });

  const frame = (nowMs: number): void => {
    if (disposed || pipeline.isDeviceLost()) return;
    if (pipeline.isPrewarming()) {
      lastTimeMs = nowMs;
      prewarmTimerId = window.setTimeout(() => {
        prewarmTimerId = null;
        if (!disposed) {
          rafId = window.requestAnimationFrame(frame);
        }
      }, 12);
      return;
    }
    const frameCpuStartedAtMs = performance.now();
    pipeline.profiler.beginFrame();
    engineHost.pollEditorHandle();
    const editorOpen = engineHost.isStudioOpen();
    const playMode = !editorOpen || engineHost.getMode() === 'play';
    const { rawDt, dt, simDt, simulationPaused } = computeFrameSimulationTiming({
      nowMs,
      lastTimeMs,
      playMode,
      timeScale: engineHost.getTimeScale(),
    });
    lastTimeMs = nowMs;
    elapsed += dt;
    if (rawDt > 0) {
      const ms = rawDt * 1000;
      smoothedFrameMs = smoothedFrameMs * 0.9 + ms * 0.1;
      smoothedFps = smoothedFps * 0.9 + (1 / rawDt) * 0.1;
    }

    if (input.wasPressed('F9')) engineHost.setQualityTier(Q.cycleQualityTier(qualityTier));
    if (playMode && input.wasPressed('KeyN')) {
      todCycleIndex = (todCycleIndex + 1) % TOD_ANCHOR_CYCLE.length;
      atmosphere.transitionToAnchor(TOD_ANCHOR_CYCLE[todCycleIndex] ?? 'day', 1.5);
    }
    if (playMode && input.wasPressed('KeyM')) {
      cloudCycleIndex = (cloudCycleIndex + 1) % CLOUD_PRESET_CYCLE.length;
      cloudSystem.setProfile(CLOUD_PRESET_CYCLE[cloudCycleIndex] ?? 'fair', 1.5);
    }
    if (input.wasPressed('F3')) void setEditorOpen();

    const debugCameraPose = devDebug.getDebugCameraPose();
    const applyCamPose = () => {
      if (!debugCameraPose) return;
      camera.position.set(...debugCameraPose.position);
      camera.lookAt(...debugCameraPose.target);
      camera.updateMatrixWorld();
    };
    applyCamPose();

    const vp = engineHost.getViewportSize();
    const selection = pipeline.profiler.measureCpuStage(RENDER_STAGES.hostTerrainLod, () =>
      terrainSystem.update(camera, policy, vp.height),
    );
    const grassDiag = grassSystem.getDiagnostics();
    const rendererInfo = pipeline.renderer.info.render;

    simElapsed += simDt;

    const gameplaySnap = pipeline.profiler.measureCpuStage(RENDER_STAGES.hostGameplayPhysics, () =>
      gameplaySession.update(simDt, simElapsed, input, {
        drawCalls: rendererInfo.calls,
        triangles: rendererInfo.triangles,
        activePatches: selection.patches.length,
        grassCount: grassDiag.enabled ? grassDiag.candidateThreads : 0,
        treeCount,
        qualityTier,
        skipCameraRig: Boolean(debugCameraPose) || engineHost.isEditCameraActive(),
        viewportWidth: vp.width,
        viewportHeight: vp.height,
        simulationPaused,
        frameDt: dt,
      }),
    );
    const waterRipples = gameplaySession.drainWaterRippleImpulses();
    if (waterRipples.length > 0) {
      waterSystem.pushRippleImpulses(waterRipples);
    }
    applyCamPose();

    touchControls.update(gameplaySnap.player, qualityTier, playMode);
    const [px, py, pz] = gameplaySnap.playerPosition;
    const camToPlayerSq =
      (camera.position.x - px) ** 2 + (camera.position.y - py) ** 2 + (camera.position.z - pz) ** 2;
    const foliageFocus =
      playMode && !debugCameraPose && camToPlayerSq <= FOLIAGE_FOCUS_MAX_DISTANCE_METERS ** 2
        ? gameplaySnap.playerPosition
        : null;

    const celestial = pipeline.profiler.measureCpuStage(RENDER_STAGES.hostWorldSystems, () =>
      updateWorldRenderSystems({
        renderer: pipeline.renderer,
        camera,
        policy,
        dt,
        elapsed,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
        foliageFocus,
        playerPosition: gameplaySnap.playerPosition,
        atmosphere,
        dustVortexSystem,
        terrainSystem,
        waterSystem,
        cloudSystem,
        grassSystem,
        forestSystem,
        sparseFoliageSystem,
        postProcessing,
      }),
    );

    runTickHooks('update', dt, elapsed);
    runTickHooks('late', dt, elapsed);
    pipeline.profiler.measureCpuStage(RENDER_STAGES.hostRenderSubmit, () =>
      pipeline.render(dt, elapsed),
    );
    const renderProfile = pipeline.profiler.endFrame(
      Math.max(0, performance.now() - frameCpuStartedAtMs),
    );

    latestDebugSnapshot = publishFrameRuntimeSnapshots({
      qualityTier,
      terrainReady,
      terrainBuildTimeMs,
      selection,
      treeCount,
      sparseCount,
      celestial,
      atmosphere,
      cloudSystem,
      grassDiag,
      forestSystem,
      sparseFoliageSystem,
      waterSystem,
      gameplaySnap,
      renderProfile,
      deviceLost: pipeline.getDeviceLossReport(),
      fps: smoothedFps,
      frameMs: smoothedFrameMs,
      editorOpen,
      playMode,
    });
    bootLoader.notifyFrameRendered();
    gpuAdvisory.update(Math.min(1, rawDt), smoothedFps, qualityTier, bootLoader.isCompleted());
    screenshotCapturer.flush(canvas);
    input.endFrame();

    rafId = window.requestAnimationFrame(frame);
  };

  rafId = window.requestAnimationFrame(frame);

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    if (prewarmTimerId !== null) {
      window.clearTimeout(prewarmTimerId);
      prewarmTimerId = null;
    }
    window.cancelAnimationFrame(rafId);
    window.removeEventListener('pagehide', cleanup);
    unsubscribeDeviceLost();
    bootstrapAbort.abort();
    disposeBoot();
    unsubscribeSync();
    studioMount.destroyEditor();
    clearTickHooks();
    disposeAllDisposables([
      devDebug,
      screenshotCapturer,
      terrainRebuild,
      engineHost,
      gameplaySession,
      touchControls,
      gpuAdvisory,
    ]);
    resetWorld();
    disposeAllDisposables([
      postProcessing,
      dustVortexSystem,
      sparseFoliageSystem,
      forestSystem,
      grassSystem,
      cloudSystem,
      waterSystem,
      terrainSystem,
      atmosphere,
      input,
      assets,
      pipeline,
    ]);
  };

  window.addEventListener('pagehide', cleanup);
}
