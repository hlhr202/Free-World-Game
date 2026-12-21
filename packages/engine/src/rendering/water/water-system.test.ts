import {
  NoToneMapping,
  PerspectiveCamera,
  RenderPipeline,
  Scene,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGPURenderer,
} from 'three/webgpu';
import { pass, texture, vec4 } from 'three/tsl';
import { describe, expect, it, vi } from 'vite-plus/test';
import { DEFAULT_OCEAN_CONFIG, DEFAULT_SHOWCASE_WATER_BODIES } from '@free-world/shared';
import { PostProcessingSystem } from '../post-processing';
import { resolveQualityPolicy } from '../quality';
import type { PipelineAttachmentContext } from '../render-pipeline';
import {
  buildHorizonOceanSkirtGeometry,
  buildWaterCdlodHierarchy,
  selectWaterCdlodPatches,
  WATER_HORIZON_SKIRT_INNER_OVERLAP_M,
  WATER_HORIZON_SKIRT_MAX_RADIUS_M,
  WATER_HORIZON_SKIRT_OVERLAP_RECESS_M,
  WATER_HORIZON_SKIRT_RING_COUNT,
  WATER_HORIZON_SKIRT_SEGMENTS_PER_SIDE,
} from './water-mesh';
import {
  computeRippleWindowShift,
  WATER_RIPPLE_MAX_IMPULSES,
  WATER_RIPPLE_RESOLUTION,
  WATER_RIPPLE_TEXEL_SIZE_M,
  WATER_RIPPLE_WINDOW_SIZE_M,
  WaterRippleCompute,
} from './water-ripple-compute';
import {
  buildTmaInitialSpectrumBuffer,
  evaluateShoreAttenuation,
  evaluateTmaDepthFactor,
  evaluateTmaSpectrumDensity,
  resolveWaterWindState,
  WATER_CHOP_CASCADE_SIZE_M,
  WATER_PRIMARY_CASCADE_SIZE_M,
  WaterSpectrumCompute,
} from './water-spectrum-compute';
import {
  WATER_FLOW_CYCLE_SECONDS,
  WATER_FLOW_UV_SCALE,
  evaluateFlowAdvectionDisplacementUv,
  evaluateOceanFootprintFilterWeights,
  evaluateOuterOceanMarginWeight,
  evaluateSentinelSafeWaterSurfaceY,
} from './water-surface-nodes';
import { WaterSystem } from './water-system';

function createMockRenderer(): {
  renderer: Pick<WebGPURenderer, 'compute'>;
  computeSpy: ReturnType<typeof vi.fn>;
} {
  const computeSpy = vi.fn();
  const renderer: Pick<WebGPURenderer, 'compute'> = {
    compute: computeSpy as WebGPURenderer['compute'],
  };
  return { renderer, computeSpy };
}

describe('ResolvedQualityPolicy water tier settings', () => {
  it('resolves high, balanced, and low water rendering tiers per specification', () => {
    const high = resolveQualityPolicy('high').water;
    expect(high).toEqual({
      enabled: true,
      waveMode: 'ifft',
      spectrumResolution: 256,
      rippleMode: 'pde',
      rippleResolution: 256,
      ssrSteps: 16,
      caustics: true,
    });

    const balanced = resolveQualityPolicy('balanced').water;
    expect(balanced).toEqual({
      enabled: true,
      waveMode: 'ifft',
      spectrumResolution: 128,
      rippleMode: 'pde',
      rippleResolution: 256,
      ssrSteps: 10,
      caustics: true,
    });

    const low = resolveQualityPolicy('low').water;
    expect(low).toEqual({
      enabled: true,
      waveMode: 'analytic',
      spectrumResolution: 0,
      rippleMode: 'analytic',
      rippleResolution: 0,
      ssrSteps: 0,
      caustics: false,
    });
  });
});

describe('WaterSpectrumCompute TMA spectrum and IFFT dispatch', () => {
  it('evaluates TMA finite-depth attenuation and wind spectrum scaling', () => {
    expect(evaluateTmaDepthFactor(0, 32)).toBe(0);
    expect(evaluateTmaDepthFactor(Math.sqrt(9.80665 / 32), 32)).toBeCloseTo(0.5, 4);
    expect(evaluateTmaDepthFactor(20, 32)).toBe(1.0);

    const calmDensity = evaluateTmaSpectrumDensity(1.1, 4.0, 32);
    const galeDensity = evaluateTmaSpectrumDensity(1.1, 14.0, 32);
    expect(calmDensity).toBeGreaterThan(0);
    expect(galeDensity).toBeGreaterThan(calmDensity);
  });

  it('builds deterministic Hermitian-paired dual cascades at 73.0 m and 13.7 m', () => {
    const wind = resolveWaterWindState({
      directionDegrees: 45,
      strength: 1.0,
      gustStrength: 0.25,
      frequencyHz: 0.5,
    });
    expect(Math.hypot(wind.directionX, wind.directionZ)).toBeCloseTo(1, 5);
    expect(WATER_PRIMARY_CASCADE_SIZE_M).toBe(73.0);
    expect(WATER_CHOP_CASCADE_SIZE_M).toBe(13.7);

    const primaryA = buildTmaInitialSpectrumBuffer({
      resolution: 32,
      patchSizeM: WATER_PRIMARY_CASCADE_SIZE_M,
      wind,
      bandRole: 'primary',
    });
    const primaryB = buildTmaInitialSpectrumBuffer({
      resolution: 32,
      patchSizeM: WATER_PRIMARY_CASCADE_SIZE_M,
      wind,
      bandRole: 'primary',
    });
    const chop = buildTmaInitialSpectrumBuffer({
      resolution: 32,
      patchSizeM: WATER_CHOP_CASCADE_SIZE_M,
      wind,
      bandRole: 'chop',
    });

    expect(primaryA).toEqual(primaryB);
    let primaryEnergy = 0;
    let chopEnergy = 0;
    for (let i = 0; i < primaryA.length; i += 4) {
      const pr = primaryA[i] ?? 0;
      const pi = primaryA[i + 1] ?? 0;
      const cr = chop[i] ?? 0;
      const ci = chop[i + 1] ?? 0;
      expect(Number.isFinite(pr) && Number.isFinite(pi)).toBe(true);
      primaryEnergy += pr * pr + pi * pi;
      chopEnergy += cr * cr + ci * ci;
    }
    expect(primaryEnergy).toBeGreaterThan(1e-4);
    expect(chopEnergy).toBeGreaterThan(1e-6);

    const idx = (3 * 32 + 5) * 4;
    const conjIdx = ((32 - 3) * 32 + (32 - 5)) * 4;
    expect(primaryA[idx + 2]).toBeCloseTo(primaryA[conjIdx] ?? 0, 6);
    expect(primaryA[idx + 3]).toBeCloseTo(-(primaryA[conjIdx + 1] ?? 0), 6);
  });

  it('attenuates waves smoothly near shore and shallow depths', () => {
    expect(evaluateShoreAttenuation(0, -25)).toBe(0);
    expect(evaluateShoreAttenuation(-2, -25)).toBe(0);
    expect(evaluateShoreAttenuation(5, 0)).toBe(0);
    expect(evaluateShoreAttenuation(5, 4)).toBe(0);
    const shallowMid = evaluateShoreAttenuation(0.6, -6.0);
    const deepOpen = evaluateShoreAttenuation(24.0, -40.0);
    expect(shallowMid).toBeGreaterThan(0);
    expect(shallowMid).toBeLessThan(deepOpen);
    expect(deepOpen).toBeGreaterThan(0.99);
  });

  it('dispatches dual-cascade IFFT on balanced/high and skips compute on low tier', () => {
    const { renderer, computeSpy } = createMockRenderer();
    const spectrum = new WaterSpectrumCompute(128);

    spectrum.update(renderer, resolveQualityPolicy('low'), 1.0);
    expect(computeSpy).toHaveBeenCalledTimes(0);

    spectrum.update(renderer, resolveQualityPolicy('balanced'), 1.0);
    expect(spectrum.getActiveResolution()).toBe(128);
    expect(computeSpy).toHaveBeenCalledTimes(4);

    computeSpy.mockClear();
    spectrum.update(renderer, resolveQualityPolicy('high'), 1.5);
    expect(spectrum.getActiveResolution()).toBe(256);
    expect(computeSpy).toHaveBeenCalledTimes(4);

    spectrum.dispose();
  });
});

describe('WaterRippleCompute sliding window and impulse queue', () => {
  it('snaps player XZ to integer 0.125 m texels and tracks shifts', () => {
    expect(WATER_RIPPLE_WINDOW_SIZE_M / WATER_RIPPLE_RESOLUTION).toBe(WATER_RIPPLE_TEXEL_SIZE_M);
    expect(WATER_RIPPLE_TEXEL_SIZE_M).toBe(0.125);

    const first = computeRippleWindowShift(10.02, -4.01, null, null);
    expect(first.shiftTexelX).toBe(0);
    expect(first.shiftTexelZ).toBe(0);
    expect(first.originWorldX).toBeCloseTo(10.0 - 16.0, 5);

    const microMove = computeRippleWindowShift(
      10.05,
      -4.02,
      first.originTexelX,
      first.originTexelZ,
    );
    expect(microMove.shiftTexelX).toBe(0);
    expect(microMove.shiftTexelZ).toBe(0);

    const stepped = computeRippleWindowShift(10.52, -3.72, first.originTexelX, first.originTexelZ);
    expect(stepped.shiftTexelX).toBe(4);
    expect(stepped.shiftTexelZ).toBe(3);
  });

  it('caps queued impulses at 16 and skips PDE dispatch on low tier', () => {
    const { renderer, computeSpy } = createMockRenderer();
    const hTex = texture<'vec4'>(new Texture());
    const wTex = texture<'vec4'>(new Texture());
    const ripple = new WaterRippleCompute(hTex, wTex);

    const manyImpulses = Array.from({ length: 24 }, (_, idx) => ({
      worldX: idx * 0.5,
      worldZ: -idx * 0.25,
      radiusM: 0.4,
      strength: 0.6,
      velocityX: 1.0,
      velocityZ: 0.0,
    }));
    ripple.pushImpulses(manyImpulses);
    ripple.update(renderer, resolveQualityPolicy('low'), 1 / 60, 0, 0);
    expect(ripple.getActiveImpulseCount()).toBe(WATER_RIPPLE_MAX_IMPULSES);
    expect(computeSpy).toHaveBeenCalledTimes(0);

    ripple.pushImpulses([{ worldX: 1, worldZ: 2, radiusM: 0.5, strength: 0.8 }]);
    ripple.update(renderer, resolveQualityPolicy('balanced'), 1 / 60, 1, 2);
    expect(ripple.getActiveImpulseCount()).toBe(1);
    expect(computeSpy).toHaveBeenCalledTimes(1);

    ripple.dispose();
  });
});

describe('Water CDLOD quadtree pruning and HorizonOceanSkirt', () => {
  it('prunes all subtrees on completely dry terrain when ocean is disabled', () => {
    const samples = 65;
    const heights = new Float32Array(samples * samples).fill(10);
    const waterField = new Float32Array(samples * samples * 4);
    for (let i = 0; i < samples * samples; i++) {
      waterField[i * 4 + 2] = -50;
      waterField[i * 4 + 3] = 200;
    }

    const hierarchy = buildWaterCdlodHierarchy({
      heights513: heights,
      waterField513: waterField,
      samplesPerAxis: samples,
      oceanEnabled: false,
      seaLevelM: -28,
    });
    expect(hierarchy.prunedSubtreeCount).toBe(4);

    const camera = new PerspectiveCamera(60, 16 / 9, 0.2, 5000);
    camera.position.set(0, 20, 40);
    camera.lookAt(0, 0, 0);
    const selection = selectWaterCdlodPatches(hierarchy, camera);
    expect(selection.patches).toHaveLength(0);
    expect(selection.prunedDryNodes).toBe(4);
  });

  it('subdivides wet near-field patches (< 40 m) to ~0.25 m spacing and prunes dry quadrants', () => {
    const samples = 65;
    const heights = new Float32Array(samples * samples).fill(15);
    const waterField = new Float32Array(samples * samples * 4);
    for (let z = 0; z < samples; z++) {
      const wz = -800 + (z / (samples - 1)) * 1600;
      for (let x = 0; x < samples; x++) {
        const wx = -800 + (x / (samples - 1)) * 1600;
        const idx = z * samples + x;
        const distFromLake = Math.hypot(wx - 20, wz - 20);
        if (distFromLake < 90) {
          heights[idx] = -4;
          waterField[idx * 4 + 2] = 0;
          waterField[idx * 4 + 3] = distFromLake - 90;
        } else {
          waterField[idx * 4 + 2] = -50;
          waterField[idx * 4 + 3] = distFromLake - 90;
        }
      }
    }

    const hierarchy = buildWaterCdlodHierarchy({
      heights513: heights,
      waterField513: waterField,
      samplesPerAxis: samples,
      oceanEnabled: false,
      seaLevelM: -28,
    });
    expect(hierarchy.prunedSubtreeCount).toBeGreaterThan(0);

    const camera = new PerspectiveCamera(60, 16 / 9, 0.2, 5000);
    camera.position.set(20, 6, 32);
    camera.lookAt(20, 0, 10);
    const selection = selectWaterCdlodPatches(hierarchy, camera);
    expect(selection.patches.length).toBeGreaterThan(0);
    expect(selection.minNearSpacingM).toBeLessThanOrEqual(0.4);
  });

  it('constructs a 6-ring HorizonOceanSkirt aligned to CDLOD grid from +-800 m to +-24,000 m', () => {
    const skirtGeo = buildHorizonOceanSkirtGeometry();
    const pos = skirtGeo.getAttribute('position');
    const rect = skirtGeo.getAttribute('aCdlodRect');
    const params = skirtGeo.getAttribute('aCdlodParams');
    const index = skirtGeo.getIndex();
    expect(pos).toBeDefined();
    expect(rect).toBeDefined();
    expect(params).toBeDefined();
    expect(index).toBeDefined();

    expect(WATER_HORIZON_SKIRT_RING_COUNT).toBe(6);
    expect(WATER_HORIZON_SKIRT_SEGMENTS_PER_SIDE).toBe(128);
    const perimeterCount = WATER_HORIZON_SKIRT_SEGMENTS_PER_SIDE * 4;
    expect(pos.count).toBe((WATER_HORIZON_SKIRT_RING_COUNT + 1) * (perimeterCount + 1));

    let maxAbsCoord = 0;
    let minInnerCoord = Infinity;
    for (let i = 0; i < pos.count; i++) {
      const x = Math.abs(pos.getX(i));
      const z = Math.abs(pos.getZ(i));
      const maxAxis = Math.max(x, z);
      if (maxAxis > maxAbsCoord) maxAbsCoord = maxAxis;
      if (maxAxis < minInnerCoord) minInnerCoord = maxAxis;
      expect(rect.getW(i)).toBe(1.0);
    }
    expect(minInnerCoord).toBeCloseTo(800 - WATER_HORIZON_SKIRT_INNER_OVERLAP_M, 3);
    expect(maxAbsCoord).toBeCloseTo(WATER_HORIZON_SKIRT_MAX_RADIUS_M, 1);

    const stride = perimeterCount + 1;
    expect(params.getZ(0)).toBeCloseTo(WATER_HORIZON_SKIRT_OVERLAP_RECESS_M, 5);
    expect(params.getZ(stride)).toBeCloseTo(0, 5);
    let prevRadius = 0;
    for (let r = 0; r <= WATER_HORIZON_SKIRT_RING_COUNT; r++) {
      const idx = r * stride;
      const ringRadius = Math.max(Math.abs(pos.getX(idx)), Math.abs(pos.getZ(idx)));
      expect(ringRadius).toBeGreaterThan(prevRadius);
      prevRadius = ringRadius;
    }

    skirtGeo.dispose();
  });

  it('band-limits ocean cascades with LEADR variance transfer, exact flow advection, and seamless 725..795 m margin', () => {
    const nearFilter = evaluateOceanFootprintFilterWeights(0.25, 6.2);
    expect(nearFilter.chopWeight).toBeCloseTo(1.0, 5);
    expect(nearFilter.primaryWeight).toBeCloseTo(1.0, 5);
    expect(nearFilter.macroWeight).toBeCloseTo(1.0, 5);
    expect(nearFilter.filteredSlopeVariance).toBeCloseTo(0.0, 6);

    const midFilter = evaluateOceanFootprintFilterWeights(10.0, 6.2);
    expect(midFilter.chopWeight).toBe(0);
    expect(midFilter.primaryWeight).toBeGreaterThan(0);
    expect(midFilter.primaryWeight).toBeLessThan(1);
    expect(midFilter.effectiveRoughness).toBeGreaterThan(nearFilter.effectiveRoughness);

    const horizonFilter = evaluateOceanFootprintFilterWeights(160.0, 6.2);
    expect(horizonFilter.chopWeight).toBe(0);
    expect(horizonFilter.primaryWeight).toBe(0);
    expect(horizonFilter.macroWeight).toBe(0);
    expect(horizonFilter.filteredSlopeVariance).toBeGreaterThan(0.02);
    expect(horizonFilter.effectiveRoughness).toBeGreaterThan(midFilter.effectiveRoughness);
    expect(horizonFilter.effectiveRoughness).toBeLessThan(0.45);

    const flowSpeedMps = 2.4;
    const displacementUv = evaluateFlowAdvectionDisplacementUv(flowSpeedMps);
    expect(displacementUv / (WATER_FLOW_CYCLE_SECONDS * WATER_FLOW_UV_SCALE)).toBeCloseTo(
      flowSpeedMps,
      6,
    );

    expect(evaluateOuterOceanMarginWeight(0, 0, -800, -800, 1600, 1600, true)).toBe(0);
    expect(evaluateOuterOceanMarginWeight(720, 0, -800, -800, 1600, 1600, true)).toBe(0);
    const midMargin = evaluateOuterOceanMarginWeight(760, 0, -800, -800, 1600, 1600, true);
    expect(midMargin).toBeGreaterThan(0.3);
    expect(midMargin).toBeLessThan(0.7);
    expect(evaluateOuterOceanMarginWeight(796, 0, -800, -800, 1600, 1600, true)).toBe(1);
    expect(evaluateOuterOceanMarginWeight(800, 800, -800, -800, 1600, 1600, true)).toBe(1);
    expect(evaluateOuterOceanMarginWeight(800, 800, -800, -800, 1600, 1600, false)).toBe(0);

    expect(
      evaluateSentinelSafeWaterSurfaceY(15.0, -10000.0, 14.8, -10000.0, 0.75, 0.5, 10.0),
    ).toBeCloseTo(14.9, 5);
    expect(
      evaluateSentinelSafeWaterSurfaceY(-10000.0, -10000.0, -10000.0, -10000.0, 0.5, 0.5, 10.0),
    ).toBeCloseTo(10.0, 5);
  });
});

describe('WaterSystem host API and composite hook integration', () => {
  it('supports recipe/worker/wind updates, heatmap toggle, diagnostics, and TRAA hook handoff', () => {
    const { renderer } = createMockRenderer();
    const waterSystem = new WaterSystem({ initialSpectrumResolution: 128 });
    const camera = new PerspectiveCamera(60, 16 / 9, 0.2, 30_000);
    camera.position.set(0, 25, 120);
    camera.lookAt(0, -10, -200);

    const samples = 33;
    const heights = new Float32Array(samples * samples).fill(-35);
    const waterField = new Float32Array(samples * samples * 4);
    for (let i = 0; i < samples * samples; i++) {
      waterField[i * 4 + 2] = -28;
      waterField[i * 4 + 3] = -50;
    }

    waterSystem.applyWorkerResponse({
      heights513: heights,
      waterField513: waterField,
      domain: {
        originX: -800,
        originZ: -800,
        extentX: 1600,
        extentZ: 1600,
        samplesX: samples,
        samplesZ: samples,
      },
    });
    waterSystem.applyRecipe({
      ocean: { ...DEFAULT_OCEAN_CONFIG, enabled: true, seaLevelM: -28.0 },
      waterBodies: DEFAULT_SHOWCASE_WATER_BODIES,
    });
    waterSystem.applyWind({
      directionDegrees: 25,
      strength: 0.9,
      gustStrength: 0.2,
      frequencyHz: 0.45,
    });
    waterSystem.pushRippleImpulses([{ worldX: 0, worldZ: 0, radiusM: 0.5, strength: 0.7 }]);

    expect(waterSystem.isWadingHeatmapEnabled()).toBe(false);
    waterSystem.setWadingHeatmapEnabled(true);
    expect(waterSystem.isWadingHeatmapEnabled()).toBe(true);
    waterSystem.setWadingHeatmapEnabled(false);

    const quality = resolveQualityPolicy('balanced');
    waterSystem.update(renderer, camera, null, quality, 1 / 60, 2.5, new Vector3(0, 0, 0));

    const diag = waterSystem.getDiagnostics();
    expect(diag.oceanEnabled).toBe(true);
    expect(diag.seaLevelM).toBe(-28.0);
    expect(diag.waterBodyCount).toBe(DEFAULT_SHOWCASE_WATER_BODIES.length);
    expect(diag.activeWaterPatches).toBeGreaterThan(0);
    expect(diag.activeRippleImpulses).toBe(1);

    const hook = waterSystem.createCompositeHook();
    const scene = new Scene();
    const opaqueDepth = texture(new Texture());
    const opaqueVelocity = texture(new Texture());
    const stubRenderer = Object.create(WebGPURenderer.prototype) as WebGPURenderer;
    const stubPipeline = new RenderPipeline(stubRenderer);
    const mockCtx: PipelineAttachmentContext = {
      renderer: stubRenderer,
      renderPipeline: stubPipeline,
      scene,
      camera,
      mrt: {
        scenePass: pass(scene, camera),
        colorNode: texture(new Texture()),
        depthNode: opaqueDepth,
        normalNode: texture(new Texture()),
        metalRoughnessNode: texture(new Texture()),
        velocityNode: opaqueVelocity,
      },
      quality,
      atmosphere: null,
    };

    const compositeResult = hook(vec4(0.2, 0.3, 0.4, 1.0), mockCtx);
    if (!('colorNode' in compositeResult)) {
      throw new Error(
        'Expected WaterCompositeHook to return WaterCompositeResult with merged depth and velocity.',
      );
    }
    expect(compositeResult.depthNode).toBeDefined();
    expect(compositeResult.velocityNode).toBeDefined();
    expect(compositeResult.depthNode).not.toBe(opaqueDepth);
    expect(compositeResult.velocityNode).not.toBe(opaqueVelocity);

    const post = new PostProcessingSystem();
    const postOut = post.postAaBloomHook(compositeResult.colorNode, {
      quality,
      mrt: {
        depthNode: compositeResult.depthNode ?? opaqueDepth,
        velocityNode: compositeResult.velocityNode ?? opaqueVelocity,
      },
      camera,
      renderer: { toneMapping: NoToneMapping, outputColorSpace: SRGBColorSpace },
      renderPipeline: { outputColorTransform: true },
    });
    expect(postOut).toBeDefined();
    expect(post.getActiveTraaNode()).not.toBeNull();
    expect(post.getActiveTraaNode()?.depthNode).toBe(compositeResult.depthNode);
    expect(post.getActiveTraaNode()?.velocityNode).toBe(compositeResult.velocityNode);

    post.dispose();
    waterSystem.dispose();
    waterSystem.dispose();
  });
});
