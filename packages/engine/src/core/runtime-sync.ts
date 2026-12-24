import {
  AUTHORING_SAVE_KEYS,
  type AuthoringDomain,
  type DocumentStore,
  type DomainDocument,
  type DomainMap,
} from '@free-world/shared';
import type { GameplayDiagnosticsSnapshot, GameplaySession } from '../gameplay/gameplay-session';
import type { AtmosphereSystem } from '../rendering/atmosphere/atmosphere-system';
import type { DustVortexSystem } from '../rendering/atmosphere/dust-vortex-system';
import type { CloudSystem } from '../rendering/clouds/cloud-system';
import type { ForestSystem, ForestSystemDiagnostics } from '../rendering/foliage/forest-system';
import type { GrassSystem, GrassSystemDiagnostics } from '../rendering/foliage/grass-compute';
import type {
  SparseFoliageDiagnostics,
  SparseFoliageSystem,
} from '../rendering/foliage/sparse-foliage';
import type { QualityTier } from '../rendering/quality';
import { WebGPUCapabilityError, type WebGPUDeviceLossReport } from '../rendering/render-pipeline';
import type { RenderProfileSnapshot } from '../rendering/render-stage-profiler';
import type { TerrainSystem } from '../rendering/terrain/terrain-system';
import type { WaterSystem, WaterSystemDiagnostics } from '../rendering/water/water-system';
import { badgeVariants, buttonVariants, shadcnSurface } from '../ui/variants';
import type { LiveDebugSnapshot } from './live-debug-bridge';
import { serializeCloudProceduralNoiseSignature } from '../workers/cloud-noise-generator';
import type { TerrainHotRebuildController } from './terrain-hot-rebuild';

export function renderWebGPUFailureOverlay(container: HTMLElement, err: unknown): void {
  const isCapErr = err instanceof WebGPUCapabilityError;
  const title = isCapErr
    ? 'WebGPU Compute / StorageBuffer Unavailable'
    : 'Renderer Initialization Failed';
  const message = err instanceof Error ? err.message : String(err);
  const details = isCapErr ? err.details : '';

  const banner = document.createElement('div');
  banner.setAttribute('role', 'alert');
  banner.dataset['testid'] = 'webgpu-diagnostic-banner';
  banner.className =
    'absolute inset-0 z-[100] flex items-center justify-center bg-background/95 p-6 text-foreground backdrop-blur-md';

  const card = document.createElement('div');
  card.className = `${shadcnSurface.card} w-full max-w-[540px] border-destructive/40 p-6`;

  const badge = document.createElement('span');
  badge.className = `${badgeVariants({ variant: 'destructive' })} mb-3`;
  badge.textContent = 'WebGPU Diagnostic';

  const heading = document.createElement('h1');
  heading.textContent = title;
  heading.className = 'mb-2 text-lg font-semibold tracking-tight text-foreground';

  const body = document.createElement('p');
  body.textContent = message;
  body.className = 'mb-2 text-sm leading-relaxed text-muted-foreground';

  card.append(badge, heading, body);
  if (details) {
    const detailEl = document.createElement('p');
    detailEl.textContent = details;
    detailEl.className =
      'mt-3 rounded-md border border-border bg-neutral-900/70 p-2.5 font-mono text-xs leading-relaxed text-muted-foreground';
    card.append(detailEl);
  }
  banner.append(card);
  container.append(banner);
}

export interface WebGPUDeviceLostOverlayOptions {
  readonly container: HTMLElement;
  readonly report: WebGPUDeviceLossReport;
  readonly hasUnsavedDrafts: boolean;
  readonly isStudioOpen: boolean;
  readonly onOpenStudio?: (() => void) | undefined;
  readonly onReloadPage?: (() => void) | undefined;
}

export function renderWebGPUDeviceLostOverlay(
  options: WebGPUDeviceLostOverlayOptions,
): HTMLElement {
  const existing = options.container.querySelector('[data-testid="webgpu-device-lost-banner"]');
  existing?.remove();

  const banner = document.createElement('div');
  banner.setAttribute('role', 'alert');
  banner.dataset['testid'] = 'webgpu-device-lost-banner';
  banner.className =
    'pointer-events-none fixed inset-x-0 bottom-4 z-[95] flex justify-center px-4 text-foreground';

  const card = document.createElement('div');
  card.className = `${shadcnSurface.card} pointer-events-auto w-full max-w-[560px] border-destructive/45 p-5`;

  const badge = document.createElement('span');
  badge.className = `${badgeVariants({ variant: 'destructive' })} mb-2.5`;
  badge.textContent = options.report.isSystemGpuResetVictim
    ? 'WebGPU 设备被动断开 (InnocentVictim)'
    : 'WebGPU 设备已断开';

  const heading = document.createElement('h2');
  heading.textContent = 'WebGPU 渲染上下文已终止，实时画面已安全暂停';
  heading.className = 'mb-1.5 text-base font-semibold tracking-tight text-foreground';

  const summary = document.createElement('p');
  summary.className = 'mb-2 text-xs leading-relaxed text-muted-foreground';
  summary.textContent = options.report.isSystemGpuResetVictim
    ? '检测到系统其他进程触发了 GPU 硬件重置，浏览器已丢弃当前页面的命令缓冲并销毁 WebGPU 设备。'
    : '浏览器报告当前 WebGPU 设备已丢失，渲染提交与时间戳采样已自动停止。';

  card.append(badge, heading, summary);

  if (options.hasUnsavedDrafts) {
    const draftNotice = document.createElement('p');
    draftNotice.className =
      'mb-2.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200';
    draftNotice.textContent = options.isStudioOpen
      ? '未保存的工作台草稿仍保留在内存中，可先在工作台保存草稿，再点击下方按钮重新加载页面。'
      : '检测到内存中存在未保存草稿，可先打开工作台执行保存，再重新加载页面恢复渲染。';
    card.append(draftNotice);
  }

  const detailEl = document.createElement('p');
  detailEl.textContent = `${options.report.message} (reason: ${options.report.reason ?? 'unknown'})`;
  detailEl.className =
    'mb-3 max-h-24 overflow-auto rounded-md border border-border bg-neutral-900/75 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground';
  card.append(detailEl);

  const actionsRow = document.createElement('div');
  actionsRow.className = 'flex flex-wrap items-center justify-end gap-2';

  if (options.hasUnsavedDrafts && !options.isStudioOpen && options.onOpenStudio) {
    const openStudioBtn = document.createElement('button');
    openStudioBtn.type = 'button';
    openStudioBtn.dataset['testid'] = 'webgpu-device-lost-open-studio';
    openStudioBtn.className = buttonVariants({ variant: 'outline', size: 'sm' });
    openStudioBtn.textContent = '打开工作台保存草稿';
    openStudioBtn.addEventListener('click', () => {
      options.onOpenStudio?.();
    });
    actionsRow.append(openStudioBtn);
  }

  const reloadBtn = document.createElement('button');
  reloadBtn.type = 'button';
  reloadBtn.dataset['testid'] = 'webgpu-device-lost-reload';
  reloadBtn.className = buttonVariants({ variant: 'default', size: 'sm' });
  reloadBtn.textContent = '重新加载恢复渲染';
  reloadBtn.addEventListener('click', () => {
    if (options.onReloadPage) {
      options.onReloadPage();
    } else {
      window.location.reload();
    }
  });
  actionsRow.append(reloadBtn);

  card.append(actionsRow);
  banner.append(card);
  options.container.append(banner);
  return banner;
}

const SAVE_KEY_TO_DOMAIN: Record<string, AuthoringDomain> = Object.fromEntries(
  (Object.entries(AUTHORING_SAVE_KEYS) as Array<[AuthoringDomain, string]>).map(([dom, key]) => [
    key,
    dom,
  ]),
);

export async function hydrateAuthoredDomains(store: DocumentStore): Promise<AuthoringDomain[]> {
  const hydrated: AuthoringDomain[] = [];
  try {
    const res = await fetch('/__authoring/manifest', { cache: 'no-store' });
    if (!res.ok) return hydrated;
    const body = (await res.json()) as {
      ok?: boolean;
      domains?: Record<string, unknown>;
    };
    if (!body?.domains || typeof body.domains !== 'object') return hydrated;

    for (const [saveKey, json] of Object.entries(body.domains)) {
      const domain = SAVE_KEY_TO_DOMAIN[saveKey] ?? (saveKey as AuthoringDomain);
      const current = store.getState();
      if (!(domain in current.domains)) continue;
      try {
        const doc = current.domains[domain] as DomainDocument<DomainMap[typeof domain]>;
        const parsed = doc.schema.parse(json);
        store.setState((prev) => ({
          domains: {
            ...prev.domains,
            [domain]: {
              ...prev.domains[domain],
              savedSource: parsed as never,
              draftSource: parsed as never,
              dirty: false,
              revision: prev.domains[domain].revision + 1,
            },
          },
        }));
        hydrated.push(domain);
      } catch {
        continue;
      }
    }
  } catch {
    return hydrated;
  }
  return hydrated;
}

export interface RuntimeSyncTargets {
  atmosphere: AtmosphereSystem;
  dustVortexSystem?: DustVortexSystem | undefined;
  cloudSystem: CloudSystem;
  terrainSystem: TerrainSystem;
  waterSystem?: WaterSystem | undefined;
  grassSystem: GrassSystem;
  forestSystem?: ForestSystem | undefined;
  sparseFoliageSystem: SparseFoliageSystem;
  gameplaySession: GameplaySession;
  terrainRebuild?: TerrainHotRebuildController | undefined;
  isEditMode?: (() => boolean) | undefined;
}

export function subscribeRuntimeSync(
  store: DocumentStore,
  targets: RuntimeSyncTargets,
): () => void {
  const initState = store.getState();
  const initDomains = initState.domains;
  const lastRev: Record<AuthoringDomain, number> = {
    level: initDomains.level.revision,
    environment: initDomains.environment.revision,
    terrainRecipe: initDomains.terrainRecipe.revision,
    terrainMaterial: initDomains.terrainMaterial.revision,
    vegetation: initDomains.vegetation.revision,
    gameplay: initDomains.gameplay.revision,
    prefabs: initDomains.prefabs.revision,
  };

  const initVeg = initState.getEffectiveState('vegetation');
  const activeInitVeg =
    initVeg.profiles[initVeg.activeProfile] ?? Object.values(initVeg.profiles)[0];
  let lastVegPlacementSig = activeInitVeg
    ? JSON.stringify({
        tree: activeInitVeg.tree,
        sparse: activeInitVeg.sparse,
      })
    : '';

  const initEnv = initState.getEffectiveState('environment');
  let lastCloudNoiseSig = serializeCloudProceduralNoiseSignature(initEnv.cloudNoise);

  const initMat = initState.getEffectiveState('terrainMaterial');
  const activeInitMat =
    initMat.materials[initMat.activeMaterial] ?? Object.values(initMat.materials)[0];
  let lastMacroSurfaceSig = activeInitMat ? JSON.stringify(activeInitMat.macroSurface) : '';

  return store.subscribe((state) => {
    const { domains } = state;

    if (domains.environment.revision !== lastRev.environment) {
      lastRev.environment = domains.environment.revision;
      const env = state.getEffectiveState('environment');
      const bundle = env.environmentBundles[env.activeBundle];
      const skyProfile = bundle?.skyProfile ? env.sky[bundle.skyProfile] : undefined;
      if (skyProfile) {
        targets.atmosphere.setSkyProfile(skyProfile);
      }
      const timeOfDayProfile = bundle?.timeOfDayProfile
        ? env.timeOfDay[bundle.timeOfDayProfile]
        : undefined;
      if (timeOfDayProfile) {
        targets.atmosphere.setTimeOfDayProfile(timeOfDayProfile, true);
      }
      targets.cloudSystem.setCatalog(env);
      if (bundle?.cloudProfile && env.clouds[bundle.cloudProfile]) {
        targets.cloudSystem.setProfile(bundle.cloudProfile, 0.5);
      }
      const nextCloudNoiseSig = serializeCloudProceduralNoiseSignature(env.cloudNoise);
      if (nextCloudNoiseSig !== lastCloudNoiseSig) {
        lastCloudNoiseSig = nextCloudNoiseSig;
        targets.cloudSystem.scheduleNoiseRebuild(env.cloudNoise);
      }
    }

    if (domains.terrainRecipe.revision !== lastRev.terrainRecipe) {
      lastRev.terrainRecipe = domains.terrainRecipe.revision;
      const recipeCat = state.getEffectiveState('terrainRecipe');
      const activeRecipe =
        recipeCat.recipes[recipeCat.activeRecipe] ?? Object.values(recipeCat.recipes)[0];
      if (activeRecipe) {
        targets.waterSystem?.applyRecipe(activeRecipe);
        targets.gameplaySession.syncOceanConfig(activeRecipe.ocean);
      }
      targets.terrainRebuild?.scheduleRebuild();
    }

    if (domains.terrainMaterial.revision !== lastRev.terrainMaterial) {
      lastRev.terrainMaterial = domains.terrainMaterial.revision;
      const mat = state.getEffectiveState('terrainMaterial');
      const active = mat.materials[mat.activeMaterial] ?? Object.values(mat.materials)[0];
      if (active) {
        targets.terrainSystem.applyMaterialConfig(active);
        const nextMacroSig = JSON.stringify(active.macroSurface);
        if (nextMacroSig !== lastMacroSurfaceSig) {
          lastMacroSurfaceSig = nextMacroSig;
          targets.terrainRebuild?.scheduleRebuild();
        }
      }
    }

    if (domains.vegetation.revision !== lastRev.vegetation) {
      lastRev.vegetation = domains.vegetation.revision;
      const veg = state.getEffectiveState('vegetation');
      const active = veg.profiles[veg.activeProfile] ?? Object.values(veg.profiles)[0];
      if (active) {
        targets.grassSystem.applyVegetationProfile(active);
        targets.sparseFoliageSystem.applyVegetationProfile(active);
        targets.waterSystem?.applyWind(active.wind);
        targets.dustVortexSystem?.applyWind(active.wind);
        const windRad = (active.wind.directionDegrees * Math.PI) / 180;
        targets.gameplaySession.syncWaterWind(
          Math.cos(windRad),
          Math.sin(windRad),
          Math.max(0.5, active.wind.strength * 6.0),
        );
        const nextPlacementSig = JSON.stringify({
          tree: active.tree,
          sparse: active.sparse,
        });
        if (nextPlacementSig !== lastVegPlacementSig) {
          lastVegPlacementSig = nextPlacementSig;
          targets.terrainRebuild?.scheduleRebuild();
        }
      }
    }

    const levelChanged = domains.level.revision !== lastRev.level;
    const prefabsChanged = domains.prefabs.revision !== lastRev.prefabs;
    if (levelChanged || prefabsChanged) {
      lastRev.level = domains.level.revision;
      lastRev.prefabs = domains.prefabs.revision;
      const level = state.getEffectiveState('level');
      const prefabs = state.getEffectiveState('prefabs');
      targets.gameplaySession.worldProps.syncFromLevel(level, prefabs);
      targets.gameplaySession.encounterSystem.setTriggerVolumesFromLevel(level);
      targets.gameplaySession.encounterSystem.setBeaconMaterials(
        targets.gameplaySession.worldProps.getBeaconMaterials(),
      );
      if (
        levelChanged &&
        (targets.isEditMode?.() ??
          (targets.gameplaySession.isEditMode() || targets.gameplaySession.isPaused()))
      ) {
        targets.gameplaySession.syncEditModeActorsFromLevel(level);
      }
    }

    if (domains.gameplay.revision !== lastRev.gameplay) {
      lastRev.gameplay = domains.gameplay.revision;
      const gp = state.getEffectiveState('gameplay');
      const active = gp.profiles[gp.activeProfile] ?? Object.values(gp.profiles)[0];
      if (active) {
        targets.gameplaySession.player.setProfile(active);
        targets.gameplaySession.cameraRig.setConfig(active.camera);
        targets.gameplaySession.enemySystem.setArchetypes(active.enemyArchetypes);
      }
    }
  });
}

export interface DeferredScreenshotCapturer {
  captureNextFrame: () => Promise<string | null>;
  flush: (canvas: HTMLCanvasElement) => void;
  dispose: () => void;
}

export function createDeferredScreenshotCapturer(): DeferredScreenshotCapturer {
  const waiters: Array<(dataUrl: string | null) => void> = [];
  let disposed = false;

  return {
    captureNextFrame: () => {
      if (disposed) return Promise.resolve(null);
      return new Promise<string | null>((resolve) => {
        waiters.push(resolve);
      });
    },
    flush: (canvas) => {
      if (waiters.length === 0) return;
      let dataUrl: string | null = null;
      try {
        dataUrl = canvas.toDataURL('image/png');
      } catch {
        dataUrl = null;
      }
      const pending = waiters.splice(0, waiters.length);
      for (const resolve of pending) resolve(dataUrl);
    },
    dispose: () => {
      disposed = true;
      const pending = waiters.splice(0, waiters.length);
      for (const resolve of pending) resolve(null);
    },
  };
}

export interface DebugSnapshotInputs {
  fps: number;
  frameMs: number;
  qualityTier: QualityTier;
  terrainReady: boolean;
  terrainBuildTimeMs: number | null;
  activePatches: number;
  coverageHoles: number;
  maxNeighborDelta: number;
  normalizedTime: number;
  activeAnchor: string | null;
  sunElevationDeg: number;
  horizonVisibility: number;
  cloudPreset: string;
  cloudCoverage: number;
  cloudsReady: boolean;
  grass: GrassSystemDiagnostics;
  forest: ForestSystemDiagnostics;
  sparse: SparseFoliageDiagnostics;
  gameplay: GameplayDiagnosticsSnapshot;
  waterDiag?: WaterSystemDiagnostics | undefined;
  renderProfile?: RenderProfileSnapshot | undefined;
  deviceLost?: WebGPUDeviceLossReport | null | undefined;
  editorOpen: boolean;
  playMode: boolean;
}

export function buildLiveDebugSnapshot(inp: DebugSnapshotInputs): LiveDebugSnapshot {
  const waterDiag = inp.waterDiag;
  return {
    fps: Number(inp.fps.toFixed(1)),
    frameMs: Number(inp.frameMs.toFixed(2)),
    quality: inp.qualityTier,
    tod: {
      normalizedTime: inp.normalizedTime,
      activeAnchor: inp.activeAnchor,
      sunElevationDeg: inp.sunElevationDeg,
      horizonVisibility: inp.horizonVisibility,
    },
    clouds: {
      preset: inp.cloudPreset,
      coverage: inp.cloudCoverage,
      ready: inp.cloudsReady,
    },
    cdlod: {
      terrainReady: inp.terrainReady,
      activePatches: inp.activePatches,
      coverageHoles: inp.coverageHoles,
      maxNeighborDelta: inp.maxNeighborDelta,
      buildTimeMs: inp.terrainBuildTimeMs,
    },
    grass: { ...inp.grass },
    trees: { ...inp.forest },
    sparse: { ...inp.sparse },
    player: { ...inp.gameplay.player, position: inp.gameplay.playerPosition },
    enemies: inp.gameplay.enemies.map((e) => ({ ...e })),
    encounter: {
      phase: inp.gameplay.encounterPhase,
      physicsReady: inp.gameplay.physicsReady,
      activeTreeColliders: inp.gameplay.activeTreeColliders,
      activeProjectiles: inp.gameplay.activeProjectiles,
    },
    water: {
      oceanEnabled: waterDiag?.oceanEnabled ?? false,
      seaLevelM: waterDiag?.seaLevelM ?? -28.0,
      waterBodyCount: waterDiag?.waterBodyCount ?? 0,
      activeWaterPatches: waterDiag?.activeWaterPatches ?? 0,
      playerSubmergedDepthM: inp.gameplay.playerSubmergedDepthM,
      playerWaterFlowSpeedMps: inp.gameplay.playerWaterFlowSpeedMps,
      playerWaterMode: inp.gameplay.playerWaterMode,
      activeRippleImpulses: waterDiag?.activeRippleImpulses ?? 0,
    },
    renderProfile: inp.renderProfile,
    deviceLost: inp.deviceLost ?? null,
    editorMode: {
      editorOpen: inp.editorOpen,
      playMode: inp.playMode,
    },
  };
}
