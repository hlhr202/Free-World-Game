export interface WaterSampleResult {
  hasWater: boolean;
  surfaceY: number;
  bedY: number;
  waterDepthM: number;
  flowVx: number;
  flowVz: number;
  shoreSignedDistM: number;
}

export interface WaterRippleImpulse {
  worldX: number;
  worldZ: number;
  radiusM: number;
  strength: number;
  velocityX: number;
  velocityZ: number;
}

export interface WaterQueryOceanConfig {
  enabled: boolean;
  seaLevelM: number;
  waveAmplitudeScale: number;
}

export interface WaterQueryWindState {
  dirX: number;
  dirZ: number;
  speedMps: number;
  waveAmplitudeM?: number | undefined;
}

export interface WaterQueryFieldData {
  waterField513: Float32Array;
  heights513: Float32Array;
  samplesX: number;
  samplesZ: number;
  originX: number;
  originZ: number;
  extentX: number;
  extentZ: number;
}

export const WATER_NO_SURFACE_SENTINEL_M = -1e4;
export const WATER_MIN_DEPTH_M = 0.005;
export const WATER_PRIMARY_SWELL_WAVELENGTH_M = 73.0;
export const WATER_SECONDARY_SWELL_WAVELENGTH_M = 31.0;
export const WATER_SHORE_ATTENUATION_DIST_M = 18.0;
export const WATER_DEPTH_ATTENUATION_K0 = 0.55;
export const WATER_DEFAULT_SWELL_AMPLITUDE_M = 0.22;
export const MAX_PENDING_RIPPLE_IMPULSES = 64;

const GRAVITY_MPS2 = 9.81;
const TWO_PI = Math.PI * 2;
const CROSS_SWELL_COS = Math.cos((22 * Math.PI) / 180);
const CROSS_SWELL_SIN = Math.sin((22 * Math.PI) / 180);

export function createWaterSampleResult(): WaterSampleResult {
  return {
    hasWater: false,
    surfaceY: WATER_NO_SURFACE_SENTINEL_M,
    bedY: 0,
    waterDepthM: 0,
    flowVx: 0,
    flowVz: 0,
    shoreSignedDistM: 1e4,
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function evaluateOpenWaterPrimarySwellYM(
  worldX: number,
  worldZ: number,
  elapsedSec: number,
  staticDepthM: number,
  shoreSignedDistM: number,
  waveAmplitudeM: number,
  windDirX: number,
  windDirZ: number,
): number {
  if (staticDepthM <= 0 || shoreSignedDistM >= 0 || waveAmplitudeM <= 1e-6) {
    return 0;
  }
  const depthFactor = Math.tanh(WATER_DEPTH_ATTENUATION_K0 * staticDepthM);
  const fetchFactor = smoothstep(0, WATER_SHORE_ATTENUATION_DIST_M, -shoreSignedDistM);
  const attenuation = depthFactor * fetchFactor;
  if (attenuation <= 1e-5) return 0;

  const k1 = TWO_PI / WATER_PRIMARY_SWELL_WAVELENGTH_M;
  const omega1 = Math.sqrt(GRAVITY_MPS2 * k1);
  const phase1 = k1 * (worldX * windDirX + worldZ * windDirZ) - omega1 * elapsedSec;

  const crossDirX = windDirX * CROSS_SWELL_COS - windDirZ * CROSS_SWELL_SIN;
  const crossDirZ = windDirX * CROSS_SWELL_SIN + windDirZ * CROSS_SWELL_COS;
  const k2 = TWO_PI / WATER_SECONDARY_SWELL_WAVELENGTH_M;
  const omega2 = Math.sqrt(GRAVITY_MPS2 * k2);
  const phase2 = k2 * (worldX * crossDirX + worldZ * crossDirZ) - omega2 * elapsedSec + 1.37;

  return waveAmplitudeM * attenuation * (0.72 * Math.sin(phase1) + 0.28 * Math.sin(phase2));
}

export class WaterQueryService {
  private waterField: Float32Array | null = null;
  private heights: Float32Array | null = null;
  private samplesX = 0;
  private samplesZ = 0;
  private originX = -800;
  private originZ = -800;
  private extentX = 1600;
  private extentZ = 1600;

  private ocean: WaterQueryOceanConfig = {
    enabled: true,
    seaLevelM: -28.0,
    waveAmplitudeScale: 1.0,
  };

  private windDirX = 0.8;
  private windDirZ = 0.6;
  private windSpeedMps = 6.0;
  private baseWaveAmplitudeM = WATER_DEFAULT_SWELL_AMPLITUDE_M;

  private readonly ripplePool: WaterRippleImpulse[] = [];
  private rippleCount = 0;

  constructor() {
    for (let i = 0; i < MAX_PENDING_RIPPLE_IMPULSES; i++) {
      this.ripplePool.push({
        worldX: 0,
        worldZ: 0,
        radiusM: 0.4,
        strength: 0,
        velocityX: 0,
        velocityZ: 0,
      });
    }
  }

  hasFieldData(): boolean {
    return (
      this.waterField !== null && this.heights !== null && this.samplesX > 1 && this.samplesZ > 1
    );
  }

  setFieldData(data: WaterQueryFieldData): void {
    const expectedHeightCount = data.samplesX * data.samplesZ;
    if (
      data.samplesX < 2 ||
      data.samplesZ < 2 ||
      data.extentX <= 0 ||
      data.extentZ <= 0 ||
      data.heights513.length < expectedHeightCount ||
      data.waterField513.length < expectedHeightCount * 4
    ) {
      throw new Error(
        `Invalid WaterQueryFieldData: samples=${data.samplesX}x${data.samplesZ}, heights=${data.heights513.length}, waterField=${data.waterField513.length}`,
      );
    }
    this.waterField = data.waterField513;
    this.heights = data.heights513;
    this.samplesX = data.samplesX;
    this.samplesZ = data.samplesZ;
    this.originX = data.originX;
    this.originZ = data.originZ;
    this.extentX = data.extentX;
    this.extentZ = data.extentZ;
  }

  clearFieldData(): void {
    this.waterField = null;
    this.heights = null;
    this.samplesX = 0;
    this.samplesZ = 0;
  }

  setOceanConfig(config: WaterQueryOceanConfig): void {
    this.ocean = {
      enabled: config.enabled,
      seaLevelM: config.seaLevelM,
      waveAmplitudeScale: Math.max(0, config.waveAmplitudeScale),
    };
  }

  getOceanConfig(): WaterQueryOceanConfig {
    return { ...this.ocean };
  }

  setWindState(wind: WaterQueryWindState): void {
    const len = Math.hypot(wind.dirX, wind.dirZ);
    if (len > 1e-6) {
      this.windDirX = wind.dirX / len;
      this.windDirZ = wind.dirZ / len;
    }
    this.windSpeedMps = Math.max(0, wind.speedMps);
    if (wind.waveAmplitudeM !== undefined) {
      this.baseWaveAmplitudeM = Math.max(0, wind.waveAmplitudeM);
    }
  }

  getEffectiveWaveAmplitudeM(): number {
    const windScale = Math.max(0.25, Math.min(2.0, this.windSpeedMps / 6.0));
    return this.baseWaveAmplitudeM * this.ocean.waveAmplitudeScale * windScale;
  }

  sampleTerrainHeightAt(worldX: number, worldZ: number): number {
    const heights = this.heights;
    if (!heights || this.samplesX < 2 || this.samplesZ < 2) return 0;
    const fx = ((worldX - this.originX) / this.extentX) * (this.samplesX - 1);
    const fz = ((worldZ - this.originZ) / this.extentZ) * (this.samplesZ - 1);
    const cx = Math.max(0, Math.min(this.samplesX - 1, fx));
    const cz = Math.max(0, Math.min(this.samplesZ - 1, fz));
    const x0 = Math.floor(cx);
    const z0 = Math.floor(cz);
    const x1 = Math.min(this.samplesX - 1, x0 + 1);
    const z1 = Math.min(this.samplesZ - 1, z0 + 1);
    const tx = cx - x0;
    const tz = cz - z0;
    const r0 = z0 * this.samplesX;
    const r1 = z1 * this.samplesX;
    const h00 = heights[r0 + x0] ?? 0;
    const h10 = heights[r0 + x1] ?? 0;
    const h01 = heights[r1 + x0] ?? 0;
    const h11 = heights[r1 + x1] ?? 0;
    const hx0 = h00 + (h10 - h00) * tx;
    const hx1 = h01 + (h11 - h01) * tx;
    return hx0 + (hx1 - hx0) * tz;
  }

  sampleTerrainSlopeRad(worldX: number, worldZ: number): number {
    if (!this.heights || this.samplesX < 2 || this.samplesZ < 2) return 0;
    const stepM = Math.max(0.5, this.extentX / (this.samplesX - 1));
    const hL = this.sampleTerrainHeightAt(worldX - stepM, worldZ);
    const hR = this.sampleTerrainHeightAt(worldX + stepM, worldZ);
    const hD = this.sampleTerrainHeightAt(worldX, worldZ - stepM);
    const hU = this.sampleTerrainHeightAt(worldX, worldZ + stepM);
    const dHdX = (hR - hL) / (2 * stepM);
    const dHdZ = (hU - hD) / (2 * stepM);
    return Math.atan(Math.hypot(dHdX, dHdZ));
  }

  sampleWaterAt(
    worldX: number,
    worldZ: number,
    elapsedSec: number,
    outResult?: WaterSampleResult,
  ): WaterSampleResult {
    const out = outResult ?? createWaterSampleResult();
    const waterField = this.waterField;
    const heights = this.heights;

    if (!waterField || !heights || this.samplesX < 2 || this.samplesZ < 2) {
      out.hasWater = false;
      out.surfaceY = WATER_NO_SURFACE_SENTINEL_M;
      out.bedY = 0;
      out.waterDepthM = 0;
      out.flowVx = 0;
      out.flowVz = 0;
      out.shoreSignedDistM = 1e4;
      return out;
    }

    const maxX = this.originX + this.extentX;
    const maxZ = this.originZ + this.extentZ;
    const outsideX =
      worldX < this.originX ? this.originX - worldX : worldX > maxX ? worldX - maxX : 0;
    const outsideZ =
      worldZ < this.originZ ? this.originZ - worldZ : worldZ > maxZ ? worldZ - maxZ : 0;
    const outsideDistM = Math.hypot(outsideX, outsideZ);

    const fx = ((worldX - this.originX) / this.extentX) * (this.samplesX - 1);
    const fz = ((worldZ - this.originZ) / this.extentZ) * (this.samplesZ - 1);
    const cx = Math.max(0, Math.min(this.samplesX - 1, fx));
    const cz = Math.max(0, Math.min(this.samplesZ - 1, fz));
    const x0 = Math.floor(cx);
    const z0 = Math.floor(cz);
    const x1 = Math.min(this.samplesX - 1, x0 + 1);
    const z1 = Math.min(this.samplesZ - 1, z0 + 1);
    const tx = cx - x0;
    const tz = cz - z0;
    const w00 = (1 - tx) * (1 - tz);
    const w10 = tx * (1 - tz);
    const w01 = (1 - tx) * tz;
    const w11 = tx * tz;

    const i00 = z0 * this.samplesX + x0;
    const i10 = z0 * this.samplesX + x1;
    const i01 = z1 * this.samplesX + x0;
    const i11 = z1 * this.samplesX + x1;

    const bedY =
      (heights[i00] ?? 0) * w00 +
      (heights[i10] ?? 0) * w10 +
      (heights[i01] ?? 0) * w01 +
      (heights[i11] ?? 0) * w11;

    if (outsideDistM > 0) {
      if (!this.ocean.enabled) {
        out.hasWater = false;
        out.surfaceY = WATER_NO_SURFACE_SENTINEL_M;
        out.bedY = bedY;
        out.waterDepthM = 0;
        out.flowVx = 0;
        out.flowVz = 0;
        out.shoreSignedDistM = outsideDistM;
        return out;
      }
      const openOceanBedY = Math.min(bedY, this.ocean.seaLevelM - 25.0);
      const staticDepthM = Math.max(10, this.ocean.seaLevelM - openOceanBedY);
      const shoreSignedDistM = -Math.max(WATER_SHORE_ATTENUATION_DIST_M, outsideDistM);
      const swellYM = evaluateOpenWaterPrimarySwellYM(
        worldX,
        worldZ,
        elapsedSec,
        staticDepthM,
        shoreSignedDistM,
        this.getEffectiveWaveAmplitudeM(),
        this.windDirX,
        this.windDirZ,
      );
      const surfaceY = this.ocean.seaLevelM + swellYM;
      const depthM = Math.max(0, surfaceY - openOceanBedY);
      out.hasWater = depthM > WATER_MIN_DEPTH_M;
      out.surfaceY = surfaceY;
      out.bedY = openOceanBedY;
      out.waterDepthM = out.hasWater ? depthM : 0;
      out.flowVx = 0;
      out.flowVz = 0;
      out.shoreSignedDistM = shoreSignedDistM;
      return out;
    }

    const b00 = i00 * 4;
    const b10 = i10 * 4;
    const b01 = i01 * 4;
    const b11 = i11 * 4;

    const s00 = waterField[b00 + 2] ?? WATER_NO_SURFACE_SENTINEL_M;
    const s10 = waterField[b10 + 2] ?? WATER_NO_SURFACE_SENTINEL_M;
    const s01 = waterField[b01 + 2] ?? WATER_NO_SURFACE_SENTINEL_M;
    const s11 = waterField[b11 + 2] ?? WATER_NO_SURFACE_SENTINEL_M;

    const valid00 = s00 > WATER_NO_SURFACE_SENTINEL_M ? w00 : 0;
    const valid10 = s10 > WATER_NO_SURFACE_SENTINEL_M ? w10 : 0;
    const valid01 = s01 > WATER_NO_SURFACE_SENTINEL_M ? w01 : 0;
    const valid11 = s11 > WATER_NO_SURFACE_SENTINEL_M ? w11 : 0;
    const validSum = valid00 + valid10 + valid01 + valid11;

    const shoreSignedDistM =
      (waterField[b00 + 3] ?? 1e4) * w00 +
      (waterField[b10 + 3] ?? 1e4) * w10 +
      (waterField[b01 + 3] ?? 1e4) * w01 +
      (waterField[b11 + 3] ?? 1e4) * w11;

    if (validSum <= 1e-5) {
      out.hasWater = false;
      out.surfaceY = WATER_NO_SURFACE_SENTINEL_M;
      out.bedY = bedY;
      out.waterDepthM = 0;
      out.flowVx = 0;
      out.flowVz = 0;
      out.shoreSignedDistM = shoreSignedDistM;
      return out;
    }

    const invValidSum = 1 / validSum;
    const dilatedSurfaceY =
      (s00 * valid00 + s10 * valid10 + s01 * valid01 + s11 * valid11) * invValidSum;
    const flowVx =
      ((waterField[b00] ?? 0) * valid00 +
        (waterField[b10] ?? 0) * valid10 +
        (waterField[b01] ?? 0) * valid01 +
        (waterField[b11] ?? 0) * valid11) *
      invValidSum;
    const flowVz =
      ((waterField[b00 + 1] ?? 0) * valid00 +
        (waterField[b10 + 1] ?? 0) * valid10 +
        (waterField[b01 + 1] ?? 0) * valid01 +
        (waterField[b11 + 1] ?? 0) * valid11) *
      invValidSum;

    const staticDepthM = dilatedSurfaceY - bedY;
    const swellYM = evaluateOpenWaterPrimarySwellYM(
      worldX,
      worldZ,
      elapsedSec,
      staticDepthM,
      shoreSignedDistM,
      this.getEffectiveWaveAmplitudeM(),
      this.windDirX,
      this.windDirZ,
    );
    const surfaceY = dilatedSurfaceY + swellYM;
    const waterDepthM = surfaceY - bedY;
    const hasWater = waterDepthM > WATER_MIN_DEPTH_M;

    out.hasWater = hasWater;
    out.surfaceY = surfaceY;
    out.bedY = bedY;
    out.waterDepthM = hasWater ? waterDepthM : 0;
    out.flowVx = hasWater ? flowVx : 0;
    out.flowVz = hasWater ? flowVz : 0;
    out.shoreSignedDistM = shoreSignedDistM;
    return out;
  }

  emitRippleImpulse(impulse: WaterRippleImpulse): void {
    if (impulse.strength <= 1e-4 || impulse.radiusM <= 1e-4) return;
    let targetSlot: WaterRippleImpulse | undefined;
    if (this.rippleCount < MAX_PENDING_RIPPLE_IMPULSES) {
      targetSlot = this.ripplePool[this.rippleCount];
      this.rippleCount += 1;
    } else {
      let weakestIdx = 0;
      let weakestStrength = this.ripplePool[0]?.strength ?? Infinity;
      for (let i = 1; i < MAX_PENDING_RIPPLE_IMPULSES; i++) {
        const s = this.ripplePool[i]?.strength ?? Infinity;
        if (s < weakestStrength) {
          weakestStrength = s;
          weakestIdx = i;
        }
      }
      if (impulse.strength <= weakestStrength) return;
      targetSlot = this.ripplePool[weakestIdx];
    }
    if (!targetSlot) return;
    targetSlot.worldX = impulse.worldX;
    targetSlot.worldZ = impulse.worldZ;
    targetSlot.radiusM = impulse.radiusM;
    targetSlot.strength = impulse.strength;
    targetSlot.velocityX = impulse.velocityX;
    targetSlot.velocityZ = impulse.velocityZ;
  }

  getPendingRippleImpulseCount(): number {
    return this.rippleCount;
  }

  drainRippleImpulses(): WaterRippleImpulse[] {
    const out: WaterRippleImpulse[] = [];
    for (let i = 0; i < this.rippleCount; i++) {
      const src = this.ripplePool[i];
      if (!src) continue;
      out.push({
        worldX: src.worldX,
        worldZ: src.worldZ,
        radiusM: src.radiusM,
        strength: src.strength,
        velocityX: src.velocityX,
        velocityZ: src.velocityZ,
      });
    }
    this.rippleCount = 0;
    return out;
  }

  drainRippleImpulsesInto(out: WaterRippleImpulse[]): number {
    out.length = 0;
    for (let i = 0; i < this.rippleCount; i++) {
      const src = this.ripplePool[i];
      if (!src) continue;
      out.push({
        worldX: src.worldX,
        worldZ: src.worldZ,
        radiusM: src.radiusM,
        strength: src.strength,
        velocityX: src.velocityX,
        velocityZ: src.velocityZ,
      });
    }
    const drained = this.rippleCount;
    this.rippleCount = 0;
    return drained;
  }

  clearRippleImpulses(): void {
    this.rippleCount = 0;
  }
}
