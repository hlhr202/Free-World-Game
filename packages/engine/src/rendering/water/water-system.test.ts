import {
  NoToneMapping,
  PCFShadowMap,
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
import { AtmosphereSystem, type AtmosphereRendererHost } from '../atmosphere/atmosphere-system';
import { PostProcessingSystem } from '../post-processing';
import { resolveQualityPolicy } from '../quality';
import type { PipelineAttachmentContext } from '../render-pipeline';
import { deriveWaterCelestialOptics } from './water-celestial-optics';
import {
  buildHorizonOceanSkirtGeometry,
  buildWaterCdlodHierarchy,
  isHorizonOceanSkirtInFrustum,
  resolveWaterRootTilesPerAxis,
  selectWaterCdlodPatches,
  WATER_HORIZON_SKIRT_INNER_OVERLAP_M,
  WATER_HORIZON_SKIRT_MAX_RADIUS_M,
  WATER_HORIZON_SKIRT_OVERLAP_RECESS_M,
  WATER_HORIZON_SKIRT_RING_COUNT,
  WATER_HORIZON_SKIRT_SEGMENTS_PER_SIDE,
  WATER_ROOT_TARGET_QUADS_PER_AXIS,
} from './water-mesh';
import {
  evaluateHenyeyGreensteinPhase,
  WATER_HG_FORWARD_ANISOTROPY_G,
} from './water-optical-nodes';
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
    expect(computeSpy).toHaveBeenCalledTimes(1);
    expect(computeSpy.mock.calls[0]?.[0]).toHaveLength(4);

    computeSpy.mockClear();
    spectrum.update(renderer, resolveQualityPolicy('high'), 1.5);
    expect(spectrum.getActiveResolution()).toBe(256);
    expect(computeSpy).toHaveBeenCalledTimes(1);
    expect(computeSpy.mock.calls[0]?.[0]).toHaveLength(4);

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

    expect(evaluateOuterOceanMarginWeight(0, 0, -1280, -1280, 2560, 2560, true)).toBe(0);
    expect(evaluateOuterOceanMarginWeight(960, -900, -1280, -1280, 2560, 2560, true)).toBe(0);
    expect(evaluateOuterOceanMarginWeight(1200, 0, -1280, -1280, 2560, 2560, true)).toBe(0);
    const midMargin2560 = evaluateOuterOceanMarginWeight(1240, 0, -1280, -1280, 2560, 2560, true);
    expect(midMargin2560).toBeGreaterThan(0.3);
    expect(midMargin2560).toBeLessThan(0.7);
    expect(evaluateOuterOceanMarginWeight(1276, 0, -1280, -1280, 2560, 2560, true)).toBe(1);
    expect(evaluateOuterOceanMarginWeight(1280, -1280, -1280, -1280, 2560, 2560, true)).toBe(1);

    expect(
      evaluateSentinelSafeWaterSurfaceY(15.0, -10000.0, 14.8, -10000.0, 0.75, 0.5, 10.0),
    ).toBeCloseTo(14.9, 5);
    expect(
      evaluateSentinelSafeWaterSurfaceY(-10000.0, -10000.0, -10000.0, -10000.0, 0.5, 0.5, 10.0),
    ).toBeCloseTo(10.0, 5);
  });

  it('derives 3x3 256-quad root tiles for 769x769 (2560m) and 2x2 for 513x513 with zero fractional rounding', () => {
    expect(WATER_ROOT_TARGET_QUADS_PER_AXIS).toBe(256);
    expect(resolveWaterRootTilesPerAxis(512)).toBe(2);
    expect(resolveWaterRootTilesPerAxis(768)).toBe(3);
    expect(resolveWaterRootTilesPerAxis(1024)).toBe(4);

    const samples513 = 513;
    const heights513 = new Float32Array(samples513 * samples513).fill(-35);
    const hierarchy513 = buildWaterCdlodHierarchy({
      heights513,
      waterField513: null,
      originXZ: [-800, -800],
      extentXZ: [1600, 1600],
      samplesPerAxis: samples513,
      oceanEnabled: true,
      seaLevelM: -28,
    });
    expect(hierarchy513.rootTilesPerAxis).toBe(2);
    expect(hierarchy513.roots).toHaveLength(4);

    const samples769 = 769;
    const heights769 = new Float32Array(samples769 * samples769).fill(-35);
    const hierarchy769 = buildWaterCdlodHierarchy({
      heights513: heights769,
      waterField513: null,
      originXZ: [-1280, -1280],
      extentXZ: [2560, 2560],
      samplesPerAxis: samples769,
      oceanEnabled: true,
      seaLevelM: -28,
    });
    expect(hierarchy769.rootTilesPerAxis).toBe(3);
    expect(hierarchy769.roots).toHaveLength(9);

    const expectedRootSizeM = 2560 / 3;
    for (const rootId of hierarchy769.roots) {
      const rootNode = hierarchy769.nodes[rootId];
      expect(rootNode).toBeDefined();
      expect(rootNode?.sizeM).toBeCloseTo(expectedRootSizeM, 5);
    }

    const camera = new PerspectiveCamera(60, 16 / 9, 0.2, 10_000);
    camera.position.set(0, -18, 24);
    camera.lookAt(0, -28, -40);
    const selection769 = selectWaterCdlodPatches(hierarchy769, camera);
    expect(selection769.patches.length).toBeGreaterThan(0);
    expect(selection769.minNearSpacingM).toBeLessThanOrEqual(0.35);

    const skirt2560 = buildHorizonOceanSkirtGeometry({
      domainOriginXZ: [-1280, -1280],
      domainExtentXZ: [2560, 2560],
    });
    const pos2560 = skirt2560.getAttribute('position');
    let minInner2560 = Infinity;
    for (let i = 0; i < pos2560.count; i++) {
      const axisMax = Math.max(Math.abs(pos2560.getX(i)), Math.abs(pos2560.getZ(i)));
      if (axisMax < minInner2560) minInner2560 = axisMax;
    }
    expect(minInner2560).toBeCloseTo(1280 - WATER_HORIZON_SKIRT_INNER_OVERLAP_M, 3);
    skirt2560.dispose();
  });
});

describe('Water physical sky irradiance, Henyey-Greenstein phase, and dual-celestial uniforms', () => {
  it('normalizes the Henyey-Greenstein forward-scattering phase function over the unit sphere', () => {
    const steps = 4000;
    let integral = 0;
    const dMu = 2 / steps;
    for (let i = 0; i < steps; i++) {
      const mu = -1 + (i + 0.5) * dMu;
      integral +=
        2 * Math.PI * evaluateHenyeyGreensteinPhase(mu, WATER_HG_FORWARD_ANISOTROPY_G) * dMu;
    }
    expect(integral).toBeCloseTo(1.0, 2);

    const forwardPeak = evaluateHenyeyGreensteinPhase(1.0, WATER_HG_FORWARD_ANISOTROPY_G);
    const sideScatter = evaluateHenyeyGreensteinPhase(0.0, WATER_HG_FORWARD_ANISOTROPY_G);
    const backScatter = evaluateHenyeyGreensteinPhase(-1.0, WATER_HG_FORWARD_ANISOTROPY_G);
    expect(forwardPeak).toBeGreaterThan(sideScatter * 10);
    expect(sideScatter).toBeGreaterThan(backScatter);
  });

  it('scales physical sky irradiance across daytime, cloud fill, full-moon night, and moonless night (< 0.0004)', () => {
    const dayClear = deriveWaterCelestialOptics({
      sunDirection: [0.53, 0.8, 0.27],
      sunElevationDeg: 53.3,
      sunColorRgb: [3.2, 3.2, 3.2],
      moonDirection: [-0.53, -0.8, -0.27],
      moonElevationDeg: -53.3,
      moonColorRgb: [0, 0, 0],
      iblIntensity: 1.0,
      cloudFillMultiplier: 1.0,
    });
    const dayOvercast = deriveWaterCelestialOptics({
      sunDirection: [0.53, 0.8, 0.27],
      sunElevationDeg: 53.3,
      sunColorRgb: [3.2, 3.2, 3.2],
      moonDirection: [-0.53, -0.8, -0.27],
      moonElevationDeg: -53.3,
      moonColorRgb: [0, 0, 0],
      iblIntensity: 0.55,
      cloudFillMultiplier: 0.55,
    });
    const fullMoonNight = deriveWaterCelestialOptics({
      sunDirection: [0, -0.31, 0.95],
      sunElevationDeg: -18.0,
      sunColorRgb: [0, 0, 0],
      moonDirection: [0, Math.SQRT1_2, -Math.SQRT1_2],
      moonElevationDeg: 45.0,
      moonColorRgb: [0.21, 0.246, 0.3],
      iblIntensity: 0.1,
      cloudFillMultiplier: 1.0,
    });
    const moonlessNight = deriveWaterCelestialOptics({
      sunDirection: [0, -0.31, 0.95],
      sunElevationDeg: -18.0,
      sunColorRgb: [0, 0, 0],
      moonDirection: [0, Math.SQRT1_2, -Math.SQRT1_2],
      moonElevationDeg: 45.0,
      moonColorRgb: [0, 0, 0],
      iblIntensity: 0.1,
      cloudFillMultiplier: 1.0,
    });

    expect(dayClear.skyIlluminanceLuminance).toBeGreaterThan(0.25);
    expect(dayOvercast.skyIlluminanceLuminance).toBeLessThan(
      dayClear.skyIlluminanceLuminance * 0.65,
    );
    expect(fullMoonNight.skyIlluminanceLuminance).toBeGreaterThan(0.002);
    expect(fullMoonNight.skyIlluminanceLuminance).toBeLessThan(
      dayClear.skyIlluminanceLuminance * 0.05,
    );
    expect(fullMoonNight.skyIlluminanceRgb[2]).toBeGreaterThan(fullMoonNight.skyIlluminanceRgb[0]);

    expect(moonlessNight.skyIlluminanceLuminance).toBeLessThan(0.0004);
    expect(moonlessNight.skyIlluminanceRgb[0]).toBeLessThan(0.0004);
    expect(moonlessNight.skyIlluminanceRgb[1]).toBeLessThan(0.0004);
    expect(moonlessNight.skyIlluminanceRgb[2]).toBeLessThan(0.0004);
  });

  it('syncs AtmosphereSystem day, full-moon night, and moonless night uniforms into WaterSystem', () => {
    const { renderer } = createMockRenderer();
    const fakeAtmRenderer: AtmosphereRendererHost = {
      contextNode: null,
      shadowMap: { enabled: false, type: PCFShadowMap },
    };
    const scene = new Scene();
    const camera = new PerspectiveCamera(60, 16 / 9, 0.2, 30_000);
    camera.position.set(0, 20, 60);
    camera.lookAt(0, 0, 0);
    const quality = resolveQualityPolicy('low');

    const atmosphere = new AtmosphereSystem({
      renderer: fakeAtmRenderer,
      scene,
      camera,
      quality,
      initialTime: 0.25,
    });
    const waterSystem = new WaterSystem({
      atmosphereSystem: atmosphere,
      initialSpectrumResolution: 128,
    });

    atmosphere.update(0.016);
    waterSystem.update(renderer, camera, atmosphere, quality, 0.016, 1.0);
    const u = waterSystem.materialHandle.uniforms;
    expect(u.sunColor.length()).toBeGreaterThan(2.0);
    expect(u.moonColor.length()).toBe(0);
    const daySkyLuma =
      (u.skyHorizonColor.x * 0.55 + u.skyZenithColor.x * 0.45) * 0.2126 +
      (u.skyHorizonColor.y * 0.55 + u.skyZenithColor.y * 0.45) * 0.7152 +
      (u.skyHorizonColor.z * 0.55 + u.skyZenithColor.z * 0.45) * 0.0722;
    expect(daySkyLuma).toBeGreaterThan(0.25);

    atmosphere.setNormalizedTime(0.0);
    atmosphere.update(0.016);
    waterSystem.update(renderer, camera, atmosphere, quality, 0.016, 2.0);
    expect(u.sunColor.length()).toBe(0);
    expect(u.moonDir.length()).toBeCloseTo(1.0, 5);
    expect(u.moonDirEcef.length()).toBeCloseTo(1.0, 5);
    expect(u.moonColor.z).toBeGreaterThan(u.moonColor.x);
    expect(u.moonColor.length()).toBeGreaterThan(0.2);
    const fullMoonSkyLuma =
      (u.skyHorizonColor.x * 0.55 + u.skyZenithColor.x * 0.45) * 0.2126 +
      (u.skyHorizonColor.y * 0.55 + u.skyZenithColor.y * 0.45) * 0.7152 +
      (u.skyHorizonColor.z * 0.55 + u.skyZenithColor.z * 0.45) * 0.0722;
    expect(fullMoonSkyLuma).toBeGreaterThan(0.002);
    expect(fullMoonSkyLuma).toBeLessThan(daySkyLuma * 0.1);

    atmosphere.setLookOverride({ enabled: true, moonIlluminanceMultiplier: 0 });
    atmosphere.update(0.016);
    waterSystem.update(renderer, camera, atmosphere, quality, 0.016, 3.0);
    expect(u.sunColor.length()).toBe(0);
    expect(u.moonColor.length()).toBe(0);
    const moonlessSkyR = u.skyHorizonColor.x * 0.55 + u.skyZenithColor.x * 0.45;
    const moonlessSkyG = u.skyHorizonColor.y * 0.55 + u.skyZenithColor.y * 0.45;
    const moonlessSkyB = u.skyHorizonColor.z * 0.55 + u.skyZenithColor.z * 0.45;
    expect(moonlessSkyR).toBeLessThan(0.0004);
    expect(moonlessSkyG).toBeLessThan(0.0004);
    expect(moonlessSkyB).toBeLessThan(0.0004);

    waterSystem.dispose();
    atmosphere.dispose();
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

  it('culls outer horizon ocean skirt when camera frustum stays inside inland island domain', () => {
    const domainOrigin: [number, number] = [-1280, -1280];
    const domainExtent: [number, number] = [2560, 2560];
    const inlandDownCamera = new PerspectiveCamera(55, 16 / 9, 0.25, 2400);
    inlandDownCamera.position.set(0, 60, 0);
    inlandDownCamera.lookAt(0, 0, 10);
    inlandDownCamera.updateMatrixWorld();
    inlandDownCamera.updateProjectionMatrix();
    expect(isHorizonOceanSkirtInFrustum(inlandDownCamera, domainOrigin, domainExtent, 0)).toBe(
      false,
    );

    const coastalHorizonCamera = new PerspectiveCamera(55, 16 / 9, 0.25, 32000);
    coastalHorizonCamera.position.set(0, 120, 0);
    coastalHorizonCamera.lookAt(2000, 0, 0);
    coastalHorizonCamera.updateMatrixWorld();
    coastalHorizonCamera.updateProjectionMatrix();
    expect(isHorizonOceanSkirtInFrustum(coastalHorizonCamera, domainOrigin, domainExtent, 0)).toBe(
      true,
    );
  });

  it('updates upstream passes and initializes renderTarget before first copyTextureToTexture', () => {
    const waterSystem = new WaterSystem();
    const camera = new PerspectiveCamera(55, 16 / 9, 0.25, 32000);
    camera.position.set(0, 40, 0);
    camera.lookAt(1800, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    const { renderer: computeHost } = createMockRenderer();
    const quality = resolveQualityPolicy('high');
    const samples = 65;
    const heights = new Float32Array(samples * samples).fill(-10);
    const waterField = new Float32Array(samples * samples * 4);
    waterSystem.applyWorkerResponse({
      heights513: heights,
      waterField513: waterField,
      domain: {
        originX: -1280,
        originZ: -1280,
        extentX: 2560,
        extentZ: 2560,
        samplesX: samples,
        samplesZ: samples,
      },
    });
    waterSystem.applyRecipe({
      ocean: { ...DEFAULT_OCEAN_CONFIG, enabled: true, seaLevelM: 0 },
      waterBodies: [],
    });
    waterSystem.update(computeHost, camera, null, quality, 1 / 60, 1.0, new Vector3());
    expect(waterSystem.hasVisibleWaterGeometry()).toBe(true);

    const callOrder: string[] = [];
    const srcColor = new Texture();
    const srcDepth = new Texture();
    const srcVel = new Texture();
    const stubRenderer = Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, {
      getDrawingBufferSize: (target: { set: (w: number, h: number) => unknown }) =>
        target.set(2160, 1350),
      initRenderTarget: () => {
        callOrder.push('initRenderTarget');
      },
      clearDepth: () => {
        callOrder.push('clearDepthPreInit');
      },
      copyTextureToTexture: () => {
        callOrder.push('copyTextureToTexture');
      },
      getRenderTarget: () => null,
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
      getRenderObjectFunction: () => null,
      setRenderObjectFunction: () => {},
      getPixelRatio: () => 1.5,
      setPixelRatio: () => {},
      getMRT: () => null,
      setMRT: () => {},
      setRenderTarget: () => {},
      getClearColor: (c: unknown) => c,
      getClearAlpha: () => 1,
      setClearColor: () => {},
      getScissorTest: () => false,
      setScissorTest: () => {},
      autoClear: true,
      autoClearColor: true,
      autoClearDepth: true,
      autoClearStencil: true,
      opaque: true,
      transparent: true,
      toneMapping: NoToneMapping,
      toneMappingExposure: 1,
      outputColorSpace: SRGBColorSpace,
      render: () => {
        callOrder.push('renderWater');
      },
    });

    const hook = waterSystem.createCompositeHook();
    const scene = new Scene();
    const upstreamScenePass = pass(scene, camera);
    const compositeResult = hook(texture(srcColor), {
      renderer: stubRenderer,
      renderPipeline: new RenderPipeline(stubRenderer),
      scene,
      camera,
      mrt: {
        scenePass: upstreamScenePass,
        colorNode: texture(srcColor),
        depthNode: texture(srcDepth),
        normalNode: texture(new Texture()),
        metalRoughnessNode: texture(new Texture()),
        velocityNode: texture(srcVel),
      },
      quality,
      atmosphere: null,
    });
    if (!('colorNode' in compositeResult)) {
      throw new Error('Expected compositeResult with colorNode');
    }

    interface PassTextureCarrier {
      readonly passNode: {
        preWaterColorNode: { value: Texture };
        updateBefore: (frame: {
          renderer: WebGPURenderer;
          updateBeforeNode: (node: unknown) => void;
        }) => void;
      };
    }
    const passOwner = (
      compositeResult.colorNode as typeof compositeResult.colorNode & PassTextureCarrier
    ).passNode;
    passOwner.preWaterColorNode.value = srcColor;
    passOwner.updateBefore({
      renderer: stubRenderer,
      updateBeforeNode: (node: unknown) => {
        callOrder.push(node === upstreamScenePass ? 'updateScenePass' : 'updatePreWaterColor');
      },
    });

    expect(callOrder).toEqual([
      'updateScenePass',
      'updatePreWaterColor',
      'initRenderTarget',
      'clearDepthPreInit',
      'copyTextureToTexture',
      'copyTextureToTexture',
      'copyTextureToTexture',
      'renderWater',
    ]);
    expect(compositeResult.depthNode?.value.image).toMatchObject({ width: 2160, height: 1350 });

    waterSystem.dispose();
  });
});
