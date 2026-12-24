import { DEFAULT_ENVIRONMENT_CATALOG } from '@free-world/shared';
import type { CloudProfile } from '@free-world/shared';
import type { CloudLightingSummary } from '../atmosphere/atmosphere-system';

export const CLOUD_TEMPORAL_JITTER_PERIOD = 16;
export const CLOUD_SUMMARY_INTERVAL_SECONDS = 0.25;
export const CLOUD_WIND_SHEAR_REFERENCE_SECONDS = 90;

export const CLOUD_TEMPORAL_JITTER_SEQUENCE: readonly (readonly [number, number])[] = [
  [0.0, -1.0 / 6.0],
  [-0.25, 1.0 / 6.0],
  [0.25, -0.388_888_9],
  [-0.375, -0.055_555_56],
  [0.125, 0.277_777_8],
  [-0.125, -0.277_777_8],
  [0.375, 0.055_555_56],
  [-0.4375, 0.388_888_9],
  [0.0625, -0.462_962_96],
  [-0.1875, -0.129_629_63],
  [0.3125, 0.203_703_7],
  [-0.3125, -0.351_851_85],
  [0.1875, -0.018_518_52],
  [-0.0625, 0.314_814_8],
  [0.4375, -0.240_740_75],
  [-0.46875, 0.092_592_6],
];

export const CLOUD_SPARSE_PHASE_SEQUENCE: readonly number[] = [
  0, 2, 1, 6, 4, 3, 5, 7, 0, 6, 1, 2, 4, 7, 5, 3,
];

export const CLOUD_BLUE_NOISE_FRAME_OFFSETS: readonly (readonly [number, number])[] = [
  [5, 11],
  [69, 75],
  [5, 75],
  [69, 11],
  [37, 43],
  [101, 107],
  [37, 107],
  [101, 43],
  [5, 43],
  [69, 107],
  [5, 107],
  [69, 43],
  [37, 11],
  [101, 75],
  [37, 75],
  [101, 11],
];

export function cloudTemporalJitterIndex(frameIndex: number): number {
  const safe = Number.isFinite(frameIndex) ? Math.trunc(frameIndex) : 0;
  return (
    ((safe % CLOUD_TEMPORAL_JITTER_PERIOD) + CLOUD_TEMPORAL_JITTER_PERIOD) %
    CLOUD_TEMPORAL_JITTER_PERIOD
  );
}

export function cloudTemporalJitter(frameIndex: number): readonly [number, number] {
  const jitter = CLOUD_TEMPORAL_JITTER_SEQUENCE[cloudTemporalJitterIndex(frameIndex)];
  if (!jitter) {
    throw new Error('Cloud temporal jitter index out of bounds.');
  }
  return jitter;
}

export function cloudSparsePhase(frameIndex: number): number {
  const phase = CLOUD_SPARSE_PHASE_SEQUENCE[cloudTemporalJitterIndex(frameIndex)];
  if (phase === undefined) {
    throw new Error('Cloud sparse phase index out of bounds.');
  }
  return phase;
}

export function cloudSparsePixelPhase(x: number, y: number): number {
  return (x & 1) + 2 * ((x + y) & 3);
}

export function cloudBlueNoiseFrameOffset(frameIndex: number): readonly [number, number] {
  const offset = CLOUD_BLUE_NOISE_FRAME_OFFSETS[cloudTemporalJitterIndex(frameIndex)];
  if (!offset) {
    throw new Error('Cloud blue-noise offset index out of bounds.');
  }
  return offset;
}

export function cloudBlueNoiseTemporalSample(rank: number, frameIndex: number): number {
  const permutation = (cloudTemporalJitterIndex(frameIndex) * 5) % CLOUD_TEMPORAL_JITTER_PERIOD;
  const normalizedRank = Math.min(255, Math.max(0, rank)) / 255;
  const sum = normalizedRank + (permutation + 0.5) / CLOUD_TEMPORAL_JITTER_PERIOD;
  const rotated = sum - Math.floor(sum);
  return 0.05 + rotated * 0.9;
}

function finiteClamped(value: number, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function finiteVec2(
  value: readonly [number, number],
  fallback: readonly [number, number],
  min = -10_000,
  max = 10_000,
): [number, number] {
  return [
    finiteClamped(value[0], fallback[0], min, max),
    finiteClamped(value[1], fallback[1], min, max),
  ];
}

function finiteVec3(
  value: readonly [number, number, number],
  fallback: readonly [number, number, number],
  min = 0,
  max = 4,
): [number, number, number] {
  return [
    finiteClamped(value[0], fallback[0], min, max),
    finiteClamped(value[1], fallback[1], min, max),
    finiteClamped(value[2], fallback[2], min, max),
  ];
}

export function sanitizeCloudProfile(profile: CloudProfile): CloudProfile {
  const defaults = DEFAULT_ENVIRONMENT_CATALOG.clouds.fair;
  const baseHeightM = finiteClamped(profile.baseHeightM, defaults.baseHeightM, 0, 20_000);
  const topHeightM = finiteClamped(
    profile.topHeightM,
    defaults.topHeightM,
    baseHeightM + 1,
    30_000,
  );
  return {
    viewMode: profile.viewMode,
    seed: Number.isFinite(profile.seed)
      ? Math.max(0, Math.trunc(profile.seed)) >>> 0
      : defaults.seed,
    coverage: finiteClamped(profile.coverage, defaults.coverage, 0, 1),
    density: finiteClamped(profile.density, defaults.density, 0, 4),
    cloudTypeMix: finiteClamped(profile.cloudTypeMix, defaults.cloudTypeMix, 0, 1),
    baseHeightM,
    topHeightM,
    baseFadeFraction: finiteClamped(profile.baseFadeFraction, defaults.baseFadeFraction, 0, 1),
    topFadeFraction: finiteClamped(profile.topFadeFraction, defaults.topFadeFraction, 0, 1),
    weatherScaleM: finiteClamped(profile.weatherScaleM, defaults.weatherScaleM, 100, 1_000_000),
    shapeScaleM: finiteClamped(profile.shapeScaleM, defaults.shapeScaleM, 50, 250_000),
    detailScaleM: finiteClamped(profile.detailScaleM, defaults.detailScaleM, 10, 50_000),
    weatherOffsetM: finiteVec2(
      profile.weatherOffsetM,
      defaults.weatherOffsetM,
      -1_000_000,
      1_000_000,
    ),
    weatherWindMps: finiteVec2(profile.weatherWindMps, defaults.weatherWindMps, -500, 500),
    shapeWindMps: finiteVec2(profile.shapeWindMps, defaults.shapeWindMps, -500, 500),
    detailWindMps: finiteVec2(profile.detailWindMps, defaults.detailWindMps, -500, 500),
    windShearMps: finiteVec2(profile.windShearMps, defaults.windShearMps, -500, 500),
    evolutionPerSecond: finiteClamped(
      profile.evolutionPerSecond,
      defaults.evolutionPerSecond,
      -1,
      1,
    ),
    selfShadowStrength: finiteClamped(
      profile.selfShadowStrength,
      defaults.selfShadowStrength,
      0,
      1,
    ),
    colorTint: finiteVec3(profile.colorTint, defaults.colorTint, 0, 4),
    brightness: finiteClamped(profile.brightness, defaults.brightness, 0, 4),
    contrast: finiteClamped(profile.contrast, defaults.contrast, 0, 4),
    groundShadowStrength: finiteClamped(
      profile.groundShadowStrength,
      defaults.groundShadowStrength,
      0,
      1,
    ),
    groundShadowContrast: finiteClamped(
      profile.groundShadowContrast,
      defaults.groundShadowContrast,
      0,
      4,
    ),
    groundShadowSoftness: finiteClamped(
      profile.groundShadowSoftness,
      defaults.groundShadowSoftness,
      0,
      1,
    ),
    transitionDurationSeconds: finiteClamped(
      profile.transitionDurationSeconds,
      defaults.transitionDurationSeconds,
      0,
      120,
    ),
  };
}

export function interpolateCloudProfile(
  source: CloudProfile,
  target: CloudProfile,
  progress: number,
): CloudProfile {
  const t = finiteClamped(progress, 0, 0, 1);
  const lerp = (a: number, b: number) => a + (b - a) * t;
  const lerp2 = (a: readonly [number, number], b: readonly [number, number]): [number, number] => [
    lerp(a[0], b[0]),
    lerp(a[1], b[1]),
  ];
  const lerp3 = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
  ): [number, number, number] => [lerp(a[0], b[0]), lerp(a[1], b[1]), lerp(a[2], b[2])];

  return {
    viewMode: t >= 1 ? target.viewMode : source.viewMode,
    seed: t >= 1 ? target.seed : source.seed,
    coverage: lerp(source.coverage, target.coverage),
    density: lerp(source.density, target.density),
    cloudTypeMix: lerp(source.cloudTypeMix, target.cloudTypeMix),
    baseHeightM: lerp(source.baseHeightM, target.baseHeightM),
    topHeightM: lerp(source.topHeightM, target.topHeightM),
    baseFadeFraction: lerp(source.baseFadeFraction, target.baseFadeFraction),
    topFadeFraction: lerp(source.topFadeFraction, target.topFadeFraction),
    weatherScaleM: lerp(source.weatherScaleM, target.weatherScaleM),
    shapeScaleM: lerp(source.shapeScaleM, target.shapeScaleM),
    detailScaleM: lerp(source.detailScaleM, target.detailScaleM),
    weatherOffsetM: lerp2(source.weatherOffsetM, target.weatherOffsetM),
    weatherWindMps: lerp2(source.weatherWindMps, target.weatherWindMps),
    shapeWindMps: lerp2(source.shapeWindMps, target.shapeWindMps),
    detailWindMps: lerp2(source.detailWindMps, target.detailWindMps),
    windShearMps: lerp2(source.windShearMps, target.windShearMps),
    evolutionPerSecond: lerp(source.evolutionPerSecond, target.evolutionPerSecond),
    selfShadowStrength: lerp(source.selfShadowStrength, target.selfShadowStrength),
    colorTint: lerp3(source.colorTint, target.colorTint),
    brightness: lerp(source.brightness, target.brightness),
    contrast: lerp(source.contrast, target.contrast),
    groundShadowStrength: lerp(source.groundShadowStrength, target.groundShadowStrength),
    groundShadowContrast: lerp(source.groundShadowContrast, target.groundShadowContrast),
    groundShadowSoftness: lerp(source.groundShadowSoftness, target.groundShadowSoftness),
    transitionDurationSeconds: lerp(
      source.transitionDurationSeconds,
      target.transitionDurationSeconds,
    ),
  };
}

function rotateLeft13Uint32(value: number): number {
  return ((value << 13) | (value >>> 19)) >>> 0;
}

function seedOffsetXZ(seed: number, salt: number): [number, number] {
  let value = (seed ^ salt) >>> 0;
  value = rotateLeft13Uint32(Math.imul(value, 0x045d9f3b) >>> 0);
  const x = (value & 0x3ff) / 1024;
  value = rotateLeft13Uint32(Math.imul(value, 0x045d9f3b) >>> 0);
  value = rotateLeft13Uint32(Math.imul(value, 0x045d9f3b) >>> 0);
  const z = (value & 0x3ff) / 1024;
  return [x, z];
}

export interface CloudSampleCoordinates {
  weather: [number, number];
  shape: [number, number];
  detail: [number, number];
  windShear: [number, number];
}

export function cloudSampleCoordinates(
  profile: CloudProfile,
  worldOriginXZ: readonly [number, number],
  timeSeconds: number,
): CloudSampleCoordinates {
  const p = sanitizeCloudProfile(profile);
  const time = Number.isFinite(timeSeconds) ? timeSeconds : 0;
  const posX = worldOriginXZ[0];
  const posZ = worldOriginXZ[1];

  const seedWorld = (salt: number, scale: number): [number, number] => {
    const [ox, oz] = seedOffsetXZ(p.seed, salt);
    return [(ox - 0.5) * scale, (oz - 0.5) * scale];
  };

  const [wxSeed, wzSeed] = seedWorld(0x1d87_6c43, p.weatherScaleM);
  const weatherWorldX = posX + p.weatherOffsetM[0] + p.weatherWindMps[0] * time + wxSeed;
  const weatherWorldZ = posZ + p.weatherOffsetM[1] + p.weatherWindMps[1] * time + wzSeed;

  const [sxSeed, szSeed] = seedWorld(0x8b2e_34a1, p.shapeScaleM);
  const shapeWorldX = posX + p.weatherOffsetM[0] + p.shapeWindMps[0] * time + sxSeed;
  const shapeWorldZ = posZ + p.weatherOffsetM[1] + p.shapeWindMps[1] * time + szSeed;

  const evolutionPhase = time * p.evolutionPerSecond;
  const evolX = Math.sin(evolutionPhase * 0.37) * (p.detailScaleM * 0.25);
  const evolZ = (Math.cos(evolutionPhase * 0.23) - 1.0) * (p.detailScaleM * 0.25);

  const [dxSeed, dzSeed] = seedWorld(0xe4c9_0f7d, p.detailScaleM);
  const detailWorldX = posX + p.weatherOffsetM[0] + p.detailWindMps[0] * time + evolX + dxSeed;
  const detailWorldZ = posZ + p.weatherOffsetM[1] + p.detailWindMps[1] * time + evolZ + dzSeed;

  return {
    weather: [weatherWorldX / p.weatherScaleM, weatherWorldZ / p.weatherScaleM],
    shape: [shapeWorldX / p.shapeScaleM, shapeWorldZ / p.shapeScaleM],
    detail: [detailWorldX / p.detailScaleM, detailWorldZ / p.detailScaleM],
    windShear: [
      p.windShearMps[0] * CLOUD_WIND_SHEAR_REFERENCE_SECONDS,
      p.windShearMps[1] * CLOUD_WIND_SHEAR_REFERENCE_SECONDS,
    ],
  };
}

export interface CloudWeatherState {
  sourceName: string;
  targetName: string;
  source: CloudProfile;
  target: CloudProfile;
  elapsedSeconds: number;
  durationSeconds: number;
  transitionSerial: number;
}

export class CloudWeatherController {
  private sourceName: string;
  private targetName: string;
  private source: CloudProfile;
  private target: CloudProfile;
  private elapsedSeconds = 0;
  private durationSeconds = 0;
  private transitionSerial = 0;

  constructor(
    initialName = 'fair',
    initialProfile: CloudProfile = DEFAULT_ENVIRONMENT_CATALOG.clouds[initialName] ??
      DEFAULT_ENVIRONMENT_CATALOG.clouds.fair,
  ) {
    const sanitized = sanitizeCloudProfile(initialProfile);
    this.sourceName = initialName;
    this.targetName = initialName;
    this.source = sanitized;
    this.target = sanitized;
  }

  isTransitioning(): boolean {
    return (
      this.sourceName !== this.targetName &&
      this.durationSeconds > 0 &&
      this.elapsedSeconds < this.durationSeconds
    );
  }

  getProgress(): number {
    if (!this.isTransitioning()) return 1.0;
    return finiteClamped(this.elapsedSeconds / this.durationSeconds, 1.0, 0.0, 1.0);
  }

  requestTransition(
    targetName: string,
    targetProfile: CloudProfile,
    durationSeconds?: number,
  ): void {
    const sanitizedTarget = sanitizeCloudProfile(targetProfile);
    const requestedDuration = durationSeconds ?? sanitizedTarget.transitionDurationSeconds;
    const duration = Number.isFinite(requestedDuration)
      ? Math.min(120, Math.max(0, requestedDuration))
      : 0;

    if (
      this.targetName === targetName &&
      JSON.stringify(this.target) === JSON.stringify(sanitizedTarget)
    ) {
      if (duration === 0 && this.isTransitioning()) {
        this.durationSeconds = 0;
        this.transitionSerial += 1;
        this.complete();
      }
      return;
    }

    if (this.isTransitioning() && this.getProgress() >= 0.5) {
      this.sourceName = this.targetName;
      this.source = this.target;
    }
    this.targetName = targetName;
    this.target = sanitizedTarget;
    this.elapsedSeconds = 0;
    this.durationSeconds = duration;
    this.transitionSerial += 1;
    if (duration === 0) {
      this.complete();
    }
  }

  advance(dt: number): 'idle' | 'advanced' | 'completed' {
    if (!this.isTransitioning()) return 'idle';
    const delta = Number.isFinite(dt) ? Math.max(0, dt) : 0;
    this.elapsedSeconds = Math.min(this.durationSeconds, this.elapsedSeconds + delta);
    if (this.elapsedSeconds >= this.durationSeconds) {
      this.complete();
      return 'completed';
    }
    return 'advanced';
  }

  getEffectiveProfile(): CloudProfile {
    return interpolateCloudProfile(this.source, this.target, this.getProgress());
  }

  getState(): CloudWeatherState {
    return {
      sourceName: this.sourceName,
      targetName: this.targetName,
      source: this.source,
      target: this.target,
      elapsedSeconds: this.elapsedSeconds,
      durationSeconds: this.durationSeconds,
      transitionSerial: this.transitionSerial,
    };
  }

  private complete(): void {
    this.sourceName = this.targetName;
    this.source = this.target;
    this.elapsedSeconds = this.durationSeconds;
  }
}

export interface CloudLightingSummarySnapshot extends CloudLightingSummary {
  coverage: number;
  opticalDensity: number;
  transmittance: number;
  environmentFillMultiplier: number;
  ambientCompensation: number;
  sourceName: string;
  targetName: string;
  transitionProgress: number;
  weatherTransitionSerial: number;
  summaryRevision: number;
}

export function computeCloudLightingSummary(
  weather: CloudWeatherController,
  summaryRevision: number,
): CloudLightingSummarySnapshot {
  const effective = weather.getEffectiveProfile();
  const state = weather.getState();
  const coverage = finiteClamped(effective.coverage, 0, 0, 1);
  const density = finiteClamped(effective.density, 0, 0, 4);
  const opticalDensity = finiteClamped(coverage * density * 2.0, 0, 0, 4);
  const transmittance = finiteClamped(Math.exp(-opticalDensity), 1, 0, 1);
  const environmentFillMultiplier = finiteClamped(0.55 + 0.45 * transmittance, 1, 0.55, 1.0);
  const ambientCompensation = finiteClamped((1.0 - transmittance) * 0.25, 0, 0, 0.25);

  return {
    coverage,
    opticalDensity,
    transmittance,
    environmentFillMultiplier,
    ambientCompensation,
    sourceName: state.sourceName,
    targetName: state.targetName,
    transitionProgress: weather.getProgress(),
    weatherTransitionSerial: state.transitionSerial,
    summaryRevision,
  };
}

export class CloudLightingSummaryTracker {
  private readonly intervalSeconds: number;
  private accumulatorSeconds = 0;
  private nextRevision = 1;
  private latest: CloudLightingSummarySnapshot;

  constructor(
    initialWeather: CloudWeatherController,
    intervalSeconds = CLOUD_SUMMARY_INTERVAL_SECONDS,
  ) {
    this.intervalSeconds =
      Number.isFinite(intervalSeconds) && intervalSeconds > 0
        ? intervalSeconds
        : CLOUD_SUMMARY_INTERVAL_SECONDS;
    this.latest = computeCloudLightingSummary(initialWeather, 0);
  }

  getLatest(): CloudLightingSummarySnapshot {
    return this.latest;
  }

  advance(dt: number, weather: CloudWeatherController): CloudLightingSummarySnapshot | null {
    const delta = Number.isFinite(dt) ? Math.max(0, dt) : 0;
    this.accumulatorSeconds += delta;
    if (this.accumulatorSeconds + 1e-9 < this.intervalSeconds) {
      return null;
    }
    this.accumulatorSeconds = Math.max(0, this.accumulatorSeconds - this.intervalSeconds);
    const revision = this.nextRevision++;
    this.latest = computeCloudLightingSummary(weather, revision);
    return this.latest;
  }
}
