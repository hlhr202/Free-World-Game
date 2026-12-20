import {
  AerialPerspectiveNode,
  AtmosphereContext,
  AtmosphereParameters,
  SkyEnvironmentNode,
  aerialPerspective,
  skyBackground,
  type SkyNode,
} from '@takram/three-atmosphere/webgpu';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import * as tsl from 'three/tsl';
import {
  Color,
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  Matrix4,
  PCFShadowMap,
  Vector3,
  type Camera,
  type DirectionalLightShadow,
  type Node,
  type Scene,
  type ShadowBaseNode,
  type WebGPURenderer,
} from 'three/webgpu';
import { DEFAULT_ENVIRONMENT_CATALOG } from '../../data/environment';
import type { EnvironmentCatalog, SkyProfile, TimeOfDayProfile } from '../../schemas/environment';
import type { ResolvedQualityPolicy } from '../quality';
import { cascadeShadowLayerMask } from '../shadow-layers';
import {
  SunCloudColorNode,
  createVogelDiskPcssFilterNode,
  type CloudShadowNodeFn,
} from './atmosphere-shadow-nodes';
import {
  TerrainHorizonOcclusionCache,
  type HorizonOcclusionResult,
  type TerrainHeightfieldAuthority,
} from './horizon-occlusion';
import { PrimaryMoonDisk } from './moon-disk';
import {
  TimeOfDayController,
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

class WorldLockedCsmShadowNode extends CSMShadowNode {
  override updateFrustums(): void {
    super.updateFrustums();
    // Cascade i sees layer 0 + its own per-cascade shadow-proxy layer (see shadow-layers.ts)
    this.lights.forEach((l, i) => {
      if (l.shadow) l.shadow.camera.layers.mask = cascadeShadowLayerMask(i);
    });
    if (!this.fade || !this.camera) return;
    const last = this.frustums.length - 1;
    for (let i = 0; i < last; i++) {
      const shadowCam = this.lights[i]?.shadow?.camera;
      const frustum = this.frustums[i];
      if (!shadowCam || !frustum) continue;
      const p1 = frustum.vertices.far[0];
      const pFar2 = frustum.vertices.far[2];
      const pNear2 = frustum.vertices.near[2];
      if (!p1 || !pFar2 || !pNear2) continue;
      const baseWidth = Math.max(p1.distanceTo(pFar2), p1.distanceTo(pNear2));
      const half = (baseWidth * (1 + 0.28 * (this.breaks[i] ?? 1))) / 2;
      Object.assign(shadowCam, { left: -half, right: half, top: half, bottom: -half });
      shadowCam.updateProjectionMatrix();
    }
  }
}

export interface CloudLightingSummary {
  environmentFillMultiplier: number;
  ambientCompensation?: number;
}
export interface AerialPerspectiveOptions {
  lighting?: boolean;
  transmittance?: boolean;
  inscattering?: boolean;
  moonScattering?: boolean;
  includeSky?: boolean;
}
export interface AtmosphereSystemOptions {
  renderer: WebGPURenderer;
  scene: Scene;
  camera: Camera;
  quality: ResolvedQualityPolicy;
  catalog?: EnvironmentCatalog;
  initialTime?: number;
  shadowDistanceM?: number;
}
export type { CloudShadowNodeFn };
type WebGPUDirectionalLight = DirectionalLight & { colorNode?: Node | null };
type WebGPUDirectionalShadow = DirectionalLightShadow & {
  shadowNode?: ShadowBaseNode | null;
  filterNode?: Node | null;
};
interface CsmLightShadowHolder {
  shadow?: WebGPUDirectionalShadow;
}

export function quantizeShadowDistanceM(
  requiredDistanceM: number,
  prevAppliedM: number | null = null,
): number {
  const safe = Number.isFinite(requiredDistanceM) ? Math.max(1, requiredDistanceM) : 64;
  const req = safe * (1 + SHADOW_DISTANCE_MARGIN);
  const q = Math.ceil(req / SHADOW_QUANTIZATION_BUCKET_M) * SHADOW_QUANTIZATION_BUCKET_M;
  if (prevAppliedM !== null && Number.isFinite(prevAppliedM)) {
    const low = Math.max(1, prevAppliedM - SHADOW_QUANTIZATION_BUCKET_M * 1.25);
    if (req <= prevAppliedM && req > low) return prevAppliedM;
  }
  return Math.max(SHADOW_QUANTIZATION_BUCKET_M, q);
}

/** Local Y-up `(x, y_up, z)` -> ECEF `(x, -z, y_up + bottomRadius)` (`det = +1`). */
export const buildMatrixWorldToECEF = (bottomRadiusM: number, out = new Matrix4()): Matrix4 =>
  out.set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, bottomRadiusM, 0, 0, 0, 1);

export class AtmosphereSystem {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly camera: Camera;
  readonly parameters = new AtmosphereParameters();
  readonly atmosphereContext: AtmosphereContext;
  readonly timeOfDay: TimeOfDayController;
  readonly sunLight = new DirectionalLight(0xffffff, 3.0);
  readonly moonLight = new DirectionalLight(0xb8d4ff, 0.0);
  readonly ambientLight = new HemisphereLight(0x6d8bc0, 0x2f3b28, 0.4);
  readonly moonDisk = new PrimaryMoonDisk();

  private quality: ResolvedQualityPolicy;
  private skyProfile: SkyProfile;
  private readonly uSunBaseColor = tsl.uniform(new Color(1, 1, 1));
  private readonly sunCloudColorNode = new SunCloudColorNode(
    this.uSunBaseColor as unknown as Node<'vec3'>,
  );
  private skyBackgroundNode: SkyNode | null = null;
  private skyBackgroundAssignedNode: Node<'vec3'> | null = null;
  private csmShadowNode: CSMShadowNode | null = null;
  private pcssFilterNode: Node | null = null;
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
    this.skyProfile = (bundle ? catalog.sky[bundle.skyProfile] : undefined) ?? catalog.sky.default!;
    this.timeOfDay = new TimeOfDayController(
      (bundle ? catalog.timeOfDay[bundle.timeOfDayProfile] : undefined) ?? catalog.timeOfDay.day!,
    );
    if (options.initialTime !== undefined) this.timeOfDay.scrub(options.initialTime);

    applySkyProfileToAtmosphereParameters(this.skyProfile, this.parameters);
    this.atmosphereContext = new AtmosphereContext(this.parameters);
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
    (this.sunLight as WebGPUDirectionalLight).colorNode = this.sunCloudColorNode as unknown as Node;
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
    const bgSun = (skyBg as unknown as { sunNode?: { intensity?: { value: number } } }).sunNode;
    if (bgSun?.intensity) bgSun.intensity.value = 0.24;
    this.skyBackgroundNode = skyBg;
    this.skyBackgroundAssignedNode = (
      skyBg as unknown as { context: (c: Record<string, unknown>) => Node<'vec3'> }
    ).context({ getUV: null });
    this.scene.backgroundNode = this.skyBackgroundAssignedNode;

    this.rebuildCsmShadowNode();
    this.rebuildSkyEnvironmentIbl();
    this.lastCelestialState = this.timeOfDay.deriveCelestialState();
    this.syncToScene(this.lastCelestialState);
  }

  getHorizonOcclusion = (): HorizonOcclusionResult => this.lastHorizonOcclusion;
  getCelestialState = (): CelestialLightingState => this.lastCelestialState;
  getAppliedShadowDistanceM = (): number => this.appliedShadowDistanceM;
  /** Per-cascade shadow cameras (valid matrices after the first rendered frame); empty before CSM init. */
  getCascadeShadowCameras = (): readonly Camera[] =>
    ((this.csmShadowNode?.lights ?? []) as unknown as CsmLightShadowHolder[])
      .map((l) => l.shadow?.camera)
      .filter((c): c is DirectionalLightShadow['camera'] => Boolean(c));
  setTimeOfDayProfile = (p: TimeOfDayProfile, immediate = false): void =>
    this.timeOfDay.setProfile(p, immediate);
  setNormalizedTime = (t: number): void => this.timeOfDay.scrub(t);
  transitionToAnchor = (name: string, dur?: number): boolean =>
    this.timeOfDay.transitionToAnchor(name, dur);
  setCloudLightingSummary = (s: CloudLightingSummary | null): void => {
    this.cloudSummary = s;
  };
  setLookOverride = (o?: Partial<EnvironmentLookOverride>): void => {
    this.lookOverride = o;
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
      const mat = (obj as { material?: unknown }).material;
      for (const m of Array.isArray(mat) ? mat : [mat]) {
        if (m && typeof m === 'object' && 'needsUpdate' in m) m.needsUpdate = true;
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
    const baseOpts = {
      cloudFillMultiplier: this.cloudSummary?.environmentFillMultiplier ?? 1,
      ambientCompensation: this.cloudSummary?.ambientCompensation ?? 0,
      lookOverride: this.lookOverride,
    };
    const state = this.timeOfDay.deriveCelestialState(baseOpts);
    // Evaluate camera-local terrain horizon visibility for diagnostics only; never extinguish global sunlight when entering a hill's shadow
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
    const node = aerialPerspective(
      colorNode as ConstructorParameters<typeof AerialPerspectiveNode>[0],
      depthNode as ConstructorParameters<typeof AerialPerspectiveNode>[1],
      (normalNode ?? null) as ConstructorParameters<typeof AerialPerspectiveNode>[2],
    );
    node.lighting = options.lighting ?? false;
    node.transmittance = options.transmittance ?? true;
    node.inscattering = options.inscattering ?? true;
    // Moon in-scattering doubles the full-res AP LUT work; gated per tier (a tier switch already rebuilds the post graph)
    node.moonScattering = options.moonScattering ?? this.quality.post.aerialMoonScattering;
    if (options.includeSky === false) {
      node.skyNode?.dispose();
      // Pass a fresh passthrough vec3 node (not null!) so TSL If(..., () => x.rgb.assign(skyNode)) never emits an empty StackNode that crashes getConstNode(null)
      node.skyNode = tsl.vec3(colorNode.rgb);
    } else if (node.skyNode) {
      Object.assign(node.skyNode as SkyNode, {
        showSun: true,
        showMoon: false,
        showStars: false,
        moonScattering: node.moonScattering,
      });
      const apSun = (node.skyNode as unknown as { sunNode?: { intensity?: { value: number } } })
        .sunNode;
      if (apSun?.intensity) apSun.intensity.value = 0.24;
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

  private rebuildCsmShadowNode(): void {
    const prev = this.csmShadowNode;
    this.pcssInstalledForCascades = false;
    this.appliedShadowDistanceM = quantizeShadowDistanceM(this.quality.shadows.maxDistanceM, null);
    this.sunLight.shadow.mapSize.set(this.quality.shadows.mapSize, this.quality.shadows.mapSize);
    this.sunLight.shadow.radius = this.quality.shadows.pcss ? 2.5 : 1.0;
    this.sunLight.shadow.camera.near = SHADOW_CAMERA_NEAR_M;
    this.sunLight.shadow.camera.far = SHADOW_CAMERA_FAR_M;

    const csm = new WorldLockedCsmShadowNode(this.sunLight, {
      cascades: this.quality.shadows.cascades,
      maxFar: this.appliedShadowDistanceM,
      mode: 'practical',
      lightMargin: SHADOW_LIGHT_MARGIN_M,
    });
    csm.fade = this.quality.shadows.cascades >= 3;
    (this.sunLight.shadow as WebGPUDirectionalShadow).shadowNode = csm;
    this.csmShadowNode = csm;
    if (prev) this.retireCsmShadowNode(prev);
    if (this.quality.shadows.pcss && !this.pcssFilterNode) {
      this.pcssFilterNode = createVogelDiskPcssFilterNode();
    }
  }

  // AnalyticLightNode caches the shadow node from first compile, so swapping `shadow.shadowNode` alone
  // leaves materials on the old CSM. The light 'dispose' event drops that cache; recompile picks up the new one.
  private retireCsmShadowNode(prev: CSMShadowNode): void {
    (this.sunLight as unknown as { dispatchEvent: (e: { type: string }) => void }).dispatchEvent({
      type: 'dispose',
    });
    prev.dispose();
    const old = (prev as unknown as { _shadowNodes?: Array<{ dispose(): void }> })._shadowNodes;
    for (const n of old ?? []) n.dispose();
    this.invalidateSceneMaterials();
  }

  private ensureCascadePcssInstalled(): void {
    if (!this.quality.shadows.pcss || this.pcssInstalledForCascades || !this.csmShadowNode) return;
    const lights = this.csmShadowNode.lights as unknown as CsmLightShadowHolder[];
    if (lights.length === 0 || !this.pcssFilterNode) return;
    for (const cascadeLight of lights) {
      if (cascadeLight.shadow) cascadeLight.shadow.filterNode = this.pcssFilterNode;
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
    skyEnv.distanceThreshold = 1000;
    // 2.5 deg threshold avoids 60Hz 256^2x6 cubemap rebakes while scrubbing the ToD slider
    skyEnv.angularThreshold = MathUtils.degToRad(2.5);
    skyEnv.skyNode.moonScattering = true;
    this.skyEnvNode = skyEnv;
    this.scene.environmentNode = skyEnv as unknown as Node<'vec3'>;
  }

  private syncToScene(state: CelestialLightingState): void {
    const { sunDirection: sunDir, moonDirection: moonDir } = state;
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
    // Keep sunLight.castShadow invariant (true) across day/night so LightsNode never recompiles all PBR shaders at sunset/sunrise
    this.uSunBaseColor.value.copy(this.sunLight.color).multiplyScalar(this.sunLight.intensity);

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
