import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import {
  Fn,
  If,
  abs,
  clamp,
  context,
  dot,
  exp,
  float,
  interleavedGradientNoise,
  isBackgroundDepth,
  length,
  max,
  min,
  mix,
  perspectiveDepthToViewZ,
  pow,
  reference,
  screenCoordinate,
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
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Node,
  NodeMaterial,
  NodeUpdateType,
  QuadMesh,
  RenderTarget,
  RendererUtils,
  Vector2,
  Vector3,
  Vector4,
  type Camera,
  type NodeBuilder,
  type NodeFrame,
  type PerspectiveCamera,
  type UniformNode,
  type WebGPURenderer,
} from 'three/webgpu';
import type { CelestialLightingState } from './atmosphere/time-of-day';
import type { QualityTier } from './quality';
import {
  RENDER_STAGES,
  registerRenderStageOwner,
  tagRenderStageResource,
} from './render-stage-profiler';

const PROJECTION_FAR_DISTANCE_M = 1000.0;
const MIN_FORWARD_ALIGNMENT = 0.12;
const FULL_FORWARD_ALIGNMENT = 0.36;
const OFFSCREEN_EDGE_MARGIN_UV = 0.88;
const OFFSCREEN_EDGE_FADE_WIDTH_UV = 0.42;
const MAX_MARCH_SPAN_UV = 0.84;
const MIN_EXPOSURE_NORMALIZATION = 0.35;
const ACTIVE_SHAFTS_EPSILON = 0.0005;

const SUN_SHAFTS_BASE_INTENSITY = 0.58;
const SUN_GOLDEN_SHAFTS_BOOST = 0.78;
const SUN_LOW_ELEVATION_CEIL_DEG = 28.0;
const SUN_LOW_ELEVATION_SPAN_DEG = 23.0;
const SUN_MIDDAY_PHASE_G = 0.72;
const SUN_GOLDEN_PHASE_G = 0.78;

const MOON_SHAFTS_BASE_INTENSITY = 0.54;
const MOON_MIN_PHASE_THRESHOLD = 0.08;
const MOON_DAYLIGHT_SUPPRESSION = 0.92;
const MOON_PHASE_G = 0.8;

const CLOUD_TRANSMITTANCE_DECAY = 4.8;
const RADIAL_MARCH_DECAY = 1.02;
const SOURCE_CONE_FALLOFF = 0.8;
const SHAFT_CONTRAST_EXPONENT = 1.42;
const NORMALIZED_DEPTH_RANGE_M = 240.0;
const AIR_COLUMN_NEAR_M = 2.0;
const AIR_COLUMN_FULL_M = 36.0;
const AIR_COLUMN_MIN_WEIGHT = 0.3;
const FOREGROUND_OCCLUDER_SHAFT_BOOST = 1.88;
const CLEAR_SKY_SHAFT_WEIGHT = 0.24;
const CLOUD_BREAK_SHAFT_WEIGHT = 1.32;
const SOFT_HIGHLIGHT_COMPRESSION = 0.45;
const WIDE_MIE_PHASE_G = 0.44;

const TIER_CONFIG: Record<
  QualityTier,
  { readonly resolutionScale: number; readonly stepCount: number }
> = {
  high: { resolutionScale: 0.42, stepCount: 24 },
  balanced: { resolutionScale: 0.35, stepCount: 18 },
  low: { resolutionScale: 0.28, stepCount: 12 },
};

const BILATERAL_BLUR_TAPS: readonly (readonly [number, number, number])[] = [
  [0.0, 0.0, 0.26],
  [-1.25, 0.0, 0.115],
  [1.25, 0.0, 0.115],
  [0.0, -1.25, 0.115],
  [0.0, 1.25, 0.115],
  [-0.95, -0.95, 0.07],
  [0.95, -0.95, 0.07],
  [-0.95, 0.95, 0.07],
  [0.95, 0.95, 0.07],
];

interface ExtendedNodeBuilder extends NodeBuilder {
  getSharedContext(): Record<string, unknown>;
}

const sharedQuadMesh = new QuadMesh(new NodeMaterial());
const scratchBufferSize = new Vector2();
const scratchViewProj = new Matrix4();
const scratchInvViewProj = new Matrix4();
const scratchLightWorldPos = new Vector3();
const scratchProjectedNdc = new Vector3();
const scratchCameraForward = new Vector3();
let savedRendererState: RendererUtils.RendererState;

export type ActiveGodRaysCelestialSource = 'none' | 'sun' | 'moon';

export interface VolumetricGodRaysFrameInput {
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
  readonly viewportAspect: number;
  readonly exposureScale: number;
  readonly elapsedSeconds: number;
  readonly qualityTier: QualityTier;
}

export interface VolumetricGodRaysFrameState {
  readonly activeSource: ActiveGodRaysCelestialSource;
  readonly screenUvX: number;
  readonly screenUvY: number;
  readonly viewportAspect: number;
  readonly activeIntensity: number;
  readonly moonBlend: number;
  readonly phaseG: number;
  readonly shaftColorRgb: readonly [number, number, number];
  readonly lightDirWorld: readonly [number, number, number];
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

interface ProjectedGodRayCandidate {
  readonly screenUvX: number;
  readonly screenUvY: number;
  readonly directionalVisibility: number;
}

function projectCelestialForGodRays(
  camera: Camera,
  directionWorld: Vector3,
  cameraForward: Vector3,
  viewProjMatrix: Matrix4,
): ProjectedGodRayCandidate | null {
  const forwardDot = cameraForward.dot(directionWorld);
  if (forwardDot <= MIN_FORWARD_ALIGNMENT) {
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
  if (edgeDistance >= OFFSCREEN_EDGE_MARGIN_UV) {
    return null;
  }

  const edgeFade =
    1.0 -
    smoothstepScalar(
      OFFSCREEN_EDGE_MARGIN_UV - OFFSCREEN_EDGE_FADE_WIDTH_UV,
      OFFSCREEN_EDGE_MARGIN_UV,
      edgeDistance,
    );
  const forwardFade = smoothstepScalar(MIN_FORWARD_ALIGNMENT, FULL_FORWARD_ALIGNMENT, forwardDot);
  return {
    screenUvX,
    screenUvY,
    directionalVisibility: edgeFade * forwardFade,
  };
}

export function computeVolumetricGodRaysFrameState(
  input: VolumetricGodRaysFrameInput,
): VolumetricGodRaysFrameState {
  const safeAspect =
    Number.isFinite(input.viewportAspect) && input.viewportAspect > 0.1
      ? input.viewportAspect
      : 16 / 9;
  const exposureInverseScale = 1.0 / Math.max(MIN_EXPOSURE_NORMALIZATION, input.exposureScale);

  input.camera.updateMatrixWorld();
  scratchViewProj.multiplyMatrices(input.camera.projectionMatrix, input.camera.matrixWorldInverse);
  input.camera.getWorldDirection(scratchCameraForward);

  const lowSunFactor = smoothstepScalar(
    SUN_LOW_ELEVATION_CEIL_DEG,
    SUN_LOW_ELEVATION_CEIL_DEG - SUN_LOW_ELEVATION_SPAN_DEG,
    input.celestial.sunElevationDeg,
  );
  const sunRawStrength =
    clampUnit(input.celestial.sunHorizonVisibility) *
    clampUnit(input.celestial.illuminanceMultiplier) *
    (SUN_SHAFTS_BASE_INTENSITY + SUN_GOLDEN_SHAFTS_BOOST * lowSunFactor);

  const moonPhaseFactor = smoothstepScalar(
    MOON_MIN_PHASE_THRESHOLD,
    1.0,
    input.celestial.moonPhase,
  );
  const nightClearFactor =
    1.0 - clampUnit(input.celestial.sunHorizonVisibility) * MOON_DAYLIGHT_SUPPRESSION;
  const moonIlluminanceFactor = smoothstepScalar(
    0.01,
    0.22,
    input.celestial.finalMoonIlluminanceLux,
  );
  const moonRawStrength =
    clampUnit(input.celestial.moonHorizonVisibility) *
    moonPhaseFactor *
    nightClearFactor *
    (0.55 + 0.45 * moonIlluminanceFactor) *
    MOON_SHAFTS_BASE_INTENSITY;

  const sunProjected =
    sunRawStrength > ACTIVE_SHAFTS_EPSILON
      ? projectCelestialForGodRays(
          input.camera,
          input.celestial.sunDirection,
          scratchCameraForward,
          scratchViewProj,
        )
      : null;
  const moonProjected =
    moonRawStrength > ACTIVE_SHAFTS_EPSILON
      ? projectCelestialForGodRays(
          input.camera,
          input.celestial.moonDirection,
          scratchCameraForward,
          scratchViewProj,
        )
      : null;

  const sunEffective = sunProjected ? sunRawStrength * sunProjected.directionalVisibility : 0.0;
  const moonEffective = moonProjected ? moonRawStrength * moonProjected.directionalVisibility : 0.0;
  const qualityGain = input.qualityTier === 'low' ? 0.9 : 1.0;

  if (sunEffective >= moonEffective && sunEffective > ACTIVE_SHAFTS_EPSILON && sunProjected) {
    const sunDir = input.celestial.sunDirection;
    return {
      activeSource: 'sun',
      screenUvX: sunProjected.screenUvX,
      screenUvY: sunProjected.screenUvY,
      viewportAspect: safeAspect,
      activeIntensity: sunEffective * qualityGain,
      moonBlend: 0.0,
      phaseG: SUN_MIDDAY_PHASE_G + (SUN_GOLDEN_PHASE_G - SUN_MIDDAY_PHASE_G) * lowSunFactor,
      shaftColorRgb: [
        input.celestial.solarTint[0] * (1.02 + lowSunFactor * 0.14),
        input.celestial.solarTint[1] * (0.94 - lowSunFactor * 0.08),
        input.celestial.solarTint[2] * (0.8 - lowSunFactor * 0.24),
      ],
      lightDirWorld: [sunDir.x, sunDir.y, sunDir.z],
      exposureInverseScale,
    };
  }

  if (moonEffective > ACTIVE_SHAFTS_EPSILON && moonProjected) {
    const moonDir = input.celestial.moonDirection;
    return {
      activeSource: 'moon',
      screenUvX: moonProjected.screenUvX,
      screenUvY: moonProjected.screenUvY,
      viewportAspect: safeAspect,
      activeIntensity: moonEffective * qualityGain,
      moonBlend: 1.0,
      phaseG: MOON_PHASE_G,
      shaftColorRgb: [
        input.celestial.moonTint[0] * 0.88,
        input.celestial.moonTint[1] * 1.02,
        input.celestial.moonTint[2] * 1.24,
      ],
      lightDirWorld: [moonDir.x, moonDir.y, moonDir.z],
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
    phaseG: SUN_MIDDAY_PHASE_G,
    shaftColorRgb: [1.0, 1.0, 1.0],
    lightDirWorld: [0.0, 1.0, 0.0],
    exposureInverseScale,
  };
}

interface GodRaysUniformBundle {
  readonly uLightScreenState: UniformNode<'vec4', Vector4>;
  readonly uShaftColorMode: UniformNode<'vec4', Vector4>;
  readonly uLightDirPhase: UniformNode<'vec4', Vector4>;
  readonly uCameraPosTime: UniformNode<'vec4', Vector4>;
  readonly uExposureParams: UniformNode<'vec4', Vector4>;
  readonly uInvViewProj: UniformNode<'mat4', Matrix4>;
}

export class VolumetricGodRaysPassNode extends Node<'vec4'> {
  private readonly depthNode: TextureNode;
  private readonly cloudColorNode: TextureNode | null;
  private readonly camera: PerspectiveCamera;
  private readonly uniforms: GodRaysUniformBundle;
  private readonly resolutionScale: number;
  private readonly stepCount: number;
  private readonly readActiveIntensity: () => number;

  private readonly marchTarget: RenderTarget;
  private readonly blurTarget: RenderTarget;
  private readonly uHalfTexelSize = uniform(new Vector2(1, 1));
  private marchMaterial: NodeMaterial | null = null;
  private blurMaterial: NodeMaterial | null = null;
  private blurTexNode: Node<'vec4'> | null = null;
  private lastFullWidth = 0;
  private lastFullHeight = 0;
  private materialsBuilt = false;

  constructor(params: {
    readonly depthNode: TextureNode;
    readonly cloudColorNode: TextureNode | null;
    readonly camera: PerspectiveCamera;
    readonly uniforms: GodRaysUniformBundle;
    readonly qualityTier: QualityTier;
    readonly readActiveIntensity: () => number;
  }) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.depthNode = params.depthNode;
    this.cloudColorNode = params.cloudColorNode;
    this.camera = params.camera;
    this.uniforms = params.uniforms;
    const tierCfg = TIER_CONFIG[params.qualityTier];
    this.resolutionScale = tierCfg.resolutionScale;
    this.stepCount = tierCfg.stepCount;
    this.readActiveIntensity = params.readActiveIntensity;

    const targetOptions = {
      depthBuffer: false,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      generateMipmaps: false,
    };
    this.marchTarget = new RenderTarget(1, 1, targetOptions);
    this.marchTarget.texture.name = 'VolumetricGodRays.march';
    this.marchTarget.texture.generateMipmaps = false;
    tagRenderStageResource(this.marchTarget, RENDER_STAGES.volumetricGodRays);

    this.blurTarget = new RenderTarget(1, 1, targetOptions);
    this.blurTarget.texture.name = 'VolumetricGodRays.blur';
    this.blurTarget.texture.generateMipmaps = false;
    tagRenderStageResource(this.blurTarget, RENDER_STAGES.volumetricGodRays);
  }

  getOffscreenTargets(): readonly RenderTarget[] {
    return [this.marchTarget, this.blurTarget];
  }

  private ensureTargetSizes(fullWidth: number, fullHeight: number): void {
    if (fullWidth === this.lastFullWidth && fullHeight === this.lastFullHeight) {
      return;
    }
    this.lastFullWidth = fullWidth;
    this.lastFullHeight = fullHeight;
    const halfW = Math.max(2, Math.floor(fullWidth * this.resolutionScale));
    const halfH = Math.max(2, Math.floor(fullHeight * this.resolutionScale));
    this.marchTarget.setSize(halfW, halfH);
    this.blurTarget.setSize(halfW, halfH);
    this.uHalfTexelSize.value.set(1 / halfW, 1 / halfH);
  }

  override setup(builder: NodeBuilder): Node {
    this.depthNode.build(builder);
    if (this.cloudColorNode) {
      this.cloudColorNode.build(builder);
    }

    const sharedCtx = context((builder as ExtendedNodeBuilder).getSharedContext());

    if (!this.materialsBuilt) {
      const cameraNearNode = reference('near', 'float', this.camera);
      const cameraFarNode = reference('far', 'float', this.camera);
      const depthTex = this.depthNode;
      const cloudTex = this.cloudColorNode;
      const uLight = this.uniforms.uLightScreenState;
      const stepCount = this.stepCount;
      const invStepCount = 1.0 / stepCount;

      const marchMat = new NodeMaterial();
      marchMat.name = 'VolumetricGodRays.march';
      marchMat.contextNode = sharedCtx;
      marchMat.fragmentNode = Fn(() => {
        const pixelUv = screenUV;
        const lightUv = uLight.xy;
        const aspectVec = vec2(uLight.z, float(1.0));
        const toLight = lightUv.sub(pixelUv);
        const rawLen = length(toLight);
        const clampedSpan = min(rawLen, float(MAX_MARCH_SPAN_UV));
        const marchDelta = toLight.mul(clampedSpan.div(max(rawLen, float(0.0001))));
        const jitter = interleavedGradientNoise(screenCoordinate.xy);

        let scatterSum: Node<'float'> = float(0.0);
        let weightSum: Node<'float'> = float(0.0);

        for (let stepIdx = 0; stepIdx < stepCount; stepIdx++) {
          const t = jitter.add(float(stepIdx)).mul(invStepCount);
          const sampleUv = pixelUv.add(marchDelta.mul(t));
          const inBoundsX = smoothstep(float(0.0), float(0.004), sampleUv.x).mul(
            float(1.0).sub(smoothstep(float(0.996), float(1.0), sampleUv.x)),
          );
          const inBoundsY = smoothstep(float(0.0), float(0.004), sampleUv.y).mul(
            float(1.0).sub(smoothstep(float(0.996), float(1.0), sampleUv.y)),
          );
          const inBounds = inBoundsX.mul(inBoundsY);
          const clampedUv = clamp(sampleUv, vec2(0.001), vec2(0.999));

          const sampledDepth = depthTex.sample(clampedUv).r;
          const isSkySample = isBackgroundDepth(sampledDepth);
          const cloudTransmittance = cloudTex
            ? exp(clamp(cloudTex.sample(clampedUv).a, 0.0, 1.0).mul(-CLOUD_TRANSMITTANCE_DECAY))
            : float(1.0);
          const sampleDistAspect = length(sampleUv.sub(lightUv).mul(aspectVec));
          const sourceProximity = exp(
            sampleDistAspect.mul(sampleDistAspect).mul(-SOURCE_CONE_FALLOFF),
          );
          const emitter = select(isSkySample, cloudTransmittance, float(0.0))
            .mul(sourceProximity)
            .mul(inBounds);
          const stepWeight = exp(t.mul(-RADIAL_MARCH_DECAY));
          scatterSum = scatterSum.add(emitter.mul(stepWeight));
          weightSum = weightSum.add(stepWeight);
        }

        const rawScatter = scatterSum.div(max(weightSum, float(0.001)));
        const centerDepth = depthTex.sample(pixelUv).r;
        const centerIsSky = isBackgroundDepth(centerDepth);
        const centerLinearDistM = select(
          centerIsSky,
          float(NORMALIZED_DEPTH_RANGE_M),
          abs(perspectiveDepthToViewZ(centerDepth, cameraNearNode, cameraFarNode)),
        );
        const normalizedDepth = clamp(centerLinearDistM.div(NORMALIZED_DEPTH_RANGE_M), 0.0, 1.0);
        const centerCloudAlpha = cloudTex
          ? clamp(cloudTex.sample(pixelUv).a, 0.0, 1.0)
          : float(0.0);

        return vec4(
          rawScatter,
          normalizedDepth,
          select(centerIsSky, float(1.0), float(0.0)),
          centerCloudAlpha,
        );
      })();
      marchMat.needsUpdate = true;
      this.marchMaterial = marchMat;

      const marchTex = texture(this.marchTarget.texture);
      const texelSize = this.uHalfTexelSize;
      const blurMat = new NodeMaterial();
      blurMat.name = 'VolumetricGodRays.blur';
      blurMat.contextNode = sharedCtx;
      blurMat.fragmentNode = Fn(() => {
        const centerUv = screenUV;
        const centerSample = marchTex.sample(centerUv);
        const centerDepthNorm = centerSample.y;
        const centerSkyFlag = centerSample.z;

        let filteredScatter: Node<'float'> = float(0.0);
        let filteredWeight: Node<'float'> = float(0.0);

        for (const [offsetX, offsetY, spatialWeight] of BILATERAL_BLUR_TAPS) {
          const tapUv = clamp(
            centerUv.add(vec2(offsetX, offsetY).mul(texelSize)),
            vec2(0.001),
            vec2(0.999),
          );
          const tap = marchTex.sample(tapUv);
          const depthDiff = abs(tap.y.sub(centerDepthNorm));
          const skyMatch = float(1.0).sub(abs(tap.z.sub(centerSkyFlag)).mul(0.55));
          const bilateralWeight = exp(depthDiff.mul(-2.4)).mul(skyMatch).mul(spatialWeight);
          filteredScatter = filteredScatter.add(tap.x.mul(bilateralWeight));
          filteredWeight = filteredWeight.add(bilateralWeight);
        }

        const smoothScatter = filteredScatter.div(max(filteredWeight, float(0.0001)));
        return vec4(smoothScatter, centerSample.y, centerSample.z, centerSample.w);
      })();
      blurMat.needsUpdate = true;
      this.blurMaterial = blurMat;

      const blurTex = texture(this.blurTarget.texture);
      this.blurTexNode = Fn(() => blurTex.sample(screenUV))();
      this.materialsBuilt = true;
    } else {
      if (this.marchMaterial) this.marchMaterial.contextNode = sharedCtx;
      if (this.blurMaterial) this.blurMaterial.contextNode = sharedCtx;
    }

    if (!this.blurTexNode) {
      throw new Error('VolumetricGodRaysPassNode output expression was not initialized.');
    }
    return this.blurTexNode;
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const renderer = frame.renderer as WebGPURenderer | null;
    if (!renderer || !this.materialsBuilt) return undefined;
    if (this.readActiveIntensity() <= ACTIVE_SHAFTS_EPSILON) {
      return undefined;
    }

    const fullSize = renderer.getDrawingBufferSize(scratchBufferSize);
    this.ensureTargetSizes(Math.max(2, fullSize.width), Math.max(2, fullSize.height));

    savedRendererState = RendererUtils.resetRendererState(renderer, savedRendererState);

    if (this.marchMaterial) {
      renderer.setRenderTarget(this.marchTarget);
      sharedQuadMesh.material = this.marchMaterial;
      sharedQuadMesh.name = this.marchMaterial.name;
      sharedQuadMesh.render(renderer);
    }

    if (this.blurMaterial) {
      renderer.setRenderTarget(this.blurTarget);
      sharedQuadMesh.material = this.blurMaterial;
      sharedQuadMesh.name = this.blurMaterial.name;
      sharedQuadMesh.render(renderer);
    }

    renderer.setRenderTarget(null);
    RendererUtils.restoreRendererState(renderer, savedRendererState);
    return undefined;
  }

  override dispose(): void {
    super.dispose();
    this.marchTarget.dispose();
    this.blurTarget.dispose();
    this.marchMaterial?.dispose();
    this.blurMaterial?.dispose();
    this.marchMaterial = null;
    this.blurMaterial = null;
    this.blurTexNode = null;
  }
}

export class VolumetricGodRaysSystem {
  private readonly uLightScreenState = uniform(new Vector4(0.5, 0.5, 16 / 9, 0.0));
  private readonly uShaftColorMode = uniform(new Vector4(1.0, 1.0, 1.0, 0.0));
  private readonly uLightDirPhase = uniform(new Vector4(0.0, 1.0, 0.0, SUN_MIDDAY_PHASE_G));
  private readonly uCameraPosTime = uniform(new Vector4(0.0, 0.0, 0.0, 0.0));
  private readonly uExposureParams = uniform(new Vector4(1.0, 0.0, 0.0, 0.0));
  private readonly uInvViewProj = uniform(new Matrix4());

  private activePassNode: VolumetricGodRaysPassNode | null = null;
  private lastFrameState: VolumetricGodRaysFrameState = {
    activeSource: 'none',
    screenUvX: 0.5,
    screenUvY: 0.5,
    viewportAspect: 16 / 9,
    activeIntensity: 0.0,
    moonBlend: 0.0,
    phaseG: SUN_MIDDAY_PHASE_G,
    shaftColorRgb: [1.0, 1.0, 1.0],
    lightDirWorld: [0.0, 1.0, 0.0],
    exposureInverseScale: 1.0,
  };

  getLastFrameState(): VolumetricGodRaysFrameState {
    return this.lastFrameState;
  }

  getActivePassNode(): VolumetricGodRaysPassNode | null {
    return this.activePassNode;
  }

  update(input: VolumetricGodRaysFrameInput): VolumetricGodRaysFrameState {
    const state = computeVolumetricGodRaysFrameState(input);
    this.lastFrameState = state;
    this.uLightScreenState.value.set(
      state.screenUvX,
      state.screenUvY,
      state.viewportAspect,
      state.activeIntensity,
    );
    this.uShaftColorMode.value.set(
      state.shaftColorRgb[0],
      state.shaftColorRgb[1],
      state.shaftColorRgb[2],
      state.moonBlend,
    );
    this.uLightDirPhase.value.set(
      state.lightDirWorld[0],
      state.lightDirWorld[1],
      state.lightDirWorld[2],
      state.phaseG,
    );
    this.uCameraPosTime.value.set(
      input.camera.position.x,
      input.camera.position.y,
      input.camera.position.z,
      input.elapsedSeconds,
    );
    this.uExposureParams.value.set(state.exposureInverseScale, 0.0, 0.0, 0.0);
    scratchInvViewProj.copy(scratchViewProj).invert();
    this.uInvViewProj.value.copy(scratchInvViewProj);
    return state;
  }

  createCompositeNode(params: {
    readonly colorNode: Node<'vec4'>;
    readonly depthNode: TextureNode;
    readonly camera: Camera;
    readonly qualityTier: QualityTier;
    readonly cloudColorNode?: TextureNode | null;
  }): Node<'vec4'> {
    this.disposePassNode();

    const passNode = new VolumetricGodRaysPassNode({
      depthNode: params.depthNode,
      cloudColorNode: params.cloudColorNode ?? null,
      camera: params.camera as PerspectiveCamera,
      uniforms: {
        uLightScreenState: this.uLightScreenState,
        uShaftColorMode: this.uShaftColorMode,
        uLightDirPhase: this.uLightDirPhase,
        uCameraPosTime: this.uCameraPosTime,
        uExposureParams: this.uExposureParams,
        uInvViewProj: this.uInvViewProj,
      },
      qualityTier: params.qualityTier,
      readActiveIntensity: () => this.lastFrameState.activeIntensity,
    });
    registerRenderStageOwner(passNode, RENDER_STAGES.volumetricGodRays);
    this.activePassNode = passNode;

    const cameraNearNode = reference('near', 'float', params.camera);
    const cameraFarNode = reference('far', 'float', params.camera);

    return Fn(() => {
      const outRgb = params.colorNode.rgb.toVar();
      const activeIntensity = this.uLightScreenState.w;

      If(activeIntensity.greaterThan(ACTIVE_SHAFTS_EPSILON), () => {
        const pixelUv = screenUV;
        const shaftSample = passNode;
        const smoothScatter = shaftSample.x;

        const ndcX = pixelUv.x.mul(2.0).sub(1.0);
        const ndcY = float(1.0).sub(pixelUv.y.mul(2.0));
        const worldFar = this.uInvViewProj.mul(vec4(ndcX, ndcY, float(1.0), float(1.0)));
        const viewDirWorld = worldFar.xyz
          .div(max(abs(worldFar.w), float(0.0001)))
          .sub(this.uCameraPosTime.xyz)
          .normalize();

        const lightDirWorld = this.uLightDirPhase.xyz;
        const gTight = this.uLightDirPhase.w;
        const cosTheta = clamp(dot(viewDirWorld, lightDirWorld), -1.0, 1.0);

        const gTightSq = gTight.mul(gTight);
        const denomTight = max(float(1.0).add(gTightSq).sub(gTight.mul(2.0).mul(cosTheta)), 0.012);
        const hgTightRaw = float(1.0)
          .sub(gTightSq)
          .div(denomTight.mul(pow(denomTight, float(0.5))));
        const hgTightNorm = hgTightRaw.div(
          max(
            float(1.0)
              .sub(gTightSq)
              .div(pow(float(1.0).sub(gTight), float(3.0))),
            0.001,
          ),
        );

        const gWide = float(WIDE_MIE_PHASE_G);
        const gWideSq = gWide.mul(gWide);
        const denomWide = max(float(1.0).add(gWideSq).sub(gWide.mul(2.0).mul(cosTheta)), 0.05);
        const hgWideRaw = float(1.0)
          .sub(gWideSq)
          .div(denomWide.mul(pow(denomWide, float(0.5))));
        const hgWideNorm = hgWideRaw.div(
          float(1.0)
            .sub(gWideSq)
            .div(pow(float(1.0).sub(gWide), float(3.0))),
        );

        const forwardConeGate = smoothstep(float(0.06), float(0.4), cosTheta);
        const phaseWeight = hgTightNorm.mul(0.86).add(hgWideNorm.mul(0.38)).mul(forwardConeGate);
        const shapedScatter = pow(max(smoothScatter, float(0.0)), float(SHAFT_CONTRAST_EXPONENT));

        const rawDepth = params.depthNode.sample(pixelUv).r;
        const isSky = isBackgroundDepth(rawDepth);
        const linearDistM = abs(perspectiveDepthToViewZ(rawDepth, cameraNearNode, cameraFarNode));
        const airColumnWeight = select(
          isSky,
          float(1.0),
          mix(
            float(AIR_COLUMN_MIN_WEIGHT),
            float(1.0),
            smoothstep(float(AIR_COLUMN_NEAR_M), float(AIR_COLUMN_FULL_M), linearDistM),
          ),
        );

        const cloudAlpha = shaftSample.w;
        const skyWeight = mix(
          float(CLEAR_SKY_SHAFT_WEIGHT),
          float(CLOUD_BREAK_SHAFT_WEIGHT),
          smoothstep(float(0.05), float(0.42), cloudAlpha),
        );
        const surfaceShaftWeight = select(isSky, skyWeight, float(FOREGROUND_OCCLUDER_SHAFT_BOOST));

        const shaftColor = this.uShaftColorMode.xyz;
        const exposureInverse = this.uExposureParams.x;
        const rawShaftRadiance = shaftColor
          .mul(shapedScatter)
          .mul(phaseWeight)
          .mul(airColumnWeight)
          .mul(surfaceShaftWeight)
          .mul(activeIntensity)
          .mul(exposureInverse);
        const compressedShaft = rawShaftRadiance.div(
          vec3(1.0).add(rawShaftRadiance.mul(SOFT_HIGHLIGHT_COMPRESSION)),
        );

        outRgb.addAssign(compressedShaft);
      });

      return vec4(outRgb, params.colorNode.a);
    })();
  }

  disposePassNode(): void {
    this.activePassNode?.dispose();
    this.activePassNode = null;
  }

  dispose(): void {
    this.disposePassNode();
  }
}
