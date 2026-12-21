import type { AerialPerspectiveNode } from '@takram/three-atmosphere/webgpu';
import {
  AgXToneMapping,
  HalfFloatType,
  RenderPipeline,
  SRGBColorSpace,
  WebGPURenderer,
  type Camera,
  type Node,
  type Scene,
} from 'three/webgpu';
import { metalness, mrt, normalView, output, pass, roughness, vec2, velocity } from 'three/tsl';
import type PassNode from 'three/src/nodes/display/PassNode.js';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import type { AtmosphereSystem } from './atmosphere/atmosphere-system';
import { summarizeAdapterInfo, type GpuAdapterSummary } from './gpu-diagnostics';
import type { ResolvedQualityPolicy } from './quality';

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

interface RawBackendDeviceInfo {
  readonly vendor?: string | undefined;
  readonly architecture?: string | undefined;
  readonly description?: string | undefined;
  readonly device?: string | undefined;
  readonly isFallbackAdapter?: boolean | undefined;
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

  private readonly scene: Scene;
  private readonly camera: Camera;
  private qualityPolicy: ResolvedQualityPolicy;
  private atmosphereSystem: AtmosphereSystem | null = null;
  private aerialPerspectiveNode: AerialPerspectiveNode | null = null;
  private postHooks: PipelinePostHooks = {};
  private postGraphBuilder: PostGraphBuilder | null = null;
  private atmosphereHook: PipelineAtmosphereHook | null = null;
  private detachDeviceDiagnostics: (() => void) | null = null;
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

    this.renderPipeline = new RenderPipeline(this.renderer);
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
      }
    }
    this.atmosphereSystem?.setQualityPolicy(policy);
    this.rebuildOutputNode();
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
    if (this.disposed) return;
    const resolvedPixelRatio =
      pixelRatio ??
      (typeof window !== 'undefined'
        ? Math.min(window.devicePixelRatio || 1, this.qualityPolicy.post.maxPixelRatio)
        : undefined);
    if (resolvedPixelRatio !== undefined) {
      this.renderer.setPixelRatio(resolvedPixelRatio);
    }
    this.renderer.setSize(width, height, false);
  }

  render(dt = 0, elapsed = 0): void {
    if (this.disposed) return;
    this.atmosphereHook?.update?.(dt, elapsed);
    if (this.atmosphereSystem) {
      const celestial = this.atmosphereSystem.getCelestialState();
      this.renderer.toneMappingExposure = computeExposureFromEv100(celestial.exposureEv100);
    }
    this.renderPipeline.render();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachDeviceDiagnostics?.();
    this.detachDeviceDiagnostics = null;
    this.aerialPerspectiveNode?.dispose();
    this.aerialPerspectiveNode = null;
    this.renderPipeline.dispose();
    this.scenePass.dispose();
    void this.renderer.dispose();
  }
}
