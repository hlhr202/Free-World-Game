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

export const TerrainConstraintNodeSchema = z.object({
  xzM: Vec2Schema,
  elevationM: z.number().min(-200).max(600),
  halfWidthM: z.number().min(0.5).max(120),
});

export const TerrainConstraintSchema = z.object({
  id: z.string(),
  kind: z.enum(['Road', 'Platform', 'Flatten']),
  nodes: z.array(TerrainConstraintNodeSchema).min(1),
  blendM: z.number().min(0).max(80),
  cutSlopeRatio: z.number().min(0.5).max(8.0),
  fillSlopeRatio: z.number().min(0.5).max(8.0),
  roundingM: z.number().min(0).max(40),
});

export const WATER_OPTICAL_PRESET_IDS = [
  'AlpineClear',
  'MountainStream',
  'SiltyRiver',
  'DeepOcean',
] as const;

export const WaterOpticalPresetIdSchema = z.enum(WATER_OPTICAL_PRESET_IDS);

export const WaterOpticalOverrideSchema = z.object({
  extinctionRgbPerM: Vec3Schema,
  scatterAlbedoLinear: Vec3Schema,
  foamIntensityScale: z.number().min(0).max(3),
  causticsIntensityScale: z.number().min(0).max(3),
});

export const OceanConfigSchema = z.object({
  enabled: z.boolean(),
  seaLevelM: z.number().min(-120).max(120),
  airWallHalfExtentM: z.number().min(160).max(1272),
  coastlinePointsXzM: z.array(Vec2Schema).min(4),
  coastlineMicroPerturbM: z.number().min(0).max(45),
  coastalLowlandWidthM: z.number().min(40).max(600),
  coastalBeachWidthM: z.number().min(0).max(120),
  waveAmplitudeScale: z.number().min(0).max(3),
  opticalPreset: WaterOpticalPresetIdSchema,
  opticalOverride: WaterOpticalOverrideSchema.nullable(),
});

export const LakeElevationModeSchema = z.enum(['AutoBasinFit', 'Manual']);

export const LakeShelfProfileSchema = z.enum(['SandyBeach', 'AlpineTarn', 'TerracedFord']);

export const RiverNodeSchema = z.object({
  xzM: Vec2Schema,
  halfWidthM: z.number().min(0.5).max(120),
  depthM: z.number().min(0.1).max(30),
  elevationOffsetM: z.number().min(-40).max(40),
});

export const LakeWaterBodySchema = z.object({
  kind: z.literal('Lake'),
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean(),
  pointsXzM: z.array(Vec2Schema).min(3),
  elevationMode: LakeElevationModeSchema,
  surfaceElevationM: z.number().min(-150).max(300),
  maxDepthM: z.number().min(0.2).max(60),
  shelfWidthM: z.number().min(0).max(120),
  shelfProfile: LakeShelfProfileSchema,
  embankmentSlopeRatio: z.number().min(0.4).max(8),
  opticalPreset: WaterOpticalPresetIdSchema,
  opticalOverride: WaterOpticalOverrideSchema.nullable(),
});

export const RiverWaterBodySchema = z.object({
  kind: z.literal('River'),
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean(),
  nodes: z.array(RiverNodeSchema).min(2),
  minHydraulicSlope: z.number().min(0).max(0.2),
  incisionDepthM: z.number().min(0).max(20),
  bankBlendM: z.number().min(0.5).max(80),
  bankSlopeRatio: z.number().min(1.2).max(8.0),
  alluvialFanScale: z.number().min(0).max(2.5),
  flowSpeedScale: z.number().min(0).max(4),
  opticalPreset: WaterOpticalPresetIdSchema,
  opticalOverride: WaterOpticalOverrideSchema.nullable(),
});

export const IslandWaterBodySchema = z.object({
  kind: z.literal('Island'),
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean(),
  pointsXzM: z.array(Vec2Schema).min(3),
  crestAboveWaterM: z.number().min(0.1).max(40),
  shoreFalloffM: z.number().min(0.5).max(80),
});

export const WaterBodySchema = z.discriminatedUnion('kind', [
  LakeWaterBodySchema,
  RiverWaterBodySchema,
  IslandWaterBodySchema,
]);

export const TerrainRecipeSchema = z.object({
  schemaMajor: z.number().int(),
  generatorContract: z.number().int(),
  rootSeed: z.number().int().nonnegative(),
  domain: TerrainDomainSchema,
  playableCore: TerrainPlayableCoreSchema.nullable(),
  naturalBoundary: TerrainNaturalBoundarySchema.nullable(),
  ocean: OceanConfigSchema,
  waterBodies: z.array(WaterBodySchema),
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

export const ShoreWetnessConfigSchema = z.object({
  wetBandHeightM: z.number().min(0).max(5),
  porosityDarkeningScale: z.number().min(0).max(1.5),
  wetClearcoatStrength: z.number().min(0).max(1),
});

export const TerrainMaterialSchema = z.object({
  schemaMajor: z.number().int(),
  textures: z.object({
    albedoArrayPath: z.string(),
    normalRoughnessArrayPath: z.string(),
    layers: z.tuple([z.literal('Grass'), z.literal('DirtPath'), z.literal('Rock')]),
    sedimentAlbedoArrayPath: z.string(),
    sedimentNormalRoughnessArrayPath: z.string(),
    sedimentLayers: z.tuple([
      z.literal('CoastalSand'),
      z.literal('RiverPebble'),
      z.literal('SiltMud'),
    ]),
  }),
  physicalTextureScalePerM: z.number().positive(),
  physicalSedimentScalePerM: z.number().positive(),
  macroSurface: z.object({
    algorithm: z.literal('SnapshotSignalsV1'),
    grass: MacroSurfaceChannelSchema,
    dirt: MacroSurfaceChannelSchema,
    rock: MacroSurfaceChannelSchema,
    damp: MacroSurfaceChannelSchema,
    coastalSand: MacroSurfaceChannelSchema,
    riverPebble: MacroSurfaceChannelSchema,
    siltMud: MacroSurfaceChannelSchema,
  }),
  shoreWetness: ShoreWetnessConfigSchema,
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

export type WaterOpticalPresetId = z.infer<typeof WaterOpticalPresetIdSchema>;
export type WaterOpticalOverride = z.infer<typeof WaterOpticalOverrideSchema>;
export type OceanConfig = z.infer<typeof OceanConfigSchema>;
export type LakeElevationMode = z.infer<typeof LakeElevationModeSchema>;
export type LakeShelfProfile = z.infer<typeof LakeShelfProfileSchema>;
export type RiverNode = z.infer<typeof RiverNodeSchema>;
export type LakeWaterBody = z.infer<typeof LakeWaterBodySchema>;
export type RiverWaterBody = z.infer<typeof RiverWaterBodySchema>;
export type IslandWaterBody = z.infer<typeof IslandWaterBodySchema>;
export type WaterBody = z.infer<typeof WaterBodySchema>;
export type ShoreWetnessConfig = z.infer<typeof ShoreWetnessConfigSchema>;
export type TerrainProfile = z.infer<typeof TerrainProfileSchema>;
export type TerrainOperator = z.infer<typeof TerrainOperatorSchema>;
export type TerrainConstraintNode = z.infer<typeof TerrainConstraintNodeSchema>;
export type TerrainConstraint = z.infer<typeof TerrainConstraintSchema>;
export type TerrainRecipe = z.infer<typeof TerrainRecipeSchema>;
export type TerrainRecipeCatalog = z.infer<typeof TerrainRecipeCatalogSchema>;
export type MacroSurfaceChannel = z.infer<typeof MacroSurfaceChannelSchema>;
export type TerrainMaterial = z.infer<typeof TerrainMaterialSchema>;
export type TerrainMaterialCatalog = z.infer<typeof TerrainMaterialCatalogSchema>;
