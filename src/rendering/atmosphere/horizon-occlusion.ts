export const TERRAIN_HORIZON_MIN_SAMPLE_DISTANCE_M = 8.0;
export const TERRAIN_HORIZON_SAMPLE_STEP_M = 4.0;
export const SUN_ANGULAR_RADIUS_DEG = 0.266;
export const TERRAIN_HORIZON_SOFT_EDGE_DEG = 1.0;

export interface TerrainHeightfieldAuthority {
  originXzM: readonly [number, number];
  extentM: readonly [number, number];
  resolution: readonly [number, number];
  /** Row-major height samples (`z * resolution[0] + x`) in meters. */
  heights: Float32Array;
}

export interface HorizonOcclusionResult {
  visibility: number;
  horizonElevationDeg: number;
  sunElevationDeg: number;
  sampleCount: number;
}

const RAD_TO_DEG = 180 / Math.PI;

export function sampleHeightfieldBilinear(
  field: TerrainHeightfieldAuthority,
  worldX: number,
  worldZ: number,
): number | null {
  const [originX, originZ] = field.originXzM;
  const [extentX, extentZ] = field.extentM;
  const [samplesX, samplesZ] = field.resolution;

  if (
    samplesX < 2 ||
    samplesZ < 2 ||
    extentX <= 0 ||
    extentZ <= 0 ||
    field.heights.length < samplesX * samplesZ
  ) {
    return null;
  }

  const maxX = originX + extentX;
  const maxZ = originZ + extentZ;
  if (worldX < originX || worldX > maxX || worldZ < originZ || worldZ > maxZ) {
    return null;
  }

  const fx = ((worldX - originX) / extentX) * (samplesX - 1);
  const fz = ((worldZ - originZ) / extentZ) * (samplesZ - 1);

  const x0 = Math.min(samplesX - 2, Math.max(0, Math.floor(fx)));
  const z0 = Math.min(samplesZ - 2, Math.max(0, Math.floor(fz)));
  const x1 = x0 + 1;
  const z1 = z0 + 1;

  const tx = fx - x0;
  const tz = fz - z0;

  const h00 = field.heights[z0 * samplesX + x0] ?? 0;
  const h10 = field.heights[z0 * samplesX + x1] ?? 0;
  const h01 = field.heights[z1 * samplesX + x0] ?? 0;
  const h11 = field.heights[z1 * samplesX + x1] ?? 0;

  const h0 = h00 + (h10 - h00) * tx;
  const h1 = h01 + (h11 - h01) * tx;
  return h0 + (h1 - h0) * tz;
}

export function computeHorizonVisibilityFromSamples(
  viewHeightM: number,
  sunElevationDeg: number,
  samples: Iterable<readonly [horizontalDistanceM: number, terrainHeightM: number]>,
): HorizonOcclusionResult {
  if (!Number.isFinite(viewHeightM) || !Number.isFinite(sunElevationDeg)) {
    return {
      visibility: 1,
      horizonElevationDeg: -90,
      sunElevationDeg: 90,
      sampleCount: 0,
    };
  }

  let horizonElevationDeg = -90;
  let sampleCount = 0;

  for (const [distanceM, terrainHeightM] of samples) {
    if (
      !Number.isFinite(distanceM) ||
      distanceM < TERRAIN_HORIZON_MIN_SAMPLE_DISTANCE_M ||
      !Number.isFinite(terrainHeightM)
    ) {
      continue;
    }
    const elevDeg = Math.atan2(terrainHeightM - viewHeightM, distanceM) * RAD_TO_DEG;
    if (elevDeg > horizonElevationDeg) {
      horizonElevationDeg = elevDeg;
    }
    sampleCount++;
  }

  if (sampleCount === 0) {
    return {
      visibility: 1,
      horizonElevationDeg: -90,
      sunElevationDeg,
      sampleCount: 0,
    };
  }

  const clearanceDeg = sunElevationDeg - horizonElevationDeg;
  const raw = (clearanceDeg + SUN_ANGULAR_RADIUS_DEG) / TERRAIN_HORIZON_SOFT_EDGE_DEG;
  const t = Math.min(1, Math.max(0, raw));
  const visibility = t * t * (3 - 2 * t);

  return {
    visibility,
    horizonElevationDeg,
    sunElevationDeg,
    sampleCount,
  };
}

export function raymarchTerrainHorizonOcclusion(
  viewPosition: { readonly x: number; readonly y: number; readonly z: number },
  sunDirection: { readonly x: number; readonly y: number; readonly z: number },
  sunElevationDeg: number,
  heightfield: TerrainHeightfieldAuthority | null,
  stepM = TERRAIN_HORIZON_SAMPLE_STEP_M,
): HorizonOcclusionResult {
  if (!heightfield || !Number.isFinite(stepM) || stepM <= 0) {
    return {
      visibility: 1,
      horizonElevationDeg: -90,
      sunElevationDeg,
      sampleCount: 0,
    };
  }

  const horizLen = Math.hypot(sunDirection.x, sunDirection.z);
  if (!Number.isFinite(horizLen) || horizLen <= 1e-6) {
    return {
      visibility: 1,
      horizonElevationDeg: -90,
      sunElevationDeg,
      sampleCount: 0,
    };
  }

  const dirX = sunDirection.x / horizLen;
  const dirZ = sunDirection.z / horizLen;
  const maxDistanceM = Math.hypot(heightfield.extentM[0], heightfield.extentM[1]);
  const totalSteps = Math.ceil(maxDistanceM / stepM);

  const samples: Array<readonly [number, number]> = [];
  for (let i = 1; i <= totalSteps; i++) {
    const distanceM = i * stepM;
    const sampleX = viewPosition.x + dirX * distanceM;
    const sampleZ = viewPosition.z + dirZ * distanceM;
    const heightM = sampleHeightfieldBilinear(heightfield, sampleX, sampleZ);
    if (heightM === null) {
      if (distanceM >= TERRAIN_HORIZON_MIN_SAMPLE_DISTANCE_M) {
        break;
      }
      continue;
    }
    if (distanceM >= TERRAIN_HORIZON_MIN_SAMPLE_DISTANCE_M) {
      samples.push([distanceM, heightM]);
    }
  }

  return computeHorizonVisibilityFromSamples(viewPosition.y, sunElevationDeg, samples);
}

export class TerrainHorizonOcclusionCache {
  private lastField: TerrainHeightfieldAuthority | null = null;
  private lastHeightsRef: Float32Array | null = null;
  private lastX = Number.NaN;
  private lastY = Number.NaN;
  private lastZ = Number.NaN;
  private lastSunX = Number.NaN;
  private lastSunY = Number.NaN;
  private lastSunZ = Number.NaN;
  private lastSunElev = Number.NaN;
  private cached: HorizonOcclusionResult = {
    visibility: 1,
    horizonElevationDeg: -90,
    sunElevationDeg: 90,
    sampleCount: 0,
  };

  evaluate(
    viewPosition: { readonly x: number; readonly y: number; readonly z: number },
    sunDirection: { readonly x: number; readonly y: number; readonly z: number },
    sunElevationDeg: number,
    heightfield: TerrainHeightfieldAuthority | null,
  ): HorizonOcclusionResult {
    const sameField =
      heightfield === this.lastField && (heightfield?.heights ?? null) === this.lastHeightsRef;
    const samePos =
      Math.abs(viewPosition.x - this.lastX) < 0.25 &&
      Math.abs(viewPosition.y - this.lastY) < 0.25 &&
      Math.abs(viewPosition.z - this.lastZ) < 0.25;
    const sameSun =
      Math.abs(sunDirection.x - this.lastSunX) < 1e-4 &&
      Math.abs(sunDirection.y - this.lastSunY) < 1e-4 &&
      Math.abs(sunDirection.z - this.lastSunZ) < 1e-4 &&
      Math.abs(sunElevationDeg - this.lastSunElev) < 0.01;

    if (sameField && samePos && sameSun) {
      return this.cached;
    }

    this.lastField = heightfield;
    this.lastHeightsRef = heightfield?.heights ?? null;
    this.lastX = viewPosition.x;
    this.lastY = viewPosition.y;
    this.lastZ = viewPosition.z;
    this.lastSunX = sunDirection.x;
    this.lastSunY = sunDirection.y;
    this.lastSunZ = sunDirection.z;
    this.lastSunElev = sunElevationDeg;
    this.cached = raymarchTerrainHorizonOcclusion(
      viewPosition,
      sunDirection,
      sunElevationDeg,
      heightfield,
    );
    return this.cached;
  }

  invalidate(): void {
    this.lastField = null;
    this.lastHeightsRef = null;
  }
}
