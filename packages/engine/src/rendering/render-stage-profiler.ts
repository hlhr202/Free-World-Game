import {
  InspectorBase,
  RenderTarget,
  type Camera,
  type ComputeNode,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';

export type RenderStageCategory =
  | 'host-cpu'
  | 'compute'
  | 'shadow'
  | 'geometry'
  | 'lighting'
  | 'atmosphere'
  | 'post';

export interface RenderStageDescriptor {
  readonly id: string;
  readonly label: string;
  readonly category: RenderStageCategory;
  readonly order: number;
}

export interface RenderStageTimingEntry {
  readonly id: string;
  readonly label: string;
  readonly category: RenderStageCategory;
  readonly order: number;
  readonly active: boolean;
  readonly passCount: number;
  readonly cpuMs: number;
  readonly cpuPeakMs: number;
  readonly gpuMs: number | null;
  readonly gpuPeakMs: number | null;
  readonly sharePct: number;
}

export interface RenderProfileSnapshot {
  readonly gpuTimestampSupported: boolean;
  readonly sampledFrames: number;
  readonly totalCpuFrameMs: number;
  readonly totalGpuMs: number | null;
  readonly totalGpuPeakMs: number | null;
  readonly totalRenderPasses: number;
  readonly totalComputePasses: number;
  readonly unclassifiedPassCount: number;
  readonly dominantStageId: string | null;
  readonly stages: readonly RenderStageTimingEntry[];
}

export const RENDER_STAGES = {
  hostTerrainLod: {
    id: 'host.terrain-cdlod',
    label: '地形四叉树 LOD 选择',
    category: 'host-cpu',
    order: 10,
  },
  hostGameplayPhysics: {
    id: 'host.gameplay-physics',
    label: '物理与角色战斗模拟',
    category: 'host-cpu',
    order: 20,
  },
  hostWorldSystems: {
    id: 'host.world-systems',
    label: '大气/水体/植被 CPU 更新',
    category: 'host-cpu',
    order: 30,
  },
  hostRenderSubmit: {
    id: 'host.render-submit',
    label: 'WebGPU 渲染编码总提交',
    category: 'host-cpu',
    order: 40,
  },
  atmosphereLutCompute: {
    id: 'compute.atmosphere-lut',
    label: '大气散射 LUT 预计算',
    category: 'compute',
    order: 100,
  },
  nightSkyBake: {
    id: 'compute.night-sky-bake',
    label: '银河星空贴图烘焙',
    category: 'compute',
    order: 105,
  },
  terrainHorizonCompute: {
    id: 'compute.terrain-horizon',
    label: '地形远距山影烘焙',
    category: 'compute',
    order: 110,
  },
  cloudShadowCompute: {
    id: 'compute.cloud-shadow',
    label: '体积云透射阴影图',
    category: 'compute',
    order: 120,
  },
  waterSpectrumCompute: {
    id: 'compute.water-spectrum',
    label: '海浪双级联 IFFT 频谱',
    category: 'compute',
    order: 130,
  },
  waterRippleCompute: {
    id: 'compute.water-ripple',
    label: '涉水近场 PDE 涟漪',
    category: 'compute',
    order: 140,
  },
  grassCullCompute: {
    id: 'compute.grass-cull',
    label: 'GPU 草海环形剔除',
    category: 'compute',
    order: 150,
  },
  forestCullCompute: {
    id: 'compute.forest-cull',
    label: '4-LOD 森林视锥与阴影剔除',
    category: 'compute',
    order: 160,
  },
  wildflowerCullCompute: {
    id: 'compute.wildflower-cull',
    label: '草甸野花聚落剔除',
    category: 'compute',
    order: 170,
  },
  csmShadows: {
    id: 'render.csm-shadows',
    label: '4 级联太阳方向光阴影',
    category: 'shadow',
    order: 200,
  },
  skyIbl: {
    id: 'render.sky-ibl',
    label: '动态天空 IBL 环境贴图',
    category: 'atmosphere',
    order: 210,
  },
  sceneMrt: {
    id: 'render.scene-mrt',
    label: '主场景单遍几何 MRT',
    category: 'geometry',
    order: 220,
  },
  giAo: {
    id: 'render.gi-ao',
    label: '屏幕空间 SSGI / GTAO',
    category: 'lighting',
    order: 230,
  },
  ssr: {
    id: 'render.ssr',
    label: '屏幕空间反射 SSR',
    category: 'lighting',
    order: 240,
  },
  volumetricClouds: {
    id: 'render.volumetric-clouds',
    label: '3D 体积云步进与重投影',
    category: 'atmosphere',
    order: 250,
  },
  atmosphereComposite: {
    id: 'render.atmosphere-composite',
    label: '光照降噪·空气透视与云合成',
    category: 'atmosphere',
    order: 255,
  },
  waterComposite: {
    id: 'render.water-composite',
    label: '物理水体折射与波浪合成',
    category: 'atmosphere',
    order: 260,
  },
  volumetricGodRays: {
    id: 'render.volumetric-god-rays',
    label: '太阳与月光体积光（丁达尔效应）',
    category: 'atmosphere',
    order: 265,
  },
  traa: {
    id: 'render.traa',
    label: '时域速度重投影 TRAA',
    category: 'post',
    order: 270,
  },
  bloom: {
    id: 'render.bloom',
    label: '物理阈值多级 Bloom',
    category: 'post',
    order: 280,
  },
  finalOutput: {
    id: 'render.final-output',
    label: '色调映射与 FXAA 输出',
    category: 'post',
    order: 290,
  },
  dustVortex: {
    id: 'render.dust-vortex',
    label: '尘埃涡旋微粒叠加',
    category: 'post',
    order: 295,
  },
  unclassifiedCompute: {
    id: 'compute.unclassified',
    label: '未归类 Compute 阶段',
    category: 'compute',
    order: 900,
  },
  unclassifiedRender: {
    id: 'render.unclassified',
    label: '未归类 Render 阶段',
    category: 'post',
    order: 910,
  },
} as const satisfies Record<string, RenderStageDescriptor>;

const EMA_SMOOTHING_ALPHA = 0.15;
const HITCH_RECOVERY_ALPHA = 0.6;
const HITCH_RECOVERY_THRESHOLD_MS = 40;
const PEAK_WINDOW_FRAMES = 60;
const GPU_TIMESTAMP_SAMPLE_INTERVAL_FRAMES = 15;
const MAX_VALID_PASS_GPU_DURATION_MS = 250;
const MAX_PENDING_UID_RECORDS = 4096;
const OWNER_DISCOVERY_MAX_DEPTH = 4;

const SKIPPED_OWNER_PROPERTY_KEYS = new Set([
  'parent',
  'children',
  'renderer',
  '_renderer',
  'scene',
  'camera',
  'contextNode',
  'matrix',
  'matrixWorld',
  'matrixWorldInverse',
  'projectionMatrix',
  'projectionMatrixInverse',
  'beautyNode',
  'colorNode',
  'depthNode',
  'normalNode',
  'velocityNode',
  'metalnessNode',
  'roughnessNode',
  'metalRoughnessNode',
  'inputNode',
  'preWaterColorNode',
  'opaqueDepthNode',
  'opaqueVelocityNode',
  'previousDepthNode',
  'outputNode',
  'fragmentNode',
  'vertexNode',
  'positionNode',
  'material',
  'materials',
]);

const taggedResourceStages = new WeakMap<object, RenderStageDescriptor>();
const registeredStageDescriptors = new Map<string, RenderStageDescriptor>();
const registeredStageOwners: Array<{
  readonly ref: WeakRef<object>;
  readonly descriptor: RenderStageDescriptor;
}> = [];

for (const descriptor of Object.values(RENDER_STAGES)) {
  registeredStageDescriptors.set(descriptor.id, descriptor);
}

function isComputeNodeCandidate(candidate: object): boolean {
  return (
    'isComputeNode' in candidate &&
    (candidate as { readonly isComputeNode?: unknown }).isComputeNode === true
  );
}

function discoverOwnedGpuResources(rootOwner: object, descriptor: RenderStageDescriptor): void {
  const visited = new Set<object>();
  const walk = (current: object, depth: number): void => {
    if (visited.has(current)) return;
    visited.add(current);
    if (current instanceof RenderTarget || isComputeNodeCandidate(current)) {
      if (!taggedResourceStages.has(current)) {
        taggedResourceStages.set(current, descriptor);
      }
      return;
    }
    if (depth >= OWNER_DISCOVERY_MAX_DEPTH) return;
    if (Array.isArray(current)) {
      for (const element of current) {
        if (element && typeof element === 'object') {
          walk(element as object, depth + 1);
        }
      }
      return;
    }
    for (const key of Object.keys(current)) {
      if (SKIPPED_OWNER_PROPERTY_KEYS.has(key)) continue;
      const childValue = (current as Record<string, unknown>)[key];
      if (childValue && typeof childValue === 'object') {
        walk(childValue, depth + 1);
      }
    }
  };
  walk(rootOwner, 0);
}

function refreshRegisteredOwnerResources(): void {
  for (let i = registeredStageOwners.length - 1; i >= 0; i--) {
    const entry = registeredStageOwners[i];
    if (!entry) continue;
    const derefOwner = entry.ref.deref();
    if (!derefOwner) {
      registeredStageOwners.splice(i, 1);
      continue;
    }
    discoverOwnedGpuResources(derefOwner, entry.descriptor);
  }
}

export function registerRenderStageDescriptor(descriptor: RenderStageDescriptor): void {
  registeredStageDescriptors.set(descriptor.id, descriptor);
}

export function tagRenderStageResource(
  resource: object | null | undefined,
  descriptor: RenderStageDescriptor,
): void {
  if (!resource) return;
  registerRenderStageDescriptor(descriptor);
  taggedResourceStages.set(resource, descriptor);
}

export function registerRenderStageOwner(
  owner: object | null | undefined,
  descriptor: RenderStageDescriptor,
): void {
  if (!owner) return;
  registerRenderStageDescriptor(descriptor);
  taggedResourceStages.set(owner, descriptor);
  discoverOwnedGpuResources(owner, descriptor);
  registeredStageOwners.push({ ref: new WeakRef(owner), descriptor });
}

export function resolveTaggedRenderStage(
  resource: object | null | undefined,
): RenderStageDescriptor | null {
  if (!resource) return null;
  return taggedResourceStages.get(resource) ?? null;
}

class RollingPeakWindow {
  private readonly samples = new Float64Array(PEAK_WINDOW_FRAMES);
  private writeCursor = 0;
  private filledCount = 0;

  push(sampleMs: number): void {
    this.samples[this.writeCursor] = sampleMs;
    this.writeCursor = (this.writeCursor + 1) % PEAK_WINDOW_FRAMES;
    if (this.filledCount < PEAK_WINDOW_FRAMES) {
      this.filledCount += 1;
    }
  }

  max(): number {
    let peak = 0;
    for (let i = 0; i < this.filledCount; i++) {
      const sample = this.samples[i] ?? 0;
      if (sample > peak) peak = sample;
    }
    return peak;
  }

  clear(): void {
    this.samples.fill(0);
    this.writeCursor = 0;
    this.filledCount = 0;
  }
}

interface StageAccumulatorState {
  descriptor: RenderStageDescriptor;
  frameCpuMs: number;
  framePassCount: number;
  lastFramePassCount: number;
  cpuInitialized: boolean;
  cpuEmaMs: number;
  readonly cpuPeakWindow: RollingPeakWindow;
  gpuInitialized: boolean;
  gpuEmaMs: number;
  readonly gpuPeakWindow: RollingPeakWindow;
}

interface DispatchedUidRecord {
  readonly stageId: string;
  readonly engineFrame: number;
  readonly cpuStartMs: number;
  readonly passKind: 'render' | 'compute';
}

function roundMs(milliseconds: number): number {
  return Math.round(milliseconds * 1000) / 1000;
}

interface TimestampQueryPoolView {
  readonly timestamps: ReadonlyMap<string, number>;
  readonly frames: readonly number[];
}

type TimestampCapableBackend = WebGPURenderer['backend'] & {
  trackTimestamp?: boolean | undefined;
  readonly timestampQueryPool?:
    | {
        readonly render?: TimestampQueryPoolView | undefined;
        readonly compute?: TimestampQueryPoolView | undefined;
      }
    | undefined;
};

function readTimestampBackend(
  renderer: WebGPURenderer | null | undefined,
): TimestampCapableBackend | null {
  if (!renderer) return null;
  return renderer.backend;
}

function isRendererMarkedDeviceLost(renderer: WebGPURenderer | null | undefined): boolean {
  return Boolean(
    (renderer as { readonly _isDeviceLost?: boolean } | null | undefined)?._isDeviceLost,
  );
}

function isComputeNodeList(
  candidate: ComputeNode | readonly ComputeNode[],
): candidate is readonly ComputeNode[] {
  return Array.isArray(candidate);
}

function updateSmoothedLatencyMs(previousEmaMs: number, sampleMs: number): number {
  const alpha =
    previousEmaMs > HITCH_RECOVERY_THRESHOLD_MS && sampleMs < previousEmaMs * 0.25
      ? HITCH_RECOVERY_ALPHA
      : EMA_SMOOTHING_ALPHA;
  return previousEmaMs * (1 - alpha) + sampleMs * alpha;
}

interface ActivePassStackEntry {
  readonly uid: string;
  readonly stageId: string;
  resumedAtMs: number;
  selfCpuMs: number;
}

export class RenderStageProfiler extends InspectorBase {
  private attachedRenderer: WebGPURenderer | null = null;
  private readonly stageStates = new Map<string, StageAccumulatorState>();
  private readonly uidRecords = new Map<string, DispatchedUidRecord>();
  private readonly activePassStack: ActivePassStackEntry[] = [];
  private engineFrameIndex = 0;
  private sampledFrames = 0;
  private frameStartCpuMs = 0;
  private frameRenderPasses = 0;
  private frameComputePasses = 0;
  private frameUnclassifiedPasses = 0;
  private lastRenderPasses = 0;
  private lastComputePasses = 0;
  private lastUnclassifiedPasses = 0;
  private totalCpuInitialized = false;
  private totalCpuEmaMs = 0;
  private totalGpuInitialized = false;
  private totalGpuEmaMs = 0;
  private readonly totalGpuPeakWindow = new RollingPeakWindow();
  private hardwareTimestampSupported = false;
  private deviceLost = false;
  private samplingGpuThisFrame = false;
  private gpuResolveInFlight = false;
  private gpuResolveStartedAtMs = 0;
  private framesSinceLastGpuSample = GPU_TIMESTAMP_SAMPLE_INTERVAL_FRAMES;
  private gpuResolveLatencyObserver: ((resolveWallMs: number) => void) | null = null;
  private latestSnapshot: RenderProfileSnapshot | null = null;

  setGpuResolveLatencyObserver(observer: ((resolveWallMs: number) => void) | null): void {
    this.gpuResolveLatencyObserver = observer;
  }

  attach(renderer: WebGPURenderer): void {
    this.attachedRenderer = renderer;
    this.deviceLost = isRendererMarkedDeviceLost(renderer);
    this.hardwareTimestampSupported = Boolean(readTimestampBackend(renderer)?.trackTimestamp);
    this.framesSinceLastGpuSample = GPU_TIMESTAMP_SAMPLE_INTERVAL_FRAMES;
    this.samplingGpuThisFrame = false;
    renderer.inspector = this;
  }

  notifyDeviceLost(): void {
    this.deviceLost = true;
    this.samplingGpuThisFrame = false;
    const backend = readTimestampBackend(this.attachedRenderer);
    if (backend) {
      backend.trackTimestamp = false;
    }
  }

  beginFrame(): void {
    this.engineFrameIndex += 1;
    this.frameStartCpuMs = performance.now();
    this.frameRenderPasses = 0;
    this.frameComputePasses = 0;
    this.frameUnclassifiedPasses = 0;
    this.activePassStack.length = 0;
    this.framesSinceLastGpuSample += 1;
    if (isRendererMarkedDeviceLost(this.attachedRenderer)) {
      this.deviceLost = true;
    }
    const shouldSampleGpu =
      !this.deviceLost &&
      this.hardwareTimestampSupported &&
      !this.gpuResolveInFlight &&
      (!this.totalGpuInitialized ||
        this.framesSinceLastGpuSample >= GPU_TIMESTAMP_SAMPLE_INTERVAL_FRAMES);
    this.samplingGpuThisFrame = shouldSampleGpu;
    const backend = readTimestampBackend(this.attachedRenderer);
    if (backend && this.hardwareTimestampSupported) {
      backend.trackTimestamp = shouldSampleGpu;
    }
    for (const descriptor of registeredStageDescriptors.values()) {
      this.ensureStageState(descriptor);
    }
    for (const stageState of this.stageStates.values()) {
      stageState.frameCpuMs = 0;
      stageState.framePassCount = 0;
    }
  }

  measureCpuStage<T>(descriptor: RenderStageDescriptor, operation: () => T): T {
    const stageState = this.ensureStageState(descriptor);
    const startedAtMs = performance.now();
    try {
      return operation();
    } finally {
      const durationMs = Math.max(0, performance.now() - startedAtMs);
      stageState.frameCpuMs += durationMs;
      stageState.framePassCount += 1;
    }
  }

  override beginCompute(uid: string, computeNode: ComputeNode | readonly ComputeNode[]): void {
    const descriptor = this.classifyComputePass(computeNode);
    if (descriptor.id === RENDER_STAGES.unclassifiedCompute.id) {
      this.frameUnclassifiedPasses += 1;
    }
    this.frameComputePasses += 1;
    const stageState = this.ensureStageState(descriptor);
    stageState.framePassCount += 1;
    this.recordUidStart(uid, descriptor.id, 'compute');
  }

  override finishCompute(uid: string): void {
    this.finishUidCpuEncoding(uid);
  }

  override beginRender(
    uid: string,
    scene: Scene,
    camera: Camera,
    renderTarget: RenderTarget | null,
  ): void {
    const descriptor = this.classifyRenderPass(scene, camera, renderTarget);
    if (descriptor.id === RENDER_STAGES.unclassifiedRender.id) {
      this.frameUnclassifiedPasses += 1;
    }
    this.frameRenderPasses += 1;
    const stageState = this.ensureStageState(descriptor);
    stageState.framePassCount += 1;
    this.recordUidStart(uid, descriptor.id, 'render');
  }

  override finishRender(uid: string): void {
    this.finishUidCpuEncoding(uid);
  }

  endFrame(explicitTotalCpuFrameMs?: number): RenderProfileSnapshot {
    const measuredCpuFrameMs =
      explicitTotalCpuFrameMs ?? Math.max(0, performance.now() - this.frameStartCpuMs);
    if (!this.totalCpuInitialized) {
      this.totalCpuEmaMs = measuredCpuFrameMs;
      this.totalCpuInitialized = true;
    } else {
      this.totalCpuEmaMs = updateSmoothedLatencyMs(this.totalCpuEmaMs, measuredCpuFrameMs);
    }

    for (const stageState of this.stageStates.values()) {
      stageState.lastFramePassCount = stageState.framePassCount;
      const sampleCpuMs = stageState.frameCpuMs;
      if (!stageState.cpuInitialized) {
        stageState.cpuEmaMs = sampleCpuMs;
        stageState.cpuInitialized = true;
      } else {
        stageState.cpuEmaMs = updateSmoothedLatencyMs(stageState.cpuEmaMs, sampleCpuMs);
      }
      stageState.cpuPeakWindow.push(sampleCpuMs);
    }

    this.lastRenderPasses = this.frameRenderPasses;
    this.lastComputePasses = this.frameComputePasses;
    this.lastUnclassifiedPasses = this.frameUnclassifiedPasses;
    this.sampledFrames += 1;

    this.pollGpuTimestampsIfReady();
    this.latestSnapshot = this.buildSnapshot();
    return this.latestSnapshot;
  }

  getSnapshot(): RenderProfileSnapshot {
    if (!this.latestSnapshot) {
      this.latestSnapshot = this.buildSnapshot();
    }
    return this.latestSnapshot;
  }

  resetPeakMetrics(): void {
    this.totalGpuPeakWindow.clear();
    for (const stageState of this.stageStates.values()) {
      stageState.cpuPeakWindow.clear();
      stageState.gpuPeakWindow.clear();
    }
    this.framesSinceLastGpuSample = GPU_TIMESTAMP_SAMPLE_INTERVAL_FRAMES;
    this.latestSnapshot = this.buildSnapshot();
  }

  isGpuTimestampSupported(): boolean {
    return this.hardwareTimestampSupported;
  }

  ingestResolvedTimestamps(
    renderTimestamps: ReadonlyMap<string, number> | null | undefined,
    computeTimestamps: ReadonlyMap<string, number> | null | undefined,
  ): void {
    const perFrameStageGpuMs = new Map<number, Map<string, number>>();
    const collectMap = (source: ReadonlyMap<string, number> | null | undefined): void => {
      if (!source) return;
      for (const [uid, rawDurationMs] of source.entries()) {
        const record = this.uidRecords.get(uid);
        if (!record) continue;
        this.uidRecords.delete(uid);
        const safeDurationMs =
          Number.isFinite(rawDurationMs) &&
          rawDurationMs >= 0 &&
          rawDurationMs <= MAX_VALID_PASS_GPU_DURATION_MS
            ? rawDurationMs
            : 0;
        let frameMap = perFrameStageGpuMs.get(record.engineFrame);
        if (!frameMap) {
          frameMap = new Map<string, number>();
          perFrameStageGpuMs.set(record.engineFrame, frameMap);
        }
        frameMap.set(record.stageId, (frameMap.get(record.stageId) ?? 0) + safeDurationMs);
      }
    };

    collectMap(renderTimestamps);
    collectMap(computeTimestamps);

    if (perFrameStageGpuMs.size === 0) return;

    const sortedFrames = [...perFrameStageGpuMs.keys()].toSorted((a, b) => a - b);
    for (const completedFrame of sortedFrames) {
      const frameMap = perFrameStageGpuMs.get(completedFrame);
      if (!frameMap) continue;
      let frameTotalGpuMs = 0;
      for (const durationMs of frameMap.values()) {
        frameTotalGpuMs += durationMs;
      }
      if (!this.totalGpuInitialized) {
        this.totalGpuEmaMs = frameTotalGpuMs;
        this.totalGpuInitialized = true;
      } else {
        this.totalGpuEmaMs = updateSmoothedLatencyMs(this.totalGpuEmaMs, frameTotalGpuMs);
      }
      this.totalGpuPeakWindow.push(frameTotalGpuMs);

      for (const stageState of this.stageStates.values()) {
        if (stageState.descriptor.category === 'host-cpu') continue;
        const stageGpuMs = frameMap.get(stageState.descriptor.id) ?? 0;
        if (!stageState.gpuInitialized) {
          stageState.gpuEmaMs = stageGpuMs;
          stageState.gpuInitialized = true;
        } else {
          stageState.gpuEmaMs = updateSmoothedLatencyMs(stageState.gpuEmaMs, stageGpuMs);
        }
        stageState.gpuPeakWindow.push(stageGpuMs);
      }
    }
  }

  private pollGpuTimestampsIfReady(): void {
    const renderer = this.attachedRenderer;
    const backend = readTimestampBackend(renderer);
    if (isRendererMarkedDeviceLost(renderer)) {
      this.deviceLost = true;
    }
    if (
      !renderer ||
      !backend ||
      this.deviceLost ||
      !this.hardwareTimestampSupported ||
      !this.samplingGpuThisFrame ||
      this.gpuResolveInFlight
    ) {
      if (backend && this.hardwareTimestampSupported) {
        backend.trackTimestamp = false;
      }
      this.samplingGpuThisFrame = false;
      return;
    }
    const pools = backend.timestampQueryPool;
    const hasRenderPool = Boolean(pools?.render);
    const hasComputePool = Boolean(pools?.compute);
    if (!hasRenderPool && !hasComputePool) {
      backend.trackTimestamp = false;
      this.samplingGpuThisFrame = false;
      return;
    }

    this.framesSinceLastGpuSample = 0;
    this.samplingGpuThisFrame = false;
    this.gpuResolveInFlight = true;
    this.gpuResolveStartedAtMs = performance.now();
    backend.trackTimestamp = true;
    const resolveTasks: Array<Promise<number | undefined>> = [];
    if (hasRenderPool) resolveTasks.push(renderer.resolveTimestampsAsync('render'));
    if (hasComputePool) resolveTasks.push(renderer.resolveTimestampsAsync('compute'));
    backend.trackTimestamp = false;

    void Promise.all(resolveTasks)
      .then(() => {
        const resolveWallMs = Math.max(0, performance.now() - this.gpuResolveStartedAtMs);
        const refreshedPools = readTimestampBackend(renderer)?.timestampQueryPool;
        this.ingestResolvedTimestamps(
          refreshedPools?.render?.timestamps,
          refreshedPools?.compute?.timestamps,
        );
        this.latestSnapshot = this.buildSnapshot();
        this.gpuResolveLatencyObserver?.(resolveWallMs);
      })
      .catch((resolveError: unknown) => {
        console.warn('[RenderStageProfiler] GPU timestamp readback skipped:', resolveError);
      })
      .finally(() => {
        this.gpuResolveInFlight = false;
      });
  }

  private classifyComputePass(
    computeNode: ComputeNode | readonly ComputeNode[],
  ): RenderStageDescriptor {
    if (isComputeNodeList(computeNode)) {
      for (const node of computeNode) {
        const direct = resolveTaggedRenderStage(node);
        if (direct) return direct;
      }
      refreshRegisteredOwnerResources();
      for (const node of computeNode) {
        const discovered = resolveTaggedRenderStage(node);
        if (discovered) return discovered;
      }
      return RENDER_STAGES.unclassifiedCompute;
    }

    const direct = resolveTaggedRenderStage(computeNode);
    if (direct) return direct;
    refreshRegisteredOwnerResources();
    return resolveTaggedRenderStage(computeNode) ?? RENDER_STAGES.unclassifiedCompute;
  }

  private classifyRenderPass(
    scene: Scene,
    camera: Camera,
    renderTarget: RenderTarget | null,
  ): RenderStageDescriptor {
    if (renderTarget === null) {
      return RENDER_STAGES.finalOutput;
    }
    const direct =
      resolveTaggedRenderStage(renderTarget) ??
      resolveTaggedRenderStage(scene) ??
      resolveTaggedRenderStage(camera);
    if (direct) return direct;

    refreshRegisteredOwnerResources();
    const afterRefresh =
      resolveTaggedRenderStage(renderTarget) ??
      resolveTaggedRenderStage(scene) ??
      resolveTaggedRenderStage(camera);
    if (afterRefresh) return afterRefresh;

    const primaryTextureName = renderTarget.texture?.name ?? '';
    if (
      primaryTextureName.startsWith('PMREM') ||
      ('isCubeRenderTarget' in renderTarget &&
        Boolean((renderTarget as { readonly isCubeRenderTarget?: unknown }).isCubeRenderTarget))
    ) {
      tagRenderStageResource(renderTarget, RENDER_STAGES.skyIbl);
      return RENDER_STAGES.skyIbl;
    }

    return RENDER_STAGES.unclassifiedRender;
  }

  private recordUidStart(uid: string, stageId: string, passKind: 'render' | 'compute'): void {
    if (!uid) return;
    const nowMs = performance.now();
    const parentEntry = this.activePassStack[this.activePassStack.length - 1];
    if (parentEntry) {
      parentEntry.selfCpuMs += Math.max(0, nowMs - parentEntry.resumedAtMs);
    }
    this.activePassStack.push({
      uid,
      stageId,
      resumedAtMs: nowMs,
      selfCpuMs: 0,
    });
    if (this.uidRecords.size >= MAX_PENDING_UID_RECORDS) {
      const oldestKey = this.uidRecords.keys().next().value;
      if (oldestKey !== undefined) {
        this.uidRecords.delete(oldestKey);
      }
    }
    this.uidRecords.set(uid, {
      stageId,
      engineFrame: this.engineFrameIndex,
      cpuStartMs: nowMs,
      passKind,
    });
  }

  private finishUidCpuEncoding(uid: string): void {
    const record = this.uidRecords.get(uid);
    if (!record) return;
    const nowMs = performance.now();
    let exclusiveCpuMs = Math.max(0, nowMs - record.cpuStartMs);
    for (let idx = this.activePassStack.length - 1; idx >= 0; idx--) {
      const stackEntry = this.activePassStack[idx];
      if (stackEntry?.uid === uid) {
        exclusiveCpuMs = stackEntry.selfCpuMs + Math.max(0, nowMs - stackEntry.resumedAtMs);
        this.activePassStack.splice(idx, 1);
        break;
      }
    }
    const resumedParent = this.activePassStack[this.activePassStack.length - 1];
    if (resumedParent) {
      resumedParent.resumedAtMs = nowMs;
    }
    const stageState = this.stageStates.get(record.stageId);
    if (stageState) {
      stageState.frameCpuMs += exclusiveCpuMs;
    }
    if (!this.samplingGpuThisFrame) {
      this.uidRecords.delete(uid);
    }
  }

  private ensureStageState(descriptor: RenderStageDescriptor): StageAccumulatorState {
    let existing = this.stageStates.get(descriptor.id);
    if (!existing) {
      registerRenderStageDescriptor(descriptor);
      existing = {
        descriptor,
        frameCpuMs: 0,
        framePassCount: 0,
        lastFramePassCount: 0,
        cpuInitialized: false,
        cpuEmaMs: 0,
        cpuPeakWindow: new RollingPeakWindow(),
        gpuInitialized: false,
        gpuEmaMs: 0,
        gpuPeakWindow: new RollingPeakWindow(),
      };
      this.stageStates.set(descriptor.id, existing);
    }
    return existing;
  }

  private buildSnapshot(): RenderProfileSnapshot {
    const gpuSupported = this.isGpuTimestampSupported();
    const hasGpuData = gpuSupported && this.totalGpuInitialized;
    const totalGpuMs = hasGpuData ? roundMs(this.totalGpuEmaMs) : null;
    const totalGpuPeakMs = hasGpuData ? roundMs(this.totalGpuPeakWindow.max()) : null;
    const totalCpuMs = roundMs(this.totalCpuEmaMs);

    let gpuStageSum = 0;
    let gpuStageCpuFallbackSum = 0;
    for (const stageState of this.stageStates.values()) {
      if (stageState.descriptor.category === 'host-cpu') continue;
      gpuStageSum += stageState.gpuEmaMs;
      gpuStageCpuFallbackSum += stageState.cpuEmaMs;
    }

    let dominantStageId: string | null = null;
    let dominantMetricMs = 0;

    const entries: RenderStageTimingEntry[] = [...this.stageStates.values()]
      .filter((stageState) => {
        const isUnclassified =
          stageState.descriptor.id === RENDER_STAGES.unclassifiedCompute.id ||
          stageState.descriptor.id === RENDER_STAGES.unclassifiedRender.id;
        if (!isUnclassified) return true;
        return (
          stageState.lastFramePassCount > 0 ||
          stageState.cpuEmaMs > 0.001 ||
          stageState.gpuEmaMs > 0.001
        );
      })
      .toSorted((a, b) => a.descriptor.order - b.descriptor.order)
      .map((stageState) => {
        const isHostCpu = stageState.descriptor.category === 'host-cpu';
        const active =
          stageState.lastFramePassCount > 0 ||
          (hasGpuData && !isHostCpu && stageState.gpuEmaMs >= 0.005);
        const stageGpuMs =
          !isHostCpu && hasGpuData && stageState.gpuInitialized
            ? roundMs(stageState.gpuEmaMs)
            : null;
        const stageGpuPeakMs =
          !isHostCpu && hasGpuData && stageState.gpuInitialized
            ? roundMs(stageState.gpuPeakWindow.max())
            : null;
        const stageCpuMs = roundMs(stageState.cpuEmaMs);
        const stageCpuPeakMs = roundMs(stageState.cpuPeakWindow.max());

        let sharePct = 0;
        if (isHostCpu) {
          sharePct =
            this.totalCpuEmaMs > 1e-4
              ? Math.min(100, Math.round((stageState.cpuEmaMs / this.totalCpuEmaMs) * 1000) / 10)
              : 0;
        } else if (hasGpuData && gpuStageSum > 1e-4) {
          sharePct = Math.min(100, Math.round((stageState.gpuEmaMs / gpuStageSum) * 1000) / 10);
        } else if (gpuStageCpuFallbackSum > 1e-4) {
          sharePct = Math.min(
            100,
            Math.round((stageState.cpuEmaMs / gpuStageCpuFallbackSum) * 1000) / 10,
          );
        }

        if (!isHostCpu) {
          const metric = hasGpuData ? stageState.gpuEmaMs : stageState.cpuEmaMs;
          if (metric > dominantMetricMs && active) {
            dominantMetricMs = metric;
            dominantStageId = stageState.descriptor.id;
          }
        }

        return {
          id: stageState.descriptor.id,
          label: stageState.descriptor.label,
          category: stageState.descriptor.category,
          order: stageState.descriptor.order,
          active,
          passCount: stageState.lastFramePassCount,
          cpuMs: stageCpuMs,
          cpuPeakMs: stageCpuPeakMs,
          gpuMs: stageGpuMs,
          gpuPeakMs: stageGpuPeakMs,
          sharePct,
        };
      });

    return {
      gpuTimestampSupported: gpuSupported,
      sampledFrames: this.sampledFrames,
      totalCpuFrameMs: totalCpuMs,
      totalGpuMs,
      totalGpuPeakMs,
      totalRenderPasses: this.lastRenderPasses,
      totalComputePasses: this.lastComputePasses,
      unclassifiedPassCount: this.lastUnclassifiedPasses,
      dominantStageId,
      stages: entries,
    };
  }
}
