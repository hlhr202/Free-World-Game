import { WebGPUCoordinateSystem } from 'three/webgpu';
import type { EditorHandle, EditorMode } from '../core/editor-host';
import type { QualityTier } from '../rendering/quality';
import {
  applyPoseToPerspectiveCamera,
  buildOverviewCameraPose,
  cloneCameraPose,
  computeSpawnPreviewCameraPose,
  mergeEditorCameraPose,
  normalizeQuatTuple,
  readCameraPose,
  type CameraPose,
  type CloudNoiseBuildState,
  type CloudNoiseBuildStatus,
  type CreateEngineHostOptions,
  type EditorCameraPose,
  type EngineHost,
  type EngineHostAtmospherePort,
  type EngineHostChildElementLike,
  type EngineHostCloudPort,
  type EngineHostController,
  type EngineHostGameplayPort,
  type EngineHostInputPort,
  type EngineHostTerrainPort,
  type EngineHostViewportElementLike,
  type EngineHostWaterPort,
  type TerrainBuildState,
  type TerrainBuildStatus,
} from './engine-host-types';

export type {
  CameraPose,
  CloudNoiseBuildState,
  CloudNoiseBuildStatus,
  CreateEngineHostOptions,
  EditorCameraPose,
  EngineHost,
  EngineHostAtmospherePort,
  EngineHostChildElementLike,
  EngineHostCloudPort,
  EngineHostController,
  EngineHostGameplayPort,
  EngineHostInputPort,
  EngineHostTerrainPort,
  EngineHostViewportElementLike,
  EngineHostWaterPort,
  TerrainBuildState,
  TerrainBuildStatus,
};

export function createEngineHost<TViewport = HTMLElement, TCanvas = HTMLCanvasElement>(
  opts: CreateEngineHostOptions<TViewport, TCanvas>,
): EngineHostController<TViewport, TCanvas> {
  type ViewportEl = TViewport & EngineHostViewportElementLike<NoInfer<TViewport | TCanvas>>;
  const { camera, canvas, defaultContainer, gameplaySession } = opts;
  const listeners = new Set<() => void>();
  const nativeUpdateProjection = camera.updateProjectionMatrix.bind(camera);

  let studioOpen = false;
  let mode: EditorMode = 'edit';
  let editCameraActive = false;
  let editorCameraInitialized = false;
  let timeScale = 1.0;
  let dockedContainer: ViewportEl | null = null;
  let activeViewportEl: ViewportEl = defaultContainer;
  let resizeObserver: ResizeObserver | null = null;
  let viewportWidth = Math.max(
    1,
    defaultContainer.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280),
  );
  let viewportHeight = Math.max(
    1,
    defaultContainer.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 720),
  );
  let gameCameraPose: EditorCameraPose = readCameraPose(camera);
  let editorCameraPose: EditorCameraPose = readCameraPose(camera);
  let prePlayEnvSnapshot: { normalizedTime: number; cloudPreset: string } | null = null;
  let editorHandle: EditorHandle | null = null;
  let syncingHandle = false;
  let wadingHeatmapEnabled = opts.waterSystem?.isWadingHeatmapEnabled() ?? false;
  let disposed = false;

  camera.updateProjectionMatrix = (): void => {
    if (editCameraActive && editorCameraPose.orthographic) {
      const halfH = Math.max(0.5, editorCameraPose.orthoHalfHeight ?? 22);
      const halfW = halfH * Math.max(1e-3, camera.aspect);
      camera.projectionMatrix.makeOrthographic(
        -halfW,
        halfW,
        halfH,
        -halfH,
        camera.near,
        camera.far,
        WebGPUCoordinateSystem,
      );
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      return;
    }
    nativeUpdateProjection();
  };

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const captureLiveEditorPose = (): void => {
    editorCameraPose = {
      ...editorCameraPose,
      position: [camera.position.x, camera.position.y, camera.position.z],
      quaternion: normalizeQuatTuple([
        camera.quaternion.x,
        camera.quaternion.y,
        camera.quaternion.z,
        camera.quaternion.w,
      ]),
      fov: camera.fov,
    };
  };

  const syncHudVisibility = (): void => {
    gameplaySession.hud.root.style.display = studioOpen && mode === 'edit' ? 'none' : '';
  };

  const syncViewportResize = (): void => {
    if (disposed) return;
    const rect = activeViewportEl.getBoundingClientRect?.();
    const rawW =
      activeViewportEl.clientWidth ||
      (rect && rect.width > 0 ? rect.width : 0) ||
      (typeof window !== 'undefined' ? window.innerWidth : 1280);
    const rawH =
      activeViewportEl.clientHeight ||
      (rect && rect.height > 0 ? rect.height : 0) ||
      (typeof window !== 'undefined' ? window.innerHeight : 720);
    viewportWidth = Math.max(1, Math.round(rawW));
    viewportHeight = Math.max(1, Math.round(rawH));
    camera.aspect = viewportWidth / viewportHeight;
    camera.updateProjectionMatrix();
    const rawDpr = (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
    opts.resizePipeline(viewportWidth, viewportHeight, Math.min(rawDpr, opts.getMaxPixelRatio()));
  };

  const attachViewportElement = (targetEl: ViewportEl): void => {
    activeViewportEl = targetEl;
    if (canvas.parentElement !== targetEl) targetEl.prepend(canvas);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    if (gameplaySession.hud.root.parentElement !== targetEl) {
      targetEl.append(gameplaySession.hud.root);
    }
    if (gameplaySession.debugGizmos.perfOverlay.parentElement !== targetEl) {
      targetEl.append(gameplaySession.debugGizmos.perfOverlay);
    }
    resizeObserver?.disconnect();
    if (typeof ResizeObserver !== 'undefined' && targetEl instanceof Element) {
      resizeObserver = new ResizeObserver(() => syncViewportResize());
      resizeObserver.observe(targetEl);
    }
    syncViewportResize();
  };

  const readCurrentTod = (): number =>
    opts.atmosphere.timeOfDay?.getNormalizedTime?.() ??
    opts.atmosphere.getCelestialState().normalizedTime;

  const enterEditState = (fromPlay: boolean): void => {
    gameCameraPose = readCameraPose(camera);
    opts.input.releasePointerLock();
    if (fromPlay) {
      const storeState = opts.store.getState();
      if (storeState.playSnapshot) storeState.exitPlaySnapshot();
      if (prePlayEnvSnapshot) {
        opts.atmosphere.setNormalizedTime(prePlayEnvSnapshot.normalizedTime);
        opts.atmosphere.update(0);
        opts.cloudSystem.setProfile(prePlayEnvSnapshot.cloudPreset, 0);
        prePlayEnvSnapshot = null;
      }
      gameplaySession.syncEditModeActorsFromLevel();
    }
    if (!editorCameraInitialized) {
      editorCameraPose = buildOverviewCameraPose(opts.terrainSystem);
      editorCameraInitialized = true;
    }
    editCameraActive = true;
    gameplaySession.setEditMode(true);
    gameplaySession.setPaused(true);
    syncHudVisibility();
    applyPoseToPerspectiveCamera(camera, editorCameraPose);
  };

  const enterPlayState = (isPieInsideStudio: boolean): void => {
    if (editCameraActive) {
      captureLiveEditorPose();
      editCameraActive = false;
    }
    gameplaySession.setEditMode(false);
    gameplaySession.setPaused(false);
    if (isPieInsideStudio) {
      prePlayEnvSnapshot = {
        normalizedTime: readCurrentTod(),
        cloudPreset: opts.cloudSystem.getWeatherState().targetName,
      };
      const storeState = opts.store.getState();
      if (!storeState.playSnapshot) storeState.enterPlaySnapshot();
      camera.fov = gameCameraPose.fov;
      camera.updateProjectionMatrix();
      gameplaySession.resetCombatEncounter({ showToast: false, syncCamera: true });
    } else {
      applyPoseToPerspectiveCamera(camera, gameCameraPose);
    }
    syncHudVisibility();
  };

  attachViewportElement(defaultContainer);
  if (typeof window !== 'undefined') window.addEventListener('resize', syncViewportResize);

  const host: EngineHostController<TViewport, TCanvas> = {
    isStudioOpen: () => studioOpen,
    setStudioOpen(nextOpen: boolean): void {
      if (disposed || studioOpen === nextOpen) return;
      studioOpen = nextOpen;
      if (nextOpen) {
        mode = 'edit';
        if (dockedContainer?.isConnected) attachViewportElement(dockedContainer);
        enterEditState(false);
      } else {
        const wasPlayingInStudio = mode === 'play';
        attachViewportElement(defaultContainer);
        if (wasPlayingInStudio) {
          const storeState = opts.store.getState();
          if (storeState.playSnapshot) storeState.exitPlaySnapshot();
          prePlayEnvSnapshot = null;
          gameplaySession.setEditMode(false);
          gameplaySession.setPaused(false);
          syncHudVisibility();
        } else {
          enterPlayState(false);
        }
      }
      if (!syncingHandle && editorHandle && editorHandle.isOpen() !== nextOpen) {
        syncingHandle = true;
        try {
          editorHandle.toggle();
        } finally {
          syncingHandle = false;
        }
      }
      notify();
    },

    getMode: () => mode,
    setMode(nextMode: EditorMode): void {
      if (disposed) return;
      if (!studioOpen && nextMode === 'edit') {
        host.setStudioOpen(true);
        return;
      }
      if (mode === nextMode) return;
      mode = nextMode;
      if (nextMode === 'play') enterPlayState(true);
      else enterEditState(true);
      if (!syncingHandle && editorHandle && editorHandle.getMode() !== nextMode) {
        syncingHandle = true;
        try {
          editorHandle.setMode(nextMode);
        } finally {
          syncingHandle = false;
        }
      }
      notify();
    },

    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    mountCanvasTo(container: ViewportEl | null): void {
      if (disposed) return;
      dockedContainer = container;
      attachViewportElement(container ?? defaultContainer);
      notify();
    },
    getViewportElement: () => activeViewportEl,
    getCanvas: () => canvas,
    getViewportSize: () => ({ width: viewportWidth, height: viewportHeight }),

    getCamera: () => camera,
    getScene: () => opts.scene,
    getEditorCameraPose(): EditorCameraPose {
      if (editCameraActive) captureLiveEditorPose();
      return cloneCameraPose(editorCameraPose);
    },
    setEditorCameraPose(pose: Partial<EditorCameraPose>): void {
      if (editCameraActive) captureLiveEditorPose();
      editorCameraPose = mergeEditorCameraPose(editorCameraPose, pose);
      editorCameraInitialized = true;
      if (editCameraActive) applyPoseToPerspectiveCamera(camera, editorCameraPose);
      notify();
    },
    resetEditorCamera(): EditorCameraPose {
      editorCameraPose = buildOverviewCameraPose(opts.terrainSystem);
      editorCameraInitialized = true;
      if (editCameraActive) applyPoseToPerspectiveCamera(camera, editorCameraPose);
      notify();
      return cloneCameraPose(editorCameraPose);
    },
    getPlayerSpawnPreviewPose: () => computeSpawnPreviewCameraPose(opts.store, opts.terrainSystem),

    setTimeScale(scale: number): void {
      const clamped = Number.isFinite(scale) ? Math.max(0, Math.min(4, scale)) : 1;
      if (timeScale === clamped) return;
      timeScale = clamped;
      notify();
    },
    getTimeScale: () => timeScale,
    stepSingleFrame(fixedDt = 1 / 60): void {
      const stepDt = Number.isFinite(fixedDt) && fixedDt > 0 ? fixedDt : 1 / 60;
      timeScale = 0;
      opts.onStepSingleFrame(stepDt);
      notify();
    },

    resetCombatEncounter(): void {
      gameplaySession.resetCombatEncounter({ showToast: false, syncCamera: !editCameraActive });
      notify();
    },
    spawnTestEnemyInFrontOfPlayer(archetypeId?: string): string {
      const id = gameplaySession.spawnTestEnemyInFrontOfPlayer(archetypeId, 4.5);
      notify();
      return id;
    },
    setCombatGizmosVisible: (v) => (
      gameplaySession.debugGizmos.setCombatGizmosVisible(v),
      notify()
    ),
    isCombatGizmosVisible: () => gameplaySession.debugGizmos.isCombatGizmosVisible(),
    setPhysicsGizmosVisible: (v) => (
      gameplaySession.debugGizmos.setPhysicsGizmosVisible(v),
      notify()
    ),
    isPhysicsGizmosVisible: () => gameplaySession.debugGizmos.isPhysicsGizmosVisible(),
    setPerfOverlayVisible: (v) => (gameplaySession.debugGizmos.setPerfOverlayVisible(v), notify()),
    isPerfOverlayVisible: () => gameplaySession.debugGizmos.isPerfOverlayVisible(),

    setTimeOfDay(normalizedTime: number): void {
      opts.atmosphere.setNormalizedTime(normalizedTime);
      opts.atmosphere.update(0);
      notify();
    },
    setTimeAnchor(anchor: string, durationSeconds = 0): void {
      opts.atmosphere.transitionToAnchor(anchor, durationSeconds);
      opts.atmosphere.update(0);
      notify();
    },
    getTimeOfDay: readCurrentTod,
    getTimeAnchor: () => opts.atmosphere.getCelestialState().activeAnchor,
    setCloudProfile: (profile, dur = 0.6) => (opts.cloudSystem.setProfile(profile, dur), notify()),
    getCloudProfile: () => opts.cloudSystem.getWeatherState().targetName,
    getCloudNoiseBuildState: () => opts.cloudSystem.getNoiseBuildState(),
    subscribeCloudNoiseBuildState: (listener) =>
      opts.cloudSystem.subscribeNoiseBuildState(listener),
    setQualityTier(tier: QualityTier): void {
      opts.setQualityTier(tier);
      syncViewportResize();
      notify();
    },
    getQualityTier: () => opts.getQualityTier(),

    sampleTerrainHeight: (x, z) => opts.terrainSystem.sampleHeightAt(x, z),
    setWadingHeatmapEnabled(enabled: boolean): void {
      wadingHeatmapEnabled = enabled;
      opts.waterSystem?.setWadingHeatmapEnabled(enabled);
      opts.terrainSystem.setWadingHeatmapEnabled?.(enabled);
      notify();
    },
    isWadingHeatmapEnabled: () =>
      opts.waterSystem?.isWadingHeatmapEnabled() ?? wadingHeatmapEnabled,
    traceSpringRiverValley: (startX, startZ) =>
      opts.traceSpringRiverValley?.(startX, startZ) ?? null,
    rebuildTerrainNow: () => opts.terrainRebuild.rebuildNow(),
    getTerrainBuildState: () => opts.terrainRebuild.getState(),
    subscribeTerrainBuildState: (listener) => opts.terrainRebuild.subscribe(listener),
    setAutoTerrainRebuild: (enabled) => (
      opts.terrainRebuild.setAutoRebuildEnabled(enabled),
      notify()
    ),
    isAutoTerrainRebuildEnabled: () => opts.terrainRebuild.isAutoRebuildEnabled(),
    getDiagnosticsSnapshot: () => opts.getDiagnosticsSnapshot(),
    resetRenderProfilePeaks: () => opts.onResetRenderProfilePeaks?.(),

    attachEditorHandle(handle: EditorHandle | null): void {
      editorHandle = handle;
    },
    pollEditorHandle(): void {
      if (!editorHandle || syncingHandle || disposed) return;
      const handleOpen = editorHandle.isOpen();
      if (handleOpen !== studioOpen) {
        syncingHandle = true;
        try {
          host.setStudioOpen(handleOpen);
        } finally {
          syncingHandle = false;
        }
      }
      if (studioOpen && editorHandle.getMode() !== mode) {
        syncingHandle = true;
        try {
          host.setMode(editorHandle.getMode());
        } finally {
          syncingHandle = false;
        }
      }
    },
    isEditCameraActive: () => editCameraActive,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      resizeObserver?.disconnect();
      resizeObserver = null;
      if (typeof window !== 'undefined') window.removeEventListener('resize', syncViewportResize);
      camera.updateProjectionMatrix = nativeUpdateProjection;
      listeners.clear();
    },
  };

  return host;
}
