import type { DocumentStore } from '@free-world/shared';
import type { PerspectiveCamera, Scene } from 'three/webgpu';
import type { GameplayDiagnosticsSnapshot, GameplaySession } from '../gameplay/gameplay-session';
import type { EngineHost } from '../host/engine-host';
import type { AtmosphereSystem } from '../rendering/atmosphere/atmosphere-system';
import type { CloudSystem } from '../rendering/clouds/cloud-system';
import type { ForestSystem, ForestSystemDiagnostics } from '../rendering/foliage/forest-system';
import type { GrassSystem, GrassSystemDiagnostics } from '../rendering/foliage/grass-compute';
import type {
  SparseFoliageDiagnostics,
  SparseFoliageSystem,
} from '../rendering/foliage/sparse-foliage';
import type { QualityTier } from '../rendering/quality';
import type { WebGPUDeviceLossReport } from '../rendering/render-pipeline';
import type { RenderProfileSnapshot } from '../rendering/render-stage-profiler';
import type { TerrainSystem } from '../rendering/terrain/terrain-system';
import type { WaterSystem } from '../rendering/water/water-system';
import type { LiveDebugWaterSnapshot } from './live-debug-bridge';

export interface M2RuntimeSnapshot {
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

export interface SceneRuntimeSnapshot extends M2RuntimeSnapshot {
  cloudPreset: string;
  cloudCoverage: number;
  cloudsReady: boolean;
  grass: GrassSystemDiagnostics;
  forest: ForestSystemDiagnostics;
  sparse: SparseFoliageDiagnostics;
  gameplay: GameplayDiagnosticsSnapshot;
  water?: LiveDebugWaterSnapshot | undefined;
  renderProfile?: RenderProfileSnapshot | undefined;
  deviceLost?: WebGPUDeviceLossReport | null | undefined;
}

declare global {
  interface Window {
    __M2_STATE__?: M2RuntimeSnapshot;
    __SCENE_STATE__?: SceneRuntimeSnapshot;
    __DEBUG_CTRL__?: Record<string, unknown>;
  }
}

export type EditorMode = 'edit' | 'play';

export interface EditorMountContext {
  store: DocumentStore;
  engineHost: EngineHost;
  container?: HTMLElement | undefined;
  canvas?: HTMLCanvasElement | undefined;
  scene?: Scene | undefined;
  camera?: PerspectiveCamera | undefined;
  gameplaySession?: GameplaySession | undefined;
  atmosphere?: AtmosphereSystem | undefined;
  cloudSystem?: CloudSystem | undefined;
  terrainSystem?: TerrainSystem | undefined;
  waterSystem?: WaterSystem | undefined;
  grassSystem?: GrassSystem | undefined;
  forestSystem?: ForestSystem | undefined;
  sparseFoliageSystem?: SparseFoliageSystem | undefined;
  qualityTier?: QualityTier | undefined;
  onQualityTierChange?: ((tier: QualityTier) => void) | undefined;
  onRequestClose?: (() => void) | undefined;
}

export interface EditorHandle {
  destroy: () => void;
  unmount: () => void;
  setMode: (mode: EditorMode) => void;
  getMode: () => EditorMode;
  isOpen: () => boolean;
  toggle: () => void;
}
