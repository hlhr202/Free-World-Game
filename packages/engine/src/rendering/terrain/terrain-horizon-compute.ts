import {
  Break,
  Fn,
  If,
  Loop,
  clamp,
  computeKernel,
  float,
  floor,
  fract,
  globalId,
  int,
  ivec2,
  length,
  max,
  mix,
  storageTexture,
  textureLoad,
  textureStore,
  uniform,
  vec2,
  vec4,
} from 'three/tsl';
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  RGBAFormat,
  StorageTexture,
  Vector3,
  Vector4,
  type DataTexture,
  type Node,
  type WebGPURenderer,
} from 'three/webgpu';
import type { TerrainMaterial as TerrainMaterialConfig } from '@free-world/shared';
import { RENDER_STAGES, tagRenderStageResource } from '../render-stage-profiler';
import type { TexVec4 } from './terrain-hex-sampling';

export function toRgba8FromBuffer(
  src: Float32Array | Uint8Array,
  sampleCount: number,
  defaultChannels: [number, number, number, number],
): Uint8Array {
  const out = new Uint8Array(sampleCount * 4);
  if (src instanceof Uint8Array && src.length === sampleCount * 4) {
    out.set(src);
    return out;
  }
  const stride = src.length >= sampleCount * 4 ? 4 : src.length >= sampleCount * 3 ? 3 : 1;
  const scale = src instanceof Uint8Array ? 1 : 255;
  for (let i = 0; i < sampleCount; i++) {
    const o = i * 4;
    if (stride === 1) {
      const v = Math.round(Math.min(1, Math.max(0, (src[i] ?? 0) / (scale === 1 ? 255 : 1))) * 255);
      out[o] = defaultChannels[0];
      out[o + 1] = v;
      out[o + 2] = defaultChannels[2];
      out[o + 3] = defaultChannels[3];
    } else {
      const s = i * stride;
      out[o] = Math.round(Math.min(255, Math.max(0, (src[s] ?? 0) * scale)));
      out[o + 1] = Math.round(Math.min(255, Math.max(0, (src[s + 1] ?? 0) * scale)));
      out[o + 2] = Math.round(Math.min(255, Math.max(0, (src[s + 2] ?? 0) * scale)));
      out[o + 3] =
        stride === 4
          ? Math.round(Math.min(255, Math.max(0, (src[s + 3] ?? 0) * scale)))
          : defaultChannels[3];
    }
  }
  return out;
}

const linearToSrgbByte = (v: number): number => {
  const c = Math.min(1, Math.max(0, v));
  return Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
};

export function synthesizeMacroRgba8(
  semanticRgba: Uint8Array,
  sampleCount: number,
  cfg: TerrainMaterialConfig,
  sedimentRgba?: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(sampleCount * 4);
  const {
    grass: g0,
    dirt: d0,
    rock: r0,
    damp: m0,
    coastalSand: s0,
    riverPebble: p0,
    siltMud: u0,
  } = cfg.macroSurface;
  const hasSediment = sedimentRgba !== undefined && sedimentRgba.length >= sampleCount * 4;
  for (let i = 0; i < sampleCount; i++) {
    const o = i * 4;
    const [wg, wd, wr, ww] = [
      (semanticRgba[o] ?? 255) / 255,
      (semanticRgba[o + 1] ?? 0) / 255,
      (semanticRgba[o + 2] ?? 0) / 255,
      (semanticRgba[o + 3] ?? 0) / 255,
    ];
    const inv = 1 / Math.max(wg + wd + wr + ww, 1e-4);
    const sedBlend = hasSediment ? (sedimentRgba[o + 3] ?? 0) / 255 : 0;
    const ws = hasSediment ? (sedimentRgba[o] ?? 0) / 255 : 0;
    const wp = hasSediment ? (sedimentRgba[o + 1] ?? 0) / 255 : 0;
    const wu = hasSediment ? (sedimentRgba[o + 2] ?? 0) / 255 : 0;
    const sedInv = sedBlend > 1e-4 ? 1 / Math.max(ws + wp + wu, 1e-4) : 0;
    for (const channel of [0, 1, 2] as const) {
      const baseLin =
        (wg * g0.colorLinear[channel] +
          wd * d0.colorLinear[channel] +
          wr * r0.colorLinear[channel] +
          ww * m0.colorLinear[channel]) *
        inv;
      const sedLin =
        sedBlend > 1e-4
          ? (ws * s0.colorLinear[channel] +
              wp * p0.colorLinear[channel] +
              wu * u0.colorLinear[channel]) *
            sedInv
          : baseLin;
      const lin = baseLin + (sedLin - baseLin) * sedBlend;
      out[o + channel] = linearToSrgbByte(lin);
    }
    const baseRough =
      (wg * g0.roughness + wd * d0.roughness + wr * r0.roughness + ww * m0.roughness) * inv;
    const sedRough =
      sedBlend > 1e-4
        ? (ws * s0.roughness + wp * p0.roughness + wu * u0.roughness) * sedInv
        : baseRough;
    const rough = baseRough + (sedRough - baseRough) * sedBlend;
    out[o + 3] = Math.round(Math.min(1, Math.max(0, rough)) * 255);
  }
  return out;
}

export const HORIZON_SHADOW_MAP_SIZE = 512;
const WORKGROUP_XY = 8;
const HORIZON_RAYMARCH_STEP_COUNT = 112;
const SUN_REBAKE_MIN_DIRECTION_DELTA_SQ = 1.6e-7;

export class TerrainHorizonShadowCompute {
  readonly storageTexture: StorageTexture;

  private readonly uDomain = uniform(new Vector4(-800, -800, 1600, 1600));
  private readonly uHeightGrid = uniform(new Vector4(513, 513, 512, 3.125));
  private readonly uSunDir = uniform(new Vector3(0.45, 0.8, 0.38));
  private readonly computeNode: ReturnType<typeof computeKernel>;
  private readonly lastBakedSunDir = new Vector3(0, -1, 0);
  private terrainDirty = true;
  private hasHeightfield = false;
  private disposed = false;

  constructor(heightTexNode: TexVec4) {
    this.storageTexture = new StorageTexture(HORIZON_SHADOW_MAP_SIZE, HORIZON_SHADOW_MAP_SIZE);
    this.storageTexture.type = HalfFloatType;
    this.storageTexture.format = RGBAFormat;
    this.storageTexture.colorSpace = NoColorSpace;
    this.storageTexture.minFilter = LinearFilter;
    this.storageTexture.magFilter = LinearFilter;
    this.storageTexture.wrapS = ClampToEdgeWrapping;
    this.storageTexture.wrapT = ClampToEdgeWrapping;
    this.storageTexture.generateMipmaps = false;

    const uDomain = this.uDomain;
    const uHeightGrid = this.uHeightGrid;
    const uSunDir = this.uSunDir;

    const sampleBilinearH = Fn(([xz]: [Node<'vec2'>]): Node<'float'> => {
      const gridPos = clamp(xz.sub(uDomain.xy).div(uDomain.zw), vec2(0.0), vec2(1.0)).mul(
        uHeightGrid.z,
      );
      const maxC = vec2(uHeightGrid.x.sub(1.0), uHeightGrid.y.sub(1.0));
      const base = floor(gridPos);
      const f = fract(gridPos);
      const ld = (ox: number, oz: number) =>
        textureLoad(heightTexNode, ivec2(clamp(base.add(vec2(ox, oz)), vec2(0.0), maxC)), int(0)).r;
      return mix(mix(ld(0, 0), ld(1, 0), f.x), mix(ld(0, 1), ld(1, 1), f.x), f.y);
    });

    const kernel = Fn(() => {
      const gx = int(globalId.x);
      const gy = int(globalId.y);
      If(
        gx.lessThan(int(HORIZON_SHADOW_MAP_SIZE)).and(gy.lessThan(int(HORIZON_SHADOW_MAP_SIZE))),
        () => {
          const uv = vec2(float(gx).add(0.5), float(gy).add(0.5)).div(
            float(HORIZON_SHADOW_MAP_SIZE),
          );
          const baseXZ = uDomain.xy.add(uv.mul(uDomain.zw));
          const groundH = sampleBilinearH(baseXZ);

          const horizLen = max(length(uSunDir.xz), 0.001);
          const dirXZ = uSunDir.xz.div(horizLen);
          const sunSlope = max(uSunDir.y, 0.0).div(horizLen);
          const domMin = uDomain.xy;
          const domMax = uDomain.xy.add(uDomain.zw);

          const bestShadowY = float(-2048.0).toVar();
          const bestHalfPen = float(0.8).toVar();
          const stepF = float(0.0).toVar();

          Loop(
            { start: int(0), end: int(HORIZON_RAYMARCH_STEP_COUNT), type: 'int', condition: '<' },
            () => {
              const distM = float(14.0).add(stepF.mul(10.8)).add(stepF.mul(stepF).mul(0.028));
              const sampleXZ = baseXZ.add(dirXZ.mul(distM));
              const outOfDomain = sampleXZ.x
                .lessThan(domMin.x)
                .or(sampleXZ.x.greaterThan(domMax.x))
                .or(sampleXZ.y.lessThan(domMin.y))
                .or(sampleXZ.y.greaterThan(domMax.y));
              const minNeededH = groundH.add(distM.mul(sunSlope));
              If(outOfDomain.or(minNeededH.greaterThan(295.0)), () => {
                Break();
              });
              const hSample = sampleBilinearH(sampleXZ);
              const selfClearance = float(0.45).add(float(20.0).div(distM.add(10.0)));
              const candShadowY = hSample.sub(distM.mul(sunSlope)).sub(selfClearance);
              If(candShadowY.greaterThan(bestShadowY), () => {
                bestShadowY.assign(candShadowY);
                bestHalfPen.assign(float(0.68).add(distM.mul(0.008)));
              });
              stepF.addAssign(1.0);
            },
          );

          textureStore(
            storageTexture(this.storageTexture),
            globalId.xy,
            vec4(bestShadowY, bestHalfPen, groundH, float(1.0)),
          ).toWriteOnly();
        },
      );
    });

    this.computeNode = computeKernel(kernel(), [WORKGROUP_XY, WORKGROUP_XY, 1]);
    tagRenderStageResource(this.computeNode, RENDER_STAGES.terrainHorizonCompute);
  }

  markTerrainUpdated(
    domainOrigin: readonly [number, number],
    domainExtent: readonly [number, number],
    samplesPerAxis: number,
    _heightTex: DataTexture,
  ): void {
    const quads = Math.max(1, samplesPerAxis - 1);
    this.uDomain.value.set(domainOrigin[0], domainOrigin[1], domainExtent[0], domainExtent[1]);
    this.uHeightGrid.value.set(samplesPerAxis, samplesPerAxis, quads, domainExtent[0] / quads);
    this.hasHeightfield = true;
    this.terrainDirty = true;
  }

  update(renderer: WebGPURenderer, sunDirection: Vector3, sunHorizonVisibility: number): boolean {
    if (this.disposed || !this.hasHeightfield || sunHorizonVisibility <= 0.001) return false;
    const deltaSq = this.lastBakedSunDir.distanceToSquared(sunDirection);
    if (!this.terrainDirty && deltaSq < SUN_REBAKE_MIN_DIRECTION_DELTA_SQ) return false;
    this.uSunDir.value.copy(sunDirection);
    this.lastBakedSunDir.copy(sunDirection);
    this.terrainDirty = false;
    const groups = Math.ceil(HORIZON_SHADOW_MAP_SIZE / WORKGROUP_XY);
    void renderer.compute(this.computeNode, [groups, groups, 1]);
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.computeNode.dispose();
    this.storageTexture.dispose();
  }
}
