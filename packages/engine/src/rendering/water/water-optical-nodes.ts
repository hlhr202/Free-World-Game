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
  normalize,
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

const KAPLANYAN_VARIANCE_CAP = 0.24;
const KAPLANYAN_VARIANCE_SCALE = 1.05;
const GGX_INV_PI = 1 / Math.PI;

type NF = Node<'float'>;
type N2 = Node<'vec2'>;
type N3 = Node<'vec3'>;
type N4 = Node<'vec4'>;

export function safeNormalize3(v: N3, fallback: N3): N3 {
  const lenSq = dot(v, v);
  return select(lenSq.greaterThan(1e-6), v.mul(lenSq.inverseSqrt()), fallback);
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

export function evaluateKaplanyanSunGlintAndSssTSL(options: {
  worldNormal: N3;
  viewDirW: N3;
  sunDir: N3;
  sunColor: N3;
  scatterAlbedo: N3;
  waveCrestHeightM: NF;
  baseRoughness: NF;
}): { sunSpecular: N3; waveSss: N3 } {
  const {
    worldNormal,
    viewDirW,
    sunDir,
    sunColor,
    scatterAlbedo,
    waveCrestHeightM,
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

  const halfVec = safeNormalize3(viewDirW.add(sunDir), vec3(0, 1, 0));
  const nDotH = max(dot(worldNormal, halfVec), float(0.0));
  const nDotL = max(dot(worldNormal, sunDir), float(0.0));
  const nDotV = max(dot(worldNormal, viewDirW), float(0.001));
  const vDotH = max(dot(viewDirW, halfVec), float(0.0));

  const denom = nDotH.mul(nDotH).mul(alphaSq.sub(1.0)).add(1.0);
  const ndf = alphaSq.mul(GGX_INV_PI).div(max(denom.mul(denom), float(1e-5)));
  const kG = filteredRoughness.add(1.0).pow(2.0).mul(0.125);
  const gV = nDotV.div(nDotV.mul(float(1.0).sub(kG)).add(kG));
  const gL = nDotL.div(nDotL.mul(float(1.0).sub(kG)).add(kG));
  const fresnelH = evaluateRoughnessSchlickFresnel(vDotH, filteredRoughness);
  const specScalar = ndf
    .mul(gV)
    .mul(gL)
    .mul(fresnelH)
    .div(max(nDotV.mul(4.0), float(0.001)))
    .mul(smoothstep(float(0.0), float(0.08), sunDir.y));
  const clampedSpec = min(specScalar, float(10.0));
  const sunSpecular = sunColor.mul(clampedSpec);

  const lowSunWeight = float(1.0).sub(smoothstep(float(0.06), float(0.45), sunDir.y));
  const backLightDir = normalize(sunDir.negate().add(worldNormal.mul(0.42)));
  const backScatter = pow(max(dot(viewDirW, backLightDir), float(0.0)), 4.0);
  const crestMask = smoothstep(float(0.04), float(0.55), max(waveCrestHeightM, float(0.0)));
  const turquoiseTint = mix(vec3(0.04, 0.42, 0.38), scatterAlbedo.mul(3.5), float(0.45));
  const waveSss = min(
    sunColor
      .mul(turquoiseTint)
      .mul(backScatter)
      .mul(crestMask)
      .mul(float(0.35).add(lowSunWeight.mul(1.15))),
    vec3(0.75),
  );

  return { sunSpecular, waveSss };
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
  skyHorizonColor: N3;
  skyZenithColor: N3;
}): { fallbackSkyColor: N3; aerialColor: N3 } {
  const {
    waterRadiance,
    reflWorldDir,
    viewDistM,
    sunDir,
    sunColor,
    skyHorizonColor,
    skyZenithColor,
  } = options;
  const reflUp = clamp(reflWorldDir.y, float(0.0), float(1.0));
  const skyGrad = mix(skyHorizonColor, skyZenithColor, pow(reflUp, 0.55));
  const sunGlow = pow(max(dot(reflWorldDir, sunDir), float(0.0)), 18.0);
  const fallbackSkyColor = skyGrad.add(sunColor.mul(sunGlow).mul(0.32));

  const rayleighSigma = vec3(0.000048, 0.000082, 0.000145);
  const mieSigma = vec3(0.000055, 0.000058, 0.000062);
  const transmittance = exp(rayleighSigma.add(mieSigma).negate().mul(viewDistM));
  const horizonBlend = smoothstep(float(400.0), float(24_000.0), viewDistM);
  const inscatterColor = mix(
    skyHorizonColor,
    skyHorizonColor.add(sunColor.mul(0.06)),
    horizonBlend,
  );
  const aerialColor = waterRadiance
    .mul(transmittance)
    .add(inscatterColor.mul(vec3(1.0).sub(transmittance)));

  return { fallbackSkyColor, aerialColor };
}
