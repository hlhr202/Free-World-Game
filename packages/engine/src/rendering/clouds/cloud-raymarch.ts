import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import * as tsl from 'three/tsl';
import {
  HalfFloatType,
  LinearFilter,
  Matrix4,
  NodeMaterial,
  QuadMesh,
  RenderTarget,
  RendererUtils,
  Vector2,
  Vector3,
  type Camera,
  type Node,
  type WebGPURenderer,
} from 'three/webgpu';
import type { ResolvedQualityPolicy } from '../quality';
import { RENDER_STAGES, tagRenderStageResource } from '../render-stage-profiler';
import {
  cloudErodeShapeTSL,
  cloudMacroDensityTSL,
  cloudWeatherFieldsTSL,
} from './cloud-shadow-compute';
import {
  buildCloudShadowConeOffsetsTSL,
  buildCloudTemporalMaterial,
  createCloudRaymarchUniforms,
  dualLobePhaseTSL,
  evalCloudSelfShadowTSL,
  sphereIntervalTSL,
  unwrapCloudSampleableTextureNode,
  type CloudRaymarchUniforms,
  type CloudTextures,
} from './cloud-textures';

const { Break, Continue, Fn, If, Loop, clamp, dot, exp, float, fract, int } = tsl;
const { length, max, min, mix, select, texture, vec2, vec3, vec4 } = tsl;

const _quadMesh = new QuadMesh(new NodeMaterial());
const _size = new Vector2();
let _rendererState: RendererUtils.RendererState;
const CAMERA_CUT_DIST_M = 64;
const SPARSE_CAMERA_MOVE_THRESHOLD_M = 0.35;
const SPARSE_CAMERA_TURN_COS_THRESHOLD = 0.99999;
const SPARSE_SETTLE_CONSECUTIVE_FRAMES = 6;
const CLOUD_LIGHTING_CHANGE_SUN_COS = 0.999998;
const CLOUD_LIGHTING_JUMP_SUN_COS = 0.996;
const CLOUD_LIGHTING_CHANGE_ELEV_DEG = 0.015;
const CLOUD_LIGHTING_JUMP_ELEV_DEG = 2.5;
const CLOUD_LIGHTING_CHANGE_COLOR_DELTA = 0.002;
const CLOUD_LIGHTING_JUMP_COLOR_DELTA = 0.08;
const CLOUD_LIGHTING_CHANGE_LUX_DELTA = 15.0;
const CLOUD_LIGHTING_CHANGE_MOON_LUX_DELTA = 0.003;
const CONSERVATIVE_DEPTH_CORNER_OFFSETS: readonly [number, number][] = [
  [-1.5, -1.5],
  [1.5, -1.5],
  [-1.5, 1.5],
  [1.5, 1.5],
];
const CONSERVATIVE_DEPTH_CARDINAL_OFFSETS: readonly [number, number][] = [
  [0.0, -1.5],
  [-1.5, 0.0],
  [1.5, 0.0],
  [0.0, 1.5],
];
const FOREGROUND_OCCLUSION_GUARD_METERS = 24.0;

export class CloudRaymarcher {
  readonly raymarchTarget: RenderTarget;
  readonly sparseRaymarchTarget: RenderTarget;
  resolvedTarget: RenderTarget;
  historyTarget: RenderTarget;
  readonly outputColorTexNode: TextureNode;
  readonly outputMetaTexNode: TextureNode;
  readonly uniforms: CloudRaymarchUniforms;

  private readonly textures: CloudTextures;
  private readonly activeRaymarchColorTexNode: TextureNode;
  private readonly activeRaymarchMetaTexNode: TextureNode;
  private readonly historyColorTexNode: TextureNode;
  private readonly historyMetaTexNode: TextureNode;
  private readonly raymarchMaterial = new NodeMaterial();
  private temporalMaterial: NodeMaterial | null = null;
  private depthNode: TextureNode | Node<'float'> | null = null;
  private materialsBuilt = false;
  private readonly prevCamPos = new Vector3();
  private readonly prevCamForward = new Vector3(0, 0, -1);
  private readonly curCamForward = new Vector3(0, 0, -1);
  private readonly prevSunDir = new Vector3(0.534, 0.802, 0.267);
  private readonly prevSunColor = new Vector3(1, 1, 1);
  private prevSunElevationDeg = 53.3;
  private prevSunIlluminanceLux = 80_000;
  private prevMoonIlluminanceLux = 0;
  private hasLightingHistory = false;
  private readonly tempViewProj = new Matrix4();
  private frameCounter = 0;
  private recoveryFrames = 2;
  private calmFrames = 0;
  private historyValid = false;
  private sparseUpdateEligible = false;
  private lastRenderScale = 0.6;
  private activeCamera: Camera | null = null;
  private disposed = false;

  constructor(textures: CloudTextures) {
    this.textures = textures;
    this.uniforms = createCloudRaymarchUniforms();
    const opts = {
      depthBuffer: false,
      type: HalfFloatType,
      count: 2,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
    };
    this.raymarchTarget = new RenderTarget(1, 1, opts);
    this.sparseRaymarchTarget = new RenderTarget(1, 1, opts);
    this.resolvedTarget = new RenderTarget(1, 1, opts);
    this.historyTarget = new RenderTarget(1, 1, opts);
    tagRenderStageResource(this.raymarchTarget, RENDER_STAGES.volumetricClouds);
    tagRenderStageResource(this.sparseRaymarchTarget, RENDER_STAGES.volumetricClouds);
    tagRenderStageResource(this.resolvedTarget, RENDER_STAGES.volumetricClouds);
    tagRenderStageResource(this.historyTarget, RENDER_STAGES.volumetricClouds);
    this.activeRaymarchColorTexNode = texture<'vec4'>(this.raymarchTarget.textures[0]);
    this.activeRaymarchColorTexNode.mergeable = false;
    this.activeRaymarchMetaTexNode = texture<'vec4'>(this.raymarchTarget.textures[1]);
    this.activeRaymarchMetaTexNode.mergeable = false;
    this.outputColorTexNode = texture<'vec4'>(this.resolvedTarget.textures[0]);
    this.outputColorTexNode.mergeable = false;
    this.outputMetaTexNode = texture<'vec4'>(this.resolvedTarget.textures[1]);
    this.outputMetaTexNode.mergeable = false;
    this.historyColorTexNode = texture<'vec4'>(this.historyTarget.textures[0]);
    this.historyColorTexNode.mergeable = false;
    this.historyMetaTexNode = texture<'vec4'>(this.historyTarget.textures[1]);
    this.historyMetaTexNode.mergeable = false;
    this.raymarchMaterial.name = 'CloudRaymarch';
  }

  prepareFrame(
    camera: Camera,
    quality: ResolvedQualityPolicy,
    pixelRatio = 1,
    lighting?: {
      readonly sunDirection: Vector3;
      readonly sunElevationDeg: number;
      readonly sunColor: readonly [number, number, number];
      readonly sunIlluminanceLux: number;
      readonly moonIlluminanceLux: number;
    },
  ) {
    this.activeCamera = camera;
    camera.updateMatrixWorld();
    const dprScale = pixelRatio > 1.05 ? 1 / Math.sqrt(pixelRatio) : 1;
    this.lastRenderScale = Math.min(1, Math.max(0.25, quality.clouds.renderScale * dprScale));
    camera.getWorldDirection(this.curCamForward);
    const camMoveDistM = this.prevCamPos.distanceTo(camera.position);
    const camTurnCos = this.prevCamForward.dot(this.curCamForward);

    let lightingTransitioning = false;
    let lightingJumped = false;
    if (lighting) {
      if (this.hasLightingHistory) {
        const sunDirDot = this.prevSunDir.dot(lighting.sunDirection);
        const elevDelta = Math.abs(lighting.sunElevationDeg - this.prevSunElevationDeg);
        const colorDelta =
          Math.abs(lighting.sunColor[0] - this.prevSunColor.x) +
          Math.abs(lighting.sunColor[1] - this.prevSunColor.y) +
          Math.abs(lighting.sunColor[2] - this.prevSunColor.z);
        const sunLuxDelta = Math.abs(lighting.sunIlluminanceLux - this.prevSunIlluminanceLux);
        const moonLuxDelta = Math.abs(lighting.moonIlluminanceLux - this.prevMoonIlluminanceLux);
        lightingJumped =
          sunDirDot < CLOUD_LIGHTING_JUMP_SUN_COS ||
          elevDelta > CLOUD_LIGHTING_JUMP_ELEV_DEG ||
          colorDelta > CLOUD_LIGHTING_JUMP_COLOR_DELTA;
        lightingTransitioning =
          lightingJumped ||
          sunDirDot < CLOUD_LIGHTING_CHANGE_SUN_COS ||
          elevDelta > CLOUD_LIGHTING_CHANGE_ELEV_DEG ||
          colorDelta > CLOUD_LIGHTING_CHANGE_COLOR_DELTA ||
          sunLuxDelta > CLOUD_LIGHTING_CHANGE_LUX_DELTA ||
          moonLuxDelta > CLOUD_LIGHTING_CHANGE_MOON_LUX_DELTA;
      }
      this.prevSunDir.copy(lighting.sunDirection);
      this.prevSunColor.set(lighting.sunColor[0], lighting.sunColor[1], lighting.sunColor[2]);
      this.prevSunElevationDeg = lighting.sunElevationDeg;
      this.prevSunIlluminanceLux = lighting.sunIlluminanceLux;
      this.prevMoonIlluminanceLux = lighting.moonIlluminanceLux;
      this.hasLightingHistory = true;
    }

    if (!this.historyValid || camMoveDistM > CAMERA_CUT_DIST_M || lightingJumped) {
      this.recoveryFrames = 2;
      this.calmFrames = 0;
      this.historyValid = false;
    }
    const cameraCalmThisFrame =
      this.historyValid &&
      this.recoveryFrames === 0 &&
      !lightingTransitioning &&
      quality.clouds.temporalReprojection &&
      camMoveDistM <= SPARSE_CAMERA_MOVE_THRESHOLD_M &&
      camTurnCos >= SPARSE_CAMERA_TURN_COS_THRESHOLD;
    if (cameraCalmThisFrame) {
      this.calmFrames = Math.min(this.calmFrames + 1, SPARSE_SETTLE_CONSECUTIVE_FRAMES);
    } else {
      this.calmFrames = 0;
    }
    this.sparseUpdateEligible = this.calmFrames >= SPARSE_SETTLE_CONSECUTIVE_FRAMES;
    return {
      frameCounter: this.frameCounter,
      historyValid: this.historyValid,
      recoveryFrames: this.recoveryFrames,
      renderScale: this.lastRenderScale,
      sparseUpdateEligible: this.sparseUpdateEligible,
      lightingTransitioning,
    };
  }

  bindSceneInputs(
    depthNode: TextureNode | Node<'float'>,
    sharedContext: Record<string, unknown>,
  ): void {
    this.depthNode = depthNode;
    if (!this.materialsBuilt) {
      this.buildRaymarchMaterial();
      this.temporalMaterial = buildCloudTemporalMaterial(
        this.uniforms,
        this.activeRaymarchColorTexNode,
        this.activeRaymarchMetaTexNode,
        this.historyColorTexNode,
        this.historyMetaTexNode,
      );
      this.materialsBuilt = true;
    }
    const ctx = tsl.context(sharedContext);
    this.raymarchMaterial.contextNode = ctx;
    if (this.temporalMaterial) this.temporalMaterial.contextNode = ctx;
  }

  executePasses(renderer: WebGPURenderer): void {
    if (this.disposed || !this.materialsBuilt || !this.temporalMaterial) return;
    const full = renderer.getDrawingBufferSize(_size);
    const scaledW = Math.max(4, Math.round(full.width * this.lastRenderScale));
    const scaledH = Math.max(4, Math.round(full.height * this.lastRenderScale));
    const sparseW = Math.max(2, Math.ceil(scaledW * 0.5));
    const sparseH = Math.max(2, Math.ceil(scaledH * 0.5));
    this.uniforms.targetSize.value.set(scaledW, scaledH, full.width, full.height);

    if (this.resolvedTarget.width !== scaledW || this.resolvedTarget.height !== scaledH) {
      this.raymarchTarget.setSize(scaledW, scaledH);
      this.sparseRaymarchTarget.setSize(sparseW, sparseH);
      this.resolvedTarget.setSize(scaledW, scaledH);
      this.historyTarget.setSize(scaledW, scaledH);
      this.historyValid = false;
      this.uniforms.temporalParams.value.x = 0;
      this.uniforms.temporalParams.value.z = 0;
    }

    const useSparseTarget = this.uniforms.temporalParams.value.z > 0.5;
    const activeRaymarchTarget = useSparseTarget ? this.sparseRaymarchTarget : this.raymarchTarget;
    const [activeRayColor, activeRayMeta] = activeRaymarchTarget.textures;
    const [historyColor, historyMeta] = this.historyTarget.textures;
    const [resolvedColor, resolvedMeta] = this.resolvedTarget.textures;
    if (
      !activeRayColor ||
      !activeRayMeta ||
      !resolvedColor ||
      !resolvedMeta ||
      !historyColor ||
      !historyMeta
    ) {
      throw new Error('Cloud render targets must allocate two MRT color attachments.');
    }
    this.activeRaymarchColorTexNode.value = activeRayColor;
    this.activeRaymarchMetaTexNode.value = activeRayMeta;
    this.historyColorTexNode.value = historyColor;
    this.historyMetaTexNode.value = historyMeta;

    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState);
    renderer.setRenderTarget(activeRaymarchTarget);
    _quadMesh.material = this.raymarchMaterial;
    _quadMesh.name = 'CloudRaymarch';
    _quadMesh.render(renderer);

    renderer.setRenderTarget(this.resolvedTarget);
    _quadMesh.material = this.temporalMaterial;
    _quadMesh.name = 'CloudTemporalResolve';
    _quadMesh.render(renderer);
    renderer.setRenderTarget(null);

    this.outputColorTexNode.value = resolvedColor;
    this.outputMetaTexNode.value = resolvedMeta;
    const previousResolvedTarget = this.resolvedTarget;
    this.resolvedTarget = this.historyTarget;
    this.historyTarget = previousResolvedTarget;
    RendererUtils.restoreRendererState(renderer, _rendererState);

    if (this.activeCamera) {
      const cam = this.activeCamera;
      this.tempViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      this.uniforms.prevClipFromWorld.value.copy(this.tempViewProj);
      this.prevCamPos.copy(cam.position);
      cam.getWorldDirection(this.prevCamForward);
    }
    this.historyValid = true;
    if (this.recoveryFrames > 0) this.recoveryFrames -= 1;
    this.frameCounter = (this.frameCounter + 1) >>> 0;
  }

  private buildRaymarchMaterial(): void {
    const colorOut = tsl.property('vec4');
    const metaOut = tsl.property('vec4');
    const u = this.uniforms;
    const tex = this.textures;
    const depthTex = this.depthNode ? unwrapCloudSampleableTextureNode(this.depthNode) : null;

    const raymarchFn = Fn(() => {
      const uvNode = tsl.uv();
      const resColor = vec4(0).toVar();
      const resMeta = vec4(1000.0, 0, 0, 0).toVar();
      const invW = u.invScalesDetail.x;
      const invS = u.invScalesDetail.y;
      const invD = u.invScalesDetail.z;

      If(u.colorTintActive.w.greaterThan(0.5), () => {
        const sparseMode = u.temporalParams.z.greaterThan(0.5);
        const sparseSize = tsl.ceil(u.targetSize.xy.mul(0.5));
        const phaseUint = tsl.uint(u.temporalJitter.w);
        const phaseOffset = vec2(
          float(phaseUint.bitAnd(tsl.uint(1))),
          float(phaseUint.div(tsl.uint(2)).bitAnd(tsl.uint(1))),
        );
        const sparsePix = tsl.floor(uvNode.mul(sparseSize));
        const maxFullCloudPix = max(u.targetSize.xy.sub(1.0), vec2(0.0));
        const pixF = select(
          sparseMode,
          min(sparsePix.mul(2.0).add(phaseOffset), maxFullCloudPix),
          tsl.floor(uvNode.mul(u.targetSize.xy)),
        );
        const rayUv = select(
          sparseMode,
          clamp(pixF.add(0.5).div(max(u.targetSize.xy, vec2(1.0))), vec2(0.0), vec2(1.0)),
          uvNode,
        );

        const unjitteredNearPt = tsl.getViewPosition(rayUv, float(0.0), u.viewFromClip);
        const unjitteredMidPt = tsl.getViewPosition(rayUv, float(0.5), u.viewFromClip);
        const camWorldOrigin = u.worldFromView.mul(vec4(unjitteredNearPt, 1.0)).xyz;
        const unjitteredWorldDir = tsl.normalize(
          u.worldFromView.mul(vec4(unjitteredMidPt.sub(unjitteredNearPt), 0.0)).xyz,
        );
        const camAltitudeApprox = camWorldOrigin.y;
        const guaranteedBelowHorizon = camAltitudeApprox
          .lessThan(u.layerBoundsPolicy.x.sub(30.0))
          .and(unjitteredWorldDir.y.lessThan(-0.045));

        If(guaranteedBelowHorizon.not(), () => {
          const rawBlueNoiseSize = tsl.textureSize(tex.blueNoiseNode, int(0));
          const bnDims = vec2(rawBlueNoiseSize as typeof rawBlueNoiseSize & Node<'uvec2'>);
          const worldOrigin = camWorldOrigin;
          const worldDir = unjitteredWorldDir;

          const relOrigin = worldOrigin.sub(u.planetOriginRadius.xyz);
          const planetR = u.planetOriginRadius.w;
          const innerR = planetR.add(u.layerBoundsPolicy.x);
          const outer = sphereIntervalTSL(relOrigin, worldDir, planetR.add(u.layerBoundsPolicy.y));
          const inner = sphereIntervalTSL(relOrigin, worldDir, innerR);
          const inside = dot(relOrigin, relOrigin).lessThan(innerR.mul(innerR));
          const startD = max(
            select(inside.and(inner.y.greaterThan(max(outer.x, 0.0))), inner.y, max(outer.x, 0.0)),
            0.0,
          );
          const endD = select(
            inside.not().and(inner.x.greaterThan(startD)).and(inner.x.lessThan(outer.y)),
            inner.x,
            outer.y,
          );

          const planet = sphereIntervalTSL(relOrigin, worldDir, planetR);
          const planetDist = select(
            inside.and(planet.x.greaterThan(0.0)).and(planet.y.greaterThan(planet.x)),
            planet.x,
            float(1e12),
          );
          const geomLimitEnd = min(min(endD, planetDist), u.layerBoundsPolicy.z);
          const opaqueDist = float(1e12).toVar();

          If(geomLimitEnd.greaterThan(startD), () => {
            if (depthTex) {
              const fullResSize = max(u.targetSize.zw, vec2(1.0));
              const maxFullPix = max(fullResSize.sub(vec2(1.0)), vec2(0.0));
              const loadSceneDepth = (sampleUv: Node<'vec2'>): Node<'float'> => {
                const pixCoord = tsl.ivec2(
                  clamp(tsl.floor(sampleUv.mul(fullResSize)), vec2(0.0), maxFullPix),
                );
                return tsl.textureLoad(depthTex, pixCoord, int(0)).r;
              };
              const centerDepth = loadSceneDepth(rayUv);
              If(tsl.isBackgroundDepth(centerDepth).not(), () => {
                const centerForegroundDist = length(
                  tsl.getViewPosition(rayUv, centerDepth, u.viewFromClip).sub(unjitteredNearPt),
                );
                If(inside, () => {
                  If(
                    centerForegroundDist.add(FOREGROUND_OCCLUSION_GUARD_METERS).lessThan(startD),
                    () => {
                      const invTargetSize = vec2(1.0).div(max(u.targetSize.xy, vec2(1.0)));
                      const anySkyNeighbor = float(0.0).toVar();
                      const farthestDepth = centerDepth.toVar();
                      for (const [ox, oy] of CONSERVATIVE_DEPTH_CORNER_OFFSETS) {
                        const tapUv = clamp(
                          rayUv.add(vec2(ox, oy).mul(invTargetSize)),
                          vec2(0.0005),
                          vec2(0.9995),
                        );
                        const tapDepth = loadSceneDepth(tapUv);
                        anySkyNeighbor.assign(
                          select(tsl.isBackgroundDepth(tapDepth), float(1.0), anySkyNeighbor),
                        );
                        farthestDepth.assign(max(farthestDepth, tapDepth));
                      }
                      If(anySkyNeighbor.lessThan(0.5), () => {
                        for (const [ox, oy] of CONSERVATIVE_DEPTH_CARDINAL_OFFSETS) {
                          const tapUv = clamp(
                            rayUv.add(vec2(ox, oy).mul(invTargetSize)),
                            vec2(0.0005),
                            vec2(0.9995),
                          );
                          const tapDepth = loadSceneDepth(tapUv);
                          anySkyNeighbor.assign(
                            select(tsl.isBackgroundDepth(tapDepth), float(1.0), anySkyNeighbor),
                          );
                          farthestDepth.assign(max(farthestDepth, tapDepth));
                        }
                        If(anySkyNeighbor.lessThan(0.5), () => {
                          const maxForegroundDist = length(
                            tsl
                              .getViewPosition(rayUv, farthestDepth, u.viewFromClip)
                              .sub(unjitteredNearPt),
                          ).add(FOREGROUND_OCCLUSION_GUARD_METERS);
                          If(maxForegroundDist.lessThan(startD), () => {
                            opaqueDist.assign(maxForegroundDist);
                          });
                        });
                      });
                    },
                  );
                }).Else(() => {
                  opaqueDist.assign(centerForegroundDist);
                });
              });
            }
          });

          const limitEnd = min(geomLimitEnd, opaqueDist);
          const pathLen = max(limitEnd.sub(startD), 0.0);
          const occludedByForeground = opaqueDist
            .lessThan(geomLimitEnd)
            .and(pathLen.lessThanEqual(0.0));

          If(pathLen.greaterThan(0.0).and(endD.greaterThan(startD)), () => {
            const steps = clamp(tsl.ceil(pathLen.div(380.0)), u.fadesSteps.z, u.fadesSteps.w);
            const baseStep = pathLen.div(steps);
            const bnRank = tsl.textureLoad(
              tex.blueNoiseNode,
              tsl.ivec2(pixF.mod(bnDims)),
              int(0),
            ).r;
            const cycleIdx = tsl.floor(u.temporalJitter.z.mul(0.25));
            const perm = cycleIdx.mul(5.0).mod(16.0).add(0.5).div(16.0);
            const rayJitter = select(
              sparseMode,
              fract(bnRank.add(perm)),
              mix(float(0.04), float(0.96), bnRank),
            );

            const sunDir = u.sunDirIlluminance.xyz.div(
              max(length(u.sunDirIlluminance.xyz), 0.0001),
            );
            const sunStr = min(max(u.sunDirIlluminance.w, 0.0).mul(0.00001), 2.0);
            const moonDir = u.moonDirIlluminance.xyz.div(
              max(length(u.moonDirIlluminance.xyz), 0.0001),
            );
            const moonLux = max(u.moonDirIlluminance.w, 0.0);
            const sunElevDeg = u.moonColorSunElev.w;
            const sunUp = select(tsl.abs(sunDir.y).greaterThan(0.9), vec3(1, 0, 0), vec3(0, 1, 0));
            const sunTan = tsl.normalize(tsl.cross(sunDir, sunUp));
            const sunBitan = tsl.cross(sunDir, sunTan);
            const coneStepOffsets = buildCloudShadowConeOffsetsTSL(sunDir, sunTan, sunBitan);
            const cosTheta = clamp(dot(worldDir, sunDir), -1.0, 1.0);
            const phase = dualLobePhaseTSL(cosTheta);
            const silverFwd = tsl.pow(max(cosTheta, 0.0), 12.0);
            const sunNearFactor = tsl.pow(max(cosTheta, 0.0), float(3.8));
            const sunMidFactor = tsl.pow(max(cosTheta, 0.0), float(1.25));
            const lowHorizonFactor = float(1.0).sub(
              tsl.smoothstep(float(0.03), float(0.42), max(worldDir.y, 0.0)),
            );
            const horizonGoldBand = exp(max(worldDir.y, 0.0).mul(-8.5));
            const sunHorizCos = clamp(
              dot(vec2(worldDir.x, worldDir.z).normalize(), vec2(sunDir.x, sunDir.z).normalize()),
              -1.0,
              1.0,
            );
            const sunAzimuthAlign = max(sunHorizCos, 0.0);
            const goldZone = clamp(
              sunNearFactor
                .mul(0.95)
                .add(horizonGoldBand.mul(tsl.pow(sunAzimuthAlign, float(1.4))).mul(0.88)),
              0.0,
              1.0,
            );
            const orangeZone = clamp(
              sunMidFactor
                .mul(0.75)
                .add(tsl.pow(sunAzimuthAlign, float(1.1)).mul(lowHorizonFactor).mul(0.55)),
              0.0,
              1.0,
            );
            const sunsetNorm = float(1.0).div(
              max(u.exposureScale, float(0.5)).mul(max(u.sunColorBrightness.w, float(0.25))),
            );
            const moonCos = clamp(dot(worldDir, moonDir), -1.0, 1.0);
            const moonPhase = dualLobePhaseTSL(moonCos);
            const moonSilver = tsl.pow(max(moonCos, 0.0), 10.0);
            const solarTintWarmth = clamp(
              u.sunColorBrightness.r.sub(u.sunColorBrightness.b).mul(1.35),
              0.0,
              1.0,
            );
            const highDayWeight = tsl.smoothstep(float(14.0), float(34.0), sunElevDeg);
            const lowSunBand = tsl
              .smoothstep(float(-1.8), float(3.2), sunElevDeg)
              .mul(float(1.0).sub(tsl.smoothstep(float(12.5), float(28.0), sunElevDeg)));
            const fierySunsetWeight = lowSunBand.mul(float(0.28).add(solarTintWarmth.mul(0.72)));
            const afterglowBand = tsl
              .smoothstep(float(-2.8), float(-0.2), sunElevDeg)
              .mul(float(1.0).sub(tsl.smoothstep(float(1.2), float(8.5), sunElevDeg)));
            const fieryAfterglowWeight = afterglowBand.mul(
              float(0.3).add(solarTintWarmth.mul(0.7)),
            );
            const twilightWeight = tsl
              .smoothstep(float(-14.0), float(-2.5), sunElevDeg)
              .mul(float(1.0).sub(tsl.smoothstep(float(0.0), float(8.5), sunElevDeg)));
            const nightCloudWeight = tsl.smoothstep(float(1.5), float(-6.5), sunElevDeg);
            const thickness = max(u.layerBoundsPolicy.y.sub(u.layerBoundsPolicy.x), 1.0);

            const invPathLen = float(1.0).div(max(pathLen, float(1.0)));
            const marchD = startD.add(rayJitter.mul(baseStep.mul(0.62))).toVar();
            const fineRec = int(0).toVar();
            const coarseKind = int(0).toVar();
            const transmittance = float(1.0).toVar();
            const radiance = vec3(0).toVar();
            const depthSum = float(0).toVar();
            const weightSum = float(0).toVar();
            const confidence = float(0).toVar();
            const cachedShadow = float(1.0).toVar();
            const hasShadowSample = int(0).toVar();
            const shadowSamplesSinceEval = int(99).toVar();
            const shadowEvalCount = int(0).toVar();

            Loop({ start: int(0), end: int(256), type: 'int', condition: '<' }, () => {
              If(marchD.greaterThanEqual(limitEnd).or(transmittance.lessThanEqual(0.02)), () => {
                Break();
              });
              const rayProgress = clamp(marchD.sub(startD).mul(invPathLen), 0.0, 1.0);
              const stepLen = baseStep.mul(mix(float(0.62), float(1.48), rayProgress));
              const weatherSkipStride = stepLen.mul(3.0);
              const macroSkipStride = stepLen.mul(1.75);
              const relPos = relOrigin.add(worldDir.mul(marchD));
              const rDist = length(relPos);
              const alt = rDist.sub(planetR);
              const h = alt.sub(u.layerBoundsPolicy.x).div(thickness);
              const wUv = fract(relPos.xz.mul(invW).add(u.weatherShapeOffsets.xy));
              const wSample = tex.weatherNode.sample(wUv).level(float(0)).rgb;
              const fields = cloudWeatherFieldsTSL(
                wSample,
                u.coverageDensityTypeShadow.x,
                u.coverageDensityTypeShadow.z,
              );

              If(fields.x.lessThanEqual(0.001), () => {
                shadowSamplesSinceEval.assign(int(99));
                hasShadowSample.assign(int(0));
                If(fineRec.greaterThan(0), () => {
                  marchD.addAssign(stepLen);
                  fineRec.subAssign(1);
                  coarseKind.assign(0);
                })
                  .ElseIf(coarseKind.equal(2), () => {
                    marchD.addAssign(macroSkipStride);
                  })
                  .Else(() => {
                    marchD.addAssign(weatherSkipStride);
                    coarseKind.assign(1);
                  });
                Continue();
              });
              If(coarseKind.equal(1), () => {
                marchD.assign(max(marchD.sub(stepLen.mul(2.0)), startD));
                fineRec.assign(3);
                coarseKind.assign(0);
                Continue();
              });
              If(h.greaterThanEqual(fields.z), () => {
                shadowSamplesSinceEval.assign(int(99));
                hasShadowSample.assign(int(0));
                If(fineRec.greaterThan(0), () => {
                  marchD.addAssign(stepLen);
                  fineRec.subAssign(1);
                  coarseKind.assign(0);
                }).Else(() => {
                  marchD.addAssign(macroSkipStride);
                  coarseKind.assign(2);
                });
                Continue();
              });

              const cUv = fract(
                relPos.xz
                  .mul(invD.mul(0.5))
                  .add(vec2(h.mul(0.32), h.mul(-0.24)))
                  .add(u.detailCurlOffsets.zw),
              );
              const curl = tex.curlNode.sample(cUv).level(float(0)).rg.mul(2.0).sub(1.0);
              const shear = u.windShearContrastSteps.xy.mul(h);
              const baseOff = u.weatherShapeOffsets.zw.add(curl.mul(0.035)).add(shear.mul(invS));
              const sPos = vec3(
                relPos.x.mul(invS).add(baseOff.x),
                alt.mul(invS).mul(1.55),
                relPos.z.mul(invS).add(baseOff.y),
              );
              const shapeVec = tex.shapeNode.sample(sPos).level(float(0));
              const packedS = dot(shapeVec.gba, vec3(0.57, 0.29, 0.14));
              const shape = clamp(
                mix(shapeVec.r, shapeVec.r.mul(0.82).add(packedS.mul(0.18)), float(0.6)),
                0.0,
                1.0,
              );
              const macro = cloudMacroDensityTSL(h, fields, u.fadesSteps.x, u.fadesSteps.y, shape);

              If(macro.y.lessThanEqual(0.0001), () => {
                shadowSamplesSinceEval.assign(int(99));
                hasShadowSample.assign(int(0));
                If(fineRec.greaterThan(0), () => {
                  marchD.addAssign(stepLen);
                  fineRec.subAssign(1);
                  coarseKind.assign(0);
                }).Else(() => {
                  marchD.addAssign(macroSkipStride);
                  coarseKind.assign(2);
                });
                Continue();
              });
              If(coarseKind.equal(2), () => {
                marchD.assign(max(marchD.sub(stepLen.mul(0.75)), startD));
                fineRec.assign(2);
                coarseKind.assign(0);
                Continue();
              });

              const dFade = float(1.0).sub(
                tsl.smoothstep(u.layerBoundsPolicy.w, u.layerBoundsPolicy.z, marchD),
              );
              const nyquistDetailFade = float(1.0).sub(
                tsl.smoothstep(float(20000.0), float(32000.0), marchD),
              );
              const detailWeight = u.invScalesDetail.w
                .mul(fields.w)
                .mul(dFade)
                .mul(nyquistDetailFade);
              const eroded = macro.y.toVar();
              If(detailWeight.greaterThan(0.001).and(macro.y.lessThan(0.9)), () => {
                const detOff = u.detailCurlOffsets.xy.add(curl.mul(0.08)).add(shear.mul(invD));
                const dPos = vec3(
                  relPos.x.mul(invD).add(detOff.x),
                  alt.mul(invD).mul(1.55),
                  relPos.z.mul(invD).add(detOff.y),
                );
                const detVec = tex.detailNode.sample(dPos).level(float(0));
                const detVal = dot(detVec.rgb, vec3(0.57, 0.29, 0.14));
                eroded.assign(cloudErodeShapeTSL(macro.y, detVal, fields.y, detailWeight));
              });

              const density = macro.x.mul(eroded).mul(u.coverageDensityTypeShadow.y).mul(dFade);
              If(density.greaterThan(0.0001), () => {
                confidence.assign(max(confidence, clamp(density.mul(1.5), 0.0, 1.0)));
                const stepT = exp(density.mul(stepLen).mul(-0.00038));
                const contrib = transmittance.mul(float(1.0).sub(stepT));
                depthSum.addAssign(marchD.mul(contrib));
                weightSum.addAssign(contrib);

                const localUp = relPos.div(rDist);
                const localSunElevRaw = dot(sunDir, localUp);
                const horizonDip = tsl.sqrt(max(alt, float(0.0)).mul(2.0).div(planetR));
                const effectiveSunElev = clamp(localSunElevRaw.add(horizonDip), 0.0, 1.0);
                const sunElev = clamp(localSunElevRaw, 0.0, 1.0);
                const localMoonElev = clamp(dot(moonDir, localUp), 0.0, 1.0);
                const directDaylight = clamp(sunStr.mul(1.25), 0.0, 1.0).mul(
                  tsl.smoothstep(0.0, 0.25, effectiveSunElev),
                );
                const cloudSolarActive = clamp(
                  max(
                    directDaylight,
                    max(fierySunsetWeight.mul(0.9), fieryAfterglowWeight.mul(0.75)),
                  ),
                  0.0,
                  1.0,
                );
                const needsShadowRefresh = shadowSamplesSinceEval
                  .greaterThanEqual(int(2))
                  .and(shadowEvalCount.lessThan(int(6)))
                  .and(transmittance.greaterThan(0.06))
                  .and(density.greaterThan(0.008).or(hasShadowSample.equal(int(0))));
                If(cloudSolarActive.greaterThan(0.001).and(needsShadowRefresh), () => {
                  const s = evalCloudSelfShadowTSL(
                    u,
                    tex,
                    relPos,
                    coneStepOffsets,
                    planetR,
                    thickness,
                  );
                  cachedShadow.assign(
                    select(hasShadowSample.greaterThan(0), mix(cachedShadow, s, float(0.65)), s),
                  );
                  hasShadowSample.assign(int(1));
                  shadowSamplesSinceEval.assign(int(0));
                  shadowEvalCount.addAssign(int(1));
                });
                shadowSamplesSinceEval.addAssign(int(1));

                const selfShadow = select(
                  cloudSolarActive.greaterThan(0.001),
                  cachedShadow,
                  float(1.0),
                );
                const shadowStrength = max(
                  clamp(u.coverageDensityTypeShadow.w, 0.0, 1.0),
                  float(0.05),
                );
                const rawShadow = clamp(
                  selfShadow.sub(float(1.0).sub(shadowStrength)).div(shadowStrength),
                  0.0,
                  1.0,
                );
                const powder = clamp(
                  float(1.0).sub(exp(clamp(density, 0.0, 1.0).mul(-2.0))),
                  0.0,
                  1.0,
                );
                const silver = clamp(
                  silverFwd.mul(float(1.0).sub(powder)).mul(tsl.sqrt(clamp(selfShadow, 0.0, 1.0))),
                  0.0,
                  1.0,
                );
                const smH = clamp(h, 0.0, 1.0);
                const smoothH = smH.mul(smH).mul(float(3.0).sub(smH.mul(2.0)));
                const undersideMask = float(1.0).sub(smoothH);

                const daySkyAmb = mix(vec3(1.52, 1.56, 1.66), vec3(3.85, 3.88, 3.92), smoothH);
                const blueHourSkyAmb = mix(
                  vec3(0.016, 0.024, 0.062),
                  vec3(0.009, 0.017, 0.052),
                  smoothH,
                );
                const nightSkyAmb = vec3(0.0042, 0.0078, 0.0175).mul(
                  float(0.38).add(smoothH.mul(0.62)),
                );
                const dayGroundBounce = vec3(0.4, 0.38, 0.34).mul(
                  undersideMask.mul(float(0.08).add(sunElev.mul(0.12))),
                );
                const duskBlendedAmb = mix(nightSkyAmb, blueHourSkyAmb, twilightWeight);
                const dayAmbient = mix(
                  duskBlendedAmb,
                  daySkyAmb.add(dayGroundBounce),
                  directDaylight,
                );
                const dayDirectSun = u.sunColorBrightness.rgb
                  .mul(sunStr)
                  .mul(sunElev)
                  .mul(selfShadow)
                  .mul(phase.mul(float(1.0).add(powder.mul(0.3))).add(silver.mul(1.2)));
                const dayMulti = u.sunColorBrightness.rgb
                  .mul(sunStr)
                  .mul(directDaylight)
                  .mul(
                    powder
                      .mul(float(1.0).sub(selfShadow))
                      .mul(float(0.35).add(sunElev.mul(0.65)))
                      .mul(0.35),
                  );
                const dayLit = dayAmbient.add(dayDirectSun).add(dayMulti);

                const localInternalOcclusion = exp(
                  density.mul(float(1.85)).add(smoothH.mul(1.1)).negate(),
                );
                const sunLitFactor = clamp(
                  rawShadow
                    .mul(0.72)
                    .add(localInternalOcclusion.mul(0.38))
                    .mul(undersideMask.mul(0.68).add(0.32)),
                  0.0,
                  1.0,
                );
                const flameIntensity = clamp(
                  tsl
                    .pow(sunLitFactor, float(0.78))
                    .mul(float(0.38).add(orangeZone.mul(0.55)).add(goldZone.mul(0.45)))
                    .add(silver.mul(0.65).mul(rawShadow)),
                  0.0,
                  1.0,
                );

                const moltenGold = vec3(2.75, 1.12, 0.065);
                const flameVermilion = vec3(2.2, 0.27, 0.016);
                const crimsonCoral = vec3(1.18, 0.1, 0.145);
                const darkVioletShadow = mix(
                  vec3(0.085, 0.065, 0.155),
                  vec3(0.045, 0.052, 0.135),
                  smoothH,
                );
                const distantHorizonWarm = tsl
                  .smoothstep(float(18000.0), float(85000.0), marchD)
                  .mul(lowHorizonFactor);

                const fireMidColor = mix(crimsonCoral, flameVermilion, orangeZone);
                const firePeakColor = mix(
                  flameVermilion,
                  moltenGold,
                  clamp(goldZone.add(silver.mul(0.5)), 0.0, 1.0),
                );
                const shadowToCrimson = mix(
                  darkVioletShadow,
                  fireMidColor,
                  tsl.smoothstep(float(0.14), float(0.58), flameIntensity),
                );
                const sunsetCoreColor = mix(
                  shadowToCrimson,
                  firePeakColor,
                  tsl.smoothstep(float(0.48), float(0.92), flameIntensity),
                );
                const sunsetFireExposed = sunsetCoreColor
                  .add(
                    moltenGold
                      .mul(silver)
                      .mul(rawShadow)
                      .mul(float(1.0).sub(powder.mul(0.5)))
                      .mul(0.85),
                  )
                  .add(mix(flameVermilion, moltenGold, goldZone).mul(distantHorizonWarm).mul(0.22));
                const sunsetFireLit = sunsetFireExposed.mul(sunsetNorm);

                const fieryBlend = clamp(
                  fierySunsetWeight
                    .mul(0.96)
                    .add(fieryAfterglowWeight.mul(0.68))
                    .mul(float(1.0).sub(highDayWeight)),
                  0.0,
                  1.0,
                );
                const sunsetScaleFade = clamp(
                  directDaylight
                    .mul(0.65)
                    .add(fierySunsetWeight.mul(0.85))
                    .add(fieryAfterglowWeight.mul(0.38)),
                  0.0,
                  1.0,
                );
                const solarLit = mix(
                  dayLit,
                  mix(duskBlendedAmb, sunsetFireLit, sunsetScaleFade),
                  fieryBlend,
                );

                const directMoon = u.moonColorSunElev.rgb
                  .mul(moonLux)
                  .mul(localMoonElev)
                  .mul(nightCloudWeight)
                  .mul(
                    moonPhase
                      .mul(0.055)
                      .add(moonSilver.mul(0.095).mul(float(1.0).sub(powder.mul(0.45)))),
                  );

                const lit = solarLit
                  .add(directMoon)
                  .mul(u.colorTintActive.rgb)
                  .mul(u.sunColorBrightness.w);
                const contrastActivity = clamp(
                  max(
                    directDaylight,
                    max(fierySunsetWeight.mul(0.9), fieryAfterglowWeight.mul(0.45)),
                  ),
                  0.0,
                  1.0,
                );
                const contrastPivot = mix(
                  float(0.18),
                  float(0.14).div(max(u.exposureScale, float(0.5))),
                  fieryBlend,
                ).mul(contrastActivity);
                const effectiveContrast = mix(
                  float(1.0),
                  u.windShearContrastSteps.z,
                  contrastActivity,
                );
                const contrasted = max(
                  lit.sub(contrastPivot).mul(effectiveContrast).add(contrastPivot),
                  vec3(0),
                );
                radiance.addAssign(contrib.mul(contrasted));
                transmittance.mulAssign(stepT);
              });

              marchD.addAssign(stepLen);
              If(fineRec.greaterThan(0), () => {
                fineRec.subAssign(1);
              });
              coarseKind.assign(0);
            });

            const repDepthKm = select(
              weightSum.greaterThan(0.000001),
              depthSum.div(weightSum).mul(0.001),
              float(1000.0),
            );
            resColor.assign(vec4(radiance, float(1.0).sub(transmittance)));
            resMeta.assign(vec4(repDepthKm, confidence, 1.0, 0.0));
          }).Else(() => {
            resMeta.assign(
              vec4(1000.0, 0, 1.0, select(occludedByForeground, float(1.0), float(0.0))),
            );
          });
        }).Else(() => {
          resMeta.assign(vec4(1000.0, 0, 1.0, 0));
        });
      });

      colorOut.assign(resColor);
      metaOut.assign(resMeta);
      return vec4(0);
    });

    this.raymarchMaterial.colorNode = raymarchFn();
    this.raymarchMaterial.outputNode = tsl.outputStruct(colorOut, metaOut);
    this.raymarchMaterial.needsUpdate = true;
  }

  invalidateTemporalHistory(): void {
    this.historyValid = false;
    this.recoveryFrames = 2;
    this.calmFrames = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.raymarchTarget.dispose();
    this.sparseRaymarchTarget.dispose();
    this.resolvedTarget.dispose();
    this.historyTarget.dispose();
    this.raymarchMaterial.dispose();
    this.temporalMaterial?.dispose();
  }
}
