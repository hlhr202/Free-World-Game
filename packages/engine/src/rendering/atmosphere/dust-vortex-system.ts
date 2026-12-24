import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import {
  Fn,
  abs,
  attribute,
  cameraProjectionMatrix,
  cameraViewMatrix,
  clamp,
  cos,
  dot,
  exp,
  float,
  fract,
  isBackgroundDepth,
  length,
  max,
  min,
  mix,
  normalize,
  perspectiveDepthToViewZ,
  positionLocal,
  pow,
  screenUV,
  select,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  uv,
  varying,
  vec3,
  vec4,
} from 'three/tsl';
import {
  AddEquation,
  CustomBlending,
  DataTexture,
  DoubleSide,
  FloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  NoColorSpace,
  Node as ThreeNode,
  NodeUpdateType,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PerspectiveCamera,
  PlaneGeometry,
  RedFormat,
  RenderTarget,
  RendererUtils,
  Scene,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  type Camera,
  type Node,
  type NodeBuilder,
  type NodeFrame,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import type { VegetationProfile } from '@free-world/shared';
import type { QualityTier } from '../quality';
import { RENDER_STAGES, tagRenderStageResource } from '../render-stage-profiler';
import type { CelestialLightingState } from './time-of-day';

export const MAX_DUST_VORTEX_PARTICLES = 520;
const LOW_TIER_DUST_PARTICLES = 240;
const BALANCED_TIER_DUST_PARTICLES = 380;
const HIGH_TIER_DUST_PARTICLES = 520;
const DUST_SEED_INITIAL = 274819513;
const DUST_VOLUME_HORIZONTAL_SPAN_M = 22.0;
const DUST_VOLUME_VERTICAL_SPAN_M = 7.4;
const DUST_GROUND_CLEARANCE_M = 0.35;
const DUST_FOCUS_DISTANCE_M = 5.8;
const DUST_SOFT_DEPTH_FADE_M = 0.45;
const DUST_MIE_FORWARD_G = 0.72;
const DUST_MIE_BACK_G = -0.15;
const DUST_DAY_BASE_INTENSITY = 1.65;
const DUST_GOLDEN_INTENSITY_BONUS = 0.65;
const DUST_NIGHT_BASE_INTENSITY = 0.58;
const DUST_GOLDEN_ELEVATION_CEIL_DEG = 26.0;
const DUST_GOLDEN_ELEVATION_SPAN_DEG = 20.0;
const TWO_PI = Math.PI * 2.0;

const scratchCameraRight = new Vector3();
const scratchCameraUp = new Vector3();
const scratchCameraForward = new Vector3();
const scratchDrawingSize = new Vector2();
let savedDustRendererState: RendererUtils.RendererState;

export type DustLightShadowSampler = (worldPos: Node<'vec3'>) => Node<'float'>;

function createDeterministicRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function createFallbackDepthTexture(): DataTexture {
  const depthTexture = new DataTexture(new Float32Array([1.0]), 1, 1, RedFormat, FloatType);
  depthTexture.needsUpdate = true;
  return depthTexture;
}

export function resolveDustVortexParticleCount(tier: QualityTier): number {
  if (tier === 'low') return LOW_TIER_DUST_PARTICLES;
  if (tier === 'high') return HIGH_TIER_DUST_PARTICLES;
  return BALANCED_TIER_DUST_PARTICLES;
}

function evaluateDivergenceFreeCurl3D(
  positionWorld: Node<'vec3'>,
  elapsed: Node<'float'>,
): Node<'vec3'> {
  const x = positionWorld.x;
  const y = positionWorld.y;
  const z = positionWorld.z;

  const pX1 = y.mul(0.42).add(z.mul(0.27)).add(elapsed.mul(0.11));
  const pX2 = y.mul(0.91).sub(z.mul(0.68)).sub(elapsed.mul(0.15));
  const pY1 = z.mul(0.41).add(x.mul(0.29)).sub(elapsed.mul(0.1));
  const pY2 = z.mul(0.87).sub(x.mul(0.73)).add(elapsed.mul(0.14));
  const pZ1 = x.mul(0.43).add(y.mul(0.25)).add(elapsed.mul(0.12));
  const pZ2 = x.mul(0.95).sub(y.mul(0.66)).sub(elapsed.mul(0.13));

  const dPsiZdy = cos(pZ1).mul(0.25).add(sin(pZ2).mul(0.33));
  const dPsiYdz = cos(pY1).mul(0.41).sub(sin(pY2).mul(0.435));

  const dPsiXdz = cos(pX1).mul(0.27).add(sin(pX2).mul(0.34));
  const dPsiZdx = cos(pZ1).mul(0.43).sub(sin(pZ2).mul(0.475));

  const dPsiYdx = cos(pY1).mul(0.29).add(sin(pY2).mul(0.365));
  const dPsiXdy = cos(pX1).mul(0.42).sub(sin(pX2).mul(0.455));

  return vec3(dPsiZdy.sub(dPsiYdz), dPsiXdz.sub(dPsiZdx), dPsiYdx.sub(dPsiXdy));
}

function evaluateHenyeyGreensteinPhase(cosTheta: Node<'float'>, gValue: number): Node<'float'> {
  const g = float(gValue);
  const gSq = float(gValue * gValue);
  const denom = pow(
    max(float(1.0).add(gSq).sub(g.mul(2.0).mul(cosTheta)), float(0.02)),
    float(1.5),
  );
  return float(1.0).sub(gSq).div(denom.mul(12.5663706));
}

class DustVortexOverlayPassNode extends ThreeNode<'vec4'> {
  readonly renderTarget: RenderTarget;
  private readonly overlayTextureNode: TextureNode;

  constructor(
    private readonly system: DustVortexSystem,
    private readonly depthNode: TextureNode,
    private readonly camera: Camera,
  ) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.renderTarget = new RenderTarget(1, 1, {
      depthBuffer: false,
      type: UnsignedByteType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      generateMipmaps: false,
    });
    this.renderTarget.texture.name = 'DustVortexOverlay.color';
    this.renderTarget.texture.colorSpace = NoColorSpace;
    tagRenderStageResource(this.renderTarget, RENDER_STAGES.dustVortex);
    this.overlayTextureNode = texture<'vec4'>(this.renderTarget.texture);
    this.overlayTextureNode.mergeable = false;
  }

  override setup(builder: NodeBuilder): Node {
    this.depthNode.build(builder);
    this.system.bindSceneDepthNode(this.depthNode);
    return this.overlayTextureNode;
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const renderer = frame.renderer as WebGPURenderer | null;
    if (!renderer) return undefined;
    this.system.syncBoundDepthTexture();

    const fullSize = renderer.getDrawingBufferSize(scratchDrawingSize);
    const width = Math.max(1, fullSize.width);
    const height = Math.max(1, fullSize.height);
    if (this.renderTarget.width !== width || this.renderTarget.height !== height) {
      this.renderTarget.setSize(width, height);
    }

    savedDustRendererState = RendererUtils.resetRendererState(renderer, savedDustRendererState);
    renderer.setRenderTarget(this.renderTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = true;
    renderer.render(this.system.overlayScene, this.camera);
    renderer.setRenderTarget(null);
    RendererUtils.restoreRendererState(renderer, savedDustRendererState);
    return undefined;
  }

  override dispose(): void {
    super.dispose();
    this.renderTarget.dispose();
  }
}

export interface DustVortexUpdateParams {
  readonly camera: Camera;
  readonly celestial: Pick<
    CelestialLightingState,
    | 'sunDirection'
    | 'sunElevationDeg'
    | 'sunHorizonVisibility'
    | 'solarTint'
    | 'moonDirection'
    | 'moonHorizonVisibility'
    | 'moonPhase'
    | 'moonTint'
  >;
  readonly exposureScale: number;
  readonly elapsedSeconds: number;
  readonly qualityTier: QualityTier;
  readonly focusPosition?: readonly [number, number, number] | null | undefined;
  readonly sampleGroundHeight?: ((x: number, z: number) => number) | undefined;
}

export interface DustVortexSystemOptions {
  readonly lightShadowSampler?: DustLightShadowSampler | null | undefined;
}

export class DustVortexSystem {
  readonly overlayScene = new Scene();
  readonly mesh: Mesh;
  readonly geometry: InstancedBufferGeometry;
  readonly material: MeshBasicNodeMaterial;

  private readonly fallbackDepthTexture: DataTexture;
  private readonly depthTextureNode: TextureNode;
  private readonly uAnchorGroundTime = uniform(new Vector4(0, 0, 0, 0));
  private readonly uWindDrift = uniform(new Vector4(0.78, 0.62, 0.22, 1.0));
  private readonly uLightDirIntensity = uniform(
    new Vector4(0.5, 0.8, 0.3, DUST_DAY_BASE_INTENSITY),
  );
  private readonly uTintPrimary = uniform(new Vector4(1.0, 0.95, 0.82, 1.0));
  private readonly uTintSecondary = uniform(new Vector4(1.0, 0.88, 0.62, 0.0));
  private readonly uCameraRight = uniform(new Vector4(1, 0, 0, 0));
  private readonly uCameraUp = uniform(new Vector4(0, 1, 0, 0));
  private readonly uCameraPosFocus = uniform(new Vector4(0, 3, 0, DUST_FOCUS_DISTANCE_M));
  private readonly uCameraNearFar = uniform(new Vector4(0.25, 32_000, 0, 0));
  private boundDepthSource: TextureNode | null = null;
  private activeOverlayPass: DustVortexOverlayPassNode | null = null;
  private windDirX = Math.cos((38.0 * Math.PI) / 180.0);
  private windDirZ = Math.sin((38.0 * Math.PI) / 180.0);
  private windDriftSpeedMps = 0.22;
  private activeParticleCount = BALANCED_TIER_DUST_PARTICLES;
  private disposed = false;

  constructor(options: DustVortexSystemOptions = {}) {
    this.overlayScene.name = 'DustVortexOverlayScene';
    this.fallbackDepthTexture = createFallbackDepthTexture();
    this.depthTextureNode = texture(this.fallbackDepthTexture);

    const basePlane = new PlaneGeometry(1, 1);
    const positionAttr = basePlane.attributes['position'];
    const uvAttr = basePlane.attributes['uv'];
    if (!positionAttr || !uvAttr) {
      basePlane.dispose();
      throw new Error('DustVortexSystem failed to build base billboard geometry.');
    }
    const instancedGeo = new InstancedBufferGeometry();
    instancedGeo.index = basePlane.index;
    instancedGeo.attributes['position'] = positionAttr;
    instancedGeo.attributes['uv'] = uvAttr;
    basePlane.dispose();

    const seed0Data = new Float32Array(MAX_DUST_VORTEX_PARTICLES * 4);
    const seed1Data = new Float32Array(MAX_DUST_VORTEX_PARTICLES * 4);
    const nextRand = createDeterministicRng(DUST_SEED_INITIAL);
    for (let index = 0; index < MAX_DUST_VORTEX_PARTICLES; index += 1) {
      const stride = index * 4;
      seed0Data[stride] = nextRand();
      seed0Data[stride + 1] = nextRand();
      seed0Data[stride + 2] = nextRand();
      seed0Data[stride + 3] = nextRand();

      seed1Data[stride] = nextRand();
      seed1Data[stride + 1] = nextRand();
      seed1Data[stride + 2] = nextRand();
      seed1Data[stride + 3] = nextRand();
    }

    instancedGeo.setAttribute('aDustSeed0', new InstancedBufferAttribute(seed0Data, 4));
    instancedGeo.setAttribute('aDustSeed1', new InstancedBufferAttribute(seed1Data, 4));
    instancedGeo.instanceCount = this.activeParticleCount;
    this.geometry = instancedGeo;

    const material = new MeshBasicNodeMaterial();
    material.name = 'AtmosphericDustMoteMaterial';
    material.transparent = true;
    material.depthWrite = false;
    material.depthTest = false;
    material.toneMapped = false;
    material.blending = CustomBlending;
    material.blendEquation = AddEquation;
    material.blendSrc = OneFactor;
    material.blendDst = OneMinusSrcAlphaFactor;
    material.blendEquationAlpha = AddEquation;
    material.blendSrcAlpha = OneFactor;
    material.blendDstAlpha = OneMinusSrcAlphaFactor;
    material.side = DoubleSide;
    material.fog = false;

    const vMoteOptics = varying(vec4(0.0, 0.0, 0.0, 0.0), 'vDustMoteOptics');
    const vMoteDepthBlur = varying(vec4(0.0, 0.0, 1.0, 0.0), 'vDustMoteDepthBlur');
    const vMoteWorldPos = varying(vec3(0.0, 0.0, 0.0), 'vDustMoteWorldPos');
    const vMoteShapeParams = varying(vec4(1.0, 0.0, 1.0, 0.0), 'vDustMoteShapeParams');
    const lightShadowSampler = options.lightShadowSampler ?? null;

    material.vertexNode = Fn(() => {
      const seed0 = attribute<'vec4'>('aDustSeed0', 'vec4');
      const seed1 = attribute<'vec4'>('aDustSeed1', 'vec4');

      const anchorXZ = this.uAnchorGroundTime.xz;
      const groundBaseY = this.uAnchorGroundTime.y;
      const elapsed = this.uAnchorGroundTime.w;
      const windDir = this.uWindDrift.xy;
      const windSpeed = this.uWindDrift.z;
      const spanXZ = float(DUST_VOLUME_HORIZONTAL_SPAN_M);
      const invSpanXZ = float(1.0 / DUST_VOLUME_HORIZONTAL_SPAN_M);
      const spanY = float(DUST_VOLUME_VERTICAL_SPAN_M);

      const particleMass = seed1.x;
      const buoyancyDriftMps = mix(float(0.024), float(-0.032), particleMass);
      const windResponseScale = mix(float(1.15), float(0.65), particleMass);

      const driftTravel = elapsed.mul(windSpeed).mul(windResponseScale);
      const baseRawXZ = seed0.xz.mul(spanXZ).add(windDir.mul(driftTravel));
      const wrappedRelXZ = fract(baseRawXZ.sub(anchorXZ).mul(invSpanXZ).add(0.5))
        .sub(0.5)
        .mul(spanXZ);

      const localAltM = fract(seed0.y.add(elapsed.mul(buoyancyDriftMps.div(spanY))))
        .mul(spanY)
        .add(DUST_GROUND_CLEARANCE_M);

      const macroAnchorPos = vec3(
        anchorXZ.x.add(wrappedRelXZ.x),
        groundBaseY.add(localAltM),
        anchorXZ.y.add(wrappedRelXZ.y),
      );

      const curlVelocity = evaluateDivergenceFreeCurl3D(macroAnchorPos, elapsed);
      const curlAmplitudeM = mix(float(1.25), float(0.62), particleMass);

      const brownPhaseA = seed1.z.mul(TWO_PI);
      const brownPhaseB = seed0.w.mul(TWO_PI);
      const brownX = sin(elapsed.mul(0.31).add(brownPhaseA))
        .mul(0.24)
        .add(cos(elapsed.mul(0.73).add(brownPhaseB)).mul(0.09))
        .add(sin(elapsed.mul(1.37).add(brownPhaseA.mul(1.9))).mul(0.035));
      const brownY = cos(elapsed.mul(0.27).add(brownPhaseB))
        .mul(0.18)
        .add(sin(elapsed.mul(0.64).add(brownPhaseA)).mul(0.075))
        .add(cos(elapsed.mul(1.19).add(brownPhaseB.mul(1.7))).mul(0.025));
      const brownZ = sin(elapsed.mul(0.29).add(brownPhaseA.add(1.7)))
        .mul(0.24)
        .add(cos(elapsed.mul(0.69).add(brownPhaseB.add(2.3))).mul(0.09))
        .add(sin(elapsed.mul(1.29).add(brownPhaseA.mul(2.1))).mul(0.035));

      const particleWorldPos = macroAnchorPos
        .add(curlVelocity.mul(curlAmplitudeM))
        .add(vec3(brownX, brownY, brownZ));

      const viewPosCenter = cameraViewMatrix.mul(vec4(particleWorldPos, 1.0)).xyz;
      const linearViewDepthM = viewPosCenter.z.negate();
      const distToCamera = length(viewPosCenter);

      const horizontalFade = smoothstep(
        float(DUST_VOLUME_HORIZONTAL_SPAN_M * 0.49),
        float(DUST_VOLUME_HORIZONTAL_SPAN_M * 0.28),
        length(particleWorldPos.xz.sub(anchorXZ)),
      );
      const verticalFade = smoothstep(float(0.3), float(1.4), localAltM).mul(
        smoothstep(
          float(DUST_VOLUME_VERTICAL_SPAN_M + DUST_GROUND_CLEARANCE_M),
          float(DUST_VOLUME_VERTICAL_SPAN_M - 1.3),
          localAltM,
        ),
      );
      const nearLensCutFade = smoothstep(float(0.75), float(1.65), distToCamera);
      const farDistanceFade = smoothstep(float(16.5), float(9.5), distToCamera);

      const lightDir = this.uLightDirIntensity.xyz;
      const viewDirFromCam = normalize(
        particleWorldPos.sub(this.uCameraPosFocus.xyz).add(vec3(0.0, 0.0001, 0.0)),
      );
      const cosScatter = dot(viewDirFromCam, lightDir);
      const hgForward = evaluateHenyeyGreensteinPhase(cosScatter, DUST_MIE_FORWARD_G);
      const hgBack = evaluateHenyeyGreensteinPhase(cosScatter, DUST_MIE_BACK_G);
      const miePhaseStrength = clamp(
        hgForward.mul(2.4).add(hgBack.mul(2.6)),
        float(0.22),
        float(3.4),
      );
      const backlitGlowFactor = clamp(smoothstep(0.15, 0.92, cosScatter), 0.0, 1.0);

      const beamCoord = particleWorldPos.sub(lightDir.mul(dot(particleWorldPos, lightDir)));
      const sunbeamShaftWave = sin(
        beamCoord.x.mul(0.22).add(beamCoord.z.mul(0.19)).add(elapsed.mul(0.05)),
      )
        .mul(cos(beamCoord.z.mul(0.27).sub(beamCoord.x.mul(0.16))))
        .mul(0.5)
        .add(0.5);
      const lightBeamMask = mix(float(0.34), float(1.18), smoothstep(0.22, 0.85, sunbeamShaftWave));

      const twinkleFreq = float(0.45).add(seed1.y.mul(0.85));
      const twinklePhase = seed1.z.mul(TWO_PI);
      const twinkleCarrier = max(sin(elapsed.mul(twinkleFreq).add(twinklePhase)), float(0.0));
      const twinkleMod = cos(elapsed.mul(twinkleFreq.mul(0.61)).add(brownPhaseB))
        .mul(0.5)
        .add(0.5);
      const twinklePulse = pow(twinkleCarrier, float(5.5)).mul(
        float(0.35).add(twinkleMod.mul(0.65)),
      );

      const focusDistM = this.uCameraPosFocus.w;
      const nearDefocus = clamp(float(3.0).sub(distToCamera).div(2.1), 0.0, 1.0);
      const farDefocus = clamp(distToCamera.sub(focusDistM.add(5.5)).div(16.0), 0.0, 0.45);
      const bokehBlurFactor = clamp(max(nearDefocus, farDefocus), 0.0, 1.0);

      const sharpBaseRadiusM = mix(float(0.0028), float(0.0056), particleMass);
      const subtleMinScreenRadiusM = min(distToCamera.mul(0.00072), float(0.0072));
      const inFocusRadiusM = max(sharpBaseRadiusM, subtleMinScreenRadiusM);
      const bokehExpandRadiusM = mix(
        inFocusRadiusM,
        float(0.014).add(particleMass.mul(0.009)),
        nearDefocus.mul(nearDefocus),
      );
      const twinkleSizeLift = float(1.0).add(
        twinklePulse.mul(float(0.45).mul(float(1.0).sub(bokehBlurFactor))),
      );
      const rawBillboardRadiusM = bokehExpandRadiusM.mul(twinkleSizeLift);

      const areaRatio = inFocusRadiusM.div(max(rawBillboardRadiusM, float(0.001)));
      const energyConservation = clamp(areaRatio.mul(areaRatio).mul(2.2), float(0.14), float(1.0));

      const combinedVisibility = horizontalFade
        .mul(verticalFade)
        .mul(nearLensCutFade)
        .mul(farDistanceFade)
        .mul(lightBeamMask)
        .mul(energyConservation);

      const isDrawable = combinedVisibility
        .greaterThan(0.008)
        .and(linearViewDepthM.greaterThan(0.55));
      const billboardRadiusM = select(isDrawable, rawBillboardRadiusM, float(0.0));

      const quadOffsetWorld = this.uCameraRight.xyz
        .mul(positionLocal.x.mul(billboardRadiusM.mul(2.0)))
        .add(this.uCameraUp.xyz.mul(positionLocal.y.mul(billboardRadiusM.mul(2.0))));

      const spinRate = mix(float(-0.42), float(0.46), seed0.w);
      const spinAngle = twinklePhase.add(elapsed.mul(spinRate));
      const tumbleAspect = mix(float(1.12), float(2.05), pow(seed0.w, float(1.3))).mul(
        float(0.68).add(abs(cos(elapsed.mul(twinkleFreq.mul(0.5)).add(brownPhaseB))).mul(0.32)),
      );
      const contourSeed = seed0.x.mul(2.0).sub(1.0);

      vMoteOptics.assign(vec4(miePhaseStrength, twinklePulse, combinedVisibility, seed1.w));
      vMoteDepthBlur.assign(
        vec4(linearViewDepthM, bokehBlurFactor, backlitGlowFactor, twinklePhase),
      );
      vMoteWorldPos.assign(particleWorldPos);
      vMoteShapeParams.assign(vec4(cos(spinAngle), sin(spinAngle), tumbleAspect, contourSeed));

      return cameraProjectionMatrix
        .mul(cameraViewMatrix)
        .mul(vec4(particleWorldPos.add(quadOffsetWorld), 1.0));
    })();

    material.fragmentNode = Fn(() => {
      const sceneRawDepth = this.depthTextureNode.sample(screenUV).r;
      const linearSceneDepthM = abs(
        perspectiveDepthToViewZ(sceneRawDepth, this.uCameraNearFar.x, this.uCameraNearFar.y),
      );
      const particleViewDepthM = vMoteDepthBlur.x;
      const depthClearanceM = linearSceneDepthM.sub(particleViewDepthM);
      depthClearanceM.lessThanEqual(0.0).discard();
      const softDepthFade = smoothstep(float(0.0), float(DUST_SOFT_DEPTH_FADE_M), depthClearanceM);

      const quadCoord = uv().mul(2.0).sub(1.0);
      const radialDistSq = dot(quadCoord, quadCoord);
      const radialDist = sqrt(radialDistSq);
      radialDist.greaterThanEqual(1.0).discard();

      const cosSpin = vMoteShapeParams.x;
      const sinSpin = vMoteShapeParams.y;
      const flakeAspect = vMoteShapeParams.z;
      const contourSeed = vMoteShapeParams.w;

      const rotX = quadCoord.x.mul(cosSpin).sub(quadCoord.y.mul(sinSpin));
      const rotY = quadCoord.x.mul(sinSpin).add(quadCoord.y.mul(cosSpin));
      const bokehBlur = vMoteDepthBlur.y;
      const effectiveAspect = mix(
        flakeAspect,
        float(1.0).add(flakeAspect.sub(1.0).mul(0.22)),
        bokehBlur,
      );
      const stretchedX = rotX.mul(effectiveAspect);
      const stretchedY = rotY;
      const baseGrainDist = sqrt(
        max(stretchedX.mul(stretchedX).add(stretchedY.mul(stretchedY)), float(0.0001)),
      );
      const normX = stretchedX.div(baseGrainDist);
      const normY = stretchedY.div(baseGrainDist);

      const triLobe = normX.mul(normX.mul(normX).sub(normY.mul(normY).mul(3.0)));
      const biLobe = normX.mul(normX).sub(normY.mul(normY));
      const irregularityScale = float(1.0).sub(bokehBlur.mul(0.55));
      const contourWarp = float(1.0)
        .add(triLobe.mul(contourSeed.mul(0.24)).mul(irregularityScale))
        .add(biLobe.mul(0.14).mul(irregularityScale))
        .add(normX.mul(contourSeed.mul(0.12)).mul(irregularityScale));
      const warpedDist = baseGrainDist.div(max(contourWarp, float(0.55)));

      const mieStrength = vMoteOptics.x;
      const twinklePulse = vMoteOptics.y;
      const sceneShadowMask = lightShadowSampler
        ? clamp(lightShadowSampler(vMoteWorldPos), 0.14, 1.0)
        : float(1.0);
      const nightSkyMask = select(
        isBackgroundDepth(sceneRawDepth),
        float(1.0).sub(this.uTintSecondary.w),
        float(1.0),
      );
      const visibility = vMoteOptics.z.mul(softDepthFade).mul(sceneShadowMask).mul(nightSkyMask);
      const hueMix = vMoteOptics.w;
      const backlitGlow = vMoteDepthBlur.z;

      const edgeFade = smoothstep(float(1.0), float(0.16), radialDist);
      const organicGrainCore = smoothstep(float(0.68), float(0.14), warpedDist).mul(edgeFade);
      const conditionalGlowMask = clamp(
        backlitGlow.mul(0.55).add(twinklePulse.mul(0.85)),
        0.0,
        1.0,
      );
      const conditionalMicroHalo = exp(radialDistSq.mul(-2.8))
        .mul(edgeFade)
        .mul(conditionalGlowMask);

      const glintCross = exp(abs(rotY).mul(-12.0))
        .mul(exp(abs(rotX).mul(-2.8)))
        .add(exp(abs(rotX).mul(-12.0)).mul(exp(abs(rotY).mul(-2.8))))
        .mul(edgeFade)
        .mul(twinklePulse)
        .mul(float(1.0).sub(bokehBlur));

      const bokehDiscBody = smoothstep(float(1.0), float(0.24), warpedDist).mul(edgeFade).mul(0.62);
      const bokehCausticRim = exp(warpedDist.sub(0.66).mul(warpedDist.sub(0.66)).mul(-16.0))
        .mul(edgeFade)
        .mul(0.11);
      const bokehShape = bokehDiscBody.add(bokehCausticRim);

      const inFocusBody = organicGrainCore
        .mul(float(0.55).add(twinklePulse.mul(1.85)))
        .add(conditionalMicroHalo.mul(0.46))
        .add(glintCross.mul(0.62));

      const combinedShape = mix(
        inFocusBody,
        bokehShape.mul(float(0.85).add(twinklePulse.mul(0.45))),
        bokehBlur,
      );

      const baseTint = mix(this.uTintPrimary.xyz, this.uTintSecondary.xyz, hueMix);
      const specularWhite = vec3(1.0, 0.99, 0.95);
      const finalTint = mix(
        baseTint,
        specularWhite,
        clamp(twinklePulse.mul(0.72).add(backlitGlow.mul(0.24)), 0.0, 0.88),
      );

      const globalIntensity = this.uLightDirIntensity.w;
      const physicalAlpha = clamp(
        combinedShape.mul(visibility).mul(mix(float(0.42), float(0.22), bokehBlur)),
        0.0,
        0.65,
      );
      const luminousEmission = finalTint
        .mul(combinedShape)
        .mul(mieStrength)
        .mul(visibility)
        .mul(globalIntensity)
        .mul(float(0.72).add(backlitGlow.mul(0.75)).add(twinklePulse.mul(1.05)));

      const compressedRgb = luminousEmission.div(vec3(1.0).add(luminousEmission.mul(0.35)));
      return vec4(compressedRgb, physicalAlpha);
    })();

    this.material = material;
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.name = 'SparklingDustVortex';
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.overlayScene.add(this.mesh);
  }

  createPostOverlayNode(depthNode: TextureNode, camera: Camera): Node<'vec4'> {
    this.activeOverlayPass?.dispose();
    const passNode = new DustVortexOverlayPassNode(this, depthNode, camera);
    this.activeOverlayPass = passNode;
    return passNode;
  }

  bindSceneDepthNode(depthNode: TextureNode | null): void {
    this.boundDepthSource = depthNode;
    this.syncBoundDepthTexture();
  }

  syncBoundDepthTexture(): void {
    const activeTexture: Texture | null | undefined = this.boundDepthSource?.value;
    this.depthTextureNode.value = activeTexture ?? this.fallbackDepthTexture;
  }

  getActiveParticleCount(): number {
    return this.activeParticleCount;
  }

  applyWind(wind: VegetationProfile['wind']): void {
    const dirRad = (wind.directionDegrees * Math.PI) / 180.0;
    this.windDirX = Math.cos(dirRad);
    this.windDirZ = Math.sin(dirRad);
    this.windDriftSpeedMps = Math.max(0.08, Math.min(0.45, 0.1 + wind.strength * 0.24));
  }

  update(params: DustVortexUpdateParams): void {
    if (this.disposed) return;

    this.syncBoundDepthTexture();

    const desiredCount = resolveDustVortexParticleCount(params.qualityTier);
    if (desiredCount !== this.activeParticleCount) {
      this.activeParticleCount = desiredCount;
      this.geometry.instanceCount = desiredCount;
    }

    params.camera.updateMatrixWorld();
    params.camera.matrixWorld.extractBasis(
      scratchCameraRight,
      scratchCameraUp,
      scratchCameraForward,
    );
    scratchCameraForward.negate();
    this.uCameraRight.value.set(
      scratchCameraRight.x,
      scratchCameraRight.y,
      scratchCameraRight.z,
      0.0,
    );
    this.uCameraUp.value.set(scratchCameraUp.x, scratchCameraUp.y, scratchCameraUp.z, 0.0);

    const nearPlane = params.camera instanceof PerspectiveCamera ? params.camera.near : 0.25;
    const farPlane = params.camera instanceof PerspectiveCamera ? params.camera.far : 32_000;
    this.uCameraNearFar.value.set(nearPlane, farPlane, 0.0, 0.0);

    const focusDistM = params.focusPosition
      ? Math.max(
          3.2,
          Math.min(
            12.0,
            Math.hypot(
              params.focusPosition[0] - params.camera.position.x,
              params.focusPosition[1] - params.camera.position.y,
              params.focusPosition[2] - params.camera.position.z,
            ),
          ),
        )
      : DUST_FOCUS_DISTANCE_M;
    this.uCameraPosFocus.value.set(
      params.camera.position.x,
      params.camera.position.y,
      params.camera.position.z,
      focusDistM,
    );

    const anchorX = params.camera.position.x + scratchCameraForward.x * 5.0;
    const anchorZ = params.camera.position.z + scratchCameraForward.z * 5.0;
    const fallbackY = params.focusPosition
      ? params.focusPosition[1] - 0.5
      : params.camera.position.y - 2.4;
    const sampledGroundY = params.sampleGroundHeight
      ? params.sampleGroundHeight(anchorX, anchorZ)
      : fallbackY;
    const groundBaseY = Number.isFinite(sampledGroundY)
      ? Math.max(sampledGroundY, params.camera.position.y - 6.5)
      : fallbackY;

    this.uAnchorGroundTime.value.set(anchorX, groundBaseY, anchorZ, params.elapsedSeconds);
    this.uWindDrift.value.set(this.windDirX, this.windDirZ, this.windDriftSpeedMps, 1.0);

    const sunVis = Math.max(0.0, Math.min(1.0, params.celestial.sunHorizonVisibility));
    const moonVis =
      Math.max(0.0, Math.min(1.0, params.celestial.moonHorizonVisibility)) *
      Math.max(0.0, Math.min(1.0, params.celestial.moonPhase));
    const useMoon = moonVis > sunVis * 1.15;

    const lowSunFactor = Math.max(
      0.0,
      Math.min(
        1.0,
        (DUST_GOLDEN_ELEVATION_CEIL_DEG - params.celestial.sunElevationDeg) /
          DUST_GOLDEN_ELEVATION_SPAN_DEG,
      ),
    );

    if (useMoon) {
      const moonDir = params.celestial.moonDirection;
      const nightIntensity = DUST_NIGHT_BASE_INTENSITY * (0.35 + 0.65 * moonVis);
      this.uLightDirIntensity.value.set(moonDir.x, moonDir.y, moonDir.z, nightIntensity);
      this.uTintPrimary.value.set(0.82, 0.91, 1.0, 1.0);
      this.uTintSecondary.value.set(0.9, 0.85, 1.0, 1.0);
    } else {
      const sunDir = params.celestial.sunDirection;
      const dayIntensity =
        (DUST_DAY_BASE_INTENSITY + DUST_GOLDEN_INTENSITY_BONUS * lowSunFactor) *
        (0.32 + 0.68 * sunVis);
      this.uLightDirIntensity.value.set(sunDir.x, sunDir.y, sunDir.z, dayIntensity);
      this.uTintPrimary.value.set(1.0, 0.95 - lowSunFactor * 0.08, 0.8 - lowSunFactor * 0.25, 1.0);
      this.uTintSecondary.value.set(
        1.0,
        0.88 - lowSunFactor * 0.12,
        0.6 - lowSunFactor * 0.24,
        0.0,
      );
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeOverlayPass?.dispose();
    this.activeOverlayPass = null;
    this.fallbackDepthTexture.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
