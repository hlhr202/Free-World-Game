import { PerspectiveCamera, Quaternion, Scene, Vector3, Vector4 } from 'three/webgpu';
import { createDocumentStore } from '@free-world/shared';
import { describe, expect, it } from 'vite-plus/test';
import type { TerrainHotRebuildController } from '../core/terrain-hot-rebuild';
import type { QualityTier } from '../rendering/quality';
import {
  createEngineHost,
  type EngineHostAtmospherePort,
  type EngineHostCloudPort,
  type EngineHostGameplayPort,
  type EngineHostTerrainPort,
  type EngineHostViewportElementLike,
} from './engine-host';
import { lookAtQuaternion } from './engine-host-types';

class MockViewportElement implements EngineHostViewportElementLike<MockViewportElement> {
  readonly tagName: string;
  readonly style = { display: '', width: '', height: '' };
  parentElement: MockViewportElement | null = null;
  isConnected = true;
  clientWidth: number;
  clientHeight: number;
  readonly children: MockViewportElement[] = [];

  constructor(tagName: string, width = 1280, height = 720) {
    this.tagName = tagName.toUpperCase();
    this.clientWidth = width;
    this.clientHeight = height;
  }

  getBoundingClientRect(): { width: number; height: number } {
    return { width: this.clientWidth, height: this.clientHeight };
  }

  prepend(...nodes: MockViewportElement[]): void {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const child = nodes[i];
      if (!child) continue;
      if (child.parentElement && child.parentElement !== this) {
        const prevIdx = child.parentElement.children.indexOf(child);
        if (prevIdx >= 0) child.parentElement.children.splice(prevIdx, 1);
      }
      const existingIdx = this.children.indexOf(child);
      if (existingIdx >= 0) this.children.splice(existingIdx, 1);
      this.children.unshift(child);
      child.parentElement = this;
    }
  }

  append(...nodes: MockViewportElement[]): void {
    for (const child of nodes) {
      if (child.parentElement && child.parentElement !== this) {
        const prevIdx = child.parentElement.children.indexOf(child);
        if (prevIdx >= 0) child.parentElement.children.splice(prevIdx, 1);
      }
      if (!this.children.includes(child)) this.children.push(child);
      child.parentElement = this;
    }
  }
}

function setupEngineHostHarness() {
  const store = createDocumentStore();
  const appEl = new MockViewportElement('div', 1280, 720);
  const canvas = new MockViewportElement('canvas', 1280, 720);
  const hudRoot = new MockViewportElement('div', 1280, 720);
  const perfOverlay = new MockViewportElement('div', 240, 80);
  appEl.prepend(canvas);
  appEl.append(hudRoot, perfOverlay);

  const scene = new Scene();
  const camera = new PerspectiveCamera(55, 1280 / 720, 0.2, 6000);
  camera.position.set(0, 6.5, -22);
  camera.lookAt(0, 1.5, -14);

  let editMode = false;
  let paused = false;
  let combatGizmos = false;
  let physicsGizmos = false;
  let perfVisible = false;
  let syncEditActorsCount = 0;
  let resetCombatCount = 0;
  const spawnedEnemies: string[] = [];

  const gameplaySession: EngineHostGameplayPort<MockViewportElement> = {
    hud: { root: hudRoot },
    debugGizmos: {
      perfOverlay,
      setCombatGizmosVisible: (visible: boolean) => {
        combatGizmos = visible;
      },
      isCombatGizmosVisible: () => combatGizmos,
      setPhysicsGizmosVisible: (visible: boolean) => {
        physicsGizmos = visible;
      },
      isPhysicsGizmosVisible: () => physicsGizmos,
      setPerfOverlayVisible: (visible: boolean) => {
        perfVisible = visible;
      },
      isPerfOverlayVisible: () => perfVisible,
    },
    setEditMode: (nextEditMode: boolean) => {
      editMode = nextEditMode;
    },
    setPaused: (nextPaused: boolean) => {
      paused = nextPaused;
    },
    syncEditModeActorsFromLevel: () => {
      syncEditActorsCount++;
    },
    resetCombatEncounter: (opts?: { syncCamera?: boolean }) => {
      resetCombatCount++;
      if (opts?.syncCamera && !editMode) {
        camera.position.set(0, 4.2, -18.5);
        camera.lookAt(0, 1.2, -14);
      }
    },
    spawnTestEnemyInFrontOfPlayer: (archetypeId?: string) => {
      const id = `test_enemy_${spawnedEnemies.length + 1}_${archetypeId ?? 'default'}`;
      spawnedEnemies.push(id);
      return id;
    },
  };

  let normalizedTime = 0.42;
  let activeAnchor: string | null = 'day';
  const atmosphere: EngineHostAtmospherePort = {
    timeOfDay: { getNormalizedTime: () => normalizedTime },
    getCelestialState: () => ({ normalizedTime, activeAnchor }),
    setNormalizedTime: (timeValue: number) => {
      normalizedTime = timeValue;
      activeAnchor = null;
    },
    transitionToAnchor: (anchorName: string) => {
      activeAnchor = anchorName;
      normalizedTime = anchorName === 'night' ? 0.05 : anchorName === 'golden_hour' ? 0.72 : 0.42;
      return true;
    },
    update: () => ({ normalizedTime, activeAnchor }),
  };

  let cloudPreset = 'fair';
  const cloudNoiseState = {
    status: 'idle' as const,
    lastBuildTimeMs: 180,
    error: null,
  };
  const cloudSystem: EngineHostCloudPort = {
    getWeatherState: () => ({ targetName: cloudPreset }),
    setProfile: (presetName: string) => {
      cloudPreset = presetName;
    },
    getNoiseBuildState: () => cloudNoiseState,
    subscribeNoiseBuildState: (listener) => {
      listener(cloudNoiseState);
      return () => {};
    },
  };

  let terrainHeatmap = false;
  let waterHeatmap = false;
  const terrainSystem: EngineHostTerrainPort = {
    sampleHeightAt: (x: number, z: number) => (x + z) * 0.1 + 3.0,
    setWadingHeatmapEnabled: (enabled: boolean) => {
      terrainHeatmap = enabled;
    },
    isWadingHeatmapEnabled: () => terrainHeatmap,
  };
  const waterSystem = {
    setWadingHeatmapEnabled: (enabled: boolean) => {
      waterHeatmap = enabled;
    },
    isWadingHeatmapEnabled: () => waterHeatmap,
  };

  const terrainRebuild: TerrainHotRebuildController = {
    getState: () => ({ status: 'idle', lastBuildTimeMs: 42, error: null }),
    subscribe: (cb) => {
      cb({ status: 'idle', lastBuildTimeMs: 42, error: null });
      return () => {};
    },
    setAutoRebuildEnabled: () => {},
    isAutoRebuildEnabled: () => true,
    scheduleRebuild: () => {},
    rebuildNow: async () => {},
    recordInitialBuildTime: () => {},
    dispose: () => {},
  };

  let qualityTier: QualityTier = 'balanced';
  const resizeCalls: Array<{ w: number; h: number; dpr: number }> = [];
  const stepCalls: number[] = [];
  let pointerLockReleased = 0;

  const host = createEngineHost<MockViewportElement, MockViewportElement>({
    store,
    defaultContainer: appEl,
    canvas,
    scene,
    camera,
    input: {
      releasePointerLock: () => {
        pointerLockReleased++;
      },
    },
    gameplaySession,
    atmosphere,
    cloudSystem,
    terrainSystem,
    waterSystem,
    traceSpringRiverValley: (x, z) => [
      { xzM: [x, z], halfWidthM: 4, depthM: 1, elevationOffsetM: 0 },
      { xzM: [x + 30, z - 20], halfWidthM: 6, depthM: 1.2, elevationOffsetM: 0 },
    ],
    terrainRebuild,
    resizePipeline: (w, h, dpr) => resizeCalls.push({ w, h, dpr }),
    getMaxPixelRatio: () => 2,
    getQualityTier: () => qualityTier,
    setQualityTier: (tier) => {
      qualityTier = tier;
    },
    getDiagnosticsSnapshot: () => null,
    onStepSingleFrame: (dt) => stepCalls.push(dt),
  });

  return {
    store,
    host,
    appEl,
    canvas,
    hudRoot,
    perfOverlay,
    camera,
    resizeCalls,
    stepCalls,
    spawnedEnemies,
    getStats: () => ({
      editMode,
      paused,
      syncEditActorsCount,
      resetCombatCount,
      pointerLockReleased,
    }),
  };
}

describe('EngineHost unified control interface', () => {
  it('docks canvas into viewport container, resizes camera/pipeline, and hides HUD in edit mode', () => {
    const harness = setupEngineHostHarness();
    const dockContainer = new MockViewportElement('div', 960, 540);

    harness.host.setStudioOpen(true);
    expect(harness.host.isStudioOpen()).toBe(true);
    expect(harness.host.getMode()).toBe('edit');
    expect(harness.hudRoot.style.display).toBe('none');

    harness.host.mountCanvasTo(dockContainer);
    expect(harness.host.getViewportElement()).toBe(dockContainer);
    expect(harness.canvas.parentElement).toBe(dockContainer);
    expect(harness.hudRoot.parentElement).toBe(dockContainer);
    expect(harness.host.getViewportSize()).toEqual({ width: 960, height: 540 });
    expect(harness.camera.aspect).toBeCloseTo(960 / 540, 5);
    expect(harness.resizeCalls.at(-1)).toMatchObject({ w: 960, h: 540 });

    harness.host.setMode('play');
    expect(harness.hudRoot.style.display).toBe('');

    harness.host.setStudioOpen(false);
    expect(harness.canvas.parentElement).toBe(harness.appEl);
    expect(harness.hudRoot.style.display).toBe('');

    harness.host.mountCanvasTo(null);
    harness.host.dispose();
  });

  it('preserves single PerspectiveCamera instance while strictly isolating editorCameraPose across Edit <-> Play PIE', () => {
    const harness = setupEngineHostHarness();
    const originalCamRef = harness.camera;

    harness.host.setStudioOpen(true);
    expect(harness.host.getCamera()).toBe(originalCamRef);

    harness.host.setEditorCameraPose({
      position: [42, 35, -18],
      target: [0, 2, -4],
      fov: 48,
      orthographic: true,
      orthoHalfHeight: 30,
    });
    const savedEditPose = harness.host.getEditorCameraPose();
    expect(savedEditPose.position).toEqual([42, 35, -18]);
    expect(savedEditPose.orthographic).toBe(true);

    harness.host.setTimeOfDay(0.68);
    harness.host.setCloudProfile('fair');

    harness.host.setMode('play');
    expect(harness.host.getCamera()).toBe(originalCamRef);
    expect(harness.store.getState().playSnapshot).not.toBeNull();
    expect(harness.camera.position.x).not.toBeCloseTo(42, 2);

    harness.camera.position.set(-15, 3, 12);
    harness.camera.lookAt(5, 1, 20);
    harness.host.setTimeOfDay(0.05);
    harness.host.setCloudProfile('overcast');

    harness.host.setMode('edit');
    expect(harness.host.getCamera()).toBe(originalCamRef);
    expect(harness.store.getState().playSnapshot).toBeNull();
    expect(harness.host.getTimeOfDay()).toBeCloseTo(0.68, 5);
    expect(harness.host.getCloudProfile()).toBe('fair');
    expect(harness.getStats().syncEditActorsCount).toBeGreaterThanOrEqual(1);

    const restoredPose = harness.host.getEditorCameraPose();
    expect(restoredPose.position[0]).toBeCloseTo(42, 5);
    expect(restoredPose.position[1]).toBeCloseTo(35, 5);
    expect(restoredPose.position[2]).toBeCloseTo(-18, 5);
    expect(restoredPose.fov).toBeCloseTo(48, 5);
    expect(restoredPose.orthographic).toBe(true);
    expect(restoredPose.quaternion[0]).toBeCloseTo(savedEditPose.quaternion[0], 5);
    expect(restoredPose.quaternion[1]).toBeCloseTo(savedEditPose.quaternion[1], 5);
    expect(restoredPose.quaternion[2]).toBeCloseTo(savedEditPose.quaternion[2], 5);
    expect(restoredPose.quaternion[3]).toBeCloseTo(savedEditPose.quaternion[3], 5);

    const spawnPreview = harness.host.getPlayerSpawnPreviewPose();
    expect(spawnPreview.fov).toBe(55);
    expect(Number.isFinite(spawnPreview.position[1])).toBe(true);

    harness.host.dispose();
  });

  it('supports combat feel timeScale, stepSingleFrame at 0x, test enemy spawning, gizmos, and quality tier', () => {
    const harness = setupEngineHostHarness();

    harness.host.setTimeScale(0.25);
    expect(harness.host.getTimeScale()).toBe(0.25);

    harness.host.stepSingleFrame(1 / 60);
    expect(harness.host.getTimeScale()).toBe(0);
    expect(harness.stepCalls).toEqual([1 / 60]);

    const spawnedId = harness.host.spawnTestEnemyInFrontOfPlayer('placeholder_grunt');
    expect(spawnedId).toContain('placeholder_grunt');

    harness.host.setCombatGizmosVisible(true);
    expect(harness.host.isCombatGizmosVisible()).toBe(true);
    harness.host.setPhysicsGizmosVisible(true);
    expect(harness.host.isPhysicsGizmosVisible()).toBe(true);
    harness.host.setPerfOverlayVisible(true);
    expect(harness.host.isPerfOverlayVisible()).toBe(true);

    harness.host.setQualityTier('high');
    expect(harness.host.getQualityTier()).toBe('high');
    expect(harness.host.sampleTerrainHeight(10, 20)).toBeCloseTo(6.0, 5);

    harness.host.setWadingHeatmapEnabled(true);
    expect(harness.host.isWadingHeatmapEnabled()).toBe(true);
    const traced = harness.host.traceSpringRiverValley(12, -8);
    expect(traced).toHaveLength(2);

    harness.host.dispose();
  });

  it('builds WebGPU [0, 1] NDC orthographic projection and non-degenerate vertical nadir lookAt quaternion in edit mode', () => {
    const harness = setupEngineHostHarness();
    harness.host.setStudioOpen(true);

    const nadirQuat = lookAtQuaternion([120, 1400, -80], [120, 0, -80]);
    const quatNorm = Math.hypot(nadirQuat[0], nadirQuat[1], nadirQuat[2], nadirQuat[3]);
    expect(quatNorm).toBeCloseTo(1, 5);
    const forward = new Vector3(0, 0, -1).applyQuaternion(
      new Quaternion(nadirQuat[0], nadirQuat[1], nadirQuat[2], nadirQuat[3]),
    );
    expect(forward.x).toBeCloseTo(0, 5);
    expect(forward.y).toBeCloseTo(-1, 5);
    expect(forward.z).toBeCloseTo(0, 5);

    harness.host.setEditorCameraPose({
      position: [120, 1400, -80],
      quaternion: nadirQuat,
      orthographic: true,
      orthoHalfHeight: 640,
      target: [120, 0, -80],
    });

    const nearClip = new Vector4(0, 0, -harness.camera.near, 1).applyMatrix4(
      harness.camera.projectionMatrix,
    );
    const midClip = new Vector4(0, 0, -1400, 1).applyMatrix4(harness.camera.projectionMatrix);
    const farClip = new Vector4(0, 0, -harness.camera.far, 1).applyMatrix4(
      harness.camera.projectionMatrix,
    );
    expect(nearClip.z / nearClip.w).toBeCloseTo(0, 5);
    expect(midClip.z / midClip.w).toBeGreaterThan(0);
    expect(midClip.z / midClip.w).toBeLessThan(1);
    expect(farClip.z / farClip.w).toBeCloseTo(1, 5);

    harness.host.dispose();
  });
});
