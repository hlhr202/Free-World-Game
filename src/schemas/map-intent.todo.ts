import { z } from 'zod';
import type { TerrainRecipe } from './terrain';

/**
 * TODO(nl-map-compiler): Natural-language MapIntent compiler & narrative/path solver.
 *
 * Reserves the typed Zod v4 input schema and async compilation entry point
 * producing a deterministic `TerrainRecipe`.
 */

export const MapIntentBiomeSchema = z.enum([
  'temperate_meadow',
  'alpine_ridge',
  'ancient_ruins',
  'wetland_basin',
]);

export const MapIntentLandmarkSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['ruin', 'beacon', 'bridge', 'camp', 'lookout']),
  hintXzM: z.tuple([z.number(), z.number()]).optional(),
  radiusM: z.number().positive(),
});

export const MapIntentPathSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['road', 'trail', 'riverbed']),
  waypointsXzM: z.array(z.tuple([z.number(), z.number()])).min(2),
  widthM: z.number().positive(),
});

export const MapIntentSchema = z.object({
  schemaVersion: z.literal(1),
  prompt: z.string().min(1),
  seed: z.number().int().nonnegative().optional(),
  biome: MapIntentBiomeSchema.default('temperate_meadow'),
  worldExtentM: z.tuple([z.number().positive(), z.number().positive()]).default([1600, 1600]),
  playableCoreExtentM: z.tuple([z.number().positive(), z.number().positive()]).default([200, 200]),
  reliefScale: z.number().min(0.1).max(4.0).default(1.0),
  landmarks: z.array(MapIntentLandmarkSchema).default([]),
  paths: z.array(MapIntentPathSchema).default([]),
  narrativeTags: z.array(z.string().min(1)).default([]),
});

export type MapIntentBiome = z.infer<typeof MapIntentBiomeSchema>;
export type MapIntentLandmark = z.infer<typeof MapIntentLandmarkSchema>;
export type MapIntentPath = z.infer<typeof MapIntentPathSchema>;
export type MapIntent = z.input<typeof MapIntentSchema>;
export type ParsedMapIntent = z.infer<typeof MapIntentSchema>;

export interface MapIntentCompileResult {
  readonly todoTag: 'TODO(nl-map-compiler)';
  readonly intent: ParsedMapIntent;
  readonly recipe: TerrainRecipe;
  readonly warnings: readonly string[];
  readonly compilerVersion: string;
}

export class NotImplementedError extends Error {
  readonly code = 'NOT_IMPLEMENTED' as const;
  readonly featureTag: string;

  constructor(featureTag: string, detail?: string) {
    super(detail ? `${featureTag}: ${detail}` : `${featureTag} is not implemented`);
    this.name = 'NotImplementedError';
    this.featureTag = featureTag;
  }
}

export async function compileMapIntentToRecipe(intent: MapIntent): Promise<TerrainRecipe> {
  MapIntentSchema.parse(intent);
  throw new NotImplementedError(
    'TODO(nl-map-compiler)',
    'Natural-language MapIntent -> TerrainRecipe compilation is not yet implemented',
  );
}
