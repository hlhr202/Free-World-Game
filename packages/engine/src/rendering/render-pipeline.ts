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

export function computeExposureFromEv100(exposureEv100: number): number {
  if (!Number.isFinite(exposureEv100)) return 1.0;
  return Math.min(2.8, Math.max(0.15, Math.pow(2, REFERENCE_DAY_EV100 - exposureEv100)));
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
  /** Structured adapter identity; refreshed from the renderer's real GPUDevice after init. */
  adapter: GpuAdapterSummary;
  maxStorageBuffersPerShaderStage: number;
  maxComputeWorkgroupsPerDimension: number;
}

interface WebGPUAdapterLike {
  readonly isFallbackAdapter?: boolean;
  readonly limits: {
    readonly maxStorageBuffersPerShaderStage: number;
    readonly maxComputeWorkgroupsPerDimension: number;
  };
  readonly info?: {
    readonly vendor?: string;
    readonly architecture?: string;
    readonly description?: string;
    readonly device?: string;
    readonly isFallbackAdapter?: boolean;
  };
}

interface WebGPUNavigatorLike {
  readonly gpu?: {
    requestAdapter: (options?: {
      powerPreference?: 'low-power' | 'high-performance';
    }) => Promise<WebGPUAdapterLike | null>;
  };
}

export async function assertWebGPUComputeSupport(): Promise<WebGPUCapabilityReport> {
  const gpu =
    typeof navigator !== 'undefined'
      ? (navigator as unknown as WebGPUNavigatorLike).gpu
      : undefined;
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
    limits.maxStorageBuffersPerShaderStage < 4 ||
    limits.maxComputeWorkgroupsPerDimension < 1024
  ) {
    throw new WebGPUCapabilityError(
      'COMPUTE_UNSUPPORTED',
      'WebGPU adapter does not meet minimum Compute/StorageBuffer limits.',
      `maxStorageBuffersPerShaderStage=${limits.maxStorageBuffersPerShaderStage}, maxComputeWorkgroupsPerDimension=${limits.maxComputeWorkgroupsPerDimension}`,
    );
  }

  const infoObj = adapter.info;
  const adapterInfo =
    [infoObj?.vendor, infoObj?.architecture, infoObj?.description].filter(Boolean).join(' ') ||
    'WebGPU Adapter';

  return {
    adapterInfo,
    adapter: summarizeAdapterInfo(infoObj, Boolean(adapter.isFallbackAdapter)),
    maxStorageBuffersPerShaderStage: limits.maxStorageBuffersPerShaderStage,
    maxComputeWorkgroupsPerDimension: limits.maxComputeWorkgroupsPerDimension,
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

export interface PipelinePostHooks {
  giSsrHook?: PostStageHook | null;
  cloudCompositeHook?: PostStageHook | null;
  postAaBloomHook?: PostStageHook | null;
}

export type PostGraphBuilder = (ctx: PipelineAttachmentContext) => Node;

export interface PipelineAtmosphereHook {
  update?: (dt: number, elapsed: number) => void;
  applyToPass?: (mrtNodes: PipelineMrtNodes) => void;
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
    // Depth is accessed via scenePass.getTextureNode('depth'), never declared inside mrt({...}).
    // normal stores raw signed view-space normalView at HalfFloatType as required by SSGI/GTAO/SSR.
    this.scenePass.setMRT(
      mrt({
        output,
        normal: normalView,
        metalRoughness: vec2(metalness, roughness),
        velocity,
      }),
    );

    const normalTexture = this.scenePass.getTexture('normal');
    normalTexture.type = HalfFloatType;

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
    pixelRatio?: number;
  }): Promise<WebGPURenderPipeline> {
    const capabilityReport = await assertWebGPUComputeSupport();

    const renderer = new WebGPURenderer({
      canvas: options.canvas,
      antialias: false,
      powerPreference: 'high-performance',
    });

    await renderer.init();

    const backendFlags = renderer.backend as { isWebGLBackend?: boolean };
    if (backendFlags.isWebGLBackend) {
      renderer.dispose();
      throw new WebGPUCapabilityError(
        'WEBGL_FALLBACK_ACTIVE',
        'WebGPU with Compute/StorageBuffer support is required — WebGL fallback cannot run compute passes.',
        'Browser initialized WebGLBackend instead of WebGPUBackend.',
      );
    }

    // Prefer the identity of the device three.js actually created (it requests its own adapter).
    const rawDevice = (
      renderer.backend as {
        device?: {
          adapterInfo?: Record<string, unknown>;
          addEventListener?: (type: string, cb: (ev: unknown) => void) => void;
          removeEventListener?: (type: string, cb: (ev: unknown) => void) => void;
        };
      }
    ).device;
    const deviceInfo = rawDevice?.adapterInfo;
    if (deviceInfo && (deviceInfo.vendor || deviceInfo.architecture || deviceInfo.description)) {
      capabilityReport.adapter = summarizeAdapterInfo(
        deviceInfo as Parameters<typeof summarizeAdapterInfo>[0],
        capabilityReport.adapter.isFallbackAdapter,
      );
    }

    let detachDeviceDiagnostics: (() => void) | null = null;
    if (typeof rawDevice?.addEventListener === 'function') {
      const onUncaptured = (ev: unknown) => {
        const msg = (ev as { error?: { message?: string } })?.error?.message ?? String(ev);
        console.error('[WebGPU UncapturedError]', msg);
      };
      rawDevice.addEventListener('uncapturederror', onUncaptured);
      detachDeviceDiagnostics = () => {
        rawDevice.removeEventListener?.('uncapturederror', onUncaptured);
      };
    }

    renderer.toneMapping = AgXToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    const maxPr = options.quality.post.maxPixelRatio;
    const targetPr = options.pixelRatio ?? Math.min(window.devicePixelRatio || 1, maxPr);
    renderer.setPixelRatio(targetPr);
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
      const nextPr = Math.min(window.devicePixelRatio || 1, policy.post.maxPixelRatio);
      if (this.renderer.getPixelRatio() !== nextPr) {
        this.renderer.setPixelRatio(nextPr);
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

    let colorNode: Node<'vec4'> = this.mrtNodes.colorNode as unknown as Node<'vec4'>;

    if (this.postHooks.giSsrHook) {
      colorNode = this.postHooks.giSsrHook(colorNode, ctx);
    }

    this.aerialPerspectiveNode?.dispose();
    if (this.atmosphereSystem && this.qualityPolicy.post.aerialPerspective) {
      this.aerialPerspectiveNode = this.atmosphereSystem.createAerialPerspectiveNode(
        colorNode,
        this.mrtNodes.depthNode as unknown as Node<'float'>,
        this.mrtNodes.normalNode as unknown as Node<'vec3'>,
        { includeSky: false },
      );
      colorNode = this.aerialPerspectiveNode as unknown as Node<'vec4'>;
    } else {
      this.aerialPerspectiveNode = null;
    }

    if (this.postHooks.cloudCompositeHook) {
      colorNode = this.postHooks.cloudCompositeHook(colorNode, ctx);
    }

    if (this.postHooks.postAaBloomHook) {
      colorNode = this.postHooks.postAaBloomHook(colorNode, ctx);
    }

    this.renderPipeline.outputNode = colorNode;
    this.renderPipeline.needsUpdate = true;
  }

  resize(width: number, height: number, pixelRatio?: number): void {
    if (this.disposed) return;
    const pr =
      pixelRatio ??
      (typeof window !== 'undefined'
        ? Math.min(window.devicePixelRatio || 1, this.qualityPolicy.post.maxPixelRatio)
        : undefined);
    if (pr !== undefined) {
      this.renderer.setPixelRatio(pr);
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
    this.renderer.dispose();
  }
}
