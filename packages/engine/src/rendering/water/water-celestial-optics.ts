import * as atmosphereWebgpu from '@takram/three-atmosphere/webgpu';
import { If, clamp, dot, float, max, mix, pow, select, smoothstep, vec3, vec4 } from 'three/tsl';
import type { Node, Vector3 } from 'three/webgpu';
import {
  evaluateAnalyticWaterSkyAndAerialTSL,
  evaluateDualLayerCausticsTSL,
  safeNormalize3,
} from './water-optical-nodes';

type NF = Node<'float'>;
type N3 = Node<'vec3'>;
type N4 = Node<'vec4'>;
type AtmosphereTransferStruct = {
  get: (field: 'luminance' | 'transmittance') => N3;
};
type AtmosphereTransferFn = (
  camera: N3,
  rayOrPoint: N3,
  shadowLength: NF,
  lightDirection: N3,
) => AtmosphereTransferStruct;

function resolveAtmosphereTransferFn(
  exportName: 'getIndirectLuminance' | 'getIndirectLuminanceToPoint',
): AtmosphereTransferFn | null {
  const descriptor = Object.getOwnPropertyDescriptor(atmosphereWebgpu, exportName);
  const candidate: unknown = descriptor?.value;
  return typeof candidate === 'function' ? (candidate as AtmosphereTransferFn) : null;
}

const atmosphereGetIndirectLuminance = resolveAtmosphereTransferFn('getIndirectLuminance');
const atmosphereGetIndirectLuminanceToPoint = resolveAtmosphereTransferFn(
  'getIndirectLuminanceToPoint',
);

const REC709_LUMA_R = 0.2126;
const REC709_LUMA_G = 0.7152;
const REC709_LUMA_B = 0.0722;
const SOLAR_REFERENCE_INTENSITY = 3.2;
const SOLAR_TWILIGHT_START_DEG = -8.0;
const SOLAR_TWILIGHT_PEAK_DEG = 4.0;
const SOLAR_HIGH_END_DEG = 35.0;
const SOLAR_TWILIGHT_SCATTER_WEIGHT = 0.08;
const SOLAR_HIGH_HORIZON_RGB: readonly [number, number, number] = [0.36, 0.5, 0.76];
const SOLAR_HIGH_ZENITH_RGB: readonly [number, number, number] = [0.12, 0.26, 0.58];
const SOLAR_LOW_ZENITH_RGB: readonly [number, number, number] = [0.1, 0.18, 0.38];
const LUNAR_RAYLEIGH_HORIZON_RGB: readonly [number, number, number] = [0.32, 0.4, 0.54];
const LUNAR_RAYLEIGH_ZENITH_RGB: readonly [number, number, number] = [0.12, 0.18, 0.31];
const LUNAR_HIGH_END_DEG = 30.0;
const STARLIGHT_HORIZON_RGB: readonly [number, number, number] = [0.00014, 0.00018, 0.00028];
const STARLIGHT_ZENITH_RGB: readonly [number, number, number] = [0.00006, 0.0001, 0.00018];
const STARLIGHT_MIN_CLOUD_TRANSMISSION = 0.2;
const SKY_ILLUMINANCE_HORIZON_WEIGHT = 0.55;
const SKY_ILLUMINANCE_ZENITH_WEIGHT = 0.45;
const MOON_HALO_POWER = 36.0;
const MOON_HALO_INTENSITY = 0.45;

export interface WaterCelestialOpticsInput {
  readonly sunDirection: readonly [number, number, number] | Vector3;
  readonly sunElevationDeg: number;
  readonly sunColorRgb: readonly [number, number, number];
  readonly moonDirection: readonly [number, number, number] | Vector3;
  readonly moonElevationDeg: number;
  readonly moonColorRgb: readonly [number, number, number];
  readonly iblIntensity: number;
  readonly cloudFillMultiplier: number;
}

export interface WaterCelestialOpticsOutput {
  readonly sunColor: [number, number, number];
  readonly moonColor: [number, number, number];
  readonly skyHorizonColor: [number, number, number];
  readonly skyZenithColor: [number, number, number];
  readonly skyIlluminanceRgb: [number, number, number];
  readonly skyIlluminanceLuminance: number;
}

function clampUnit(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function smoothstepScalar(edge0: number, edge1: number, x: number): number {
  const t = clampUnit((x - edge0) / Math.max(edge1 - edge0, 1e-6));
  return t * t * (3 - 2 * t);
}

function lerpScalar(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function deriveWaterCelestialOptics(
  input: WaterCelestialOpticsInput,
): WaterCelestialOpticsOutput {
  const sunR = Math.max(0, input.sunColorRgb[0]);
  const sunG = Math.max(0, input.sunColorRgb[1]);
  const sunB = Math.max(0, input.sunColorRgb[2]);
  const moonR = Math.max(0, input.moonColorRgb[0]);
  const moonG = Math.max(0, input.moonColorRgb[1]);
  const moonB = Math.max(0, input.moonColorRgb[2]);
  const safeIbl = Math.max(0, Math.min(4, input.iblIntensity));
  const safeCloudFill = Math.max(0, Math.min(1, input.cloudFillMultiplier));

  const sunLuma = REC709_LUMA_R * sunR + REC709_LUMA_G * sunG + REC709_LUMA_B * sunB;
  const sunHighFactor = smoothstepScalar(0.0, SOLAR_HIGH_END_DEG, input.sunElevationDeg);
  const twilightFactor =
    smoothstepScalar(SOLAR_TWILIGHT_START_DEG, SOLAR_TWILIGHT_PEAK_DEG, input.sunElevationDeg) *
    (1.0 - sunHighFactor);
  const solarDirectScatter =
    Math.min(2.5, sunLuma / SOLAR_REFERENCE_INTENSITY) * (0.35 + 0.65 * sunHighFactor);
  const solarScatterStrength =
    (solarDirectScatter + twilightFactor * SOLAR_TWILIGHT_SCATTER_WEIGHT) * safeIbl;

  const sunPeak = Math.max(sunR, sunG, sunB, 1e-5);
  const normSunR = sunLuma > 1e-5 ? sunR / sunPeak : 1.0;
  const normSunG = sunLuma > 1e-5 ? sunG / sunPeak : 0.72;
  const normSunB = sunLuma > 1e-5 ? sunB / sunPeak : 0.42;
  const lowHorizonR = 0.55 * normSunR;
  const lowHorizonG = 0.42 * normSunG + 0.1;
  const lowHorizonB = 0.32 * normSunB + 0.14;

  const solarHorizonR =
    lerpScalar(lowHorizonR, SOLAR_HIGH_HORIZON_RGB[0], sunHighFactor) * solarScatterStrength;
  const solarHorizonG =
    lerpScalar(lowHorizonG, SOLAR_HIGH_HORIZON_RGB[1], sunHighFactor) * solarScatterStrength;
  const solarHorizonB =
    lerpScalar(lowHorizonB, SOLAR_HIGH_HORIZON_RGB[2], sunHighFactor) * solarScatterStrength;

  const solarZenithR =
    lerpScalar(SOLAR_LOW_ZENITH_RGB[0], SOLAR_HIGH_ZENITH_RGB[0], sunHighFactor) *
    solarScatterStrength;
  const solarZenithG =
    lerpScalar(SOLAR_LOW_ZENITH_RGB[1], SOLAR_HIGH_ZENITH_RGB[1], sunHighFactor) *
    solarScatterStrength;
  const solarZenithB =
    lerpScalar(SOLAR_LOW_ZENITH_RGB[2], SOLAR_HIGH_ZENITH_RGB[2], sunHighFactor) *
    solarScatterStrength;

  const moonElevFactor = smoothstepScalar(0.0, LUNAR_HIGH_END_DEG, input.moonElevationDeg);
  const lunarScatterScale = (0.35 + 0.65 * moonElevFactor) * safeIbl;
  const lunarHorizonR = moonR * LUNAR_RAYLEIGH_HORIZON_RGB[0] * lunarScatterScale;
  const lunarHorizonG = moonG * LUNAR_RAYLEIGH_HORIZON_RGB[1] * lunarScatterScale;
  const lunarHorizonB = moonB * LUNAR_RAYLEIGH_HORIZON_RGB[2] * lunarScatterScale;
  const lunarZenithR = moonR * LUNAR_RAYLEIGH_ZENITH_RGB[0] * lunarScatterScale;
  const lunarZenithG = moonG * LUNAR_RAYLEIGH_ZENITH_RGB[1] * lunarScatterScale;
  const lunarZenithB = moonB * LUNAR_RAYLEIGH_ZENITH_RGB[2] * lunarScatterScale;

  const starlightScale = lerpScalar(STARLIGHT_MIN_CLOUD_TRANSMISSION, 1.0, safeCloudFill);
  const skyHorizonColor: [number, number, number] = [
    solarHorizonR + lunarHorizonR + STARLIGHT_HORIZON_RGB[0] * starlightScale,
    solarHorizonG + lunarHorizonG + STARLIGHT_HORIZON_RGB[1] * starlightScale,
    solarHorizonB + lunarHorizonB + STARLIGHT_HORIZON_RGB[2] * starlightScale,
  ];
  const skyZenithColor: [number, number, number] = [
    solarZenithR + lunarZenithR + STARLIGHT_ZENITH_RGB[0] * starlightScale,
    solarZenithG + lunarZenithG + STARLIGHT_ZENITH_RGB[1] * starlightScale,
    solarZenithB + lunarZenithB + STARLIGHT_ZENITH_RGB[2] * starlightScale,
  ];
  const skyIlluminanceRgb: [number, number, number] = [
    skyHorizonColor[0] * SKY_ILLUMINANCE_HORIZON_WEIGHT +
      skyZenithColor[0] * SKY_ILLUMINANCE_ZENITH_WEIGHT,
    skyHorizonColor[1] * SKY_ILLUMINANCE_HORIZON_WEIGHT +
      skyZenithColor[1] * SKY_ILLUMINANCE_ZENITH_WEIGHT,
    skyHorizonColor[2] * SKY_ILLUMINANCE_HORIZON_WEIGHT +
      skyZenithColor[2] * SKY_ILLUMINANCE_ZENITH_WEIGHT,
  ];
  const skyIlluminanceLuminance =
    REC709_LUMA_R * skyIlluminanceRgb[0] +
    REC709_LUMA_G * skyIlluminanceRgb[1] +
    REC709_LUMA_B * skyIlluminanceRgb[2];

  return {
    sunColor: [sunR, sunG, sunB],
    moonColor: [moonR, moonG, moonB],
    skyHorizonColor,
    skyZenithColor,
    skyIlluminanceRgb,
    skyIlluminanceLuminance,
  };
}

export function evaluateWaterSkyReflectionTSL(options: {
  readonly useAtmosphereContext: boolean;
  readonly cameraPos: N3;
  readonly reflWorldDir: N3;
  readonly viewDistM: NF;
  readonly sunDir: N3;
  readonly sunColor: N3;
  readonly moonDir: N3;
  readonly moonColor: N3;
  readonly skyHorizonColor: N3;
  readonly skyZenithColor: N3;
  readonly worldToEcef: Node<'mat4'>;
  readonly atmosphereMeta: N4;
  readonly sunDirEcef: N3;
  readonly moonDirEcef: N3;
  readonly nightSkyFillWeight: NF;
}): N3 {
  const {
    useAtmosphereContext,
    cameraPos,
    reflWorldDir,
    viewDistM,
    sunDir,
    sunColor,
    moonDir,
    moonColor,
    skyHorizonColor,
    skyZenithColor,
    worldToEcef,
    atmosphereMeta,
    sunDirEcef,
    moonDirEcef,
    nightSkyFillWeight,
  } = options;
  const analyticSky = evaluateAnalyticWaterSkyAndAerialTSL({
    waterRadiance: vec3(0.0),
    reflWorldDir,
    viewDistM,
    sunDir,
    sunColor,
    moonDir,
    moonColor,
    skyHorizonColor,
    skyZenithColor,
  }).fallbackSkyColor;

  if (!useAtmosphereContext || !atmosphereGetIndirectLuminance) {
    return analyticSky;
  }

  const camUnit = worldToEcef.mul(vec4(cameraPos, 1.0)).xyz.mul(atmosphereMeta.x);
  const reflDirEcef = safeNormalize3(
    worldToEcef.mul(vec4(reflWorldDir, 0.0)).xyz,
    vec3(0.0, 0.0, 1.0),
  );
  const skyTransfer = atmosphereGetIndirectLuminance(camUnit, reflDirEcef, float(0.0), sunDirEcef);
  const atmSkyRgb = max(skyTransfer.get('luminance'), vec3(0.0));
  const lunarReflGrad = mix(
    skyHorizonColor,
    skyZenithColor,
    pow(clamp(reflWorldDir.y, float(0.0), float(1.0)), 0.55),
  );
  const moonHalo = pow(max(dot(reflDirEcef, moonDirEcef), float(0.0)), MOON_HALO_POWER).mul(
    smoothstep(float(0.0), float(0.08), moonDir.y),
  );
  const atmWithLunarSky = atmSkyRgb
    .add(lunarReflGrad.mul(nightSkyFillWeight))
    .add(moonColor.mul(moonHalo).mul(MOON_HALO_INTENSITY));
  return select(atmosphereMeta.y.greaterThan(0.5), atmWithLunarSky, analyticSky);
}

export function evaluateWaterAerialCompositeTSL(options: {
  readonly useAtmosphereContext: boolean;
  readonly preAerialWater: N3;
  readonly cameraPos: N3;
  readonly worldPos: N3;
  readonly reflWorldDir: N3;
  readonly viewDistM: NF;
  readonly sunDir: N3;
  readonly sunColor: N3;
  readonly moonDir: N3;
  readonly moonColor: N3;
  readonly skyHorizonColor: N3;
  readonly skyZenithColor: N3;
  readonly worldToEcef: Node<'mat4'>;
  readonly atmosphereMeta: N4;
  readonly sunDirEcef: N3;
  readonly nightSkyFillWeight: NF;
}): N3 {
  const {
    useAtmosphereContext,
    preAerialWater,
    cameraPos,
    worldPos,
    reflWorldDir,
    viewDistM,
    sunDir,
    sunColor,
    moonDir,
    moonColor,
    skyHorizonColor,
    skyZenithColor,
    worldToEcef,
    atmosphereMeta,
    sunDirEcef,
    nightSkyFillWeight,
  } = options;
  const analyticAerial = evaluateAnalyticWaterSkyAndAerialTSL({
    waterRadiance: preAerialWater,
    reflWorldDir,
    viewDistM,
    sunDir,
    sunColor,
    moonDir,
    moonColor,
    skyHorizonColor,
    skyZenithColor,
  }).aerialColor;

  if (!useAtmosphereContext || !atmosphereGetIndirectLuminanceToPoint) {
    return analyticAerial;
  }

  const camUnit = worldToEcef.mul(vec4(cameraPos, 1.0)).xyz.mul(atmosphereMeta.x);
  const pointUnit = worldToEcef.mul(vec4(worldPos, 1.0)).xyz.mul(atmosphereMeta.x);
  const pointTransfer = atmosphereGetIndirectLuminanceToPoint(
    camUnit,
    pointUnit,
    float(0.0),
    sunDirEcef,
  );
  const transmittance = clamp(pointTransfer.get('transmittance'), vec3(0.0), vec3(1.0));
  const inscatter = max(pointTransfer.get('luminance'), vec3(0.0));
  const atmAerial = preAerialWater
    .mul(transmittance)
    .add(inscatter)
    .add(skyHorizonColor.mul(vec3(1.0).sub(transmittance)).mul(nightSkyFillWeight));
  return select(atmosphereMeta.y.greaterThan(0.5), atmAerial, analyticAerial);
}

export function applyDualCelestialCausticsTSL(options: {
  readonly bedRadianceVar: Node<'vec3'> & { mulAssign: (rhs: N3) => unknown };
  readonly bedWorldPos: N3;
  readonly domainBedDepthM: NF;
  readonly sunDir: N3;
  readonly sunColor: N3;
  readonly moonDir: N3;
  readonly moonColor: N3;
  readonly bedShadowVis: NF;
  readonly nearShadowVis: NF;
  readonly causticsScale: NF;
  readonly inDomainWeight: NF;
  readonly elapsed: NF;
  readonly maxFootprintM: NF;
  readonly causticsEnabledFlag: NF;
  readonly bedIsSky: Node<'bool'>;
  readonly isSkirt: Node<'bool'>;
}): void {
  const {
    bedRadianceVar,
    bedWorldPos,
    domainBedDepthM,
    sunDir,
    sunColor,
    moonDir,
    moonColor,
    bedShadowVis,
    nearShadowVis,
    causticsScale,
    inDomainWeight,
    elapsed,
    maxFootprintM,
    causticsEnabledFlag,
    bedIsSky,
    isSkirt,
  } = options;
  const lumaWeights = vec3(REC709_LUMA_R, REC709_LUMA_G, REC709_LUMA_B);
  const sunCausticWeight = smoothstep(float(0.04), float(0.22), sunDir.y).mul(
    clamp(dot(sunColor, lumaWeights).mul(0.45), float(0.0), float(1.0)),
  );
  const moonCausticWeight = smoothstep(float(0.04), float(0.22), moonDir.y).mul(
    clamp(dot(moonColor, lumaWeights).mul(1.4), float(0.0), float(0.55)),
  );
  const causticLightDir = select(
    sunCausticWeight.greaterThanEqual(moonCausticWeight),
    sunDir,
    moonDir,
  );
  const causticIntensityWeight = max(sunCausticWeight, moonCausticWeight);
  If(
    causticsEnabledFlag
      .greaterThan(0.5)
      .and(bedIsSky.not())
      .and(isSkirt.not())
      .and(causticIntensityWeight.greaterThan(0.005)),
    () => {
      const caustics = evaluateDualLayerCausticsTSL(
        bedWorldPos,
        domainBedDepthM,
        causticLightDir,
        elapsed,
        maxFootprintM,
      );
      bedRadianceVar.mulAssign(
        vec3(1.0).add(
          caustics
            .mul(bedShadowVis)
            .mul(nearShadowVis)
            .mul(causticIntensityWeight)
            .mul(causticsScale)
            .mul(1.65)
            .mul(inDomainWeight),
        ),
      );
    },
  );
}

export function evaluateDualCelestialFoamLitTSL(options: {
  readonly worldNormal: N3;
  readonly sunDir: N3;
  readonly sunColor: N3;
  readonly moonDir: N3;
  readonly moonColor: N3;
  readonly skyIlluminance: N3;
  readonly effectiveWaterDirectVis: NF;
  readonly skyShadowOcclusion: NF;
}): N3 {
  const {
    worldNormal,
    sunDir,
    sunColor,
    moonDir,
    moonColor,
    skyIlluminance,
    effectiveWaterDirectVis,
    skyShadowOcclusion,
  } = options;
  const foamAlbedo = vec3(0.92, 0.95, 0.97);
  const sunFoamDirect = sunColor.mul(max(dot(worldNormal, sunDir), float(0.0)));
  const moonFoamDirect = moonColor.mul(max(dot(worldNormal, moonDir), float(0.0)));
  return foamAlbedo.mul(
    sunFoamDirect
      .add(moonFoamDirect)
      .mul(effectiveWaterDirectVis)
      .mul(0.82)
      .add(skyIlluminance.mul(skyShadowOcclusion).mul(0.75)),
  );
}
