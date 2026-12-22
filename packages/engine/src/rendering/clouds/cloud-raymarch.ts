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
  resolvedTarget: RenderTarget;
  historyTarget: RenderTarget;
  readonly outputColorTexNode: TextureNode;
  readonly outputMetaTexNode: TextureNode;
  readonly uniforms: CloudRaymarchUniforms;

  private readonly textures: CloudTextures;
  private readonly historyColorTexNode: TextureNode;
  private readonly historyMetaTexNode: TextureNode;
  private readonly raymarchMaterial = new NodeMaterial();
  private temporalMaterial: NodeMaterial | null = null;
  private depthNode: TextureNode | Node<'float'> | null = null;
  private velocityNode: TextureNode | Node<'vec2'> | null = null;
  private materialsBuilt = false;
  private readonly prevCamPos = new Vector3();
  private readonly tempViewProj = new Matrix4();
  private frameCounter = 0;
  private recoveryFrames = 2;
  private historyValid = false;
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
    this.resolvedTarget = new RenderTarget(1, 1, opts);
    this.historyTarget = new RenderTarget(1, 1, opts);
    tagRenderStageResource(this.raymarchTarget, RENDER_STAGES.volumetricClouds);
    tagRenderStageResource(this.resolvedTarget, RENDER_STAGES.volumetricClouds);
    tagRenderStageResource(this.historyTarget, RENDER_STAGES.volumetricClouds);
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

  prepareFrame(camera: Camera, quality: ResolvedQualityPolicy, pixelRatio = 1) {
    this.activeCamera = camera;
    camera.updateMatrixWorld();
    const dprScale = pixelRatio > 1.05 ? 1 / Math.sqrt(pixelRatio) : 1;
    this.lastRenderScale = Math.min(1, Math.max(0.25, quality.clouds.renderScale * dprScale));
    if (!this.historyValid || this.prevCamPos.distanceTo(camera.position) > CAMERA_CUT_DIST_M) {
      this.recoveryFrames = 2;
      this.historyValid = false;
    }
    return {
      frameCounter: this.frameCounter,
      historyValid: this.historyValid,
      recoveryFrames: this.recoveryFrames,
      renderScale: this.lastRenderScale,
    };
  }

  bindSceneInputs(
    depthNode: TextureNode | Node<'float'>,
    velocityNode: TextureNode | Node<'vec2'> | null,
    sharedContext: Record<string, unknown>,
  ): void {
    this.depthNode = depthNode;
    this.velocityNode = velocityNode;
    if (!this.materialsBuilt) {
      this.buildRaymarchMaterial();
      this.temporalMaterial = buildCloudTemporalMaterial(
        this.uniforms,
        this.raymarchTarget,
        this.historyColorTexNode,
        this.historyMetaTexNode,
        this.velocityNode,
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
    this.uniforms.targetSize.value.set(scaledW, scaledH, full.width, full.height);

    if (this.resolvedTarget.width !== scaledW || this.resolvedTarget.height !== scaledH) {
      this.raymarchTarget.setSize(scaledW, scaledH);
      this.resolvedTarget.setSize(scaledW, scaledH);
      this.historyTarget.setSize(scaledW, scaledH);
      this.historyValid = false;
      this.uniforms.temporalParams.value.x = 0;
      this.uniforms.temporalParams.value.z = 0;
    }

    const [historyColor, historyMeta] = this.historyTarget.textures;
    const [resolvedColor, resolvedMeta] = this.resolvedTarget.textures;
    if (!resolvedColor || !resolvedMeta || !historyColor || !historyMeta) {
      throw new Error('Cloud render targets must allocate two MRT color attachments.');
    }
    this.historyColorTexNode.value = historyColor;
    this.historyMetaTexNode.value = historyMeta;

    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState);
    renderer.setRenderTarget(this.raymarchTarget);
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
        const pixel = tsl.uvec2(tsl.floor(uvNode.mul(u.targetSize.xy)));
        const pixelPhase = pixel.x.bitAnd(1).add(pixel.x.add(pixel.y).bitAnd(3).mul(2));
        const activeTexel = u.temporalParams.z
          .lessThanEqual(0.5)
          .or(pixelPhase.equal(tsl.uint(u.temporalJitter.w)));

        If(activeTexel, () => {
          const unjitteredNearPt = tsl.getViewPosition(uvNode, float(0.0), u.viewFromClip);
          const unjitteredMidPt = tsl.getViewPosition(uvNode, float(0.5), u.viewFromClip);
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
            const pixF = tsl.floor(uvNode.mul(u.targetSize.xy));
            const bnCoordX = tsl.ivec2(pixF.add(u.blueNoiseWindDt.xy).mod(bnDims));
            const bnCoordY = tsl.ivec2(
              pixF.add(u.blueNoiseWindDt.xy).add(vec2(47, 79)).mod(bnDims),
            );
            const blueX = tsl.textureLoad(tex.blueNoiseNode, bnCoordX, int(0)).r;
            const blueY = tsl.textureLoad(tex.blueNoiseNode, bnCoordY, int(0)).r;
            const jitter = clamp(
              u.temporalJitter.xy.mul(0.32).add(vec2(blueX, blueY).sub(0.5).div(24.0)),
              vec2(-0.25),
              vec2(0.25),
            );
            const jUv = clamp(uvNode.add(jitter.div(u.targetSize.xy)), vec2(0), vec2(1));
            const viewNearPt = tsl.getViewPosition(jUv, float(0.0), u.viewFromClip);
            const viewMidPt = tsl.getViewPosition(jUv, float(0.5), u.viewFromClip);
            const worldOrigin = u.worldFromView.mul(vec4(viewNearPt, 1.0)).xyz;
            const worldDir = tsl.normalize(
              u.worldFromView.mul(vec4(viewMidPt.sub(viewNearPt), 0.0)).xyz,
            );

            const relOrigin = worldOrigin.sub(u.planetOriginRadius.xyz);
            const planetR = u.planetOriginRadius.w;
            const innerR = planetR.add(u.layerBoundsPolicy.x);
            const outer = sphereIntervalTSL(
              relOrigin,
              worldDir,
              planetR.add(u.layerBoundsPolicy.y),
            );
            const inner = sphereIntervalTSL(relOrigin, worldDir, innerR);
            const inside = dot(relOrigin, relOrigin).lessThan(innerR.mul(innerR));
            const startD = max(
              select(
                inside.and(inner.y.greaterThan(max(outer.x, 0.0))),
                inner.y,
                max(outer.x, 0.0),
              ),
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
                const centerDepth = loadSceneDepth(uvNode);
                If(tsl.isBackgroundDepth(centerDepth).not(), () => {
                  const centerForegroundDist = length(
                    tsl.getViewPosition(uvNode, centerDepth, u.viewFromClip).sub(unjitteredNearPt),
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
                            uvNode.add(vec2(ox, oy).mul(invTargetSize)),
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
                              uvNode.add(vec2(ox, oy).mul(invTargetSize)),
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
                                .getViewPosition(uvNode, farthestDepth, u.viewFromClip)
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

            If(pathLen.greaterThan(0.0).and(endD.greaterThan(startD)), () => {
              const steps = clamp(tsl.ceil(pathLen.div(1200.0)), u.fadesSteps.z, u.fadesSteps.w);
              const fineStep = pathLen.div(steps);
              const bnRank = tsl.textureLoad(
                tex.blueNoiseNode,
                tsl.ivec2(pixF.mod(bnDims)),
                int(0),
              ).r;
              const perm = u.temporalJitter.z.mul(5.0).mod(16.0).add(0.5).div(16.0);
              const rayJitter = mix(float(0.22), float(0.78), fract(bnRank.add(perm)));

              const sunDir = u.sunDirIlluminance.xyz.div(
                max(length(u.sunDirIlluminance.xyz), 0.0001),
              );
              const sunStr = min(max(u.sunDirIlluminance.w, 0.0).mul(0.00001), 2.0);
              const sunUp = select(
                tsl.abs(sunDir.y).greaterThan(0.9),
                vec3(1, 0, 0),
                vec3(0, 1, 0),
              );
              const sunTan = tsl.normalize(tsl.cross(sunDir, sunUp));
              const sunBitan = tsl.cross(sunDir, sunTan);
              const coneStepOffsets = buildCloudShadowConeOffsetsTSL(sunDir, sunTan, sunBitan);
              const cosTheta = clamp(dot(worldDir, sunDir), -1.0, 1.0);
              const phase = dualLobePhaseTSL(cosTheta);
              const silverFwd = tsl.pow(max(cosTheta, 0.0), 12.0);
              const thickness = max(u.layerBoundsPolicy.y.sub(u.layerBoundsPolicy.x), 1.0);

              const marchD = startD.add(rayJitter.mul(fineStep)).toVar();
              const fineRec = int(0).toVar();
              const coarseKind = int(0).toVar();
              const transmittance = float(1.0).toVar();
              const radiance = vec3(0).toVar();
              const depthSum = float(0).toVar();
              const weightSum = float(0).toVar();
              const confidence = float(0).toVar();
              const cachedShadow = float(1.0).toVar();
              const shadowValid = int(0).toVar();

              Loop({ start: int(0), end: int(256), type: 'int', condition: '<' }, () => {
                If(marchD.greaterThanEqual(limitEnd).or(transmittance.lessThanEqual(0.02)), () => {
                  Break();
                });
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
                  If(fineRec.greaterThan(0), () => {
                    marchD.addAssign(fineStep);
                    fineRec.subAssign(1);
                    coarseKind.assign(0);
                  })
                    .ElseIf(coarseKind.equal(2), () => {
                      marchD.addAssign(fineStep.mul(3.0));
                    })
                    .Else(() => {
                      marchD.addAssign(fineStep.mul(8.0));
                      coarseKind.assign(1);
                    });
                  Continue();
                });
                If(coarseKind.equal(1), () => {
                  marchD.assign(max(marchD.sub(fineStep.mul(7.0)), startD));
                  fineRec.assign(7);
                  coarseKind.assign(0);
                  Continue();
                });
                If(h.greaterThanEqual(fields.z), () => {
                  If(fineRec.greaterThan(0), () => {
                    marchD.addAssign(fineStep);
                    fineRec.subAssign(1);
                    coarseKind.assign(0);
                  }).Else(() => {
                    marchD.addAssign(fineStep.mul(3.0));
                    coarseKind.assign(2);
                  });
                  Continue();
                });

                const cUv = fract(relPos.xz.mul(invD.mul(0.5)).add(u.detailCurlOffsets.zw));
                const curl = tex.curlNode.sample(cUv).level(float(0)).rg.mul(2.0).sub(1.0);
                const shear = u.windShearContrastSteps.xy.mul(h);
                const baseOff = u.weatherShapeOffsets.zw.add(curl.mul(0.035)).add(shear.mul(invS));
                const sPos = vec3(
                  relPos.x.mul(invS).add(baseOff.x),
                  alt.mul(invS).mul(2.25),
                  relPos.z.mul(invS).add(baseOff.y),
                );
                const shapeVec = tex.shapeNode.sample(sPos).level(float(0));
                const packedS = dot(shapeVec.gba, vec3(0.57, 0.29, 0.14));
                const shape = clamp(
                  mix(shapeVec.r, shapeVec.r.mul(0.82).add(packedS.mul(0.18)), float(0.6)),
                  0.0,
                  1.0,
                );
                const macro = cloudMacroDensityTSL(
                  h,
                  fields,
                  u.fadesSteps.x,
                  u.fadesSteps.y,
                  shape,
                );

                If(macro.y.lessThanEqual(0.0001), () => {
                  If(fineRec.greaterThan(0), () => {
                    marchD.addAssign(fineStep);
                    fineRec.subAssign(1);
                    coarseKind.assign(0);
                  }).Else(() => {
                    marchD.addAssign(fineStep.mul(3.0));
                    coarseKind.assign(2);
                  });
                  Continue();
                });
                If(coarseKind.equal(2), () => {
                  marchD.assign(max(marchD.sub(fineStep.mul(2.0)), startD));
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
                    alt.mul(invD).mul(2.25),
                    relPos.z.mul(invD).add(detOff.y),
                  );
                  const detVec = tex.detailNode.sample(dPos).level(float(0));
                  const detVal = dot(detVec.rgb, vec3(0.57, 0.29, 0.14));
                  eroded.assign(cloudErodeShapeTSL(macro.y, detVal, fields.y, detailWeight));
                });

                const density = macro.x.mul(eroded).mul(u.coverageDensityTypeShadow.y).mul(dFade);
                If(density.greaterThan(0.0001), () => {
                  confidence.assign(max(confidence, clamp(density.mul(1.5), 0.0, 1.0)));
                  const stepT = exp(density.mul(fineStep).mul(-0.00035));
                  const contrib = transmittance.mul(float(1.0).sub(stepT));
                  depthSum.addAssign(marchD.mul(contrib));
                  weightSum.addAssign(contrib);

                  const sunElev = clamp(dot(sunDir, relPos.div(rDist)), 0.0, 1.0);
                  const daylight = clamp(sunStr.mul(1.25), 0.0, 1.0).mul(
                    tsl.smoothstep(0.0, 0.25, sunElev),
                  );
                  If(daylight.greaterThan(0.001).and(shadowValid.equal(0)), () => {
                    const s = evalCloudSelfShadowTSL(
                      u,
                      tex,
                      relPos,
                      coneStepOffsets,
                      planetR,
                      thickness,
                    );
                    cachedShadow.assign(s);
                    shadowValid.assign(1);
                  });

                  const selfShadow = select(daylight.greaterThan(0.001), cachedShadow, float(1.0));
                  const powder = clamp(
                    float(1.0).sub(exp(clamp(density, 0.0, 1.0).mul(-2.0))),
                    0.0,
                    1.0,
                  );
                  const silver = clamp(
                    silverFwd
                      .mul(float(1.0).sub(powder))
                      .mul(tsl.sqrt(clamp(selfShadow, 0.0, 1.0))),
                    0.0,
                    1.0,
                  );
                  const smH = clamp(h, 0.0, 1.0);
                  const smoothH = smH.mul(smH).mul(float(3.0).sub(smH.mul(2.0)));
                  const skyAmb = vec3(4.2, 3.9, 3.6).mul(float(0.35).add(smoothH.mul(0.65)));
                  const gBounce = vec3(0.4, 0.38, 0.34).mul(
                    float(1.0)
                      .sub(smoothH)
                      .mul(float(0.08).add(sunElev.mul(0.12))),
                  );
                  const ambient = skyAmb.add(gBounce).mul(mix(float(0.03), float(1.0), daylight));
                  const directSun = u.sunColorBrightness.rgb
                    .mul(sunStr)
                    .mul(sunElev)
                    .mul(selfShadow)
                    .mul(phase.mul(float(1.0).add(powder.mul(0.3))).add(silver.mul(1.15)));
                  const multi = u.sunColorBrightness.rgb
                    .mul(sunStr)
                    .mul(daylight)
                    .mul(
                      powder
                        .mul(float(1.0).sub(selfShadow))
                        .mul(float(0.35).add(sunElev.mul(0.65)))
                        .mul(0.35),
                    );
                  const lit = ambient
                    .add(directSun)
                    .add(multi)
                    .mul(u.colorTintActive.rgb)
                    .mul(u.sunColorBrightness.w);
                  const contrasted = max(
                    lit.sub(0.18).mul(u.windShearContrastSteps.z).add(0.18),
                    vec3(0),
                  );
                  radiance.addAssign(contrib.mul(contrasted));
                  transmittance.mulAssign(stepT);
                });

                marchD.addAssign(fineStep);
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
              resMeta.assign(vec4(1000.0, 0, 1.0, 0));
            });
          }).Else(() => {
            resMeta.assign(vec4(1000.0, 0, 1.0, 0));
          });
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
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.raymarchTarget.dispose();
    this.resolvedTarget.dispose();
    this.historyTarget.dispose();
    this.raymarchMaterial.dispose();
    this.temporalMaterial?.dispose();
  }
}
