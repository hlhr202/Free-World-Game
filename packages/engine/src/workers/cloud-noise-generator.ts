import { DEFAULT_CLOUD_PROCEDURAL_NOISE, type CloudProceduralNoise } from '@free-world/shared';

export const CLOUD_SHAPE_VOLUME_SIZE = 128;
export const CLOUD_DETAIL_VOLUME_SIZE = 64;
export const CLOUD_WEATHER_MAP_SIZE = 512;
export const CLOUD_CURL_MAP_SIZE = 128;
export const CLOUD_BLUE_NOISE_MAP_SIZE = 128;

const INV_SQRT2 = Math.SQRT1_2;

const GRAD3_X = new Float32Array([
  INV_SQRT2,
  -INV_SQRT2,
  INV_SQRT2,
  -INV_SQRT2,
  INV_SQRT2,
  -INV_SQRT2,
  INV_SQRT2,
  -INV_SQRT2,
  0,
  0,
  0,
  0,
  INV_SQRT2,
  -INV_SQRT2,
  0,
  0,
]);
const GRAD3_Y = new Float32Array([
  INV_SQRT2,
  INV_SQRT2,
  -INV_SQRT2,
  -INV_SQRT2,
  0,
  0,
  0,
  0,
  INV_SQRT2,
  -INV_SQRT2,
  INV_SQRT2,
  -INV_SQRT2,
  INV_SQRT2,
  INV_SQRT2,
  -INV_SQRT2,
  -INV_SQRT2,
]);
const GRAD3_Z = new Float32Array([
  0,
  0,
  0,
  0,
  INV_SQRT2,
  INV_SQRT2,
  -INV_SQRT2,
  -INV_SQRT2,
  INV_SQRT2,
  INV_SQRT2,
  -INV_SQRT2,
  -INV_SQRT2,
  0,
  0,
  INV_SQRT2,
  -INV_SQRT2,
]);

const GRAD2_X = new Float32Array(16);
const GRAD2_Y = new Float32Array(16);
for (let i = 0; i < 16; i++) {
  const angle = (i / 16) * Math.PI * 2;
  GRAD2_X[i] = Math.cos(angle);
  GRAD2_Y[i] = Math.sin(angle);
}

export interface GeneratedCloudNoiseTextures {
  readonly shape128: Uint8Array;
  readonly detail64: Uint8Array;
  readonly weather512: Uint8Array;
  readonly curl128: Uint8Array;
  readonly blue128: Uint8Array;
  readonly buildTimeMs: number;
  readonly configSignature: string;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function clampRange(value: number, min: number, max: number): number {
  return value <= min ? min : value >= max ? max : value;
}

function smoothstep01(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function remap01(value: number, inMin: number, inMax: number): number {
  return clamp01((value - inMin) / Math.max(1e-5, inMax - inMin));
}

function applyContrastCurve(value01: number, contrast: number, pivot = 0.5): number {
  const shifted = clamp01((value01 - pivot) * contrast + pivot);
  return shifted * shifted * (3 - 2 * shifted) * 0.4 + shifted * 0.6;
}

function hashUint32(input: number): number {
  let v = input >>> 0;
  v = (v ^ (v >>> 16)) >>> 0;
  v = Math.imul(v, 0x7feb352d) >>> 0;
  v = (v ^ (v >>> 15)) >>> 0;
  v = Math.imul(v, 0x846ca68b) >>> 0;
  return (v ^ (v >>> 16)) >>> 0;
}

function hashLattice3(x: number, y: number, z: number, seed: number): number {
  return hashUint32(
    (seed ^ Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f)) >>> 0,
  );
}

function hashUnit3(x: number, y: number, z: number, seed: number): number {
  return hashLattice3(x, y, z, seed) / 4294967295.0;
}

export function sanitizeCloudProceduralNoise(
  config?: Partial<CloudProceduralNoise>,
): CloudProceduralNoise {
  const base = DEFAULT_CLOUD_PROCEDURAL_NOISE;
  if (!config) {
    return { ...base };
  }
  return {
    seed: Number.isFinite(config.seed)
      ? Math.max(0, Math.trunc(config.seed ?? base.seed)) >>> 0
      : base.seed,
    shapePerlinWeight: Number.isFinite(config.shapePerlinWeight)
      ? clampRange(config.shapePerlinWeight ?? base.shapePerlinWeight, 0, 1)
      : base.shapePerlinWeight,
    billowContrast: Number.isFinite(config.billowContrast)
      ? clampRange(config.billowContrast ?? base.billowContrast, 0.5, 2.5)
      : base.billowContrast,
    detailCrispness: Number.isFinite(config.detailCrispness)
      ? clampRange(config.detailCrispness ?? base.detailCrispness, 0.4, 2.2)
      : base.detailCrispness,
    weatherCellFrequency: Number.isFinite(config.weatherCellFrequency)
      ? Math.round(clampRange(config.weatherCellFrequency ?? base.weatherCellFrequency, 2, 8))
      : base.weatherCellFrequency,
    curlTurbulence: Number.isFinite(config.curlTurbulence)
      ? clampRange(config.curlTurbulence ?? base.curlTurbulence, 0, 2.5)
      : base.curlTurbulence,
  };
}

export function serializeCloudProceduralNoiseSignature(config: CloudProceduralNoise): string {
  const s = sanitizeCloudProceduralNoise(config);
  return [
    s.seed,
    s.shapePerlinWeight.toFixed(4),
    s.billowContrast.toFixed(4),
    s.detailCrispness.toFixed(4),
    s.weatherCellFrequency,
    s.curlTurbulence.toFixed(4),
  ].join(':');
}

interface PeriodicGradientGrid3D {
  readonly period: number;
  readonly stride: number;
  readonly gx: Float32Array;
  readonly gy: Float32Array;
  readonly gz: Float32Array;
}

function createPeriodicGradientGrid3D(period: number, seed: number): PeriodicGradientGrid3D {
  const stride = period + 1;
  const total = stride * stride * stride;
  const gx = new Float32Array(total);
  const gy = new Float32Array(total);
  const gz = new Float32Array(total);

  for (let z = 0; z <= period; z++) {
    const wz = z === period ? 0 : z;
    for (let y = 0; y <= period; y++) {
      const wy = y === period ? 0 : y;
      for (let x = 0; x <= period; x++) {
        const wx = x === period ? 0 : x;
        const gIdx = hashLattice3(wx, wy, wz, seed) & 15;
        const offset = (z * stride + y) * stride + x;
        gx[offset] = GRAD3_X[gIdx] ?? INV_SQRT2;
        gy[offset] = GRAD3_Y[gIdx] ?? INV_SQRT2;
        gz[offset] = GRAD3_Z[gIdx] ?? 0;
      }
    }
  }

  return { period, stride, gx, gy, gz };
}

interface PeriodicWorleyGrid3D {
  readonly period: number;
  readonly stride: number;
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pz: Float32Array;
}

function createPeriodicWorleyGrid3D(period: number, seed: number): PeriodicWorleyGrid3D {
  const stride = period + 2;
  const total = stride * stride * stride;
  const px = new Float32Array(total);
  const py = new Float32Array(total);
  const pz = new Float32Array(total);
  const s1 = (seed ^ 0x13579bdf) >>> 0;
  const s2 = (seed ^ 0x2468ace1) >>> 0;
  const s3 = (seed ^ 0x5a5aa5a5) >>> 0;

  for (let dz = -1; dz <= period; dz++) {
    const wz = ((dz % period) + period) % period;
    for (let dy = -1; dy <= period; dy++) {
      const wy = ((dy % period) + period) % period;
      for (let dx = -1; dx <= period; dx++) {
        const wx = ((dx % period) + period) % period;
        const idx = ((dz + 1) * stride + (dy + 1)) * stride + (dx + 1);
        px[idx] = dx + 0.08 + 0.84 * hashUnit3(wx, wy, wz, s1);
        py[idx] = dy + 0.08 + 0.84 * hashUnit3(wx, wy, wz, s2);
        pz[idx] = dz + 0.08 + 0.84 * hashUnit3(wx, wy, wz, s3);
      }
    }
  }

  return { period, stride, px, py, pz };
}

function sampleInvertedWorley3D(
  grid: PeriodicWorleyGrid3D,
  x: number,
  y: number,
  z: number,
): number {
  const qx = x * grid.period;
  const qy = y * grid.period;
  const qz = z * grid.period;
  const cx = qx | 0;
  const cy = qy | 0;
  const cz = qz | 0;

  const stride = grid.stride;
  const strideZ = stride * stride;
  const { px, py, pz } = grid;

  let minDistSq = 1e9;
  let baseZ = (cz * stride + cy) * stride + cx;
  for (let dz = 0; dz < 3; dz++, baseZ += strideZ) {
    let baseY = baseZ;
    for (let dy = 0; dy < 3; dy++, baseY += stride) {
      for (let dx = 0; dx < 3; dx++) {
        const idx = baseY + dx;
        const fx = (px[idx] ?? 0) - qx;
        const fy = (py[idx] ?? 0) - qy;
        const fz = (pz[idx] ?? 0) - qz;
        const distSq = fx * fx + fy * fy + fz * fz;
        if (distSq < minDistSq) {
          minDistSq = distSq;
        }
      }
    }
  }

  const dome = clamp01(1 - Math.sqrt(minDistSq) / 1.28);
  return Math.sqrt(dome) * 0.42 + dome * 0.58;
}

function samplePeriodicGradientSafe3D(
  grid: PeriodicGradientGrid3D,
  x: number,
  y: number,
  z: number,
): number {
  const px = x * grid.period;
  const py = y * grid.period;
  const pz = z * grid.period;
  const x0 = px | 0;
  const y0 = py | 0;
  const z0 = pz | 0;
  const fx0 = px - x0;
  const fy0 = py - y0;
  const fz0 = pz - z0;
  const fx1 = fx0 - 1;
  const fy1 = fy0 - 1;
  const fz1 = fz0 - 1;

  const ux = fx0 * fx0 * fx0 * (fx0 * (fx0 * 6 - 15) + 10);
  const uy = fy0 * fy0 * fy0 * (fy0 * (fy0 * 6 - 15) + 10);
  const uz = fz0 * fz0 * fz0 * (fz0 * (fz0 * 6 - 15) + 10);

  const s = grid.stride;
  const s2 = s * s;
  const b000 = (z0 * s + y0) * s + x0;
  const b001 = b000 + 1;
  const b010 = b000 + s;
  const b011 = b010 + 1;
  const b100 = b000 + s2;
  const b101 = b100 + 1;
  const b110 = b100 + s;
  const b111 = b110 + 1;

  const { gx, gy, gz } = grid;
  const n000 = (gx[b000] ?? 0) * fx0 + (gy[b000] ?? 0) * fy0 + (gz[b000] ?? 0) * fz0;
  const n001 = (gx[b001] ?? 0) * fx1 + (gy[b001] ?? 0) * fy0 + (gz[b001] ?? 0) * fz0;
  const n010 = (gx[b010] ?? 0) * fx0 + (gy[b010] ?? 0) * fy1 + (gz[b010] ?? 0) * fz0;
  const n011 = (gx[b011] ?? 0) * fx1 + (gy[b011] ?? 0) * fy1 + (gz[b011] ?? 0) * fz0;
  const n100 = (gx[b100] ?? 0) * fx0 + (gy[b100] ?? 0) * fy0 + (gz[b100] ?? 0) * fz1;
  const n101 = (gx[b101] ?? 0) * fx1 + (gy[b101] ?? 0) * fy0 + (gz[b101] ?? 0) * fz1;
  const n110 = (gx[b110] ?? 0) * fx0 + (gy[b110] ?? 0) * fy1 + (gz[b110] ?? 0) * fz1;
  const n111 = (gx[b111] ?? 0) * fx1 + (gy[b111] ?? 0) * fy1 + (gz[b111] ?? 0) * fz1;

  const nx00 = n000 + (n001 - n000) * ux;
  const nx01 = n010 + (n011 - n010) * ux;
  const nx10 = n100 + (n101 - n100) * ux;
  const nx11 = n110 + (n111 - n110) * ux;

  const nxy0 = nx00 + (nx01 - nx00) * uy;
  const nxy1 = nx10 + (nx11 - nx10) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}

interface PeriodicGradientGrid2D {
  readonly period: number;
  readonly stride: number;
  readonly gx: Float32Array;
  readonly gy: Float32Array;
}

function createPeriodicGradientGrid2D(period: number, seed: number): PeriodicGradientGrid2D {
  const stride = period + 1;
  const total = stride * stride;
  const gx = new Float32Array(total);
  const gy = new Float32Array(total);

  for (let y = 0; y <= period; y++) {
    const wy = y === period ? 0 : y;
    for (let x = 0; x <= period; x++) {
      const wx = x === period ? 0 : x;
      const gIdx = hashLattice3(wx, wy, 0, seed) & 15;
      const offset = y * stride + x;
      gx[offset] = GRAD2_X[gIdx] ?? 1;
      gy[offset] = GRAD2_Y[gIdx] ?? 0;
    }
  }

  return { period, stride, gx, gy };
}

function samplePeriodicGradient2D(grid: PeriodicGradientGrid2D, x: number, y: number): number {
  const wx = ((x % 1) + 1) % 1;
  const wy = ((y % 1) + 1) % 1;
  const px = wx * grid.period;
  const py = wy * grid.period;
  const x0 = px | 0;
  const y0 = py | 0;
  const fx0 = px - x0;
  const fy0 = py - y0;
  const fx1 = fx0 - 1;
  const fy1 = fy0 - 1;

  const ux = fx0 * fx0 * fx0 * (fx0 * (fx0 * 6 - 15) + 10);
  const uy = fy0 * fy0 * fy0 * (fy0 * (fy0 * 6 - 15) + 10);
  const s = grid.stride;
  const b00 = y0 * s + x0;
  const b01 = b00 + 1;
  const b10 = b00 + s;
  const b11 = b10 + 1;

  const { gx, gy } = grid;
  const n00 = (gx[b00] ?? 0) * fx0 + (gy[b00] ?? 0) * fy0;
  const n01 = (gx[b01] ?? 0) * fx1 + (gy[b01] ?? 0) * fy0;
  const n10 = (gx[b10] ?? 0) * fx0 + (gy[b10] ?? 0) * fy1;
  const n11 = (gx[b11] ?? 0) * fx1 + (gy[b11] ?? 0) * fy1;

  const nx0 = n00 + (n01 - n00) * ux;
  const nx1 = n10 + (n11 - n10) * ux;
  return nx0 + (nx1 - nx0) * uy;
}

function createPeriodicGradientOctaves2D(
  periods: readonly number[],
  seed: number,
): PeriodicGradientGrid2D[] {
  return periods.map((period, octave) =>
    createPeriodicGradientGrid2D(period, (seed ^ Math.imul(octave + 1, 0x85ebca6b)) >>> 0),
  );
}

function evalPeriodicGradientFbmSigned2D(
  octaves: readonly PeriodicGradientGrid2D[],
  x: number,
  y: number,
): number {
  let sum = 0;
  let weight = 1;
  let total = 0;
  for (let i = 0; i < octaves.length; i++) {
    const grid = octaves[i];
    if (!grid) continue;
    sum += samplePeriodicGradient2D(grid, x, y) * weight;
    total += weight;
    weight *= 0.5;
  }
  return sum / Math.max(1e-6, total);
}

interface PeriodicWorleyGrid2D {
  readonly period: number;
  readonly stride: number;
  readonly px: Float32Array;
  readonly py: Float32Array;
}

function createPeriodicWorleyGrid2D(period: number, seed: number): PeriodicWorleyGrid2D {
  const stride = period + 2;
  const px = new Float32Array(stride * stride);
  const py = new Float32Array(stride * stride);
  const s1 = (seed ^ 0x517cc1b7) >>> 0;
  const s2 = (seed ^ 0x27220a95) >>> 0;

  for (let dy = -1; dy <= period; dy++) {
    const wy = ((dy % period) + period) % period;
    for (let dx = -1; dx <= period; dx++) {
      const wx = ((dx % period) + period) % period;
      const idx = (dy + 1) * stride + (dx + 1);
      px[idx] = dx + 0.1 + 0.8 * hashUnit3(wx, wy, 0, s1);
      py[idx] = dy + 0.1 + 0.8 * hashUnit3(wx, wy, 0, s2);
    }
  }

  return { period, stride, px, py };
}

function sampleInvertedWorley2D(grid: PeriodicWorleyGrid2D, x: number, y: number): number {
  const qx = (((x % 1) + 1) % 1) * grid.period;
  const qy = (((y % 1) + 1) % 1) * grid.period;
  const cx = qx | 0;
  const cy = qy | 0;
  const stride = grid.stride;
  const { px, py } = grid;

  let minDistSq = 1e9;
  for (let dy = 0; dy < 3; dy++) {
    const rowBase = (cy + dy) * stride + cx;
    for (let dx = 0; dx < 3; dx++) {
      const idx = rowBase + dx;
      const fx = (px[idx] ?? 0) - qx;
      const fy = (py[idx] ?? 0) - qy;
      const distSq = fx * fx + fy * fy;
      if (distSq < minDistSq) {
        minDistSq = distSq;
      }
    }
  }
  const dome = clamp01(1 - Math.sqrt(minDistSq) / 1.05);
  return dome * dome * (3 - 2 * dome);
}

function buildShapeVolume128(config: CloudProceduralNoise): Uint8Array {
  const size = CLOUD_SHAPE_VOLUME_SIZE;
  const invSize = 1 / size;
  const seed = config.seed;

  const pGrid0 = createPeriodicGradientGrid3D(3, (seed ^ 0x10a1) >>> 0);
  const pGrid1 = createPeriodicGradientGrid3D(6, (seed ^ 0x11a2) >>> 0);
  const pGrid2 = createPeriodicGradientGrid3D(12, (seed ^ 0x12a3) >>> 0);

  const wGrid0 = createPeriodicWorleyGrid3D(4, (seed ^ 0x20b2) >>> 0);
  const wGrid1 = createPeriodicWorleyGrid3D(8, (seed ^ 0x21b3) >>> 0);
  const wGrid2 = createPeriodicWorleyGrid3D(16, (seed ^ 0x22b4) >>> 0);

  const perlinMix = config.shapePerlinWeight;
  const contrast = config.billowContrast;
  const perlinBlend = 0.35 + 0.65 * perlinMix;

  const volume = new Uint8Array(size * size * size * 4);
  let writePtr = 0;

  for (let z = 0; z < size; z++) {
    const fz = z * invSize;
    for (let y = 0; y < size; y++) {
      const fy = y * invSize;
      for (let x = 0; x < size; x++) {
        const fx = x * invSize;
        const pSigned =
          (samplePeriodicGradientSafe3D(pGrid0, fx, fy, fz) * 4 +
            samplePeriodicGradientSafe3D(pGrid1, fx, fy, fz) * 2 +
            samplePeriodicGradientSafe3D(pGrid2, fx, fy, fz)) /
          7;
        const pVal = clamp01(0.5 + 0.5 * pSigned * 1.95);

        const w0 = sampleInvertedWorley3D(wGrid0, fx, fy, fz);
        const w1 = sampleInvertedWorley3D(wGrid1, fx, fy, fz);
        const w2 = sampleInvertedWorley3D(wGrid2, fx, fy, fz);
        const worleyFbm = w0 * 0.625 + w1 * 0.25 + w2 * 0.125;

        const carveFloor = (0.7 - worleyFbm) * (1.28 - perlinMix * 0.42);
        const carvedPerlin = remap01(pVal, carveFloor, 0.92);
        const worleyBillow = remap01(worleyFbm, 0.38, 0.86);
        const merged = worleyBillow + (carvedPerlin - worleyBillow) * perlinBlend;
        const shapedBase = applyContrastCurve(merged, contrast, 0.53);

        const chG = applyContrastCurve(w1 * 0.65 + w2 * 0.35, contrast * 0.92, 0.48);
        const chB = applyContrastCurve(
          w2 * 0.72 + clamp01(0.5 + pSigned * 0.9) * 0.28,
          contrast * 0.9,
          0.48,
        );
        const chA = remap01(w0 * 0.35 + w2 * 0.65, 0.14, 0.9);

        volume[writePtr++] = (shapedBase * 255 + 0.5) | 0;
        volume[writePtr++] = (chG * 255 + 0.5) | 0;
        volume[writePtr++] = (chB * 255 + 0.5) | 0;
        volume[writePtr++] = (chA * 255 + 0.5) | 0;
      }
    }
  }

  return volume;
}

function buildDetailVolume64(config: CloudProceduralNoise): Uint8Array {
  const size = CLOUD_DETAIL_VOLUME_SIZE;
  const invSize = 1 / size;
  const seed = config.seed;
  const crispness = config.detailCrispness;

  const wGrid0 = createPeriodicWorleyGrid3D(5, (seed ^ 0x40d1) >>> 0);
  const wGrid1 = createPeriodicWorleyGrid3D(10, (seed ^ 0x41d2) >>> 0);
  const wGrid2 = createPeriodicWorleyGrid3D(18, (seed ^ 0x42d3) >>> 0);
  const pTurb0 = createPeriodicGradientGrid3D(8, (seed ^ 0x46d7) >>> 0);
  const pTurb1 = createPeriodicGradientGrid3D(16, (seed ^ 0x47d8) >>> 0);

  const volume = new Uint8Array(size * size * size * 4);
  let writePtr = 0;

  for (let z = 0; z < size; z++) {
    const fz = z * invSize;
    for (let y = 0; y < size; y++) {
      const fy = y * invSize;
      for (let x = 0; x < size; x++) {
        const fx = x * invSize;
        const w0 = sampleInvertedWorley3D(wGrid0, fx, fy, fz);
        const w1 = sampleInvertedWorley3D(wGrid1, fx, fy, fz);
        const w2 = sampleInvertedWorley3D(wGrid2, fx, fy, fz);
        const turb = clamp01(
          0.5 +
            0.5 *
              ((samplePeriodicGradientSafe3D(pTurb0, fx, fy, fz) * 2 +
                samplePeriodicGradientSafe3D(pTurb1, fx, fy, fz)) /
                3) *
              1.9,
        );

        const eLow = applyContrastCurve(1 - (w0 * 0.625 + w1 * 0.25 + w2 * 0.125), crispness, 0.48);
        const eMid = applyContrastCurve(1 - (w1 * 0.66 + w2 * 0.34), crispness, 0.48);
        const eHigh = applyContrastCurve(1 - (w2 * 0.62 + turb * 0.38), crispness, 0.5);

        volume[writePtr++] = (eLow * 255 + 0.5) | 0;
        volume[writePtr++] = (eMid * 255 + 0.5) | 0;
        volume[writePtr++] = (eHigh * 255 + 0.5) | 0;
        volume[writePtr++] = (turb * 255 + 0.5) | 0;
      }
    }
  }

  return volume;
}

function buildWeatherMap512(config: CloudProceduralNoise): Uint8Array {
  const size = CLOUD_WEATHER_MAP_SIZE;
  const invSize = 1 / size;
  const seed = config.seed;
  const f = config.weatherCellFrequency;

  const covPerlin = createPeriodicGradientOctaves2D(
    [f, f * 2, f * 4, f * 8],
    (seed ^ 0x50e1) >>> 0,
  );
  const covCells0 = createPeriodicWorleyGrid2D(f, (seed ^ 0x51e2) >>> 0);
  const covCells1 = createPeriodicWorleyGrid2D(f * 2, (seed ^ 0x52e3) >>> 0);
  const typePerlin = createPeriodicGradientOctaves2D(
    [Math.max(2, f - 1), f * 2, f * 5],
    (seed ^ 0x53e4) >>> 0,
  );
  const heightPerlin = createPeriodicGradientOctaves2D([f, f * 3, f * 6], (seed ^ 0x54e5) >>> 0);
  const heightCells = createPeriodicWorleyGrid2D(f * 2, (seed ^ 0x55e6) >>> 0);

  const pixels = new Uint8Array(size * size * 4);
  let writePtr = 0;

  for (let y = 0; y < size; y++) {
    const fy = y * invSize;
    for (let x = 0; x < size; x++) {
      const fx = x * invSize;
      const pCov = clamp01(0.5 + 0.5 * evalPeriodicGradientFbmSigned2D(covPerlin, fx, fy) * 1.85);
      const wCov =
        sampleInvertedWorley2D(covCells0, fx, fy) * 0.68 +
        sampleInvertedWorley2D(covCells1, fx, fy) * 0.32;
      const rawField = pCov * 0.76 + remap01(wCov, 0.22, 0.92) * 0.24;
      const activeBand = smoothstep01(0.24, 0.95, rawField);
      const coverageSignal = Math.pow(activeBand, 2.25) * 0.46;

      const rawType = clamp01(
        0.5 + 0.5 * evalPeriodicGradientFbmSigned2D(typePerlin, fx, fy) * 1.55,
      );
      const cloudTypeSignal = smoothstep01(0.1, 0.9, rawType);

      const rawHeight = clamp01(
        0.5 + 0.5 * evalPeriodicGradientFbmSigned2D(heightPerlin, fx, fy) * 1.55,
      );
      const cellHeight = sampleInvertedWorley2D(heightCells, fx, fy);
      const heightVariationSignal = smoothstep01(0.08, 0.94, rawHeight * 0.62 + cellHeight * 0.38);

      pixels[writePtr++] = (coverageSignal * 255 + 0.5) | 0;
      pixels[writePtr++] = (cloudTypeSignal * 255 + 0.5) | 0;
      pixels[writePtr++] = (heightVariationSignal * 255 + 0.5) | 0;
      pixels[writePtr++] = 255;
    }
  }

  return pixels;
}

function buildCurlMap128(config: CloudProceduralNoise): Uint8Array {
  const size = CLOUD_CURL_MAP_SIZE;
  const invSize = 1 / size;
  const eps = 1 / size;
  const streamOctaves = createPeriodicGradientOctaves2D([3, 6, 12], (config.seed ^ 0x60f1) >>> 0);
  const strength = config.curlTurbulence;

  const pixels = new Uint8Array(size * size * 4);
  let writePtr = 0;

  for (let y = 0; y < size; y++) {
    const fy = y * invSize;
    for (let x = 0; x < size; x++) {
      const fx = x * invSize;
      const dPsiDx =
        (evalPeriodicGradientFbmSigned2D(streamOctaves, fx + eps, fy) -
          evalPeriodicGradientFbmSigned2D(streamOctaves, fx - eps, fy)) /
        (2 * eps);
      const dPsiDy =
        (evalPeriodicGradientFbmSigned2D(streamOctaves, fx, fy + eps) -
          evalPeriodicGradientFbmSigned2D(streamOctaves, fx, fy - eps)) /
        (2 * eps);

      const vx = dPsiDy;
      const vy = -dPsiDx;
      const softNorm = strength / Math.sqrt(vx * vx + vy * vy + 1.8);
      const curlX = clamp01(0.5 + 0.5 * clampRange(vx * softNorm, -1, 1));
      const curlY = clamp01(0.5 + 0.5 * clampRange(vy * softNorm, -1, 1));

      pixels[writePtr++] = (curlX * 255 + 0.5) | 0;
      pixels[writePtr++] = (curlY * 255 + 0.5) | 0;
      pixels[writePtr++] = 128;
      pixels[writePtr++] = 255;
    }
  }

  return pixels;
}

function buildBlueNoiseMap128(seed: number): Uint8Array {
  const size = CLOUD_BLUE_NOISE_MAP_SIZE;
  const pixelCount = size * size;
  const field = new Float32Array(pixelCount);
  const scratch = new Float32Array(pixelCount);
  const baseSeed = (seed ^ 0x70a9c3f1) >>> 0;

  for (let i = 0; i < pixelCount; i++) {
    field[i] = hashUint32((i ^ baseSeed) >>> 0) / 4294967295.0;
  }

  const readToroidal = (src: Float32Array, x: number, y: number): number => {
    const wx = ((x % size) + size) & (size - 1);
    const wy = ((y % size) + size) & (size - 1);
    return src[wy * size + wx] ?? 0;
  };

  const kernelRadius = 3;
  const kernelWeights = new Float32Array((kernelRadius * 2 + 1) * (kernelRadius * 2 + 1));
  let weightSum = 0;
  for (let dy = -kernelRadius; dy <= kernelRadius; dy++) {
    for (let dx = -kernelRadius; dx <= kernelRadius; dx++) {
      if (dx === 0 && dy === 0) continue;
      const rSq = dx * dx + dy * dy;
      const w = 0.7 * Math.exp(-rSq / (2 * 1.15 * 1.15)) + 0.3 * Math.exp(-rSq / (2 * 2.3 * 2.3));
      kernelWeights[(dy + kernelRadius) * (kernelRadius * 2 + 1) + (dx + kernelRadius)] = w;
      weightSum += w;
    }
  }
  const invWeightSum = 1 / Math.max(1e-6, weightSum);
  for (let i = 0; i < kernelWeights.length; i++) {
    kernelWeights[i] = (kernelWeights[i] ?? 0) * invWeightSum;
  }

  for (let pass = 0; pass < 2; pass++) {
    const span = kernelRadius * 2 + 1;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let lowpass = 0;
        for (let dy = -kernelRadius; dy <= kernelRadius; dy++) {
          const rowOff = (dy + kernelRadius) * span;
          for (let dx = -kernelRadius; dx <= kernelRadius; dx++) {
            if (dx === 0 && dy === 0) continue;
            lowpass +=
              readToroidal(field, x + dx, y + dy) *
              (kernelWeights[rowOff + dx + kernelRadius] ?? 0);
          }
        }
        const idx = y * size + x;
        scratch[idx] = (field[idx] ?? 0) - lowpass;
      }
    }

    const order = Array.from({ length: pixelCount }, (_, idx) => idx);
    order.sort((a, b) => {
      const diff = (scratch[a] ?? 0) - (scratch[b] ?? 0);
      return diff !== 0 ? diff : a - b;
    });
    const invDenom = 1 / Math.max(1, pixelCount - 1);
    for (let rank = 0; rank < pixelCount; rank++) {
      const targetIndex = order[rank] ?? 0;
      field[targetIndex] = rank * invDenom;
    }
  }

  const pixels = new Uint8Array(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const rankByte = Math.min(255, Math.floor((field[i] ?? 0) * 256));
    const o = i * 4;
    pixels[o] = rankByte;
    pixels[o + 1] = rankByte;
    pixels[o + 2] = rankByte;
    pixels[o + 3] = 255;
  }
  return pixels;
}

export function generateProceduralCloudNoiseTextures(
  rawConfig?: Partial<CloudProceduralNoise>,
): GeneratedCloudNoiseTextures {
  const startedAtMs = performance.now();
  const config = sanitizeCloudProceduralNoise(rawConfig);
  const shape128 = buildShapeVolume128(config);
  const detail64 = buildDetailVolume64(config);
  const weather512 = buildWeatherMap512(config);
  const curl128 = buildCurlMap128(config);
  const blue128 = buildBlueNoiseMap128(config.seed);
  const buildTimeMs = Math.max(0.1, performance.now() - startedAtMs);

  return {
    shape128,
    detail64,
    weather512,
    curl128,
    blue128,
    buildTimeMs,
    configSignature: serializeCloudProceduralNoiseSignature(config),
  };
}
