import { z } from 'zod';

const Vec2Schema = z.tuple([z.number(), z.number()]);
const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
const Vec4Schema = z.tuple([z.number(), z.number(), z.number(), z.number()]);

export const TreeMaterialSchema = z.object({
  id: z.string(),
  barkSourceAssetId: z.string(),
  leafSourceAssetId: z.string(),
  barkTileSizeM: Vec2Schema,
  leafSizeM: Vec2Schema,
  paletteLinear: z.array(Vec4Schema),
  normalStrength: z.number().min(0),
  barkRoughness: z.number().min(0).max(1),
  leafRoughness: z.number().min(0).max(1),
  leafAlphaCutoff: z.number().min(0).max(1),
  atlas: z.object({
    columns: z.number().int().positive(),
    rows: z.number().int().positive(),
    paddingPx: z.number().int().nonnegative(),
  }),
  provenanceAssetIds: z.array(z.string()),
});

export const TreeVariantSeedSchema = z.object({
  id: z.string(),
  seed: z.number().int().nonnegative(),
  collisionProxy: z.object({
    centerYM: z.number(),
    heightM: z.number().positive(),
    radiusM: z.number().positive(),
  }),
  impostorBillboardSizeM: Vec2Schema,
});

export const TreeSpeciesSchema = z.object({
  id: z.string(),
  generatorContract: z.string(),
  materialId: z.string(),
  activeFingerprint: z.string(),
  variantSeeds: z.array(TreeVariantSeedSchema),
  morphology: z.object({
    heightM: Vec2Schema,
    dbhM: Vec2Schema,
    crownRadiusM: Vec2Schema,
    rootFlareRatio: Vec2Schema,
    trunkTaper: Vec2Schema,
    branchLevels: z.tuple([z.number().int(), z.number().int()]),
    tropism: Vec3Schema,
  }),
  runtimeScale: z.object({
    radialXz: Vec2Schema,
    heightY: Vec2Schema,
    requireEqualXz: z.boolean(),
  }),
  lodBudgets: z.array(
    z.object({
      level: z.enum(['Lod0', 'Lod1', 'Lod2', 'Impostor']),
      maxTriangles: z.number().int().positive(),
      maxPrimitives: z.number().int().positive(),
      maxGeometryErrorM: z.number().min(0),
    }),
  ),
  bakeBudget: z.object({
    maxBuildMemoryBytes: z.number().int().positive(),
    maxBuildSeconds: z.number().int().positive(),
    impostorViewCount: z.number().int().positive(),
  }),
  collisionProxy: z.object({
    trunkRadiusScale: z.number().positive(),
    heightScale: z.number().positive(),
  }),
});

export const FamilyRefSchema = z.object({
  familyId: z.string(),
  fingerprint: z.string(),
});

export const EcologyFilterSchema = z.object({
  heightM: Vec2Schema,
  slopeDegrees: Vec2Schema,
  grassWeight: Vec2Schema,
  dirtWeight: Vec2Schema,
  rockWeight: Vec2Schema,
  dampWeight: Vec2Schema,
  moisture: Vec2Schema,
  exposure: Vec2Schema,
  gameplayMaskMax: z.number().min(0),
  exclusionMaskMax: z.number().min(0),
});

export const LodPolicySchema = z.object({
  metric: z.enum(['ScreenCoverage', 'ProjectedError']),
  thresholdPx: z.number().positive(),
  hysteresis: z.object({
    splitThresholdPx: z.number().positive(),
    mergeThresholdPx: z.number().positive(),
  }),
  allowedLevels: z.object({
    minLevel: z.number().int().nonnegative(),
    maxLevel: z.number().int().nonnegative(),
  }),
  estimatedCost: z.object({
    evaluationUnits: z.number().int().nonnegative(),
    buildUnits: z.number().int().nonnegative(),
    applyUnits: z.number().int().nonnegative(),
  }),
  qualityBias: z.object({
    low: z.number().positive(),
    balanced: z.number().positive(),
    high: z.number().positive(),
  }),
});

export const LayerIntentSchema = z.object({
  layerClass: z.enum(['Dense', 'Sparse', 'Tree', 'Structural']),
  layerOrder: z.number().int().nonnegative(),
  families: z.array(FamilyRefSchema),
  paletteLinear: z.array(Vec3Schema),
  windResponse: z.number().min(0),
  ecology: EcologyFilterSchema,
  authoredClearanceM: z.number().min(0),
});

export const DenseLayerSchema = z.object({
  layerId: z.string(),
  intent: LayerIntentSchema,
  value: z.object({
    qualityTier: z.enum(['Low', 'Balanced', 'High']),
    kitId: z.string(),
    assetIds: z.array(z.string()),
    chunkSizeM: z.number().positive(),
    densityPerSquareMeter: z.number().min(0),
    bladeSizeScale: z.number().positive(),
    blade: z.object({
      bendScale: z.number().min(0),
      bladesPerClumpMin: z.number().int().positive(),
      bladesPerClumpMax: z.number().int().positive(),
      colorFrom: Vec3Schema,
      colorTo: Vec3Schema,
      heightMinM: z.number().positive(),
      heightMaxM: z.number().positive(),
      brightness: z.number().min(0),
      curveStationCount: z.number().int().positive(),
      albedoTexturePath: z.string().nullable(),
    }),
    cullDistanceM: z.number().positive(),
    lod: LodPolicySchema,
    castsShadows: z.boolean(),
  }),
});

export const SparseLayerSchema = z.object({
  layerId: z.string(),
  intent: LayerIntentSchema,
  value: z.object({
    id: z.string(),
    enabled: z.boolean(),
    layerOrder: z.number().int().nonnegative(),
    qualityTier: z.enum(['Low', 'Balanced', 'High']),
    shadowTier: z.string(),
    assetIds: z.array(z.string()),
    density: z.number().min(0),
    lod: LodPolicySchema,
  }),
});

export const TreeLayerSchema = z.object({
  layerId: z.string(),
  intent: LayerIntentSchema,
  value: z.object({
    chunkSizeM: z.number().positive(),
    lod: LodPolicySchema,
    residentBudget: z.number().int().positive(),
    transitionResidentBudget: z.number().int().positive(),
    shadowPolicy: z.string(),
    collisionPolicy: z.object({
      kind: z.literal('ManifestProxyNearField'),
      maxDistanceM: z.number().positive(),
      enterDistanceM: z.number().positive(),
      activeColliderCap: z.number().int().positive(),
    }),
    qualityPolicy: z.object({
      lowDensityScale: z.number().positive(),
      balancedDensityScale: z.number().positive(),
      highDensityScale: z.number().positive(),
      sharedArtifactIdentity: z.boolean(),
    }),
    layers: z.array(
      z.object({
        id: z.string(),
        layerOrder: z.number().int(),
        densityPerHectare: z.number().min(0),
        speciesWeights: z.array(
          z.object({
            speciesId: z.string(),
            weight: z.number().min(0),
          }),
        ),
        ecology: z.object({
          altitudeM: Vec2Schema,
          slopeDegrees: Vec2Schema,
          moisture: Vec2Schema,
          canopyOpenness: Vec2Schema,
        }),
      }),
    ),
  }),
});

export const StructuralLayerSchema = z.object({
  layerId: z.string(),
  intent: LayerIntentSchema,
  value: z.object({
    id: z.string(),
    enabled: z.boolean(),
    layerOrder: z.number().int(),
    qualityTier: z.enum(['Low', 'Balanced', 'High']),
    shadowTier: z.string(),
    assetIds: z.array(z.string()),
    density: z.number().min(0),
    lod: LodPolicySchema,
  }),
});

export const VegetationFamilyArtifactSchema = z.object({
  familyId: z.string(),
  familyType: z.enum(['GroundCover', 'Shrub', 'StructuralRock']),
  fingerprint: z.string(),
  representationKind: z.string().nullable(),
  variantIds: z.array(z.string()),
  prototypePaths: z.array(z.string()),
  texturePaths: z.array(z.string()),
  alphaMasked: z.boolean(),
  windAttribute: z.string().nullable(),
});

export const WildflowerLayerSchema = z.object({
  enabled: z.boolean(),
  density: z.number().min(0).max(2),
  colonyFloor: z.number().min(0).max(1),
});

export const VegetationProfileSchema = z.object({
  seed: z.number().int(),
  wind: z.object({
    directionDegrees: z.number(),
    strength: z.number().min(0),
    gustStrength: z.number().min(0),
    frequencyHz: z.number().min(0),
  }),
  exclusion: z.object({
    excludePaths: z.boolean(),
    excludePlatform: z.boolean(),
    excludeGameplayZones: z.boolean(),
    pathClearanceM: z.number().min(0),
    platformClearanceM: z.number().min(0),
    combatLaneThinning: z.number().min(0).max(1),
  }),
  dense: z.object({ enabled: z.boolean(), layers: z.array(DenseLayerSchema) }),
  sparse: z.object({ enabled: z.boolean(), layers: z.array(SparseLayerSchema) }),
  wildflowers: WildflowerLayerSchema,
  tree: z.object({ enabled: z.boolean(), layers: z.array(TreeLayerSchema) }),
  structural: z.object({ enabled: z.boolean(), layers: z.array(StructuralLayerSchema) }),
});

export const VegetationCatalogSchema = z.object({
  schemaEpoch: z.number().int(),
  schemaMajor: z.number().int(),
  activeProfile: z.string(),
  treeMaterials: z.array(TreeMaterialSchema),
  treeSpecies: z.array(TreeSpeciesSchema),
  familyArtifacts: z.record(z.string(), VegetationFamilyArtifactSchema),
  profiles: z.record(z.string(), VegetationProfileSchema),
});

export type TreeMaterial = z.infer<typeof TreeMaterialSchema>;
export type TreeSpecies = z.infer<typeof TreeSpeciesSchema>;
export type VegetationFamilyArtifact = z.infer<typeof VegetationFamilyArtifactSchema>;
export type WildflowerLayer = z.infer<typeof WildflowerLayerSchema>;
export type VegetationProfile = z.infer<typeof VegetationProfileSchema>;
export type VegetationCatalog = z.infer<typeof VegetationCatalogSchema>;
