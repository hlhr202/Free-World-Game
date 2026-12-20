import { describe, expect, it } from 'vite-plus/test';
import { DEFAULT_ENVIRONMENT_CATALOG } from '../../data/environment';
import {
  CLOUD_BLUE_NOISE_FRAME_OFFSETS,
  CLOUD_SPARSE_PHASE_SEQUENCE,
  CLOUD_TEMPORAL_JITTER_PERIOD,
  CLOUD_TEMPORAL_JITTER_SEQUENCE,
  CloudLightingSummaryTracker,
  CloudWeatherController,
  cloudBlueNoiseTemporalSample,
  cloudSampleCoordinates,
  cloudSparsePhase,
  cloudSparsePixelPhase,
  cloudTemporalJitter,
  cloudTemporalJitterIndex,
  sanitizeCloudProfile,
} from './cloud-weather';

describe('CloudWeatherController preset transitions & sanitization', () => {
  const clouds = DEFAULT_ENVIRONMENT_CATALOG.clouds;

  it('interpolates clear -> fair -> overcast over transitionDurationSeconds', () => {
    const controller = new CloudWeatherController('clear', clouds.clear!);
    expect(controller.isTransitioning()).toBe(false);
    expect(controller.getEffectiveProfile().coverage).toBeCloseTo(0.2, 5);

    controller.requestTransition('overcast', clouds.overcast!);
    expect(controller.isTransitioning()).toBe(true);
    expect(controller.getState().durationSeconds).toBeCloseTo(
      clouds.overcast!.transitionDurationSeconds,
      5,
    );

    // Advance halfway (4.5 s out of 9.0 s)
    expect(controller.advance(4.5)).toBe('advanced');
    expect(controller.getProgress()).toBeCloseTo(0.5, 5);
    const mid = controller.getEffectiveProfile();
    expect(mid.coverage).toBeCloseTo(0.55, 5);
    expect(mid.density).toBeCloseTo(0.6, 5);
    // Discrete seed stays source until completion
    expect(mid.seed).toBe(clouds.clear!.seed);

    // Complete transition
    expect(controller.advance(4.5)).toBe('completed');
    expect(controller.isTransitioning()).toBe(false);
    expect(controller.getProgress()).toBe(1);
    const end = controller.getEffectiveProfile();
    expect(end.coverage).toBeCloseTo(0.9, 5);
    expect(end.seed).toBe(clouds.overcast!.seed);
  });

  it('sanitizes out-of-range authored fields on the best preset', () => {
    const best = sanitizeCloudProfile(clouds.best!);
    expect(best.cloudTypeMix).toBe(1.0);
    expect(best.baseFadeFraction).toBe(1.0);
    expect(best.topFadeFraction).toBe(1.0);
    expect(best.evolutionPerSecond).toBe(1.0);
    expect(best.groundShadowStrength).toBe(1.0);
    expect(best.groundShadowContrast).toBe(4.0);
    expect(best.groundShadowSoftness).toBe(1.0);
    expect(best.transitionDurationSeconds).toBe(120.0);
  });

  it('advects weather, shape, and detail coordinates with wind and evolution', () => {
    const fair = sanitizeCloudProfile(clouds.fair!);
    const c0 = cloudSampleCoordinates(fair, [0, 0], 0);
    const c1 = cloudSampleCoordinates(fair, [0, 0], 10);

    expect(c1.weather[0] - c0.weather[0]).toBeCloseTo(
      (fair.weatherWindMps[0] * 10) / fair.weatherScaleM,
      7,
    );
    expect(c1.shape[0] - c0.shape[0]).toBeCloseTo(
      (fair.shapeWindMps[0] * 10) / fair.shapeScaleM,
      7,
    );
    expect(c1.windShear[0]).toBeCloseTo(fair.windShearMps[0] * 10, 6);
    expect(c1.detail[0]).not.toBe(c0.detail[0]);
  });
});

describe('Halton(2,3) jitter, blue noise & sparse phase sequence', () => {
  it('keeps 16-frame Halton(2,3) jitter bounded within [-0.5, 0.5]', () => {
    expect(CLOUD_TEMPORAL_JITTER_SEQUENCE).toHaveLength(CLOUD_TEMPORAL_JITTER_PERIOD);
    const seen = new Set<string>();
    for (let i = 0; i < CLOUD_TEMPORAL_JITTER_PERIOD; i++) {
      const [jx, jy] = cloudTemporalJitter(i);
      expect(jx).toBeGreaterThanOrEqual(-0.5);
      expect(jx).toBeLessThanOrEqual(0.5);
      expect(jy).toBeGreaterThanOrEqual(-0.5);
      expect(jy).toBeLessThanOrEqual(0.5);
      seen.add(`${jx.toFixed(6)},${jy.toFixed(6)}`);
    }
    expect(seen.size).toBe(CLOUD_TEMPORAL_JITTER_PERIOD);
    expect(cloudTemporalJitterIndex(-1)).toBe(15);
    expect(cloudTemporalJitterIndex(16)).toBe(0);
  });

  it('covers all 8 sparse lattice cosets in each 8-frame half', () => {
    expect(CLOUD_SPARSE_PHASE_SEQUENCE).toHaveLength(16);
    const firstHalf = new Set(CLOUD_SPARSE_PHASE_SEQUENCE.slice(0, 8));
    const secondHalf = new Set(CLOUD_SPARSE_PHASE_SEQUENCE.slice(8, 16));
    expect(firstHalf.size).toBe(8);
    expect(secondHalf.size).toBe(8);
    for (let phase = 0; phase < 8; phase++) {
      expect(firstHalf.has(phase)).toBe(true);
      expect(secondHalf.has(phase)).toBe(true);
    }

    // Every pixel in an 8x8 tile is shaded exactly twice across 16 frames
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        let hits = 0;
        const pxPhase = cloudSparsePixelPhase(x, y);
        for (let frame = 0; frame < 16; frame++) {
          if (pxPhase === cloudSparsePhase(frame)) hits++;
        }
        expect(hits).toBe(2);
      }
    }
  });

  it('keeps blue noise frame offsets unique and temporal rank samples in [0.05, 0.95]', () => {
    const offsetKeys = new Set(CLOUD_BLUE_NOISE_FRAME_OFFSETS.map(([x, y]) => `${x},${y}`));
    expect(offsetKeys.size).toBe(16);
    for (let f = 0; f < 16; f++) {
      for (const rank of [0, 64, 128, 255]) {
        const s = cloudBlueNoiseTemporalSample(rank, f);
        expect(s).toBeGreaterThanOrEqual(0.05);
        expect(s).toBeLessThanOrEqual(0.95);
      }
    }
  });
});

describe('CloudLightingSummary 4Hz macroscopic transmittance', () => {
  it('computes T = exp(-coverage * density * 2) and updates at 4Hz', () => {
    const fair = DEFAULT_ENVIRONMENT_CATALOG.clouds.fair!;
    const controller = new CloudWeatherController('fair', fair);
    const tracker = new CloudLightingSummaryTracker(controller);

    const initial = tracker.getLatest();
    const expectedOptical = Math.min(4, fair.coverage * fair.density * 2.0);
    const expectedT = Math.exp(-expectedOptical);
    expect(initial.transmittance).toBeCloseTo(expectedT, 6);
    expect(initial.environmentFillMultiplier).toBeCloseTo(0.55 + 0.45 * expectedT, 6);
    expect(initial.ambientCompensation).toBeCloseTo((1 - expectedT) * 0.25, 6);

    // Less than 0.25s should not emit a new summary revision
    expect(tracker.advance(0.1, controller)).toBeNull();
    expect(tracker.advance(0.1, controller)).toBeNull();

    // Crossing 0.25s emits revision 1
    controller.requestTransition('overcast', DEFAULT_ENVIRONMENT_CATALOG.clouds.overcast!, 0);
    const next = tracker.advance(0.05, controller);
    expect(next).not.toBeNull();
    expect(next!.summaryRevision).toBe(1);
    const overcast = DEFAULT_ENVIRONMENT_CATALOG.clouds.overcast!;
    const overcastT = Math.exp(-Math.min(4, overcast.coverage * overcast.density * 2.0));
    expect(next!.transmittance).toBeCloseTo(overcastT, 6);
    expect(next!.environmentFillMultiplier).toBeCloseTo(0.55 + 0.45 * overcastT, 6);
    expect(next!.environmentFillMultiplier).toBeGreaterThanOrEqual(0.55);
    expect(next!.environmentFillMultiplier).toBeLessThanOrEqual(1.0);
  });
});
