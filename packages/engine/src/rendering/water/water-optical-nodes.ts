import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  clamp,
  cos,
  dFdx,
  dFdy,
  dot,
  exp,
  float,
  getViewPosition,
  int,
  isBackgroundDepth,
  length,
  max,
  min,
  mix,
  pow,
  select,
  sin,
  smoothstep,
  sqrt,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import type { Node } from 'three/webgpu';
import { fbmWaterNoise, valueNoise2D } from './water-surface-nodes';

export const WATER_IOR = 1.333;
export const WATER_FRESNEL_F0 = 0.02;
export const WATER_SWASH_MAX_DEPTH_M = 0.42;
export const WATER_HEATMAP_SPLASH_MAX_M = 0.35;
export const WATER_HEATMAP_WADE_MAX_M = 1.22;
export const WATER_HEATMAP_SWIM_MIN_M = 1.38;
export const WATER_HG_FORWARD_ANISOTROPY_G = 0.76;

const KAPLANYAN_VARIANCE_CAP = 0.24;
const KAPLANYAN_VARIANCE_SCALE = 1.05;
const GGX_INV_PI = 1 / Math.PI;
const INV_FOUR_PI = 1 / (4 * Math.PI);
const FOUR_PI = 4 * Math.PI;
const REC709_LUMA_R = 0.2126;
const REC709_LUMA_G = 0.7152;
const REC709_LUMA_B = 0.0722;
const NEAR_SHADOW_BED_DIRECT_ALBEDO_FACTOR = 0.065;
const NEAR_SHADOW_BED_SKY_ALBEDO_FACTOR = 0.045;
const NEAR_SHADOW_RATIO_MIN = 0.18;
const NEAR_SHADOW_RATIO_MAX = 0.85;
const NEAR_SHADOW_SOFT_FLOOR = 0.12;
const NEAR_SHADOW_FADE_START_DIST_M = 70.0;
const NEAR_SHADOW_FADE_END_DIST_M = 180.0;
const NEAR_SHADOW_FADE_START_DEPTH_M = 4.5;
const NEAR_SHADOW_FADE_END_DEPTH_M = 16.0;
const HG_BULK_SCATTER_CAP = 2.4;
const HG_BULK_SCATTER_WEIGHT = 0.24;
const HG_BULK_ISOTROPIC_WEIGHT = 0.68;
const SKY_HEMISPHERE_DOWNWARD_PATH_FACTOR = 1.35;
const SOLAR_SPECULAR_CAP = 10.0;
const LUNAR_SPECULAR_CAP = 12.0;
const SOLAR_SSS_CAP = 0.085;
const LUNAR_SSS_CAP = 0.025;
const WAVE_SSS_EFFECTIVE_THICKNESS_M = 2.4;

type NF = Node<'float'>;
type N2 = Node<'vec2'>;
type N3 = Node<'vec3'>;
type N4 = Node<'vec4'>;

export function safeNormalize3(v: N3, fallback: N3): N3 {
  const lenSq = dot(v, v);
  return select(lenSq.greaterThan(1e-6), v.mul(lenSq.inverseSqrt()), fallback);
}

export function evaluateHenyeyGreensteinPhase(
  cosTheta: number,
  anisotropyG = WATER_HG_FORWARD_ANISOTROPY_G,
): number {
  const g = Math.max(-0.95, Math.min(0.95, anisotropyG));
  const clampedCos = Math.max(-1.0, Math.min(1.0, cosTheta));
  const gSq = g * g;
  const denom = Math.max(1e-4, 1.0 + gSq - 2.0 * g * clampedCos);
  return ((1.0 - gSq) * INV_FOUR_PI) / (denom * Math.sqrt(denom));
}

export function evaluateHenyeyGreensteinPhaseTSL(
  cosTheta: NF,
  anisotropyG: NF = float(WATER_HG_FORWARD_ANISOTROPY_G),
): NF {
  const clampedCos = clamp(cosTheta, float(-1.0), float(1.0));
  const gSq = anisotropyG.mul(anisotropyG);
  const denom = max(float(1.0).add(gSq).sub(anisotropyG.mul(clampedCos).mul(2.0)), float(1e-4));
  return float(1.0)
    .sub(gSq)
    .mul(INV_FOUR_PI)
    .div(denom.mul(sqrt(denom)));
}

export function evaluateWaterNearShadowVisibilityTSL(options: {
  readonly rawBedRadiance: N3;
  readonly sunDir: N3;
  readonly sunColor: N3;
  readonly moonDir: N3;
  readonly moonColor: N3;
  readonly skyIlluminance: N3;
  readonly viewDistM: NF;
  readonly domainBedDepthM: NF;
  readonly inDomainWeight: NF;
  readonly bedIsSky: Node<'bool'>;
  readonly isSkirt: Node<'bool'>;
}): NF {
  const {
    rawBedRadiance,
    sunDir,
    sunColor,
    moonDir,
    moonColor,
    skyIlluminance,
    viewDistM,
    domainBedDepthM,
    inDomainWeight,
    bedIsSky,
    isSkirt,
  } = options;
  const lumaWeights = vec3(REC709_LUMA_R, REC709_LUMA_G, REC709_LUMA_B);
  const bedLuma = dot(max(rawBedRadiance, vec3(0.0)), lumaWeights);
  const directCelestialIrradiance = sunColor
    .mul(max(sunDir.y, float(0.0)))
    .add(moonColor.mul(max(moonDir.y, float(0.0))));
  const directCelestialLuma = dot(directCelestialIrradiance, lumaWeights);
  const skyLuma = dot(max(skyIlluminance, vec3(0.0)), lumaWeights);
  const expectedUnshadowedBedLuma = max(
    directCelestialLuma
      .mul(NEAR_SHADOW_BED_DIRECT_ALBEDO_FACTOR)
      .add(skyLuma.mul(NEAR_SHADOW_BED_SKY_ALBEDO_FACTOR)),
    float(1e-4),
  );
  const directActiveWeight = smoothstep(float(0.002), float(0.03), directCelestialLuma);
  const rawShadowFactor = smoothstep(
    float(NEAR_SHADOW_RATIO_MIN),
    float(NEAR_SHADOW_RATIO_MAX),
    bedLuma.div(expectedUnshadowedBedLuma),
  );
  const softShadowVis = mix(float(NEAR_SHADOW_SOFT_FLOOR), float(1.0), rawShadowFactor);
  const distFade = float(1.0).sub(
    smoothstep(float(NEAR_SHADOW_FADE_START_DIST_M), float(NEAR_SHADOW_FADE_END_DIST_M), viewDistM),
  );
  const depthFade = float(1.0).sub(
    smoothstep(
      float(NEAR_SHADOW_FADE_START_DEPTH_M),
      float(NEAR_SHADOW_FADE_END_DEPTH_M),
      domainBedDepthM,
    ),
  );
  const couplingWeight = select(
    bedIsSky.or(isSkirt),
    float(0.0),
    inDomainWeight.mul(distFade).mul(depthFade).mul(directActiveWeight),
  );
  return mix(float(1.0), softShadowVis, couplingWeight);
}

export function evaluateDualCelestialUnderwaterVolumeTSL(options: {
  readonly bedRadiance: N3;
  readonly sigmaT: N3;
  readonly scatterAlbedo: N3;
  readonly deltaS: NF;
  readonly domainBedDepthM: NF;
  readonly viewDirW: N3;
  readonly sunDir: N3;
  readonly sunColor: N3;
  readonly moonDir: N3;
  readonly moonColor: N3;
  readonly skyIlluminance: N3;
  readonly waterDirectVis: NF;
  readonly skyShadowOcclusion: NF;
  readonly inDomainWeight: NF;
  readonly outerOceanMargin: NF;
}): N3 {
  const {
    bedRadiance,
    sigmaT,
    scatterAlbedo,
    deltaS,
    domainBedDepthM,
    viewDirW,
    sunDir,
    sunColor,
    moonDir,
    moonColor,
    skyIlluminance,
    waterDirectVis,
    skyShadowOcclusion,
    inDomainWeight,
    outerOceanMargin,
  } = options;
  const lumaWeights = vec3(REC709_LUMA_R, REC709_LUMA_G, REC709_LUMA_B);
  const cosThetaView = max(viewDirW.y, float(0.15));
  const kSun = float(1.0).div(max(sunDir.y, float(0.25)));
  const kMoon = float(1.0).div(max(moonDir.y, float(0.25)));
  const sunDenom = float(1.0).add(cosThetaView.mul(kSun));
  const moonDenom = float(1.0).add(cosThetaView.mul(kMoon));
  const skyDenom = float(1.0).add(cosThetaView.mul(SKY_HEMISPHERE_DOWNWARD_PATH_FACTOR));

  const sunFlux = dot(sunColor, lumaWeights).mul(max(sunDir.y, float(0.0)));
  const moonFlux = dot(moonColor, lumaWeights).mul(max(moonDir.y, float(0.0)));
  const totalDirectFlux = sunFlux.add(moonFlux);
  const dominantK = select(
    totalDirectFlux.greaterThan(1e-5),
    kSun
      .mul(sunFlux)
      .add(kMoon.mul(moonFlux))
      .div(max(totalDirectFlux, float(1e-5))),
    float(SKY_HEMISPHERE_DOWNWARD_PATH_FACTOR),
  );

  const tView = exp(sigmaT.negate().mul(deltaS));
  const tBedLight = exp(sigmaT.negate().mul(domainBedDepthM).mul(dominantK).mul(0.45));
  const tScatterSun = exp(sigmaT.negate().mul(deltaS).mul(sunDenom));
  const tScatterMoon = exp(sigmaT.negate().mul(deltaS).mul(moonDenom));
  const tScatterSky = exp(sigmaT.negate().mul(deltaS).mul(skyDenom));

  const sunForwardCos = dot(viewDirW, sunDir.negate());
  const moonForwardCos = dot(viewDirW, moonDir.negate());
  const hgSun = min(
    evaluateHenyeyGreensteinPhaseTSL(sunForwardCos).mul(FOUR_PI),
    float(HG_BULK_SCATTER_CAP),
  );
  const hgMoon = min(
    evaluateHenyeyGreensteinPhaseTSL(moonForwardCos).mul(FOUR_PI),
    float(HG_BULK_SCATTER_CAP),
  );

  const shallowShelfWeight = smoothstep(float(0.14), float(0.55), domainBedDepthM)
    .mul(float(1.0).sub(smoothstep(float(1.1), float(2.8), domainBedDepthM)))
    .mul(inDomainWeight);
  const sunPhaseWeight = float(HG_BULK_ISOTROPIC_WEIGHT).add(
    hgSun.mul(HG_BULK_SCATTER_WEIGHT).mul(float(0.55).add(shallowShelfWeight.mul(0.75))),
  );
  const moonPhaseWeight = float(HG_BULK_ISOTROPIC_WEIGHT).add(
    hgMoon.mul(HG_BULK_SCATTER_WEIGHT).mul(float(0.55).add(shallowShelfWeight.mul(0.75))),
  );

  const sunIrradiance = sunColor.mul(max(sunDir.y, float(0.0))).mul(waterDirectVis);
  const moonIrradiance = moonColor.mul(max(moonDir.y, float(0.0))).mul(waterDirectVis);
  const skyIrradiance = skyIlluminance.mul(skyShadowOcclusion);

  const sunAsymptotic = scatterAlbedo.mul(sunIrradiance).mul(sunPhaseWeight).div(sunDenom);
  const moonAsymptotic = scatterAlbedo
    .mul(vec3(0.75, 0.94, 1.18))
    .mul(moonIrradiance)
    .mul(moonPhaseWeight)
    .div(moonDenom);
  const skyAsymptotic = scatterAlbedo.mul(skyIrradiance).div(skyDenom);

  const shallowEmeraldLift = mix(vec3(1.0), vec3(0.88, 1.18, 1.14), shallowShelfWeight.mul(0.42));
  const shallowLunarLift = mix(vec3(1.0), vec3(0.78, 1.02, 1.24), shallowShelfWeight.mul(0.38));

  const domainVolumeScatter = sunAsymptotic
    .mul(shallowEmeraldLift)
    .mul(vec3(1.0).sub(tScatterSun))
    .add(moonAsymptotic.mul(shallowLunarLift).mul(vec3(1.0).sub(tScatterMoon)))
    .add(skyAsymptotic.mul(vec3(1.0).sub(tScatterSky)));

  const deepOceanAsymptoticScatter = sunAsymptotic.add(moonAsymptotic).add(skyAsymptotic);
  const domainUnderwaterRadiance = bedRadiance.mul(tView).mul(tBedLight).add(domainVolumeScatter);
  return mix(domainUnderwaterRadiance, deepOceanAsymptoticScatter, outerOceanMargin);
}

function causticPatternSingle(pos: N2): NF {
  const p = pos.mul(0.85);
  const w0 = sin(p.x.mul(1.7).add(sin(p.y.mul(1.9))));
  const w1 = cos(p.y.mul(2.1).sub(cos(p.x.mul(1.5))));
  const w2 = sin(p.x.add(p.y).mul(1.35).add(w0.mul(0.75)));
  const net = abs(w0.add(w1).mul(0.5).add(w2.mul(0.35)));
  return pow(clamp(float(1.0).sub(net), 0.0, 1.0), 5.4);
}

export function suppressSubmergedBedFirefliesTSL(
  rawBedRgb: N3,
  bedDepthM: NF,
  maxDiffuseScale: NF,
): N3 {
  const safeBed = max(rawBedRgb, vec3(0.0));
  const peak = max(max(safeBed.r, safeBed.g), safeBed.b);
  const knee = max(maxDiffuseScale, float(0.25));
  const compressed = safeBed.mul(knee.div(peak.add(knee))).mul(1.18);
  const submergedMask = smoothstep(float(0.02), float(0.22), bedDepthM);
  return mix(safeBed, min(safeBed, compressed), submergedMask);
}

export function evaluateDualLayerCausticsTSL(
  bedWorldPos: N3,
  bedDepthM: NF,
  sunDir: N3,
  elapsed: NF,
  maxFootprintM: NF = float(0.0),
): N3 {
  return Fn((): N3 => {
    const safeSunY = max(sunDir.y, float(0.22));
    const projectedXZ = bedWorldPos.xz.sub(sunDir.xz.mul(bedDepthM.div(safeSunY)));
    const driftA = vec2(elapsed.mul(0.32), elapsed.mul(0.22));
    const driftB = vec2(elapsed.mul(-0.26), elapsed.mul(0.28));

    const uvA = projectedXZ.mul(0.95).add(driftA);
    const uvB = projectedXZ.mul(1.42).add(driftB).add(vec2(7.3, 11.9));
    const dispOff = vec2(0.024, 0.014);

    const cR = min(
      causticPatternSingle(uvA.add(dispOff)).add(causticPatternSingle(uvB.sub(dispOff))),
      float(1.5),
    );
    const cG = min(causticPatternSingle(uvA).add(causticPatternSingle(uvB)), float(1.5));
    const cB = min(
      causticPatternSingle(uvA.sub(dispOff)).add(causticPatternSingle(uvB.add(dispOff))),
      float(1.5),
    );

    const shallowFade = smoothstep(float(0.08), float(0.34), bedDepthM);
    const deepFade = exp(bedDepthM.mul(-0.34));
    const sunElevFade = smoothstep(float(0.04), float(0.22), sunDir.y);
    const footprintFade = float(1.0).sub(smoothstep(float(0.35), float(2.4), maxFootprintM));
    return vec3(cR, cG, cB)
      .mul(shallowFade)
      .mul(deepFade)
      .mul(sunElevFade)
      .mul(footprintFade)
      .mul(0.58);
  })();
}

export function evaluatePhysicalFoamTSL(
  bedDepthM: NF,
  flowSpeed: NF,
  streamFilamentFoam: NF,
  rapidWhitewaterFoam: NF,
  jacobian: NF,
  shoreAtten: NF,
  worldXZ: N2,
  elapsed: NF,
  maxFootprintM: NF = float(0.0),
): NF {
  return Fn((): NF => {
    const fineNoiseFade = float(1.0).sub(smoothstep(float(0.22), float(1.6), maxFootprintM));
    const coarseNoiseFade = float(1.0).sub(smoothstep(float(0.9), float(6.5), maxFootprintM));
    const foamNoiseA = mix(
      float(0.5),
      fbmWaterNoise(worldXZ.mul(0.72).add(vec2(elapsed.mul(0.15), elapsed.mul(-0.12)))),
      coarseNoiseFade,
    );
    const foamNoiseB = mix(
      float(0.5),
      valueNoise2D(worldXZ.mul(2.35).sub(vec2(elapsed.mul(0.24), elapsed.mul(0.18)))),
      fineNoiseFade,
    );
    const erosion = foamNoiseA.mul(0.65).add(foamNoiseB.mul(0.35));

    const meniscusFadeIn = smoothstep(float(0.025), float(0.11), bedDepthM);
    const swashEnvelope = float(1.0)
      .sub(smoothstep(float(0.06), float(WATER_SWASH_MAX_DEPTH_M), bedDepthM))
      .mul(meniscusFadeIn);
    const swashWave = sin(bedDepthM.mul(14.0).sub(elapsed.mul(2.4)).add(foamNoiseA.mul(3.4)))
      .mul(0.5)
      .add(0.5);
    const flowActivity = smoothstep(float(0.02), float(0.16), flowSpeed);
    const shoreEnergy = clamp(
      max(shoreAtten.mul(0.75), flowActivity.mul(0.55)).add(0.16),
      float(0.16),
      float(1.0),
    );
    const swashFoam = swashEnvelope
      .mul(swashWave)
      .mul(smoothstep(float(0.46), float(0.84), erosion))
      .mul(shoreEnergy)
      .mul(0.44);

    const shallowRapidTurbulence = smoothstep(float(1.45), float(2.85), flowSpeed)
      .mul(float(1.0).sub(smoothstep(float(0.14), float(1.1), bedDepthM)))
      .mul(smoothstep(float(0.56), float(0.86), erosion))
      .mul(coarseNoiseFade);
    const riverFoam = max(
      max(streamFilamentFoam, rapidWhitewaterFoam),
      shallowRapidTurbulence.mul(0.38),
    );

    const crestFold = float(1.0)
      .sub(smoothstep(float(0.18), float(0.68), jacobian))
      .mul(smoothstep(float(0.25), float(0.85), shoreAtten))
      .mul(smoothstep(float(0.34), float(0.78), erosion))
      .mul(coarseNoiseFade);

    return clamp(max(max(swashFoam, riverFoam), crestFold), float(0.0), float(1.0));
  })();
}

export interface FilteredWaterReflectionState {
  readonly reflectionNormal: N3;
  readonly safeReflectionWorldDir: N3;
  readonly screenNormalVariance: NF;
  readonly effectiveRoughness: NF;
}

export function evaluateFilteredWaterReflectionStateTSL(options: {
  readonly worldNormal: N3;
  readonly macroWaveSlope: N2;
  readonly microRippleSlope: N2;
  readonly viewDirW: N3;
  readonly maxFootprintM: NF;
  readonly baseRoughness: NF;
  readonly prefilteredSlopeVariance: NF;
}): FilteredWaterReflectionState {
  const {
    worldNormal,
    macroWaveSlope,
    microRippleSlope,
    viewDirW,
    maxFootprintM,
    baseRoughness,
    prefilteredSlopeVariance,
  } = options;
  const normalDx = dFdx(worldNormal);
  const normalDy = dFdy(worldNormal);
  const screenNormalVariance = min(
    float(0.22),
    dot(normalDx, normalDx).add(dot(normalDy, normalDy)).mul(0.75),
  );
  const microReflectionAttenuation = float(0.48).div(
    float(1.0).add(maxFootprintM.mul(4.5)).add(screenNormalVariance.mul(22.0)),
  );
  const filteredReflectionSlope = macroWaveSlope
    .mul(0.78)
    .add(microRippleSlope.mul(microReflectionAttenuation));
  const reflectionNormal = safeNormalize3(
    vec3(filteredReflectionSlope.x.negate(), float(1.0), filteredReflectionSlope.y.negate()),
    vec3(0.0, 1.0, 0.0),
  );
  const rawReflectionDir = safeNormalize3(
    viewDirW.negate().sub(reflectionNormal.mul(dot(viewDirW.negate(), reflectionNormal).mul(2.0))),
    vec3(0.0, 1.0, 0.0),
  );
  const safeReflectionWorldDir = safeNormalize3(
    vec3(rawReflectionDir.x, max(rawReflectionDir.y, float(0.02)), rawReflectionDir.z),
    vec3(0.0, 1.0, 0.0),
  );
  const effectiveRoughness = sqrt(
    clamp(
      baseRoughness
        .mul(baseRoughness)
        .add(prefilteredSlopeVariance)
        .add(screenNormalVariance.mul(0.55)),
      float(0.0012),
      float(0.52),
    ),
  );
  return {
    reflectionNormal,
    safeReflectionWorldDir,
    screenNormalVariance,
    effectiveRoughness,
  };
}

export function evaluateRoughnessSchlickFresnel(nDotV: NF, roughness: NF): NF {
  const f0 = float(WATER_FRESNEL_F0);
  const fMax = max(float(1.0).sub(roughness), f0);
  const oneMinus = clamp(float(1.0).sub(nDotV), 0.0, 1.0);
  const oneMinus2 = oneMinus.mul(oneMinus);
  return f0.add(fMax.sub(f0).mul(oneMinus2.mul(oneMinus2).mul(oneMinus)));
}

export function evaluateDualCelestialGlintAndSssTSL(options: {
  worldNormal: N3;
  viewDirW: N3;
  viewDistM?: NF | undefined;
  sunDir: N3;
  sunColor: N3;
  moonDir: N3;
  moonColor: N3;
  sigmaT?: N3 | undefined;
  scatterAlbedo: N3;
  waveCrestHeightM: NF;
  jacobian?: NF | undefined;
  baseRoughness: NF;
}): { celestialSpecular: N3; waveSss: N3 } {
  const {
    worldNormal,
    viewDirW,
    viewDistM = float(25.0),
    sunDir,
    sunColor,
    moonDir,
    moonColor,
    sigmaT = vec3(0.48, 0.12, 0.048),
    scatterAlbedo,
    waveCrestHeightM,
    jacobian = float(0.6),
    baseRoughness,
  } = options;
  const nDx = dFdx(worldNormal);
  const nDy = dFdy(worldNormal);
  const normalVariance = min(float(KAPLANYAN_VARIANCE_CAP), dot(nDx, nDx).add(dot(nDy, nDy))).mul(
    KAPLANYAN_VARIANCE_SCALE,
  );
  const filteredRoughness = sqrt(
    clamp(baseRoughness.mul(baseRoughness).add(normalVariance), float(0.008), float(0.72)),
  );
  const alpha = filteredRoughness.mul(filteredRoughness);
  const alphaSq = max(alpha.mul(alpha), float(1e-5));
  const nDotV = max(dot(worldNormal, viewDirW), float(0.001));
  const kG = filteredRoughness.add(1.0).pow(2.0).mul(0.125);
  const gV = nDotV.div(nDotV.mul(float(1.0).sub(kG)).add(kG));

  const crestSlope = length(worldNormal.xz);
  const crestHeightMask = smoothstep(float(0.14), float(0.58), max(waveCrestHeightM, float(0.0)));
  const crestSteepMask = smoothstep(float(0.16), float(0.44), crestSlope);
  const crestPinchBoost = float(0.55).add(
    float(0.45).mul(float(1.0).sub(smoothstep(float(0.35), float(0.92), jacobian))),
  );
  const backFaceTowardViewer = smoothstep(
    float(0.02),
    float(0.28),
    dot(worldNormal.xz, viewDirW.xz),
  );
  const grazingViewThroughCrest = float(1.0).sub(smoothstep(float(0.06), float(0.26), viewDirW.y));
  const crestDistanceFade = float(1.0).sub(smoothstep(float(35.0), float(145.0), viewDistM));
  const thinCrestGeometryMask = crestHeightMask
    .mul(crestSteepMask)
    .mul(crestPinchBoost)
    .mul(backFaceTowardViewer)
    .mul(grazingViewThroughCrest)
    .mul(crestDistanceFade);

  const crestSpectralTransmittance = exp(sigmaT.negate().mul(WAVE_SSS_EFFECTIVE_THICKNESS_M));
  const physicalScatterTint = clamp(
    crestSpectralTransmittance.mul(vec3(0.32, 0.58, 0.62).add(scatterAlbedo.mul(2.4))),
    vec3(0.0),
    vec3(0.65),
  );

  const evaluateLobe = (
    lightDir: N3,
    lightColor: N3,
    sssTint: N3,
    specCap: number,
    sssCap: number,
  ): { specular: N3; sss: N3 } => {
    const elevFade = smoothstep(float(0.0), float(0.08), lightDir.y);
    const halfVec = safeNormalize3(viewDirW.add(lightDir), vec3(0, 1, 0));
    const nDotH = max(dot(worldNormal, halfVec), float(0.0));
    const nDotL = max(dot(worldNormal, lightDir), float(0.0));
    const vDotH = max(dot(viewDirW, halfVec), float(0.0));

    const denom = nDotH.mul(nDotH).mul(alphaSq.sub(1.0)).add(1.0);
    const ndf = alphaSq.mul(GGX_INV_PI).div(max(denom.mul(denom), float(1e-5)));
    const gL = nDotL.div(nDotL.mul(float(1.0).sub(kG)).add(kG));
    const fresnelH = evaluateRoughnessSchlickFresnel(vDotH, filteredRoughness);
    const specScalar = ndf
      .mul(gV)
      .mul(gL)
      .mul(fresnelH)
      .div(max(nDotV.mul(4.0), float(0.001)))
      .mul(elevFade);
    const specular = lightColor.mul(min(specScalar, float(specCap)));

    const lowAngleWeight = float(1.0).sub(smoothstep(float(0.08), float(0.42), lightDir.y));
    const backLightDir = safeNormalize3(
      lightDir.negate().add(worldNormal.mul(0.26)),
      lightDir.negate(),
    );
    const forwardAlign = max(dot(viewDirW, backLightDir), float(0.0));
    const focusedForwardLobe = pow(forwardAlign, 5.0).mul(1.35);
    const sss = min(
      lightColor
        .mul(sssTint)
        .mul(focusedForwardLobe)
        .mul(thinCrestGeometryMask)
        .mul(elevFade)
        .mul(float(0.2).add(lowAngleWeight.mul(0.8))),
      vec3(sssCap),
    );
    return { specular, sss };
  };

  const solarSssTint = physicalScatterTint;
  const lunarSssTint = physicalScatterTint.mul(vec3(0.76, 0.92, 1.12));
  const solar = evaluateLobe(sunDir, sunColor, solarSssTint, SOLAR_SPECULAR_CAP, SOLAR_SSS_CAP);
  const lunar = evaluateLobe(moonDir, moonColor, lunarSssTint, LUNAR_SPECULAR_CAP, LUNAR_SSS_CAP);

  return {
    celestialSpecular: solar.specular.add(lunar.specular),
    waveSss: solar.sss.add(lunar.sss),
  };
}

export function evaluateWaterSsrTSL(options: {
  waterViewPos: N3;
  reflViewDir: N3;
  clipFromView: Node<'mat4'>;
  viewFromClip: Node<'mat4'>;
  preWaterColorTex: TextureNode;
  opaqueDepthTex: TextureNode;
  ssrSteps: NF;
}): N4 {
  const {
    waterViewPos,
    reflViewDir,
    clipFromView,
    viewFromClip,
    preWaterColorTex,
    opaqueDepthTex,
    ssrSteps,
  } = options;

  return Fn((): N4 => {
    const result = vec4(0.0, 0.0, 0.0, 0.0).toVar();
    const maxSteps = int(ssrSteps);

    If(maxSteps.greaterThan(int(0)).and(reflViewDir.z.lessThan(0.25)), () => {
      const distFromCam = max(length(waterViewPos), float(1.0));
      const baseStepM = clamp(distFromCam.mul(0.06), float(0.35), float(6.0));
      const marchDist = float(0.0).toVar();
      const stepSize = baseStepM.toVar();

      Loop({ start: int(0), end: int(16), type: 'int', condition: '<' }, ({ i }) => {
        If(i.greaterThanEqual(maxSteps), () => {
          Break();
        });
        marchDist.addAssign(stepSize);
        stepSize.mulAssign(1.26);

        const sampleViewPos = waterViewPos.add(reflViewDir.mul(marchDist));
        If(sampleViewPos.z.greaterThanEqual(-0.15), () => {
          Break();
        });

        const clipPos = clipFromView.mul(vec4(sampleViewPos, 1.0));
        const ndc = clipPos.xy.div(max(clipPos.w, float(1e-4)));
        const sampleUv = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5)));

        const inBounds = sampleUv.x
          .greaterThan(0.004)
          .and(sampleUv.x.lessThan(0.996))
          .and(sampleUv.y.greaterThan(0.004))
          .and(sampleUv.y.lessThan(0.996));
        If(inBounds.not(), () => {
          Break();
        });

        const sampledDepth = opaqueDepthTex.sample(sampleUv).r;
        const isSky = isBackgroundDepth(sampledDepth);
        If(isSky.not(), () => {
          const hitViewPos = getViewPosition(sampleUv, sampledDepth, viewFromClip);
          const depthDiff = hitViewPos.z.sub(sampleViewPos.z);
          const thickness = max(stepSize.mul(1.65), float(0.75));
          If(depthDiff.greaterThan(0.0).and(depthDiff.lessThan(thickness)), () => {
            const edgeFadeX = smoothstep(
              float(0.0),
              float(0.09),
              min(sampleUv.x, float(1.0).sub(sampleUv.x)),
            );
            const edgeFadeY = smoothstep(
              float(0.0),
              float(0.09),
              min(sampleUv.y, float(1.0).sub(sampleUv.y)),
            );
            const thicknessFade = float(1.0).sub(
              smoothstep(thickness.mul(0.55), thickness, depthDiff),
            );
            const distFade = float(1.0).sub(smoothstep(float(120.0), float(950.0), marchDist));
            const conf = clamp(edgeFadeX.mul(edgeFadeY).mul(distFade).mul(thicknessFade), 0.0, 1.0);
            const rawReflCol = clamp(
              preWaterColorTex.sample(sampleUv).level(float(0)).rgb,
              vec3(0.0),
              vec3(5.0),
            );
            const reflLuma = dot(rawReflCol, vec3(0.2126, 0.7152, 0.0722));
            const reflCol = rawReflCol.div(float(1.0).add(reflLuma.mul(0.45)));
            result.assign(vec4(reflCol, conf));
            Break();
          });
        });
      });
    });

    If(result.a.lessThan(0.001).and(reflViewDir.z.lessThan(-0.02)), () => {
      const infClip = clipFromView.mul(vec4(reflViewDir, 0.0));
      const infNdc = infClip.xy.div(max(infClip.w, float(1e-4)));
      const skyUv = vec2(infNdc.x.mul(0.5).add(0.5), float(0.5).sub(infNdc.y.mul(0.5)));
      const skyInBounds = skyUv.x
        .greaterThan(0.004)
        .and(skyUv.x.lessThan(0.996))
        .and(skyUv.y.greaterThan(0.004))
        .and(skyUv.y.lessThan(0.996));
      If(skyInBounds, () => {
        const skyDepth = opaqueDepthTex.sample(skyUv).r;
        If(isBackgroundDepth(skyDepth), () => {
          const edgeFadeX = smoothstep(
            float(0.0),
            float(0.11),
            min(skyUv.x, float(1.0).sub(skyUv.x)),
          );
          const edgeFadeY = smoothstep(
            float(0.0),
            float(0.11),
            min(skyUv.y, float(1.0).sub(skyUv.y)),
          );
          const skyConf = clamp(edgeFadeX.mul(edgeFadeY), 0.0, 1.0);
          const rawSkyRefl = clamp(
            preWaterColorTex.sample(skyUv).level(float(0)).rgb,
            vec3(0.0),
            vec3(12.0),
          );
          const skyReflLuma = dot(rawSkyRefl, vec3(0.2126, 0.7152, 0.0722));
          const skyReflCol = rawSkyRefl.div(float(1.0).add(skyReflLuma.mul(0.06)));
          result.assign(vec4(skyReflCol, skyConf));
        });
      });
    });

    return result;
  })();
}

export function evaluateWadingHeatmapColorTSL(bedDepthM: NF): N3 {
  return Fn((): N3 => {
    const emerald = vec3(0.05, 0.72, 0.38);
    const amber = vec3(0.92, 0.62, 0.08);
    const crimson = vec3(0.88, 0.12, 0.15);

    const tSplashToWade = smoothstep(
      float(WATER_HEATMAP_SPLASH_MAX_M - 0.04),
      float(WATER_HEATMAP_SPLASH_MAX_M + 0.04),
      bedDepthM,
    );
    const tWadeToSwim = smoothstep(
      float(WATER_HEATMAP_WADE_MAX_M),
      float(WATER_HEATMAP_SWIM_MIN_M),
      bedDepthM,
    );
    const baseColor = mix(mix(emerald, amber, tSplashToWade), crimson, tWadeToSwim);

    const contour0 = float(1.0).sub(
      smoothstep(float(0.0), float(0.025), abs(bedDepthM.sub(WATER_HEATMAP_SPLASH_MAX_M))),
    );
    const contour1 = float(1.0).sub(
      smoothstep(float(0.0), float(0.028), abs(bedDepthM.sub(WATER_HEATMAP_WADE_MAX_M))),
    );
    const contour2 = float(1.0).sub(
      smoothstep(float(0.0), float(0.028), abs(bedDepthM.sub(WATER_HEATMAP_SWIM_MIN_M))),
    );
    const contour = max(max(contour0, contour1), contour2);
    return mix(baseColor, vec3(1.0, 1.0, 1.0), contour.mul(0.78));
  })();
}

export function evaluateAnalyticWaterSkyAndAerialTSL(options: {
  waterRadiance: N3;
  reflWorldDir: N3;
  viewDistM: NF;
  sunDir: N3;
  sunColor: N3;
  moonDir: N3;
  moonColor: N3;
  skyHorizonColor: N3;
  skyZenithColor: N3;
}): { fallbackSkyColor: N3; aerialColor: N3 } {
  const {
    waterRadiance,
    reflWorldDir,
    viewDistM,
    sunDir,
    sunColor,
    moonDir,
    moonColor,
    skyHorizonColor,
    skyZenithColor,
  } = options;
  const reflUp = clamp(reflWorldDir.y, float(0.0), float(1.0));
  const skyGrad = mix(skyHorizonColor, skyZenithColor, pow(reflUp, 0.55));
  const sunGlow = pow(max(dot(reflWorldDir, sunDir), float(0.0)), 18.0).mul(
    smoothstep(float(0.0), float(0.08), sunDir.y),
  );
  const moonGlow = pow(max(dot(reflWorldDir, moonDir), float(0.0)), 36.0).mul(
    smoothstep(float(0.0), float(0.08), moonDir.y),
  );
  const fallbackSkyColor = skyGrad
    .add(sunColor.mul(sunGlow).mul(0.32))
    .add(moonColor.mul(moonGlow).mul(0.42));

  const rayleighSigma = vec3(0.000048, 0.000082, 0.000145);
  const mieSigma = vec3(0.000055, 0.000058, 0.000062);
  const transmittance = exp(rayleighSigma.add(mieSigma).negate().mul(viewDistM));
  const horizonBlend = smoothstep(float(400.0), float(24_000.0), viewDistM);
  const inscatterColor = mix(
    skyHorizonColor,
    skyHorizonColor.add(sunColor.mul(0.06)).add(moonColor.mul(0.04)),
    horizonBlend,
  );
  const aerialColor = waterRadiance
    .mul(transmittance)
    .add(inscatterColor.mul(vec3(1.0).sub(transmittance)));

  return { fallbackSkyColor, aerialColor };
}
