import {
  type AerialPerspectiveNode,
  AtmosphereContext,
  AtmosphereParameters,
  SkyEnvironmentNode,
  SkyNode,
  aerialPerspective,
  skyBackground,
} from '@takram/three-atmosphere/webgpu';
import type { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import * as tsl from 'three/tsl';
import {
  Color,
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  Matrix4,
  PCFShadowMap,
  Vector3,
  Vector4,
  type Camera,
  type DirectionalLightShadow,
  type EventDispatcher,
  type Node,
  type Object3DEventMap,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import { DEFAULT_ENVIRONMENT_CATALOG } from '@free-world/shared';
import type { EnvironmentCatalog, SkyProfile, TimeOfDayProfile } from '@free-world/shared';
import type { ResolvedQualityPolicy } from '../quality';
import { RENDER_STAGES, registerRenderStageOwner } from '../render-stage-profiler';
import {
  CSM_SUN_ACTIVE_INTENSITY_MIN,
  SHADOW_CAMERA_FAR_M,
  SHADOW_CAMERA_NEAR_M,
  SHADOW_DEPTH_BIAS,
  SHADOW_NORMAL_BIAS,
  SunCloudColorNode,
  WorldLockedCsmShadowNode,
  createVogelDiskPcssFilterNode,
  type CloudShadowNodeFn,
  type ShadowFilterFnNode,
  type WebGPUDirectionalShadow,
} from './atmosphere-shadow-nodes';
import {
  TerrainHorizonOcclusionCache,
  type HorizonOcclusionResult,
  type TerrainHeightfieldAuthority,
} from './horizon-occlusion';
import { MilkyWaySkySystem, computeGalacticBasis } from './milky-way-sky';
import { PrimaryMoonDisk } from './moon-disk';
import {
  TimeOfDayController,
  applySmoothStep,
  applySkyProfileToAtmosphereParameters,
  type CelestialLightingState,
  type EnvironmentLookOverride,
} from './time-of-day';

const SHADOW_QUANTIZATION_BUCKET_M = 64.0;
const SHADOW_DISTANCE_MARGIN = 0.1;
const SHADOW_LIGHT_MARGIN_M = 2000;
const DYNAMIC_IBL_AMBIENT_FALLBACK_MULTIPLIER = 0.15;
const CELESTIAL_LIGHT_DISTANCE_M = 24.0;
const SKY_SUN_DISK_INTENSITY = 1.35;
const BLUE_SKY_START_ELEVATION_DEG = 8.5;
const BLUE_SKY_FULL_ELEVATION_DEG = 20.0;
const SOLAR_HALO = {
  coreExp: 1900.0,
  coreWeight: 7.5,
  innerExp: 260.0,
  innerWeight: 2.65,
  midExp: 38.0,
  midWeight: 0.44,
  outerExp: 8.5,
  outerWeight: 0.088,
  lowSunStartDeg: 26.0,
  lowSunSpanDeg: 20.0,
  baseStrength: 1.0,
  goldenBonus: 0.32,
} as const;
const LUNAR_HALO = {
  innerExp: 165.0,
  innerWeight: 0.14,
  outerExp: 24.0,
  outerWeight: 0.028,
  baseStrength: 0.42,
} as const;
const SKY_ENV_REBAKE_DISTANCE_THRESHOLD_M = 1_000_000;
const SKY_ENV_REBAKE_ANGULAR_THRESHOLD_DEG = 3.0;
const LUNAR_KEY_SHADOW_INTENSITY_SCALE = 1.15;
const STARLIGHT_RIM_FILL_INTENSITY = 0.055;

function stabilizeSkyNodeCacheKey(skyNode: SkyNode): void {
  const cacheableSkyNode = skyNode as SkyNode & {
    getCacheKey: () => number;
    readonly id: number;
  };
  cacheableSkyNode.getCacheKey = () =>
    (Math.imul(cacheableSkyNode.id, 31) ^ skyNode.customCacheKey()) >>> 0;
}

export interface AtmosphereRendererHost {
  contextNode: WebGPURenderer['contextNode'] | null;
  shadowMap: Pick<WebGPURenderer['shadowMap'], 'enabled' | 'type'>;
  compute?: WebGPURenderer['compute'] | undefined;
}

export type WebGPUDirectionalLight = DirectionalLight & {
  colorNode?: Node | null;
};

export interface CloudLightingSummary {
  environmentFillMultiplier: number;
  ambientCompensation?: number | undefined;
}
export interface AerialPerspectiveOptions {
  lighting?: boolean | undefined;
  transmittance?: boolean | undefined;
  inscattering?: boolean | undefined;
  moonScattering?: boolean | undefined;
  includeSky?: boolean | undefined;
}
export interface AtmosphereSystemOptions {
  renderer: AtmosphereRendererHost;
  scene: Scene;
  camera: Camera;
  quality: ResolvedQualityPolicy;
  catalog?: EnvironmentCatalog | undefined;
  initialTime?: number | undefined;
  shadowDistanceM?: number | undefined;
}
export type { CloudShadowNodeFn };

export function quantizeShadowDistanceM(
  requiredDistanceM: number,
  prevAppliedM: number | null = null,
): number {
  const safeDistanceM = Number.isFinite(requiredDistanceM) ? Math.max(1, requiredDistanceM) : 64;
  const marginedDistanceM = safeDistanceM * (1 + SHADOW_DISTANCE_MARGIN);
  const quantizedM =
    Math.ceil(marginedDistanceM / SHADOW_QUANTIZATION_BUCKET_M) * SHADOW_QUANTIZATION_BUCKET_M;
  if (prevAppliedM !== null && Number.isFinite(prevAppliedM)) {
    const hysteresisLowerBoundM = Math.max(1, prevAppliedM - SHADOW_QUANTIZATION_BUCKET_M * 1.25);
    if (marginedDistanceM <= prevAppliedM && marginedDistanceM > hysteresisLowerBoundM) {
      return prevAppliedM;
    }
  }
  return Math.max(SHADOW_QUANTIZATION_BUCKET_M, quantizedM);
}

export const buildMatrixWorldToECEF = (bottomRadiusM: number, out = new Matrix4()): Matrix4 =>
  out.set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, bottomRadiusM, 0, 0, 0, 1);

export class AtmosphereSystem {
  readonly renderer: AtmosphereRendererHost;
  readonly scene: Scene;
  readonly camera: Camera;
  readonly parameters = new AtmosphereParameters();
  readonly atmosphereContext: AtmosphereContext;
  readonly timeOfDay: TimeOfDayController;
  readonly sunLight: WebGPUDirectionalLight = new DirectionalLight(0xffffff, 3.0);
  readonly moonLight = new DirectionalLight(0xb8d4ff, 0.0);
  readonly ambientLight = new HemisphereLight(0x6d8bc0, 0x2f3b28, 0.4);
  readonly moonDisk = new PrimaryMoonDisk();
  readonly milkyWaySky = new MilkyWaySkySystem();

  private quality: ResolvedQualityPolicy;
  private skyProfile: SkyProfile;
  private readonly uSunBaseColor = tsl.uniform(new Vector3(1, 1, 1));
  private readonly uBlueSkyStrength = tsl.uniform(0);
  private readonly uSunsetSkyStrength = tsl.uniform(0);
  private readonly uTwilightSkyParams = tsl.uniform(new Vector4(0, 0, 0, 0));
  private readonly uSunDirectionWorld = tsl.uniform(new Vector3(0.534, 0.802, 0.267).normalize());
  private readonly uSolarHaloTintStrength = tsl.uniform(new Vector4(1.0, 0.95, 0.86, 0.0));
  private readonly uMoonDirectionWorld = tsl.uniform(
    new Vector3(0.0, Math.SQRT1_2, -Math.SQRT1_2).normalize(),
  );
  private readonly uLunarHaloTintStrength = tsl.uniform(new Vector4(0.72, 0.84, 1.0, 0.0));
  private readonly sunCloudColorNode = new SunCloudColorNode(this.uSunBaseColor);
  private skyBackgroundNode: SkyNode | null = null;
  private skyBackgroundAssignedNode: Node<'vec3'> | null = null;
  private csmShadowNode: CSMShadowNode | null = null;
  private pcssFilterNode: ShadowFilterFnNode | null = null;
  private pcssInstalledForCascades = false;
  private skyEnvNode: SkyEnvironmentNode | null = null;
  private heightfield: TerrainHeightfieldAuthority | null = null;
  private readonly horizonCache = new TerrainHorizonOcclusionCache();
  private cloudSummary: CloudLightingSummary | null = null;
  private lookOverride: Partial<EnvironmentLookOverride> | undefined;
  private appliedShadowDistanceM: number;
  private lastHorizonOcclusion: HorizonOcclusionResult = {
    visibility: 1,
    horizonElevationDeg: -90,
    sunElevationDeg: 53.3,
    sampleCount: 0,
  };
  private lastCelestialState: CelestialLightingState;
  private readonly activeShadowKeyDirection = new Vector3(0.534, 0.802, 0.267).normalize();
  private activeShadowKeyVisibility = 1.0;
  private activeShadowKeyIsLunar = false;
  private readonly cachedSunRadianceRgb: [number, number, number] = [0, 0, 0];
  private readonly cachedMoonRadianceRgb: [number, number, number] = [0, 0, 0];
  private readonly starlightRimBasis = {
    rowX: new Vector3(),
    rowY: new Vector3(),
    rowZ: new Vector3(),
  };
  private disposed = false;

  constructor(options: AtmosphereSystemOptions) {
    this.renderer = options.renderer;
    this.scene = options.scene;
    this.camera = options.camera;
    this.quality = options.quality;

    const catalog = options.catalog ?? DEFAULT_ENVIRONMENT_CATALOG;
    const bundle = catalog.environmentBundles[catalog.activeBundle];
    this.skyProfile = (bundle ? catalog.sky[bundle.skyProfile] : undefined) ?? catalog.sky.default;
    this.timeOfDay = new TimeOfDayController(
      (bundle ? catalog.timeOfDay[bundle.timeOfDayProfile] : undefined) ?? catalog.timeOfDay.day,
    );
    if (options.initialTime !== undefined) this.timeOfDay.scrub(options.initialTime);

    applySkyProfileToAtmosphereParameters(this.skyProfile, this.parameters);
    this.atmosphereContext = new AtmosphereContext(this.parameters);
    registerRenderStageOwner(this.atmosphereContext.lutNode, RENDER_STAGES.atmosphereLutCompute);
    this.atmosphereContext.camera = this.camera;
    this.atmosphereContext.correctAltitude = false;
    buildMatrixWorldToECEF(
      this.parameters.bottomRadius,
      this.atmosphereContext.matrixWorldToECEF.value as Matrix4,
    );

    const existingCtx = (this.renderer.contextNode as { value?: Record<string, unknown> } | null)
      ?.value;
    this.renderer.contextNode = tsl.context({
      ...existingCtx,
      getAtmosphere: () => this.atmosphereContext,
    });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.appliedShadowDistanceM = quantizeShadowDistanceM(
      options.shadowDistanceM ?? this.quality.shadows.maxDistanceM,
      null,
    );

    Object.assign(this.sunLight, { name: 'PrimarySunLight', castShadow: true });
    Object.assign(this.sunLight.shadow, {
      bias: SHADOW_DEPTH_BIAS,
      normalBias: SHADOW_NORMAL_BIAS,
    });
    this.sunLight.colorNode = this.sunCloudColorNode;
    Object.assign(this.moonLight, { name: 'PrimaryMoonLight', castShadow: false });
    this.ambientLight.name = 'AtmosphereAmbientFallback';
    this.scene.add(
      this.sunLight,
      this.sunLight.target,
      this.moonLight,
      this.moonLight.target,
      this.ambientLight,
      this.moonDisk.mesh,
    );

    const skyBg = skyBackground();
    Object.assign(skyBg, {
      showSun: true,
      showMoon: false,
      showStars: false,
      moonScattering: true,
    });
    if (skyBg.sunNode?.intensity) {
      skyBg.sunNode.intensity.value = SKY_SUN_DISK_INTENSITY;
    }
    stabilizeSkyNodeCacheKey(skyBg);
    this.skyBackgroundNode = skyBg;
    const sky = tsl.context(skyBg as SkyNode & Node<'vec3'>, { getUV: null });
    const skyViewDirectionWorld = tsl.positionWorldDirection.normalize();
    const skyZenithDepth = tsl.smoothstep(
      tsl.float(0.02),
      tsl.float(0.62),
      skyViewDirectionWorld.y,
    );
    const azureWeight = this.uBlueSkyStrength.mul(tsl.float(0.42).add(skyZenithDepth.mul(0.58)));
    const sunAlignmentCosine = tsl.max(
      tsl.dot(skyViewDirectionWorld, this.uSunDirectionWorld),
      tsl.float(0.0),
    );
    const solarCoreBlowout = tsl
      .pow(sunAlignmentCosine, tsl.float(SOLAR_HALO.coreExp))
      .mul(SOLAR_HALO.coreWeight);
    const solarInnerCorona = tsl
      .pow(sunAlignmentCosine, tsl.float(SOLAR_HALO.innerExp))
      .mul(SOLAR_HALO.innerWeight);
    const solarMidAureole = tsl
      .pow(sunAlignmentCosine, tsl.float(SOLAR_HALO.midExp))
      .mul(SOLAR_HALO.midWeight);
    const solarOuterVeil = tsl
      .pow(sunAlignmentCosine, tsl.float(SOLAR_HALO.outerExp))
      .mul(SOLAR_HALO.outerWeight);
    const solarCoreTint = tsl.mix(
      this.uSolarHaloTintStrength.xyz,
      tsl.vec3(1.0, 0.99, 0.96),
      tsl.float(0.68),
    );
    const solarHaloRadiance = solarCoreTint
      .mul(solarCoreBlowout)
      .add(
        this.uSolarHaloTintStrength.xyz.mul(
          solarInnerCorona.add(solarMidAureole).add(solarOuterVeil),
        ),
      )
      .mul(this.uSolarHaloTintStrength.w);
    const moonAlignmentCosine = tsl.max(
      tsl.dot(skyViewDirectionWorld, this.uMoonDirectionWorld),
      tsl.float(0.0),
    );
    const lunarInnerCorona = tsl
      .pow(moonAlignmentCosine, tsl.float(LUNAR_HALO.innerExp))
      .mul(LUNAR_HALO.innerWeight);
    const lunarOuterAureole = tsl
      .pow(moonAlignmentCosine, tsl.float(LUNAR_HALO.outerExp))
      .mul(LUNAR_HALO.outerWeight);
    const lunarHaloRadiance = this.uLunarHaloTintStrength.xyz
      .mul(lunarInnerCorona.add(lunarOuterAureole))
      .mul(this.uLunarHaloTintStrength.w);
    const subHorizonRedSuppress = this.uTwilightSkyParams.x;
    const deepNightBrunetonFade = this.uTwilightSkyParams.y;
    const twilightDomeStrength = this.uTwilightSkyParams.z;
    const twilightHorizonWarmth = this.uTwilightSkyParams.w;
    const subHorizonRedExcess = tsl
      .max(sky.r.sub(tsl.max(sky.g, sky.b)), tsl.float(0.0))
      .mul(subHorizonRedSuppress);
    const upperSkyWeight = tsl.smoothstep(
      tsl.float(0.05),
      tsl.float(0.48),
      skyViewDirectionWorld.y,
    );
    const skyAboveHorizon = tsl.smoothstep(
      tsl.float(-0.02),
      tsl.float(0.03),
      skyViewDirectionWorld.y,
    );
    const sunsetHorizonBand = tsl.exp(tsl.max(skyViewDirectionWorld.y, tsl.float(0.0)).mul(-15.0));
    const sunsetSunAzimuthAlign = tsl.max(
      tsl.dot(
        tsl.vec2(skyViewDirectionWorld.x, skyViewDirectionWorld.z).normalize(),
        tsl.vec2(this.uSunDirectionWorld.x, this.uSunDirectionWorld.z).normalize(),
      ),
      tsl.float(0.0),
    );
    const sunsetAzimuthFan = tsl
      .float(0.14)
      .add(tsl.pow(sunsetSunAzimuthAlign, tsl.float(2.0)).mul(0.86));
    const sunsetHorizonAmber = tsl
      .vec3(0.88, 0.38, 0.04)
      .mul(sunsetHorizonBand)
      .mul(sunsetAzimuthFan)
      .mul(skyAboveHorizon)
      .mul(this.uSunsetSkyStrength);
    const sunsetSkyDamp = tsl
      .float(1.0)
      .sub(this.uSunsetSkyStrength.mul(tsl.float(0.32).add(upperSkyWeight.mul(0.32))));
    const sunsetUpperIndigo = tsl
      .vec3(0.025, 0.036, 0.105)
      .mul(upperSkyWeight)
      .mul(this.uSunsetSkyStrength);
    const twilightCoolBand = tsl.exp(tsl.max(skyViewDirectionWorld.y, tsl.float(0.0)).mul(-4.4));
    const twilightWarmBand = tsl.exp(tsl.max(skyViewDirectionWorld.y, tsl.float(0.0)).mul(-11.0));
    const twilightAzimuthBoost = tsl
      .float(0.38)
      .add(tsl.pow(sunsetSunAzimuthAlign, tsl.float(2.0)).mul(0.62));
    const twilightDomeColor = tsl
      .mix(tsl.vec3(0.011, 0.028, 0.082), tsl.vec3(0.0045, 0.013, 0.044), upperSkyWeight)
      .add(tsl.vec3(0.028, 0.056, 0.132).mul(twilightCoolBand).mul(twilightAzimuthBoost))
      .mul(twilightDomeStrength);
    const twilightHorizonBlush = tsl
      .vec3(0.18, 0.078, 0.075)
      .mul(twilightWarmBand)
      .mul(twilightAzimuthBoost)
      .mul(twilightHorizonWarmth);
    const twilightBridgeRadiance = twilightDomeColor.add(twilightHorizonBlush).mul(skyAboveHorizon);
    const preAzureSky = tsl
      .max(
        sky.sub(tsl.vec3(subHorizonRedExcess, subHorizonRedExcess.mul(0.35), tsl.float(0.0))),
        tsl.vec3(0.0),
      )
      .mul(tsl.float(1.0).sub(deepNightBrunetonFade.mul(0.88)))
      .mul(sunsetSkyDamp)
      .add(sunsetUpperIndigo)
      .add(twilightBridgeRadiance);
    const cleanSkyBase = tsl
      .vec3(
        preAzureSky.r.mul(tsl.float(1.0).sub(azureWeight.mul(0.72))),
        preAzureSky.g.mul(tsl.float(1.0).sub(azureWeight.mul(0.28))),
        preAzureSky.b.mul(tsl.float(1.0).add(azureWeight.mul(0.34))),
      )
      .add(sunsetHorizonAmber);
    const milkyWayRadiance = this.milkyWaySky.createRadianceNode(
      skyViewDirectionWorld,
      this.uMoonDirectionWorld,
    );
    this.skyBackgroundAssignedNode = cleanSkyBase
      .add(solarHaloRadiance)
      .add(lunarHaloRadiance)
      .add(milkyWayRadiance);
    this.scene.backgroundNode = this.skyBackgroundAssignedNode;

    this.rebuildCsmShadowNode();
    this.rebuildSkyEnvironmentIbl();
    this.lastCelestialState = this.timeOfDay.deriveCelestialState();
    this.syncToScene(this.lastCelestialState, 0);
  }

  getHorizonOcclusion = (): HorizonOcclusionResult => this.lastHorizonOcclusion;
  getCelestialState = (): CelestialLightingState => this.lastCelestialState;
  getActiveShadowKeyLight = (): {
    readonly direction: Vector3;
    readonly visibility: number;
    readonly isLunar: boolean;
  } => ({
    direction: this.activeShadowKeyDirection,
    visibility: this.activeShadowKeyVisibility,
    isLunar: this.activeShadowKeyIsLunar,
  });
  getCelestialLightRadiance = (): {
    readonly sunRgb: readonly [number, number, number];
    readonly moonRgb: readonly [number, number, number];
  } => ({
    sunRgb: this.cachedSunRadianceRgb,
    moonRgb: this.cachedMoonRadianceRgb,
  });
  getSkyReflectionHaloState = (): {
    readonly blueSkyStrength: number;
    readonly solarHaloTintStrength: Vector4;
    readonly lunarHaloTintStrength: Vector4;
  } => ({
    blueSkyStrength: this.uBlueSkyStrength.value,
    solarHaloTintStrength: this.uSolarHaloTintStrength.value,
    lunarHaloTintStrength: this.uLunarHaloTintStrength.value,
  });
  createMilkyWayReflectionNode = (
    reflDirWorld: Node<'vec3'>,
    moonDirWorld: Node<'vec3'>,
  ): Node<'vec3'> => this.milkyWaySky.createReflectionRadianceNode(reflDirWorld, moonDirWorld);
  getAppliedShadowDistanceM = (): number => this.appliedShadowDistanceM;
  getCascadeShadowCameras = (): readonly Camera[] =>
    (this.csmShadowNode?.lights ?? []).flatMap((light) =>
      light.shadow ? [light.shadow.camera] : [],
    );
  setTimeOfDayProfile = (profile: TimeOfDayProfile, immediate = false): void =>
    this.timeOfDay.setProfile(profile, immediate);
  setNormalizedTime = (normalizedTime: number): void => this.timeOfDay.scrub(normalizedTime);
  transitionToAnchor = (name: string, durationSeconds?: number): boolean =>
    this.timeOfDay.transitionToAnchor(name, durationSeconds);
  setCloudLightingSummary = (summary: CloudLightingSummary | null): void => {
    this.cloudSummary = summary;
  };
  setLookOverride = (override?: Partial<EnvironmentLookOverride>): void => {
    this.lookOverride = override;
  };
  setTerrainHeightfield(heightfield: TerrainHeightfieldAuthority | null): void {
    this.heightfield = heightfield;
    this.horizonCache.invalidate();
  }

  setSkyProfile(skyProfile: SkyProfile): void {
    this.skyProfile = skyProfile;
    applySkyProfileToAtmosphereParameters(skyProfile, this.parameters);
    buildMatrixWorldToECEF(
      this.parameters.bottomRadius,
      this.atmosphereContext.matrixWorldToECEF.value as Matrix4,
    );
    this.atmosphereContext.lutNode.needsUpdate = true;
    if (this.skyEnvNode) this.skyEnvNode.needsUpdate = true;
  }

  setCloudShadowNode(fn: CloudShadowNodeFn | null): void {
    this.sunCloudColorNode.setCloudShadowFn(fn);
    this.invalidateSceneMaterials();
  }

  private invalidateSceneMaterials(): void {
    this.scene.traverse((obj) => {
      const materialField = (obj as { material?: unknown }).material;
      const materials: readonly unknown[] = Array.isArray(materialField)
        ? materialField
        : [materialField];
      for (const candidate of materials) {
        if (candidate && typeof candidate === 'object' && 'needsUpdate' in candidate) {
          (candidate as { needsUpdate: boolean }).needsUpdate = true;
        }
      }
    });
  }

  setQualityPolicy(policy: ResolvedQualityPolicy): void {
    const prev = this.quality;
    this.quality = policy;
    if (
      prev.shadows.cascades !== policy.shadows.cascades ||
      prev.shadows.mapSize !== policy.shadows.mapSize ||
      prev.shadows.maxDistanceM !== policy.shadows.maxDistanceM ||
      prev.shadows.pcss !== policy.shadows.pcss
    ) {
      this.rebuildCsmShadowNode();
    }
    if (prev.ibl.enabled !== policy.ibl.enabled || prev.ibl.skyEnvSize !== policy.ibl.skyEnvSize) {
      this.rebuildSkyEnvironmentIbl();
    }
  }

  setShadowDistanceM(requiredDistanceM: number): void {
    const next = quantizeShadowDistanceM(requiredDistanceM, this.appliedShadowDistanceM);
    if (next !== this.appliedShadowDistanceM && this.csmShadowNode) {
      this.appliedShadowDistanceM = next;
      this.csmShadowNode.maxFar = next;
      this.csmShadowNode.updateFrustums();
    }
  }

  update(dt: number, elapsed = 0): CelestialLightingState {
    if (this.disposed) return this.lastCelestialState;
    this.timeOfDay.update(dt);
    const state = this.timeOfDay.deriveCelestialState({
      cloudFillMultiplier: this.cloudSummary?.environmentFillMultiplier ?? 1,
      ambientCompensation: this.cloudSummary?.ambientCompensation ?? 0,
      lookOverride: this.lookOverride,
    });
    this.lastHorizonOcclusion = this.horizonCache.evaluate(
      this.camera.position,
      state.sunDirection,
      state.sunElevationDeg,
      this.heightfield,
    );
    this.lastCelestialState = state;
    this.syncToScene(state, elapsed);
    this.ensureCascadePcssInstalled();
    return state;
  }

  createAerialPerspectiveNode(
    colorNode: Node<'vec4'>,
    depthNode: Node<'float'>,
    normalNode?: Node<'vec3'> | null,
    options: AerialPerspectiveOptions = {},
  ): AerialPerspectiveNode {
    const isOrthographicProjection = tsl
      .abs(tsl.cameraProjectionMatrix.mul(tsl.vec4(0.0, 0.0, -1.0, 0.0)).w)
      .lessThan(0.5);
    const normalizedAerialDepthNode = tsl.select(
      isOrthographicProjection,
      depthNode.mul(0.5).add(0.5),
      depthNode,
    );
    const node = aerialPerspective(colorNode, normalizedAerialDepthNode, normalNode ?? null);
    node.lighting = options.lighting ?? false;
    node.transmittance = options.transmittance ?? true;
    node.inscattering = options.inscattering ?? true;
    node.moonScattering = options.moonScattering ?? this.quality.post.aerialMoonScattering;
    if (options.includeSky === false) {
      node.skyNode?.dispose();
      const passthroughSkyRgb = tsl.vec3(colorNode.rgb);
      node.skyNode = passthroughSkyRgb;
    } else if (node.skyNode instanceof SkyNode) {
      Object.assign(node.skyNode, {
        showSun: true,
        showMoon: false,
        showStars: false,
        moonScattering: node.moonScattering,
      });
      if (node.skyNode.sunNode?.intensity) {
        node.skyNode.sunNode.intensity.value = SKY_SUN_DISK_INTENSITY;
      }
      stabilizeSkyNodeCacheKey(node.skyNode);
    }
    return node;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.scene.environmentNode === this.skyEnvNode) this.scene.environmentNode = null;
    if (this.scene.backgroundNode === this.skyBackgroundAssignedNode) {
      this.scene.backgroundNode = null;
    }
    this.skyBackgroundAssignedNode = null;
    this.skyBackgroundNode?.dispose();
    this.skyBackgroundNode = null;
    this.skyEnvNode?.dispose();
    this.skyEnvNode = null;
    this.csmShadowNode?.dispose();
    this.csmShadowNode = null;
    this.milkyWaySky.dispose();
    this.moonDisk.dispose();
    this.atmosphereContext.dispose();
    this.scene.remove(
      this.sunLight,
      this.sunLight.target,
      this.moonLight,
      this.moonLight.target,
      this.ambientLight,
      this.moonDisk.mesh,
    );
  }

  getShadowCascadePasses(): ReadonlyArray<{
    readonly camera: Camera;
    readonly map: NonNullable<DirectionalLightShadow['map']>;
  }> {
    if (!this.csmShadowNode) return [];
    const passes: Array<{
      readonly camera: Camera;
      readonly map: NonNullable<DirectionalLightShadow['map']>;
    }> = [];
    for (const cascadeLight of this.csmShadowNode.lights) {
      const shadowMap = cascadeLight.shadow?.map;
      const shadowCam = cascadeLight.shadow?.camera;
      if (shadowMap && shadowCam) {
        passes.push({ camera: shadowCam, map: shadowMap });
      }
    }
    return passes;
  }

  private rebuildCsmShadowNode(): void {
    const prev = this.csmShadowNode;
    this.pcssInstalledForCascades = false;
    this.appliedShadowDistanceM = quantizeShadowDistanceM(this.quality.shadows.maxDistanceM, null);
    this.sunLight.shadow.mapSize.set(this.quality.shadows.mapSize, this.quality.shadows.mapSize);
    this.sunLight.shadow.radius = this.quality.shadows.pcss ? 2.5 : 1.0;
    this.sunLight.shadow.camera.near = SHADOW_CAMERA_NEAR_M;
    this.sunLight.shadow.camera.far = SHADOW_CAMERA_FAR_M;
    if (this.quality.shadows.pcss && !this.pcssFilterNode) {
      this.pcssFilterNode = createVogelDiskPcssFilterNode();
    }

    const csm = new WorldLockedCsmShadowNode(this.sunLight, {
      cascades: this.quality.shadows.cascades,
      maxFar: this.appliedShadowDistanceM,
      mode: 'practical',
      lightMargin: SHADOW_LIGHT_MARGIN_M,
    });
    csm.pcssFilterNode = this.quality.shadows.pcss ? this.pcssFilterNode : null;
    csm.fade = this.quality.shadows.cascades >= 3;
    registerRenderStageOwner(csm, RENDER_STAGES.csmShadows);
    (this.sunLight.shadow as WebGPUDirectionalShadow).shadowNode = csm;
    this.csmShadowNode = csm;
    if (prev) this.retireCsmShadowNode(prev);
  }

  private retireCsmShadowNode(prev: CSMShadowNode): void {
    (
      this.sunLight as EventDispatcher<Object3DEventMap & { dispose: { type?: 'dispose' } }>
    ).dispatchEvent({
      type: 'dispose',
    });
    prev.dispose();
    const retiredShadowNodes = (
      prev as CSMShadowNode & { _shadowNodes?: Array<{ dispose(): void }> }
    )._shadowNodes;
    for (const shadowSubNode of retiredShadowNodes ?? []) shadowSubNode.dispose();
    this.invalidateSceneMaterials();
  }

  private ensureCascadePcssInstalled(): void {
    if (!this.quality.shadows.pcss || this.pcssInstalledForCascades || !this.csmShadowNode) return;
    const lights = this.csmShadowNode.lights;
    if (lights.length === 0 || !this.pcssFilterNode) return;
    for (const cascadeLight of lights) {
      if (cascadeLight.shadow) {
        (cascadeLight.shadow as WebGPUDirectionalShadow).filterNode = this.pcssFilterNode;
      }
    }
    this.pcssInstalledForCascades = true;
  }

  private rebuildSkyEnvironmentIbl(): void {
    if (this.scene.environmentNode === this.skyEnvNode) this.scene.environmentNode = null;
    this.skyEnvNode?.dispose();
    this.skyEnvNode = null;
    if (!this.quality.ibl.enabled) {
      this.scene.environmentIntensity = 0;
      return;
    }
    const skyEnv = new SkyEnvironmentNode(this.quality.ibl.skyEnvSize);
    skyEnv.distanceThreshold = SKY_ENV_REBAKE_DISTANCE_THRESHOLD_M;
    skyEnv.angularThreshold = MathUtils.degToRad(SKY_ENV_REBAKE_ANGULAR_THRESHOLD_DEG);
    skyEnv.skyNode.moonScattering = true;
    stabilizeSkyNodeCacheKey(skyEnv.skyNode);
    registerRenderStageOwner(skyEnv, RENDER_STAGES.skyIbl);
    this.skyEnvNode = skyEnv;
    this.scene.environmentNode = skyEnv as SkyEnvironmentNode & Node<'vec3'>;
  }

  private syncToScene(state: CelestialLightingState, elapsedSeconds: number): void {
    const { sunDirection: sunDir, moonDirection: moonDir } = state;
    const overcastClearWeight = applySmoothStep((state.cloudFillMultiplier - 0.58) / 0.22);
    this.uBlueSkyStrength.value =
      applySmoothStep(
        (state.sunElevationDeg - BLUE_SKY_START_ELEVATION_DEG) /
          (BLUE_SKY_FULL_ELEVATION_DEG - BLUE_SKY_START_ELEVATION_DEG),
      ) *
      (0.35 + 0.65 * overcastClearWeight);
    const sunsetWarmthRatio = Math.min(
      1.0,
      Math.max(0.0, (state.solarTint[0] - state.solarTint[2]) * 1.35),
    );
    const sunsetElevBand =
      applySmoothStep((state.sunElevationDeg + 1.8) / 4.2) *
      (1.0 - applySmoothStep((state.sunElevationDeg - 11.0) / 14.0));
    this.uSunsetSkyStrength.value = sunsetElevBand * (0.18 + 0.82 * sunsetWarmthRatio) * 0.72;
    const subHorizonRedSuppress = applySmoothStep((0.4 - state.sunElevationDeg) / 3.4);
    const deepNightBrunetonFade = applySmoothStep((-state.sunElevationDeg - 4.5) / 6.5);
    const twilightDomeStrength =
      applySmoothStep((state.sunElevationDeg + 9.8) / 7.8) *
      (1.0 - applySmoothStep((state.sunElevationDeg + 1.0) / 2.2));
    const twilightHorizonWarmth =
      applySmoothStep((state.sunElevationDeg + 7.5) / 5.5) *
      (1.0 - applySmoothStep((state.sunElevationDeg + 0.2) / 1.8));
    this.uTwilightSkyParams.value.set(
      subHorizonRedSuppress,
      deepNightBrunetonFade,
      twilightDomeStrength,
      twilightHorizonWarmth,
    );
    this.uSunDirectionWorld.value.copy(sunDir).normalize();
    const lowSunWarmth = applySmoothStep(
      (SOLAR_HALO.lowSunStartDeg - state.sunElevationDeg) / SOLAR_HALO.lowSunSpanDeg,
    );
    const sunsetHaloGlareDamp = 1.0 - sunsetElevBand * 0.28;
    const solarHaloStrength =
      state.sunHorizonVisibility *
      Math.min(1.0, Math.max(0.0, state.illuminanceMultiplier)) *
      (SOLAR_HALO.baseStrength + SOLAR_HALO.goldenBonus * lowSunWarmth) *
      sunsetHaloGlareDamp;
    const haloTintR = state.solarTint[0] * (1.0 + lowSunWarmth * 0.08);
    const haloTintG = state.solarTint[1] * (0.95 - lowSunWarmth * 0.08);
    const haloTintB = state.solarTint[2] * (0.85 - lowSunWarmth * 0.25);
    this.uSolarHaloTintStrength.value.set(haloTintR, haloTintG, haloTintB, solarHaloStrength);

    this.uMoonDirectionWorld.value.copy(moonDir).normalize();
    const nightWeight = Math.max(0.0, 1.0 - state.sunHorizonVisibility * 0.88);
    const lunarHaloStrength =
      state.moonHorizonVisibility * state.moonPhase * nightWeight * LUNAR_HALO.baseStrength;
    this.uLunarHaloTintStrength.value.set(
      state.moonTint[0],
      state.moonTint[1],
      state.moonTint[2],
      lunarHaloStrength,
    );
    (this.atmosphereContext.sunDirectionECEF.value as Vector3)
      .set(sunDir.x, -sunDir.z, sunDir.y)
      .normalize();
    (this.atmosphereContext.moonDirectionECEF.value as Vector3)
      .set(moonDir.x, -moonDir.z, moonDir.y)
      .normalize();

    const positionLight = (light: DirectionalLight, dir: Vector3) => {
      light.position.copy(dir).multiplyScalar(CELESTIAL_LIGHT_DISTANCE_M).add(this.camera.position);
      light.target.position.copy(this.camera.position);
      light.target.updateMatrixWorld();
    };
    const rawSunIntensity = Math.max(
      0,
      (state.finalIlluminanceLux / 25_000) * this.skyProfile.sunDiskIntensity,
    );
    const rawMoonIntensity = Math.max(0, state.finalMoonIlluminanceLux * 1.2);
    this.cachedSunRadianceRgb[0] = state.solarTint[0] * rawSunIntensity;
    this.cachedSunRadianceRgb[1] = state.solarTint[1] * rawSunIntensity;
    this.cachedSunRadianceRgb[2] = state.solarTint[2] * rawSunIntensity;
    this.cachedMoonRadianceRgb[0] = state.moonTint[0] * rawMoonIntensity;
    this.cachedMoonRadianceRgb[1] = state.moonTint[1] * rawMoonIntensity;
    this.cachedMoonRadianceRgb[2] = state.moonTint[2] * rawMoonIntensity;

    const useLunarShadowKey =
      rawSunIntensity <= CSM_SUN_ACTIVE_INTENSITY_MIN &&
      state.moonHorizonVisibility > 0.01 &&
      state.moonPhase > 0.01;

    if (useLunarShadowKey) {
      const lunarKeyIntensity = Math.max(
        0,
        state.finalMoonIlluminanceLux * LUNAR_KEY_SHADOW_INTENSITY_SCALE,
      );
      positionLight(this.sunLight, moonDir);
      this.sunLight.intensity = lunarKeyIntensity;
      this.sunLight.color.setRGB(...state.moonTint);
      this.uSunBaseColor.value.set(
        this.sunLight.color.r * lunarKeyIntensity,
        this.sunLight.color.g * lunarKeyIntensity,
        this.sunLight.color.b * lunarKeyIntensity,
      );

      const galacticBasis = computeGalacticBasis(state.normalizedTime, this.starlightRimBasis);
      positionLight(this.moonLight, galacticBasis.rowX);
      this.moonLight.intensity = STARLIGHT_RIM_FILL_INTENSITY * nightWeight;
      this.moonLight.color.setRGB(0.24, 0.56, 1.0);

      this.activeShadowKeyDirection.copy(moonDir).normalize();
      this.activeShadowKeyVisibility = state.moonHorizonVisibility * state.moonPhase;
      this.activeShadowKeyIsLunar = true;
    } else {
      positionLight(this.sunLight, sunDir);
      this.sunLight.intensity = rawSunIntensity;
      this.sunLight.color.setRGB(...state.solarTint);
      this.uSunBaseColor.value.set(
        this.sunLight.color.r * rawSunIntensity,
        this.sunLight.color.g * rawSunIntensity,
        this.sunLight.color.b * rawSunIntensity,
      );

      positionLight(this.moonLight, moonDir);
      this.moonLight.intensity = rawMoonIntensity;
      this.moonLight.color.setRGB(...state.moonTint);

      this.activeShadowKeyDirection.copy(sunDir).normalize();
      this.activeShadowKeyVisibility = state.sunHorizonVisibility;
      this.activeShadowKeyIsLunar = false;
    }

    const ambientMult = this.quality.ibl.enabled ? DYNAMIC_IBL_AMBIENT_FALLBACK_MULTIPLIER : 1.0;
    const skyColor = new Color(...state.ambientFallbackColor);
    const nightAmbientGlow = applySmoothStep((-state.sunElevationDeg - 2.0) / 14.0);
    const nightSkyAmbient = new Color(0.09, 0.21, 0.54);
    const nightGroundAmbient = new Color(0.018, 0.038, 0.09);
    const twilightSkyAmbient = new Color(0.24, 0.38, 0.68);
    const twilightGroundAmbient = new Color(0.06, 0.08, 0.14);
    this.ambientLight.color
      .copy(skyColor)
      .lerp(nightSkyAmbient, nightAmbientGlow)
      .lerp(twilightSkyAmbient, twilightDomeStrength * 0.65);
    this.ambientLight.groundColor
      .copy(skyColor)
      .multiplyScalar(0.38)
      .lerp(nightGroundAmbient, nightAmbientGlow)
      .lerp(twilightGroundAmbient, twilightDomeStrength * 0.65);
    this.ambientLight.intensity =
      (state.ambientFallbackBrightness / 60) * ambientMult * (1.0 - nightAmbientGlow * 0.68) +
      twilightDomeStrength * 0.14;

    if (this.quality.ibl.enabled) this.scene.environmentIntensity = state.iblIntensity;
    this.moonDisk.update(this.camera.position, state);
    this.milkyWaySky.update(this.renderer, state, elapsedSeconds);
  }
}
