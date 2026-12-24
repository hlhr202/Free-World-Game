import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import type FXAANode from 'three/addons/tsl/display/FXAANode.js';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import type SSGINode from 'three/addons/tsl/display/SSGINode.js';
import type SSRNode from 'three/addons/tsl/display/SSRNode.js';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import {
  Fn,
  If,
  abs,
  clamp,
  convertToTexture,
  dot,
  exp,
  float,
  floor,
  isBackgroundDepth,
  max,
  min,
  mix,
  perspectiveDepthToViewZ,
  pow,
  reference,
  renderOutput,
  saturation,
  screenSize,
  screenUV,
  select,
  smoothstep,
  sqrt,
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
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import type { CelestialLightingState } from './atmosphere/time-of-day';
import { CelestialLensFlare } from './celestial-lens-flare';
import { GatedMetallicSsrNode } from './metallic-ssr-node';
import { physicalBloom, type PhysicalBloomNode } from './physical-bloom-node';
import type { QualityTier, ResolvedQualityPolicy } from './quality';
import { computeExposureFromEv100, type PipelineMrtNodes } from './render-pipeline';
import { RENDER_STAGES, registerRenderStageOwner } from './render-stage-profiler';
import { stabilizedTraa, type StabilizedTraaNode } from './stabilized-traa-node';
import { VolumetricGodRaysSystem, type VolumetricGodRaysPassNode } from './volumetric-god-rays';

const REC709_LUMA_R = 0.2126;
const REC709_LUMA_G = 0.7152;
const REC709_LUMA_B = 0.0722;
const KARIS_GI_LUMA_DAMPING = 0.85;
const KARIS_SSR_LUMA_DAMPING = 0.45;
const MAX_VALID_SSGI_RADIANCE = 16.0;
const MAX_VALID_SSR_RADIANCE = 32.0;
const SSGI_WORLD_RADIUS_METERS = 6.0;
const HALF_RES_BILATERAL_DEPTH_SHARPNESS = 120.0;
const HALF_RES_BILATERAL_NORMAL_FLOOR = 0.22;
const HALF_RES_BILATERAL_KERNEL_RADIUS_TEXELS = 1.5;
const HALF_RES_BILATERAL_MIN_LINEAR_DEPTH_M = 0.25;
const HALF_RES_BILATERAL_MIN_WEIGHT_SUM = 0.0001;
const HALF_RES_BILATERAL_NORMAL_EPSILON = 1e-5;
const TRAA_DISOCCLUSION_DEPTH_THRESHOLD = 0.0025;
const TRAA_EDGE_DEPTH_DIFFERENCE = 0.0006;
const SSR_NON_METAL_MASK_RANGE = 0.05;
const SSGI_MAX_ADDITIVE_EXPOSED_FLOOR = 0.025;
const SSGI_FLOOR_EXPOSURE_DENOM_MIN = 0.5;
const MIDDLE_GRAY_EXPOSURE_LUMA = 0.18;
const FILMIC_SHADOW_CONTRAST_FLOOR = 0.68;
const FILMIC_HIGHLIGHT_CONTRAST_CEIL = 1.48;

const HALF_RES_CROSS_OFFSETS = [
  [0, 0],
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
] as const;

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
  readonly scene?: Scene | undefined;
}

export interface PostAaBloomAttachmentContext {
  readonly quality: ResolvedQualityPolicy;
  readonly mrt: Pick<PipelineMrtNodes, 'depthNode' | 'velocityNode'>;
  readonly camera: Camera;
  readonly renderer: Pick<WebGPURenderer, 'toneMapping' | 'outputColorSpace'>;
  readonly renderPipeline: Pick<RenderPipeline, 'outputColorTransform'>;
}

function safeNormalizeViewNormal(normalSample: Node<'vec3'>): Node<'vec3'> {
  return normalSample.div(max(normalSample.length(), float(HALF_RES_BILATERAL_NORMAL_EPSILON)));
}

function computeHalfResBilateralTapWeight(params: {
  readonly sampleUv: Node<'vec2'>;
  readonly spatialWeight: Node<'float'>;
  readonly centerLinearDepthMeters: Node<'float'>;
  readonly centerNormal: Node<'vec3'>;
  readonly depthTexture: TextureNode;
  readonly normalTexture: TextureNode;
  readonly cameraNearNode: Node<'float'>;
  readonly cameraFarNode: Node<'float'>;
}): { readonly isForeground: Node<'bool'>; readonly weight: Node<'float'> } {
  const {
    sampleUv,
    spatialWeight,
    centerLinearDepthMeters,
    centerNormal,
    depthTexture,
    normalTexture,
    cameraNearNode,
    cameraFarNode,
  } = params;
  const representativeRawDepth = depthTexture.sample(sampleUv).r;
  const isForeground = isBackgroundDepth(representativeRawDepth).not();
  const sampleLinearDepthMeters = abs(
    perspectiveDepthToViewZ(representativeRawDepth, cameraNearNode, cameraFarNode),
  );
  const relativeDepthDiff = abs(sampleLinearDepthMeters.sub(centerLinearDepthMeters)).div(
    max(centerLinearDepthMeters, float(HALF_RES_BILATERAL_MIN_LINEAR_DEPTH_M)),
  );
  const scaledDepthExponent = relativeDepthDiff
    .mul(relativeDepthDiff)
    .mul(float(HALF_RES_BILATERAL_DEPTH_SHARPNESS));
  const depthWeight = float(1.0).div(
    float(1.0).add(scaledDepthExponent).add(scaledDepthExponent.mul(scaledDepthExponent).mul(0.5)),
  );
  const sampleNormal = safeNormalizeViewNormal(normalTexture.sample(sampleUv).xyz);
  const normalAlignment = clamp(dot(centerNormal, sampleNormal), 0.0, 1.0);
  const normalWeight = normalAlignment
    .mul(sqrt(normalAlignment))
    .mul(1.0 - HALF_RES_BILATERAL_NORMAL_FLOOR)
    .add(HALF_RES_BILATERAL_NORMAL_FLOOR);
  const weight = select(isForeground, spatialWeight.mul(depthWeight).mul(normalWeight), float(0.0));
  return { isForeground, weight };
}

function denoiseHalfResSsgi(
  rawGiTexture: TextureNode<'vec3'>,
  rawAoTexture: TextureNode<'float'>,
  normalTexture: TextureNode,
  depthTexture: TextureNode,
  camera: PerspectiveCamera,
  resolutionScale: number,
): Node<'vec4'> {
  const lumaWeights = vec3(REC709_LUMA_R, REC709_LUMA_G, REC709_LUMA_B);
  const karisClampGi = (giSample: Node<'vec3'>): Node<'vec3'> =>
    giSample.div(float(1.0).add(dot(giSample, lumaWeights).mul(KARIS_GI_LUMA_DAMPING)));
  const cameraNearNode = reference('near', 'float', camera);
  const cameraFarNode = reference('far', 'float', camera);

  return Fn(() => {
    const centerUv = screenUV;
    const centerRawDepth = depthTexture.sample(centerUv).r;
    const centerLinearDepthMeters = abs(
      perspectiveDepthToViewZ(centerRawDepth, cameraNearNode, cameraFarNode),
    );
    const centerNormal = safeNormalizeViewNormal(normalTexture.sample(centerUv).xyz);
    const halfResSize = max(vec2(1.0), floor(screenSize.mul(resolutionScale).add(0.5)));
    const halfCoord = centerUv.mul(halfResSize).sub(0.5);
    const nearestTexel = floor(halfCoord.add(0.5));

    let giSum: Node<'vec3'> = vec3(0.0);
    let giWeightSum: Node<'float'> = float(0.0);
    let validGiTapCount: Node<'float'> = float(0.0);
    let peakGi: Node<'vec3'> = vec3(0.0);
    let peakGiWeight: Node<'float'> = float(0.0);
    let peakGiLuma: Node<'float'> = float(-1.0);

    let aoSum: Node<'float'> = float(0.0);
    let aoWeightSum: Node<'float'> = float(0.0);

    for (const [offsetX, offsetY] of HALF_RES_CROSS_OFFSETS) {
      const isCenter = offsetX === 0 && offsetY === 0;
      const tapTexel = nearestTexel.add(vec2(offsetX, offsetY));
      const sampleUv = clamp(tapTexel.add(vec2(0.5)).div(halfResSize), vec2(0.001), vec2(0.999));
      const texelDelta = abs(tapTexel.sub(halfCoord));
      const spatialWeightX = float(1.0).sub(
        smoothstep(0.0, HALF_RES_BILATERAL_KERNEL_RADIUS_TEXELS, texelDelta.x),
      );
      const spatialWeightY = float(1.0).sub(
        smoothstep(0.0, HALF_RES_BILATERAL_KERNEL_RADIUS_TEXELS, texelDelta.y),
      );
      const spatialWeight = spatialWeightX.mul(spatialWeightY);
      const { isForeground, weight: bilateralWeight } = isCenter
        ? { isForeground: isBackgroundDepth(centerRawDepth).not(), weight: spatialWeight }
        : computeHalfResBilateralTapWeight({
            sampleUv,
            spatialWeight,
            centerLinearDepthMeters,
            centerNormal,
            depthTexture,
            normalTexture,
            cameraNearNode,
            cameraFarNode,
          });

      const rawSampleGi = rawGiTexture.sample(sampleUv).rgb;
      const sampleGiValid = isForeground
        .and(bilateralWeight.greaterThan(HALF_RES_BILATERAL_MIN_WEIGHT_SUM))
        .and(isFiniteNonNegativeRgb(rawSampleGi, MAX_VALID_SSGI_RADIANCE));
      const safeSampleGi = select(sampleGiValid, karisClampGi(rawSampleGi), vec3(0.0));
      const giWeight = select(sampleGiValid, bilateralWeight, float(0.0));
      const sampleGiLuma = dot(safeSampleGi, lumaWeights);

      giSum = giSum.add(safeSampleGi.mul(giWeight));
      giWeightSum = giWeightSum.add(giWeight);
      validGiTapCount = validGiTapCount.add(select(sampleGiValid, float(1.0), float(0.0)));

      const isNewPeak = sampleGiValid.and(sampleGiLuma.greaterThan(peakGiLuma));
      peakGiLuma = select(isNewPeak, sampleGiLuma, peakGiLuma);
      peakGi = select(isNewPeak, safeSampleGi, peakGi);
      peakGiWeight = select(isNewPeak, giWeight, peakGiWeight);

      const rawSampleAo = clamp(rawAoTexture.sample(sampleUv).r, 0.0, 1.0);
      aoSum = aoSum.add(rawSampleAo.mul(bilateralWeight));
      aoWeightSum = aoWeightSum.add(bilateralWeight);
    }

    const canTrimPeakOutlier = validGiTapCount.greaterThan(2.5);
    const effectiveGiSum = select(
      canTrimPeakOutlier,
      max(vec3(0.0), giSum.sub(peakGi.mul(peakGiWeight))),
      giSum,
    );
    const effectiveGiWeightSum = select(
      canTrimPeakOutlier,
      max(float(0.0), giWeightSum.sub(peakGiWeight)),
      giWeightSum,
    );
    const denoisedGi = select(
      effectiveGiWeightSum.greaterThan(HALF_RES_BILATERAL_MIN_WEIGHT_SUM),
      effectiveGiSum.div(effectiveGiWeightSum),
      vec3(0.0),
    );
    const denoisedAo = select(
      aoWeightSum.greaterThan(HALF_RES_BILATERAL_MIN_WEIGHT_SUM),
      clamp(aoSum.div(aoWeightSum), 0.0, 1.0),
      float(1.0),
    );
    return vec4(denoisedGi, denoisedAo);
  })();
}

function denoiseHalfResAo(
  rawAoTexture: TextureNode<'float'>,
  normalTexture: TextureNode,
  depthTexture: TextureNode,
  camera: PerspectiveCamera,
  resolutionScale: number,
): Node<'float'> {
  const cameraNearNode = reference('near', 'float', camera);
  const cameraFarNode = reference('far', 'float', camera);

  return Fn(() => {
    const centerUv = screenUV;
    const centerRawDepth = depthTexture.sample(centerUv).r;
    const centerLinearDepthMeters = abs(
      perspectiveDepthToViewZ(centerRawDepth, cameraNearNode, cameraFarNode),
    );
    const centerNormal = safeNormalizeViewNormal(normalTexture.sample(centerUv).xyz);
    const halfResSize = max(vec2(1.0), floor(screenSize.mul(resolutionScale).add(0.5)));
    const halfCoord = centerUv.mul(halfResSize).sub(0.5);
    const nearestTexel = floor(halfCoord.add(0.5));

    let aoSum: Node<'float'> = float(0.0);
    let aoWeightSum: Node<'float'> = float(0.0);

    for (const [offsetX, offsetY] of HALF_RES_CROSS_OFFSETS) {
      const isCenter = offsetX === 0 && offsetY === 0;
      const tapTexel = nearestTexel.add(vec2(offsetX, offsetY));
      const sampleUv = clamp(tapTexel.add(vec2(0.5)).div(halfResSize), vec2(0.001), vec2(0.999));
      const texelDelta = abs(tapTexel.sub(halfCoord));
      const spatialWeightX = float(1.0).sub(
        smoothstep(0.0, HALF_RES_BILATERAL_KERNEL_RADIUS_TEXELS, texelDelta.x),
      );
      const spatialWeightY = float(1.0).sub(
        smoothstep(0.0, HALF_RES_BILATERAL_KERNEL_RADIUS_TEXELS, texelDelta.y),
      );
      const spatialWeight = spatialWeightX.mul(spatialWeightY);
      const { weight: bilateralWeight } = isCenter
        ? { weight: spatialWeight }
        : computeHalfResBilateralTapWeight({
            sampleUv,
            spatialWeight,
            centerLinearDepthMeters,
            centerNormal,
            depthTexture,
            normalTexture,
            cameraNearNode,
            cameraFarNode,
          });

      const rawSampleAo = clamp(rawAoTexture.sample(sampleUv).r, 0.0, 1.0);
      aoSum = aoSum.add(rawSampleAo.mul(bilateralWeight));
      aoWeightSum = aoWeightSum.add(bilateralWeight);
    }

    return select(
      aoWeightSum.greaterThan(HALF_RES_BILATERAL_MIN_WEIGHT_SUM),
      clamp(aoSum.div(aoWeightSum), 0.0, 1.0),
      float(1.0),
    );
  })();
}

export class PostProcessingSystem {
  private readonly uBloomStrength = uniform(0.05);
  private readonly uExposure = uniform(1.0);
  private readonly uGoldenFactor = uniform(0.0);
  private readonly uNightFactor = uniform(0.0);
  private readonly uGradingParams = uniform(new Vector4(0.0, 0.0, 1.0, 1.0));
  private readonly uSsrMaxRoughness = uniform(0.45);
  private readonly lensFlare = new CelestialLensFlare();
  private readonly volumetricGodRays = new VolumetricGodRaysSystem();
  private cloudColorNode: TextureNode | null = null;
  private postOverlayFactory: ((depthNode: TextureNode, camera: Camera) => Node<'vec4'>) | null =
    null;

  private activeSsgiNode: SSGINode | null = null;
  private activeSsrNode: SSRNode | null = null;
  private activeTraaNode: StabilizedTraaNode | null = null;
  private activeBloomNode: PhysicalBloomNode | null = null;
  private disposed = false;

  setCloudColorNode(cloudColorNode: TextureNode | null): void {
    this.cloudColorNode = cloudColorNode;
  }

  setPostOverlayFactory(
    factory: ((depthNode: TextureNode, camera: Camera) => Node<'vec4'>) | null,
  ): void {
    this.postOverlayFactory = factory;
  }

  getLensFlare(): CelestialLensFlare {
    return this.lensFlare;
  }

  getVolumetricGodRays(): VolumetricGodRaysSystem {
    return this.volumetricGodRays;
  }

  getActiveGodRaysNode(): VolumetricGodRaysPassNode | null {
    return this.volumetricGodRays.getActivePassNode();
  }

  getActiveBloomNode(): PhysicalBloomNode | null {
    return this.activeBloomNode;
  }

  getActiveSsgiNode(): SSGINode | null {
    return this.activeSsgiNode;
  }

  getActiveTraaNode(): StabilizedTraaNode | null {
    return this.activeTraaNode;
  }

  readonly giSsrHook = (colorNode: Node<'vec4'>, ctx: GiSsrAttachmentContext): Node<'vec4'> => {
    this.disposeGiSsrNodes();
    if (this.disposed) return colorNode;

    const { quality, mrt, camera, scene } = ctx;
    const hasGi = quality.gi.mode !== 'none';
    const hasSsr = quality.ssr.enabled;
    if (!hasGi && !hasSsr) return colorNode;

    let aoNode: Node<'float'> | null = null;
    let giNode: Node<'vec3'> | null = null;
    let ssrNode: TextureNode | null = null;

    if (quality.gi.mode === 'ssgi') {
      const ssgiPass = ssgi(colorNode, mrt.depthNode, mrt.normalNode, camera as PerspectiveCamera);
      ssgiPass.sliceCount.value = quality.gi.sliceCount;
      ssgiPass.stepCount.value = quality.gi.stepCount;
      ssgiPass.resolutionScale = quality.gi.resolutionScale;
      ssgiPass.useTemporalFiltering = false;
      ssgiPass.useScreenSpaceSampling.value = false;
      ssgiPass.radius.value = SSGI_WORLD_RADIUS_METERS;
      ssgiPass.useLinearThickness.value = true;
      ssgiPass.aoIntensity.value = 1.0;
      ssgiPass.giIntensity.value = 2.0;
      registerRenderStageOwner(ssgiPass, RENDER_STAGES.giAo);
      this.activeSsgiNode = ssgiPass;

      const filteredGiAo = denoiseHalfResSsgi(
        ssgiPass.getGINode(),
        ssgiPass.getAONode(),
        mrt.normalNode,
        mrt.depthNode,
        camera as PerspectiveCamera,
        ssgiPass.resolutionScale,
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
      horizonBitmaskGtaoPass.sliceCount.value = quality.gi.sliceCount;
      horizonBitmaskGtaoPass.stepCount.value = quality.gi.stepCount;
      horizonBitmaskGtaoPass.resolutionScale = quality.gi.resolutionScale;
      horizonBitmaskGtaoPass.useTemporalFiltering = false;
      horizonBitmaskGtaoPass.useScreenSpaceSampling.value = false;
      horizonBitmaskGtaoPass.radius.value = SSGI_WORLD_RADIUS_METERS;
      horizonBitmaskGtaoPass.useLinearThickness.value = true;
      horizonBitmaskGtaoPass.aoIntensity.value = 1.0;
      horizonBitmaskGtaoPass.giIntensity.value = 0.0;
      registerRenderStageOwner(horizonBitmaskGtaoPass, RENDER_STAGES.giAo);
      this.activeSsgiNode = horizonBitmaskGtaoPass;

      aoNode = denoiseHalfResAo(
        horizonBitmaskGtaoPass.getAONode(),
        mrt.normalNode,
        mrt.depthNode,
        camera as PerspectiveCamera,
        horizonBitmaskGtaoPass.resolutionScale,
      );
    }

    if (hasSsr) {
      this.uSsrMaxRoughness.value = quality.ssr.maxRoughness;
      const roughnessNode = Fn(() => {
        const pixelRoughness = mrt.metalRoughnessNode.g;
        pixelRoughness.greaterThan(this.uSsrMaxRoughness).discard();
        return pixelRoughness;
      })();
      const ssrPass = new GatedMetallicSsrNode(
        colorNode,
        mrt.depthNode,
        texture<'vec3'>(mrt.normalNode),
        {
          stochastic: quality.ssr.stochastic,
          metalnessNode: mrt.metalRoughnessNode.r,
          roughnessNode,
          reflectNonMetals: false,
          camera,
          scene: scene ?? null,
          readMaxRoughness: () => this.uSsrMaxRoughness.value,
        },
      );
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
      registerRenderStageOwner(ssrPass, RENDER_STAGES.ssr);
      this.activeSsrNode = ssrPass;

      ssrNode =
        !quality.ssr.stochastic && ssrInternals._textureNode
          ? ssrInternals._textureNode
          : ssrPass.getTextureNode();
    }

    return Fn(() => {
      const isBg = isBackgroundDepth(mrt.depthNode.r);
      const outRgb = colorNode.rgb.toVar();

      If(isBg.not(), () => {
        const litVar = outRgb.toVar();

        if (aoNode && giNode) {
          const exposureNormalizedGiFloor = float(SSGI_MAX_ADDITIVE_EXPOSED_FLOOR).div(
            max(this.uExposure, float(SSGI_FLOOR_EXPOSURE_DENOM_MIN)),
          );
          const safeGi = min(giNode, litVar.mul(0.85).add(vec3(exposureNormalizedGiFloor)));
          litVar.assign(litVar.mul(aoNode).add(safeGi));
        } else if (aoNode) {
          litVar.assign(litVar.mul(aoNode));
        }

        if (ssrNode) {
          const roughFade = float(1.0).sub(
            smoothstep(
              this.uSsrMaxRoughness.mul(0.5),
              this.uSsrMaxRoughness,
              mrt.metalRoughnessNode.g,
            ),
          );
          const surfaceEligibilityMask = quality.ssr.stochastic
            ? roughFade
            : roughFade.mul(smoothstep(0.0, SSR_NON_METAL_MASK_RANGE, mrt.metalRoughnessNode.r));
          If(surfaceEligibilityMask.greaterThan(0.0001), () => {
            const finiteSsrRgb = sanitizeFiniteNonNegativeRgb(
              ssrNode.level(float(0)).rgb,
              MAX_VALID_SSR_RADIANCE,
            );
            const ssrLum = dot(finiteSsrRgb, vec3(REC709_LUMA_R, REC709_LUMA_G, REC709_LUMA_B));
            const karisClampedSsr = finiteSsrRgb.div(
              float(1.0).add(ssrLum.mul(KARIS_SSR_LUMA_DAMPING)),
            );
            litVar.addAssign(karisClampedSsr.mul(surfaceEligibilityMask));
          });
        }

        outRgb.assign(litVar);
      });

      return vec4(outRgb, colorNode.a);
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

    const nightMistNearNode = reference('near', 'float', camera);
    const nightMistFarNode = reference('far', 'float', camera);
    let current: Node<'vec4'> = colorNode;

    if (quality.post.antiAliasing === 'traa') {
      const traaPass = stabilizedTraa(current, mrt.depthNode, mrt.velocityNode, camera);
      traaPass.useSubpixelCorrection = false;
      traaPass.depthThreshold = TRAA_DISOCCLUSION_DEPTH_THRESHOLD;
      traaPass.edgeDepthDiff = TRAA_EDGE_DEPTH_DIFFERENCE;
      registerRenderStageOwner(traaPass, RENDER_STAGES.traa);
      this.activeTraaNode = traaPass;
      current = traaPass;
    } else if (quality.post.bloom || quality.post.antiAliasing === 'fxaa') {
      current = convertToTexture(current);
      registerRenderStageOwner(current, RENDER_STAGES.finalOutput);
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
          mix(float(2.15), float(1.05), this.uNightFactor),
          mix(float(1.18), float(0.72), max(this.uGoldenFactor, this.uNightFactor.mul(0.65))),
        );
        const highlightExcess = max(float(0.0), exposureNormalizedLuma.sub(bloomThreshold));
        const softKneeWeight = highlightExcess
          .mul(highlightExcess)
          .div(highlightExcess.add(0.38))
          .div(max(exposureNormalizedLuma, 0.0001));
        const solarOverexposureBypass = smoothstep(float(2.4), float(6.5), exposureNormalizedLuma);
        const skyGlareSuppression = select(
          isBg,
          mix(float(0.14), float(0.92), solarOverexposureBypass),
          float(1.0),
        );
        const peakBloomCap = select(
          isBg,
          mix(float(3.0), float(12.0), solarOverexposureBypass),
          float(3.0),
        );
        const cappedHighlightWeight = min(
          softKneeWeight,
          peakBloomCap.div(max(exposureNormalizedLuma, 0.0001)),
        ).mul(skyGlareSuppression);
        const goldBloomTint = mix(vec3(1.0), vec3(1.3, 0.92, 0.36), this.uGoldenFactor);
        return vec4(
          positiveRgb.mul(cappedHighlightWeight).mul(goldBloomTint),
          frozenPreBloomSource.a,
        );
      })();
      const bloomPass = physicalBloom(bloomInput, this.uBloomStrength, 0.46);
      bloomPass.setResolutionScale(0.5);
      registerRenderStageOwner(bloomPass, RENDER_STAGES.bloom);
      this.activeBloomNode = bloomPass;
      current = vec4(frozenPreBloomSource.rgb.add(bloomPass.rgb), frozenPreBloomSource.a);
    }

    current = this.volumetricGodRays.createCompositeNode({
      colorNode: current,
      depthNode: mrt.depthNode,
      camera,
      qualityTier: quality.tier,
      cloudColorNode: this.cloudColorNode,
    });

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
    const preGradingColor = current;
    const rawNightDepth = mrt.depthNode.r;
    const isNightForeground = isBackgroundDepth(rawNightDepth).not();
    const nightLinearDistM = abs(
      perspectiveDepthToViewZ(rawNightDepth, nightMistNearNode, nightMistFarNode),
    );
    const nightDistFog = float(1.0).sub(exp(max(nightLinearDistM.sub(26.0), 0.0).mul(-0.0016)));
    const nightMistAmount = select(
      isNightForeground,
      clamp(nightDistFog.mul(0.55), 0.0, 0.55).mul(this.uNightFactor),
      float(0.0),
    );
    const nightMistColor = mix(
      vec3(0.0016, 0.0054, 0.019),
      vec3(0.0055, 0.019, 0.052),
      smoothstep(45.0, 420.0, nightLinearDistM),
    );
    const nightMistedRgb = mix(preGradingColor.rgb, nightMistColor, nightMistAmount);

    const balancedRgb = max(vec3(0.0), nightMistedRgb.mul(whiteBalance));
    const balancedLuma = dot(balancedRgb, vec3(REC709_LUMA_R, REC709_LUMA_G, REC709_LUMA_B));
    const exposureBalancedLuma = max(balancedLuma.mul(this.uExposure), 0.0001);
    const filmicContrastPower = mix(float(1.02), float(1.13), this.uGoldenFactor).add(
      this.uNightFactor.mul(0.13),
    );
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
    const nocturnalHighlightMask = smoothstep(0.32, 1.35, targetExposureLuma).mul(
      this.uNightFactor,
    );
    const nocturnalHighlightTint = mix(
      vec3(1.0),
      vec3(0.88, 0.97, 1.15),
      nocturnalHighlightMask.mul(0.55),
    );
    const gradedRgb = max(
      vec3(0.0),
      saturation(
        contrastedRgb.mul(goldenHighlightTint).mul(nocturnalHighlightTint),
        saturationAmount,
      ),
    );
    current = this.lensFlare.createOverlayNode(
      vec4(gradedRgb, current.a),
      mrt.depthNode,
      this.cloudColorNode,
    );

    const displayOut = renderOutput(current, renderer.toneMapping, renderer.outputColorSpace);

    let finalNode: Node<'vec4'> = displayOut;
    if (quality.post.antiAliasing === 'fxaa' || quality.post.antiAliasing === 'traa') {
      const fxaaPass = fxaa(displayOut) as FXAANode & Node<'vec4'>;
      registerRenderStageOwner(fxaaPass, RENDER_STAGES.finalOutput);
      finalNode = fxaaPass;
    }

    if (this.postOverlayFactory) {
      const overlayNode = this.postOverlayFactory(mrt.depthNode, camera);
      const blendedRgb = finalNode.rgb
        .mul(float(1.0).sub(clamp(overlayNode.a, 0.0, 1.0)))
        .add(overlayNode.rgb);
      return vec4(blendedRgb, finalNode.a);
    }

    return finalNode;
  };

  update(
    celestial: Pick<
      CelestialLightingState,
      | 'bloomIntensity'
      | 'exposureEv100'
      | 'gradingTemperature'
      | 'gradingTint'
      | 'gradingSaturation'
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
    >,
    flareContext?: {
      readonly camera: Camera;
      readonly horizonVisibility: number;
      readonly viewportAspect: number;
      readonly elapsedSeconds: number;
      readonly qualityTier: QualityTier;
    },
  ): void {
    if (this.disposed) return;
    const exposureScale = computeExposureFromEv100(celestial.exposureEv100);
    this.uBloomStrength.value = Math.max(0, celestial.bloomIntensity);
    this.uExposure.value = exposureScale;
    const lowSun = Math.max(0, Math.min(1, (24 - celestial.sunElevationDeg) / 15));
    const warmGrade = Math.max(0, Math.min(1, celestial.gradingTemperature / 0.36));
    this.uGoldenFactor.value = lowSun * warmGrade * celestial.sunHorizonVisibility;
    const nightT = Math.max(0, Math.min(1, (-celestial.sunElevationDeg - 2) / 14));
    this.uNightFactor.value = nightT * nightT * (3 - 2 * nightT);
    const blueHourCoolBlend = Math.max(0, Math.min(1, (1.5 - celestial.sunElevationDeg) / 5.0));
    const smoothBlueHourCool = blueHourCoolBlend * blueHourCoolBlend * (3 - 2 * blueHourCoolBlend);
    const effectiveTemperature =
      celestial.gradingTemperature * (1 - smoothBlueHourCool) +
      Math.min(celestial.gradingTemperature, -0.06) * smoothBlueHourCool;
    this.uGradingParams.value.set(
      effectiveTemperature,
      celestial.gradingTint,
      celestial.gradingSaturation,
      1.0,
    );
    if (flareContext) {
      this.lensFlare.update({
        camera: flareContext.camera,
        celestial,
        horizonVisibility: flareContext.horizonVisibility,
        viewportAspect: flareContext.viewportAspect,
        exposureScale,
        elapsedSeconds: flareContext.elapsedSeconds,
        qualityTier: flareContext.qualityTier,
      });
      this.volumetricGodRays.update({
        camera: flareContext.camera,
        celestial,
        viewportAspect: flareContext.viewportAspect,
        exposureScale,
        elapsedSeconds: flareContext.elapsedSeconds,
        qualityTier: flareContext.qualityTier,
      });
    }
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
    this.volumetricGodRays.disposePassNode();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeGiSsrNodes();
    this.disposePostNodes();
    this.volumetricGodRays.dispose();
  }
}
