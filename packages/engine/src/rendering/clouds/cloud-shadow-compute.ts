import {
  Break,
  Fn,
  If,
  Loop,
  clamp,
  dot,
  exp,
  float,
  fract,
  globalId,
  int,
  max,
  min,
  mix,
  pow,
  select,
  smoothstep,
  storageTexture,
  texture,
  textureStore,
  uniform,
  vec2,
  vec3,
  vec4,
  computeKernel,
} from 'three/tsl';
import {
  LinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  StorageTexture,
  UnsignedByteType,
  Vector3,
  Vector4,
  type Node,
  type WebGPURenderer,
} from 'three/webgpu';
import type { ResolvedQualityPolicy } from '../quality';
import { RENDER_STAGES, tagRenderStageResource } from '../render-stage-profiler';
import type { CloudTextures } from './cloud-textures';
import { cloudSampleCoordinates, type CloudWeatherState } from './cloud-weather';

type NF = Node<'float'>;
type N3 = Node<'vec3'>;
type N4 = Node<'vec4'>;

export const CLOUD_SHADOW_FOOTPRINT_EXTENT_M = 16_384;
const CLOUD_SHADOW_MAX_RAY_DISTANCE_M = 160_000;
const CLOUD_SHADOW_EXTINCTION_PER_M = 0.00032;

export const cloudWeatherFieldsTSL = Fn(
  ([weather, authoredCoverage, authoredCloudType]: [N3, NF, NF]): N4 => {
    const bw = clamp(weather, vec3(0), vec3(1));
    const centeredTypeVar = bw.g.sub(0.5).mul(0.2);
    const cloudType = clamp(clamp(authoredCloudType, 0, 1).add(centeredTypeVar), 0, 1);
    const cov = clamp(authoredCoverage, 0, 1);
    const linearizedWeather = pow(clamp(bw.r.div(0.46), float(0.0), float(1.0)), float(0.45));
    const threshold = clamp(float(1.0).sub(cov).mul(1.04), float(0.0), float(0.96));
    const feather = mix(float(0.32), float(0.18), cov);
    const covMask = select(
      cov.greaterThan(0.001),
      smoothstep(threshold, min(threshold.add(feather), float(1.0)), linearizedWeather),
      float(0.0),
    );
    const heightScale = clamp(mix(float(0.62), float(1.0), bw.b), 0.5, 1.0);
    const erosionScale = mix(float(0.65), float(1.25), bw.b);
    return vec4(covMask, cloudType, heightScale, erosionScale);
  },
);

export const cloudMacroDensityTSL = Fn(
  ([normalizedHeight, weatherFields, baseFade, topFade, shape]: [NF, N4, NF, NF, NF]): N4 => {
    const boundedType = clamp(weatherFields.y, 0.0, 1.0);
    const cumulusBlend = smoothstep(float(0.3), float(1.0), boundedType);
    const shortening = float(1.0)
      .sub(clamp(shape, 0.0, 1.0))
      .mul(cumulusBlend)
      .mul(0.35);
    const colHeightScale = max(weatherFields.z, 0.001).mul(float(1.0).sub(shortening));
    const localH = normalizedHeight.div(max(colHeightScale, 0.001));
    const h = clamp(localH, 0.0, 1.0);

    const bBase = max(baseFade, 0.001);
    const bTop = max(topFade, 0.001);
    const stratus = smoothstep(float(0.0), bBase.mul(0.65), h).mul(
      float(1.0).sub(smoothstep(float(1.0).sub(bTop.mul(1.65)), float(1.0), h)),
    );
    const stratocumulus = smoothstep(float(0.0), bBase, h).mul(
      float(1.0).sub(smoothstep(float(1.0).sub(bTop.mul(1.15)), float(1.0), h)),
    );
    const cumulus = smoothstep(float(0.0), bBase.mul(1.4), h).mul(
      float(1.0).sub(smoothstep(float(1.0).sub(bTop.mul(0.68)), float(1.0), h)),
    );
    const lowLayer = mix(stratus, stratocumulus, smoothstep(float(0.0), float(0.5), boundedType));
    const vertical = mix(lowLayer, cumulus, cumulusBlend);
    const domeTaper = smoothstep(float(0.24), float(0.95), h).mul(
      mix(float(0.1), float(0.36), cumulusBlend),
    );
    const baseTaper = float(1.0)
      .sub(smoothstep(float(0.0), bBase.mul(1.4), h))
      .mul(0.12);
    const coverageAtHeight = clamp(weatherFields.x.sub(domeTaper).sub(baseTaper), 0.0, 1.0);
    const edge = clamp(
      float(1.0).sub(coverageAtHeight.mul(0.88)).add(float(1.0).sub(vertical).mul(0.3)),
      0.0,
      0.96,
    );
    const shapedCov = select(
      coverageAtHeight.greaterThan(0.001).and(vertical.greaterThan(0.0)),
      smoothstep(edge, min(edge.add(0.36), float(1.0)), clamp(shape, 0.0, 1.0)),
      float(0.0),
    );
    return vec4(vertical, shapedCov, vertical.mul(shapedCov), localH);
  },
);

export const cloudErodeShapeTSL = Fn(
  ([shapeMask, detail, cloudType, detailWeight]: [NF, NF, NF, NF]): NF => {
    const erosion = mix(float(0.08), float(0.28), clamp(cloudType, 0.0, 1.0)).mul(
      clamp(detailWeight, 0.0, 1.0),
    );
    const edgeMask = float(1.0).sub(
      smoothstep(float(0.45), float(0.9), clamp(shapeMask, 0.0, 1.0)),
    );
    return clamp(shapeMask.sub(clamp(detail, 0.0, 1.0).mul(erosion).mul(edgeMask)), 0.0, 1.0);
  },
);

export interface CloudShadowProjection {
  valid: boolean;
  basisX: Vector3;
  basisY: Vector3;
  basisZ: Vector3;
  origin: Vector3;
  footprintExtentM: number;
}

export function computeCloudShadowProjection(
  sunDirection: Vector3,
  levelOrigin = new Vector3(0, 0, 0),
): CloudShadowProjection {
  const basisZ = sunDirection.clone();
  const lenSq = basisZ.lengthSq();
  if (!Number.isFinite(lenSq) || lenSq <= 1e-10) {
    return {
      valid: false,
      basisX: new Vector3(1, 0, 0),
      basisY: new Vector3(0, 0, 1),
      basisZ: new Vector3(0, 1, 0),
      origin: levelOrigin.clone(),
      footprintExtentM: CLOUD_SHADOW_FOOTPRINT_EXTENT_M,
    };
  }
  basisZ.divideScalar(Math.sqrt(lenSq));
  if (basisZ.y <= 0.02) {
    return {
      valid: false,
      basisX: new Vector3(1, 0, 0),
      basisY: new Vector3(0, 0, 1),
      basisZ,
      origin: levelOrigin.clone(),
      footprintExtentM: CLOUD_SHADOW_FOOTPRINT_EXTENT_M,
    };
  }
  const ref = Math.abs(basisZ.y) < 0.999 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const basisX = new Vector3().crossVectors(ref, basisZ).normalize();
  const basisY = new Vector3().crossVectors(basisZ, basisX).normalize();
  return {
    valid: true,
    basisX,
    basisY,
    basisZ,
    origin: levelOrigin.clone(),
    footprintExtentM: CLOUD_SHADOW_FOOTPRINT_EXTENT_M,
  };
}

export class CloudShadowCompute {
  readonly storageTexture: StorageTexture;

  private readonly uOriginExtent = uniform(new Vector4(0, 0, 0, CLOUD_SHADOW_FOOTPRINT_EXTENT_M));
  private readonly uBasisX = uniform(new Vector3(1, 0, 0));
  private readonly uBasisY = uniform(new Vector3(0, 0, 1));
  private readonly uBasisZ = uniform(new Vector3(0, 1, 0));
  private readonly uShellScales = uniform(new Vector4(1350, 4300, 1 / 30000, 1 / 2800));
  private readonly uSourceProfile = uniform(new Vector4(0.82, 0.62, 0.68, 0.1));
  private readonly uSourceOffsets = uniform(new Vector4(0, 0, 0, 0));
  private readonly uSourceFades = uniform(new Vector4(0.1, 0.32, 2, 0));
  private readonly uTargetProfile = uniform(new Vector4(0.82, 0.62, 0.68, 0.1));
  private readonly uTargetOffsets = uniform(new Vector4(0, 0, 0, 0));
  private readonly uTargetFades = uniform(new Vector4(0.1, 0.32, 2, 0));
  private readonly uTransitionOptical = uniform(
    new Vector4(1, CLOUD_SHADOW_EXTINCTION_PER_M, 0.42, 0.8),
  );
  private readonly uShadowControl = uniform(new Vector4(0.82, 24, 512, 1));
  private readonly uSampleActive = uniform(1.0);

  private readonly computeNode: ReturnType<typeof computeKernel>;
  private readonly samplerNode: ReturnType<typeof texture<'vec4'>>;
  private currentResolution = 512;
  private framesSinceDispatch = 0;
  private hasDispatched = false;
  private lastTransitionSerial = -1;
  private disposed = false;

  constructor(textures: CloudTextures) {
    this.storageTexture = new StorageTexture(512, 512);
    this.storageTexture.name = 'CloudShadowTransmittanceMap';
    this.storageTexture.format = RGBAFormat;
    this.storageTexture.type = UnsignedByteType;
    this.storageTexture.colorSpace = NoColorSpace;
    this.storageTexture.wrapS = RepeatWrapping;
    this.storageTexture.wrapT = RepeatWrapping;
    this.storageTexture.minFilter = LinearFilter;
    this.storageTexture.magFilter = LinearFilter;
    this.storageTexture.generateMipmaps = false;
    this.storageTexture.needsUpdate = true;

    this.samplerNode = texture<'vec4'>(this.storageTexture);

    const sampleProfileDensity = Fn(
      ([worldPos, normH, profile, offsets, fades, prefilterR]: [N3, NF, N4, N4, N4, NF]): NF => {
        const weatherUv = fract(worldPos.xz.mul(this.uShellScales.z).add(offsets.xy));
        const weatherSample = textures.weatherNode.sample(weatherUv).level(float(0)).rgb;
        const fields = cloudWeatherFieldsTSL(weatherSample, profile.x, profile.z);
        const densityOut = float(0).toVar();

        If(fields.x.greaterThan(0.0).and(normH.lessThan(fields.z)), () => {
          const invS = this.uShellScales.w;
          const shapeUv = worldPos.xz.mul(invS).add(offsets.zw);
          const centerPos = vec3(shapeUv.x, worldPos.y.mul(invS).mul(1.55), shapeUv.y);
          const centerShape = textures.shapeNode.sample(centerPos).level(float(0)).r;
          const shapeSum = centerShape.toVar();

          If(prefilterR.greaterThan(0.0), () => {
            const sx0 = textures.shapeNode
              .sample(centerPos.add(vec3(prefilterR.negate(), 0, 0)))
              .level(float(0)).r;
            const sx1 = textures.shapeNode
              .sample(centerPos.add(vec3(prefilterR, 0, 0)))
              .level(float(0)).r;
            const sz0 = textures.shapeNode
              .sample(centerPos.add(vec3(0, 0, prefilterR.negate())))
              .level(float(0)).r;
            const sz1 = textures.shapeNode
              .sample(centerPos.add(vec3(0, 0, prefilterR)))
              .level(float(0)).r;
            shapeSum.assign(shapeSum.add(sx0).add(sx1).add(sz0).add(sz1).mul(0.2));
          });

          const macro = cloudMacroDensityTSL(normH, fields, fades.x, fades.y, shapeSum);
          densityOut.assign(clamp(macro.z.mul(max(profile.y, 0.0)), 0.0, 4.0));
        });

        return densityOut;
      },
    );

    const kernelFn = Fn(() => {
      const res = this.uShadowControl.z;
      const gx = float(globalId.x);
      const gy = float(globalId.y);
      If(gx.lessThan(res).and(gy.lessThan(res)), () => {
        const outTransmittance = float(1.0).toVar();
        const active = this.uShadowControl.w.greaterThanEqual(0.5);
        const hasClouds = this.uSourceProfile.x
          .greaterThan(0.0)
          .or(this.uTargetProfile.x.greaterThan(0.0));
        const hasStrength = this.uTransitionOptical.z.greaterThan(0.0);

        If(active.and(hasClouds).and(hasStrength), () => {
          const uv = vec2(gx.add(0.5), gy.add(0.5)).div(res);
          const localXY = uv.sub(0.5).mul(this.uOriginExtent.w);
          const footprintPos = this.uOriginExtent.xyz
            .add(this.uBasisX.mul(localXY.x))
            .add(this.uBasisY.mul(localXY.y));

          const baseH = this.uShellScales.x;
          const topH = this.uShellScales.y;
          const thickness = max(topH.sub(baseH), 1.0);
          const sinElev = max(this.uBasisZ.y, 0.001);
          const rayStart = footprintPos.add(this.uBasisZ.mul(baseH.div(sinElev)));
          const rayDist = min(thickness.div(sinElev), float(CLOUD_SHADOW_MAX_RAY_DISTANCE_M));
          const steps = clamp(this.uShadowControl.y, 1.0, 64.0);
          const stepLen = rayDist.div(steps);
          const prefilterR = this.uShadowControl.x.mul(this.uSourceFades.z).div(128.0);
          const progress = clamp(this.uTransitionOptical.x, 0.0, 1.0);

          const opticalDepth = float(0.0).toVar();
          Loop({ start: int(0), end: int(64), type: 'int', condition: '<' }, ({ i }) => {
            If(float(i).greaterThanEqual(steps), () => {
              Break();
            });
            const worldPos = rayStart.add(this.uBasisZ.mul(float(i).add(0.5).mul(stepLen)));
            const normH = clamp(worldPos.y.sub(baseH).div(thickness), 0.0, 1.0);

            const density = float(0.0).toVar();
            If(progress.lessThanEqual(0.0), () => {
              density.assign(
                sampleProfileDensity(
                  worldPos,
                  normH,
                  this.uSourceProfile,
                  this.uSourceOffsets,
                  this.uSourceFades,
                  prefilterR,
                ),
              );
            })
              .ElseIf(progress.greaterThanEqual(1.0), () => {
                density.assign(
                  sampleProfileDensity(
                    worldPos,
                    normH,
                    this.uTargetProfile,
                    this.uTargetOffsets,
                    this.uTargetFades,
                    prefilterR,
                  ),
                );
              })
              .Else(() => {
                const dSrc = sampleProfileDensity(
                  worldPos,
                  normH,
                  this.uSourceProfile,
                  this.uSourceOffsets,
                  this.uSourceFades,
                  prefilterR,
                );
                const dDst = sampleProfileDensity(
                  worldPos,
                  normH,
                  this.uTargetProfile,
                  this.uTargetOffsets,
                  this.uTargetFades,
                  prefilterR,
                );
                density.assign(mix(dSrc, dDst, progress));
              });

            opticalDepth.addAssign(density.mul(stepLen));
          });

          const softnessExt = float(1.0).sub(clamp(this.uShadowControl.x, 0.0, 1.0).mul(0.25));
          const physical = exp(
            opticalDepth
              .negate()
              .mul(this.uTransitionOptical.y)
              .mul(clamp(this.uTransitionOptical.z, 0.0, 1.0))
              .mul(softnessExt),
          );
          const opacity = pow(
            clamp(float(1.0).sub(physical), 0.0, 1.0),
            clamp(this.uTransitionOptical.w, 0.05, 4.0),
          );
          outTransmittance.assign(clamp(float(1.0).sub(opacity), 0.0, 1.0));
        });

        textureStore(
          storageTexture(this.storageTexture),
          globalId.xy,
          vec4(outTransmittance, outTransmittance, outTransmittance, 1.0),
        ).toWriteOnly();
      });
    });

    this.computeNode = computeKernel(kernelFn(), [8, 8, 1]);
    tagRenderStageResource(this.computeNode, RENDER_STAGES.cloudShadowCompute);
  }

  sampleCloudShadow(worldPosNode: N3): NF {
    const sampleFn = Fn(([wPos]: [N3]): NF => {
      const delta = wPos.sub(this.uOriginExtent.xyz);
      const localUV = vec2(dot(delta, this.uBasisX), dot(delta, this.uBasisY))
        .div(this.uOriginExtent.w)
        .add(0.5);
      const sampled = this.samplerNode.sample(localUV).r;
      return mix(float(1.0), sampled, this.uSampleActive);
    });
    return sampleFn(worldPosNode);
  }

  update(
    renderer: WebGPURenderer,
    sunDirection: Vector3,
    weather: CloudWeatherState,
    progress: number,
    quality: ResolvedQualityPolicy,
    elapsedSeconds: number,
  ): void {
    if (this.disposed) return;

    const shadowPolicy = quality.cloudShadows;
    if (!shadowPolicy.enabled) {
      this.uSampleActive.value = 0.0;
      this.uShadowControl.value.w = 0.0;
      return;
    }

    const projection = computeCloudShadowProjection(sunDirection);
    if (!projection.valid) {
      this.uSampleActive.value = 0.0;
      this.uShadowControl.value.w = 0.0;
      return;
    }

    const targetRes = Math.max(64, shadowPolicy.mapSize);
    let forceDispatch =
      !this.hasDispatched || this.lastTransitionSerial !== weather.transitionSerial;
    if (targetRes !== this.currentResolution) {
      this.currentResolution = targetRes;
      this.storageTexture.setSize(targetRes, targetRes, 1);
      this.storageTexture.needsUpdate = true;
      forceDispatch = true;
    }

    this.uSampleActive.value = 1.0;
    this.uOriginExtent.value.set(
      projection.origin.x,
      projection.origin.y,
      projection.origin.z,
      projection.footprintExtentM,
    );
    this.uBasisX.value.copy(projection.basisX);
    this.uBasisY.value.copy(projection.basisY);
    this.uBasisZ.value.copy(projection.basisZ);

    const src = weather.source;
    const dst = weather.target;
    const srcCoords = cloudSampleCoordinates(src, [0, 0], elapsedSeconds);
    const dstCoords = cloudSampleCoordinates(dst, [0, 0], elapsedSeconds);

    const baseH = Math.min(src.baseHeightM, dst.baseHeightM);
    const topH = Math.max(src.topHeightM, dst.topHeightM);
    this.uShellScales.value.set(baseH, topH, 1 / src.weatherScaleM, 1 / src.shapeScaleM);
    this.uSourceProfile.value.set(
      src.coverage,
      src.density,
      src.cloudTypeMix,
      src.baseFadeFraction,
    );
    this.uSourceOffsets.value.set(
      srcCoords.weather[0],
      srcCoords.weather[1],
      srcCoords.shape[0],
      srcCoords.shape[1],
    );
    const prefilterRadius = quality.tier === 'high' ? 3 : 2;
    this.uSourceFades.value.set(src.baseFadeFraction, src.topFadeFraction, prefilterRadius, 0);

    this.uTargetProfile.value.set(
      dst.coverage,
      dst.density,
      dst.cloudTypeMix,
      dst.baseFadeFraction,
    );
    this.uTargetOffsets.value.set(
      dstCoords.weather[0],
      dstCoords.weather[1],
      dstCoords.shape[0],
      dstCoords.shape[1],
    );
    this.uTargetFades.value.set(dst.baseFadeFraction, dst.topFadeFraction, prefilterRadius, 0);

    const t = Math.min(1, Math.max(0, progress));
    const lerp = (a: number, b: number) => a + (b - a) * t;
    const strength = Math.min(
      1,
      Math.max(0, lerp(src.groundShadowStrength, dst.groundShadowStrength)),
    );
    const contrast = Math.min(
      4,
      Math.max(0.05, lerp(src.groundShadowContrast, dst.groundShadowContrast)),
    );
    const softness = Math.min(
      1,
      Math.max(0, lerp(src.groundShadowSoftness, dst.groundShadowSoftness)),
    );

    this.uTransitionOptical.value.set(t, CLOUD_SHADOW_EXTINCTION_PER_M, strength, contrast);
    this.uShadowControl.value.set(softness, shadowPolicy.steps, targetRes, 1.0);

    this.framesSinceDispatch += 1;
    if (forceDispatch || this.framesSinceDispatch >= shadowPolicy.updateIntervalFrames) {
      const groups = Math.ceil(targetRes / 8);
      void renderer.compute(this.computeNode, [groups, groups, 1]);
      this.framesSinceDispatch = 0;
      this.hasDispatched = true;
      this.lastTransitionSerial = weather.transitionSerial;
    }
  }

  markDirty(): void {
    this.hasDispatched = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.storageTexture.dispose();
  }
}
