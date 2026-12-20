import { z } from 'zod';

/**
 * TODO(multi-region-hydrology): Multi-region streaming, floating origin & global hydrology.
 *
 * The initial migration runs as a single 1600x1600 m region (`DEFAULT_SINGLE_REGION_ID`)
 * without porting the 6,800 LOC offline `i128` polygon-clipping hydrology prototype.
 * Future streaming regions & river network topology plug in behind these contracts.
 */

export const RegionIdSchema = z
  .string()
  .min(1)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'RegionId must be lowercase alphanumeric/underscore/hyphen');

export type RegionId = z.infer<typeof RegionIdSchema>;

export const DEFAULT_SINGLE_REGION_ID: RegionId = 'showcase_main';

export const RegionBoundsSchema = z.object({
  regionId: RegionIdSchema,
  originXzM: z.tuple([z.number(), z.number()]),
  extentM: z.tuple([z.number().positive(), z.number().positive()]),
  elevationRangeM: z.tuple([z.number(), z.number()]).refine(([minY, maxY]) => maxY > minY, {
    message: 'elevationRangeM max must exceed min',
  }),
});

export type RegionBounds = z.infer<typeof RegionBoundsSchema>;

export const DEFAULT_SINGLE_REGION_BOUNDS: RegionBounds = {
  regionId: DEFAULT_SINGLE_REGION_ID,
  originXzM: [-800, -800],
  extentM: [1600, 1600],
  elevationRangeM: [-200, 600],
};

export interface FloatingOriginContext {
  readonly todoTag: 'TODO(multi-region-hydrology)';
  readonly activeRegionId: RegionId;
  readonly originWorldOffsetM: readonly [number, number, number];
  readonly recenterThresholdM: number;
  toLocalPosition(worldX: number, worldY: number, worldZ: number): [number, number, number];
  toWorldPosition(localX: number, localY: number, localZ: number): [number, number, number];
}

export interface HydrologyFlowSample {
  readonly regionId: RegionId;
  readonly accumulation: number;
  readonly flowDirXz: readonly [number, number];
  readonly speedMps: number;
  readonly channelWidthM: number;
  readonly waterDepthM: number;
}

export interface HydrologyFlowQuery {
  readonly todoTag: 'TODO(multi-region-hydrology)';
  readonly regionId: RegionId;
  sampleFlowAt(worldX: number, worldZ: number): HydrologyFlowSample;
  sampleDrainageBasinId(worldX: number, worldZ: number): string | null;
}

export function createSingleRegionFloatingOrigin(
  regionId: RegionId = DEFAULT_SINGLE_REGION_ID,
): FloatingOriginContext {
  return {
    todoTag: 'TODO(multi-region-hydrology)',
    activeRegionId: regionId,
    originWorldOffsetM: [0, 0, 0],
    recenterThresholdM: Number.POSITIVE_INFINITY,
    toLocalPosition(worldX: number, worldY: number, worldZ: number): [number, number, number] {
      return [worldX, worldY, worldZ];
    },
    toWorldPosition(localX: number, localY: number, localZ: number): [number, number, number] {
      return [localX, localY, localZ];
    },
  };
}

export function createNoopHydrologyFlowQuery(
  regionId: RegionId = DEFAULT_SINGLE_REGION_ID,
): HydrologyFlowQuery {
  const dryFlow: HydrologyFlowSample = {
    regionId,
    accumulation: 0,
    flowDirXz: [0, 0],
    speedMps: 0,
    channelWidthM: 0,
    waterDepthM: 0,
  };

  return {
    todoTag: 'TODO(multi-region-hydrology)',
    regionId,
    sampleFlowAt(): HydrologyFlowSample {
      return dryFlow;
    },
    sampleDrainageBasinId(): string | null {
      return null;
    },
  };
}
