import { PerspectiveCamera, Scene } from 'three/webgpu';
import { createDocumentStore } from '@free-world/shared';
import { describe, expect, it } from 'vite-plus/test';
import type { InputManager } from '../core/input';
import type { TerrainHotRebuildController } from '../core/terrain-hot-rebuild';
import type { GameplaySession } from '../gameplay/gameplay-session';
import type { AtmosphereSystem } from '../rendering/atmosphere/atmosphere-system';
import type { CloudSystem } from '../rendering/clouds/cloud-system';
import type { QualityTier } from '../rendering/quality';
import type { TerrainSystem } from '../rendering/terrain/terrain-system';
import { createEngineHost } from './engine-host';

function makeMockElement(tagName: string, width = 1280, height = 720): HTMLElement {
  const children: HTMLElement[] = [];
  const el = {
    tagName: tagName.toUpperCase(),
    style: { display: '', width: '', height: '' },
    parentElement: null as HTMLElement | null,
    isConnected: true,
    clientWidth: width,
    clientHeight: height,
    children,
    getBoundingClientRect: () => ({ width: el.clientWidth, height: el.clientHeight }),
    prepend(child: HTMLElement) {
      if (child.parentElement && child.parentElement !== (el as unknown as HTMLElement)) {
        const prev = (child.parentElement as unknown as { children: HTMLElement[] }).children;
        const idx = prev.indexOf(child);
        if (idx >= 0) prev.splice(idx, 1);
      }
      const existingIdx = children.indexOf(child);
      if (existingIdx >= 0) children.splice(existingIdx, 1);
      children.unshift(child);
      (child as unknown as { parentElement: HTMLElement | null }).parentElement =
        el as unknown as HTMLElement;
    },
    append(...nodes: HTMLElement[]) {
      for (const child of nodes) {
        if (child.parentElement && child.parentElement !== (el as unknown as HTMLElement)) {
          const prev = (child.parentElement as unknown as { children: HTMLElement[] }).children;
          const idx = prev.indexOf(child);
          if (idx >= 0) prev.splice(idx, 1);
        }
        if (!children.includes(child)) children.push(child);
        (child as unknown as { parentElement: HTMLElement | null }).parentElement =
          el as unknown as HTMLElement;
      }
    },
  };
  return el as unknown as HTMLElement;
}

function setupEngineHostHarness() {
  const store = createDocumentStore();
  const appEl = makeMockElement('div', 1280, 720);
  const canvas = makeMockElement('canvas', 1280, 720) as unknown as HTMLCanvasElement;
  const hudRoot = makeMockElement('div', 1280, 720);
  const perfOverlay = makeMockElement('div', 240, 80);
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

  const gameplaySession = {
    hud: { root: hudRoot },
    debugGizmos: {
      perfOverlay,
      setCombatGizmosVisible: (v: boolean) => (combatGizmos = v),
      isCombatGizmosVisible: () => combatGizmos,
      setPhysicsGizmosVisible: (v: boolean) => (physicsGizmos = v),
      isPhysicsGizmosVisible: () => physicsGizmos,
      setPerfOverlayVisible: (v: boolean) => (perfVisible = v),
      isPerfOverlayVisible: () => perfVisible,
    },
    setEditMode: (v: boolean) => (editMode = v),
    isEditMode: () => editMode,
    setPaused: (v: boolean) => (paused = v),
    isPaused: () => paused,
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
  } as unknown as GameplaySession;

  let normalizedTime = 0.42;
  let activeAnchor: string | null = 'day';
  const atmosphere = {
    timeOfDay: { getNormalizedTime: () => normalizedTime },
    getCelestialState: () => ({ normalizedTime, activeAnchor, sunElevationDeg: 52 }),
    setNormalizedTime: (t: number) => {
      normalizedTime = t;
      activeAnchor = null;
    },
    transitionToAnchor: (a: string) => {
      activeAnchor = a;
      normalizedTime = a === 'night' ? 0.05 : a === 'golden_hour' ? 0.72 : 0.42;
      return true;
    },
    update: () => ({ normalizedTime, activeAnchor, sunElevationDeg: 52 }),
  } as unknown as AtmosphereSystem;

  let cloudPreset = 'fair';
  const cloudSystem = {
    getWeatherState: () => ({ targetName: cloudPreset }),
    setProfile: (p: string) => {
      cloudPreset = p;
    },
  } as unknown as CloudSystem;

  const terrainSystem = {
    sampleHeightAt: (x: number, z: number) => (x + z) * 0.1 + 3.0,
  } as unknown as TerrainSystem;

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

  const host = createEngineHost({
    store,
    defaultContainer: appEl,
    canvas,
    scene,
    camera,
    input: {
      releasePointerLock: () => {
        pointerLockReleased++;
      },
    } as unknown as InputManager,
    gameplaySession,
    atmosphere,
    cloudSystem,
    terrainSystem,
    terrainRebuild,
    resizePipeline: (w, h, dpr) => resizeCalls.push({ w, h, dpr }),
    getMaxPixelRatio: () => 2,
    getQualityTier: () => qualityTier,
    setQualityTier: (t) => {
      qualityTier = t;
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
    const h = setupEngineHostHarness();
    const dockContainer = makeMockElement('div', 960, 540);

    h.host.setStudioOpen(true);
    expect(h.host.isStudioOpen()).toBe(true);
    expect(h.host.getMode()).toBe('edit');
    expect(h.hudRoot.style.display).toBe('none');

    h.host.mountCanvasTo(dockContainer);
    expect(h.host.getViewportElement()).toBe(dockContainer);
    expect(h.canvas.parentElement).toBe(dockContainer);
    expect(h.hudRoot.parentElement).toBe(dockContainer);
    expect(h.host.getViewportSize()).toEqual({ width: 960, height: 540 });
    expect(h.camera.aspect).toBeCloseTo(960 / 540, 5);
    expect(h.resizeCalls.at(-1)).toMatchObject({ w: 960, h: 540 });

    // Switching to play restores HUD visibility inside docked viewport
    h.host.setMode('play');
    expect(h.hudRoot.style.display).toBe('');

    // Closing Studio returns canvas & HUD to #app
    h.host.setStudioOpen(false);
    expect(h.canvas.parentElement).toBe(h.appEl);
    expect(h.hudRoot.style.display).toBe('');

    h.host.mountCanvasTo(null);
    h.host.dispose();
  });

  it('preserves single PerspectiveCamera instance while strictly isolating editorCameraPose across Edit <-> Play PIE', () => {
    const h = setupEngineHostHarness();
    const originalCamRef = h.camera;

    h.host.setStudioOpen(true);
    expect(h.host.getCamera()).toBe(originalCamRef);

    // Move editor camera to a custom aerial bird's-eye angle + orthographic toggle
    h.host.setEditorCameraPose({
      position: [42, 35, -18],
      target: [0, 2, -4],
      fov: 48,
      orthographic: true,
      orthoHalfHeight: 30,
    });
    const savedEditPose = h.host.getEditorCameraPose();
    expect(savedEditPose.position).toEqual([42, 35, -18]);
    expect(savedEditPose.orthographic).toBe(true);

    // Set pre-play environment baseline
    h.host.setTimeOfDay(0.68);
    h.host.setCloudProfile('fair');

    // Enter Play mode: camera switches to player rig, store enters playSnapshot
    h.host.setMode('play');
    expect(h.host.getCamera()).toBe(originalCamRef);
    expect(h.store.getState().playSnapshot).not.toBeNull();
    expect(h.camera.position.x).not.toBeCloseTo(42, 2);

    // Mutate camera, ToD, and weather during Play mode
    h.camera.position.set(-15, 3, 12);
    h.camera.lookAt(5, 1, 20);
    h.host.setTimeOfDay(0.05);
    h.host.setCloudProfile('overcast');

    // Exit Play back to Edit: restores pre-play ToD/clouds, resets actors, and restores editorCameraPose 100% intact!
    h.host.setMode('edit');
    expect(h.host.getCamera()).toBe(originalCamRef);
    expect(h.store.getState().playSnapshot).toBeNull();
    expect(h.host.getTimeOfDay()).toBeCloseTo(0.68, 5);
    expect(h.host.getCloudProfile()).toBe('fair');
    expect(h.getStats().syncEditActorsCount).toBeGreaterThanOrEqual(1);

    const restoredPose = h.host.getEditorCameraPose();
    expect(restoredPose.position[0]).toBeCloseTo(42, 5);
    expect(restoredPose.position[1]).toBeCloseTo(35, 5);
    expect(restoredPose.position[2]).toBeCloseTo(-18, 5);
    expect(restoredPose.fov).toBeCloseTo(48, 5);
    expect(restoredPose.orthographic).toBe(true);
    expect(restoredPose.quaternion[0]).toBeCloseTo(savedEditPose.quaternion[0], 5);
    expect(restoredPose.quaternion[1]).toBeCloseTo(savedEditPose.quaternion[1], 5);
    expect(restoredPose.quaternion[2]).toBeCloseTo(savedEditPose.quaternion[2], 5);
    expect(restoredPose.quaternion[3]).toBeCloseTo(savedEditPose.quaternion[3], 5);

    const spawnPreview = h.host.getPlayerSpawnPreviewPose();
    expect(spawnPreview.fov).toBe(55);
    expect(Number.isFinite(spawnPreview.position[1])).toBe(true);

    h.host.dispose();
  });

  it('supports combat feel timeScale, stepSingleFrame at 0x, test enemy spawning, gizmos, and quality tier', () => {
    const h = setupEngineHostHarness();

    h.host.setTimeScale(0.25);
    expect(h.host.getTimeScale()).toBe(0.25);

    // stepSingleFrame pauses continuous timeScale to 0 and steps fixedDt immediately
    h.host.stepSingleFrame(1 / 60);
    expect(h.host.getTimeScale()).toBe(0);
    expect(h.stepCalls).toEqual([1 / 60]);

    const spawnedId = h.host.spawnTestEnemyInFrontOfPlayer('placeholder_grunt');
    expect(spawnedId).toContain('placeholder_grunt');

    h.host.setCombatGizmosVisible(true);
    expect(h.host.isCombatGizmosVisible()).toBe(true);
    h.host.setPhysicsGizmosVisible(true);
    expect(h.host.isPhysicsGizmosVisible()).toBe(true);
    h.host.setPerfOverlayVisible(true);
    expect(h.host.isPerfOverlayVisible()).toBe(true);

    h.host.setQualityTier('high');
    expect(h.host.getQualityTier()).toBe('high');
    expect(h.host.sampleTerrainHeight(10, 20)).toBeCloseTo(6.0, 5);

    h.host.dispose();
  });
});
