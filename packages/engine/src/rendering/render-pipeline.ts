import type { AerialPerspectiveNode } from '@takram/three-atmosphere/webgpu';
import {
  AgXToneMapping,
  BufferGeometry,
  HalfFloatType,
  InstancedBufferGeometry,
  Line,
  Mesh,
  Points,
  RenderPipeline,
  SRGBColorSpace,
  Vector2,
  WebGPURenderer,
  type Camera,
  type Node,
  type Object3D,
  type Scene,
} from 'three/webgpu';
import { metalness, mrt, normalView, output, pass, roughness, vec2, velocity } from 'three/tsl';
import type PassNode from 'three/src/nodes/display/PassNode.js';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import type { AtmosphereSystem } from './atmosphere/atmosphere-system';
import { summarizeAdapterInfo, type GpuAdapterSummary } from './gpu-diagnostics';
import type { ResolvedQualityPolicy } from './quality';
import {
  RENDER_STAGES,
  RenderStageProfiler,
  registerRenderStageOwner,
} from './render-stage-profiler';

const REFERENCE_DAY_EV100 = 13.5;
const MIN_EXPOSURE_SCALE = 0.15;
const MAX_EXPOSURE_SCALE = 2.8;
const MIN_REQUIRED_STORAGE_BUFFERS_PER_STAGE = 4;
const MIN_REQUIRED_COMPUTE_WORKGROUPS_PER_DIMENSION = 1024;
const DEFAULT_SAMPLED_TEXTURES_PER_SHADER_STAGE = 16;
const TARGET_SAMPLED_TEXTURES_PER_SHADER_STAGE = 32;

export function computeExposureFromEv100(exposureEv100: number): number {
  if (!Number.isFinite(exposureEv100)) return 1.0;
  return Math.min(
    MAX_EXPOSURE_SCALE,
    Math.max(MIN_EXPOSURE_SCALE, Math.pow(2, REFERENCE_DAY_EV100 - exposureEv100)),
  );
}

export type WebGPUCapabilityErrorCode =
  | 'NAVIGATOR_GPU_MISSING'
  | 'ADAPTER_UNAVAILABLE'
  | 'COMPUTE_UNSUPPORTED'
  | 'WEBGL_FALLBACK_ACTIVE';

export class WebGPUCapabilityError extends Error {
  readonly code: WebGPUCapabilityErrorCode;
  readonly details: string;

  constructor(code: WebGPUCapabilityErrorCode, message: string, details: string) {
    super(message);
    this.name = 'WebGPUCapabilityError';
    this.code = code;
    this.details = details;
  }
}

export interface WebGPUCapabilityReport {
  adapterInfo: string;
  adapter: GpuAdapterSummary;
  maxStorageBuffersPerShaderStage: number;
  maxComputeWorkgroupsPerDimension: number;
  maxSampledTexturesPerShaderStage: number;
}

export interface WebGPUDeviceLossReport {
  readonly api: string;
  readonly reason: string | null;
  readonly message: string;
  readonly isSystemGpuResetVictim: boolean;
  readonly occurredAtMs: number;
}

interface RawRendererDeviceLostInfo {
  readonly api?: string | undefined;
  readonly message?: string | undefined;
  readonly reason?: string | null | undefined;
}

interface RawBackendDeviceInfo {
  readonly vendor?: string | undefined;
  readonly architecture?: string | undefined;
  readonly description?: string | undefined;
  readonly device?: string | undefined;
  readonly isFallbackAdapter?: boolean | undefined;
}

const TARGET_QUEUE_RESOLVE_HIGH_WATER_MS = 42.0;
const TARGET_QUEUE_RESOLVE_LOW_WATER_MS = 34.5;
const BALANCED_EMERGENCY_RESOLVE_MS = 54.0;
const MAX_IGNORE_HITCH_RESOLVE_MS = 120.0;
const MIN_HIGH_TIER_FRAME_INTERVAL_MS = 9.8;
const MIN_BALANCED_FRAME_INTERVAL_MS = 8.8;
const MAX_PACED_FRAME_INTERVAL_MS = 14.2;
const EXTERNAL_VSYNC_GAP_THRESHOLD_MS = 3.5;
const MIN_SUSTAINED_UNCAPPED_FRAMES = 4;
const scratchDrawingBufferSize = new Vector2();

export function isSceneObjectReadyForPipelinePrewarm(node: Object3D): boolean {
  const isGeometryPrimitive =
    node instanceof Mesh || node instanceof Line || node instanceof Points;
  if (!isGeometryPrimitive) {
    return true;
  }
  const candidateGeometry: unknown = (node as { geometry?: unknown }).geometry;
  if (!(candidateGeometry instanceof BufferGeometry)) {
    return false;
  }
  const attributeRecord = candidateGeometry.attributes as Record<
    string,
    { readonly count?: number } | undefined
  >;
  const positionAttr = attributeRecord['position'];
  if (!positionAttr || (positionAttr.count ?? 0) <= 0) {
    return false;
  }
  const indexAttr = candidateGeometry.getIndex();
  if (indexAttr !== null && indexAttr.count <= 0) {
    return false;
  }
  if (candidateGeometry.drawRange.count <= 0) {
    return false;
  }
  const candidateMaterial = (node as { material?: unknown }).material;
  const requiresVertexColors = Array.isArray(candidateMaterial)
    ? candidateMaterial.some((mat) =>
        Boolean((mat as { vertexColors?: boolean } | null)?.vertexColors),
      )
    : Boolean((candidateMaterial as { vertexColors?: boolean } | null)?.vertexColors);
  if (requiresVertexColors) {
    const colorAttr = attributeRecord['color'];
    if (!colorAttr || (colorAttr.count ?? 0) <= 0) {
      return false;
    }
  }
  return true;
}

function logUncapturedWebGpuError(event: unknown): void {
  const message =
    (event as { readonly error?: { readonly message?: string } } | null)?.error?.message ??
    String(event);
  console.error('[WebGPU UncapturedError]', message);
}

export async function assertWebGPUComputeSupport(): Promise<WebGPUCapabilityReport> {
  const gpu = typeof navigator !== 'undefined' ? navigator.gpu : undefined;
  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    throw new WebGPUCapabilityError(
      'NAVIGATOR_GPU_MISSING',
      'WebGPU with Compute/StorageBuffer support is required — navigator.gpu is unavailable.',
      'Check browser WebGPU support or launch Chromium with --enable-unsafe-webgpu.',
    );
  }

  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) {
    throw new WebGPUCapabilityError(
      'ADAPTER_UNAVAILABLE',
      'WebGPU with Compute/StorageBuffer support is required — no GPU adapter was returned.',
      'Verify GPU drivers, OS graphics backend (Metal/Vulkan/D3D12), and browser WebGPU flags.',
    );
  }

  const limits = adapter.limits;
  if (
    limits.maxStorageBuffersPerShaderStage < MIN_REQUIRED_STORAGE_BUFFERS_PER_STAGE ||
    limits.maxComputeWorkgroupsPerDimension < MIN_REQUIRED_COMPUTE_WORKGROUPS_PER_DIMENSION
  ) {
    throw new WebGPUCapabilityError(
      'COMPUTE_UNSUPPORTED',
      'WebGPU adapter does not meet minimum Compute/StorageBuffer limits.',
      `maxStorageBuffersPerShaderStage=${limits.maxStorageBuffersPerShaderStage}, maxComputeWorkgroupsPerDimension=${limits.maxComputeWorkgroupsPerDimension}`,
    );
  }

  const adapterIdentity = adapter.info;
  const adapterIsFallback =
    ('isFallbackAdapter' in adapter && Boolean(adapter.isFallbackAdapter)) ||
    Boolean(adapterIdentity?.isFallbackAdapter);
  const adapterInfo =
    [adapterIdentity?.vendor, adapterIdentity?.architecture, adapterIdentity?.description]
      .filter(Boolean)
      .join(' ') || 'WebGPU Adapter';

  const maxSampledTexturesPerShaderStage =
    typeof limits.maxSampledTexturesPerShaderStage === 'number'
      ? limits.maxSampledTexturesPerShaderStage
      : DEFAULT_SAMPLED_TEXTURES_PER_SHADER_STAGE;

  return {
    adapterInfo,
    adapter: summarizeAdapterInfo(adapterIdentity, adapterIsFallback),
    maxStorageBuffersPerShaderStage: limits.maxStorageBuffersPerShaderStage,
    maxComputeWorkgroupsPerDimension: limits.maxComputeWorkgroupsPerDimension,
    maxSampledTexturesPerShaderStage,
  };
}

export interface PipelineMrtNodes {
  scenePass: PassNode;
  colorNode: TextureNode;
  depthNode: TextureNode;
  normalNode: TextureNode;
  metalRoughnessNode: TextureNode;
  velocityNode: TextureNode;
}

export interface PipelineAttachmentContext {
  renderer: WebGPURenderer;
  renderPipeline: RenderPipeline;
  scene: Scene;
  camera: Camera;
  mrt: PipelineMrtNodes;
  quality: ResolvedQualityPolicy;
  atmosphere: AtmosphereSystem | null;
}

export type PostStageHook = (
  colorNode: Node<'vec4'>,
  ctx: PipelineAttachmentContext,
) => Node<'vec4'>;

export interface WaterCompositeResult {
  colorNode: Node<'vec4'>;
  depthNode?: TextureNode | undefined;
  velocityNode?: TextureNode | undefined;
}

export type WaterCompositeHook = (
  colorNode: Node<'vec4'>,
  ctx: PipelineAttachmentContext,
) => Node<'vec4'> | WaterCompositeResult;

export interface PipelinePostHooks {
  giSsrHook?: PostStageHook | null | undefined;
  cloudCompositeHook?: PostStageHook | null | undefined;
  waterCompositeHook?: WaterCompositeHook | null | undefined;
  postAaBloomHook?: PostStageHook | null | undefined;
}

export type PostGraphBuilder = (ctx: PipelineAttachmentContext) => Node;

export interface PipelineAtmosphereHook {
  update?: ((dt: number, elapsed: number) => void) | undefined;
  applyToPass?: ((mrtNodes: PipelineMrtNodes) => void) | undefined;
}

export class WebGPURenderPipeline {
  readonly renderer: WebGPURenderer;
  readonly renderPipeline: RenderPipeline;
  readonly scenePass: PassNode;
  readonly mrtNodes: PipelineMrtNodes;
  readonly capabilityReport: WebGPUCapabilityReport;
  readonly profiler: RenderStageProfiler;

  private readonly scene: Scene;
  private readonly camera: Camera;
  private qualityPolicy: ResolvedQualityPolicy;
  private atmosphereSystem: AtmosphereSystem | null = null;
  private aerialPerspectiveNode: AerialPerspectiveNode | null = null;
  private postHooks: PipelinePostHooks = {};
  private postGraphBuilder: PostGraphBuilder | null = null;
  private atmosphereHook: PipelineAtmosphereHook | null = null;
  private detachDeviceDiagnostics: (() => void) | null = null;
  private targetFrameIntervalMs = 0;
  private lastFrameReturnedAtMs = 0;
  private smoothedExternalRafGapMs = 0.5;
  private consecutiveUncappedFrames = 0;
  private consecutiveHighBacklogSamples = 0;
  private lastCpuFrameMs = 8.0;
  private pendingPipelinePrewarm = false;
  private prewarmInFlight = false;
  private deviceLossReport: WebGPUDeviceLossReport | null = null;
  private readonly deviceLostListeners = new Set<(report: WebGPUDeviceLossReport) => void>();
  private disposed = false;

  private constructor(
    renderer: WebGPURenderer,
    scene: Scene,
    camera: Camera,
    qualityPolicy: ResolvedQualityPolicy,
    capabilityReport: WebGPUCapabilityReport,
    detachDeviceDiagnostics: (() => void) | null = null,
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.qualityPolicy = qualityPolicy;
    this.capabilityReport = capabilityReport;
    this.detachDeviceDiagnostics = detachDeviceDiagnostics;

    this.scenePass = pass(scene, camera);
    registerRenderStageOwner(this.scenePass, RENDER_STAGES.sceneMrt);
    this.profiler = new RenderStageProfiler();
    this.profiler.attach(renderer);
    this.profiler.setGpuResolveLatencyObserver((resolveWallMs) => {
      this.handleGpuResolveLatencySample(resolveWallMs);
    });
    this.installDeviceLostObserver();
    this.scenePass.setMRT(
      mrt({
        output,
        normal: normalView,
        metalRoughness: vec2(metalness, roughness),
        velocity,
      }),
    );

    const viewSpaceNormalTexture = this.scenePass.getTexture('normal');
    viewSpaceNormalTexture.type = HalfFloatType;
    const motionVelocityTexture = this.scenePass.getTexture('velocity');
    motionVelocityTexture.type = HalfFloatType;

    this.mrtNodes = {
      scenePass: this.scenePass,
      colorNode: this.scenePass.getTextureNode('output'),
      depthNode: this.scenePass.getTextureNode('depth'),
      normalNode: this.scenePass.getTextureNode('normal'),
      metalRoughnessNode: this.scenePass.getTextureNode('metalRoughness'),
      velocityNode: this.scenePass.getTextureNode('velocity'),
    };
    const sceneDepthTexture = this.scenePass.renderTarget.depthTexture;
    if (sceneDepthTexture) {
      (sceneDepthTexture as typeof sceneDepthTexture & { renderTarget?: unknown }).renderTarget =
        this.scenePass.renderTarget;
    }

    this.renderPipeline = new RenderPipeline(this.renderer);
    this.seedGpuCadenceForPolicy(qualityPolicy);
    this.rebuildOutputNode();
  }

  static async create(options: {
    canvas: HTMLCanvasElement;
    scene: Scene;
    camera: Camera;
    quality: ResolvedQualityPolicy;
    width: number;
    height: number;
    pixelRatio?: number | undefined;
  }): Promise<WebGPURenderPipeline> {
    const capabilityReport = await assertWebGPUComputeSupport();

    const requestedSampledTextures = Math.min(
      TARGET_SAMPLED_TEXTURES_PER_SHADER_STAGE,
      capabilityReport.maxSampledTexturesPerShaderStage,
    );
    const requiredLimits =
      requestedSampledTextures > DEFAULT_SAMPLED_TEXTURES_PER_SHADER_STAGE
        ? { maxSampledTexturesPerShaderStage: requestedSampledTextures }
        : undefined;

    const renderer = new WebGPURenderer({
      canvas: options.canvas,
      antialias: false,
      powerPreference: 'high-performance',
      trackTimestamp: true,
      ...(requiredLimits ? { requiredLimits } : {}),
    });

    await renderer.init();

    const backendFlags = renderer.backend as { isWebGLBackend?: boolean };
    if (backendFlags.isWebGLBackend) {
      void renderer.dispose();
      throw new WebGPUCapabilityError(
        'WEBGL_FALLBACK_ACTIVE',
        'WebGPU with Compute/StorageBuffer support is required — WebGL fallback cannot run compute passes.',
        'Browser initialized WebGLBackend instead of WebGPUBackend.',
      );
    }

    const activeBackendDevice = (
      renderer.backend as {
        device?: {
          adapterInfo?: RawBackendDeviceInfo;
          addEventListener?: (type: string, cb: (ev: unknown) => void) => void;
          removeEventListener?: (type: string, cb: (ev: unknown) => void) => void;
        };
      }
    ).device;
    const activeDeviceInfo = activeBackendDevice?.adapterInfo;
    if (
      activeDeviceInfo &&
      (activeDeviceInfo.vendor || activeDeviceInfo.architecture || activeDeviceInfo.description)
    ) {
      capabilityReport.adapter = summarizeAdapterInfo(
        activeDeviceInfo,
        capabilityReport.adapter.isFallbackAdapter,
      );
    }

    let detachDeviceDiagnostics: (() => void) | null = null;
    if (typeof activeBackendDevice?.addEventListener === 'function') {
      activeBackendDevice.addEventListener('uncapturederror', logUncapturedWebGpuError);
      detachDeviceDiagnostics = () => {
        activeBackendDevice.removeEventListener?.('uncapturederror', logUncapturedWebGpuError);
      };
    }

    renderer.toneMapping = AgXToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    const maxPixelRatio = options.quality.post.maxPixelRatio;
    const targetPixelRatio =
      options.pixelRatio ?? Math.min(window.devicePixelRatio || 1, maxPixelRatio);
    renderer.setPixelRatio(targetPixelRatio);
    renderer.setSize(options.width, options.height, false);

    return new WebGPURenderPipeline(
      renderer,
      options.scene,
      options.camera,
      options.quality,
      capabilityReport,
      detachDeviceDiagnostics,
    );
  }

  setAtmosphereSystem(atmosphere: AtmosphereSystem | null): void {
    this.atmosphereSystem = atmosphere;
    this.rebuildOutputNode();
  }

  setPostHooks(hooks: PipelinePostHooks): void {
    this.postHooks = { ...this.postHooks, ...hooks };
    this.rebuildOutputNode();
  }

  setAtmosphereHook(hook: PipelineAtmosphereHook | null): void {
    this.atmosphereHook = hook;
    if (hook?.applyToPass) {
      hook.applyToPass(this.mrtNodes);
    }
    this.rebuildOutputNode();
  }

  setPostGraphBuilder(builder: PostGraphBuilder | null): void {
    this.postGraphBuilder = builder;
    this.rebuildOutputNode();
  }

  setQualityPolicy(policy: ResolvedQualityPolicy): void {
    this.qualityPolicy = policy;
    if (typeof window !== 'undefined') {
      const nextPixelRatio = Math.min(window.devicePixelRatio || 1, policy.post.maxPixelRatio);
      if (this.renderer.getPixelRatio() !== nextPixelRatio) {
        this.renderer.setPixelRatio(nextPixelRatio);
        this.syncScenePassDepthSize();
      }
    }
    this.atmosphereSystem?.setQualityPolicy(policy);
    this.seedGpuCadenceForPolicy(policy);
    this.rebuildOutputNode();
    this.requestScenePipelinePrewarm();
  }

  requestScenePipelinePrewarm(): void {
    if (this.disposed || this.isDeviceLost()) return;
    this.pendingPipelinePrewarm = true;
  }

  isDeviceLost(): boolean {
    if (this.deviceLossReport !== null) {
      return true;
    }
    return Boolean((this.renderer as { readonly _isDeviceLost?: boolean })._isDeviceLost);
  }

  getDeviceLossReport(): WebGPUDeviceLossReport | null {
    return this.deviceLossReport;
  }

  onDeviceLost(listener: (report: WebGPUDeviceLossReport) => void): () => void {
    this.deviceLostListeners.add(listener);
    if (this.deviceLossReport !== null) {
      listener(this.deviceLossReport);
    }
    return () => {
      this.deviceLostListeners.delete(listener);
    };
  }

  private installDeviceLostObserver(): void {
    const mutableRenderer = this.renderer as WebGPURenderer & {
      _isDeviceLost?: boolean;
      onDeviceLost?: (info: RawRendererDeviceLostInfo) => void;
    };
    mutableRenderer.onDeviceLost = (info: RawRendererDeviceLostInfo) => {
      mutableRenderer._isDeviceLost = true;
      if (this.disposed || this.deviceLossReport !== null) {
        return;
      }
      const message = info.message ?? 'Unknown WebGPU device loss';
      const reason = info.reason ?? null;
      const report: WebGPUDeviceLossReport = {
        api: info.api ?? 'WebGPU',
        reason,
        message,
        isSystemGpuResetVictim:
          message.includes('InnocentVictim') || message.includes('victim of GPU error/recovery'),
        occurredAtMs: Math.round(performance.now()),
      };
      this.deviceLossReport = report;
      this.pendingPipelinePrewarm = false;
      this.profiler.notifyDeviceLost();
      console.error(
        `[WebGPURenderPipeline] ${report.api} Device Lost (${report.reason ?? 'unknown'}): ${report.message}`,
      );
      for (const listener of this.deviceLostListeners) {
        listener(report);
      }
    };
  }

  async prewarmScenePipelinesAsync(): Promise<void> {
    if (
      this.disposed ||
      this.isDeviceLost() ||
      this.prewarmInFlight ||
      !this.scenePass.renderTarget
    ) {
      return;
    }
    this.prewarmInFlight = true;

    const queuePassCompile = async (
      target: NonNullable<PassNode['renderTarget']>,
      mrtNode: ReturnType<PassNode['getMRT']>,
      passCamera: Camera,
    ): Promise<void> => {
      const hiddenNodes: Object3D[] = [];
      const placeholderMeshesToRestore: Object3D[] = [];
      const frustumCulledNodes: Object3D[] = [];
      const zeroCountInstancedMeshes: Array<{ count: number }> = [];
      const zeroInstanceGeometries: InstancedBufferGeometry[] = [];

      this.scene.traverse((node) => {
        const isGeometryPrimitive =
          node instanceof Mesh || node instanceof Line || node instanceof Points;
        const isReadyForPrewarm = isSceneObjectReadyForPipelinePrewarm(node);
        if (isGeometryPrimitive && !isReadyForPrewarm) {
          if (node.visible) {
            placeholderMeshesToRestore.push(node);
            node.visible = false;
          }
          return;
        }
        if (!node.visible) {
          hiddenNodes.push(node);
          node.visible = true;
        }
        if (isGeometryPrimitive && node.frustumCulled) {
          frustumCulledNodes.push(node);
          node.frustumCulled = false;
        }
        const candidateGeometry: unknown = isGeometryPrimitive
          ? (node as { geometry?: unknown }).geometry
          : null;
        const maybeInstanced = node as Object3D & { isInstancedMesh?: boolean; count?: number };
        if (
          isGeometryPrimitive &&
          maybeInstanced.isInstancedMesh === true &&
          maybeInstanced.count === 0
        ) {
          const instancedTarget = maybeInstanced as Object3D & { count: number };
          zeroCountInstancedMeshes.push(instancedTarget);
          instancedTarget.count = 1;
        } else if (
          isGeometryPrimitive &&
          candidateGeometry instanceof InstancedBufferGeometry &&
          candidateGeometry.instanceCount === 0
        ) {
          zeroInstanceGeometries.push(candidateGeometry);
          candidateGeometry.instanceCount = 1;
        }
      });

      const prevTarget = this.renderer.getRenderTarget();
      const prevMrt = this.renderer.getMRT();
      try {
        this.renderer.setRenderTarget(target);
        this.renderer.setMRT(mrtNode);
        await this.renderer.compileAsync(this.scene, passCamera);
      } finally {
        this.renderer.setMRT(prevMrt);
        this.renderer.setRenderTarget(prevTarget);
        for (const geo of zeroInstanceGeometries) geo.instanceCount = 0;
        for (const mesh of zeroCountInstancedMeshes) mesh.count = 0;
        for (const node of frustumCulledNodes) node.frustumCulled = true;
        for (const node of hiddenNodes) node.visible = false;
        for (const node of placeholderMeshesToRestore) node.visible = true;
      }
    };

    try {
      await queuePassCompile(this.scenePass.renderTarget, this.scenePass.getMRT(), this.camera);
    } catch (compileError: unknown) {
      console.warn('[WebGPURenderPipeline] Background pipeline prewarm skipped:', compileError);
    } finally {
      this.prewarmInFlight = false;
    }
  }

  getQualityPolicy(): ResolvedQualityPolicy {
    return this.qualityPolicy;
  }

  rebuildOutputNode(): void {
    this.renderPipeline.outputColorTransform = true;
    const ctx: PipelineAttachmentContext = {
      renderer: this.renderer,
      renderPipeline: this.renderPipeline,
      scene: this.scene,
      camera: this.camera,
      mrt: this.mrtNodes,
      quality: this.qualityPolicy,
      atmosphere: this.atmosphereSystem,
    };

    if (this.postGraphBuilder) {
      this.aerialPerspectiveNode?.dispose();
      this.aerialPerspectiveNode = null;
      this.renderPipeline.outputNode = this.postGraphBuilder(ctx);
      this.renderPipeline.needsUpdate = true;
      return;
    }

    let colorNode: Node<'vec4'> = this.mrtNodes.colorNode;

    if (this.postHooks.giSsrHook) {
      colorNode = this.postHooks.giSsrHook(colorNode, ctx);
    }

    this.aerialPerspectiveNode?.dispose();
    if (this.atmosphereSystem && this.qualityPolicy.post.aerialPerspective) {
      this.aerialPerspectiveNode = this.atmosphereSystem.createAerialPerspectiveNode(
        colorNode,
        this.mrtNodes.depthNode.r,
        this.mrtNodes.normalNode.xyz,
        { includeSky: false },
      );
      colorNode = this.aerialPerspectiveNode as AerialPerspectiveNode & Node<'vec4'>;
    } else {
      this.aerialPerspectiveNode = null;
    }

    if (this.postHooks.cloudCompositeHook) {
      colorNode = this.postHooks.cloudCompositeHook(colorNode, ctx);
    }

    let postMrt: PipelineMrtNodes = this.mrtNodes;
    if (this.postHooks.waterCompositeHook) {
      const waterOutput = this.postHooks.waterCompositeHook(colorNode, ctx);
      if ('colorNode' in waterOutput) {
        colorNode = waterOutput.colorNode;
        if (waterOutput.depthNode || waterOutput.velocityNode) {
          postMrt = {
            ...this.mrtNodes,
            depthNode: waterOutput.depthNode ?? this.mrtNodes.depthNode,
            velocityNode: waterOutput.velocityNode ?? this.mrtNodes.velocityNode,
          };
        }
      } else {
        colorNode = waterOutput;
      }
    }

    if (this.postHooks.postAaBloomHook) {
      colorNode = this.postHooks.postAaBloomHook(colorNode, {
        ...ctx,
        mrt: postMrt,
      });
    }

    this.renderPipeline.outputNode = colorNode;
    this.renderPipeline.needsUpdate = true;
  }

  resize(width: number, height: number, pixelRatio?: number): void {
    if (this.disposed || this.isDeviceLost()) return;
    const resolvedPixelRatio =
      pixelRatio ??
      (typeof window !== 'undefined'
        ? Math.min(window.devicePixelRatio || 1, this.qualityPolicy.post.maxPixelRatio)
        : undefined);
    if (resolvedPixelRatio !== undefined) {
      this.renderer.setPixelRatio(resolvedPixelRatio);
    }
    this.renderer.setSize(width, height, false);
    this.syncScenePassDepthSize();
    this.seedGpuCadenceForPolicy(this.qualityPolicy);
  }

  private syncScenePassDepthSize(): void {
    this.renderer.getDrawingBufferSize(scratchDrawingBufferSize);
    const targetW = Math.max(1, Math.floor(scratchDrawingBufferSize.x));
    const targetH = Math.max(1, Math.floor(scratchDrawingBufferSize.y));
    this.scenePass.setSize(targetW, targetH);
    const depthTex = this.scenePass.renderTarget.depthTexture;
    if (depthTex?.image) {
      const mutableImage = depthTex.image as { width: number; height: number };
      if (mutableImage.width !== targetW || mutableImage.height !== targetH) {
        mutableImage.width = targetW;
        mutableImage.height = targetH;
        depthTex.needsUpdate = true;
      }
    }
  }

  isPrewarming(): boolean {
    return this.prewarmInFlight;
  }

  render(dt = 0, elapsed = 0): void {
    if (this.disposed || this.isDeviceLost() || this.prewarmInFlight) return;
    this.atmosphereHook?.update?.(dt, elapsed);
    if (this.atmosphereSystem) {
      const celestial = this.atmosphereSystem.getCelestialState();
      this.renderer.toneMappingExposure = computeExposureFromEv100(celestial.exposureEv100);
    }
    if (this.renderer.getRenderTarget() !== null) {
      this.renderer.setRenderTarget(null);
    }
    if (this.renderer.getMRT() !== null) {
      this.renderer.setMRT(null);
    }
    this.renderPipeline.render();
    if (this.pendingPipelinePrewarm && !this.prewarmInFlight && this.scenePass.renderTarget) {
      this.pendingPipelinePrewarm = false;
      void this.prewarmScenePipelinesAsync();
    }
  }

  paceCompletedFrame(frameStartedAtMs: number): void {
    if (this.disposed || this.isDeviceLost()) return;
    const postWorkNowMs = performance.now();
    const frameCpuElapsedMs = Math.max(0, postWorkNowMs - frameStartedAtMs);
    this.lastCpuFrameMs = this.lastCpuFrameMs * 0.8 + frameCpuElapsedMs * 0.2;

    const externalRafGapMs =
      this.lastFrameReturnedAtMs > 0
        ? Math.max(0, frameStartedAtMs - this.lastFrameReturnedAtMs)
        : 0.5;
    if (externalRafGapMs < 40) {
      this.smoothedExternalRafGapMs =
        this.smoothedExternalRafGapMs * 0.75 + externalRafGapMs * 0.25;
    }
    if (externalRafGapMs <= EXTERNAL_VSYNC_GAP_THRESHOLD_MS) {
      this.consecutiveUncappedFrames += 1;
    } else {
      this.consecutiveUncappedFrames = 0;
    }

    if (
      this.targetFrameIntervalMs > 0 &&
      this.consecutiveUncappedFrames >= MIN_SUSTAINED_UNCAPPED_FRAMES &&
      externalRafGapMs <= EXTERNAL_VSYNC_GAP_THRESHOLD_MS &&
      this.smoothedExternalRafGapMs <= EXTERNAL_VSYNC_GAP_THRESHOLD_MS
    ) {
      const targetReturnAtMs =
        frameStartedAtMs +
        this.targetFrameIntervalMs -
        Math.min(1.5, this.smoothedExternalRafGapMs);
      let spinTimestampMs = performance.now();
      while (spinTimestampMs < targetReturnAtMs) {
        spinTimestampMs = performance.now();
      }
    }
    this.lastFrameReturnedAtMs = performance.now();
  }

  private seedGpuCadenceForPolicy(policy: ResolvedQualityPolicy): void {
    this.lastFrameReturnedAtMs = 0;
    this.smoothedExternalRafGapMs = 0.5;
    this.consecutiveUncappedFrames = 0;
    this.consecutiveHighBacklogSamples = 0;
    this.renderer.getDrawingBufferSize(scratchDrawingBufferSize);
    const totalPixels = scratchDrawingBufferSize.x * scratchDrawingBufferSize.y;
    if (policy.tier === 'high') {
      this.targetFrameIntervalMs = totalPixels >= 2_400_000 ? 12.6 : 10.6;
    } else {
      this.targetFrameIntervalMs = 0;
    }
  }

  private handleGpuResolveLatencySample(resolveWallMs: number): void {
    if (this.disposed || this.prewarmInFlight || resolveWallMs > MAX_IGNORE_HITCH_RESOLVE_MS) {
      return;
    }
    const isHighTier = this.qualityPolicy.tier === 'high';
    const highWaterMs = isHighTier
      ? TARGET_QUEUE_RESOLVE_HIGH_WATER_MS
      : BALANCED_EMERGENCY_RESOLVE_MS;
    if (resolveWallMs > highWaterMs) {
      this.consecutiveHighBacklogSamples += 1;
      if (
        !isHighTier &&
        this.targetFrameIntervalMs <= 0 &&
        this.consecutiveHighBacklogSamples < 3
      ) {
        return;
      }
      const backlogDeltaMs = Math.min(1.5, (resolveWallMs - highWaterMs) * 0.1 + 0.3);
      const minIntervalMs = isHighTier
        ? MIN_HIGH_TIER_FRAME_INTERVAL_MS
        : MIN_BALANCED_FRAME_INTERVAL_MS;
      const baseIntervalMs =
        this.targetFrameIntervalMs > 0
          ? this.targetFrameIntervalMs
          : Math.max(minIntervalMs, this.lastCpuFrameMs + 0.8);
      this.targetFrameIntervalMs = Math.min(
        MAX_PACED_FRAME_INTERVAL_MS,
        baseIntervalMs + backlogDeltaMs,
      );
    } else {
      this.consecutiveHighBacklogSamples = 0;
      if (resolveWallMs < TARGET_QUEUE_RESOLVE_LOW_WATER_MS && this.targetFrameIntervalMs > 0) {
        const relaxDeltaMs = Math.min(
          0.5,
          (TARGET_QUEUE_RESOLVE_LOW_WATER_MS - resolveWallMs) * 0.05 + 0.15,
        );
        const nextIntervalMs = this.targetFrameIntervalMs - relaxDeltaMs;
        if (isHighTier) {
          this.targetFrameIntervalMs = Math.max(MIN_HIGH_TIER_FRAME_INTERVAL_MS, nextIntervalMs);
        } else {
          this.targetFrameIntervalMs =
            nextIntervalMs < MIN_BALANCED_FRAME_INTERVAL_MS ? 0 : nextIntervalMs;
        }
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.profiler.setGpuResolveLatencyObserver(null);
    this.deviceLostListeners.clear();
    this.detachDeviceDiagnostics?.();
    this.detachDeviceDiagnostics = null;
    this.aerialPerspectiveNode?.dispose();
    this.aerialPerspectiveNode = null;
    this.renderPipeline.dispose();
    this.scenePass.dispose();
    void this.renderer.dispose();
  }
}
