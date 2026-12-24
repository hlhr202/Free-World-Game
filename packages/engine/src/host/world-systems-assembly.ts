import type { Node, PerspectiveCamera, Scene } from 'three/webgpu';
import type { DocumentStore } from '@free-world/shared';
import type { AssetRegistry } from '../core/asset-registry';
import type { InputManager } from '../core/input';
import { GameplaySession } from '../gameplay/gameplay-session';
import { AtmosphereSystem } from '../rendering/atmosphere/atmosphere-system';
import { DustVortexSystem } from '../rendering/atmosphere/dust-vortex-system';
import { CloudSystem } from '../rendering/clouds/cloud-system';
import { ForestSystem } from '../rendering/foliage/forest-system';
import { GrassSystem } from '../rendering/foliage/grass-compute';
import { SparseFoliageSystem } from '../rendering/foliage/sparse-foliage';
import { PostProcessingSystem } from '../rendering/post-processing';
import type { ResolvedQualityPolicy } from '../rendering/quality';
import type { WebGPURenderPipeline } from '../rendering/render-pipeline';
import { TerrainSystem } from '../rendering/terrain/terrain-system';
import { WaterSystem } from '../rendering/water/water-system';
import { GpuAdvisory } from '../ui/gpu-advisory';
import { mountTouchControls } from '../ui/touch-controls';
import { resolveInitialCatalogProfiles } from './dev-debug-controller';
import type { EngineHostController } from './engine-host';
import type { QualityTier } from '../rendering/quality';

export const MIN_ACTIVE_RAW_DT_SECONDS = 1e-4;
export const MAX_FRAME_DT_SECONDS = 0.1;

export interface FrameSimulationTiming {
  rawDt: number;
  dt: number;
  simDt: number;
  simulationPaused: boolean;
}

export function computeFrameSimulationTiming(params: {
  nowMs: number;
  lastTimeMs: number;
  playMode: boolean;
  timeScale: number;
}): FrameSimulationTiming {
  const rawDt = Math.max(0, (params.nowMs - params.lastTimeMs) / 1000);
  const dt = Math.min(MAX_FRAME_DT_SECONDS, rawDt);
  const safeScale = Number.isFinite(params.timeScale) ? Math.max(0, params.timeScale) : 1;
  const simulationPaused = !params.playMode || safeScale <= 0;
  const effectivePlayDt = rawDt > 0 ? dt : MIN_ACTIVE_RAW_DT_SECONDS;
  const simDt = simulationPaused ? 0 : effectivePlayDt * safeScale;
  return { rawDt, dt, simDt, simulationPaused };
}

export function stepSingleGameplayFrame(params: {
  fixedDt: number;
  simElapsed: number;
  engineHost: EngineHostController;
  gameplaySession: GameplaySession;
  grassSystem: GrassSystem;
  terrainSystem: TerrainSystem;
  pipeline: WebGPURenderPipeline;
  input: InputManager;
  treeCount: number;
  qualityTier: QualityTier;
}): void {
  const vp = params.engineHost.getViewportSize();
  const grassDiag = params.grassSystem.getDiagnostics();
  const rendererInfo = params.pipeline.renderer.info.render;
  params.gameplaySession.update(params.fixedDt, params.simElapsed, params.input, {
    drawCalls: rendererInfo.calls,
    triangles: rendererInfo.triangles,
    activePatches: params.terrainSystem.getActivePatchCount(),
    grassCount: grassDiag.enabled ? grassDiag.candidateThreads : 0,
    treeCount: params.treeCount,
    qualityTier: params.qualityTier,
    skipCameraRig: params.engineHost.isEditCameraActive(),
    viewportWidth: vp.width,
    viewportHeight: vp.height,
    forceSimulationStep: true,
    simulationPaused: false,
    frameDt: params.fixedDt,
  });
}

export interface AssembledWorldSystems {
  terrainRecipe: ReturnType<typeof resolveInitialCatalogProfiles>['terrainRecipe'];
  terrainMaterial: ReturnType<typeof resolveInitialCatalogProfiles>['terrainMaterial'];
  vegetationProfile: ReturnType<typeof resolveInitialCatalogProfiles>['vegetationProfile'];
  atmosphere: AtmosphereSystem;
  dustVortexSystem: DustVortexSystem;
  cloudSystem: CloudSystem;
  terrainSystem: TerrainSystem;
  waterSystem: WaterSystem;
  grassSystem: GrassSystem;
  forestSystem: ForestSystem;
  sparseFoliageSystem: SparseFoliageSystem;
  postProcessing: PostProcessingSystem;
  gameplaySession: GameplaySession;
  gpuAdvisory: GpuAdvisory;
  touchControls: ReturnType<typeof mountTouchControls>;
}

function narrowMrtTextureNode<TChannel extends 'float' | 'vec2'>(mrtNode: Node): Node<TChannel> {
  return mrtNode as Node<TChannel>;
}

export function assembleWorldSystems(params: {
  appEl: HTMLElement;
  canvas: HTMLCanvasElement;
  scene: Scene;
  camera: PerspectiveCamera;
  pipeline: WebGPURenderPipeline;
  assets: AssetRegistry;
  input: InputManager;
  policy: ResolvedQualityPolicy;
  store: DocumentStore;
}): AssembledWorldSystems {
  const { envCatalog, terrainRecipe, terrainMaterial, vegetationProfile } =
    resolveInitialCatalogProfiles(params.store);

  const atmosphere = new AtmosphereSystem({
    renderer: params.pipeline.renderer,
    scene: params.scene,
    camera: params.camera,
    quality: params.policy,
    catalog: envCatalog,
  });
  const cloudSystem = new CloudSystem({ catalog: envCatalog });
  atmosphere.setCloudLightingSummary(cloudSystem.getLightingSummary());

  const terrainSystem = new TerrainSystem({ materialConfig: terrainMaterial });
  const waterSystem = new WaterSystem({
    terrainSystem,
    cloudSystem,
    atmosphereSystem: atmosphere,
    initialSpectrumResolution: params.policy.water.spectrumResolution || 128,
  });
  waterSystem.applyRecipe(terrainRecipe);
  waterSystem.applyWind(vegetationProfile.wind);
  const grassSystem = new GrassSystem();
  grassSystem.applyVegetationProfile(vegetationProfile);
  const forestSystem = new ForestSystem();
  const sparseFoliageSystem = new SparseFoliageSystem();
  sparseFoliageSystem.applyVegetationProfile(vegetationProfile);
  const dustVortexSystem = new DustVortexSystem({
    lightShadowSampler: (worldPos) =>
      cloudSystem.sampleCloudShadow(worldPos).mul(terrainSystem.sampleFarShadow(worldPos)),
  });
  dustVortexSystem.applyWind(vegetationProfile.wind);
  const postProcessing = new PostProcessingSystem();
  postProcessing.setCloudColorNode(cloudSystem.raymarcher.outputColorTexNode);
  postProcessing.setPostOverlayFactory((depthNode, activeCamera) =>
    dustVortexSystem.createPostOverlayNode(depthNode, activeCamera),
  );

  const gameplaySession = new GameplaySession({
    container: params.appEl,
    canvas: params.canvas,
    scene: params.scene,
    camera: params.camera,
    store: params.store,
    assets: params.assets,
  });
  grassSystem.setContactProvider(gameplaySession.player);
  const gpuAdvisory = new GpuAdvisory(params.appEl, params.pipeline, gameplaySession.debugGizmos);
  const touchControls = mountTouchControls(params.appEl, params.input, gameplaySession.hud);

  params.scene.add(
    terrainSystem.group,
    grassSystem.group,
    forestSystem.group,
    sparseFoliageSystem.group,
  );

  atmosphere.setCloudShadowNode((worldPos) =>
    cloudSystem.sampleCloudShadow(worldPos).mul(terrainSystem.sampleFarShadow(worldPos)),
  );

  params.pipeline.setAtmosphereSystem(atmosphere);
  params.pipeline.setPostHooks({
    giSsrHook: postProcessing.giSsrHook,
    cloudCompositeHook: (colorNode, ctx) =>
      cloudSystem.createCloudCompositeNode(
        colorNode,
        narrowMrtTextureNode<'float'>(ctx.mrt.depthNode),
      ),
    waterCompositeHook: waterSystem.createCompositeHook(),
    postAaBloomHook: postProcessing.postAaBloomHook,
  });

  return {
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
  };
}
