import { z } from 'zod';

const Vec2Schema = z.tuple([z.number(), z.number()]);
const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
const Vec4Schema = z.tuple([z.number(), z.number(), z.number(), z.number()]);

export const TransformSchema = z.object({
  translation: Vec3Schema,
  rotation: z.object({
    x: z.number(),
    y: z.number(),
    z: z.number(),
    w: z.number(),
  }),
  scale: Vec3Schema,
});

export const ColliderModeSchema = z.enum(['auto', 'none']);

export const PrimitiveMeshSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('Box'), size: Vec3Schema }),
  z.object({
    kind: z.literal('Cylinder'),
    radius: z.number().positive(),
    height: z.number().positive(),
  }),
  z.object({ kind: z.literal('Plane'), size: Vec2Schema }),
  z.object({ kind: z.literal('Sphere'), radius: z.number().positive() }),
]);

export const PrefabMaterialSchema = z.object({
  baseColorSrgba: z.object({
    red: z.number().min(0).max(1),
    green: z.number().min(0).max(1),
    blue: z.number().min(0).max(1),
    alpha: z.number().min(0).max(1),
  }),
  roughness: z.number().min(0).max(1),
  metallic: z.number().min(0).max(1),
  reflectance: z.number().min(0).max(1),
  clearcoat: z.number().min(0).max(1),
  clearcoatRoughness: z.number().min(0).max(1),
  emissiveLinearRgba: Vec4Schema.nullable(),
});

export const PrefabBodySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('Primitive'),
    mesh: PrimitiveMeshSchema,
    material: PrefabMaterialSchema,
  }),
  z.object({
    kind: z.literal('IntentMarker'),
    marker: z.enum(['EncounterTrigger', 'EnemySpawn', 'ObjectiveBeacon', 'PlayerSpawn']),
  }),
  z.object({
    kind: z.literal('ExternalScene'),
    assetPath: z.string(),
    sceneIndex: z.number().int().nonnegative(),
  }),
]);

export const PrefabPlacementSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('TerrainGrounded'), yOffset: z.number() }),
]);

export const PrefabSemanticSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('Gameplay'),
    role: z.enum(['EncounterTrigger', 'EnemySpawn', 'ObjectiveBeacon', 'PlayerSpawn']),
  }),
  z.object({
    kind: z.literal('SceneElement'),
    role: z.enum(['EmissiveBeacon', 'BrokenWall', 'Rock', 'Pillar']),
  }),
]);

export const PrefabConcreteSpecSchema = z.object({
  body: PrefabBodySchema,
  placement: PrefabPlacementSchema.optional(),
  semantic: PrefabSemanticSchema.nullable().optional(),
  tags: z.array(z.string()).optional(),
});

export const PrefabOverridesSchema = z.object({
  tags: z.array(z.string()).nullable().optional(),
});

export const PrefabSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('Concrete'),
    spec: PrefabConcreteSpecSchema,
  }),
  z.object({
    kind: z.literal('Variant'),
    basePrefab: z.string(),
    rootOverrides: PrefabOverridesSchema.optional(),
  }),
]);

export const PrefabChildSchema = z.object({
  id: z.string(),
  prefab: z.string(),
  transform: TransformSchema,
});

export const PrefabChildOverrideSchema = z.object({
  target: z.string(),
  transform: TransformSchema.nullable().optional(),
  overrides: PrefabOverridesSchema.optional(),
});

export const PrefabDefinitionSchema = z.object({
  schemaEpoch: z.number().int(),
  id: z.string(),
  displayName: z.string(),
  colliderMode: ColliderModeSchema,
  source: PrefabSourceSchema,
  children: z.array(PrefabChildSchema).optional(),
  childOverrides: z.array(PrefabChildOverrideSchema).optional(),
  removedChildren: z.array(z.string()).optional(),
});

export const PrefabsCatalogSchema = z.object({
  schemaEpoch: z.number().int(),
  prefabs: z.record(z.string(), PrefabDefinitionSchema),
});

export type TransformSpec = z.infer<typeof TransformSchema>;
export type ColliderMode = z.infer<typeof ColliderModeSchema>;
export type PrimitiveMeshSpec = z.infer<typeof PrimitiveMeshSchema>;
export type PrefabMaterialSpec = z.infer<typeof PrefabMaterialSchema>;
export type PrefabBodySpec = z.infer<typeof PrefabBodySchema>;
export type PrefabConcreteSpec = z.infer<typeof PrefabConcreteSpecSchema>;
export type PrefabDefinition = z.infer<typeof PrefabDefinitionSchema>;
export type PrefabsCatalog = z.infer<typeof PrefabsCatalogSchema>;
