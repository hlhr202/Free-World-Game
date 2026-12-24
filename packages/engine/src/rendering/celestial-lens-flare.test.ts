import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vite-plus/test';
import { CelestialLensFlare, computeCelestialFlareFrameState } from './celestial-lens-flare';
import {
  DustVortexSystem,
  MAX_DUST_VORTEX_PARTICLES,
  resolveDustVortexParticleCount,
} from './atmosphere/dust-vortex-system';
import { isSceneObjectReadyForPipelinePrewarm } from './render-pipeline';

function createCameraLookingAt(target: Vector3): PerspectiveCamera {
  const camera = new PerspectiveCamera(55, 16 / 9, 0.25, 32_000);
  camera.position.set(0, 5, 0);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
}

describe('computeCelestialFlareFrameState', () => {
  it('activates sunlight flare when camera faces the daytime sun and zeroes out when facing away', () => {
    const sunDirection = new Vector3(0.4, 0.6, -0.7).normalize();
    const moonDirection = sunDirection.clone().negate();
    const daytimeCelestial = {
      sunDirection,
      sunElevationDeg: 38,
      sunHorizonVisibility: 1,
      illuminanceMultiplier: 1,
      solarTint: [1, 0.96, 0.9] as [number, number, number],
      moonDirection,
      moonHorizonVisibility: 0,
      moonPhase: 1,
      moonTint: [0.7, 0.82, 1] as [number, number, number],
      finalMoonIlluminanceLux: 0,
    };

    const facingSunCam = createCameraLookingAt(
      sunDirection
        .clone()
        .multiplyScalar(50)
        .add(new Vector3(0, 5, 0)),
    );
    const facingState = computeCelestialFlareFrameState({
      camera: facingSunCam,
      celestial: daytimeCelestial,
      horizonVisibility: 1,
      viewportAspect: 16 / 9,
      exposureScale: 1,
      elapsedSeconds: 2.5,
      qualityTier: 'balanced',
    });
    expect(facingState.activeSource).toBe('sun');
    expect(facingState.moonBlend).toBe(0);
    expect(facingState.activeIntensity).toBeGreaterThan(0.5);
    expect(facingState.screenUvX).toBeCloseTo(0.5, 2);
    expect(facingState.screenUvY).toBeCloseTo(0.5, 2);

    const awayCam = createCameraLookingAt(
      moonDirection
        .clone()
        .multiplyScalar(50)
        .add(new Vector3(0, 5, 0)),
    );
    const awayState = computeCelestialFlareFrameState({
      camera: awayCam,
      celestial: daytimeCelestial,
      horizonVisibility: 1,
      viewportAspect: 16 / 9,
      exposureScale: 1,
      elapsedSeconds: 2.5,
      qualityTier: 'balanced',
    });
    expect(awayState.activeSource).toBe('none');
    expect(awayState.activeIntensity).toBe(0);
  });

  it('activates moonlight flare at night with exposure-normalized radiance and cool tint', () => {
    const sunDirection = new Vector3(0, -0.5, 0.866).normalize();
    const moonDirection = new Vector3(0, Math.SQRT1_2, -Math.SQRT1_2).normalize();
    const nightCelestial = {
      sunDirection,
      sunElevationDeg: -18,
      sunHorizonVisibility: 0,
      illuminanceMultiplier: 0,
      solarTint: [1, 1, 1] as [number, number, number],
      moonDirection,
      moonHorizonVisibility: 1,
      moonPhase: 1,
      moonTint: [0.7, 0.82, 1] as [number, number, number],
      finalMoonIlluminanceLux: 0.25,
    };

    const facingMoonCam = createCameraLookingAt(
      moonDirection
        .clone()
        .multiplyScalar(60)
        .add(new Vector3(0, 5, 0)),
    );
    const flare = new CelestialLensFlare();
    const nightState = flare.update({
      camera: facingMoonCam,
      celestial: nightCelestial,
      horizonVisibility: 0,
      viewportAspect: 16 / 9,
      exposureScale: 2.8,
      elapsedSeconds: 4.0,
      qualityTier: 'high',
    });

    expect(nightState.activeSource).toBe('moon');
    expect(nightState.moonBlend).toBe(1);
    expect(nightState.activeIntensity).toBeGreaterThan(0.3);
    expect(nightState.exposureInverseScale).toBeCloseTo(1 / 2.8, 4);
    expect(nightState.coreColorRgb[2]).toBeGreaterThan(nightState.coreColorRgb[0]);
  });
});

describe('DustVortexSystem', () => {
  it('allocates a single post-FXAA depth-tested instanced mesh with tier-scaled particle counts', () => {
    const dustSystem = new DustVortexSystem();
    expect(isSceneObjectReadyForPipelinePrewarm(dustSystem.mesh)).toBe(true);
    expect(dustSystem.mesh.castShadow).toBe(false);
    expect(dustSystem.mesh.receiveShadow).toBe(false);
    expect(dustSystem.material.depthWrite).toBe(false);
    expect(dustSystem.material.toneMapped).toBe(false);
    expect(dustSystem.overlayScene.children).toContain(dustSystem.mesh);

    const camera = createCameraLookingAt(new Vector3(0, 5, -20));
    const celestial = {
      sunDirection: new Vector3(0.5, 0.7, -0.5).normalize(),
      sunElevationDeg: 45,
      sunHorizonVisibility: 1,
      solarTint: [1, 0.98, 0.92] as [number, number, number],
      moonDirection: new Vector3(-0.5, -0.7, 0.5).normalize(),
      moonHorizonVisibility: 0,
      moonPhase: 1,
      moonTint: [0.7, 0.82, 1] as [number, number, number],
    };

    for (const tier of ['low', 'balanced', 'high'] as const) {
      dustSystem.update({
        camera,
        celestial,
        exposureScale: 1,
        elapsedSeconds: 1.5,
        qualityTier: tier,
        focusPosition: [0, 2, -10],
        sampleGroundHeight: () => 1.2,
      });
      const expected = resolveDustVortexParticleCount(tier);
      expect(dustSystem.getActiveParticleCount()).toBe(expected);
      expect(dustSystem.geometry.instanceCount).toBe(expected);
      expect(expected).toBeLessThanOrEqual(MAX_DUST_VORTEX_PARTICLES);
    }

    dustSystem.dispose();
  });
});
