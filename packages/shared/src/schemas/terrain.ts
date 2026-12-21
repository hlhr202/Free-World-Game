import { z } from 'zod';

const Vec2Schema = z.tuple([z.number(), z.number()]);
const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
const IntVec2Schema = z.tuple([z.number().int().positive(), z.number().int().positive()]);

export const TerrainProfileSchema = z.object({
  sourceRecipe: z.string(),
  seed: z.number().int(),
  worldSize: z.number().positive(),
  gridSize: z.number().int().positive(),
  amplitude: z.number(),
  frequency: z.number().positive(),
  chunkCount: z.number().int().positive(),
  carveTransition: z.number().min(0),
  supportPad: z.number().min(0),
});

export const TerrainDomainSchema = z.object({
  originXzM: Vec2Schema,
  extentM: Vec2Schema,
  resolution: IntVec2Schema,
  coordinateConvention: z.literal('WorldXzYUp'),
  edgeSampling: z.literal('Clamp'),
});

export const TerrainPlayableCoreSchema = z.object({
  originXzM: Vec2Schema,
  extentM: Vec2Schema,
  resolution: IntVec2Schema,
});

export const TerrainNaturalBoundarySchema = z.object({
  algorithmVersion: z.number().int().positive(),
  expression: z.literal('PlateauDownfold'),
  bandWidthM: z.number().positive(),
  dropM: z.number().min(0),
});

export const BaseLandformOctaveSchema = z.object({
  wavelengthM: z.number().positive(),
  amplitude: z.number(),
});

export const MountainChainSchema = z.object({
  anchorsXzM: z.array(Vec2Schema).min(2),
  widthM: z.number().positive(),
  falloffM: z.number().positive(),
  strength: z.number().min(0),
});

export const RidgeBandSchema = z.object({
  purpose: z.enum(['Massif', 'Secondary', 'Crag']),
  wavelengthM: z.number().positive(),
  amplitudeWeight: z.number().min(0),
  sharpness: z.number().positive(),
});

export const TerrainOperatorSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('BaseLandform'),
    id: z.string(),
    algorithmVersion: z.number().int(),
    config: z.object({
      baseHeightM: z.number(),
      amplitudeM: z.number(),
      octaves: z.array(BaseLandformOctaveSchema),
      basinEnvelope: z.object({
        centerXzM: Vec2Schema,
        innerRadiiM: Vec2Schema,
        shoulderWidthM: z.number().positive(),
        rimHeightM: z.number(),
      }),
    }),
  }),
  z.object({
    kind: z.literal('DomainWarp'),
    id: z.string(),
    algorithmVersion: z.number().int(),
    config: z.object({
      wavelengthM: z.number().positive(),
      amplitudeM: z.number(),
    }),
  }),
  z.object({
    kind: z.literal('DirectionalMountainMask'),
    id: z.string(),
    algorithmVersion: z.number().int(),
    config: z.object({
      chains: z.array(MountainChainSchema),
      smoothUnion: z.number().min(0),
    }),
  }),
  z.object({
    kind: z.literal('MaskedRidges'),
    id: z.string(),
    algorithmVersion: z.number().int(),
    config: z.object({
      amplitudeM: z.number(),
      bands: z.array(RidgeBandSchema),
    }),
  }),
  z.object({
    kind: z.literal('DeterministicErosion'),
    id: z.string(),
    algorithmVersion: z.number().int(),
    config: z.object({
      iterations: z.number().int().nonnegative(),
      thermalRate: z.number().min(0),
      incisionRate: z.number().min(0),
      haloSamples: z.number().int().nonnegative(),
      boundary: z.literal('Clamp'),
    }),
  }),
  z.object({
    kind: z.literal('GameplayCarve'),
    id: z.string(),
    algorithmVersion: z.number().int(),
    config: z.object({
      smoothingM: z.number().min(0),
    }),
  }),
  z.object({
    kind: z.literal('SurfaceClassification'),
    id: z.string(),
    algorithmVersion: z.number().int(),
    config: z.object({
      moistureBias: z.number(),
      exposureBias: z.number(),
    }),
  }),
]);

export const TerrainConstraintSchema = z.object({
  id: z.string(),
  kind: z.enum(['Road', 'Platform', 'Flatten']),
  pointsXzM: z.array(Vec2Schema).min(1),
  radiusM: z.number().positive(),
  blendM: z.number().min(0),
  targetHeightM: z.number(),
});

export const TerrainRecipeSchema = z.object({
  schemaMajor: z.number().int(),
  generatorContract: z.number().int(),
  rootSeed: z.number().int().nonnegative(),
  domain: TerrainDomainSchema,
  playableCore: TerrainPlayableCoreSchema.nullable(),
  naturalBoundary: TerrainNaturalBoundarySchema.nullable(),
  operators: z.array(TerrainOperatorSchema),
  constraints: z.array(TerrainConstraintSchema),
  requiredOutputs: z.array(z.enum(['Height', 'SemanticWeights', 'GameplayMask'])),
  budgets: z.object({
    maxBuildTimeMs: z.number().int().positive(),
    maxPeakMemoryBytes: z.number().int().positive(),
    maxOperatorCount: z.number().int().positive(),
    maxErosionIterations: z.number().int().nonnegative(),
  }),
});

export const TerrainRecipeCatalogSchema = z.object({
  schemaEpoch: z.number().int(),
  activeProfile: z.string(),
  activeRecipe: z.string(),
  profiles: z
    .object({
      default: TerrainProfileSchema,
    })
    .catchall(TerrainProfileSchema),
  recipes: z
    .object({
      'showcase/cdlod': TerrainRecipeSchema,
    })
    .catchall(TerrainRecipeSchema),
});

export const MacroSurfaceChannelSchema = z.object({
  colorLinear: Vec3Schema,
  roughness: z.number().min(0).max(1),
  reflectance: z.number().min(0).max(1),
  clearcoat: z.number().min(0).max(1),
  clearcoatRoughness: z.number().min(0).max(1),
});

export const TerrainMaterialSchema = z.object({
  schemaMajor: z.number().int(),
  textures: z.object({
    albedoArrayPath: z.string(),
    normalRoughnessArrayPath: z.string(),
    layers: z.tuple([z.literal('Grass'), z.literal('DirtPath'), z.literal('Rock')]),
  }),
  physicalTextureScalePerM: z.number().positive(),
  macroSurface: z.object({
    algorithm: z.literal('SnapshotSignalsV1'),
    grass: MacroSurfaceChannelSchema,
    dirt: MacroSurfaceChannelSchema,
    rock: MacroSurfaceChannelSchema,
    damp: MacroSurfaceChannelSchema,
  }),
  detailLod: z.object({
    dampTintLinear: Vec3Schema,
    dampStrength: z.number().min(0).max(1),
    mesoFadeMPerPixel: Vec2Schema,
    microFadeMPerPixel: Vec2Schema,
    mesoDetailWeight: z.number().min(0),
    microNormalStrength: z.number().min(0),
  }),
});

export const TerrainMaterialCatalogSchema = z.object({
  schemaEpoch: z.number().int(),
  activeMaterial: z.string(),
  materials: z
    .object({
      default: TerrainMaterialSchema,
    })
    .catchall(TerrainMaterialSchema),
});

export type TerrainProfile = z.infer<typeof TerrainProfileSchema>;
export type TerrainOperator = z.infer<typeof TerrainOperatorSchema>;
export type TerrainConstraint = z.infer<typeof TerrainConstraintSchema>;
export type TerrainRecipe = z.infer<typeof TerrainRecipeSchema>;
export type TerrainRecipeCatalog = z.infer<typeof TerrainRecipeCatalogSchema>;
export type MacroSurfaceChannel = z.infer<typeof MacroSurfaceChannelSchema>;
export type TerrainMaterial = z.infer<typeof TerrainMaterialSchema>;
export type TerrainMaterialCatalog = z.infer<typeof TerrainMaterialCatalogSchema>;
