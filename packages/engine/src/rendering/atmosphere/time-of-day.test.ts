import { float, vec3, vec4 } from 'three/tsl';
import { PCFShadowMap, PerspectiveCamera, Scene } from 'three/webgpu';
import { describe, expect, it } from 'vite-plus/test';
import { DEFAULT_ENVIRONMENT_CATALOG } from '@free-world/shared';
import { resolveQualityPolicy } from '../quality';
import { AtmosphereSystem, type AtmosphereRendererHost } from './atmosphere-system';
import {
  TERRAIN_HORIZON_SOFT_EDGE_DEG,
  computeHorizonVisibilityFromSamples,
  raymarchTerrainHorizonOcclusion,
  type TerrainHeightfieldAuthority,
} from './horizon-occlusion';
import {
  DEFAULT_ATMOSPHERE_SCATTERING,
  TimeOfDayController,
  applySkyProfileToAtmosphereParameters,
  celestialDirection,
  sampleTimeOfDay,
  wrapNormalizedTime,
  type AtmosphereParametersLike,
} from './time-of-day';

function createMockScatteringVector() {
  return {
    x: 0,
    y: 0,
    z: 0,
    set(x: number, y: number, z: number) {
      this.x = x;
      this.y = y;
      this.z = z;
    },
    setScalar(s: number) {
      this.x = s;
      this.y = s;
      this.z = s;
    },
  };
}

function createFakeAtmosphereRenderer(): AtmosphereRendererHost {
  return {
    contextNode: null,
    shadowMap: { enabled: false, type: PCFShadowMap },
  };
}

describe('time-of-day keyframe interpolation & transitions', () => {
  const dayProfile = DEFAULT_ENVIRONMENT_CATALOG.timeOfDay.day;

  it('reproduces Northern Hemisphere night (00:00), sunrise (06:00), midday (12:00), and golden_hour (17:45) keyframes', () => {
    const night = sampleTimeOfDay(dayProfile, 0.0);
    expect(night.sunElevationDeg).toBeCloseTo(-36.0, 5);
    expect(night.illuminanceMultiplier).toBeCloseTo(0.0, 5);
    expect(night.exposureEv100).toBeCloseTo(0.5, 5);
    expect(night.moon.elevationDeg).toBeCloseTo(46.0, 5);

    const sunrise = sampleTimeOfDay(dayProfile, 0.25);
    expect(sunrise.sunElevationDeg).toBeCloseTo(1.2, 5);
    expect(sunrise.sunAzimuthDeg).toBeCloseTo(90.0, 5);
    expect(sunrise.solarTint[0]).toBeCloseTo(1.0, 5);
    expect(sunrise.solarTint[2]).toBeCloseTo(0.24, 5);

    const day = sampleTimeOfDay(dayProfile, 0.5);
    expect(day.sunElevationDeg).toBeCloseTo(56.0, 5);
    expect(day.sunAzimuthDeg).toBeCloseTo(180.0, 5);
    expect(day.illuminanceMultiplier).toBeCloseTo(1.0, 5);
    expect(day.exposureEv100).toBeCloseTo(13.5, 5);
    expect(day.gradingSaturation).toBeCloseTo(1.29, 5);

    const golden = sampleTimeOfDay(dayProfile, 0.74);
    expect(golden.sunElevationDeg).toBeCloseTo(10.5, 5);
    expect(golden.sunAzimuthDeg).toBeCloseTo(260.0, 5);
    expect(golden.illuminanceMultiplier).toBeCloseTo(0.94, 5);
    expect(golden.solarTint[0]).toBeCloseTo(1.0, 5);
    expect(golden.solarTint[1]).toBeCloseTo(0.63, 5);
    expect(golden.solarTint[2]).toBeCloseTo(0.14, 5);
    expect(golden.exposureEv100).toBeCloseTo(12.15, 5);
    expect(golden.gradingTemperature).toBeCloseTo(0.42, 5);
    expect(golden.gradingSaturation).toBeCloseTo(1.2, 5);
  });

  it('wraps [0, 1) cleanly and stays continuous across midnight (0.895 -> 0.0 -> 0.1875)', () => {
    expect(wrapNormalizedTime(-0.25)).toBeCloseTo(0.75, 6);
    expect(wrapNormalizedTime(1.0)).toBe(0);
    expect(wrapNormalizedTime(1.5)).toBeCloseTo(0.5, 6);

    const beforeMidnight = sampleTimeOfDay(dayProfile, 0.999);
    const midnight = sampleTimeOfDay(dayProfile, 0.0);
    const afterMidnight = sampleTimeOfDay(dayProfile, 0.001);
    const sunset = sampleTimeOfDay(dayProfile, 0.77);

    expect(Math.abs(beforeMidnight.sunElevationDeg - midnight.sunElevationDeg)).toBeLessThan(0.2);
    expect(Math.abs(afterMidnight.sunElevationDeg - midnight.sunElevationDeg)).toBeLessThan(0.2);
    expect(Math.abs(beforeMidnight.moon.elevationDeg - midnight.moon.elevationDeg)).toBeLessThan(
      0.2,
    );
    expect(Math.abs(afterMidnight.moon.elevationDeg - midnight.moon.elevationDeg)).toBeLessThan(
      0.2,
    );
    expect(beforeMidnight.sunElevationDeg).toBeLessThan(-18.0);
    expect(afterMidnight.sunElevationDeg).toBeLessThan(-18.0);
    expect(sunset.sunElevationDeg).toBeCloseTo(1.2, 4);
    expect(sunset.sunAzimuthDeg).toBeCloseTo(270.0, 4);
    expect(sampleTimeOfDay(dayProfile, 1.5).exposureEv100).toBeCloseTo(
      sampleTimeOfDay(dayProfile, 0.5).exposureEv100,
      5,
    );
  });

  it('derives normalized unit celestial directions and CubicInOut transitions', () => {
    const dir = celestialDirection(56.0, 180.0);
    expect(dir.length()).toBeCloseTo(1.0, 6);
    expect(dir.y).toBeCloseTo(Math.sin((56.0 * Math.PI) / 180), 5);

    const controller = new TimeOfDayController(dayProfile);
    expect(controller.getNormalizedTime()).toBeCloseTo(0.5, 5);
    expect(controller.transitionToAnchor('golden_hour', 2.0)).toBe(true);

    const quarterDurationSeconds = 0.5;
    controller.update(quarterDurationSeconds);
    const quarterTransitionTime = controller.getNormalizedTime();
    expect(quarterTransitionTime).toBeGreaterThan(0.5);
    expect(quarterTransitionTime).toBeLessThan(0.6);

    controller.update(1.5);
    expect(controller.getNormalizedTime()).toBeCloseTo(0.74, 5);
    expect(controller.isTransitioning()).toBe(false);

    const state = controller.deriveCelestialState();
    expect(state.activeAnchor).toBe('golden_hour');
    expect(state.isGoldenHour).toBe(true);
    expect(state.sunDirection.length()).toBeCloseTo(1.0, 6);
  });
});

describe('horizon-occlusion terrain sun raymarcher', () => {
  it('blocks a low sun behind a terrain ridge and provides a 1.0 deg soft edge', () => {
    const hidden = computeHorizonVisibilityFromSamples(2.0, 1.0, [
      [100.0, 12.0],
      [200.0, 4.0],
    ]);
    expect(hidden.sampleCount).toBe(2);
    expect(hidden.horizonElevationDeg).toBeGreaterThan(5.0);
    expect(hidden.visibility).toBe(0);

    const clear = computeHorizonVisibilityFromSamples(2.0, 12.0, [
      [100.0, 12.0],
      [200.0, 4.0],
    ]);
    expect(clear.visibility).toBe(1);

    const soft = computeHorizonVisibilityFromSamples(0.0, 5.2, [[100.0, 8.748867]]);
    expect(soft.visibility).toBeGreaterThan(0);
    expect(soft.visibility).toBeLessThan(1);
    expect(TERRAIN_HORIZON_SOFT_EDGE_DEG).toBe(1.0);
  });

  it('raymarches 1600x1600 m heightfield along sun azimuth at 4 m steps', () => {
    const res = 65;
    const heights = new Float32Array(res * res);
    const eastRidgeMinX = 150;
    const eastRidgeMaxX = 250;
    const eastRidgeHeightM = 120;
    for (let z = 0; z < res; z++) {
      for (let x = 0; x < res; x++) {
        const worldX = -800 + (x / (res - 1)) * 1600;
        if (worldX >= eastRidgeMinX && worldX <= eastRidgeMaxX) {
          heights[z * res + x] = eastRidgeHeightM;
        }
      }
    }
    const field: TerrainHeightfieldAuthority = {
      originXzM: [-800, -800],
      extentM: [1600, 1600],
      resolution: [res, res],
      heights,
    };

    const occluded = raymarchTerrainHorizonOcclusion(
      { x: 0, y: 2, z: 0 },
      { x: 1, y: 0.1, z: 0 },
      6.0,
      field,
      4.0,
    );
    expect(occluded.sampleCount).toBeGreaterThan(100);
    expect(occluded.horizonElevationDeg).toBeGreaterThan(20);
    expect(occluded.visibility).toBe(0);

    const unoccluded = raymarchTerrainHorizonOcclusion(
      { x: 0, y: 2, z: 0 },
      { x: -1, y: 0.1, z: 0 },
      6.0,
      field,
      4.0,
    );
    expect(unoccluded.visibility).toBe(1);
  });
});

describe('SkyProfile -> AtmosphereParameters scaling adapter', () => {
  it('scales radii, albedo, angular radius, Rayleigh/Mie/absorption & calls update()', () => {
    let updated = 0;

    const params: AtmosphereParametersLike & {
      groundAlbedo: ReturnType<typeof createMockScatteringVector>;
      rayleighScattering: ReturnType<typeof createMockScatteringVector>;
      mieScattering: ReturnType<typeof createMockScatteringVector>;
      mieExtinction: ReturnType<typeof createMockScatteringVector>;
      absorptionExtinction: ReturnType<typeof createMockScatteringVector>;
    } = {
      bottomRadius: 0,
      topRadius: 0,
      sunAngularRadius: 0,
      groundAlbedo: createMockScatteringVector(),
      rayleighScattering: createMockScatteringVector(),
      mieScattering: createMockScatteringVector(),
      mieExtinction: createMockScatteringVector(),
      absorptionExtinction: createMockScatteringVector(),
      update() {
        updated++;
      },
    };

    const sky = DEFAULT_ENVIRONMENT_CATALOG.sky.default;
    applySkyProfileToAtmosphereParameters(sky, params);

    expect(updated).toBe(1);
    expect(params.bottomRadius).toBe(6_360_000);
    expect(params.topRadius).toBe(6_460_000);
    expect(params.groundAlbedo.x).toBeCloseTo(0.3, 6);
    expect(params.sunAngularRadius).toBeCloseTo(sky.sunDiskAngularSize * 0.5, 8);

    const rayleighFactor = sky.rayleighMultiplier * sky.mediumDensityMultiplier;
    const mieFactor = sky.mieMultiplier * sky.mediumDensityMultiplier;

    expect(params.rayleighScattering.x).toBeCloseTo(
      DEFAULT_ATMOSPHERE_SCATTERING.rayleighScattering[0] * rayleighFactor,
      12,
    );
    expect(params.rayleighScattering.z).toBeCloseTo(
      DEFAULT_ATMOSPHERE_SCATTERING.rayleighScattering[2] * rayleighFactor,
      12,
    );
    expect(params.mieScattering.x).toBeCloseTo(
      DEFAULT_ATMOSPHERE_SCATTERING.mieScattering[0] * mieFactor,
      12,
    );
    expect(params.mieExtinction.x).toBeCloseTo(
      DEFAULT_ATMOSPHERE_SCATTERING.mieExtinction[0] * mieFactor,
      12,
    );
    expect(params.absorptionExtinction.y).toBeCloseTo(
      DEFAULT_ATMOSPHERE_SCATTERING.absorptionExtinction[1] * sky.mediumDensityMultiplier,
      12,
    );
  });
});

describe('AtmosphereSystem background, AerialPerspective & cloud shadow wiring', () => {
  it('assigns scene.backgroundNode, strips skyNode from AerialPerspectiveNode, and wires sunLight.colorNode', () => {
    const renderer = createFakeAtmosphereRenderer();
    const scene = new Scene();
    const camera = new PerspectiveCamera(55, 1, 0.1, 2500);

    const system = new AtmosphereSystem({
      renderer,
      scene,
      camera,
      quality: resolveQualityPolicy('low'),
    });

    expect(scene.backgroundNode).not.toBeNull();
    expect(renderer.contextNode).not.toBeNull();
    const bgNode = scene.backgroundNode;
    if (!bgNode) {
      throw new Error('Expected scene.backgroundNode to be assigned.');
    }
    const initialBgCacheKey = bgNode.getCacheKey(true);
    const wrappedSkyNode = (
      bgNode as typeof bgNode & { node?: { sunNode?: Record<string, unknown> } }
    ).node;
    if (wrappedSkyNode?.sunNode) {
      wrappedSkyNode.sunNode['rayDirectionECEF'] = vec3(0, 1, 0);
    }
    expect(bgNode.getCacheKey(true)).toBe(initialBgCacheKey);

    const apNode = system.createAerialPerspectiveNode(vec4(1, 1, 1, 1), float(0.5), vec3(0, 1, 0));
    expect(apNode.skyNode).not.toBeNull();
    expect((apNode.skyNode as { showStars?: boolean } | null)?.showStars).toBe(false);
    expect(apNode.lighting).toBe(false);

    const sunColorNode = system.sunLight.colorNode;
    if (!sunColorNode) {
      throw new Error('Expected AtmosphereSystem to assign sunLight.colorNode.');
    }
    const keyBefore = sunColorNode.getCacheKey();
    system.setCloudShadowNode((_worldPos) => float(0.4));
    const keyAfter = sunColorNode.getCacheKey();
    expect(keyAfter).not.toBe(keyBefore);

    system.setCloudShadowNode(null);
    expect(sunColorNode.getCacheKey()).not.toBe(keyAfter);

    apNode.dispose();
    system.dispose();
    expect(scene.backgroundNode).toBeNull();
  });

  it('keeps global sunLight active inside local mountain shadows and avoids castShadow recompilation flips across day/night', () => {
    const renderer = createFakeAtmosphereRenderer();
    const scene = new Scene();
    const camera = new PerspectiveCamera(55, 1, 0.1, 2500);
    const system = new AtmosphereSystem({
      renderer,
      scene,
      camera,
      quality: resolveQualityPolicy('low'),
      initialTime: 0.72,
    });

    const res = 65;
    const heights = new Float32Array(res * res).fill(260);
    heights[32 * res + 32] = 0;
    camera.position.set(0, 2, 0);
    system.setTerrainHeightfield({
      originXzM: [-800, -800],
      extentM: [1600, 1600],
      resolution: [res, res],
      heights,
    });

    const shadowed = system.update(0.016);
    expect(system.getHorizonOcclusion().visibility).toBe(0);
    expect(shadowed.finalIlluminanceLux).toBeGreaterThan(10_000);
    expect(system.sunLight.intensity).toBeGreaterThan(0.4);
    expect(system.sunLight.castShadow).toBe(true);
    expect(system.sunLight.shadow.camera.far).toBeGreaterThanOrEqual(3000);

    system.setNormalizedTime(0.0);
    system.update(0.016);
    expect(system.sunLight.intensity).toBeGreaterThan(0);
    expect(system.sunLight.castShadow).toBe(true);
    expect(system.getActiveShadowKeyLight().isLunar).toBe(true);
    expect(system.getCelestialLightRadiance().sunRgb[0]).toBe(0);
    expect(system.getCelestialLightRadiance().moonRgb[2]).toBeGreaterThan(0);

    system.setLookOverride({ enabled: true, moonElevationOffsetDeg: -60 });
    system.update(0.016);
    expect(system.sunLight.intensity).toBe(0);
    expect(system.sunLight.castShadow).toBe(true);
    expect(system.getActiveShadowKeyLight().isLunar).toBe(false);

    system.dispose();
  });
});
