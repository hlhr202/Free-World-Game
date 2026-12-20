import { PerspectiveCamera, Scene, type Node } from 'three/webgpu';
import { AssetRegistry } from './core/asset-registry';
import { documentStore } from './core/document-store';
import { InputManager } from './core/input';
import {
  buildLiveDebugSnapshot,
  createDeferredScreenshotCapturer,
  hydrateAuthoredDomains,
  renderWebGPUFailureOverlay,
  subscribeRuntimeSync,
} from './core/runtime-sync';
import { clearTickHooks, resetWorld, runTickHooks } from './core/world';
import type { EditorHandle, EditorMountContext } from './editor/editor-shell';
import {
  createLiveDebugBridge,
  type LiveDebugBridge,
  type LiveDebugSnapshot,
} from './editor/live-debug-bridge';
import { GameplaySession, type GameplayDiagnosticsSnapshot } from './gameplay/gameplay-session';
import { AtmosphereSystem } from './rendering/atmosphere/atmosphere-system';
import { CloudSystem } from './rendering/clouds/cloud-system';
import { ForestSystem, type ForestSystemDiagnostics } from './rendering/foliage/forest-system';
import { GrassSystem, type GrassSystemDiagnostics } from './rendering/foliage/grass-compute';
import {
  SparseFoliageSystem,
  type SparseFoliageDiagnostics,
} from './rendering/foliage/sparse-foliage';
import { PostProcessingSystem } from './rendering/post-processing';
import * as Q from './rendering/quality';
import type { QualityTier } from './rendering/quality';
import { WebGPURenderPipeline } from './rendering/render-pipeline';
import { TerrainSystem } from './rendering/terrain/terrain-system';
import { GpuAdvisory } from './ui/gpu-advisory';
import { BootLoadingScreen, orchestrateWorldBoot } from './ui/loading-screen';
import { mountTouchControls } from './ui/touch-controls';

interface M2RuntimeSnapshot {
  qualityTier: QualityTier;
  terrainReady: boolean;
  terrainBuildTimeMs: number | null;
  activePatches: number;
  coverageHoles: number;
  maxNeighborDelta: number;
  treeCount: number;
  sparseCount: number;
  normalizedTime: number;
  activeAnchor: string | null;
  sunElevationDeg: number;
  horizonVisibility: number;
}

interface SceneRuntimeSnapshot extends M2RuntimeSnapshot {
  cloudPreset: string;
  cloudCoverage: number;
  cloudsReady: boolean;
  grass: GrassSystemDiagnostics;
  forest: ForestSystemDiagnostics;
  sparse: SparseFoliageDiagnostics;
  gameplay: GameplayDiagnosticsSnapshot;
}

declare global {
  interface Window {
    __M2_STATE__?: M2RuntimeSnapshot;
    __SCENE_STATE__?: SceneRuntimeSnapshot;
    __DEBUG_CTRL__?: Record<string, unknown>;
  }
}

const TOD_ANCHOR_CYCLE = ['day', 'golden_hour', 'night'] as const;
const CLOUD_PRESET_CYCLE = ['fair', 'overcast', 'clear', 'best'] as const;

async function bootstrap(): Promise<void> {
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

  const storeState = documentStore.getState();
  const envCatalog = storeState.getEffectiveState('environment');
  const terrainRecipeCatalog = storeState.getEffectiveState('terrainRecipe');
  const terrainMaterialCatalog = storeState.getEffectiveState('terrainMaterial');
  const vegetationCatalog = storeState.getEffectiveState('vegetation');
  const terrainRecipe =
    terrainRecipeCatalog.recipes['showcase/cdlod'] ??
    Object.values(terrainRecipeCatalog.recipes)[0]!;
  const terrainMaterial =
    terrainMaterialCatalog.materials.default ?? Object.values(terrainMaterialCatalog.materials)[0]!;
  const vegetationProfile =
    vegetationCatalog.profiles.default ?? Object.values(vegetationCatalog.profiles)[0]!;

  const scene = new Scene();
  const camera = new PerspectiveCamera(
    55,
    Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight),
    0.2,
    6000,
  );
  camera.position.set(0, 6.5, -22);
  camera.lookAt(0, 1.5, -14);

  let pipeline: WebGPURenderPipeline;
  try {
    pipeline = await WebGPURenderPipeline.create({
      canvas,
      scene,
      camera,
      quality: policy,
      width: window.innerWidth,
      height: window.innerHeight,
    });
  } catch (err) {
    bootLoader.abortForFatalError();
    renderWebGPUFailureOverlay(appEl, err);
    console.error('[WebGPU Gate]', err);
    return;
  }

  const assets = new AssetRegistry(pipeline.renderer, '/basis/');
  const input = new InputManager(canvas);
  const atmosphere = new AtmosphereSystem({
    renderer: pipeline.renderer,
    scene,
    camera,
    quality: policy,
    catalog: envCatalog,
  });
  const cloudSystem = new CloudSystem({ assets, catalog: envCatalog });
  atmosphere.setCloudLightingSummary(cloudSystem.getLightingSummary());

  const terrainSystem = new TerrainSystem({ materialConfig: terrainMaterial });
  const grassSystem = new GrassSystem();
  grassSystem.applyVegetationProfile(vegetationProfile);
  const forestSystem = new ForestSystem();
  const sparseFoliageSystem = new SparseFoliageSystem();
  sparseFoliageSystem.applyVegetationProfile(vegetationProfile);
  const postProcessing = new PostProcessingSystem();

  const gameplaySession = new GameplaySession({
    container: appEl,
    canvas,
    scene,
    camera,
    store: documentStore,
    assets,
  });
  grassSystem.setContactProvider(gameplaySession.player);
  const gpuAdvisory = new GpuAdvisory(appEl, pipeline, gameplaySession.debugGizmos);
  const touchControls = mountTouchControls(appEl, input, gameplaySession.hud);

  scene.add(terrainSystem.group, grassSystem.group, forestSystem.group, sparseFoliageSystem.group);

  atmosphere.setCloudShadowNode((worldPos) =>
    cloudSystem.sampleCloudShadow(worldPos).mul(terrainSystem.sampleFarShadow(worldPos)),
  );

  pipeline.setAtmosphereSystem(atmosphere);
  pipeline.setPostHooks({
    giSsrHook: postProcessing.giSsrHook,
    cloudCompositeHook: (colorNode, ctx) =>
      cloudSystem.createCloudCompositeNode(
        colorNode,
        ctx.mrt.depthNode as unknown as Node<'float'>,
        ctx.mrt.velocityNode as unknown as Node<'vec2'>,
      ),
    postAaBloomHook: postProcessing.postAaBloomHook,
  });

  const unsubscribeSync = subscribeRuntimeSync(documentStore, {
    atmosphere,
    cloudSystem,
    terrainSystem,
    grassSystem,
    sparseFoliageSystem,
    gameplaySession,
  });

  let terrainReady = false;
  let terrainBuildTimeMs: number | null = null;
  let treeCount = 0;
  let sparseCount = 0;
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
      terrainReady = true;
      terrainBuildTimeMs = res.buildTimeMs;
      treeCount = res.treeCount;
      sparseCount = res.sparseCount;
    },
  });

  const applyQualityTier = (nextTier: QualityTier): void => {
    qualityTier = nextTier;
    policy = resolveQualityPolicy(nextTier);
    pipeline.setQualityPolicy(policy);
  };

  let editorHandle: EditorHandle | null = null;
  let editorLoading = false;
  let todCycleIndex = 0;
  let cloudCycleIndex = 0;

  const setEditorOpen = async (desiredOpen?: boolean): Promise<boolean> => {
    if (editorLoading) return editorHandle?.isOpen() ?? false;
    if (editorHandle) {
      const currentlyOpen = editorHandle.isOpen();
      const target = desiredOpen ?? !currentlyOpen;
      if (target !== currentlyOpen) editorHandle.toggle();
      return editorHandle.isOpen();
    }
    if (desiredOpen === false) return false;
    editorLoading = true;
    try {
      const { mountEditor } = await import('./editor/editor-shell');
      const mountCtx: EditorMountContext = {
        store: documentStore,
        container: appEl,
        canvas,
        scene,
        camera,
        gameplaySession,
        atmosphere,
        cloudSystem,
        terrainSystem,
        grassSystem,
        forestSystem,
        sparseFoliageSystem,
        qualityTier,
        onQualityTierChange: applyQualityTier,
        onRequestClose: () => {
          if (editorHandle?.isOpen()) editorHandle.toggle();
        },
      };
      editorHandle = mountEditor(mountCtx);
      return editorHandle.isOpen();
    } finally {
      editorLoading = false;
    }
  };

  const screenshotCapturer = createDeferredScreenshotCapturer();
  let latestDebugSnapshot: LiveDebugSnapshot | null = null;
  let debugBridge: LiveDebugBridge | null = null;
  type CamPose = { position: [number, number, number]; target: [number, number, number] };
  let debugCameraPose: CamPose | null = null;

  if (import.meta.env.DEV) {
    debugBridge = createLiveDebugBridge({
      canvas,
      captureCanvasDataUrl: screenshotCapturer.captureNextFrame,
      getSnapshot: () => latestDebugSnapshot,
      setQuality: (tier) => (applyQualityTier(tier), { qualityTier }),
      setTimeOfDay: ({ normalizedTime, anchor, durationSeconds }) => {
        if (anchor) atmosphere.transitionToAnchor(anchor, durationSeconds ?? 0);
        else if (normalizedTime !== undefined) atmosphere.setNormalizedTime(normalizedTime);
        return atmosphere.getCelestialState();
      },
      setCloudProfile: ({ profile, durationSeconds }) => (
        cloudSystem.setProfile(profile, durationSeconds ?? 0),
        { profile }
      ),
      toggleEditor: async (open) => ({ open: await setEditorOpen(open) }),
      togglePlayMode: async (playing) => {
        if (!editorHandle) await setEditorOpen(true);
        if (!editorHandle) return { editorOpen: false, playMode: true };
        const nextMode =
          playing === undefined
            ? editorHandle.getMode() === 'play'
              ? 'edit'
              : 'play'
            : playing
              ? 'play'
              : 'edit';
        editorHandle.setMode(nextMode);
        return { editorOpen: editorHandle.isOpen(), playMode: nextMode === 'play' };
      },
      resetEncounter: () => (gameplaySession.resetEncounter(), { reset: true }),
      handlers: {
        setCameraPose: (payload) => {
          const p = payload as Partial<CamPose> | null;
          debugCameraPose =
            p && Array.isArray(p.position) && Array.isArray(p.target)
              ? { position: p.position, target: p.target }
              : null;
          return { debugCameraPose };
        },
      },
    });
    window.__DEBUG_CTRL__ = {
      setQuality: applyQualityTier,
      setTod: (t: number) => atmosphere.setNormalizedTime(t),
      setCam: (p: CamPose | null) => (debugCameraPose = p),
      getRocks: () => sparseFoliageSystem.getRockMetadata(),
    };
    debugBridge.start();
  }

  const onResize = (): void => {
    const [w, h] = [Math.max(1, window.innerWidth), Math.max(1, window.innerHeight)];
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    pipeline.resize(w, h, Math.min(window.devicePixelRatio || 1, policy.post.maxPixelRatio));
  };
  window.addEventListener('resize', onResize);

  let rafId = 0;
  let lastTimeMs = performance.now();
  let elapsed = 0;
  let smoothedFps = 60;
  let smoothedFrameMs = 16.67;
  let disposed = false;

  const frame = (nowMs: number): void => {
    if (disposed) return;
    const rawDt = Math.max(0, (nowMs - lastTimeMs) / 1000);
    const dt = Math.min(0.1, rawDt);
    lastTimeMs = nowMs;
    elapsed += dt;
    if (rawDt > 0) {
      const ms = rawDt * 1000;
      smoothedFrameMs = smoothedFrameMs * 0.9 + ms * 0.1;
      smoothedFps = smoothedFps * 0.9 + (1 / rawDt) * 0.1;
    }

    if (input.wasPressed('F9')) applyQualityTier(Q.cycleQualityTier(qualityTier));
    if (input.wasPressed('KeyN')) {
      todCycleIndex = (todCycleIndex + 1) % TOD_ANCHOR_CYCLE.length;
      atmosphere.transitionToAnchor(TOD_ANCHOR_CYCLE[todCycleIndex] ?? 'day', 1.5);
    }
    if (input.wasPressed('KeyM')) {
      cloudCycleIndex = (cloudCycleIndex + 1) % CLOUD_PRESET_CYCLE.length;
      cloudSystem.setProfile(CLOUD_PRESET_CYCLE[cloudCycleIndex] ?? 'fair', 1.5);
    }
    if (input.wasPressed('F3')) void setEditorOpen();

    const applyCamPose = () => {
      if (!debugCameraPose) return;
      camera.position.set(...debugCameraPose.position);
      camera.lookAt(...debugCameraPose.target);
      camera.updateMatrixWorld();
    };
    applyCamPose();

    const selection = terrainSystem.update(camera, policy, window.innerHeight);
    const grassDiag = grassSystem.getDiagnostics();
    const rendererInfo = pipeline.renderer.info.render;

    const gameplaySnap = gameplaySession.update(dt, elapsed, input, {
      drawCalls: rendererInfo.calls,
      triangles: rendererInfo.triangles,
      activePatches: selection.patches.length,
      grassCount: grassDiag.enabled ? grassDiag.candidateThreads : 0,
      treeCount,
      qualityTier,
      skipCameraRig: Boolean(debugCameraPose),
    });
    applyCamPose();

    const editorOpen = editorHandle?.isOpen() ?? false;
    const playMode = !editorOpen || editorHandle?.getMode() === 'play';
    touchControls.update(gameplaySnap.player, qualityTier, playMode);
    const [px, py, pz] = gameplaySnap.playerPosition;
    const camToPlayerSq =
      (camera.position.x - px) ** 2 + (camera.position.y - py) ** 2 + (camera.position.z - pz) ** 2;
    const foliageFocus =
      playMode && !debugCameraPose && camToPlayerSq <= 28 * 28 ? gameplaySnap.playerPosition : null;

    const celestial = atmosphere.update(dt, elapsed);
    terrainSystem.syncCelestialShadowState(
      celestial.sunDirection,
      celestial.sunHorizonVisibility,
      atmosphere.getAppliedShadowDistanceM(),
      pipeline.renderer,
    );
    cloudSystem.update(pipeline.renderer, camera, atmosphere, policy, dt, elapsed);
    grassSystem.update(pipeline.renderer, camera, policy, elapsed, foliageFocus);
    forestSystem.update(
      pipeline.renderer,
      camera,
      policy,
      dt,
      elapsed,
      window.innerHeight,
      celestial.sunDirection,
      celestial.sunHorizonVisibility,
      atmosphere.getCascadeShadowCameras(),
    );
    sparseFoliageSystem.update(policy, elapsed, camera, pipeline.renderer, foliageFocus);
    postProcessing.update(celestial);

    const weather = cloudSystem.getWeatherState();
    const forestDiag = forestSystem.getDiagnostics();
    const sparseDiag = sparseFoliageSystem.getDiagnostics();
    const baseSnapshot: M2RuntimeSnapshot = {
      qualityTier,
      terrainReady,
      terrainBuildTimeMs,
      activePatches: selection.patches.length,
      coverageHoles: selection.diagnostics.coverageHoles,
      maxNeighborDelta: selection.diagnostics.maxNeighborDelta,
      treeCount,
      sparseCount,
      normalizedTime: celestial.normalizedTime,
      activeAnchor: celestial.activeAnchor,
      sunElevationDeg: celestial.sunElevationDeg,
      horizonVisibility: atmosphere.getHorizonOcclusion().visibility,
    };
    const sceneExt = {
      cloudPreset: weather.targetName,
      cloudCoverage: weather.target.coverage,
      cloudsReady: cloudSystem.isTexturesReady(),
      grass: grassDiag,
      forest: forestDiag,
      sparse: sparseDiag,
      gameplay: gameplaySnap,
    };
    window.__M2_STATE__ = baseSnapshot;
    window.__SCENE_STATE__ = { ...baseSnapshot, ...sceneExt };
    latestDebugSnapshot = buildLiveDebugSnapshot({
      ...baseSnapshot,
      ...sceneExt,
      fps: smoothedFps,
      frameMs: smoothedFrameMs,
      editorOpen,
      playMode,
    });

    runTickHooks('update', dt, elapsed);
    runTickHooks('late', dt, elapsed);
    pipeline.render(dt, elapsed);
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
    window.cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pagehide', cleanup);
    bootstrapAbort.abort();
    disposeBoot();
    debugBridge?.stop();
    screenshotCapturer.dispose();
    unsubscribeSync();
    editorHandle?.destroy();
    clearTickHooks();
    gameplaySession.dispose();
    touchControls.dispose();
    gpuAdvisory.dispose();
    resetWorld();
    postProcessing.dispose();
    sparseFoliageSystem.dispose();
    forestSystem.dispose();
    grassSystem.dispose();
    cloudSystem.dispose();
    terrainSystem.dispose();
    atmosphere.dispose();
    input.dispose();
    assets.dispose();
    pipeline.dispose();
  };

  window.addEventListener('pagehide', cleanup);
}

void bootstrap();
