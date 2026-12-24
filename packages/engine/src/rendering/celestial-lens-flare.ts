import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import {
  Fn,
  If,
  abs,
  atan,
  clamp,
  cos,
  dot,
  exp,
  float,
  isBackgroundDepth,
  length,
  max,
  mix,
  pow,
  screenUV,
  select,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { Matrix4, Vector3, Vector4, type Camera, type Node } from 'three/webgpu';
import type { CelestialLightingState } from './atmosphere/time-of-day';
import type { QualityTier } from './quality';

const PROJECTION_FAR_DISTANCE_M = 1000.0;
const MIN_CAMERA_FORWARD_ALIGNMENT = 0.14;
const FULL_CAMERA_FORWARD_ALIGNMENT = 0.36;
const VIEWPORT_EDGE_MARGIN_UV = 0.24;
const VIEWPORT_EDGE_FADE_WIDTH_UV = 0.17;
const OCCLUSION_DISC_RADIUS_UV = 0.0115;
const OCCLUSION_UV_MIN = 0.005;
const OCCLUSION_UV_MAX = 0.995;
const CLOUD_OCCLUSION_WEIGHT = 0.9;
const CLOUD_TRANSMITTANCE_EXPONENT = 1.3;
const MIN_EXPOSURE_NORMALIZATION = 0.35;
const ACTIVE_FLARE_EPSILON = 0.0005;
const SUN_FLARE_BASE_INTENSITY = 0.92;
const SUN_GOLDEN_FLARE_BOOST = 0.26;
const MOON_FLARE_BASE_INTENSITY = 0.5;
const MOON_MIN_PHASE_THRESHOLD = 0.08;
const MOON_DAYLIGHT_SUPPRESSION = 0.86;
const GOLDEN_SUN_ELEVATION_CEIL_DEG = 26.0;
const GOLDEN_SUN_ELEVATION_SPAN_DEG = 20.0;
const TWO_PI = Math.PI * 2.0;

const OCCLUSION_SAMPLE_OFFSETS: readonly [number, number][] = [
  [0.0, 0.0],
  [-1.0, -1.0],
  [1.0, -1.0],
  [-1.0, 1.0],
  [1.0, 1.0],
];

const scratchViewProj = new Matrix4();
const scratchLightWorldPos = new Vector3();
const scratchProjectedNdc = new Vector3();
const scratchCameraForward = new Vector3();

export type ActiveFlareCelestialSource = 'none' | 'sun' | 'moon';

export interface CelestialFlareFrameInput {
  readonly camera: Camera;
  readonly celestial: Pick<
    CelestialLightingState,
    | 'sunDirection'
    | 'sunElevationDeg'
    | 'sunHorizonVisibility'
    | 'illuminanceMultiplier'
    | 'solarTint'
    | 'moonDirection'
    | 'moonHorizonVisibility'
    | 'moonPhase'
    | 'moonTint'
    | 'finalMoonIlluminanceLux'
  >;
  readonly horizonVisibility: number;
  readonly viewportAspect: number;
  readonly exposureScale: number;
  readonly elapsedSeconds: number;
  readonly qualityTier: QualityTier;
}

export interface CelestialFlareFrameState {
  readonly activeSource: ActiveFlareCelestialSource;
  readonly screenUvX: number;
  readonly screenUvY: number;
  readonly viewportAspect: number;
  readonly activeIntensity: number;
  readonly moonBlend: number;
  readonly coreColorRgb: readonly [number, number, number];
  readonly starburstRotationRad: number;
  readonly offAxisDistance: number;
  readonly exposureInverseScale: number;
}

function clampUnit(value: number): number {
  return Math.max(0.0, Math.min(1.0, value));
}

function smoothstepScalar(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) return x >= edge1 ? 1.0 : 0.0;
  const normalized = clampUnit((x - edge0) / span);
  return normalized * normalized * (3.0 - 2.0 * normalized);
}

interface ProjectedCelestialCandidate {
  readonly screenUvX: number;
  readonly screenUvY: number;
  readonly viewportVisibility: number;
  readonly offAxisDistance: number;
}

function projectCelestialDirectionToScreen(
  camera: Camera,
  directionWorld: Vector3,
  cameraForward: Vector3,
  viewProjMatrix: Matrix4,
  viewportAspect: number,
): ProjectedCelestialCandidate | null {
  const forwardDot = cameraForward.dot(directionWorld);
  if (forwardDot <= MIN_CAMERA_FORWARD_ALIGNMENT) {
    return null;
  }

  scratchLightWorldPos
    .copy(directionWorld)
    .multiplyScalar(PROJECTION_FAR_DISTANCE_M)
    .add(camera.position);
  scratchProjectedNdc.copy(scratchLightWorldPos).applyMatrix4(viewProjMatrix);
  if (
    !Number.isFinite(scratchProjectedNdc.x) ||
    !Number.isFinite(scratchProjectedNdc.y) ||
    !Number.isFinite(scratchProjectedNdc.z)
  ) {
    return null;
  }

  const screenUvX = scratchProjectedNdc.x * 0.5 + 0.5;
  const screenUvY = 0.5 - scratchProjectedNdc.y * 0.5;
  const outsideX = Math.max(0.0, -screenUvX, screenUvX - 1.0);
  const outsideY = Math.max(0.0, -screenUvY, screenUvY - 1.0);
  const edgeDistance = Math.hypot(outsideX, outsideY);
  if (edgeDistance >= VIEWPORT_EDGE_MARGIN_UV) {
    return null;
  }

  const edgeFade =
    1.0 -
    smoothstepScalar(
      VIEWPORT_EDGE_MARGIN_UV - VIEWPORT_EDGE_FADE_WIDTH_UV,
      VIEWPORT_EDGE_MARGIN_UV,
      edgeDistance,
    );
  const forwardFade = smoothstepScalar(
    MIN_CAMERA_FORWARD_ALIGNMENT,
    FULL_CAMERA_FORWARD_ALIGNMENT,
    forwardDot,
  );
  const dxAspect = (screenUvX - 0.5) * viewportAspect;
  const dy = screenUvY - 0.5;
  return {
    screenUvX,
    screenUvY,
    viewportVisibility: edgeFade * forwardFade,
    offAxisDistance: Math.hypot(dxAspect, dy),
  };
}

export function computeCelestialFlareFrameState(
  input: CelestialFlareFrameInput,
): CelestialFlareFrameState {
  const safeAspect =
    Number.isFinite(input.viewportAspect) && input.viewportAspect > 0.1
      ? input.viewportAspect
      : 16 / 9;
  const exposureInverseScale = 1.0 / Math.max(MIN_EXPOSURE_NORMALIZATION, input.exposureScale);

  input.camera.updateMatrixWorld();
  scratchViewProj.multiplyMatrices(input.camera.projectionMatrix, input.camera.matrixWorldInverse);
  input.camera.getWorldDirection(scratchCameraForward);

  const lowSunFactor = smoothstepScalar(
    GOLDEN_SUN_ELEVATION_CEIL_DEG,
    GOLDEN_SUN_ELEVATION_CEIL_DEG - GOLDEN_SUN_ELEVATION_SPAN_DEG,
    input.celestial.sunElevationDeg,
  );
  const sunRawStrength =
    clampUnit(input.celestial.sunHorizonVisibility) *
    clampUnit(input.horizonVisibility) *
    clampUnit(input.celestial.illuminanceMultiplier) *
    (SUN_FLARE_BASE_INTENSITY + SUN_GOLDEN_FLARE_BOOST * lowSunFactor);

  const moonPhaseFactor = smoothstepScalar(
    MOON_MIN_PHASE_THRESHOLD,
    1.0,
    input.celestial.moonPhase,
  );
  const nightClearFactor =
    1.0 - clampUnit(input.celestial.sunHorizonVisibility) * MOON_DAYLIGHT_SUPPRESSION;
  const moonIlluminanceFactor = smoothstepScalar(
    0.01,
    0.2,
    input.celestial.finalMoonIlluminanceLux,
  );
  const moonRawStrength =
    clampUnit(input.celestial.moonHorizonVisibility) *
    moonPhaseFactor *
    nightClearFactor *
    (0.45 + 0.55 * moonIlluminanceFactor) *
    MOON_FLARE_BASE_INTENSITY;

  const sunProjected =
    sunRawStrength > ACTIVE_FLARE_EPSILON
      ? projectCelestialDirectionToScreen(
          input.camera,
          input.celestial.sunDirection,
          scratchCameraForward,
          scratchViewProj,
          safeAspect,
        )
      : null;
  const moonProjected =
    moonRawStrength > ACTIVE_FLARE_EPSILON
      ? projectCelestialDirectionToScreen(
          input.camera,
          input.celestial.moonDirection,
          scratchCameraForward,
          scratchViewProj,
          safeAspect,
        )
      : null;

  const sunEffective = sunProjected ? sunRawStrength * sunProjected.viewportVisibility : 0.0;
  const moonEffective = moonProjected ? moonRawStrength * moonProjected.viewportVisibility : 0.0;

  const qualityGain = input.qualityTier === 'low' ? 0.85 : 1.0;
  const cameraYawPitchAngle =
    Math.atan2(scratchCameraForward.x, scratchCameraForward.z) * 0.65 +
    Math.asin(Math.max(-1.0, Math.min(1.0, scratchCameraForward.y))) * 0.48;
  const starburstRotationRad =
    (cameraYawPitchAngle + Math.sin(input.elapsedSeconds * 0.4) * 0.05) % TWO_PI;

  if (sunEffective >= moonEffective && sunEffective > ACTIVE_FLARE_EPSILON && sunProjected) {
    return {
      activeSource: 'sun',
      screenUvX: sunProjected.screenUvX,
      screenUvY: sunProjected.screenUvY,
      viewportAspect: safeAspect,
      activeIntensity: sunEffective * qualityGain,
      moonBlend: 0.0,
      coreColorRgb: [
        input.celestial.solarTint[0] * (1.0 + lowSunFactor * 0.12),
        input.celestial.solarTint[1] * (0.95 - lowSunFactor * 0.05),
        input.celestial.solarTint[2] * (0.86 - lowSunFactor * 0.16),
      ],
      starburstRotationRad,
      offAxisDistance: sunProjected.offAxisDistance,
      exposureInverseScale,
    };
  }

  if (moonEffective > ACTIVE_FLARE_EPSILON && moonProjected) {
    return {
      activeSource: 'moon',
      screenUvX: moonProjected.screenUvX,
      screenUvY: moonProjected.screenUvY,
      viewportAspect: safeAspect,
      activeIntensity: moonEffective * qualityGain,
      moonBlend: 1.0,
      coreColorRgb: [
        input.celestial.moonTint[0] * 0.9,
        input.celestial.moonTint[1] * 1.0,
        input.celestial.moonTint[2] * 1.1,
      ],
      starburstRotationRad,
      offAxisDistance: moonProjected.offAxisDistance,
      exposureInverseScale,
    };
  }

  return {
    activeSource: 'none',
    screenUvX: 0.5,
    screenUvY: 0.5,
    viewportAspect: safeAspect,
    activeIntensity: 0.0,
    moonBlend: 0.0,
    coreColorRgb: [1.0, 1.0, 1.0],
    starburstRotationRad: 0.0,
    offAxisDistance: 0.0,
    exposureInverseScale,
  };
}

function evaluateSoftCoatedBokeh(params: {
  readonly pixelUv: Node<'vec2'>;
  readonly lightUv: Node<'vec2'>;
  readonly opticalAxis: Node<'vec2'>;
  readonly axisDirAspect: Node<'vec2'>;
  readonly aspectVec: Node<'vec2'>;
  readonly axisPosition: number;
  readonly radius: number;
  readonly chromaBleed: number;
  readonly softness: number;
  readonly causticRimWeight: number;
  readonly fillWeight: number;
  readonly warmTintRgb: Node<'vec3'>;
  readonly coolTintRgb: Node<'vec3'>;
}): Node<'vec3'> {
  const {
    pixelUv,
    lightUv,
    opticalAxis,
    axisDirAspect,
    aspectVec,
    axisPosition,
    radius,
    chromaBleed,
    softness,
    causticRimWeight,
    fillWeight,
    warmTintRgb,
    coolTintRgb,
  } = params;
  const centerUv = lightUv.add(opticalAxis.mul(axisPosition));
  const deltaAspect = pixelUv.sub(centerUv).mul(aspectVec);
  const dist = length(deltaAspect);
  const axialNorm = clamp(dot(deltaAspect, axisDirAspect).div(Math.max(0.01, radius)), -1.0, 1.0);
  const shiftNorm = axialNorm.mul(chromaBleed);

  const evalSoftChannel = (offset: Node<'float'>): Node<'float'> => {
    const normalizedRadius = dist.div(Math.max(0.008, radius)).add(offset);
    const body = float(1.0).sub(
      smoothstep(float(1.0 - softness), float(1.0 + softness * 0.85), normalizedRadius),
    );
    const gaussianTail = exp(normalizedRadius.mul(normalizedRadius).mul(-1.9)).mul(0.55);
    const causticShoulder = exp(
      normalizedRadius.sub(0.84).mul(normalizedRadius.sub(0.84)).mul(-11.0),
    ).mul(causticRimWeight);
    return body
      .mul(fillWeight)
      .add(gaussianTail.mul(fillWeight * 0.5))
      .add(causticShoulder);
  };

  const redEnergy = evalSoftChannel(shiftNorm);
  const greenEnergy = evalSoftChannel(float(0.0));
  const blueEnergy = evalSoftChannel(shiftNorm.negate());
  const coatingGradient = mix(coolTintRgb, warmTintRgb, axialNorm.mul(0.5).add(0.5));
  return vec3(redEnergy, greenEnergy, blueEnergy).mul(coatingGradient);
}

export class CelestialLensFlare {
  private readonly uLightScreenState = uniform(new Vector4(0.5, 0.5, 16 / 9, 0.0));
  private readonly uCoreColorMode = uniform(new Vector4(1.0, 0.95, 0.85, 0.0));
  private readonly uDynamicOptics = uniform(new Vector4(0.0, 0.0, 1.0, 0.0));
  private lastFrameState: CelestialFlareFrameState = {
    activeSource: 'none',
    screenUvX: 0.5,
    screenUvY: 0.5,
    viewportAspect: 16 / 9,
    activeIntensity: 0.0,
    moonBlend: 0.0,
    coreColorRgb: [1.0, 1.0, 1.0],
    starburstRotationRad: 0.0,
    offAxisDistance: 0.0,
    exposureInverseScale: 1.0,
  };

  getLastFrameState(): CelestialFlareFrameState {
    return this.lastFrameState;
  }

  update(input: CelestialFlareFrameInput): CelestialFlareFrameState {
    const state = computeCelestialFlareFrameState(input);
    this.lastFrameState = state;
    this.uLightScreenState.value.set(
      state.screenUvX,
      state.screenUvY,
      state.viewportAspect,
      state.activeIntensity,
    );
    this.uCoreColorMode.value.set(
      state.coreColorRgb[0],
      state.coreColorRgb[1],
      state.coreColorRgb[2],
      state.moonBlend,
    );
    this.uDynamicOptics.value.set(
      state.starburstRotationRad,
      state.offAxisDistance,
      state.exposureInverseScale,
      1.0,
    );
    return state;
  }

  createOverlayNode(
    colorNode: Node<'vec4'>,
    depthNode: TextureNode,
    cloudColorNode?: TextureNode | null,
  ): Node<'vec4'> {
    return Fn(() => {
      const outRgb = colorNode.rgb.toVar();
      const activeIntensity = this.uLightScreenState.w;

      If(activeIntensity.greaterThan(ACTIVE_FLARE_EPSILON), () => {
        const lightUv = this.uLightScreenState.xy;
        const aspect = this.uLightScreenState.z;
        const aspectVec = vec2(aspect, float(1.0));
        const invAspectRadius = vec2(
          float(OCCLUSION_DISC_RADIUS_UV).div(aspect),
          float(OCCLUSION_DISC_RADIUS_UV),
        );
        const clampedCenterUv = clamp(lightUv, vec2(OCCLUSION_UV_MIN), vec2(OCCLUSION_UV_MAX));

        let skyVisibleAccum: Node<'float'> = float(0.0);
        for (const [offsetX, offsetY] of OCCLUSION_SAMPLE_OFFSETS) {
          const sampleUv = clamp(
            clampedCenterUv.add(vec2(offsetX, offsetY).mul(invAspectRadius)),
            vec2(OCCLUSION_UV_MIN),
            vec2(OCCLUSION_UV_MAX),
          );
          const sampledDepth = depthNode.sample(sampleUv).r;
          skyVisibleAccum = skyVisibleAccum.add(
            select(isBackgroundDepth(sampledDepth), float(1.0), float(0.0)),
          );
        }
        const depthVisibility = skyVisibleAccum.div(float(OCCLUSION_SAMPLE_OFFSETS.length));

        const cloudTransmittance = cloudColorNode
          ? pow(
              clamp(
                float(1.0).sub(
                  cloudColorNode.sample(clampedCenterUv).a.mul(CLOUD_OCCLUSION_WEIGHT),
                ),
                0.0,
                1.0,
              ),
              float(CLOUD_TRANSMITTANCE_EXPONENT),
            )
          : float(1.0);

        const moonBlend = this.uCoreColorMode.w;
        const exposureInverse = this.uDynamicOptics.z;
        const visibleStrength = activeIntensity
          .mul(depthVisibility)
          .mul(cloudTransmittance)
          .mul(exposureInverse);

        If(visibleStrength.greaterThan(ACTIVE_FLARE_EPSILON), () => {
          const pixelUv = screenUV;
          const coreColor = this.uCoreColorMode.xyz;
          const starburstRot = this.uDynamicOptics.x;
          const offAxisDist = this.uDynamicOptics.y;

          const deltaFromLight = pixelUv.sub(lightUv).mul(aspectVec);
          const distFromLight = length(deltaFromLight);

          const tightCoreBloom = float(1.0)
            .div(float(1.0).add(distFromLight.mul(distFromLight).mul(950.0)))
            .mul(0.22);
          const softVeilBloom = exp(distFromLight.mul(-7.2)).mul(0.052);
          const veilScale = mix(float(1.0), float(0.32), moonBlend);
          const flareAccum = coreColor
            .mul(tightCoreBloom.add(softVeilBloom))
            .mul(veilScale)
            .toVar();

          const angleFromLight = atan(deltaFromLight.y, deltaFromLight.x);
          const harmonicA = cos(angleFromLight.mul(3.0).add(starburstRot)).mul(0.5).add(0.5);
          const harmonicB = cos(angleFromLight.mul(5.0).sub(starburstRot.mul(0.65)).add(1.1))
            .mul(0.5)
            .add(0.5);
          const harmonicC = cos(angleFromLight.mul(7.0).add(starburstRot.mul(0.35)).add(2.3))
            .mul(0.5)
            .add(0.5);
          const organicRays = pow(
            harmonicA.mul(0.5).add(harmonicB.mul(0.32)).add(harmonicC.mul(0.18)),
            float(5.2),
          );
          const rayRadialFade = exp(distFromLight.mul(-14.5)).mul(
            smoothstep(0.24, 0.008, distFromLight),
          );
          const raySpectralTint = cos(distFromLight.mul(22.0).sub(vec3(0.0, 2.094, 4.188)))
            .mul(0.14)
            .add(0.86);
          flareAccum.addAssign(
            coreColor
              .mul(raySpectralTint)
              .mul(organicRays)
              .mul(rayRadialFade)
              .mul(mix(float(0.16), float(0.095), moonBlend)),
          );

          const softHorizontalBloom = exp(abs(deltaFromLight.y).mul(-52.0))
            .mul(exp(abs(deltaFromLight.x).mul(-8.8)))
            .mul(mix(float(0.078), float(0.045), moonBlend));
          const streakTint = mix(vec3(1.0, 0.88, 0.68), vec3(0.66, 0.86, 1.12), moonBlend);
          flareAccum.addAssign(streakTint.mul(softHorizontalBloom));

          const opticalAxis = vec2(0.5).sub(lightUv);
          const axisLen = max(length(opticalAxis.mul(aspectVec)), float(0.001));
          const axisDirAspect = opticalAxis.mul(aspectVec).div(axisLen);
          const lightRayDir = deltaFromLight.div(max(distFromLight, float(0.0005)));
          const arcAlignMask = smoothstep(-0.35, 0.8, dot(lightRayDir, axisDirAspect));
          const offAxisPresence = smoothstep(0.08, 0.52, offAxisDist);

          const haloSigmaInvSq = float(-580.0);
          const haloDiffR = distFromLight.sub(0.2);
          const haloDiffG = distFromLight.sub(0.178);
          const haloDiffB = distFromLight.sub(0.156);
          const mistyRainbowHalo = vec3(
            exp(haloDiffR.mul(haloDiffR).mul(haloSigmaInvSq)),
            exp(haloDiffG.mul(haloDiffG).mul(haloSigmaInvSq)),
            exp(haloDiffB.mul(haloDiffB).mul(haloSigmaInvSq)),
          )
            .mul(mix(vec3(1.08, 0.96, 0.9), vec3(0.76, 0.94, 1.14), moonBlend))
            .mul(arcAlignMask)
            .mul(offAxisPresence)
            .mul(mix(float(0.088), float(0.036), moonBlend));
          flareAccum.addAssign(mistyRainbowHalo);

          const screenEdgeDist = length(pixelUv.sub(vec2(0.5)).mul(vec2(1.15, 1.15)));
          const naturalVignette = float(1.0).sub(smoothstep(0.45, 0.82, screenEdgeDist).mul(0.55));
          const ghostGain = float(0.24)
            .add(offAxisPresence.mul(0.76))
            .mul(naturalVignette)
            .mul(mix(float(0.4), float(0.15), moonBlend));

          const bokeh1 = evaluateSoftCoatedBokeh({
            pixelUv,
            lightUv,
            opticalAxis,
            axisDirAspect,
            aspectVec,
            axisPosition: 0.36,
            radius: 0.034,
            chromaBleed: 0.14,
            softness: 0.58,
            causticRimWeight: 0.06,
            fillWeight: 0.34,
            warmTintRgb: mix(vec3(1.08, 0.8, 0.45), vec3(0.65, 0.88, 1.12), moonBlend),
            coolTintRgb: mix(vec3(0.68, 0.95, 0.88), vec3(0.52, 0.78, 1.15), moonBlend),
          });
          const bokeh2 = evaluateSoftCoatedBokeh({
            pixelUv,
            lightUv,
            opticalAxis,
            axisDirAspect,
            aspectVec,
            axisPosition: 0.72,
            radius: 0.064,
            chromaBleed: 0.2,
            softness: 0.65,
            causticRimWeight: 0.12,
            fillWeight: 0.22,
            warmTintRgb: mix(vec3(0.48, 1.02, 0.88), vec3(0.48, 0.92, 1.08), moonBlend),
            coolTintRgb: mix(vec3(0.45, 0.78, 1.1), vec3(0.58, 0.68, 1.15), moonBlend),
          });
          const bokeh3 = evaluateSoftCoatedBokeh({
            pixelUv,
            lightUv,
            opticalAxis,
            axisDirAspect,
            aspectVec,
            axisPosition: 1.18,
            radius: 0.095,
            chromaBleed: 0.24,
            softness: 0.72,
            causticRimWeight: 0.09,
            fillWeight: 0.1,
            warmTintRgb: mix(vec3(1.02, 0.74, 0.62), vec3(0.76, 0.72, 1.12), moonBlend),
            coolTintRgb: mix(vec3(0.52, 0.88, 1.08), vec3(0.48, 0.84, 1.12), moonBlend),
          });
          const bokeh4 = evaluateSoftCoatedBokeh({
            pixelUv,
            lightUv,
            opticalAxis,
            axisDirAspect,
            aspectVec,
            axisPosition: 1.58,
            radius: 0.056,
            chromaBleed: 0.22,
            softness: 0.62,
            causticRimWeight: 0.13,
            fillWeight: 0.2,
            warmTintRgb: mix(vec3(1.08, 0.62, 0.78), vec3(0.84, 0.68, 1.1), moonBlend),
            coolTintRgb: mix(vec3(0.44, 0.94, 0.98), vec3(0.54, 0.88, 1.14), moonBlend),
          });
          const bokeh5 = evaluateSoftCoatedBokeh({
            pixelUv,
            lightUv,
            opticalAxis,
            axisDirAspect,
            aspectVec,
            axisPosition: 2.02,
            radius: 0.028,
            chromaBleed: 0.18,
            softness: 0.52,
            causticRimWeight: 0.1,
            fillWeight: 0.3,
            warmTintRgb: mix(vec3(1.06, 0.84, 0.52), vec3(0.68, 0.9, 1.14), moonBlend),
            coolTintRgb: mix(vec3(0.48, 0.96, 1.12), vec3(0.62, 0.78, 1.18), moonBlend),
          });

          flareAccum.addAssign(
            bokeh1.add(bokeh2).add(bokeh3).add(bokeh4).add(bokeh5).mul(ghostGain),
          );

          outRgb.addAssign(flareAccum.mul(visibleStrength));
        });
      });

      return vec4(outRgb, colorNode.a);
    })();
  }
}
