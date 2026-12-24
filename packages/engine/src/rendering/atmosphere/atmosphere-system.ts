import {
  type AerialPerspectiveNode,
  AtmosphereContext,
  AtmosphereParameters,
  SkyEnvironmentNode,
  SkyNode,
  aerialPerspective,
  skyBackground,
} from '@takram/three-atmosphere/webgpu';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import * as tsl from 'three/tsl';
import {
  Box3,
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
  type ShadowBaseNode,
  type WebGPURenderer,
} from 'three/webgpu';
import { CSMFrustum } from 'three/addons/csm/CSMFrustum.js';
import { DEFAULT_ENVIRONMENT_CATALOG } from '@free-world/shared';
import type { EnvironmentCatalog, SkyProfile, TimeOfDayProfile } from '@free-world/shared';
import type { ResolvedQualityPolicy } from '../quality';
import { RENDER_STAGES, registerRenderStageOwner } from '../render-stage-profiler';
import { cascadeShadowLayerMask } from '../shadow-layers';
import {
  SunCloudColorNode,
  createVogelDiskPcssFilterNode,
  type CloudShadowNodeFn,
  type ShadowFilterFnNode,
} from './atmosphere-shadow-nodes';
import {
  TerrainHorizonOcclusionCache,
  type HorizonOcclusionResult,
  type TerrainHeightfieldAuthority,
} from './horizon-occlusion';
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
const SHADOW_CAMERA_NEAR_M = 0.5;
const SHADOW_CAMERA_FAR_M = 3200;
const SHADOW_LIGHT_MARGIN_M = 2000;
const SHADOW_DEPTH_BIAS = -0.00014;
const SHADOW_NORMAL_BIAS = 0.16;
const DYNAMIC_IBL_AMBIENT_FALLBACK_MULTIPLIER = 0.15;
const CELESTIAL_LIGHT_DISTANCE_M = 24.0;
const SKY_SUN_DISK_INTENSITY = 0.24;
const BLUE_SKY_START_ELEVATION_DEG = 17;
const BLUE_SKY_FULL_ELEVATION_DEG = 42;
const SOLAR_HALO_INNER_EXPONENT = 720.0;
const SOLAR_HALO_INNER_WEIGHT = 0.92;
const SOLAR_HALO_MID_EXPONENT = 74.0;
const SOLAR_HALO_MID_WEIGHT = 0.21;
const SOLAR_HALO_OUTER_EXPONENT = 13.0;
const SOLAR_HALO_OUTER_WEIGHT = 0.048;
const SOLAR_HALO_LOW_SUN_START_DEG = 26.0;
const SOLAR_HALO_LOW_SUN_SPAN_DEG = 20.0;
const SOLAR_HALO_BASE_STRENGTH = 0.78;
const SOLAR_HALO_GOLDEN_BONUS = 0.36;
const LUNAR_HALO_INNER_EXPONENT = 560.0;
const LUNAR_HALO_INNER_WEIGHT = 0.13;
const LUNAR_HALO_OUTER_EXPONENT = 48.0;
const LUNAR_HALO_OUTER_WEIGHT = 0.024;
const LUNAR_HALO_BASE_STRENGTH = 0.48;
const SKY_ENV_REBAKE_DISTANCE_THRESHOLD_M = 1_000_000;
const SKY_ENV_REBAKE_ANGULAR_THRESHOLD_DEG = 3.0;
const CSM_SUN_ACTIVE_INTENSITY_MIN = 0.0001;
const CSM_SUN_ROTATION_COS_THRESHOLD = 0.999995;
const CSM_FAR_CASCADE_REFRESH_INTERVAL_FRAMES = [1, 1, 4, 8] as const;
const CSM_FAR_CASCADE_REFRESH_PHASE_OFFSET = [0, 0, 0, 2] as const;
const CSM_FAR_CASCADE_MOVE_TEXEL_THRESHOLD = 6.0;
const CSM_FAR_CASCADE_TURN_COS_THRESHOLD = 0.999;

const scratchCsmLightDir = new Vector3();
const scratchCsmLightOrient = new Matrix4();
const scratchCsmLightOrientInv = new Matrix4();
const scratchCsmCamToLight = new Matrix4();
const scratchCsmFrustum = new CSMFrustum();
const scratchCsmBounds = new Box3();
const scratchCsmCenter = new Vector3();
const scratchCsmCamForward = new Vector3();
const scratchCsmUp = new Vector3(0, 1, 0);

interface CascadeCacheEntry {
  dirty: boolean;
  lastUpdatedFrame: number;
  readonly lastCameraPosition: Vector3;
  readonly lastCameraForward: Vector3;
  readonly lastSunDirection: Vector3;
}

function stabilizeSkyNodeCacheKey(skyNode: SkyNode): void {
  const cacheableSkyNode = skyNode as SkyNode & {
    getCacheKey: () => number;
    readonly id: number;
  };
  cacheableSkyNode.getCacheKey = () =>
    (Math.imul(cacheableSkyNode.id, 31) ^ skyNode.customCacheKey()) >>> 0;
}

class WorldLockedCsmShadowNode extends CSMShadowNode {
  pcssFilterNode: ShadowFilterFnNode | null = null;
  private readonly cascadeCache: CascadeCacheEntry[] = [];
  private updateFrameCounter = 0;

  private ensureCascadeCacheEntries(): void {
    while (this.cascadeCache.length < this.lights.length) {
      this.cascadeCache.push({
        dirty: true,
        lastUpdatedFrame: -1000,
        lastCameraPosition: new Vector3(),
        lastCameraForward: new Vector3(0, 0, -1),
        lastSunDirection: new Vector3(0, -1, 0),
      });
    }
  }

  invalidateCachedCascades(): void {
    for (const entry of this.cascadeCache) {
      entry.dirty = true;
    }
  }

  override updateFrustums(): void {
    super.updateFrustums();
    this.ensureCascadeCacheEntries();
    this.invalidateCachedCascades();
    const depthSpanM = Math.max(100, SHADOW_CAMERA_FAR_M - SHADOW_CAMERA_NEAR_M);
    this.lights.forEach((light, cascadeIndex) => {
      if (light.shadow) {
        light.shadow.camera.layers.mask = cascadeShadowLayerMask(cascadeIndex);
        light.shadow.autoUpdate = false;
        light.shadow.needsUpdate = true;
        if (this.pcssFilterNode) {
          (light.shadow as WebGPUDirectionalShadow).filterNode = this.pcssFilterNode;
        }
      }
    });
    if (!this.camera) return;
    const lastCascadeIndex = this.frustums.length - 1;
    for (let i = 0; i <= lastCascadeIndex; i++) {
      const cascadeLight = this.lights[i];
      const shadowCam = cascadeLight?.shadow?.camera;
      const frustum = this.frustums[i];
      if (!cascadeLight?.shadow || !shadowCam || !frustum) continue;
      const mapResolutionPx = Math.max(512, cascadeLight.shadow.mapSize.x || 2048);
      const farCorner0 = frustum.vertices.far[0];
      const farCorner2 = frustum.vertices.far[2];
      const nearCorner0 = frustum.vertices.near[0];
      const nearCorner2 = frustum.vertices.near[2];
      const superExtent = Math.max(
        Math.abs(shadowCam.left),
        Math.abs(shadowCam.right),
        Math.abs(shadowCam.top),
        Math.abs(shadowCam.bottom),
      );
      let halfExtent = superExtent;
      if (this.fade && i < lastCascadeIndex && farCorner0 && farCorner2 && nearCorner2) {
        const spaceDiagonal = nearCorner0 ? nearCorner0.distanceTo(farCorner2) : 0;
        const baseWidth = Math.max(
          farCorner0.distanceTo(farCorner2),
          farCorner0.distanceTo(nearCorner2),
          spaceDiagonal,
        );
        halfExtent = Math.max(superExtent, (baseWidth * (1 + 0.28 * (this.breaks[i] ?? 1))) / 2);
      }
      Object.assign(shadowCam, {
        left: -halfExtent,
        right: halfExtent,
        top: halfExtent,
        bottom: -halfExtent,
      });
      shadowCam.updateProjectionMatrix();

      const texelSizeM = (halfExtent * 2) / mapResolutionPx;
      cascadeLight.shadow.bias = Math.min(SHADOW_DEPTH_BIAS, -(texelSizeM * 1.45) / depthSpanM);
      cascadeLight.shadow.normalBias = Math.max(SHADOW_NORMAL_BIAS, texelSizeM * 0.85);
    }
  }

  override updateBefore(): boolean | undefined {
    const primaryLight = this.light as DirectionalLight;
    const parent = primaryLight.parent;
    const camera = this.camera;
    if (!parent || !camera) return undefined;

    this.ensureCascadeCacheEntries();
    for (let i = 0; i < this.lights.length; i++) {
      const cascadeLight = this.lights[i];
      if (cascadeLight && cascadeLight.parent === null) {
        parent.add(cascadeLight.target);
        parent.add(cascadeLight);
      }
    }

    if (!primaryLight.castShadow || primaryLight.intensity <= CSM_SUN_ACTIVE_INTENSITY_MIN) {
      for (let i = 0; i < this.lights.length; i++) {
        const cascadeShadow = this.lights[i]?.shadow;
        if (cascadeShadow) {
          cascadeShadow.autoUpdate = false;
          cascadeShadow.needsUpdate = false;
        }
      }
      return undefined;
    }

    this.updateFrameCounter += 1;
    scratchCsmLightDir.subVectors(primaryLight.target.position, primaryLight.position).normalize();
    scratchCsmLightOrient.lookAt(primaryLight.position, primaryLight.target.position, scratchCsmUp);
    scratchCsmLightOrientInv.copy(scratchCsmLightOrient).invert();
    camera.getWorldDirection(scratchCsmCamForward);

    for (let i = 0; i < this.frustums.length; i++) {
      const cascadeLight = this.lights[i];
      const cascadeFrustum = this.frustums[i];
      const cacheEntry = this.cascadeCache[i];
      if (!cascadeLight?.shadow || !cascadeFrustum || !cacheEntry) continue;

      const cascadeShadow = cascadeLight.shadow;
      const shadowCam = cascadeShadow.camera;
      const texelWidth = (shadowCam.right - shadowCam.left) / cascadeShadow.mapSize.width;
      const texelHeight = (shadowCam.top - shadowCam.bottom) / cascadeShadow.mapSize.height;

      const interval = CSM_FAR_CASCADE_REFRESH_INTERVAL_FRAMES[i] ?? 8;
      const phaseOffset = CSM_FAR_CASCADE_REFRESH_PHASE_OFFSET[i] ?? 0;
      const isNearCascade = interval <= 1;
      const sunMoved =
        cacheEntry.lastSunDirection.dot(scratchCsmLightDir) < CSM_SUN_ROTATION_COS_THRESHOLD;
      const camMoveDist = cacheEntry.lastCameraPosition.distanceTo(camera.position);
      const camMovedFar =
        camMoveDist > Math.max(texelWidth, texelHeight) * CSM_FAR_CASCADE_MOVE_TEXEL_THRESHOLD;
      const camTurned =
        cacheEntry.lastCameraForward.dot(scratchCsmCamForward) < CSM_FAR_CASCADE_TURN_COS_THRESHOLD;
      const periodicDue =
        this.updateFrameCounter - cacheEntry.lastUpdatedFrame >= interval &&
        (this.updateFrameCounter + phaseOffset) % interval === 0;

      const shouldRefresh =
        isNearCascade || cacheEntry.dirty || sunMoved || camMovedFar || camTurned || periodicDue;

      cascadeShadow.autoUpdate = false;
      if (!shouldRefresh) {
        cascadeShadow.needsUpdate = false;
        continue;
      }

      scratchCsmCamToLight.multiplyMatrices(scratchCsmLightOrientInv, camera.matrixWorld);
      cascadeFrustum.toSpace(scratchCsmCamToLight, scratchCsmFrustum);
      const nearVerts = scratchCsmFrustum.vertices.near;
      const farVerts = scratchCsmFrustum.vertices.far;
      scratchCsmBounds.makeEmpty();
      for (let j = 0; j < 4; j++) {
        const nearV = nearVerts[j];
        const farV = farVerts[j];
        if (nearV) scratchCsmBounds.expandByPoint(nearV);
        if (farV) scratchCsmBounds.expandByPoint(farV);
      }

      scratchCsmBounds.getCenter(scratchCsmCenter);
      scratchCsmCenter.z = scratchCsmBounds.max.z + this.lightMargin;
      scratchCsmCenter.x = Math.floor(scratchCsmCenter.x / texelWidth) * texelWidth;
      scratchCsmCenter.y = Math.floor(scratchCsmCenter.y / texelHeight) * texelHeight;
      scratchCsmCenter.applyMatrix4(scratchCsmLightOrient);

      cascadeLight.position.copy(scratchCsmCenter);
      cascadeLight.target.position.copy(scratchCsmCenter).add(scratchCsmLightDir);
      cascadeLight.updateMatrixWorld();
      cascadeLight.target.updateMatrixWorld();

      cascadeShadow.needsUpdate = true;
      cacheEntry.dirty = false;
      cacheEntry.lastUpdatedFrame = this.updateFrameCounter;
      cacheEntry.lastCameraPosition.copy(camera.position);
      cacheEntry.lastCameraForward.copy(scratchCsmCamForward);
      cacheEntry.lastSunDirection.copy(scratchCsmLightDir);
    }
    return undefined;
  }
}

export interface AtmosphereRendererHost {
  contextNode: WebGPURenderer['contextNode'] | null;
  shadowMap: Pick<WebGPURenderer['shadowMap'], 'enabled' | 'type'>;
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
type WebGPUDirectionalShadow = DirectionalLightShadow & {
  shadowNode?: ShadowBaseNode | null;
  filterNode?: ShadowFilterFnNode | null;
};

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

  private quality: ResolvedQualityPolicy;
  private skyProfile: SkyProfile;
  private readonly uSunBaseColor = tsl.uniform(new Vector3(1, 1, 1));
  private readonly uBlueSkyStrength = tsl.uniform(0);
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
    const blueExcess = tsl.max(sky.b.sub(sky.r), 0).mul(this.uBlueSkyStrength);
    const skyViewDirectionWorld = tsl.positionWorldDirection.normalize();
    const sunAlignmentCosine = tsl.max(
      tsl.dot(skyViewDirectionWorld, this.uSunDirectionWorld),
      tsl.float(0.0),
    );
    const solarInnerCorona = tsl
      .pow(sunAlignmentCosine, tsl.float(SOLAR_HALO_INNER_EXPONENT))
      .mul(SOLAR_HALO_INNER_WEIGHT);
    const solarMidAureole = tsl
      .pow(sunAlignmentCosine, tsl.float(SOLAR_HALO_MID_EXPONENT))
      .mul(SOLAR_HALO_MID_WEIGHT);
    const solarOuterVeil = tsl
      .pow(sunAlignmentCosine, tsl.float(SOLAR_HALO_OUTER_EXPONENT))
      .mul(SOLAR_HALO_OUTER_WEIGHT);
    const solarHaloRadiance = this.uSolarHaloTintStrength.xyz
      .mul(solarInnerCorona.add(solarMidAureole).add(solarOuterVeil))
      .mul(this.uSolarHaloTintStrength.w);
    const moonAlignmentCosine = tsl.max(
      tsl.dot(skyViewDirectionWorld, this.uMoonDirectionWorld),
      tsl.float(0.0),
    );
    const lunarInnerCorona = tsl
      .pow(moonAlignmentCosine, tsl.float(LUNAR_HALO_INNER_EXPONENT))
      .mul(LUNAR_HALO_INNER_WEIGHT);
    const lunarOuterAureole = tsl
      .pow(moonAlignmentCosine, tsl.float(LUNAR_HALO_OUTER_EXPONENT))
      .mul(LUNAR_HALO_OUTER_WEIGHT);
    const lunarHaloRadiance = this.uLunarHaloTintStrength.xyz
      .mul(lunarInnerCorona.add(lunarOuterAureole))
      .mul(this.uLunarHaloTintStrength.w);
    this.skyBackgroundAssignedNode = sky
      .add(tsl.vec3(0, 0.065, 0.48).mul(blueExcess))
      .add(solarHaloRadiance)
      .add(lunarHaloRadiance);
    this.scene.backgroundNode = this.skyBackgroundAssignedNode;

    this.rebuildCsmShadowNode();
    this.rebuildSkyEnvironmentIbl();
    this.lastCelestialState = this.timeOfDay.deriveCelestialState();
    this.syncToScene(this.lastCelestialState);
  }

  getHorizonOcclusion = (): HorizonOcclusionResult => this.lastHorizonOcclusion;
  getCelestialState = (): CelestialLightingState => this.lastCelestialState;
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

  update(dt: number, _elapsed = 0): CelestialLightingState {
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
    this.syncToScene(state);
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

  private syncToScene(state: CelestialLightingState): void {
    const { sunDirection: sunDir, moonDirection: moonDir } = state;
    this.uBlueSkyStrength.value = applySmoothStep(
      (state.sunElevationDeg - BLUE_SKY_START_ELEVATION_DEG) /
        (BLUE_SKY_FULL_ELEVATION_DEG - BLUE_SKY_START_ELEVATION_DEG),
    );
    this.uSunDirectionWorld.value.copy(sunDir).normalize();
    const lowSunWarmth = applySmoothStep(
      (SOLAR_HALO_LOW_SUN_START_DEG - state.sunElevationDeg) / SOLAR_HALO_LOW_SUN_SPAN_DEG,
    );
    const solarHaloStrength =
      state.sunHorizonVisibility *
      Math.min(1.0, Math.max(0.0, state.illuminanceMultiplier)) *
      (SOLAR_HALO_BASE_STRENGTH + SOLAR_HALO_GOLDEN_BONUS * lowSunWarmth);
    const haloTintR = state.solarTint[0] * (1.0 + lowSunWarmth * 0.08);
    const haloTintG = state.solarTint[1] * (0.95 - lowSunWarmth * 0.08);
    const haloTintB = state.solarTint[2] * (0.85 - lowSunWarmth * 0.25);
    this.uSolarHaloTintStrength.value.set(haloTintR, haloTintG, haloTintB, solarHaloStrength);

    this.uMoonDirectionWorld.value.copy(moonDir).normalize();
    const nightWeight = Math.max(0.0, 1.0 - state.sunHorizonVisibility * 0.88);
    const lunarHaloStrength =
      state.moonHorizonVisibility * state.moonPhase * nightWeight * LUNAR_HALO_BASE_STRENGTH;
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
    positionLight(this.sunLight, sunDir);
    this.sunLight.intensity = Math.max(
      0,
      (state.finalIlluminanceLux / 25_000) * this.skyProfile.sunDiskIntensity,
    );
    this.sunLight.color.setRGB(...state.solarTint);
    const sunIntensity = this.sunLight.intensity;
    this.uSunBaseColor.value.set(
      this.sunLight.color.r * sunIntensity,
      this.sunLight.color.g * sunIntensity,
      this.sunLight.color.b * sunIntensity,
    );

    positionLight(this.moonLight, moonDir);
    this.moonLight.intensity = Math.max(0, state.finalMoonIlluminanceLux * 1.2);
    this.moonLight.color.setRGB(...state.moonTint);

    const ambientMult = this.quality.ibl.enabled ? DYNAMIC_IBL_AMBIENT_FALLBACK_MULTIPLIER : 1.0;
    const skyColor = new Color(...state.ambientFallbackColor);
    this.ambientLight.color.copy(skyColor);
    this.ambientLight.groundColor.copy(skyColor).multiplyScalar(0.38);
    this.ambientLight.intensity = (state.ambientFallbackBrightness / 60) * ambientMult;

    if (this.quality.ibl.enabled) this.scene.environmentIntensity = state.iblIntensity;
    this.moonDisk.update(this.camera.position, state);
  }
}
