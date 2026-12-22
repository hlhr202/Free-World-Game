import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import {
  Fn,
  abs,
  attribute,
  clamp,
  dFdx,
  dFdy,
  dot,
  float,
  floor,
  getViewPosition,
  int,
  isBackgroundDepth,
  length,
  max,
  mix,
  outputStruct,
  property,
  screenUV,
  select,
  smoothstep,
  texture,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import {
  ClampToEdgeWrapping,
  DataTexture,
  FloatType,
  LinearFilter,
  Matrix4,
  NearestFilter,
  NoColorSpace,
  NodeMaterial,
  RedFormat,
  RGBAFormat,
  UnsignedByteType,
  Vector3,
  Vector4,
  type Node,
  type StorageBufferNode,
} from 'three/webgpu';
import {
  WATER_OPTICAL_PRESETS,
  type TerrainRecipe,
  type WaterOpticalOverride,
  type WaterOpticalPresetId,
} from '@free-world/shared';
import type { ResolvedQualityPolicy } from '../quality';
import {
  applyDualCelestialCausticsTSL,
  evaluateDualCelestialFoamLitTSL,
  evaluateWaterAerialCompositeTSL,
  evaluateWaterSkyReflectionTSL,
} from './water-celestial-optics';
import {
  evaluateDualCelestialGlintAndSssTSL,
  evaluateDualCelestialUnderwaterVolumeTSL,
  evaluateFilteredWaterReflectionStateTSL,
  evaluatePhysicalFoamTSL,
  evaluateRoughnessSchlickFresnel,
  evaluateWadingHeatmapColorTSL,
  evaluateWaterNearShadowVisibilityTSL,
  evaluateWaterSsrTSL,
  safeNormalize3,
  suppressSubmergedBedFirefliesTSL,
} from './water-optical-nodes';
import {
  createWaterGridSamplersTSL,
  evaluateAnalyticGerstnerWavesTSL,
  evaluateAnalyticRingRipplesTSL,
  evaluateCalmCapillarySlopeTSL,
  evaluateDualPhaseFlowNormalTSL,
  evaluateFilteredIfftOceanWavesTSL,
  evaluateOuterOceanMarginTSL,
  evaluateRiverVertexRippleTSL,
  fbmWaterNoise,
  sampleRippleWindowStateTSL,
} from './water-surface-nodes';
import {
  WATER_CHOP_CASCADE_SIZE_M,
  WATER_PRIMARY_CASCADE_SIZE_M,
  evaluateShoreAttenuationTSL,
  type WaterCascadeTextures,
  type WaterWindState,
} from './water-spectrum-compute';
import type { WaterRippleCompute } from './water-ripple-compute';

type NF = Node<'float'>;
type N3 = Node<'vec3'>;
type N4 = Node<'vec4'>;
type TexVec4 = ReturnType<typeof texture<'vec4'>>;
type ShadowSampleFn = (worldPos: N3) => NF;

const MAX_REFRACTION_OFFSET_UV = 0.032;
const DEEP_OCEAN_FALLBACK_PATH_M = 60.0;

export interface WaterMaterialUniforms {
  domain: Vector4;
  heightGrid: Vector4;
  cameraPos: Vector3;
  sunDir: Vector3;
  sunColor: Vector3;
  moonDir: Vector3;
  moonColor: Vector3;
  skyHorizonColor: Vector3;
  skyZenithColor: Vector3;
  timeAndWind: Vector4;
  oceanParams: Vector4;
  qualityFlags: Vector4;
  worldToEcef: Matrix4;
  atmosphereMeta: Vector4;
  sunDirEcef: Vector3;
  moonDirEcef: Vector3;
  viewFromClip: Matrix4;
  clipFromView: Matrix4;
  worldFromView: Matrix4;
  viewFromWorld: Matrix4;
  currUnjitteredViewProj: Matrix4;
  prevUnjitteredViewProj: Matrix4;
}

export interface WaterMaterialHandle {
  material: NodeMaterial;
  uniforms: WaterMaterialUniforms;
  heightTexNode: TexVec4;
  waterFieldTexNode: TexVec4;
  waterPresetTexNode: TexVec4;
  setHeightTexture: (tex: DataTexture) => void;
  setWaterFieldTexture: (tex: DataTexture) => void;
  setWaterPresetTexture: (tex: DataTexture) => void;
  bindPreWaterInputs: (
    preWaterColorTex: TextureNode,
    opaqueDepthTex: TextureNode,
    useAtmosphereContext: boolean,
  ) => void;
  setShadowSamplers: (
    cloudShadowFn: ShadowSampleFn | null,
    farShadowFn: ShadowSampleFn | null,
  ) => void;
  applyRecipe: (recipe: Pick<TerrainRecipe, 'ocean' | 'waterBodies'>) => void;
  applyWind: (wind: WaterWindState) => void;
  applyQualityPolicy: (policy: ResolvedQualityPolicy) => void;
  setWadingHeatmapEnabled: (enabled: boolean) => void;
  isWadingHeatmapEnabled: () => boolean;
  dispose: () => void;
}

function createPlaceholderTexture(kind: 'height' | 'waterField' | 'preset'): DataTexture {
  const tex =
    kind === 'height'
      ? new DataTexture(new Float32Array([0]), 1, 1, RedFormat, FloatType)
      : kind === 'waterField'
        ? new DataTexture(new Float32Array([0, 0, -1000, 1000]), 1, 1, RGBAFormat, FloatType)
        : new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.minFilter = kind === 'preset' ? LinearFilter : NearestFilter;
  tex.magFilter = kind === 'preset' ? LinearFilter : NearestFilter;
  tex.colorSpace = NoColorSpace;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

function createPlaceholderScreenTexture(): DataTexture {
  const tex = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function resolveEffectivePresetParams(
  presetId: WaterOpticalPresetId,
  override: WaterOpticalOverride | null,
): WaterOpticalOverride {
  if (override) return override;
  return WATER_OPTICAL_PRESETS[presetId];
}

export function createWaterMaterial(options: {
  cascades: readonly [WaterCascadeTextures, WaterCascadeTextures];
  rippleCompute: WaterRippleCompute;
  heightTexNode?: TexVec4 | undefined;
  waterFieldTexNode?: TexVec4 | undefined;
  cloudShadowFn?: ShadowSampleFn | null | undefined;
  farShadowFn?: ShadowSampleFn | null | undefined;
}): WaterMaterialHandle {
  const ownedTextures: DataTexture[] = [];
  const makeOwned = (kind: 'height' | 'waterField' | 'preset'): TexVec4 => {
    const tex = createPlaceholderTexture(kind);
    ownedTextures.push(tex);
    return texture<'vec4'>(tex);
  };

  const heightTexNode = options.heightTexNode ?? makeOwned('height');
  const waterFieldTexNode = options.waterFieldTexNode ?? makeOwned('waterField');
  const waterPresetTexNode = makeOwned('preset');
  const placeholderScreenTex = createPlaceholderScreenTexture();
  ownedTextures.push(placeholderScreenTex);
  let activePreWaterColorTex: TextureNode = texture<'vec4'>(placeholderScreenTex);
  let activeOpaqueDepthTex: TextureNode = texture<'vec4'>(placeholderScreenTex);
  let useAtmosphereContext = false;
  let cloudShadowSampler: ShadowSampleFn | null = options.cloudShadowFn ?? null;
  let farShadowSampler: ShadowSampleFn | null = options.farShadowFn ?? null;

  const uDomain = uniform(new Vector4(-800, -800, 1600, 1600));
  const uHeightGrid = uniform(new Vector4(513, 513, 512, 3.125));
  const uCameraPos = uniform(new Vector3(0, 10, 0));
  const uSunDir = uniform(new Vector3(0.48, 0.78, 0.4));
  const uSunColor = uniform(new Vector3(2.8, 2.65, 2.35));
  const uMoonDir = uniform(new Vector3(-0.48, -0.78, -0.4));
  const uMoonColor = uniform(new Vector3(0.0, 0.0, 0.0));
  const uSkyHorizonColor = uniform(new Vector3(0.36, 0.5, 0.76));
  const uSkyZenithColor = uniform(new Vector3(0.12, 0.26, 0.58));
  const uTimeAndWind = uniform(new Vector4(0, 0.82, 0.57, 6.2));
  const uOceanParams = uniform(new Vector4(-28.0, 1.0, 1.0, 0.0));
  const uQualityFlags = uniform(new Vector4(1.0, 1.0, 10.0, 1.0));
  const uWadingHeatmap = uniform(0.0);
  const uWorldToEcef = uniform(new Matrix4());
  const uAtmosphereMeta = uniform(new Vector4(0.001, 0.0, 1.0, 1.0));
  const uSunDirEcef = uniform(new Vector3(0.48, -0.4, 0.78));
  const uMoonDirEcef = uniform(new Vector3(-0.48, 0.4, -0.78));
  const uViewFromClip = uniform(new Matrix4());
  const uClipFromView = uniform(new Matrix4());
  const uWorldFromView = uniform(new Matrix4());
  const uViewFromWorld = uniform(new Matrix4());
  const uCurrUnjitteredViewProj = uniform(new Matrix4());
  const uPrevUnjitteredViewProj = uniform(new Matrix4());

  const presetAlpine = WATER_OPTICAL_PRESETS.AlpineClear;
  const presetStream = WATER_OPTICAL_PRESETS.MountainStream;
  const presetSilty = WATER_OPTICAL_PRESETS.SiltyRiver;
  const presetOcean = WATER_OPTICAL_PRESETS.DeepOcean;

  const uExtinctionAlpine = uniform(
    new Vector4(...presetAlpine.extinctionRgbPerM, presetAlpine.foamIntensityScale),
  );
  const uExtinctionStream = uniform(
    new Vector4(...presetStream.extinctionRgbPerM, presetStream.foamIntensityScale),
  );
  const uExtinctionSilty = uniform(
    new Vector4(...presetSilty.extinctionRgbPerM, presetSilty.foamIntensityScale),
  );
  const uExtinctionOcean = uniform(
    new Vector4(...presetOcean.extinctionRgbPerM, presetOcean.foamIntensityScale),
  );

  const uScatterAlpine = uniform(
    new Vector4(...presetAlpine.scatterAlbedoLinear, presetAlpine.causticsIntensityScale),
  );
  const uScatterStream = uniform(
    new Vector4(...presetStream.scatterAlbedoLinear, presetStream.causticsIntensityScale),
  );
  const uScatterSilty = uniform(
    new Vector4(...presetSilty.scatterAlbedoLinear, presetSilty.causticsIntensityScale),
  );
  const uScatterOcean = uniform(
    new Vector4(...presetOcean.scatterAlbedoLinear, presetOcean.causticsIntensityScale),
  );

  const [primaryCascade, chopCascade] = options.cascades;
  const rippleTexNode = options.rippleCompute.getRippleTextureNode();
  const impulseStorageNode: StorageBufferNode<'vec4'> =
    options.rippleCompute.getImpulseStorageNode();
  const material = new NodeMaterial();
  material.name = 'PhysicalWaterMaterial';
  material.depthTest = true;
  material.depthWrite = true;
  material.transparent = false;

  let wadingHeatmapEnabled = false;

  const buildMaterialGraph = (): void => {
    const cdlodRect = attribute('aCdlodRect', 'vec4');
    const cdlodParams = attribute('aCdlodParams', 'vec4');
    const posLocal = attribute('position', 'vec3');

    const { sampleBilinear, sampleWaterFieldBilinear, sampleWaterFieldSmoothBilinear } =
      createWaterGridSamplersTSL(uDomain, uHeightGrid);

    const vWorldPos = varying(vec3(0.0), 'vWaterWorldPos');
    const vWaveMeta = varying(vec4(0.0, 0.0, 1.0, 0.0), 'vWaterWaveMeta');
    const vCurrClip = varying(vec4(0.0, 0.0, 0.0, 1.0), 'vWaterCurrClip');
    const vPrevClip = varying(vec4(0.0, 0.0, 0.0, 1.0), 'vWaterPrevClip');

    const vertexPosFn = Fn((): N3 => {
      const isSkirt = cdlodRect.w.greaterThan(0.5);
      const ix = floor(posLocal.x.mul(32.0).add(0.5)).toVar();
      const iz = floor(posLocal.z.mul(32.0).add(0.5)).toVar();
      const edgeMask = int(floor(cdlodParams.w.add(0.5)));
      const oddX = ix.mod(2.0).greaterThan(0.5);
      const oddZ = iz.mod(2.0).greaterThan(0.5);
      const stitchX = iz
        .lessThan(0.5)
        .and(edgeMask.bitAnd(int(1)).notEqual(int(0)))
        .or(iz.greaterThan(31.5).and(edgeMask.bitAnd(int(4)).notEqual(int(0))))
        .and(oddX);
      const stitchZ = ix
        .greaterThan(31.5)
        .and(edgeMask.bitAnd(int(2)).notEqual(int(0)))
        .or(ix.lessThan(0.5).and(edgeMask.bitAnd(int(8)).notEqual(int(0))))
        .and(oddZ);
      ix.assign(select(stitchX, ix.sub(1.0), ix));
      iz.assign(select(stitchZ, iz.sub(1.0), iz));

      const patchXZ = cdlodRect.xy.add(vec2(ix, iz).div(32.0).mul(cdlodRect.z));
      const baseXZ = select(isSkirt, cdlodRect.xy, patchXZ);

      const terrainY = sampleBilinear(heightTexNode, baseXZ).r;
      const wf = sampleWaterFieldBilinear(waterFieldTexNode, baseXZ, terrainY.sub(2.0));
      const oceanEnabled = uOceanParams.z.greaterThan(0.5);
      const outerOceanMargin = evaluateOuterOceanMarginTSL(
        baseXZ,
        uDomain,
        uOceanParams.z,
        isSkirt,
      );
      const inDomainWeight = float(1.0).sub(outerOceanMargin);
      const domainSurfaceY = select(oceanEnabled, max(wf.z, uOceanParams.x), wf.z);
      const baseSurfaceY = mix(domainSurfaceY, uOceanParams.x, outerOceanMargin);
      const domainWaterDepthM = baseSurfaceY.sub(terrainY);
      const waterDepthM = mix(domainWaterDepthM, float(32.0), outerOceanMargin);
      const domainShoreAtten = evaluateShoreAttenuationTSL(domainWaterDepthM, wf.w);
      const shoreAtten = mix(domainShoreAtten, float(1.0), outerOceanMargin);

      const vertexFlowVel = wf.xy.mul(inDomainWeight);
      const vertexFlowSpeed = length(vertexFlowVel);
      const vertexFlowDominance = smoothstep(float(0.15), float(0.85), vertexFlowSpeed);

      const camDist = length(vec3(baseXZ.x, baseSurfaceY, baseXZ.y).sub(uCameraPos));
      const farDispFade = float(1.0).sub(smoothstep(float(450.0), float(4200.0), camDist));
      const chopDispFade = float(1.0)
        .sub(smoothstep(float(120.0), float(680.0), camDist))
        .mul(float(1.0).sub(outerOceanMargin.mul(0.85)));
      const waveAmpScale = uOceanParams.y
        .mul(shoreAtten)
        .mul(farDispFade)
        .mul(float(1.0).sub(vertexFlowDominance.mul(0.85)));

      const useIfft = uQualityFlags.x.greaterThan(0.5);
      const primaryUv = baseXZ.div(WATER_PRIMARY_CASCADE_SIZE_M);
      const rotatedPrimaryXZ = vec2(
        baseXZ.x.mul(0.91706).sub(baseXZ.y.mul(0.39875)),
        baseXZ.x.mul(0.39875).add(baseXZ.y.mul(0.91706)),
      );
      const primaryDetileUv = rotatedPrimaryXZ
        .mul(0.37)
        .div(WATER_PRIMARY_CASCADE_SIZE_M)
        .add(vec2(0.31, 0.73));
      const chopUv = baseXZ.div(WATER_CHOP_CASCADE_SIZE_M);
      const disp0A = primaryCascade.displacementNode.sample(primaryUv).level(float(0));
      const disp0B = primaryCascade.displacementNode.sample(primaryDetileUv).level(float(0));
      const disp0 = disp0A.xyz.mul(0.74).add(disp0B.xyz.mul(0.38));
      const disp1 = chopCascade.displacementNode.sample(chopUv).level(float(0));
      const ifftDisp = disp0.add(disp1.xyz.mul(0.58).mul(chopDispFade));

      const analytic = evaluateAnalyticGerstnerWavesTSL(
        baseXZ,
        uTimeAndWind.x,
        uTimeAndWind.yz,
        uTimeAndWind.w,
        float(1.0),
      );

      const waveDisp = select(useIfft, ifftDisp, analytic.displacement).mul(waveAmpScale);
      const riverVertexRippleY = evaluateRiverVertexRippleTSL(
        baseXZ,
        vertexFlowVel,
        uTimeAndWind.x,
        waterDepthM,
      ).mul(farDispFade);

      const pdeRippleSample = sampleRippleWindowStateTSL(
        baseXZ,
        options.rippleCompute.uWindowOriginSize,
        rippleTexNode,
        true,
      );
      const pdeRippleH = select(uQualityFlags.y.greaterThan(0.5), pdeRippleSample.r, float(0.0));
      const rippleHeight = pdeRippleH.mul(inDomainWeight);

      const skirtRecessY = select(isSkirt, cdlodParams.z, float(0.0));
      const displacedWorld = vec3(
        baseXZ.x.add(waveDisp.x),
        baseSurfaceY.add(waveDisp.y).add(rippleHeight).add(riverVertexRippleY).add(skirtRecessY),
        baseXZ.y.add(waveDisp.z),
      );

      vWorldPos.assign(displacedWorld);
      vWaveMeta.assign(
        vec4(waveDisp.y, shoreAtten, select(isSkirt, float(1.0), float(0.0)), baseSurfaceY),
      );
      vCurrClip.assign(uCurrUnjitteredViewProj.mul(vec4(displacedWorld, 1.0)));
      vPrevClip.assign(uPrevUnjitteredViewProj.mul(vec4(displacedWorld, 1.0)));

      return displacedWorld;
    });

    const colorOut = property('vec4');
    const velocityOut = property('vec4');

    const fragmentFn = Fn((): N4 => {
      const worldPos = vWorldPos;
      const isSkirt = vWaveMeta.z.greaterThan(0.5);
      const waveCrestY = vWaveMeta.x;
      const baseSurfaceY = vWaveMeta.w;
      const elapsed = uTimeAndWind.x;
      const sUv = screenUV;

      const dxzX = dFdx(worldPos.xz);
      const dxzY = dFdy(worldPos.xz);
      const maxFootprintM = max(length(dxzX), length(dxzY));

      const outerOceanMargin = evaluateOuterOceanMarginTSL(
        worldPos.xz,
        uDomain,
        uOceanParams.z,
        isSkirt,
      );
      const inDomainWeight = float(1.0).sub(outerOceanMargin);
      const domainUv = clamp(worldPos.xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0));

      const terrainYFrag = sampleBilinear(heightTexNode, worldPos.xz).r;
      const wfFrag = sampleWaterFieldSmoothBilinear(
        waterFieldTexNode,
        worldPos.xz,
        terrainYFrag.sub(2.0),
      );
      const terrainDepthFrag = max(baseSurfaceY.sub(terrainYFrag), float(0.0));
      const fragShoreAtten = evaluateShoreAttenuationTSL(terrainDepthFrag, wfFrag.w);
      const shoreAtten = mix(fragShoreAtten, float(1.0), outerOceanMargin);

      const flowVel = select(isSkirt, vec2(0.0, 0.0), wfFrag.xy.mul(inDomainWeight));
      const flowSpeed = length(flowVel);
      const flowDominance = smoothstep(float(0.15), float(0.85), flowSpeed);

      const rawPreset = select(
        isSkirt,
        vec4(0.0, 0.0, 0.0, 1.0),
        waterPresetTexNode.sample(domainUv),
      );
      const presetSum = rawPreset.r.add(rawPreset.g).add(rawPreset.b).add(rawPreset.a);
      const domainPW = select(
        presetSum.greaterThan(0.001),
        rawPreset.div(presetSum),
        vec4(0.0, 0.0, 0.0, 1.0),
      );
      const pW = mix(domainPW, vec4(0.0, 0.0, 0.0, 1.0), outerOceanMargin);

      const extFoam = uExtinctionAlpine
        .mul(pW.r)
        .add(uExtinctionStream.mul(pW.g))
        .add(uExtinctionSilty.mul(pW.b))
        .add(uExtinctionOcean.mul(pW.a));
      const scatterCaustics = uScatterAlpine
        .mul(pW.r)
        .add(uScatterStream.mul(pW.g))
        .add(uScatterSilty.mul(pW.b))
        .add(uScatterOcean.mul(pW.a));
      const sigmaT = max(extFoam.xyz, vec3(0.01));
      const foamScale = extFoam.w;
      const scatterAlbedo = max(scatterCaustics.xyz, vec3(0.002));
      const causticsScale = scatterCaustics.w;

      const isOrthoProj = abs(uClipFromView.mul(vec4(0.0, 0.0, -1.0, 0.0)).w).lessThan(0.5);
      const centerOpaqueDepth = activeOpaqueDepthTex.sample(sUv).r;
      const centerIsSky = isBackgroundDepth(centerOpaqueDepth);
      const waterViewPos = uViewFromWorld.mul(vec4(worldPos, 1.0)).xyz;
      const waterViewDist = select(
        isOrthoProj,
        max(waterViewPos.z.negate(), float(0.01)),
        length(waterViewPos),
      );
      const centerBedViewPos = getViewPosition(sUv, centerOpaqueDepth, uViewFromClip);
      const centerBedWorldPos = uWorldFromView.mul(vec4(centerBedViewPos, 1.0)).xyz;
      const centerBedDepthM = select(
        centerIsSky.or(isSkirt),
        float(32.0),
        max(worldPos.y.sub(centerBedWorldPos.y), float(0.0)),
      );

      const useIfft = uQualityFlags.x.greaterThan(0.5);
      const waveEnvScale = uOceanParams.y
        .mul(shoreAtten)
        .mul(float(1.0).sub(flowDominance.mul(0.85)));
      const ifftWaves = evaluateFilteredIfftOceanWavesTSL({
        worldXZ: worldPos.xz,
        maxFootprintM,
        primarySlopeFoamNode: primaryCascade.slopeFoamNode,
        chopSlopeFoamNode: chopCascade.slopeFoamNode,
        primaryPatchSizeM: WATER_PRIMARY_CASCADE_SIZE_M,
        chopPatchSizeM: WATER_CHOP_CASCADE_SIZE_M,
        windSpeedMps: uTimeAndWind.w,
        waveEnvScale,
      });
      const analyticWaves = evaluateAnalyticGerstnerWavesTSL(
        worldPos.xz,
        elapsed,
        uTimeAndWind.yz,
        uTimeAndWind.w,
        waveEnvScale,
        maxFootprintM,
      );
      const waveSlope = select(useIfft, ifftWaves.slopeXZ, analyticWaves.slopeXZ);
      const jacobian = select(useIfft, ifftWaves.jacobian, analyticWaves.jacobian);
      const oceanFilteredVariance = select(
        useIfft,
        ifftWaves.filteredVariance,
        analyticWaves.filteredVariance,
      );

      const flowSignal = evaluateDualPhaseFlowNormalTSL(
        worldPos.xz,
        flowVel,
        elapsed,
        maxFootprintM,
      );
      const flowSlope = flowSignal.flowSlope.mul(inDomainWeight);
      const streamFilamentFoam = flowSignal.streamFilamentFoam.mul(inDomainWeight);
      const rapidWhitewaterFoam = flowSignal.rapidWhitewaterFoam.mul(inDomainWeight);

      const calmCapillary = evaluateCalmCapillarySlopeTSL(
        worldPos.xz,
        elapsed,
        uTimeAndWind.yz,
        uTimeAndWind.w,
        maxFootprintM,
      );
      const calmLakeMask = float(1.0)
        .sub(flowDominance)
        .mul(inDomainWeight)
        .mul(smoothstep(float(0.02), float(0.28), centerBedDepthM));
      const capillarySlope = calmCapillary.slopeXZ.mul(calmLakeMask);

      const pdeSample = sampleRippleWindowStateTSL(
        worldPos.xz,
        options.rippleCompute.uWindowOriginSize,
        rippleTexNode,
        false,
      );
      const analyticRipple = evaluateAnalyticRingRipplesTSL(
        worldPos.xz,
        elapsed,
        impulseStorageNode,
        options.rippleCompute.uAnalyticImpulseCount,
      );
      const rippleFootprintFade = float(1.0).sub(
        smoothstep(float(0.075), float(0.28), maxFootprintM),
      );
      const rippleSlope = select(uQualityFlags.y.greaterThan(0.5), pdeSample.zw, analyticRipple.yz)
        .mul(inDomainWeight)
        .mul(rippleFootprintFade);

      const microRippleSlope = flowSlope.add(capillarySlope).add(rippleSlope);
      const totalSlope = waveSlope.add(microRippleSlope);
      const worldNormal = safeNormalize3(
        vec3(totalSlope.x.negate(), float(1.0), totalSlope.y.negate()),
        vec3(0.0, 1.0, 0.0),
      );

      const perspViewVecW = uCameraPos.sub(worldPos);
      const perspViewDistM = max(length(perspViewVecW), float(0.01));
      const orthoViewDirW = safeNormalize3(
        uWorldFromView.mul(vec4(0.0, 0.0, 1.0, 0.0)).xyz,
        vec3(0.0, 1.0, 0.0),
      );
      const viewDistM = select(isOrthoProj, waterViewDist, perspViewDistM);
      const viewDirW = select(isOrthoProj, orthoViewDirW, perspViewVecW.div(perspViewDistM));
      const nDotV = max(dot(worldNormal, viewDirW), float(0.001));

      const refrDepthAtten = smoothstep(float(0.0), float(0.45), centerBedDepthM)
        .mul(inDomainWeight)
        .div(float(1.0).add(maxFootprintM.mul(1.8)));
      const refrOffset = clamp(
        worldNormal.xz.mul(0.026).div(max(viewDistM.mul(0.045), float(0.65))),
        vec2(-MAX_REFRACTION_OFFSET_UV),
        vec2(MAX_REFRACTION_OFFSET_UV),
      ).mul(refrDepthAtten);
      const candidateRefrUv = clamp(sUv.add(refrOffset), vec2(0.001), vec2(0.999));
      const candidateDepth = activeOpaqueDepthTex.sample(candidateRefrUv).r;
      const candidateIsSky = isBackgroundDepth(candidateDepth);
      const candidateViewPos = getViewPosition(candidateRefrUv, candidateDepth, uViewFromClip);
      const candidateViewDist = select(
        isOrthoProj,
        candidateViewPos.z.negate(),
        length(candidateViewPos),
      );
      const candidateCloserThanWater = candidateIsSky
        .not()
        .and(candidateViewDist.lessThan(waterViewDist.sub(0.015)));
      const chosenRefrUv = select(candidateCloserThanWater.or(isSkirt), sUv, candidateRefrUv);
      const bedDepthNdc = select(
        candidateCloserThanWater.or(isSkirt),
        centerOpaqueDepth,
        candidateDepth,
      );
      const bedIsSky = select(candidateCloserThanWater.or(isSkirt), centerIsSky, candidateIsSky);

      const bedViewPos = getViewPosition(chosenRefrUv, bedDepthNdc, uViewFromClip);
      const bedViewDist = select(isOrthoProj, bedViewPos.z.negate(), length(bedViewPos));
      const bedWorldPos = uWorldFromView.mul(vec4(bedViewPos, 1.0)).xyz;
      const domainDeltaS = select(
        bedIsSky.or(isSkirt),
        float(DEEP_OCEAN_FALLBACK_PATH_M),
        max(bedViewDist.sub(waterViewDist), float(0.0)),
      );
      const deltaS = mix(domainDeltaS, float(DEEP_OCEAN_FALLBACK_PATH_M), outerOceanMargin);
      const domainBedDepthM = select(
        bedIsSky.or(isSkirt),
        float(32.0),
        max(worldPos.y.sub(bedWorldPos.y), float(0.0)),
      );
      const bedDepthM = mix(domainBedDepthM, float(32.0), outerOceanMargin);

      const sunDir = safeNormalize3(uSunDir, vec3(0.4, 0.8, 0.4));
      const sunColor = max(uSunColor, vec3(0.0));
      const moonDir = safeNormalize3(uMoonDir, vec3(0.0, -1.0, 0.0));
      const moonColor = max(uMoonColor, vec3(0.0));
      const bedCloudShadow = cloudShadowSampler ? cloudShadowSampler(bedWorldPos) : float(1.0);
      const bedFarShadow = farShadowSampler
        ? mix(farShadowSampler(bedWorldPos), float(1.0), outerOceanMargin)
        : float(1.0);
      const bedShadowVis = clamp(bedCloudShadow.mul(bedFarShadow), 0.0, 1.0);

      const waterCloudShadow = cloudShadowSampler ? cloudShadowSampler(worldPos) : float(1.0);
      const waterFarShadow = farShadowSampler
        ? mix(farShadowSampler(worldPos), float(1.0), outerOceanMargin)
        : float(1.0);
      const waterShadowVis = clamp(waterCloudShadow.mul(waterFarShadow), 0.0, 1.0);

      const skyIlluminance = max(
        uSkyHorizonColor.mul(0.55).add(uSkyZenithColor.mul(0.45)),
        vec3(0.0),
      );
      const rawBedRadiance = max(
        activePreWaterColorTex.sample(chosenRefrUv).level(float(0)).rgb,
        vec3(0.0),
      );
      const nearShadowVis = evaluateWaterNearShadowVisibilityTSL({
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
      });
      const effectiveWaterDirectVis = waterShadowVis.mul(nearShadowVis);
      const skyShadowOcclusion = mix(float(0.45), float(1.0), nearShadowVis);
      const eLight = sunColor
        .mul(max(sunDir.y, float(0.0)))
        .add(moonColor.mul(max(moonDir.y, float(0.0))))
        .mul(effectiveWaterDirectVis)
        .add(skyIlluminance.mul(skyShadowOcclusion));
      const maxBedDiffuseScale = max(max(eLight.r, eLight.g), eLight.b).mul(0.55).add(0.18);

      const bedRadiance = suppressSubmergedBedFirefliesTSL(
        rawBedRadiance,
        domainBedDepthM,
        maxBedDiffuseScale,
      ).toVar();

      applyDualCelestialCausticsTSL({
        bedRadianceVar: bedRadiance,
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
        causticsEnabledFlag: uQualityFlags.w,
        bedIsSky,
        isSkirt,
      });

      const underwaterRadiance = evaluateDualCelestialUnderwaterVolumeTSL({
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
        waterDirectVis: effectiveWaterDirectVis,
        skyShadowOcclusion,
        inDomainWeight,
        outerOceanMargin,
      });

      const rawBaseRoughness = mix(float(0.035), float(0.18), clamp(flowSpeed.div(3.5), 0.0, 1.0));
      const prefilteredSlopeVariance = oceanFilteredVariance
        .add(flowSignal.filteredVariance.mul(inDomainWeight))
        .add(calmCapillary.filteredVariance.mul(calmLakeMask));
      const { safeReflectionWorldDir: safeReflDir, effectiveRoughness } =
        evaluateFilteredWaterReflectionStateTSL({
          worldNormal,
          macroWaveSlope: waveSlope,
          microRippleSlope,
          viewDirW,
          maxFootprintM,
          baseRoughness: rawBaseRoughness,
          prefilteredSlopeVariance,
        });
      const reflViewDir = safeNormalize3(
        uViewFromWorld.mul(vec4(safeReflDir, 0.0)).xyz,
        vec3(0.0, 0.0, -1.0),
      );

      const ssrSample = evaluateWaterSsrTSL({
        waterViewPos,
        reflViewDir,
        clipFromView: uClipFromView,
        viewFromClip: uViewFromClip,
        preWaterColorTex: activePreWaterColorTex,
        opaqueDepthTex: activeOpaqueDepthTex,
        ssrSteps: uQualityFlags.z,
      });

      const nightSkyFillWeight = float(1.0).sub(smoothstep(float(0.0), float(0.08), sunDir.y));
      const skyFallbackColor = evaluateWaterSkyReflectionTSL({
        useAtmosphereContext,
        cameraPos: uCameraPos,
        reflWorldDir: safeReflDir,
        viewDistM,
        sunDir,
        sunColor,
        moonDir,
        moonColor,
        skyHorizonColor: uSkyHorizonColor,
        skyZenithColor: uSkyZenithColor,
        worldToEcef: uWorldToEcef,
        atmosphereMeta: uAtmosphereMeta,
        sunDirEcef: uSunDirEcef,
        moonDirEcef: uMoonDirEcef,
        nightSkyFillWeight,
      });

      const ssrRoughnessFade = float(1.0).sub(
        smoothstep(float(0.14), float(0.36), effectiveRoughness),
      );
      const envReflection = mix(skyFallbackColor, ssrSample.rgb, ssrSample.a.mul(ssrRoughnessFade));
      const fresnel = evaluateRoughnessSchlickFresnel(nDotV, effectiveRoughness);

      const { celestialSpecular, waveSss } = evaluateDualCelestialGlintAndSssTSL({
        worldNormal,
        viewDirW,
        viewDistM,
        sunDir,
        sunColor,
        moonDir,
        moonColor,
        sigmaT,
        scatterAlbedo,
        waveCrestHeightM: waveCrestY,
        jacobian,
        baseRoughness: effectiveRoughness,
      });

      const surfaceRadiance = mix(
        underwaterRadiance.add(waveSss.mul(effectiveWaterDirectVis)),
        envReflection,
        fresnel,
      ).add(celestialSpecular.mul(effectiveWaterDirectVis));

      const foamMask = evaluatePhysicalFoamTSL(
        bedDepthM,
        flowSpeed,
        streamFilamentFoam,
        rapidWhitewaterFoam,
        jacobian,
        shoreAtten,
        worldPos.xz,
        elapsed,
        maxFootprintM,
      ).mul(foamScale);
      const clampedFoam = clamp(foamMask, float(0.0), float(0.86));
      const foamLit = evaluateDualCelestialFoamLitTSL({
        worldNormal,
        sunDir,
        sunColor,
        moonDir,
        moonColor,
        skyIlluminance,
        effectiveWaterDirectVis,
        skyShadowOcclusion,
      });
      const withFoam = mix(surfaceRadiance, foamLit, clampedFoam);

      const shoreMeniscusNoise = fbmWaterNoise(
        worldPos.xz.mul(0.85).add(vec2(elapsed.mul(0.04), elapsed.mul(-0.03))),
      );
      const meniscusDepthM = mix(float(0.18), float(0.26), shoreMeniscusNoise);
      const domainShoreAlpha = smoothstep(float(0.0), meniscusDepthM, domainBedDepthM);
      const shoreEdgeAlpha = select(
        bedIsSky.or(isSkirt),
        float(1.0),
        mix(domainShoreAlpha, float(1.0), outerOceanMargin),
      );
      const preAerialWater = mix(
        max(activePreWaterColorTex.sample(sUv).level(float(0)).rgb, vec3(0.0)),
        withFoam,
        shoreEdgeAlpha,
      );

      const finalWaterRgb = evaluateWaterAerialCompositeTSL({
        useAtmosphereContext,
        preAerialWater,
        cameraPos: uCameraPos,
        worldPos,
        reflWorldDir: safeReflDir,
        viewDistM,
        sunDir,
        sunColor,
        moonDir,
        moonColor,
        skyHorizonColor: uSkyHorizonColor,
        skyZenithColor: uSkyZenithColor,
        worldToEcef: uWorldToEcef,
        atmosphereMeta: uAtmosphereMeta,
        sunDirEcef: uSunDirEcef,
        nightSkyFillWeight,
      });

      const heatmapRgb = evaluateWadingHeatmapColorTSL(bedDepthM);
      const displayRgb = mix(
        finalWaterRgb,
        mix(finalWaterRgb.mul(0.28), heatmapRgb, float(0.82)),
        uWadingHeatmap.mul(shoreEdgeAlpha),
      );

      const currNdc = vCurrClip.xy.div(max(vCurrClip.w, float(1e-5)));
      const prevNdc = vPrevClip.xy.div(max(vPrevClip.w, float(1e-5)));
      const motionVel = currNdc.sub(prevNdc);

      colorOut.assign(vec4(displayRgb, float(1.0)));
      velocityOut.assign(vec4(motionVel.x, motionVel.y, float(0.0), float(1.0)));
      return vec4(displayRgb, float(1.0));
    });

    material.positionNode = vertexPosFn();
    material.colorNode = fragmentFn();
    material.outputNode = outputStruct(colorOut, velocityOut);
    material.needsUpdate = true;
  };

  buildMaterialGraph();

  const presetUniformTargets: Record<
    WaterOpticalPresetId,
    { extinction: Vector4; scatter: Vector4 }
  > = {
    AlpineClear: { extinction: uExtinctionAlpine.value, scatter: uScatterAlpine.value },
    MountainStream: { extinction: uExtinctionStream.value, scatter: uScatterStream.value },
    SiltyRiver: { extinction: uExtinctionSilty.value, scatter: uScatterSilty.value },
    DeepOcean: { extinction: uExtinctionOcean.value, scatter: uScatterOcean.value },
  };
  const writePresetOptics = (
    presetId: WaterOpticalPresetId,
    optics: WaterOpticalOverride,
  ): void => {
    const target = presetUniformTargets[presetId];
    target.extinction.set(...optics.extinctionRgbPerM, optics.foamIntensityScale);
    target.scatter.set(...optics.scatterAlbedoLinear, optics.causticsIntensityScale);
  };

  const applyRecipe = (recipe: Pick<TerrainRecipe, 'ocean' | 'waterBodies'>): void => {
    writePresetOptics('AlpineClear', presetAlpine);
    writePresetOptics('MountainStream', presetStream);
    writePresetOptics('SiltyRiver', presetSilty);
    writePresetOptics(
      'DeepOcean',
      resolveEffectivePresetParams(recipe.ocean.opticalPreset, recipe.ocean.opticalOverride),
    );
    uOceanParams.value.set(
      recipe.ocean.seaLevelM,
      recipe.ocean.waveAmplitudeScale,
      recipe.ocean.enabled ? 1.0 : 0.0,
      0.0,
    );
    for (const body of recipe.waterBodies) {
      if (!body.enabled || body.kind === 'Island' || !body.opticalOverride) continue;
      writePresetOptics(body.opticalPreset, body.opticalOverride);
    }
  };

  return {
    material,
    uniforms: {
      domain: uDomain.value,
      heightGrid: uHeightGrid.value,
      cameraPos: uCameraPos.value,
      sunDir: uSunDir.value,
      sunColor: uSunColor.value,
      moonDir: uMoonDir.value,
      moonColor: uMoonColor.value,
      skyHorizonColor: uSkyHorizonColor.value,
      skyZenithColor: uSkyZenithColor.value,
      timeAndWind: uTimeAndWind.value,
      oceanParams: uOceanParams.value,
      qualityFlags: uQualityFlags.value,
      worldToEcef: uWorldToEcef.value,
      atmosphereMeta: uAtmosphereMeta.value,
      sunDirEcef: uSunDirEcef.value,
      moonDirEcef: uMoonDirEcef.value,
      viewFromClip: uViewFromClip.value,
      clipFromView: uClipFromView.value,
      worldFromView: uWorldFromView.value,
      viewFromWorld: uViewFromWorld.value,
      currUnjitteredViewProj: uCurrUnjitteredViewProj.value,
      prevUnjitteredViewProj: uPrevUnjitteredViewProj.value,
    },
    heightTexNode,
    waterFieldTexNode,
    waterPresetTexNode,
    setHeightTexture: (tex) => {
      heightTexNode.value = tex;
    },
    setWaterFieldTexture: (tex) => {
      waterFieldTexNode.value = tex;
    },
    setWaterPresetTexture: (tex) => {
      waterPresetTexNode.value = tex;
    },
    bindPreWaterInputs: (preWaterColorTex, opaqueDepthTex, nextUseAtmosphere) => {
      const changed =
        activePreWaterColorTex !== preWaterColorTex ||
        activeOpaqueDepthTex !== opaqueDepthTex ||
        useAtmosphereContext !== nextUseAtmosphere;
      activePreWaterColorTex = preWaterColorTex;
      activeOpaqueDepthTex = opaqueDepthTex;
      useAtmosphereContext = nextUseAtmosphere;
      if (changed) {
        buildMaterialGraph();
      }
    },
    setShadowSamplers: (cloudShadowFn, farShadowFn) => {
      const changed = cloudShadowSampler !== cloudShadowFn || farShadowSampler !== farShadowFn;
      cloudShadowSampler = cloudShadowFn;
      farShadowSampler = farShadowFn;
      if (changed) {
        buildMaterialGraph();
      }
    },
    applyRecipe,
    applyWind: (wind) => {
      uTimeAndWind.value.y = wind.directionX;
      uTimeAndWind.value.z = wind.directionZ;
      uTimeAndWind.value.w = wind.speedMps;
    },
    applyQualityPolicy: (policy) => {
      uQualityFlags.value.set(
        policy.water.waveMode === 'ifft' ? 1.0 : 0.0,
        policy.water.rippleMode === 'pde' ? 1.0 : 0.0,
        policy.water.ssrSteps,
        policy.water.caustics ? 1.0 : 0.0,
      );
    },
    setWadingHeatmapEnabled: (enabled) => {
      wadingHeatmapEnabled = enabled;
      uWadingHeatmap.value = enabled ? 1.0 : 0.0;
    },
    isWadingHeatmapEnabled: () => wadingHeatmapEnabled,
    dispose: () => {
      material.dispose();
      for (const tex of ownedTextures) tex.dispose();
    },
  };
}
