import { z } from 'zod';
import { TransformSchema } from './prefab';

export const LevelInstanceSchema = z.object({
  id: z.string(),
  prefab: z.string(),
  transform: TransformSchema,
  enemyArchetype: z.string().nullable().optional(),
  name: z.string().optional(),
  parentId: z.string().nullable().optional(),
  visible: z.boolean().optional(),
  locked: z.boolean().optional(),
});

export const LevelGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable().optional(),
  visible: z.boolean().optional(),
  locked: z.boolean().optional(),
  collapsed: z.boolean().optional(),
});

export const WorldTerrainBindingSchema = z.object({
  terrainProfile: z.string(),
  recipe: z.string(),
  materialProfile: z.string(),
  vegetationProfile: z.string(),
  renderer: z.object({
    kind: z.literal('UnifiedCdlod'),
    contractVersion: z.number().int().positive(),
  }),
});

export const CloudOverrideSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('Profile'), profile: z.string() }),
  z.object({ kind: z.literal('None') }),
]);

export const LevelDocumentSchema = z.object({
  schemaEpoch: z.number().int(),
  instances: z.array(LevelInstanceSchema),
  groups: z.array(LevelGroupSchema).optional(),
  skyProfile: z.string().nullable(),
  worldTerrain: WorldTerrainBindingSchema.nullable(),
  environmentBundleProfile: z.string().nullable(),
  timeOfDayProfile: z.string().nullable(),
  cloudOverride: CloudOverrideSchema,
  cloudProfile: z.string().nullable(),
  gameplayProfile: z.string().nullable(),
});

export type LevelInstance = z.infer<typeof LevelInstanceSchema>;
export type LevelGroup = z.infer<typeof LevelGroupSchema>;
export type WorldTerrainBinding = z.infer<typeof WorldTerrainBindingSchema>;
export type LevelDocument = z.infer<typeof LevelDocumentSchema>;
