export { bootstrap, type BootstrapOptions } from './bootstrap';
export { AssetRegistry } from './core/asset-registry';
export type {
  EditorHandle,
  EditorMode,
  EditorMountContext,
  M2RuntimeSnapshot,
  SceneRuntimeSnapshot,
} from './core/editor-host';
export { InputManager } from './core/input';
export {
  createLiveDebugBridge,
  type DebugCommandHandler,
  type DebugCommandType,
  type LiveDebugBridge,
  type LiveDebugHooks,
  type LiveDebugSnapshot,
  type LiveDebugWaterSnapshot,
  type QueuedDebugCommand,
  type ScreenshotUploadResult,
  type SetCloudProfilePayload,
  type SetTimeOfDayPayload,
  type StandardDebugCommandType,
} from './core/live-debug-bridge';
export {
  buildLiveDebugSnapshot,
  createDeferredScreenshotCapturer,
  hydrateAuthoredDomains,
  renderWebGPUFailureOverlay,
  subscribeRuntimeSync,
  type RuntimeSyncTargets,
} from './core/runtime-sync';
export {
  createTerrainHotRebuildController,
  type TerrainBuildState,
  type TerrainBuildStatus,
  type TerrainHotRebuildController,
  type TerrainHotRebuildOptions,
} from './core/terrain-hot-rebuild';
export {
  GameplaySession,
  type GameplayDiagnosticsSnapshot,
  type PlayerWaterDiagnostics,
  type WaterQueryFieldData,
} from './gameplay/gameplay-session';
export type { PlayerWaterMode } from './gameplay/player/locomotion-fsm';
export {
  WaterQueryService,
  createWaterSampleResult,
  type WaterSampleResult,
} from './gameplay/water/water-query';
export {
  WorldPropsSystem,
  type StaticColliderDesc,
  type WorldPropsPhysicsBridge,
  type WorldPropsSystemOptions,
} from './gameplay/world-props';
export {
  createEngineHost,
  type CameraPose,
  type CloudNoiseBuildState,
  type CloudNoiseBuildStatus,
  type CreateEngineHostOptions,
  type EditorCameraPose,
  type EngineHost,
  type EngineHostController,
} from './host/engine-host';
export { AtmosphereSystem } from './rendering/atmosphere/atmosphere-system';
export { CloudSystem } from './rendering/clouds/cloud-system';
export { ForestSystem, type ForestSystemDiagnostics } from './rendering/foliage/forest-system';
export { GrassSystem, type GrassSystemDiagnostics } from './rendering/foliage/grass-compute';
export {
  SparseFoliageSystem,
  type SparseFoliageDiagnostics,
} from './rendering/foliage/sparse-foliage';
export {
  applyQualityOverrides,
  cycleQualityTier,
  parseQualityOverrides,
  QUALITY_TIERS,
  resolveQualityPolicy,
  type QualityTier,
  type ResolvedQualityPolicy,
} from './rendering/quality';
export {
  RENDER_STAGES,
  RenderStageProfiler,
  registerRenderStageDescriptor,
  registerRenderStageOwner,
  resolveTaggedRenderStage,
  tagRenderStageResource,
  type RenderProfileSnapshot,
  type RenderStageCategory,
  type RenderStageDescriptor,
  type RenderStageTimingEntry,
} from './rendering/render-stage-profiler';
export { TerrainSystem } from './rendering/terrain/terrain-system';
export {
  WaterSystem,
  type WaterRippleImpulse,
  type WaterSystemDiagnostics,
  type WaterSystemOptions,
  type WaterTerrainWorkerInput,
} from './rendering/water/water-system';
export {
  detectRiverConfluenceTarget,
  traceSpringRiverValley,
  type ConfluenceTarget,
  type HydrologyFieldResult,
  type TraceSpringRiverOptions,
} from './workers/terrain-hydrology';
