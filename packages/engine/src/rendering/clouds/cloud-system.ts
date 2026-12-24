import {
  Fn,
  If,
  clamp,
  float,
  floor,
  getViewPosition,
  int,
  isBackgroundDepth,
  ivec2,
  length,
  max,
  screenUV,
  select,
  smoothstep,
  textureLoad,
  vec2,
  vec4,
} from 'three/tsl';
import {
  Node,
  NodeUpdateType,
  Vector3,
  type Camera,
  type NodeBuilder,
  type NodeFrame,
  type WebGPURenderer,
} from 'three/webgpu';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import { DEFAULT_ENVIRONMENT_CATALOG } from '@free-world/shared';
import type { CloudProceduralNoise, CloudProfile, EnvironmentCatalog } from '@free-world/shared';
import type { AtmosphereSystem } from '../atmosphere/atmosphere-system';
import type { ResolvedQualityPolicy } from '../quality';
import { computeExposureFromEv100 } from '../render-pipeline';
import { CloudRaymarcher } from './cloud-raymarch';
import { CloudShadowCompute } from './cloud-shadow-compute';
import {
  CLOUD_FADE_START_M,
  CLOUD_MAX_DISTANCE_M,
  CLOUD_PLANET_RADIUS_M,
  CloudTextures,
  unwrapCloudSampleableTextureNode,
  type CloudNoiseBuildState,
  type CloudRaymarchUniforms,
  type CloudTextureSet,
} from './cloud-textures';
import {
  cloudBlueNoiseFrameOffset,
  CloudLightingSummaryTracker,
  cloudSampleCoordinates,
  cloudTemporalJitter,
  cloudTemporalJitterIndex,
  CloudWeatherController,
  type CloudLightingSummarySnapshot,
  type CloudWeatherState,
} from './cloud-weather';

export type { CloudNoiseBuildState };

export interface CloudSystemOptions {
  catalog?: EnvironmentCatalog | undefined;
  initialProfileName?: string | undefined;
}

const DEFAULT_SUN_DIRECTION = new Vector3(0.534, 0.802, 0.267).normalize();
const DEFAULT_SUN_COLOR: readonly [number, number, number] = [1.0, 1.0, 1.0];
const DEFAULT_SUN_ILLUMINANCE_LUX = 80_000;
const DEFAULT_SUN_ELEVATION_DEG = 53.3;
const DEFAULT_MOON_DIRECTION = new Vector3(0.0, Math.SQRT1_2, -Math.SQRT1_2).normalize();
const DEFAULT_MOON_COLOR: readonly [number, number, number] = [0.48, 0.74, 1.0];
const CLOUD_SPARSE_2X2_PHASE_ORDER = [0, 3, 1, 2] as const;
const CLOUD_TRANSITION_TEMPORAL_BLEND_WEIGHT = 0.32;

class CloudCompositeNode extends Node {
  constructor(
    private readonly raymarcher: CloudRaymarcher,
    private readonly colorNode: Node<'vec4'>,
    private readonly depthNode: TextureNode | Node<'float'>,
  ) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    if (frame.renderer) {
      this.raymarcher.executePasses(frame.renderer as WebGPURenderer);
    }
    return undefined;
  }

  override setup(builder: NodeBuilder): Node {
    this.depthNode.build(builder);
    const sharedCtx = (
      builder as NodeBuilder & { getSharedContext: () => Record<string, unknown> }
    ).getSharedContext();
    this.raymarcher.bindSceneInputs(this.depthNode, sharedCtx);

    const resolvedColorTex = this.raymarcher.outputColorTexNode;
    const resolvedMetaTex = this.raymarcher.outputMetaTexNode;
    const depthTex = unwrapCloudSampleableTextureNode(this.depthNode);
    const u = this.raymarcher.uniforms;
    const compositeFn = Fn(([sceneCol]: [Node<'vec4'>]): Node<'vec4'> => {
      const sUv = screenUV;
      const cloud = resolvedColorTex.sample(sUv);
      const outCol = sceneCol.toVar();
      If(cloud.a.greaterThan(0.0005).and(u.colorTintActive.w.greaterThan(0.5)), () => {
        const sDepth = depthTex.sample(sUv).r;
        const maxCloudPix = max(u.targetSize.xy.sub(1.0), vec2(0.0));
        const cloudPix = ivec2(clamp(floor(sUv.mul(u.targetSize.xy)), vec2(0.0), maxCloudPix));
        const cloudDepthM = textureLoad(resolvedMetaTex, cloudPix, int(0)).r.mul(1000.0);
        const isSky = isBackgroundDepth(sDepth);
        const viewPos = getViewPosition(sUv, sDepth, u.viewFromClip);
        const sceneDistM = select(isSky, float(1e12), length(viewPos));
        const sep = max(sceneDistM.mul(0.004), 1.5);
        const visFactor = select(
          isSky,
          float(1.0),
          smoothstep(float(0.0), sep, sceneDistM.sub(cloudDepthM)),
        );
        If(visFactor.greaterThan(0.001), () => {
          const effA = cloud.a.mul(visFactor);
          const effRgb = cloud.rgb.mul(visFactor);
          const blended = sceneCol.rgb.mul(float(1.0).sub(effA)).add(effRgb);
          outCol.assign(vec4(blended, sceneCol.a));
        });
      });
      return outCol;
    });
    return compositeFn(this.colorNode);
  }
}

function syncCloudRaymarchUniforms(
  u: CloudRaymarchUniforms,
  opts: {
    camera: Camera;
    sunDirection: Vector3;
    sunElevationDeg: number;
    sunColor: readonly [number, number, number];
    sunIlluminanceLux: number;
    moonDirection: Vector3;
    moonColor: readonly [number, number, number];
    moonIlluminanceLux: number;
    exposureScale: number;
    weather: CloudWeatherState;
    progress: number;
    quality: ResolvedQualityPolicy;
    dt: number;
    elapsed: number;
    planetRadiusM: number;
    frameCounter: number;
    historyValid: boolean;
    recoveryFrames: number;
    renderScale: number;
    sparseUpdateEligible: boolean;
    lightingTransitioning: boolean;
  },
): void {
  const cp = opts.quality.clouds;
  const enabled =
    cp.enabled && (opts.weather.source.coverage > 0.001 || opts.weather.target.coverage > 0.001);
  const t = Math.min(1, Math.max(0, opts.progress));
  const lerp = (a: number, b: number) => a + (b - a) * t;
  const s = opts.weather.source;
  const d = opts.weather.target;

  u.planetOriginRadius.value.set(0, -opts.planetRadiusM, 0, opts.planetRadiusM);
  u.layerBoundsPolicy.value.set(
    lerp(s.baseHeightM, d.baseHeightM),
    lerp(s.topHeightM, d.topHeightM),
    CLOUD_MAX_DISTANCE_M,
    CLOUD_FADE_START_M,
  );
  u.coverageDensityTypeShadow.value.set(
    lerp(s.coverage, d.coverage),
    lerp(s.density, d.density),
    lerp(s.cloudTypeMix, d.cloudTypeMix),
    lerp(s.selfShadowStrength, d.selfShadowStrength),
  );
  const maxSteps = Math.max(8, Math.min(256, cp.maxSteps));
  const minSteps = Math.min(
    maxSteps,
    opts.quality.tier === 'high' ? 48 : opts.quality.tier === 'low' ? 16 : 24,
  );
  u.fadesSteps.value.set(
    lerp(s.baseFadeFraction, d.baseFadeFraction),
    lerp(s.topFadeFraction, d.topFadeFraction),
    minSteps,
    maxSteps,
  );

  const dom = t < 0.5 ? s : d;
  const coords = cloudSampleCoordinates(dom, [0, 0], opts.elapsed);
  u.weatherShapeOffsets.value.set(
    coords.weather[0],
    coords.weather[1],
    coords.shape[0],
    coords.shape[1],
  );
  u.detailCurlOffsets.value.set(
    coords.detail[0],
    coords.detail[1],
    coords.shape[0],
    coords.shape[1],
  );
  u.invScalesDetail.value.set(
    1 / dom.weatherScaleM,
    1 / dom.shapeScaleM,
    1 / dom.detailScaleM,
    opts.quality.tier === 'low' ? 0.25 : 0.6,
  );
  const sSteps = opts.quality.tier === 'high' ? 4 : opts.quality.tier === 'low' ? 2 : 3;
  u.windShearContrastSteps.value.set(
    coords.windShear[0],
    coords.windShear[1],
    lerp(s.contrast, d.contrast),
    sSteps,
  );
  u.sunDirIlluminance.value.set(
    opts.sunDirection.x,
    opts.sunDirection.y,
    opts.sunDirection.z,
    Math.max(0, opts.sunIlluminanceLux),
  );
  u.sunColorBrightness.value.set(
    opts.sunColor[0],
    opts.sunColor[1],
    opts.sunColor[2],
    lerp(s.brightness, d.brightness),
  );
  u.moonDirIlluminance.value.set(
    opts.moonDirection.x,
    opts.moonDirection.y,
    opts.moonDirection.z,
    Math.max(0, opts.moonIlluminanceLux),
  );
  u.moonColorSunElev.value.set(
    opts.moonColor[0],
    opts.moonColor[1],
    opts.moonColor[2],
    opts.sunElevationDeg,
  );
  u.exposureScale.value = Math.max(0.15, opts.exposureScale);
  u.colorTintActive.value.set(
    lerp(s.colorTint[0], d.colorTint[0]),
    lerp(s.colorTint[1], d.colorTint[1]),
    lerp(s.colorTint[2], d.colorTint[2]),
    enabled ? 1.0 : 0.0,
  );

  const idx16 = cloudTemporalJitterIndex(opts.frameCounter);
  const [jx, jy] = cloudTemporalJitter(idx16);
  const [bnX, bnY] = cloudBlueNoiseFrameOffset(idx16);
  const weatherTransitioning = opts.progress > 0.001 && opts.progress < 0.999;
  const sparseRaymarchFlag =
    opts.sparseUpdateEligible && !weatherTransitioning && !opts.lightingTransitioning ? 1.0 : 0.0;
  const sparsePhase2x2 = CLOUD_SPARSE_2X2_PHASE_ORDER[opts.frameCounter & 3] ?? 0;
  const baseMaxW = cp.temporalReprojection ? (opts.quality.tier === 'high' ? 0.9 : 0.86) : 0.0;
  const maxW = opts.lightingTransitioning
    ? Math.min(baseMaxW, CLOUD_TRANSITION_TEMPORAL_BLEND_WEIGHT)
    : baseMaxW;
  u.temporalParams.value.set(
    opts.historyValid ? 1.0 : 0.0,
    maxW,
    sparseRaymarchFlag,
    opts.renderScale,
  );
  u.temporalJitter.value.set(jx, jy, idx16, sparsePhase2x2);
  u.blueNoiseWindDt.value.set(
    bnX,
    bnY,
    dom.shapeWindMps[0] * opts.dt,
    dom.shapeWindMps[1] * opts.dt,
  );
  u.worldFromView.value.copy(opts.camera.matrixWorld);
  u.viewFromClip.value.copy(opts.camera.projectionMatrixInverse);
}

export class CloudSystem {
  readonly textures: CloudTextures;
  readonly weather: CloudWeatherController;
  readonly summaryTracker: CloudLightingSummaryTracker;
  readonly shadowCompute: CloudShadowCompute;
  readonly raymarcher: CloudRaymarcher;

  private catalog: EnvironmentCatalog;
  private lastPushedRevision = -1;
  private disposed = false;

  constructor(options: CloudSystemOptions = {}) {
    this.catalog = options.catalog ?? DEFAULT_ENVIRONMENT_CATALOG;

    const bundle = this.catalog.environmentBundles[this.catalog.activeBundle];
    const initialName = options.initialProfileName ?? bundle?.cloudProfile ?? 'fair';
    const initialProfile =
      this.catalog.clouds[initialName] ??
      this.catalog.clouds.fair ??
      DEFAULT_ENVIRONMENT_CATALOG.clouds.fair;

    this.textures = new CloudTextures();
    this.weather = new CloudWeatherController(initialName, initialProfile);
    this.summaryTracker = new CloudLightingSummaryTracker(this.weather);
    this.shadowCompute = new CloudShadowCompute(this.textures);
    this.raymarcher = new CloudRaymarcher(this.textures);
    this.textures.subscribeTexturesUpdated(() => {
      this.shadowCompute.markDirty();
      this.raymarcher.invalidateTemporalHistory();
    });
  }

  async generateTextures(
    config: Partial<CloudProceduralNoise> = this.catalog.cloudNoise,
    signal?: AbortSignal,
  ): Promise<CloudTextureSet> {
    if (this.disposed) throw new Error('CloudSystem has been disposed');
    return this.textures.generate(config, { signal });
  }

  scheduleNoiseRebuild(config: Partial<CloudProceduralNoise>): void {
    if (this.disposed) return;
    this.textures.scheduleRebuild(config);
  }

  rebuildNoiseNow(
    config: Partial<CloudProceduralNoise> = this.catalog.cloudNoise,
  ): Promise<CloudTextureSet> {
    return this.generateTextures(config);
  }

  getNoiseBuildState(): CloudNoiseBuildState {
    return this.textures.getBuildState();
  }

  subscribeNoiseBuildState(listener: (state: CloudNoiseBuildState) => void): () => void {
    return this.textures.subscribeBuildState(listener);
  }

  isTexturesReady(): boolean {
    return this.textures.isReady();
  }

  setCatalog(catalog: EnvironmentCatalog): void {
    this.catalog = catalog;
  }

  setProfile(profileOrName: string | CloudProfile, durationSeconds?: number): void {
    if (this.disposed) return;
    if (typeof profileOrName === 'string') {
      const found = this.catalog.clouds[profileOrName];
      if (!found) return;
      this.weather.requestTransition(profileOrName, found, durationSeconds);
      return;
    }
    this.weather.requestTransition('custom', profileOrName, durationSeconds);
  }

  update(
    renderer: WebGPURenderer,
    camera: Camera,
    atmosphere: AtmosphereSystem | null,
    qualityPolicy: ResolvedQualityPolicy,
    dt: number,
    elapsed: number,
  ): void {
    if (this.disposed) return;

    this.weather.advance(dt);
    const emitted = this.summaryTracker.advance(dt, this.weather);
    const latestSummary = emitted ?? this.summaryTracker.getLatest();
    if (atmosphere && latestSummary.summaryRevision !== this.lastPushedRevision) {
      atmosphere.setCloudLightingSummary(latestSummary);
      this.lastPushedRevision = latestSummary.summaryRevision;
    }

    const celestial = atmosphere?.getCelestialState();
    const activeShadowKey = atmosphere?.getActiveShadowKeyLight();
    const sunDirection = celestial?.sunDirection ?? DEFAULT_SUN_DIRECTION;
    const sunElevationDeg = celestial?.sunElevationDeg ?? DEFAULT_SUN_ELEVATION_DEG;
    const shadowLightDirection = activeShadowKey?.direction ?? sunDirection;
    const sunColor = celestial?.solarTint ?? DEFAULT_SUN_COLOR;
    const sunIlluminanceLux = celestial?.finalIlluminanceLux ?? DEFAULT_SUN_ILLUMINANCE_LUX;
    const moonDirection = celestial?.moonDirection ?? DEFAULT_MOON_DIRECTION;
    const moonColor = celestial?.moonTint ?? DEFAULT_MOON_COLOR;
    const moonIlluminanceLux = celestial?.finalMoonIlluminanceLux ?? 0;
    const exposureScale = celestial ? computeExposureFromEv100(celestial.exposureEv100) : 1.0;
    const planetRadiusM = atmosphere?.parameters.bottomRadius ?? CLOUD_PLANET_RADIUS_M;

    const weatherState = this.weather.getState();
    const progress = this.weather.getProgress();

    this.shadowCompute.update(
      renderer,
      shadowLightDirection,
      weatherState,
      progress,
      qualityPolicy,
      elapsed,
    );

    const frameState = this.raymarcher.prepareFrame(
      camera,
      qualityPolicy,
      renderer.getPixelRatio(),
      {
        sunDirection,
        sunElevationDeg,
        sunColor,
        sunIlluminanceLux,
        moonIlluminanceLux,
      },
    );
    syncCloudRaymarchUniforms(this.raymarcher.uniforms, {
      camera,
      sunDirection,
      sunElevationDeg,
      sunColor,
      sunIlluminanceLux,
      moonDirection,
      moonColor,
      moonIlluminanceLux,
      exposureScale,
      weather: weatherState,
      progress,
      quality: qualityPolicy,
      dt,
      elapsed,
      planetRadiusM,
      ...frameState,
    });
  }

  sampleCloudShadow(worldPosNode: Node<'vec3'>): Node<'float'> {
    return this.shadowCompute.sampleCloudShadow(worldPosNode);
  }

  createCloudCompositeNode(
    colorNode: Node<'vec4'>,
    depthNode: TextureNode | Node<'float'>,
  ): Node<'vec4'> {
    const compositeNode = new CloudCompositeNode(this.raymarcher, colorNode, depthNode);
    return compositeNode as CloudCompositeNode & Node<'vec4'>;
  }

  getLightingSummary(): CloudLightingSummarySnapshot {
    return this.summaryTracker.getLatest();
  }

  getWeatherState(): CloudWeatherState {
    return this.weather.getState();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.raymarcher.dispose();
    this.shadowCompute.dispose();
    this.textures.dispose();
  }
}
