/**
 * TODO(water-platform): Physical water rendering & surface query contract.
 *
 * Legacy `water_capability.rs` (unmounted) and `water_fft_prototype.wgsl` (`rgba8unorm` stub)
 * are intentionally NOT ported. Future implementation will use:
 *  - TSL background-depth Beer-Lambert refraction absorption
 *  - Valve dual-phase FlowMap for river currents
 *  - `rgba16float` Stockham spectral IFFT WebGPU Compute for ocean/lake waves
 *
 * Pass slot position: after volumetric cloud composite and before transparent geometry.
 */

export type WaterRenderPassStage = 'after-clouds-before-transparents';

export type WaterPlannedTechnique =
  | 'beer-lambert-absorption'
  | 'valve-flowmap'
  | 'stockham-fft-rgba16float';

export interface WaterSurfaceSample {
  readonly heightY: number;
  readonly normal: readonly [number, number, number];
  readonly flowVelocityXz: readonly [number, number];
  readonly depthM: number;
  readonly submerged: boolean;
  readonly foamFactor: number;
}

export interface WaterSurfaceQuery {
  sampleAt(worldX: number, worldZ: number, timeSeconds: number): WaterSurfaceSample;
  isSubmerged(worldX: number, worldY: number, worldZ: number, timeSeconds: number): boolean;
  getSeaLevelY(): number;
}

export interface WaterRenderPassSlot {
  readonly todoTag: 'TODO(water-platform)';
  readonly stage: WaterRenderPassStage;
  readonly plannedTechniques: readonly WaterPlannedTechnique[];
  readonly fftStorageFormat: 'rgba16float';
  readonly enabled: boolean;
  attachPass?(colorNode: unknown, depthNode: unknown): unknown;
  update?(dt: number, elapsedSeconds: number, query: WaterSurfaceQuery): void;
  dispose?(): void;
}

export function createNoopWaterQuery(seaLevelY = 0): WaterSurfaceQuery {
  const drySample: WaterSurfaceSample = {
    heightY: seaLevelY,
    normal: [0, 1, 0],
    flowVelocityXz: [0, 0],
    depthM: 0,
    submerged: false,
    foamFactor: 0,
  };

  return {
    sampleAt(): WaterSurfaceSample {
      return drySample;
    },
    isSubmerged(): boolean {
      return false;
    },
    getSeaLevelY(): number {
      return seaLevelY;
    },
  };
}

export function createNoopWaterRenderPassSlot(): WaterRenderPassSlot {
  return {
    todoTag: 'TODO(water-platform)',
    stage: 'after-clouds-before-transparents',
    plannedTechniques: ['beer-lambert-absorption', 'valve-flowmap', 'stockham-fft-rgba16float'],
    fftStorageFormat: 'rgba16float',
    enabled: false,
    attachPass(colorNode: unknown): unknown {
      return colorNode;
    },
    update(): void {},
    dispose(): void {},
  };
}
