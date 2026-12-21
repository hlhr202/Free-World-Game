import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type BloomNode from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import type FXAANode from 'three/addons/tsl/display/FXAANode.js';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import type SSGINode from 'three/addons/tsl/display/SSGINode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import type SSRNode from 'three/addons/tsl/display/SSRNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import type TRAANode from 'three/addons/tsl/display/TRAANode.js';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import {
  Fn,
  clamp,
  convertToTexture,
  dot,
  float,
  isBackgroundDepth,
  max,
  min,
  mix,
  pow,
  renderOutput,
  saturation,
  screenSize,
  screenUV,
  select,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import {
  Vector4,
  type Camera,
  type Node,
  type PerspectiveCamera,
  type RenderPipeline,
  type WebGPURenderer,
} from 'three/webgpu';
import type { CelestialLightingState } from './atmosphere/time-of-day';
import type { ResolvedQualityPolicy } from './quality';
import { computeExposureFromEv100, type PipelineMrtNodes } from './render-pipeline';

const REC709_LUMA_R = 0.2126;
const REC709_LUMA_G = 0.7152;
const REC709_LUMA_B = 0.0722;
const KARIS_GI_LUMA_DAMPING = 0.85;
const KARIS_SSR_LUMA_DAMPING = 0.45;
const MAX_VALID_SSGI_RADIANCE = 16.0;
const MAX_VALID_SSR_RADIANCE = 32.0;
const SSGI_HALF_RES_DIAGONAL_STEP_PX = 2.0;
const SSGI_WORLD_RADIUS_METERS = 6.0;
const SSGI_CENTER_OUTLIER_GAIN = 1.25;
const SSGI_CENTER_OUTLIER_BIAS = 0.004;
const SSGI_MAX_ADDITIVE_EXPOSED_FLOOR = 0.025;
const SSGI_FLOOR_EXPOSURE_DENOM_MIN = 0.5;
const MIDDLE_GRAY_EXPOSURE_LUMA = 0.18;
const FILMIC_SHADOW_CONTRAST_FLOOR = 0.68;
const FILMIC_HIGHLIGHT_CONTRAST_CEIL = 1.48;

function isFiniteNonNegativeRgb(rgbSample: Node<'vec3'>, maxChannelRadiance: number): Node<'bool'> {
  return rgbSample
    .greaterThanEqual(vec3(0.0))
    .all()
    .and(rgbSample.lessThanEqual(vec3(maxChannelRadiance)).all());
}

function sanitizeFiniteNonNegativeRgb(
  rgbSample: Node<'vec3'>,
  maxChannelRadiance: number,
): Node<'vec3'> {
  return select(isFiniteNonNegativeRgb(rgbSample, maxChannelRadiance), rgbSample, vec3(0.0));
}

export interface GiSsrAttachmentContext {
  readonly quality: ResolvedQualityPolicy;
  readonly mrt: Pick<PipelineMrtNodes, 'depthNode' | 'normalNode' | 'metalRoughnessNode'>;
  readonly camera: Camera;
}

export interface PostAaBloomAttachmentContext {
  readonly quality: ResolvedQualityPolicy;
  readonly mrt: Pick<PipelineMrtNodes, 'depthNode' | 'velocityNode'>;
  readonly camera: Camera;
  readonly renderer: Pick<WebGPURenderer, 'toneMapping' | 'outputColorSpace'>;
  readonly renderPipeline: Pick<RenderPipeline, 'outputColorTransform'>;
}

function denoiseHalfResSsgi(
  rawGiTexture: TextureNode<'vec3'>,
  rawAoTexture: TextureNode<'float'>,
  normalTexture: TextureNode,
  depthTexture: TextureNode,
): Node<'vec4'> {
  const lumaWeights = vec3(REC709_LUMA_R, REC709_LUMA_G, REC709_LUMA_B);
  const karisClampGi = (giSample: Node<'vec3'>): Node<'vec3'> =>
    giSample.div(float(1.0).add(dot(giSample, lumaWeights).mul(KARIS_GI_LUMA_DAMPING)));

  return Fn(() => {
    const centerUv = screenUV;
    const stepUv = vec2(SSGI_HALF_RES_DIAGONAL_STEP_PX).div(screenSize);
    const centerNormal = normalTexture.sample(centerUv).xyz;
    const symmetricDiagonalOffsets = [
      stepUv,
      vec2(stepUv.x.negate(), stepUv.y),
      vec2(stepUv.x, stepUv.y.negate()),
      stepUv.negate(),
    ] as const;

    let neighborGiSum: Node<'vec3'> = vec3(0.0);
    let neighborGiWeightSum: Node<'float'> = float(0.0);
    let validGiNeighborCount: Node<'float'> = float(0.0);
    let peakNeighborGi: Node<'vec3'> = vec3(0.0);
    let peakNeighborWeight: Node<'float'> = float(0.0);
    let peakNeighborLuma: Node<'float'> = float(-1.0);

    let neighborAoSum: Node<'float'> = float(0.0);
    let neighborAoWeightSum: Node<'float'> = float(0.0);

    for (const offset of symmetricDiagonalOffsets) {
      const neighborUv = clamp(centerUv.add(offset), vec2(0.001), vec2(0.999));
      const neighborIsForeground = isBackgroundDepth(depthTexture.sample(neighborUv).r).not();
      const neighborNormal = normalTexture.sample(neighborUv).xyz;
      const normalAlignment = dot(centerNormal, neighborNormal);
      const safeNormalAlignment = select(
        normalAlignment.greaterThanEqual(0.0).and(normalAlignment.lessThanEqual(1.0)),
        normalAlignment,
        float(0.0),
      );
      const bilateralWeight = pow(safeNormalAlignment, 4.0).add(0.05);

      const rawNeighborGi = rawGiTexture.sample(neighborUv).rgb;
      const neighborGiValid = neighborIsForeground.and(
        isFiniteNonNegativeRgb(rawNeighborGi, MAX_VALID_SSGI_RADIANCE),
      );
      const safeNeighborGi = select(neighborGiValid, karisClampGi(rawNeighborGi), vec3(0.0));
      const giWeight = select(neighborGiValid, bilateralWeight, float(0.0));
      const neighborGiLuma = dot(safeNeighborGi, lumaWeights);

      neighborGiSum = neighborGiSum.add(safeNeighborGi.mul(giWeight));
      neighborGiWeightSum = neighborGiWeightSum.add(giWeight);
      validGiNeighborCount = validGiNeighborCount.add(
        select(neighborGiValid, float(1.0), float(0.0)),
      );

      const isNewPeak = neighborGiValid.and(neighborGiLuma.greaterThan(peakNeighborLuma));
      peakNeighborLuma = select(isNewPeak, neighborGiLuma, peakNeighborLuma);
      peakNeighborGi = select(isNewPeak, safeNeighborGi, peakNeighborGi);
      peakNeighborWeight = select(isNewPeak, giWeight, peakNeighborWeight);

      const rawNeighborAo = clamp(rawAoTexture.sample(neighborUv).r, 0.0, 1.0);
      const aoWeight = select(neighborIsForeground, bilateralWeight, float(0.0));
      neighborAoSum = neighborAoSum.add(rawNeighborAo.mul(aoWeight));
      neighborAoWeightSum = neighborAoWeightSum.add(aoWeight);
    }

    const canTrimPeakOutlier = validGiNeighborCount.greaterThan(1.5);
    const effectiveGiSum = select(
      canTrimPeakOutlier,
      max(vec3(0.0), neighborGiSum.sub(peakNeighborGi.mul(peakNeighborWeight))),
      neighborGiSum,
    );
    const effectiveGiWeightSum = select(
      canTrimPeakOutlier,
      max(float(0.0), neighborGiWeightSum.sub(peakNeighborWeight)),
      neighborGiWeightSum,
    );
    const trimmedNeighborGi = select(
      effectiveGiWeightSum.greaterThan(0.0001),
      effectiveGiSum.div(effectiveGiWeightSum),
      vec3(0.0),
    );

    const rawCenterGi = rawGiTexture.sample(centerUv).rgb;
    const centerGiValid = isFiniteNonNegativeRgb(rawCenterGi, MAX_VALID_SSGI_RADIANCE);
    const centerGi = select(centerGiValid, karisClampGi(rawCenterGi), trimmedNeighborGi);
    const outlierClampedCenterGi = min(
      centerGi,
      trimmedNeighborGi.mul(SSGI_CENTER_OUTLIER_GAIN).add(vec3(SSGI_CENTER_OUTLIER_BIAS)),
    );
    const denoisedGi = outlierClampedCenterGi.mul(0.42).add(trimmedNeighborGi.mul(0.58));

    const centerAo = clamp(rawAoTexture.sample(centerUv).r, 0.0, 1.0);
    const neighborAo = select(
      neighborAoWeightSum.greaterThan(0.0001),
      neighborAoSum.div(neighborAoWeightSum),
      centerAo,
    );
    const denoisedAo = clamp(centerAo.mul(0.44).add(neighborAo.mul(0.56)), 0.0, 1.0);
    return vec4(denoisedGi, denoisedAo);
  })();
}

export class PostProcessingSystem {
  private readonly uBloomStrength = uniform(0.05);
  private readonly uExposure = uniform(1.0);
  private readonly uGoldenFactor = uniform(0.0);
  private readonly uGradingParams = uniform(new Vector4(0.0, 0.0, 1.165, 1.0));
  private readonly uSsrMaxRoughness = uniform(0.45);

  private activeSsgiNode: SSGINode | null = null;
  private activeSsrNode: SSRNode | null = null;
  private activeTraaNode: TRAANode | null = null;
  private activeBloomNode: BloomNode | null = null;
  private disposed = false;

  getActiveBloomNode(): BloomNode | null {
    return this.activeBloomNode;
  }

  getActiveSsgiNode(): SSGINode | null {
    return this.activeSsgiNode;
  }

  readonly giSsrHook = (colorNode: Node<'vec4'>, ctx: GiSsrAttachmentContext): Node<'vec4'> => {
    this.disposeGiSsrNodes();
    if (this.disposed) return colorNode;

    const { quality, mrt, camera } = ctx;
    const hasGi = quality.gi.mode !== 'none';
    const hasSsr = quality.ssr.enabled;
    if (!hasGi && !hasSsr) return colorNode;

    let aoNode: Node<'float'> | null = null;
    let giNode: Node<'vec3'> | null = null;
    let ssrNode: Node<'vec4'> | null = null;

    if (quality.gi.mode === 'ssgi') {
      const ssgiPass = ssgi(colorNode, mrt.depthNode, mrt.normalNode, camera as PerspectiveCamera);
      ssgiPass.sliceCount.value = quality.gi.sliceCount;
      ssgiPass.stepCount.value = quality.gi.stepCount;
      ssgiPass.resolutionScale = quality.gi.resolutionScale;
      ssgiPass.useTemporalFiltering = quality.post.antiAliasing === 'traa';
      ssgiPass.useScreenSpaceSampling.value = false;
      ssgiPass.radius.value = SSGI_WORLD_RADIUS_METERS;
      ssgiPass.useLinearThickness.value = true;
      ssgiPass.aoIntensity.value = 1.0;
      ssgiPass.giIntensity.value = 2.0;
      this.activeSsgiNode = ssgiPass;

      const filteredGiAo = denoiseHalfResSsgi(
        ssgiPass.getGINode(),
        ssgiPass.getAONode(),
        mrt.normalNode,
        mrt.depthNode,
      );
      aoNode = filteredGiAo.w;
      giNode = filteredGiAo.xyz;
    } else if (quality.gi.mode === 'gtao') {
      const horizonBitmaskGtaoPass = ssgi(
        colorNode,
        mrt.depthNode,
        mrt.normalNode,
        camera as PerspectiveCamera,
      );
      horizonBitmaskGtaoPass.sliceCount.value = 1;
      horizonBitmaskGtaoPass.stepCount.value = quality.gi.stepCount;
      horizonBitmaskGtaoPass.resolutionScale = 0.5;
      horizonBitmaskGtaoPass.useTemporalFiltering = quality.post.antiAliasing === 'traa';
      horizonBitmaskGtaoPass.aoIntensity.value = 1.0;
      horizonBitmaskGtaoPass.giIntensity.value = 0.0;
      this.activeSsgiNode = horizonBitmaskGtaoPass;

      aoNode = horizonBitmaskGtaoPass.getAONode().r;
    }

    if (hasSsr) {
      this.uSsrMaxRoughness.value = quality.ssr.maxRoughness;
      const roughnessNode = quality.ssr.stochastic
        ? Fn(() => {
            const pixelRoughness = mrt.metalRoughnessNode.g;
            pixelRoughness.greaterThan(this.uSsrMaxRoughness).discard();
            return pixelRoughness;
          })()
        : float(0.0);
      const ssrPass = ssr(colorNode, mrt.depthNode, texture<'vec3'>(mrt.normalNode), {
        stochastic: quality.ssr.stochastic,
        metalnessNode: mrt.metalRoughnessNode.r,
        roughnessNode,
        reflectNonMetals: false,
        camera,
      });
      ssrPass.resolutionScale = quality.ssr.resolutionScale;
      ssrPass.quality.value = quality.tier === 'high' ? 0.55 : 0.42;
      ssrPass.maxDistance.value = 24;
      ssrPass.thickness.value = 0.25;
      ssrPass.maxLuminance.value = 1.6;
      const ssrInternals = ssrPass as SSRNode & {
        _textureNode?: TextureNode;
        _blurRenderTarget?: { texture: { mipmaps: unknown[] } };
      };
      if (!quality.ssr.stochastic && ssrInternals._blurRenderTarget) {
        ssrInternals._blurRenderTarget.texture.mipmaps = [];
      }
      this.activeSsrNode = ssrPass;

      ssrNode =
        !quality.ssr.stochastic && ssrInternals._textureNode
          ? ssrInternals._textureNode
          : ssrPass.getTextureNode();
    }

    return Fn(() => {
      const isBg = isBackgroundDepth(mrt.depthNode.r);
      let lit: Node<'vec3'> = colorNode.rgb;

      if (aoNode && giNode) {
        const exposureNormalizedGiFloor = float(SSGI_MAX_ADDITIVE_EXPOSED_FLOOR).div(
          max(this.uExposure, float(SSGI_FLOOR_EXPOSURE_DENOM_MIN)),
        );
        const safeGi = min(giNode, lit.mul(0.85).add(vec3(exposureNormalizedGiFloor)));
        lit = lit.mul(aoNode).add(safeGi);
      } else if (aoNode) {
        lit = lit.mul(aoNode);
      }

      if (ssrNode) {
        const roughFade = float(1.0).sub(
          smoothstep(
            this.uSsrMaxRoughness.mul(0.5),
            this.uSsrMaxRoughness,
            mrt.metalRoughnessNode.g,
          ),
        );
        const finiteSsrRgb = sanitizeFiniteNonNegativeRgb(ssrNode.rgb, MAX_VALID_SSR_RADIANCE);
        const ssrLum = dot(finiteSsrRgb, vec3(REC709_LUMA_R, REC709_LUMA_G, REC709_LUMA_B));
        const karisClampedSsr = finiteSsrRgb.div(
          float(1.0).add(ssrLum.mul(KARIS_SSR_LUMA_DAMPING)),
        );
        lit = lit.add(karisClampedSsr.mul(roughFade));
      }

      return vec4(select(isBg, colorNode.rgb, lit), colorNode.a);
    })();
  };

  readonly postAaBloomHook = (
    colorNode: Node<'vec4'>,
    ctx: PostAaBloomAttachmentContext,
  ): Node<'vec4'> => {
    this.disposePostNodes();
    if (this.disposed) return colorNode;

    const { quality, mrt, camera, renderer, renderPipeline } = ctx;
    renderPipeline.outputColorTransform = false;

    let current: Node<'vec4'> = colorNode;

    if (quality.post.antiAliasing === 'traa') {
      const traaPass = traa(current, mrt.depthNode, mrt.velocityNode, camera);
      this.activeTraaNode = traaPass;
      current = traaPass;
    } else if (quality.post.bloom || quality.post.antiAliasing === 'fxaa') {
      current = convertToTexture(current);
    }

    if (quality.post.bloom) {
      const frozenPreBloomSource = current;
      const bloomInput = Fn(() => {
        const isBg = isBackgroundDepth(mrt.depthNode.r);
        const positiveRgb = max(vec3(0.0), frozenPreBloomSource.rgb);
        const exposureNormalizedLuma = dot(
          positiveRgb,
          vec3(REC709_LUMA_R, REC709_LUMA_G, REC709_LUMA_B),
        ).mul(this.uExposure);
        const bloomThreshold = select(
          isBg,
          float(2.15),
          mix(float(1.18), float(0.72), this.uGoldenFactor),
        );
        const highlightExcess = max(float(0.0), exposureNormalizedLuma.sub(bloomThreshold));
        const softKneeWeight = highlightExcess
          .mul(highlightExcess)
          .div(highlightExcess.add(0.38))
          .div(max(exposureNormalizedLuma, 0.0001));
        const skyGlareSuppression = select(isBg, float(0.14), float(1.0));
        const cappedHighlightWeight = min(
          softKneeWeight,
          float(3.0).div(max(exposureNormalizedLuma, 0.0001)),
        ).mul(skyGlareSuppression);
        const goldBloomTint = mix(vec3(1.0), vec3(1.3, 0.92, 0.36), this.uGoldenFactor);
        return vec4(
          positiveRgb.mul(cappedHighlightWeight).mul(goldBloomTint),
          frozenPreBloomSource.a,
        );
      })();
      const bloomPass = bloom(bloomInput, this.uBloomStrength, 0.46, 0.0);
      bloomPass.setResolutionScale(0.5);
      this.activeBloomNode = bloomPass;
      current = vec4(frozenPreBloomSource.rgb.add(bloomPass.rgb), frozenPreBloomSource.a);
    }

    const temperature = this.uGradingParams.x;
    const tint = this.uGradingParams.y;
    const saturationAmount = this.uGradingParams.z;
    const whiteBalance = clamp(
      vec3(
        float(1.0).add(temperature.mul(0.28)).add(tint.mul(0.04)),
        float(1.0).add(temperature.mul(0.055)).sub(tint.mul(0.08)),
        float(1.0).sub(temperature.mul(0.32)).add(tint.mul(0.04)),
      ),
      0.18,
      2.0,
    );
    const balancedRgb = max(vec3(0.0), current.rgb.mul(whiteBalance));
    const balancedLuma = dot(balancedRgb, vec3(REC709_LUMA_R, REC709_LUMA_G, REC709_LUMA_B));
    const exposureBalancedLuma = max(balancedLuma.mul(this.uExposure), 0.0001);
    const filmicContrastPower = mix(float(1.02), float(1.13), this.uGoldenFactor);
    const targetExposureLuma = float(MIDDLE_GRAY_EXPOSURE_LUMA).mul(
      pow(exposureBalancedLuma.div(MIDDLE_GRAY_EXPOSURE_LUMA), filmicContrastPower),
    );
    const contrastScale = clamp(
      targetExposureLuma.div(exposureBalancedLuma),
      FILMIC_SHADOW_CONTRAST_FLOOR,
      FILMIC_HIGHLIGHT_CONTRAST_CEIL,
    );
    const contrastedRgb = balancedRgb.mul(contrastScale);
    const goldenHighlightMask = smoothstep(0.52, 1.65, targetExposureLuma).mul(this.uGoldenFactor);
    const goldenHighlightTint = mix(
      vec3(1.0),
      vec3(1.22, 0.93, 0.44),
      goldenHighlightMask.mul(0.78),
    );
    const gradedRgb = max(
      vec3(0.0),
      saturation(contrastedRgb.mul(goldenHighlightTint), saturationAmount),
    );
    current = vec4(gradedRgb, current.a);

    const displayOut = renderOutput(current, renderer.toneMapping, renderer.outputColorSpace);

    if (quality.post.antiAliasing === 'fxaa') {
      return fxaa(displayOut) as FXAANode & Node<'vec4'>;
    }

    return displayOut;
  };

  update(
    celestial: Pick<
      CelestialLightingState,
      | 'bloomIntensity'
      | 'exposureEv100'
      | 'gradingTemperature'
      | 'gradingTint'
      | 'gradingSaturation'
      | 'sunElevationDeg'
      | 'sunHorizonVisibility'
    >,
  ): void {
    if (this.disposed) return;
    this.uBloomStrength.value = Math.max(0, celestial.bloomIntensity);
    this.uExposure.value = computeExposureFromEv100(celestial.exposureEv100);
    const lowSun = Math.max(0, Math.min(1, (24 - celestial.sunElevationDeg) / 15));
    const warmGrade = Math.max(0, Math.min(1, celestial.gradingTemperature / 0.36));
    this.uGoldenFactor.value = lowSun * warmGrade * celestial.sunHorizonVisibility;
    this.uGradingParams.value.set(
      celestial.gradingTemperature,
      celestial.gradingTint,
      celestial.gradingSaturation,
      1.0,
    );
  }

  private disposeGiSsrNodes(): void {
    this.activeSsgiNode?.dispose();
    this.activeSsgiNode = null;
    this.activeSsrNode?.dispose();
    this.activeSsrNode = null;
  }

  private disposePostNodes(): void {
    this.activeTraaNode?.dispose();
    this.activeTraaNode = null;
    this.activeBloomNode?.dispose();
    this.activeBloomNode = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeGiSsrNodes();
    this.disposePostNodes();
  }
}
