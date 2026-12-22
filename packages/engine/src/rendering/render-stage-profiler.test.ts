import { describe, expect, it } from 'vite-plus/test';
import { Fn } from 'three/tsl';
import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  RenderTarget,
  Scene,
  type BufferAttribute,
  type WebGPURenderer,
} from 'three/webgpu';
import { DebugGizmos, type DebugOverlayElementLike } from '../ui/debug-gizmos';
import { isSceneObjectReadyForPipelinePrewarm } from './render-pipeline';
import {
  RENDER_STAGES,
  RenderStageProfiler,
  registerRenderStageOwner,
  tagRenderStageResource,
  type RenderStageDescriptor,
} from './render-stage-profiler';

function createFakeTimestampRenderer(trackTimestamp: boolean): WebGPURenderer {
  const renderTimestamps = new Map<string, number>();
  const computeTimestamps = new Map<string, number>();
  const fakeRenderer = {
    inspector: null as unknown,
    backend: {
      trackTimestamp,
      timestampQueryPool: {
        render: { timestamps: renderTimestamps, frames: [] as number[] },
        compute: { timestamps: computeTimestamps, frames: [] as number[] },
      },
    },
    resolveTimestampsAsync: () => Promise.resolve(0),
  };
  return fakeRenderer as WebGPURenderer & typeof fakeRenderer;
}

describe('RenderStageProfiler CPU & WebGPU pass latency instrumentation', () => {
  it('accepts a completed timestamp before the next frame begins', () => {
    const profiler = new RenderStageProfiler();
    profiler.attach(createFakeTimestampRenderer(true));
    profiler.beginFrame();
    profiler.beginRender('same-frame', new Scene(), new PerspectiveCamera(), null);
    profiler.finishRender('same-frame');
    profiler.endFrame(3);
    profiler.ingestResolvedTimestamps(new Map([['same-frame', 1.25]]), null);
    profiler.beginFrame();
    expect(profiler.endFrame(3).totalGpuMs).toBeCloseTo(1.25);
  });

  it('attributes tagged RenderTargets, lazy owner RenderTargets, ComputeNodes, and canvas output with zero unclassified passes', () => {
    const profiler = new RenderStageProfiler();
    const fakeRenderer = createFakeTimestampRenderer(true);
    profiler.attach(fakeRenderer);

    const scene = new Scene();
    const camera = new PerspectiveCamera(55, 16 / 9, 0.25, 32_000);
    const sceneMrtTarget = new RenderTarget(64, 64);
    tagRenderStageResource(sceneMrtTarget, RENDER_STAGES.sceneMrt);

    const lazyShadowOwner: {
      camera: PerspectiveCamera;
      lights: Array<{ shadow: { map: RenderTarget | null } }>;
    } = {
      camera,
      lights: [{ shadow: { map: null } }, { shadow: { map: null } }],
    };
    registerRenderStageOwner(lazyShadowOwner, RENDER_STAGES.csmShadows);

    const grassKernel = Fn(() => {})().compute(64, [64]);
    tagRenderStageResource(grassKernel, RENDER_STAGES.grassCullCompute);

    const cascade0Map = new RenderTarget(128, 128);
    const cascade1Map = new RenderTarget(128, 128);
    if (lazyShadowOwner.lights[0] && lazyShadowOwner.lights[1]) {
      lazyShadowOwner.lights[0].shadow.map = cascade0Map;
      lazyShadowOwner.lights[1].shadow.map = cascade1Map;
    }

    profiler.beginFrame();
    profiler.measureCpuStage(RENDER_STAGES.hostGameplayPhysics, () => 42);
    profiler.beginCompute('c:1:10:f1', grassKernel);
    profiler.finishCompute('c:1:10:f1');
    profiler.beginRender('r:1:20:f1', scene, camera, cascade0Map);
    profiler.finishRender('r:1:20:f1');
    profiler.beginRender('r:2:21:f1', scene, camera, cascade1Map);
    profiler.finishRender('r:2:21:f1');
    profiler.beginRender('r:3:22:f1', scene, camera, sceneMrtTarget);
    profiler.finishRender('r:3:22:f1');
    profiler.beginRender('r:4:23:f1', scene, camera, null);
    profiler.finishRender('r:4:23:f1');
    profiler.endFrame(6.4);

    profiler.beginFrame();
    profiler.ingestResolvedTimestamps(
      new Map([
        ['r:1:20:f1', 0.85],
        ['r:2:21:f1', 0.65],
        ['r:3:22:f1', 2.4],
        ['r:4:23:f1', 0.5],
      ]),
      new Map([['c:1:10:f1', 0.35]]),
    );
    const snap = profiler.endFrame(6.1);

    expect(snap.gpuTimestampSupported).toBe(true);
    expect(snap.unclassifiedPassCount).toBe(0);
    expect(snap.totalGpuMs).toBeCloseTo(4.75, 2);
    expect(snap.totalGpuPeakMs).toBeCloseTo(4.75, 2);
    expect(snap.dominantStageId).toBe(RENDER_STAGES.sceneMrt.id);

    const csmEntry = snap.stages.find((stage) => stage.id === RENDER_STAGES.csmShadows.id);
    const mrtEntry = snap.stages.find((stage) => stage.id === RENDER_STAGES.sceneMrt.id);
    const grassEntry = snap.stages.find((stage) => stage.id === RENDER_STAGES.grassCullCompute.id);
    const finalEntry = snap.stages.find((stage) => stage.id === RENDER_STAGES.finalOutput.id);
    expect(csmEntry?.gpuMs).toBeCloseTo(1.5, 2);
    expect(mrtEntry?.gpuMs).toBeCloseTo(2.4, 2);
    expect(grassEntry?.gpuMs).toBeCloseTo(0.35, 2);
    expect(finalEntry?.gpuMs).toBeCloseTo(0.5, 2);

    profiler.ingestResolvedTimestamps(
      new Map([['r:3:22:f1', 99.0]]),
      new Map([['c:1:10:f1', 99.0]]),
    );
    profiler.beginFrame();
    const afterDuplicateIngest = profiler.endFrame(6.0);
    expect(afterDuplicateIngest.totalGpuMs).toBeCloseTo(4.75, 2);

    profiler.resetPeakMetrics();
    const afterReset = profiler.getSnapshot();
    expect(afterReset.totalGpuPeakMs).toBe(0);

    sceneMrtTarget.dispose();
    cascade0Map.dispose();
    cascade1Map.dispose();
    grassKernel.dispose();
  });

  it('flags unregistered RenderTarget and ComputeNode passes under unclassifiedPassCount and supports custom stage registration', () => {
    const profiler = new RenderStageProfiler();
    const fakeRenderer = createFakeTimestampRenderer(false);
    profiler.attach(fakeRenderer);

    const scene = new Scene();
    const camera = new PerspectiveCamera(55, 16 / 9, 0.25, 32_000);
    const untaggedTarget = new RenderTarget(32, 32);
    const untaggedKernel = Fn(() => {})().compute(8, [8]);

    profiler.beginFrame();
    profiler.beginCompute('c:1:99:f1', untaggedKernel);
    profiler.finishCompute('c:1:99:f1');
    profiler.beginRender('r:1:88:f1', scene, camera, untaggedTarget);
    profiler.finishRender('r:1:88:f1');
    const flaggedSnap = profiler.endFrame(4.2);

    expect(flaggedSnap.gpuTimestampSupported).toBe(false);
    expect(flaggedSnap.totalGpuMs).toBeNull();
    expect(flaggedSnap.unclassifiedPassCount).toBe(2);
    expect(
      flaggedSnap.stages.some((stage) => stage.id === RENDER_STAGES.unclassifiedRender.id),
    ).toBe(true);
    expect(
      flaggedSnap.stages.some((stage) => stage.id === RENDER_STAGES.unclassifiedCompute.id),
    ).toBe(true);

    const customStage: RenderStageDescriptor = {
      id: 'render.custom-caustics-preview',
      label: '自定义焦散预览阶段',
      category: 'lighting',
      order: 245,
    };
    tagRenderStageResource(untaggedTarget, customStage);
    tagRenderStageResource(untaggedKernel, customStage);

    profiler.beginFrame();
    profiler.beginCompute('c:1:99:f2', untaggedKernel);
    profiler.finishCompute('c:1:99:f2');
    profiler.beginRender('r:1:88:f2', scene, camera, untaggedTarget);
    profiler.finishRender('r:1:88:f2');
    const cleanSnap = profiler.endFrame(4.0);

    expect(cleanSnap.unclassifiedPassCount).toBe(0);
    const customEntry = cleanSnap.stages.find((stage) => stage.id === customStage.id);
    expect(customEntry?.passCount).toBe(2);

    untaggedTarget.dispose();
    untaggedKernel.dispose();
  });

  it('preserves upstream resource tags against downstream owner traversal and isolates nested render pass CPU self-time', () => {
    const profiler = new RenderStageProfiler();
    const fakeRenderer = createFakeTimestampRenderer(false);
    profiler.attach(fakeRenderer);

    const scene = new Scene();
    const camera = new PerspectiveCamera(55, 16 / 9, 0.25, 32_000);
    const waterTarget = new RenderTarget(64, 64);
    const traaTarget = new RenderTarget(64, 64);
    tagRenderStageResource(waterTarget, RENDER_STAGES.waterComposite);

    const downstreamTraaOwner = {
      beautyNode: { passNode: { renderTarget: waterTarget } },
      renderTarget: traaTarget,
    };
    registerRenderStageOwner(downstreamTraaOwner, RENDER_STAGES.traa);

    profiler.beginFrame();
    profiler.beginRender('r:1:10:f1', scene, camera, null);
    profiler.beginRender('r:2:11:f1', scene, camera, waterTarget);
    profiler.finishRender('r:2:11:f1');
    profiler.beginRender('r:3:12:f1', scene, camera, traaTarget);
    profiler.finishRender('r:3:12:f1');
    profiler.finishRender('r:1:10:f1');
    const snap = profiler.endFrame(2.0);

    expect(snap.unclassifiedPassCount).toBe(0);
    const waterStage = snap.stages.find((stage) => stage.id === RENDER_STAGES.waterComposite.id);
    const traaStage = snap.stages.find((stage) => stage.id === RENDER_STAGES.traa.id);
    const finalStage = snap.stages.find((stage) => stage.id === RENDER_STAGES.finalOutput.id);
    expect(waterStage?.passCount).toBe(1);
    expect(traaStage?.passCount).toBe(1);
    expect(finalStage?.passCount).toBe(1);

    waterTarget.dispose();
    traaTarget.dispose();
  });

  it('halts GPU timestamp queries immediately when the WebGPU device is lost', () => {
    let resolveCallCount = 0;
    const fakeRenderer = createFakeTimestampRenderer(true) as WebGPURenderer & {
      _isDeviceLost?: boolean;
      resolveTimestampsAsync: () => Promise<number>;
      backend: { trackTimestamp: boolean };
    };
    fakeRenderer.resolveTimestampsAsync = () => {
      resolveCallCount += 1;
      return Promise.resolve(0);
    };

    const profiler = new RenderStageProfiler();
    profiler.attach(fakeRenderer);
    profiler.notifyDeviceLost();

    profiler.beginFrame();
    expect(fakeRenderer.backend.trackTimestamp).toBe(false);
    profiler.endFrame(5.0);
    expect(resolveCallCount).toBe(0);

    const autoLostProfiler = new RenderStageProfiler();
    fakeRenderer.backend.trackTimestamp = true;
    fakeRenderer._isDeviceLost = true;
    autoLostProfiler.attach(fakeRenderer);
    autoLostProfiler.beginFrame();
    expect(fakeRenderer.backend.trackTimestamp).toBe(false);
    autoLostProfiler.endFrame(5.0);
    expect(resolveCallCount).toBe(0);
  });

  it('filters zero-vertex meshes and lines from prewarm and hides empty debug gizmo wireframes', () => {
    const emptyLineGeo = new BufferGeometry();
    const emptyLine = new LineSegments(emptyLineGeo, new LineBasicMaterial());
    expect(isSceneObjectReadyForPipelinePrewarm(emptyLine)).toBe(false);

    const zeroDrawRangeGeo = new BufferGeometry();
    zeroDrawRangeGeo.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 1, 1], 3));
    zeroDrawRangeGeo.setDrawRange(0, 0);
    const zeroRangeLine = new LineSegments(zeroDrawRangeGeo, new LineBasicMaterial());
    expect(isSceneObjectReadyForPipelinePrewarm(zeroRangeLine)).toBe(false);

    const missingVertexColorGeo = new BufferGeometry();
    missingVertexColorGeo.setAttribute(
      'position',
      new Float32BufferAttribute([0, 0, 0, 1, 1, 1], 3),
    );
    const missingVertexColorLine = new LineSegments(
      missingVertexColorGeo,
      new LineBasicMaterial({ vertexColors: true }),
    );
    expect(isSceneObjectReadyForPipelinePrewarm(missingVertexColorLine)).toBe(false);

    const validGeo = new BufferGeometry();
    validGeo.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    const validMesh = new Mesh(validGeo, new MeshBasicMaterial());
    expect(isSceneObjectReadyForPipelinePrewarm(validMesh)).toBe(true);
    expect(isSceneObjectReadyForPipelinePrewarm(new Group())).toBe(true);

    interface StubDiv extends DebugOverlayElementLike<StubDiv> {
      readonly children: StubDiv[];
    }
    const createStubDiv = (): StubDiv => ({
      className: '',
      textContent: '',
      dataset: {},
      style: { display: 'none' },
      children: [],
      append(...nodes: StubDiv[]) {
        this.children.push(...nodes);
      },
      remove() {},
    });

    let wireVertices = new Float32Array(0);
    const gizmos = new DebugGizmos<StubDiv>({
      container: createStubDiv(),
      createElement: () => createStubDiv(),
      physics: {
        getDebugWireframes: () => ({ vertices: wireVertices }),
      },
    });
    gizmos.setCombatGizmosVisible(true);
    gizmos.updateCombatGizmos([], []);
    gizmos.setPhysicsGizmosVisible(true);
    gizmos.updatePhysicsWireframes();

    gizmos.group.traverse((node) => {
      if ((node as { readonly isLineSegments?: boolean }).isLineSegments === true && node.visible) {
        const typedSegment = node as LineSegments;
        const pos = typedSegment.geometry.getAttribute('position') as BufferAttribute | undefined;
        expect(pos?.count ?? 0).toBeGreaterThanOrEqual(2);
        expect(typedSegment.geometry.drawRange.count).toBeGreaterThanOrEqual(2);
      }
    });

    wireVertices = new Float32Array([0, 0, 0, 1, 2, 3]);
    gizmos.updatePhysicsWireframes();
    const activePhysicsLine = gizmos.group.children.find(
      (child) => child.name === 'PhysicsDebugWireframes',
    ) as LineSegments | undefined;
    expect(activePhysicsLine?.visible).toBe(true);

    let firstPosDisposed = false;
    const firstPosAttr = activePhysicsLine?.geometry.getAttribute('position') as
      | BufferAttribute
      | undefined;
    firstPosAttr?.addEventListener('dispose', () => {
      firstPosDisposed = true;
    });

    wireVertices = new Float32Array([0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    gizmos.updatePhysicsWireframes();
    expect(firstPosDisposed).toBe(true);

    gizmos.dispose();
    emptyLineGeo.dispose();
    zeroDrawRangeGeo.dispose();
    missingVertexColorGeo.dispose();
    validGeo.dispose();
  });
});
