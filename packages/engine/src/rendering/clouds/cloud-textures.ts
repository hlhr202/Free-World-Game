import {
  Data3DTexture,
  DataTexture,
  LinearFilter,
  Matrix4,
  NoColorSpace,
  NodeMaterial,
  RepeatWrapping,
  RGBAFormat,
  type Texture,
  UnsignedByteType,
  Vector4,
  type Node,
  type RenderTarget,
} from 'three/webgpu';
import {
  If,
  abs,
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
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import {
  CLOUD_DETAIL_ATLAS_SPEC,
  CLOUD_SHAPE_ATLAS_SPEC,
  type AssetRegistry,
} from '../../core/asset-registry';
import { cloudMacroDensityTSL, cloudWeatherFieldsTSL } from './cloud-shadow-compute';

export const CLOUD_TEXTURE_PATHS = {
  shapeNoise: '/assets/textures/clouds/shape_noise_atlas_128_rgba8.png',
  detailNoise: '/assets/textures/clouds/detail_noise_atlas_64_rgba8.png',
  weatherBase: '/assets/textures/clouds/weather_base_512_rgba8.png',
  curlNoise: '/assets/textures/clouds/curl_noise_128_rg8.png',
  blueNoise: '/assets/textures/clouds/blue_noise_128_r8.png',
} as const;

export const CLOUD_PLANET_RADIUS_M = 6_360_000;
export const CLOUD_MAX_DISTANCE_M = 130_000;
export const CLOUD_FADE_START_M = 100_000;
export const CLOUD_SHADOW_CONE_OFFSETS: readonly [number, number][] = [
  [0.36237489, 0.932032424],
  [-0.896782822, -0.442470982],
  [0.960144597, -0.279503761],
  [-0.519178667, 0.854665731],
  [-0.194492214, -0.980904062],
  [0.806003679, 0.591910525],
];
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

export function evalCloudSelfShadowTSL(
  u: CloudRaymarchUniforms,
  tex: CloudTextures,
  pos: N3,
  sunDir: N3,
  sunTan: N3,
  sunBitan: N3,
  planetR: NF,
  thickness: NF,
): NF {
  const optD = float(0.0).toVar();
  const invW = u.invScalesDetail.x;
  const invS = u.invScalesDetail.y;
  for (const [c, [ox, oy]] of CLOUD_SHADOW_CONE_OFFSETS.entries()) {
    If(float(c).lessThan(u.windShearContrastSteps.w), () => {
      const cDir = sunDir.mul(0.9984909).add(sunTan.mul(ox).add(sunBitan.mul(oy)).mul(0.054917));
      const sRel = pos.add(cDir.mul((c + 0.5) * 750.0)).sub(u.planetOriginRadius.xyz);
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
            sAlt.mul(invS).mul(2.25),
            sRel.z.mul(invS).add(u.weatherShapeOffsets.w).add(sh.y.mul(invS)),
          );
          const ss = tex.shapeNode.sample(sp).level(float(0)).r;
          const sm = cloudMacroDensityTSL(sH, sf, u.fadesSteps.x, u.fadesSteps.y, ss);
          optD.addAssign(sm.z.mul(u.coverageDensityTypeShadow.y));
        });
      });
    });
  }
  return mix(float(1.0), exp(optD.mul(-0.55)), clamp(u.coverageDensityTypeShadow.w, 0.0, 1.0));
}

export function buildCloudTemporalMaterial(
  u: CloudRaymarchUniforms,
  raymarchTarget: RenderTarget,
  historyTarget: RenderTarget,
  velocityNode: TextureNode | Node<'vec2'> | null,
): NodeMaterial {
  const mat = new NodeMaterial();
  mat.name = 'CloudTemporalResolve';
  const colorOut = property('vec4');
  const metaOut = property('vec4');
  const curColorTex = texture<'vec4'>(raymarchTarget.textures[0]);
  const curMetaTex = texture<'vec4'>(raymarchTarget.textures[1]);
  const histColorTex = texture<'vec4'>(historyTarget.textures[0]);
  const histMetaTex = texture<'vec4'>(historyTarget.textures[1]);
  const velocityTex = velocityNode ? unwrapCloudSampleableTextureNode(velocityNode) : null;

  const temporalFn = Fn(() => {
    const uvNode = uv();
    const maxPixF = u.targetSize.xy.sub(1.0);
    const centerPixF = clamp(floor(uvNode.mul(u.targetSize.xy)), vec2(0.0), maxPixF);
    const centerPix = ivec2(centerPixF);
    const cCol = textureLoad(curColorTex, centerPix, int(0));
    const cMeta = textureLoad(curMetaTex, centerPix, int(0));
    const m1 = vec4(0).toVar();
    const m2 = vec4(0).toVar();
    const nCount = float(0).toVar();
    const accumCol = vec4(0).toVar();
    const accumDepth = float(0).toVar();
    const depthW = float(0).toVar();
    const accumConf = float(0).toVar();
    const accumW = float(0).toVar();

    for (const [ox, oy] of NEIGHBORS_3X3) {
      const np = ivec2(clamp(centerPixF.add(vec2(ox, oy)), vec2(0.0), maxPixF));
      const nMeta = textureLoad(curMetaTex, np, int(0));
      If(nMeta.z.greaterThan(0.5), () => {
        const nCol = textureLoad(curColorTex, np, int(0));
        m1.addAssign(nCol);
        m2.addAssign(nCol.mul(nCol));
        nCount.addAssign(1.0);
        const w = float(ox === 0 && oy === 0 ? 4.0 : ox === 0 || oy === 0 ? 2.0 : 1.0);
        accumCol.addAssign(nCol.mul(w));
        If(nMeta.r.greaterThan(0.0).and(nMeta.r.lessThan(500.0)), () => {
          accumDepth.addAssign(nMeta.r.mul(w));
          depthW.addAssign(w);
        });
        accumConf.addAssign(nMeta.g.mul(w));
        accumW.addAssign(w);
      });
    }

    const hasAccum = accumW.greaterThan(0.001);
    const invN = float(1.0).div(max(nCount, 1.0));
    const meanCol = m1.mul(invN);
    const sigmaCol = sqrt(max(m2.mul(invN).sub(meanCol.mul(meanCol)), vec4(0.0)));
    const slack = vec4(0.015).mul(clamp(meanCol.a.mul(25.0), 0.0, 1.0));
    const boxMin = max(vec4(0.0), meanCol.sub(sigmaCol.mul(1.75)).sub(slack));
    const boxMax = meanCol.add(sigmaCol.mul(1.75)).add(slack);
    const currentCol = select(
      cMeta.z.greaterThan(0.5),
      mix(cCol, accumCol.div(max(accumW, 0.001)), float(0.22)),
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

    If(
      u.temporalParams.x.greaterThan(0.5).and(u.temporalParams.y.greaterThan(0.0)).and(hasAccum),
      () => {
        const viewPt = getViewPosition(uvNode, float(0.5), u.viewFromClip);
        const worldDir = normalize(u.worldFromView.mul(vec4(normalize(viewPt), 0)).xyz);
        const distM = select(hasValidDepth, currentDepthKm.mul(1000.0), float(50000.0));
        const worldPos = u.worldFromView
          .mul(vec4(0, 0, 0, 1))
          .xyz.add(worldDir.mul(distM))
          .sub(vec3(u.blueNoiseWindDt.z, 0.0, u.blueNoiseWindDt.w));
        const prevClip = u.prevClipFromWorld.mul(vec4(worldPos, 1.0));
        If(prevClip.w.greaterThan(0.0001), () => {
          const ndc = prevClip.xy.div(prevClip.w);
          const clipUV = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5)));
          const velFallback = velocityTex
            ? uvNode.sub(velocityTex.sample(uvNode).xy.mul(vec2(0.5, -0.5)))
            : clipUV;
          const histUV = select(hasValidDepth, clipUV, velFallback);
          If(histUV.greaterThanEqual(0.0).all().and(histUV.lessThanEqual(1.0).all()), () => {
            const hCol = histColorTex.sample(histUV);
            const hMeta = histMetaTex.sample(histUV);
            const guard = max(currentDepthKm.mul(0.1), 0.35);
            If(
              abs(hMeta.r.sub(currentDepthKm)).lessThanEqual(guard).or(hasValidDepth.not()),
              () => {
                const clipped = clamp(hCol, boxMin, boxMax);
                const alphaAgree = float(1.0).sub(
                  clamp(abs(currentCol.a.sub(clipped.a)).mul(2.0), 0.0, 1.0),
                );
                const weight = clamp(
                  u.temporalParams.y.mul(max(hMeta.g, 0.25)).mul(alphaAgree),
                  0.0,
                  0.95,
                );
                resolvedCol.assign(mix(currentCol, clipped, weight));
              },
            );
          });
        });
      },
    );

    colorOut.assign(resolvedCol);
    metaOut.assign(vec4(currentDepthKm, currentConf, 1.0, 0.0));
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
  weatherBase: Texture;
  curlNoise: Texture;
  blueNoise: Texture;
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

function makeFallback2D(r = 128, g = 128, b = 128, a = 255): DataTexture {
  const tex = new DataTexture(new Uint8Array([r, g, b, a]), 1, 1, RGBAFormat, UnsignedByteType);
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

function configureCloudTexture2D(tex: Texture): Texture {
  tex.colorSpace = NoColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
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

  private loaded: CloudTextureSet | null = null;
  private loadPromise: Promise<CloudTextureSet> | null = null;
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

  async load(assets: AssetRegistry): Promise<CloudTextureSet> {
    if (this.disposed) throw new Error('CloudTextures has been disposed');
    if (this.loaded) return this.loaded;
    if (this.loadPromise) return this.loadPromise;

    this.loadPromise = Promise.all([
      assets.loadCloudData3D(
        CLOUD_TEXTURE_PATHS.shapeNoise,
        CLOUD_SHAPE_ATLAS_SPEC.gridCols,
        CLOUD_SHAPE_ATLAS_SPEC.gridRows,
        CLOUD_SHAPE_ATLAS_SPEC.tileSize,
        CLOUD_SHAPE_ATLAS_SPEC.padPx,
      ),
      assets.loadCloudData3D(
        CLOUD_TEXTURE_PATHS.detailNoise,
        CLOUD_DETAIL_ATLAS_SPEC.gridCols,
        CLOUD_DETAIL_ATLAS_SPEC.gridRows,
        CLOUD_DETAIL_ATLAS_SPEC.tileSize,
        CLOUD_DETAIL_ATLAS_SPEC.padPx,
      ),
      assets.loadTexture(CLOUD_TEXTURE_PATHS.weatherBase, NoColorSpace),
      assets.loadTexture(CLOUD_TEXTURE_PATHS.curlNoise, NoColorSpace),
      assets.loadTexture(CLOUD_TEXTURE_PATHS.blueNoise, NoColorSpace),
    ]).then(([shapeNoise, detailNoise, weatherBase, curlNoise, blueNoise]) => {
      if (this.disposed) return this.getTextures();
      configureCloudTexture2D(weatherBase);
      configureCloudTexture2D(curlNoise);
      configureCloudTexture2D(blueNoise);

      this.shapeNode.value = shapeNoise;
      this.detailNode.value = detailNoise;
      this.weatherNode.value = weatherBase;
      this.curlNode.value = curlNoise;
      this.blueNoiseNode.value = blueNoise;

      this.loaded = { shapeNoise, detailNoise, weatherBase, curlNoise, blueNoise };
      return this.loaded;
    });

    return this.loadPromise;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.shapeFallback.dispose();
    this.detailFallback.dispose();
    this.weatherFallback.dispose();
    this.curlFallback.dispose();
    this.blueFallback.dispose();
    this.loaded = null;
    this.loadPromise = null;
  }
}
