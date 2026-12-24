import { describe, expect, it } from 'vite-plus/test';
import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import { computeVolumetricGodRaysFrameState } from './volumetric-god-rays';

function createLookingCamera(targetDir: Vector3): PerspectiveCamera {
  const camera = new PerspectiveCamera(55, 16 / 9, 0.1, 4000);
  camera.position.set(0, 20, 0);
  camera.lookAt(
    camera.position.x + targetDir.x * 100,
    camera.position.y + targetDir.y * 100,
    camera.position.z + targetDir.z * 100,
  );
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
}

const BASE_DAY_CELESTIAL = {
  sunDirection: new Vector3(0.4, 0.6, -0.7).normalize(),
  sunElevationDeg: 38.0,
  sunHorizonVisibility: 1.0,
  illuminanceMultiplier: 1.0,
  solarTint: [1.0, 0.98, 0.94] as [number, number, number],
  moonDirection: new Vector3(-0.4, -0.6, 0.7).normalize(),
  moonHorizonVisibility: 0.0,
  moonPhase: 1.0,
  moonTint: [0.5, 0.76, 1.0] as [number, number, number],
  finalMoonIlluminanceLux: 0.0,
};

const BASE_NIGHT_CELESTIAL = {
  sunDirection: new Vector3(0.0, -0.6, 0.8).normalize(),
  sunElevationDeg: -36.0,
  sunHorizonVisibility: 0.0,
  illuminanceMultiplier: 0.0,
  solarTint: [1.0, 0.34, 0.12] as [number, number, number],
  moonDirection: new Vector3(0.0, 0.65, -0.76).normalize(),
  moonHorizonVisibility: 1.0,
  moonPhase: 1.0,
  moonTint: [0.48, 0.74, 1.0] as [number, number, number],
  finalMoonIlluminanceLux: 0.4,
};

describe('computeVolumetricGodRaysFrameState', () => {
  it('activates warm golden sun shafts more strongly at low sun elevation than at midday', () => {
    const sunDir = BASE_DAY_CELESTIAL.sunDirection;
    const camera = createLookingCamera(sunDir);

    const midday = computeVolumetricGodRaysFrameState({
      camera,
      celestial: BASE_DAY_CELESTIAL,
      viewportAspect: 16 / 9,
      exposureScale: 1.0,
      elapsedSeconds: 1.0,
      qualityTier: 'high',
    });
    const goldenHour = computeVolumetricGodRaysFrameState({
      camera,
      celestial: {
        ...BASE_DAY_CELESTIAL,
        sunElevationDeg: 8.0,
        solarTint: [1.0, 0.62, 0.18],
      },
      viewportAspect: 16 / 9,
      exposureScale: 1.8,
      elapsedSeconds: 1.0,
      qualityTier: 'high',
    });

    expect(midday.activeSource).toBe('sun');
    expect(midday.moonBlend).toBe(0);
    expect(goldenHour.activeSource).toBe('sun');
    expect(goldenHour.activeIntensity).toBeGreaterThan(midday.activeIntensity);
    expect(goldenHour.shaftColorRgb[0]).toBeGreaterThan(goldenHour.shaftColorRgb[2]);
    expect(goldenHour.exposureInverseScale).toBeCloseTo(1 / 1.8, 4);
  });

  it('activates cool silver-blue moonlight shafts at night and scales with moon phase', () => {
    const moonDir = BASE_NIGHT_CELESTIAL.moonDirection;
    const camera = createLookingCamera(moonDir);

    const fullMoon = computeVolumetricGodRaysFrameState({
      camera,
      celestial: BASE_NIGHT_CELESTIAL,
      viewportAspect: 16 / 9,
      exposureScale: 2.8,
      elapsedSeconds: 2.0,
      qualityTier: 'high',
    });
    const newMoon = computeVolumetricGodRaysFrameState({
      camera,
      celestial: {
        ...BASE_NIGHT_CELESTIAL,
        moonPhase: 0.04,
      },
      viewportAspect: 16 / 9,
      exposureScale: 2.8,
      elapsedSeconds: 2.0,
      qualityTier: 'high',
    });

    expect(fullMoon.activeSource).toBe('moon');
    expect(fullMoon.moonBlend).toBe(1);
    expect(fullMoon.activeIntensity).toBeGreaterThan(0.2);
    expect(fullMoon.shaftColorRgb[2]).toBeGreaterThan(fullMoon.shaftColorRgb[0]);
    expect(fullMoon.phaseG).toBeGreaterThanOrEqual(0.8);
    expect(newMoon.activeSource).toBe('none');
    expect(newMoon.activeIntensity).toBe(0);
  });

  it('stays active for slightly off-screen light sources and disables cleanly when looking away', () => {
    const sunDir = new Vector3(0.0, 0.35, -0.937).normalize();
    const obliqueCamera = createLookingCamera(new Vector3(0.58, 0.2, -0.79).normalize());
    const oppositeCamera = createLookingCamera(new Vector3(0.0, 0.2, 0.98).normalize());

    const obliqueState = computeVolumetricGodRaysFrameState({
      camera: obliqueCamera,
      celestial: { ...BASE_DAY_CELESTIAL, sunDirection: sunDir, sunElevationDeg: 14.0 },
      viewportAspect: 16 / 9,
      exposureScale: 1.2,
      elapsedSeconds: 0.5,
      qualityTier: 'balanced',
    });
    const awayState = computeVolumetricGodRaysFrameState({
      camera: oppositeCamera,
      celestial: { ...BASE_DAY_CELESTIAL, sunDirection: sunDir, sunElevationDeg: 14.0 },
      viewportAspect: 16 / 9,
      exposureScale: 1.2,
      elapsedSeconds: 0.5,
      qualityTier: 'balanced',
    });

    expect(obliqueState.activeSource).toBe('sun');
    expect(obliqueState.activeIntensity).toBeGreaterThan(0);
    expect(awayState.activeSource).toBe('none');
    expect(awayState.activeIntensity).toBe(0);
  });
});
