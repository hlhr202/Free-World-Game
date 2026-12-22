import { Vector3 } from 'three/webgpu';
import { DEFAULT_ENVIRONMENT_CATALOG } from '@free-world/shared';
import type { SkyProfile, TimeOfDayProfile, TimeOfDaySample } from '@free-world/shared';

export type Vec3Tuple = [number, number, number];

const MAX_ARTISTIC_ILLUMINANCE_MULTIPLIER = 2.0;
const MAX_MOON_ILLUMINANCE_LUX = 2.0;
const HORIZON_FADE_END_DEG = 3.0;
const ANCHOR_MATCH_EPSILON = 1e-4;
const DEG_TO_RAD = Math.PI / 180;
const CLEAN_AIR_MIE_ANISOTROPY_G = 0.92;
const BRUNETON_EV100_LUMINANCE_SCALE = (1 / 75480) * 5.2;

export const DEFAULT_ATMOSPHERE_SCATTERING = {
  rayleighScattering: [0.000005802, 0.000013558, 0.0000331] as Vec3Tuple,
  mieScattering: [0.000003996, 0.000003996, 0.000003996] as Vec3Tuple,
  mieExtinction: [0.00000444, 0.00000444, 0.00000444] as Vec3Tuple,
  absorptionExtinction: [0.00000065, 0.000001881, 0.000000085] as Vec3Tuple,
};

export interface AtmosphereParametersLike {
  bottomRadius: number;
  topRadius: number;
  sunAngularRadius: number;
  miePhaseFunctionG?: number | undefined;
  luminanceScale?: number | undefined;
  groundAlbedo: { setScalar(s: number): unknown };
  rayleighScattering: { set(x: number, y: number, z: number): unknown };
  mieScattering: { set(x: number, y: number, z: number): unknown };
  mieExtinction: { set(x: number, y: number, z: number): unknown };
  absorptionExtinction: { set(x: number, y: number, z: number): unknown };
  update(): unknown;
}

export interface EnvironmentLookOverride {
  enabled: boolean;
  sunIlluminanceMultiplier?: number | undefined;
  sunTintMultiplier?: Vec3Tuple | undefined;
  sunElevationOffsetDeg?: number | undefined;
  sunAzimuthOffsetDeg?: number | undefined;
  moonIlluminanceMultiplier?: number | undefined;
  moonTintMultiplier?: Vec3Tuple | undefined;
  moonElevationOffsetDeg?: number | undefined;
  moonAzimuthOffsetDeg?: number | undefined;
  iblIntensityMultiplier?: number | undefined;
  ambientIntensityMultiplier?: number | undefined;
  fogDensityMultiplier?: number | undefined;
  exposureCompensationEv?: number | undefined;
  gradingTemperatureOffset?: number | undefined;
  gradingTintOffset?: number | undefined;
  gradingSaturationMultiplier?: number | undefined;
  bloomIntensityMultiplier?: number | undefined;
}

export interface CelestialLightingState {
  normalizedTime: number;
  activeAnchor: string | null;
  isGoldenHour: boolean;
  sunDirection: Vector3;
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  sunHorizonVisibility: number;
  rawIlluminanceLux: number;
  illuminanceMultiplier: number;
  finalIlluminanceLux: number;
  solarTint: Vec3Tuple;
  moonDirection: Vector3;
  moonElevationDeg: number;
  moonAzimuthDeg: number;
  moonHorizonVisibility: number;
  moonPhase: number;
  moonTint: Vec3Tuple;
  finalMoonIlluminanceLux: number;
  exposureEv100: number;
  iblIntensity: number;
  cloudFillMultiplier: number;
  ambientIntensity: number;
  ambientFallbackColor: Vec3Tuple;
  ambientFallbackBrightness: number;
  fogDensity: number;
  farBoundaryTransmittance: number;
  bloomIntensity: number;
  gradingTemperature: number;
  gradingTint: number;
  gradingSaturation: number;
}

export interface DeriveCelestialOptions {
  cloudFillMultiplier?: number | undefined;
  ambientCompensation?: number | undefined;
  terrainHorizonVisibility?: number | undefined;
  lookOverride?: Partial<EnvironmentLookOverride> | undefined;
}

export const clamp = (v: number, min: number, max: number): number =>
  Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min;
export function wrapNormalizedTime(t: number): number {
  if (!Number.isFinite(t)) return 0.25;
  const wrapped = ((t % 1) + 1) % 1;
  return wrapped >= 1 || Object.is(wrapped, -0) ? 0 : wrapped;
}
export function wrapAzimuthDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped >= 360 || Object.is(wrapped, -0) ? 0 : wrapped;
}
export const applySmoothStep = (t: number): number => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};
export const applyCubicInOut = (t: number): number => {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
export const applyEasing = (easing: 'Linear' | 'CubicInOut', t: number): number =>
  easing === 'CubicInOut' ? applyCubicInOut(t) : clamp(t, 0, 1);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const lerpVec3Tuple = (a: Vec3Tuple, b: Vec3Tuple, t: number): Vec3Tuple => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];
export const shortestAngleDeltaDeg = (a: number, b: number): number =>
  ((((b - a + 180) % 360) + 360) % 360) - 180;
export const lerpAngleDeg = (a: number, b: number, t: number): number =>
  wrapAzimuthDeg(a + shortestAngleDeltaDeg(a, b) * t);
export function shortestCycleDelta(fromTime: number, toTime: number): number {
  const forward = wrapNormalizedTime(toTime - fromTime);
  return forward > 0.5 ? forward - 1 : forward;
}
export const cyclicDistance = (a: number, b: number): number => Math.abs(shortestCycleDelta(a, b));
export function celestialDirection(
  elevationDeg: number,
  azimuthDeg: number,
  out = new Vector3(),
): Vector3 {
  const elev = elevationDeg * DEG_TO_RAD;
  const azim = azimuthDeg * DEG_TO_RAD;
  const horiz = Math.cos(elev);
  out.set(horiz * Math.sin(azim), Math.sin(elev), horiz * Math.cos(azim));
  return out.lengthSq() > 0 ? out.normalize() : out;
}
export const geometricHorizonVisibility = (elevationDeg: number): number =>
  Number.isFinite(elevationDeg) && elevationDeg > 0
    ? applySmoothStep(elevationDeg / HORIZON_FADE_END_DEG)
    : 0;

export function interpolateTimeOfDaySample(
  a: TimeOfDaySample,
  b: TimeOfDaySample,
  amount: number,
): TimeOfDaySample {
  const t = clamp(amount, 0, 1);
  const blendScalar = (x: number, y: number) => x + (y - x) * t;
  return {
    sunElevationDeg: blendScalar(a.sunElevationDeg, b.sunElevationDeg),
    sunAzimuthDeg: lerpAngleDeg(a.sunAzimuthDeg, b.sunAzimuthDeg, t),
    illuminanceMultiplier: blendScalar(a.illuminanceMultiplier, b.illuminanceMultiplier),
    solarTint: lerpVec3Tuple(a.solarTint, b.solarTint, t),
    moon: {
      elevationDeg: blendScalar(a.moon.elevationDeg, b.moon.elevationDeg),
      azimuthDeg: lerpAngleDeg(a.moon.azimuthDeg, b.moon.azimuthDeg, t),
      illuminanceLux: blendScalar(a.moon.illuminanceLux, b.moon.illuminanceLux),
      tint: lerpVec3Tuple(a.moon.tint, b.moon.tint, t),
      phase: blendScalar(a.moon.phase, b.moon.phase),
    },
    exposureEv100: blendScalar(a.exposureEv100, b.exposureEv100),
    iblIntensity: blendScalar(a.iblIntensity, b.iblIntensity),
    ambientIntensity: blendScalar(a.ambientIntensity, b.ambientIntensity),
    fogDensity: blendScalar(a.fogDensity, b.fogDensity),
    farBoundaryTransmittance: blendScalar(a.farBoundaryTransmittance, b.farBoundaryTransmittance),
    bloomIntensity: blendScalar(a.bloomIntensity, b.bloomIntensity),
    gradingTemperature: blendScalar(a.gradingTemperature, b.gradingTemperature),
    gradingTint: blendScalar(a.gradingTint, b.gradingTint),
    gradingSaturation: blendScalar(a.gradingSaturation, b.gradingSaturation),
  };
}

export function sampleTimeOfDay(
  profile: TimeOfDayProfile,
  normalizedTime: number,
): TimeOfDaySample {
  const sorted = profile.keyframes.toSorted((a, b) => a.normalizedTime - b.normalizedTime);
  const first = sorted[0];
  if (!first) throw new Error('TimeOfDayProfile must contain at least one keyframe.');
  if (sorted.length === 1) return interpolateTimeOfDaySample(first.sample, first.sample, 0);

  const t = wrapNormalizedTime(normalizedTime);
  let rightIndex = sorted.findIndex((kf) => kf.normalizedTime > t);
  if (rightIndex === -1) rightIndex = 0;
  const left = sorted[rightIndex === 0 ? sorted.length - 1 : rightIndex - 1];
  const right = sorted[rightIndex];
  if (!left || !right) {
    throw new Error('TimeOfDayProfile keyframe lookup out of bounds.');
  }

  const leftTime = left.normalizedTime;
  const rightTime = rightIndex === 0 ? right.normalizedTime + 1 : right.normalizedTime;
  const sampleTime = t < leftTime ? t + 1 : t;
  const linear = clamp((sampleTime - leftTime) / Math.max(1e-6, rightTime - leftTime), 0, 1);
  return interpolateTimeOfDaySample(
    left.sample,
    right.sample,
    profile.interpolation === 'SmoothStep' ? applySmoothStep(linear) : linear,
  );
}

function setScaledVec3(
  target: { set(x: number, y: number, z: number): unknown },
  base: Vec3Tuple,
  scale: number,
): void {
  target.set(base[0] * scale, base[1] * scale, base[2] * scale);
}

export function applySkyProfileToAtmosphereParameters(
  sky: SkyProfile,
  parameters: AtmosphereParametersLike,
  defaults = DEFAULT_ATMOSPHERE_SCATTERING,
): void {
  const innerRadiusKm = clamp(sky.innerRadiusKm, 100, 100_000);
  const outerRadiusKm = clamp(sky.outerRadiusKm, innerRadiusKm + 1, innerRadiusKm + 1_000);
  const density = clamp(sky.mediumDensityMultiplier, 0, 4);
  const rayleigh = clamp(sky.rayleighMultiplier, 0, 4) * density;
  const mie = clamp(sky.mieMultiplier, 0, 4) * density;

  parameters.bottomRadius = innerRadiusKm * 1000;
  parameters.topRadius = outerRadiusKm * 1000;
  parameters.groundAlbedo.setScalar(clamp(sky.groundAlbedo, 0, 1));
  parameters.sunAngularRadius = clamp(sky.sunDiskAngularSize, 0.0001, 0.1) * 0.5;
  setScaledVec3(parameters.rayleighScattering, defaults.rayleighScattering, rayleigh);
  setScaledVec3(parameters.mieScattering, defaults.mieScattering, mie);
  setScaledVec3(parameters.mieExtinction, defaults.mieExtinction, mie);
  setScaledVec3(parameters.absorptionExtinction, defaults.absorptionExtinction, density);
  if ('miePhaseFunctionG' in parameters) {
    parameters.miePhaseFunctionG = CLEAN_AIR_MIE_ANISOTROPY_G;
  }
  if ('luminanceScale' in parameters) {
    parameters.luminanceScale = BRUNETON_EV100_LUMINANCE_SCALE;
  }
  parameters.update();
}

function coupledExposureEv100(
  profile: TimeOfDayProfile,
  sample: TimeOfDaySample,
  lux: number,
): number {
  const ev = sample.exposureEv100;
  if (lux <= 1e-6 || !Number.isFinite(ev)) return ev;
  let cap = 0;
  for (const kf of profile.keyframes) {
    const kLux =
      profile.baseIlluminanceLux *
      clamp(kf.sample.illuminanceMultiplier, 0, MAX_ARTISTIC_ILLUMINANCE_MULTIPLIER) *
      geometricHorizonVisibility(kf.sample.sunElevationDeg);
    const exposureNormalizedLux = kLux * Math.pow(2, -kf.sample.exposureEv100);
    if (Number.isFinite(exposureNormalizedLux) && exposureNormalizedLux > cap) {
      cap = exposureNormalizedLux;
    }
  }
  if (cap <= 1e-6) return ev;
  const currentNormalizedLux = lux * Math.pow(2, -ev);
  return currentNormalizedLux <= cap ? ev : ev + Math.log2(currentNormalizedLux / cap);
}

interface AnchorTransition {
  start: number;
  target: number;
  delta: number;
  duration: number;
  elapsed: number;
}
interface ProfileBlend {
  fromSample: TimeOfDaySample;
  fromLux: number;
  fromColor: Vec3Tuple;
  fromBrightness: number;
  duration: number;
  elapsed: number;
  easing: 'Linear' | 'CubicInOut';
}

const clampZeroToFour = (v: number | undefined, fallback = 1): number => clamp(v ?? fallback, 0, 4);
const scaleTint = (base: Vec3Tuple, mult: Vec3Tuple | undefined): Vec3Tuple =>
  mult
    ? [
        base[0] * clampZeroToFour(mult[0]),
        base[1] * clampZeroToFour(mult[1]),
        base[2] * clampZeroToFour(mult[2]),
      ]
    : [...base];

export class TimeOfDayController {
  private profile: TimeOfDayProfile;
  private normalizedTime: number;
  private cycleEnabled: boolean;
  private playbackRate = 1.0;
  private anchorTransition: AnchorTransition | null = null;
  private profileBlend: ProfileBlend | null = null;

  constructor(profile: TimeOfDayProfile = DEFAULT_ENVIRONMENT_CATALOG.timeOfDay.day) {
    this.profile = profile;
    this.normalizedTime = wrapNormalizedTime(profile.startNormalizedTime);
    this.cycleEnabled = profile.cycleEnabled;
  }

  getProfile = (): TimeOfDayProfile => this.profile;
  getNormalizedTime = (): number => this.normalizedTime;
  isCycleEnabled = (): boolean => this.cycleEnabled;
  setCycleEnabled(enabled: boolean): void {
    this.cycleEnabled = enabled;
  }
  setPlaybackRate(rate: number): void {
    if (Number.isFinite(rate) && rate > 0) this.playbackRate = rate;
  }
  isTransitioning = (): boolean => this.anchorTransition !== null || this.profileBlend !== null;
  scrub(normalizedTime: number): void {
    this.normalizedTime = wrapNormalizedTime(normalizedTime);
    this.anchorTransition = null;
  }

  setProfile(nextProfile: TimeOfDayProfile, immediate = false): void {
    const duration = nextProfile.transitionPolicy.durationSeconds;
    if (immediate || duration <= 0) {
      this.profile = nextProfile;
      this.profileBlend = null;
      return;
    }
    this.profileBlend = {
      fromSample: this.sampleEffective(),
      fromLux: this.profile.baseIlluminanceLux,
      fromColor: [...this.profile.ambientFallbackColor] as Vec3Tuple,
      fromBrightness: this.profile.ambientFallbackBrightness,
      duration,
      elapsed: 0,
      easing: nextProfile.transitionPolicy.easing,
    };
    this.profile = nextProfile;
  }

  transitionToAnchor(anchorName: string, durationSeconds?: number): boolean {
    const anchor = this.profile.anchors.find((a) => a.name === anchorName);
    if (!anchor) return false;
    const target = wrapNormalizedTime(anchor.normalizedTime);
    const duration = durationSeconds ?? this.profile.transitionPolicy.durationSeconds;
    if (!Number.isFinite(duration) || duration <= 0) {
      this.normalizedTime = target;
      this.anchorTransition = null;
      return true;
    }
    this.anchorTransition = {
      start: this.normalizedTime,
      target,
      delta: shortestCycleDelta(this.normalizedTime, target),
      duration,
      elapsed: 0,
    };
    return true;
  }

  update(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    if (this.profileBlend) {
      this.profileBlend.elapsed += dt;
      if (this.profileBlend.elapsed >= this.profileBlend.duration) this.profileBlend = null;
    }
    if (this.anchorTransition) {
      const transition = this.anchorTransition;
      transition.elapsed += dt;
      const progress = clamp(transition.elapsed / transition.duration, 0, 1);
      this.normalizedTime = wrapNormalizedTime(
        transition.start +
          transition.delta * applyEasing(this.profile.transitionPolicy.easing, progress),
      );
      if (progress >= 1) {
        this.normalizedTime = transition.target;
        this.anchorTransition = null;
      }
      return;
    }
    if (this.cycleEnabled) {
      this.normalizedTime = wrapNormalizedTime(
        this.normalizedTime +
          (dt * this.playbackRate) / Math.max(1e-3, this.profile.cycleDurationSeconds),
      );
    }
  }

  sampleEffective(): TimeOfDaySample {
    const target = sampleTimeOfDay(this.profile, this.normalizedTime);
    if (!this.profileBlend) return target;
    const progress = clamp(this.profileBlend.elapsed / this.profileBlend.duration, 0, 1);
    return interpolateTimeOfDaySample(
      this.profileBlend.fromSample,
      target,
      applyEasing(this.profileBlend.easing, progress),
    );
  }

  deriveCelestialState(options: DeriveCelestialOptions = {}): CelestialLightingState {
    const sample = this.sampleEffective();
    const blend = this.profileBlend;
    const blendT = blend
      ? applyEasing(blend.easing, clamp(blend.elapsed / blend.duration, 0, 1))
      : 1;
    const baseLux = blend
      ? lerp(blend.fromLux, this.profile.baseIlluminanceLux, blendT)
      : this.profile.baseIlluminanceLux;
    const ambientColor = blend
      ? lerpVec3Tuple(blend.fromColor, this.profile.ambientFallbackColor, blendT)
      : ([...this.profile.ambientFallbackColor] as Vec3Tuple);
    const ambientBrightness = blend
      ? lerp(blend.fromBrightness, this.profile.ambientFallbackBrightness, blendT)
      : this.profile.ambientFallbackBrightness;

    const look = options.lookOverride?.enabled === true ? options.lookOverride : undefined;
    const sunElev = clamp(
      sample.sunElevationDeg + clamp(look?.sunElevationOffsetDeg ?? 0, -90, 90),
      -90,
      90,
    );
    const sunAzim = wrapAzimuthDeg(sample.sunAzimuthDeg + (look?.sunAzimuthOffsetDeg ?? 0));
    const sunHorizonVis = geometricHorizonVisibility(sunElev);
    const terrainVis = clamp(options.terrainHorizonVisibility ?? 1, 0, 1);
    const artisticMult = clamp(
      sample.illuminanceMultiplier,
      0,
      MAX_ARTISTIC_ILLUMINANCE_MULTIPLIER,
    );
    const finalIlluminanceLux =
      baseLux *
      artisticMult *
      sunHorizonVis *
      terrainVis *
      clamp(look?.sunIlluminanceMultiplier ?? 1, 0, 4);

    const moonElev = clamp(
      sample.moon.elevationDeg + clamp(look?.moonElevationOffsetDeg ?? 0, -90, 90),
      -90,
      90,
    );
    const moonAzim = wrapAzimuthDeg(sample.moon.azimuthDeg + (look?.moonAzimuthOffsetDeg ?? 0));
    const moonHorizonVis = geometricHorizonVisibility(moonElev);
    const moonPhase = clamp(sample.moon.phase, 0, 1);
    const finalMoonIlluminanceLux =
      clamp(sample.moon.illuminanceLux, 0, MAX_MOON_ILLUMINANCE_LUX) *
      moonPhase *
      moonHorizonVis *
      clamp(look?.moonIlluminanceMultiplier ?? 1, 0, 4);

    const iblScale = clamp(look?.iblIntensityMultiplier ?? 1, 0, 4);
    const ambientScale = clamp(look?.ambientIntensityMultiplier ?? 1, 0, 4);
    const baseEv = coupledExposureEv100(
      this.profile,
      sample,
      baseLux * artisticMult * sunHorizonVis,
    );
    const [ghStart, ghEnd] = this.profile.goldenHourInterval;
    const activeAnchor =
      this.profile.anchors.find(
        (a) => cyclicDistance(this.normalizedTime, a.normalizedTime) <= ANCHOR_MATCH_EPSILON,
      )?.name ?? null;
    const isGoldenHour =
      ghStart <= ghEnd
        ? this.normalizedTime >= ghStart && this.normalizedTime <= ghEnd
        : this.normalizedTime >= ghStart || this.normalizedTime <= ghEnd;
    const cloudFill = clamp(options.cloudFillMultiplier ?? 1, 0, 4);
    const ambientComp = clamp(options.ambientCompensation ?? 0, -0.95, 4);

    return {
      normalizedTime: this.normalizedTime,
      activeAnchor,
      isGoldenHour,
      sunDirection: celestialDirection(sunElev, sunAzim),
      sunElevationDeg: sunElev,
      sunAzimuthDeg: sunAzim,
      sunHorizonVisibility: sunHorizonVis,
      rawIlluminanceLux: baseLux,
      illuminanceMultiplier: artisticMult,
      finalIlluminanceLux,
      solarTint: scaleTint(sample.solarTint, look?.sunTintMultiplier),
      moonDirection: celestialDirection(moonElev, moonAzim),
      moonElevationDeg: moonElev,
      moonAzimuthDeg: moonAzim,
      moonHorizonVisibility: moonHorizonVis,
      moonPhase,
      moonTint: scaleTint(sample.moon.tint, look?.moonTintMultiplier),
      finalMoonIlluminanceLux,
      exposureEv100: clamp(baseEv + clamp(look?.exposureCompensationEv ?? 0, -8, 8), -16, 32),
      iblIntensity: clamp(sample.iblIntensity * cloudFill * iblScale, 0, 4),
      cloudFillMultiplier: cloudFill,
      ambientIntensity: clamp(sample.ambientIntensity * ambientScale, 0, 4),
      ambientFallbackColor: ambientColor,
      ambientFallbackBrightness: clamp(
        ambientBrightness *
          clampZeroToFour(sample.ambientIntensity) *
          (1 + ambientComp) *
          ambientScale,
        0,
        1000,
      ),
      fogDensity: clamp(sample.fogDensity * clampZeroToFour(look?.fogDensityMultiplier), 0, 1),
      farBoundaryTransmittance: clamp(sample.farBoundaryTransmittance, 0, 1),
      bloomIntensity: clampZeroToFour(
        sample.bloomIntensity * clampZeroToFour(look?.bloomIntensityMultiplier),
        0,
      ),
      gradingTemperature: clamp(
        sample.gradingTemperature + clamp(look?.gradingTemperatureOffset ?? 0, -1, 1),
        -1,
        1,
      ),
      gradingTint: clamp(sample.gradingTint + clamp(look?.gradingTintOffset ?? 0, -1, 1), -1, 1),
      gradingSaturation: clampZeroToFour(
        sample.gradingSaturation * clampZeroToFour(look?.gradingSaturationMultiplier),
        0,
      ),
    };
  }
}
