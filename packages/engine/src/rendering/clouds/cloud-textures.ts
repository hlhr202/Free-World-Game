import {
  Data3DTexture,
  DataTexture,
  LinearFilter,
  Matrix4,
  NoColorSpace,
  NodeMaterial,
  RepeatWrapping,
  RGBAFormat,
  UnsignedByteType,
  Vector4,
  type Node,
} from 'three/webgpu';
import {
  If,
  abs,
  ceil,
  clamp,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  getViewPosition,
  int,
  ivec2,
  length,
  max,
  min,
  mix,
  normalize,
  outputStruct,
  pow,
  property,
  select,
  sqrt,
  texture,
  texture3D,
  textureLoad,
  uint,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import { DEFAULT_CLOUD_PROCEDURAL_NOISE, type CloudProceduralNoise } from '@free-world/shared';
import {
  CLOUD_BLUE_NOISE_MAP_SIZE,
  CLOUD_CURL_MAP_SIZE,
  CLOUD_DETAIL_VOLUME_SIZE,
  CLOUD_SHAPE_VOLUME_SIZE,
  CLOUD_WEATHER_MAP_SIZE,
  sanitizeCloudProceduralNoise,
  serializeCloudProceduralNoiseSignature,
} from '../../workers/cloud-noise-generator';
import {
  CloudNoiseWorkerClient,
  type CloudNoiseWorkerRunOptions,
} from '../../workers/cloud-noise.worker';
import { cloudMacroDensityTSL, cloudWeatherFieldsTSL } from './cloud-shadow-compute';

export const CLOUD_PLANET_RADIUS_M = 6_360_000;
export const CLOUD_MAX_DISTANCE_M = 95_000;
export const CLOUD_FADE_START_M = 58_000;
export const CLOUD_SHADOW_CONE_OFFSETS: readonly [number, number][] = [
  [0.36237489, 0.932032424],
  [-0.896782822, -0.442470982],
  [0.960144597, -0.279503761],
  [-0.519178667, 0.854665731],
  [-0.194492214, -0.980904062],
  [0.806003679, 0.591910525],
];
const CLOUD_SHADOW_CONE_DISTANCES_M: readonly number[] = [
  160.0, 440.0, 960.0, 1850.0, 3100.0, 4600.0,
];
const CLOUD_SHADOW_CONE_WEIGHTS: readonly number[] = [0.55, 0.8, 1.05, 1.25, 1.4, 1.55];
const NEIGHBORS_3X3: readonly [number, number][] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [0, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

type NF = Node<'float'>;
type N2 = Node<'vec2'>;
type N3 = Node<'vec3'>;

const hg = (c: NF, gVal: number): NF => {
  const g = clamp(float(gVal), -0.95, 0.95);
  const g2 = g.mul(g);
  const denom = pow(max(float(1.0).add(g2).sub(g.mul(2.0).mul(c)), 0.0001), 1.5);
  return float(1.0).sub(g2).div(float(12.5663706).mul(denom));
};

export const dualLobePhaseTSL = (c: NF): NF => mix(hg(c, -0.2), hg(c, 0.85), 0.7);

export const sphereIntervalTSL = (origin: N3, dir: N3, radius: NF): N2 => {
  const proj = dot(origin, dir);
  const disc = proj.mul(proj).add(radius.mul(radius)).sub(dot(origin, origin));
  const half = disc.max(0.0).sqrt();
  return select(
    disc.greaterThanEqual(0.0),
    vec2(proj.negate().sub(half), proj.negate().add(half)),
    vec2(1.0, -1.0),
  );
};

export function createCloudRaymarchUniforms() {
  return {
    planetOriginRadius: uniform(new Vector4(0, -CLOUD_PLANET_RADIUS_M, 0, CLOUD_PLANET_RADIUS_M)),
    layerBoundsPolicy: uniform(new Vector4(1350, 4300, CLOUD_MAX_DISTANCE_M, CLOUD_FADE_START_M)),
    coverageDensityTypeShadow: uniform(new Vector4(0.82, 0.62, 0.68, 0.52)),
    fadesSteps: uniform(new Vector4(0.1, 0.32, 32, 128)),
    weatherShapeOffsets: uniform(new Vector4(0, 0, 0, 0)),
    detailCurlOffsets: uniform(new Vector4(0, 0, 0, 0)),
    invScalesDetail: uniform(new Vector4(1 / 30000, 1 / 2800, 1 / 650, 0.6)),
    windShearContrastSteps: uniform(new Vector4(0, 0, 1.35, 5)),
    sunDirIlluminance: uniform(new Vector4(0.5, 0.8, 0.3, 80000)),
    sunColorBrightness: uniform(new Vector4(1, 1, 1, 1.35)),
    moonDirIlluminance: uniform(new Vector4(0, Math.SQRT1_2, -Math.SQRT1_2, 0)),
    moonColorSunElev: uniform(new Vector4(0.48, 0.74, 1.0, 53.3)),
    exposureScale: uniform(1.0),
    colorTintActive: uniform(new Vector4(1, 0.98, 0.94, 1)),
    temporalParams: uniform(new Vector4(0, 0.88, 0, 0.6)),
    temporalJitter: uniform(new Vector4(0, 0, 0, 0)),
    blueNoiseWindDt: uniform(new Vector4(5, 11, 0, 0)),
    targetSize: uniform(new Vector4(1, 1, 1, 1)),
    worldFromView: uniform(new Matrix4()),
    viewFromClip: uniform(new Matrix4()),
    prevClipFromWorld: uniform(new Matrix4()),
  };
}

export type CloudRaymarchUniforms = ReturnType<typeof createCloudRaymarchUniforms>;

export function unwrapCloudSampleableTextureNode(input: Node): TextureNode {
  if ('isTextureNode' in input && input.isTextureNode === true) {
    return input as Node & TextureNode;
  }
  if (
    'node' in input &&
    input.node &&
    typeof input.node === 'object' &&
    'isTextureNode' in input.node
  ) {
    return input.node as Node & TextureNode;
  }
  throw new Error('Expected a TextureNode or swizzled TextureNode channel.');
}

export function buildCloudShadowConeOffsetsTSL(
  sunDir: N3,
  sunTan: N3,
  sunBitan: N3,
): readonly N3[] {
  return CLOUD_SHADOW_CONE_OFFSETS.map(([ox, oy], c) =>
    sunDir
      .mul(0.9984909)
      .add(sunTan.mul(ox).add(sunBitan.mul(oy)).mul(0.054917))
      .mul(CLOUD_SHADOW_CONE_DISTANCES_M[c] ?? (c + 0.5) * 750.0)
      .toVar(),
  );
}

export function evalCloudSelfShadowTSL(
  u: CloudRaymarchUniforms,
  tex: CloudTextures,
  relPos: N3,
  coneStepOffsets: readonly N3[],
  planetR: NF,
  thickness: NF,
): NF {
  const optD = float(0.0).toVar();
  const invW = u.invScalesDetail.x;
  const invS = u.invScalesDetail.y;
  for (const [c, coneOffset] of coneStepOffsets.entries()) {
    const tapWeight = CLOUD_SHADOW_CONE_WEIGHTS[c] ?? 1.0;
    If(float(c).lessThan(u.windShearContrastSteps.w), () => {
      const sRel = relPos.add(coneOffset);
      const sAlt = length(sRel).sub(planetR);
      const sH = sAlt.sub(u.layerBoundsPolicy.x).div(thickness);
      If(sH.greaterThan(0.0).and(sH.lessThan(1.0)), () => {
        const sw = tex.weatherNode
          .sample(fract(sRel.xz.mul(invW).add(u.weatherShapeOffsets.xy)))
          .level(float(0)).rgb;
        const sf = cloudWeatherFieldsTSL(
          sw,
          u.coverageDensityTypeShadow.x,
          u.coverageDensityTypeShadow.z,
        );
        If(sf.x.greaterThan(0.001), () => {
          const sh = u.windShearContrastSteps.xy.mul(sH);
          const sp = vec3(
            sRel.x.mul(invS).add(u.weatherShapeOffsets.z).add(sh.x.mul(invS)),
            sAlt.mul(invS).mul(1.55),
            sRel.z.mul(invS).add(u.weatherShapeOffsets.w).add(sh.y.mul(invS)),
          );
          const ss = tex.shapeNode.sample(sp).level(float(0)).r;
          const sm = cloudMacroDensityTSL(sH, sf, u.fadesSteps.x, u.fadesSteps.y, ss);
          optD.addAssign(sm.z.mul(u.coverageDensityTypeShadow.y).mul(tapWeight));
        });
      });
    });
  }
  return mix(float(1.0), exp(optD.mul(-0.62)), clamp(u.coverageDensityTypeShadow.w, 0.0, 1.0));
}

const SPARSE_2X2_TAPS = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
] as const;

export function buildCloudTemporalMaterial(
  u: CloudRaymarchUniforms,
  curColorTex: TextureNode,
  curMetaTex: TextureNode,
  histColorTex: TextureNode,
  histMetaTex: TextureNode,
): NodeMaterial {
  const mat = new NodeMaterial();
  mat.name = 'CloudTemporalResolve';
  const colorOut = property('vec4');
  const metaOut = property('vec4');

  const temporalFn = Fn(() => {
    const uvNode = uv();
    const maxPixF = max(u.targetSize.xy.sub(1.0), vec2(0.0));
    const centerPixF = clamp(floor(uvNode.mul(u.targetSize.xy)), vec2(0.0), maxPixF);
    const centerPix = ivec2(centerPixF);
    const cCol = vec4(0).toVar();
    const cMeta = vec4(1000.0, 0, 0, 0).toVar();
    const m1 = vec4(0).toVar();
    const m2 = vec4(0).toVar();
    const minCol = vec4(1e6).toVar();
    const maxCol = vec4(0).toVar();
    const nCount = float(0).toVar();
    const accumCol = vec4(0).toVar();
    const accumDepth = float(0).toVar();
    const depthW = float(0).toVar();
    const accumConf = float(0).toVar();
    const accumW = float(0).toVar();

    const sparseMode = u.temporalParams.z.greaterThan(0.5);

    If(sparseMode, () => {
      const sparseSize = ceil(u.targetSize.xy.mul(0.5));
      const maxSparsePix = max(sparseSize.sub(1.0), vec2(0.0));
      const phaseUint = uint(u.temporalJitter.w);
      const phaseOffset = vec2(
        float(phaseUint.bitAnd(uint(1))),
        float(phaseUint.div(uint(2)).bitAnd(uint(1))),
      );
      const centerMod = centerPixF.mod(2.0);
      const isCenterActive = abs(centerMod.x.sub(phaseOffset.x))
        .lessThan(0.25)
        .and(abs(centerMod.y.sub(phaseOffset.y)).lessThan(0.25));
      const baseSparse = floor(centerPixF.sub(phaseOffset).mul(0.5));

      for (const [ox, oy] of SPARSE_2X2_TAPS) {
        const tapSparseF = clamp(baseSparse.add(vec2(ox, oy)), vec2(0.0), maxSparsePix);
        const sp = ivec2(tapSparseF);
        const nMeta = textureLoad(curMetaTex, sp, int(0));
        If(nMeta.z.greaterThan(0.5), () => {
          const nCol = textureLoad(curColorTex, sp, int(0));
          if (ox === 0 && oy === 0) {
            If(isCenterActive, () => {
              cCol.assign(nCol);
              cMeta.assign(nMeta);
            });
          }
          m1.addAssign(nCol);
          m2.addAssign(nCol.mul(nCol));
          minCol.assign(min(minCol, nCol));
          maxCol.assign(max(maxCol, nCol));
          nCount.addAssign(1.0);
          const tapFull = tapSparseF.mul(2.0).add(phaseOffset);
          const distL1 = abs(tapFull.x.sub(centerPixF.x)).add(abs(tapFull.y.sub(centerPixF.y)));
          const w = float(1.0).div(float(1.0).add(distL1));
          accumCol.addAssign(nCol.mul(w));
          If(nMeta.r.greaterThan(0.0).and(nMeta.r.lessThan(500.0)), () => {
            accumDepth.addAssign(nMeta.r.mul(w));
            depthW.addAssign(w);
          });
          accumConf.addAssign(nMeta.g.mul(w));
          accumW.addAssign(w);
        });
      }
    }).Else(() => {
      cCol.assign(textureLoad(curColorTex, centerPix, int(0)));
      cMeta.assign(textureLoad(curMetaTex, centerPix, int(0)));
      for (const [ox, oy] of NEIGHBORS_3X3) {
        const isCenterTap = ox === 0 && oy === 0;
        const np = isCenterTap
          ? centerPix
          : ivec2(clamp(centerPixF.add(vec2(ox, oy)), vec2(0.0), maxPixF));
        const nMeta = isCenterTap ? cMeta : textureLoad(curMetaTex, np, int(0));
        If(nMeta.z.greaterThan(0.5), () => {
          const nCol = isCenterTap ? cCol : textureLoad(curColorTex, np, int(0));
          m1.addAssign(nCol);
          m2.addAssign(nCol.mul(nCol));
          minCol.assign(min(minCol, nCol));
          maxCol.assign(max(maxCol, nCol));
          nCount.addAssign(1.0);
          const w = float(isCenterTap ? 4.0 : ox === 0 || oy === 0 ? 2.0 : 1.0);
          accumCol.addAssign(nCol.mul(w));
          If(nMeta.r.greaterThan(0.0).and(nMeta.r.lessThan(500.0)), () => {
            accumDepth.addAssign(nMeta.r.mul(w));
            depthW.addAssign(w);
          });
          accumConf.addAssign(nMeta.g.mul(w));
          accumW.addAssign(w);
        });
      }
    });

    const hasAccum = accumW.greaterThan(0.001);
    const safeMinCol = select(hasAccum, minCol, vec4(0.0));
    const safeMaxCol = select(hasAccum, maxCol, vec4(0.0));
    const invN = float(1.0).div(max(nCount, 1.0));
    const meanCol = m1.mul(invN);
    const sigmaCol = sqrt(max(m2.mul(invN).sub(meanCol.mul(meanCol)), vec4(0.0)));
    const slack = vec4(0.015).mul(clamp(meanCol.a.mul(25.0), 0.0, 1.0));
    const boxMin = max(vec4(0.0), min(meanCol.sub(sigmaCol.mul(1.75)).sub(slack), safeMinCol));
    const boxMax = max(meanCol.add(sigmaCol.mul(1.75)).add(slack), safeMaxCol);
    const centerActive = cMeta.z.greaterThan(0.5);
    const currentCol = select(
      centerActive,
      cCol,
      select(hasAccum, accumCol.div(accumW), vec4(0)),
    ).toVar();
    const centerHasDepth = cMeta.z
      .greaterThan(0.5)
      .and(cMeta.r.greaterThan(0.0))
      .and(cMeta.r.lessThan(500.0));
    const currentDepthKm = select(
      centerHasDepth,
      cMeta.r,
      select(depthW.greaterThan(0.001), accumDepth.div(depthW), float(1000.0)),
    );
    const hasValidDepth = currentDepthKm.lessThan(500.0);
    const currentConf = select(
      cMeta.z.greaterThan(0.5),
      cMeta.g,
      select(hasAccum, accumConf.div(accumW), float(0)),
    );
    const resolvedCol = currentCol.toVar();
    const resolvedDepthKm = currentDepthKm.toVar();
    const resolvedConf = currentConf.toVar();
    const currentOccluded = select(centerActive, cMeta.w, float(0.0)).toVar();

    If(
      u.temporalParams.x.greaterThan(0.5).and(u.temporalParams.y.greaterThan(0.0)).and(hasAccum),
      () => {
        const viewNearPt = getViewPosition(uvNode, float(0.0), u.viewFromClip);
        const viewMidPt = getViewPosition(uvNode, float(0.5), u.viewFromClip);
        const worldOrigin = u.worldFromView.mul(vec4(viewNearPt, 1.0)).xyz;
        const worldDir = normalize(u.worldFromView.mul(vec4(viewMidPt.sub(viewNearPt), 0.0)).xyz);
        const distM = select(hasValidDepth, currentDepthKm.mul(1000.0), float(50000.0));
        const worldPos = worldOrigin
          .add(worldDir.mul(distM))
          .sub(vec3(u.blueNoiseWindDt.z, 0.0, u.blueNoiseWindDt.w));
        const prevClip = u.prevClipFromWorld.mul(vec4(worldPos, 1.0));
        If(prevClip.w.greaterThan(0.0001), () => {
          const ndc = prevClip.xy.div(prevClip.w);
          const histUV = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5)));
          If(histUV.greaterThanEqual(0.0).all().and(histUV.lessThanEqual(1.0).all()), () => {
            const histPix = ivec2(clamp(floor(histUV.mul(u.targetSize.xy)), vec2(0.0), maxPixF));
            const hMeta = textureLoad(histMetaTex, histPix, int(0));
            const histDeltaTexels = abs(histUV.sub(uvNode)).mul(u.targetSize.xy);
            const isStationaryHist = histDeltaTexels.x
              .lessThan(0.06)
              .and(histDeltaTexels.y.lessThan(0.06));
            const hCol = select(
              isStationaryHist,
              textureLoad(histColorTex, histPix, int(0)),
              histColorTex.sample(histUV),
            );
            const histHasDepth = hMeta.r.greaterThan(0.0).and(hMeta.r.lessThan(500.0));
            const histWasOccluded = hMeta.w.greaterThan(0.5);
            const nowOccluded = currentOccluded.greaterThan(0.5);
            const foregroundDisoccluded = histWasOccluded.and(nowOccluded.not());

            If(sparseMode, () => {
              If(foregroundDisoccluded.not(), () => {
                If(centerActive, () => {
                  const blendWeight = clamp(u.temporalParams.y, 0.0, 0.92);
                  resolvedCol.assign(mix(cCol, hCol, blendWeight));
                  If(hasValidDepth.not().and(histHasDepth), () => {
                    resolvedDepthKm.assign(hMeta.r);
                  });
                }).Else(() => {
                  resolvedCol.assign(hCol);
                  If(histHasDepth, () => {
                    resolvedDepthKm.assign(hMeta.r);
                    resolvedConf.assign(hMeta.g);
                  });
                  currentOccluded.assign(hMeta.w);
                });
              });
            }).Else(() => {
              const guard = max(currentDepthKm.mul(0.2), 0.75);
              const depthMatches = abs(hMeta.r.sub(currentDepthKm))
                .lessThanEqual(guard)
                .or(hasValidDepth.not())
                .or(histHasDepth.not());
              If(depthMatches.and(foregroundDisoccluded.not()), () => {
                const panSlack = vec4(0.035);
                const activeMin = max(vec4(0.0), min(boxMin, cCol).sub(panSlack));
                const activeMax = max(boxMax, cCol).add(panSlack);
                const clipped = clamp(hCol, activeMin, activeMax);
                const alphaAgree = float(1.0).sub(
                  clamp(abs(cCol.a.sub(clipped.a)).mul(0.5), 0.0, 0.55),
                );
                const activeWeight = clamp(u.temporalParams.y.mul(alphaAgree), 0.0, 0.9);
                resolvedCol.assign(mix(cCol, clipped, activeWeight));
              });
            });
          });
        });
      },
    );

    colorOut.assign(resolvedCol);
    metaOut.assign(vec4(resolvedDepthKm, resolvedConf, 1.0, currentOccluded));
    return vec4(0);
  });

  mat.colorNode = temporalFn();
  mat.outputNode = outputStruct(colorOut, metaOut);
  mat.needsUpdate = true;
  return mat;
}

export interface CloudTextureSet {
  shapeNoise: Data3DTexture;
  detailNoise: Data3DTexture;
  weatherBase: DataTexture;
  curlNoise: DataTexture;
  blueNoise: DataTexture;
}

export type CloudNoiseBuildStatus = 'idle' | 'building' | 'error';

export interface CloudNoiseBuildState {
  readonly status: CloudNoiseBuildStatus;
  readonly lastBuildTimeMs: number | null;
  readonly error: string | null;
}

function createCloudVolume3DTexture(data: Uint8Array, size: number): Data3DTexture {
  const tex = new Data3DTexture(data, size, size, size);
  tex.format = RGBAFormat;
  tex.type = UnsignedByteType;
  tex.colorSpace = NoColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.wrapR = RepeatWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function createCloudMap2DTexture(data: Uint8Array, size: number): DataTexture {
  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.colorSpace = NoColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function makeFallback3D(size = 2, r = 128, g = 128, b = 128, a = 128): Data3DTexture {
  const count = size * size * size;
  const data = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = a;
  }
  return createCloudVolume3DTexture(data, size);
}

function makeFallback2D(r = 128, g = 128, b = 128, a = 255): DataTexture {
  return createCloudMap2DTexture(new Uint8Array([r, g, b, a]), 1);
}

export class CloudTextures {
  readonly shapeFallback: Data3DTexture;
  readonly detailFallback: Data3DTexture;
  readonly weatherFallback: DataTexture;
  readonly curlFallback: DataTexture;
  readonly blueFallback: DataTexture;

  readonly shapeNode: TextureNode;
  readonly detailNode: TextureNode;
  readonly weatherNode: TextureNode;
  readonly curlNode: TextureNode;
  readonly blueNoiseNode: TextureNode;

  private readonly workerClient = new CloudNoiseWorkerClient();
  private readonly stateListeners = new Set<(state: CloudNoiseBuildState) => void>();
  private readonly updatedListeners = new Set<() => void>();
  private loaded: CloudTextureSet | null = null;
  private activeSignature: string | null = null;
  private activeGeneration = 0;
  private inFlightPromise: Promise<CloudTextureSet> | null = null;
  private inFlightSignature: string | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingConfig: CloudProceduralNoise | null = null;
  private buildState: CloudNoiseBuildState = {
    status: 'idle',
    lastBuildTimeMs: null,
    error: null,
  };
  private disposed = false;

  constructor() {
    this.shapeFallback = makeFallback3D(2, 160, 128, 128, 128);
    this.detailFallback = makeFallback3D(2, 128, 128, 128, 128);
    this.weatherFallback = makeFallback2D(180, 128, 200, 255);
    this.curlFallback = makeFallback2D(128, 128, 0, 255);
    this.blueFallback = makeFallback2D(128, 128, 128, 255);

    this.shapeNode = texture3D(this.shapeFallback);
    this.detailNode = texture3D(this.detailFallback);
    this.weatherNode = texture<'vec4'>(this.weatherFallback);
    this.curlNode = texture<'vec4'>(this.curlFallback);
    this.blueNoiseNode = texture<'vec4'>(this.blueFallback);
  }

  isReady(): boolean {
    return this.loaded !== null;
  }

  getTextures(): CloudTextureSet {
    if (this.loaded) return this.loaded;
    return {
      shapeNoise: this.shapeFallback,
      detailNoise: this.detailFallback,
      weatherBase: this.weatherFallback,
      curlNoise: this.curlFallback,
      blueNoise: this.blueFallback,
    };
  }

  getBuildState(): CloudNoiseBuildState {
    return this.buildState;
  }

  subscribeBuildState(listener: (state: CloudNoiseBuildState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.buildState);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribeTexturesUpdated(listener: () => void): () => void {
    this.updatedListeners.add(listener);
    return () => {
      this.updatedListeners.delete(listener);
    };
  }

  scheduleRebuild(config: Partial<CloudProceduralNoise>, debounceMs = 160): void {
    if (this.disposed) return;
    const sanitized = sanitizeCloudProceduralNoise(config);
    const nextSig = serializeCloudProceduralNoiseSignature(sanitized);
    if (this.loaded && this.activeSignature === nextSig && this.buildState.status === 'idle') {
      return;
    }
    this.pendingConfig = sanitized;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(
      () => {
        this.debounceTimer = null;
        const target = this.pendingConfig;
        this.pendingConfig = null;
        if (target && !this.disposed) {
          void this.generate(target);
        }
      },
      Math.max(0, debounceMs),
    );
  }

  async generate(
    rawConfig: Partial<CloudProceduralNoise> = DEFAULT_CLOUD_PROCEDURAL_NOISE,
    options?: CloudNoiseWorkerRunOptions,
  ): Promise<CloudTextureSet> {
    if (this.disposed) throw new Error('CloudTextures has been disposed');
    const config = sanitizeCloudProceduralNoise(rawConfig);
    const signature = serializeCloudProceduralNoiseSignature(config);

    if (this.loaded && this.activeSignature === signature) {
      return this.loaded;
    }
    if (this.inFlightPromise && this.inFlightSignature === signature) {
      return this.inFlightPromise;
    }

    const generation = ++this.activeGeneration;
    this.inFlightSignature = signature;
    this.updateBuildState({
      status: 'building',
      lastBuildTimeMs: this.buildState.lastBuildTimeMs,
      error: null,
    });

    const promise = this.workerClient
      .run(config, options)
      .then((res) => {
        if (this.disposed || generation !== this.activeGeneration) {
          return this.getTextures();
        }
        if (this.loaded) {
          this.loaded.shapeNoise.image.data = res.shape128;
          this.loaded.shapeNoise.needsUpdate = true;
          this.loaded.detailNoise.image.data = res.detail64;
          this.loaded.detailNoise.needsUpdate = true;
          this.loaded.weatherBase.image.data = res.weather512;
          this.loaded.weatherBase.needsUpdate = true;
          this.loaded.curlNoise.image.data = res.curl128;
          this.loaded.curlNoise.needsUpdate = true;
          this.loaded.blueNoise.image.data = res.blue128;
          this.loaded.blueNoise.needsUpdate = true;
        } else {
          const shapeNoise = createCloudVolume3DTexture(res.shape128, CLOUD_SHAPE_VOLUME_SIZE);
          const detailNoise = createCloudVolume3DTexture(res.detail64, CLOUD_DETAIL_VOLUME_SIZE);
          const weatherBase = createCloudMap2DTexture(res.weather512, CLOUD_WEATHER_MAP_SIZE);
          const curlNoise = createCloudMap2DTexture(res.curl128, CLOUD_CURL_MAP_SIZE);
          const blueNoise = createCloudMap2DTexture(res.blue128, CLOUD_BLUE_NOISE_MAP_SIZE);

          this.shapeNode.value = shapeNoise;
          this.detailNode.value = detailNoise;
          this.weatherNode.value = weatherBase;
          this.curlNode.value = curlNoise;
          this.blueNoiseNode.value = blueNoise;
          this.loaded = { shapeNoise, detailNoise, weatherBase, curlNoise, blueNoise };
        }

        this.activeSignature = res.configSignature;
        this.inFlightPromise = null;
        this.inFlightSignature = null;
        this.updateBuildState({
          status: 'idle',
          lastBuildTimeMs: res.buildTimeMs,
          error: null,
        });
        for (const listener of this.updatedListeners) listener();
        return this.getTextures();
      })
      .catch((err) => {
        if (this.inFlightSignature === signature) {
          this.inFlightPromise = null;
          this.inFlightSignature = null;
        }
        if (!this.disposed && !options?.signal?.aborted && generation === this.activeGeneration) {
          const message = err instanceof Error ? err.message : String(err);
          this.updateBuildState({
            status: 'error',
            lastBuildTimeMs: this.buildState.lastBuildTimeMs,
            error: message,
          });
        }
        throw err;
      });

    this.inFlightPromise = promise;
    return promise;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.workerClient.dispose();
    if (this.loaded) {
      this.loaded.shapeNoise.dispose();
      this.loaded.detailNoise.dispose();
      this.loaded.weatherBase.dispose();
      this.loaded.curlNoise.dispose();
      this.loaded.blueNoise.dispose();
    }
    this.shapeFallback.dispose();
    this.detailFallback.dispose();
    this.weatherFallback.dispose();
    this.curlFallback.dispose();
    this.blueFallback.dispose();
    this.stateListeners.clear();
    this.updatedListeners.clear();
    this.loaded = null;
    this.inFlightPromise = null;
    this.inFlightSignature = null;
  }

  private updateBuildState(next: CloudNoiseBuildState): void {
    this.buildState = next;
    for (const listener of this.stateListeners) listener(next);
  }
}
