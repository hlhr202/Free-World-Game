import {
  DataArrayTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three/webgpu';

export const SEDIMENT_TEXTURE_SIZE = 512;
export const SEDIMENT_LAYER_COUNT = 3;
export const SEDIMENT_MIP_LEVEL_COUNT = 10;

export const SEDIMENT_LAYER_NAMES = ['CoastalSand', 'RiverPebble', 'SiltMud'] as const;

export interface SedimentPbrMipLevel {
  width: number;
  height: number;
  depth: number;
  albedoSrgb: Uint8Array;
  normalRoughnessLinear: Uint8Array;
}

export interface SedimentPbrTextureBundle {
  albedoArray: DataArrayTexture;
  normalRoughnessArray: DataArrayTexture;
  mips: readonly SedimentPbrMipLevel[];
  dispose: () => void;
}

const TAU = Math.PI * 2;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function linearToSrgbByte(linear: number): number {
  const c = clamp01(linear);
  const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(clamp01(srgb) * 255);
}

function srgbByteToLinear(byte: number): number {
  const s = byte / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function hashPeriodic2D(ix: number, iy: number, period: number, seed: number): number {
  const px = ((ix % period) + period) % period;
  const py = ((iy % period) + period) % period;
  let h =
    (seed ^
      Math.imul(px, 0x85ebca6b) ^
      Math.imul(py, 0xc2b2ae35) ^
      Math.imul(period, 0x27d4eb2f)) >>>
    0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function periodicValueNoise(u: number, v: number, period: number, seed: number): number {
  const gx = u * period;
  const gy = v * period;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = hashPeriodic2D(x0, y0, period, seed);
  const n10 = hashPeriodic2D(x0 + 1, y0, period, seed);
  const n01 = hashPeriodic2D(x0, y0 + 1, period, seed);
  const n11 = hashPeriodic2D(x0 + 1, y0 + 1, period, seed);
  const a = n00 + (n10 - n00) * sx;
  const b = n01 + (n11 - n01) * sx;
  return a + (b - a) * sy;
}

function periodicFbm(u: number, v: number, basePeriod: number, seed: number): number {
  const a = periodicValueNoise(u, v, basePeriod, seed);
  const b = periodicValueNoise(u, v, basePeriod * 2, seed ^ 0x13579bdf);
  const c = periodicValueNoise(u, v, basePeriod * 4, seed ^ 0x2468ace1);
  return a * 0.56 + b * 0.3 + c * 0.14;
}

function periodicVoronoiPebble(
  u: number,
  v: number,
  cells: number,
  seed: number,
): { edgeDist: number; centerDist: number; cellTone: number; cellHue: number } {
  const gx = u * cells;
  const gy = v * cells;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);

  let d1 = 1e9;
  let d2 = 1e9;
  let bestTone = 0.5;
  let bestHue = 0.5;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      const cy = iy + dy;
      const jx = 0.14 + 0.72 * hashPeriodic2D(cx, cy, cells, seed);
      const jy = 0.14 + 0.72 * hashPeriodic2D(cx, cy, cells, seed ^ 0x51ed270b);
      const px = cx + jx;
      const py = cy + jy;
      const vx = px - gx;
      const vy = py - gy;
      const d = Math.hypot(vx, vy);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        bestTone = hashPeriodic2D(cx, cy, cells, seed ^ 0x9e3779b9);
        bestHue = hashPeriodic2D(cx, cy, cells, seed ^ 0x7feb352d);
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return { edgeDist: Math.max(0, d2 - d1), centerDist: d1, cellTone: bestTone, cellHue: bestHue };
}

function computeNormalsFromHeight(
  heightField: Float32Array,
  roughField: Float32Array,
  size: number,
  heightScale: number,
  outNormalRough: Uint8Array,
  layerByteOffset: number,
): void {
  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    const yPrev = ((y - 1) & mask) * size;
    const yCurr = y * size;
    const yNext = ((y + 1) & mask) * size;
    for (let x = 0; x < size; x++) {
      const xPrev = (x - 1) & mask;
      const xNext = (x + 1) & mask;
      const hL = heightField[yCurr + xPrev] ?? 0;
      const hR = heightField[yCurr + xNext] ?? 0;
      const hD = heightField[yPrev + x] ?? 0;
      const hU = heightField[yNext + x] ?? 0;
      const dx = (hR - hL) * heightScale;
      const dy = (hU - hD) * heightScale;
      const invLen = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const nx = -dx * invLen;
      const ny = -dy * invLen;
      const nz = invLen;
      const idx = yCurr + x;
      const outOff = layerByteOffset + idx * 4;
      outNormalRough[outOff] = Math.round(clamp01(nx * 0.5 + 0.5) * 255);
      outNormalRough[outOff + 1] = Math.round(clamp01(ny * 0.5 + 0.5) * 255);
      outNormalRough[outOff + 2] = Math.round(clamp01(nz * 0.5 + 0.5) * 255);
      outNormalRough[outOff + 3] = Math.round(clamp01(roughField[idx] ?? 0.7) * 255);
    }
  }
}

function bakeCoastalSandLayer(
  size: number,
  albedoOut: Uint8Array,
  normalRoughOut: Uint8Array,
  layerOffset: number,
): void {
  const pixelCount = size * size;
  const heightField = new Float32Array(pixelCount);
  const roughField = new Float32Array(pixelCount);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const warp = periodicFbm(u, v, 8, 0x11223344) * 0.45;
      const phase = (u * 7.0 + v * 2.0 + warp) * TAU;
      const asymmetricRipple = 0.5 + 0.36 * Math.sin(phase) + 0.14 * Math.sin(phase * 2.0 - 0.65);
      const microDrift = periodicFbm(u, v, 16, 0x55667788);
      const grain = hashPeriodic2D(x, y, size, 0x99aabbcc);
      const quartzSparkle = grain > 0.94 ? 1.0 : 0.0;

      const h = asymmetricRipple * 0.65 + microDrift * 0.25 + grain * 0.1;
      heightField[idx] = h;
      roughField[idx] = clamp01(0.84 - quartzSparkle * 0.22 + (microDrift - 0.5) * 0.12);

      const shade = 0.86 + asymmetricRipple * 0.18 + (grain - 0.5) * 0.09 + quartzSparkle * 0.08;
      const r = 0.48 * shade;
      const g = 0.41 * shade;
      const b = 0.28 * shade;
      const o = layerOffset + idx * 4;
      albedoOut[o] = linearToSrgbByte(r);
      albedoOut[o + 1] = linearToSrgbByte(g);
      albedoOut[o + 2] = linearToSrgbByte(b);
      albedoOut[o + 3] = 255;
    }
  }
  computeNormalsFromHeight(heightField, roughField, size, 3.2, normalRoughOut, layerOffset);
}

function bakeRiverPebbleLayer(
  size: number,
  albedoOut: Uint8Array,
  normalRoughOut: Uint8Array,
  layerOffset: number,
): void {
  const pixelCount = size * size;
  const heightField = new Float32Array(pixelCount);
  const roughField = new Float32Array(pixelCount);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;

      const coarse = periodicVoronoiPebble(u, v, 14, 0x2a4c6e81);
      const medium = periodicVoronoiPebble(u, v, 28, 0x3b5d7f93);
      const sandNoise = periodicFbm(u, v, 32, 0x71c9e245);

      const coarseMask = clamp01((coarse.edgeDist - 0.05) / 0.22);
      const coarseDome =
        coarseMask * Math.sqrt(Math.max(0.01, 1.0 - Math.min(1, coarse.centerDist * 1.35)));
      const medMask = clamp01((medium.edgeDist - 0.05) / 0.24);
      const medDome =
        medMask * Math.sqrt(Math.max(0.01, 1.0 - Math.min(1, medium.centerDist * 1.35)));

      const useCoarse = coarseDome >= medDome * 0.72;
      const stoneHeight = useCoarse ? coarseDome : medDome * 0.75;
      const tone = useCoarse ? coarse.cellTone : medium.cellTone;
      const hue = useCoarse ? coarse.cellHue : medium.cellHue;
      const creviceMask = clamp01(stoneHeight * 2.1);

      heightField[idx] = stoneHeight * 0.85 + sandNoise * 0.15;
      roughField[idx] = clamp01(0.46 + (1.0 - creviceMask) * 0.34 + (tone - 0.5) * 0.14);

      const baseLum = 0.16 + tone * 0.2;
      const warmShift = (hue - 0.5) * 0.08;
      const stoneR = baseLum * (1.02 + warmShift);
      const stoneG = baseLum * (0.98 + warmShift * 0.35);
      const stoneB = baseLum * (0.93 - warmShift);

      const creviceR = 0.11 + sandNoise * 0.07;
      const creviceG = 0.1 + sandNoise * 0.06;
      const creviceB = 0.08 + sandNoise * 0.045;

      const ao = 0.55 + 0.45 * creviceMask;
      const r = (creviceR + (stoneR - creviceR) * creviceMask) * ao;
      const g = (creviceG + (stoneG - creviceG) * creviceMask) * ao;
      const b = (creviceB + (stoneB - creviceB) * creviceMask) * ao;

      const o = layerOffset + idx * 4;
      albedoOut[o] = linearToSrgbByte(r);
      albedoOut[o + 1] = linearToSrgbByte(g);
      albedoOut[o + 2] = linearToSrgbByte(b);
      albedoOut[o + 3] = 255;
    }
  }
  computeNormalsFromHeight(heightField, roughField, size, 6.2, normalRoughOut, layerOffset);
}

function bakeSiltMudLayer(
  size: number,
  albedoOut: Uint8Array,
  normalRoughOut: Uint8Array,
  layerOffset: number,
): void {
  const pixelCount = size * size;
  const heightField = new Float32Array(pixelCount);
  const roughField = new Float32Array(pixelCount);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const broad = periodicFbm(u, v, 6, 0x41a2b3c4);
      const siltPores = periodicFbm(u, v, 24, 0x82d4e5f6);
      const organicSpeck = hashPeriodic2D(x, y, size, 0x61728394);
      const gentleRipple = 0.5 + 0.5 * Math.sin((u * 3.0 - v * 4.0 + broad * 0.8) * TAU);

      const h = broad * 0.48 + siltPores * 0.34 + gentleRipple * 0.18;
      heightField[idx] = h;
      roughField[idx] = clamp01(0.52 + siltPores * 0.22 - broad * 0.08);

      const shade = 0.78 + broad * 0.26 + (organicSpeck - 0.5) * 0.08;
      const r = 0.145 * shade;
      const g = 0.132 * shade;
      const b = 0.094 * shade;
      const o = layerOffset + idx * 4;
      albedoOut[o] = linearToSrgbByte(r);
      albedoOut[o + 1] = linearToSrgbByte(g);
      albedoOut[o + 2] = linearToSrgbByte(b);
      albedoOut[o + 3] = 255;
    }
  }
  computeNormalsFromHeight(heightField, roughField, size, 2.4, normalRoughOut, layerOffset);
}

function downsampleSedimentMip(prev: SedimentPbrMipLevel): SedimentPbrMipLevel {
  const nextW = Math.max(1, prev.width >> 1);
  const nextH = Math.max(1, prev.height >> 1);
  const depth = prev.depth;
  const albedoSrgb = new Uint8Array(nextW * nextH * depth * 4);
  const normalRoughnessLinear = new Uint8Array(nextW * nextH * depth * 4);

  const prevLayerStride = prev.width * prev.height * 4;
  const nextLayerStride = nextW * nextH * 4;

  for (let layer = 0; layer < depth; layer++) {
    const pBase = layer * prevLayerStride;
    const nBase = layer * nextLayerStride;
    for (let y = 0; y < nextH; y++) {
      const y0 = y * 2;
      const y1 = Math.min(prev.height - 1, y0 + 1);
      for (let x = 0; x < nextW; x++) {
        const x0 = x * 2;
        const x1 = Math.min(prev.width - 1, x0 + 1);
        const o00 = pBase + (y0 * prev.width + x0) * 4;
        const o10 = pBase + (y0 * prev.width + x1) * 4;
        const o01 = pBase + (y1 * prev.width + x0) * 4;
        const o11 = pBase + (y1 * prev.width + x1) * 4;

        let linR = 0;
        let linG = 0;
        let linB = 0;
        let avgNx = 0;
        let avgNy = 0;
        let avgNz = 0;
        let avgRough = 0;

        for (const off of [o00, o10, o01, o11]) {
          linR += srgbByteToLinear(prev.albedoSrgb[off] ?? 0);
          linG += srgbByteToLinear(prev.albedoSrgb[off + 1] ?? 0);
          linB += srgbByteToLinear(prev.albedoSrgb[off + 2] ?? 0);
          avgNx += ((prev.normalRoughnessLinear[off] ?? 128) / 255) * 2 - 1;
          avgNy += ((prev.normalRoughnessLinear[off + 1] ?? 128) / 255) * 2 - 1;
          avgNz += ((prev.normalRoughnessLinear[off + 2] ?? 255) / 255) * 2 - 1;
          avgRough += (prev.normalRoughnessLinear[off + 3] ?? 180) / 255;
        }

        const outOff = nBase + (y * nextW + x) * 4;
        albedoSrgb[outOff] = linearToSrgbByte(linR * 0.25);
        albedoSrgb[outOff + 1] = linearToSrgbByte(linG * 0.25);
        albedoSrgb[outOff + 2] = linearToSrgbByte(linB * 0.25);
        albedoSrgb[outOff + 3] = 255;

        const mx = avgNx * 0.25;
        const my = avgNy * 0.25;
        const mz = avgNz * 0.25;
        const mLen = Math.hypot(mx, my, mz);
        const invLen = mLen > 1e-5 ? 1 / mLen : 1;
        const toksvigVar = Math.max(0, 1 - mLen) * 0.35;
        const filteredRough = Math.sqrt(clamp01((avgRough * 0.25) ** 2 + toksvigVar));

        normalRoughnessLinear[outOff] = Math.round(clamp01(mx * invLen * 0.5 + 0.5) * 255);
        normalRoughnessLinear[outOff + 1] = Math.round(clamp01(my * invLen * 0.5 + 0.5) * 255);
        normalRoughnessLinear[outOff + 2] = Math.round(clamp01(mz * invLen * 0.5 + 0.5) * 255);
        normalRoughnessLinear[outOff + 3] = Math.round(clamp01(filteredRough) * 255);
      }
    }
  }

  return { width: nextW, height: nextH, depth, albedoSrgb, normalRoughnessLinear };
}

let cachedSedimentMips: readonly SedimentPbrMipLevel[] | null = null;

export function bakeSedimentPbrMips(): readonly SedimentPbrMipLevel[] {
  if (cachedSedimentMips) return cachedSedimentMips;

  const size = SEDIMENT_TEXTURE_SIZE;
  const layerBytes = size * size * 4;
  const albedoSrgb = new Uint8Array(layerBytes * SEDIMENT_LAYER_COUNT);
  const normalRoughnessLinear = new Uint8Array(layerBytes * SEDIMENT_LAYER_COUNT);

  bakeCoastalSandLayer(size, albedoSrgb, normalRoughnessLinear, 0);
  bakeRiverPebbleLayer(size, albedoSrgb, normalRoughnessLinear, layerBytes);
  bakeSiltMudLayer(size, albedoSrgb, normalRoughnessLinear, layerBytes * 2);

  const mips: SedimentPbrMipLevel[] = [
    { width: size, height: size, depth: SEDIMENT_LAYER_COUNT, albedoSrgb, normalRoughnessLinear },
  ];
  let current = mips[0];
  while (current && (current.width > 1 || current.height > 1)) {
    const next = downsampleSedimentMip(current);
    mips.push(next);
    current = next;
  }
  cachedSedimentMips = mips;
  return mips;
}

export function createSedimentPbrArrayTextures(): SedimentPbrTextureBundle {
  const mips = bakeSedimentPbrMips();
  const base = mips[0];
  if (!base) {
    throw new Error('Failed to bake base sediment PBR mip level.');
  }

  const albedoArray = new DataArrayTexture(
    new Uint8Array(base.albedoSrgb),
    base.width,
    base.height,
    base.depth,
  );
  albedoArray.format = RGBAFormat;
  albedoArray.type = UnsignedByteType;
  albedoArray.colorSpace = SRGBColorSpace;
  albedoArray.wrapS = RepeatWrapping;
  albedoArray.wrapT = RepeatWrapping;
  albedoArray.minFilter = LinearMipmapLinearFilter;
  albedoArray.magFilter = LinearFilter;
  albedoArray.generateMipmaps = true;
  albedoArray.flipY = false;
  albedoArray.unpackAlignment = 1;
  albedoArray.needsUpdate = true;

  const normalRoughnessArray = new DataArrayTexture(
    new Uint8Array(base.normalRoughnessLinear),
    base.width,
    base.height,
    base.depth,
  );
  normalRoughnessArray.format = RGBAFormat;
  normalRoughnessArray.type = UnsignedByteType;
  normalRoughnessArray.colorSpace = NoColorSpace;
  normalRoughnessArray.wrapS = RepeatWrapping;
  normalRoughnessArray.wrapT = RepeatWrapping;
  normalRoughnessArray.minFilter = LinearMipmapLinearFilter;
  normalRoughnessArray.magFilter = LinearFilter;
  normalRoughnessArray.generateMipmaps = true;
  normalRoughnessArray.flipY = false;
  normalRoughnessArray.unpackAlignment = 1;
  normalRoughnessArray.needsUpdate = true;

  return {
    albedoArray,
    normalRoughnessArray,
    mips,
    dispose: () => {
      albedoArray.dispose();
      normalRoughnessArray.dispose();
    },
  };
}
