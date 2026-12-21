import type { TerrainMaterialCatalog, TerrainRecipeCatalog } from '../schemas/terrain';

export const DEFAULT_TERRAIN_RECIPE_CATALOG: TerrainRecipeCatalog = {
  schemaEpoch: 2,
  activeProfile: 'default',
  activeRecipe: 'showcase/cdlod',
  profiles: {
    default: {
      sourceRecipe: 'showcase/cdlod',
      seed: 1337,
      worldSize: 200.0,
      gridSize: 128,
      amplitude: 6.0,
      frequency: 3.0,
      chunkCount: 4,
      carveTransition: 2.0,
      supportPad: 0.5,
    },
  },
  recipes: {
    'showcase/cdlod': {
      schemaMajor: 1,
      generatorContract: 1,
      rootSeed: 3237998146,
      domain: {
        originXzM: [-800.0, -800.0],
        extentM: [1600.0, 1600.0],
        resolution: [513, 513],
        coordinateConvention: 'WorldXzYUp',
        edgeSampling: 'Clamp',
      },
      playableCore: {
        originXzM: [-100.0, -100.0],
        extentM: [200.0, 200.0],
        resolution: [129, 129],
      },
      naturalBoundary: {
        algorithmVersion: 1,
        expression: 'PlateauDownfold',
        bandWidthM: 140.0,
        dropM: 100.0,
      },
      operators: [
        {
          kind: 'BaseLandform',
          id: 'base',
          algorithmVersion: 1,
          config: {
            baseHeightM: 0.0,
            amplitudeM: 42.0,
            octaves: [
              { wavelengthM: 1000.0, amplitude: 1.0 },
              { wavelengthM: 420.0, amplitude: 0.48 },
              { wavelengthM: 150.0, amplitude: 0.36 },
              { wavelengthM: 68.0, amplitude: 0.16 },
            ],
            basinEnvelope: {
              centerXzM: [0.0, 0.0],
              innerRadiiM: [285.0, 235.0],
              shoulderWidthM: 220.0,
              rimHeightM: 26.0,
            },
          },
        },
        {
          kind: 'DomainWarp',
          id: 'warp',
          algorithmVersion: 1,
          config: {
            wavelengthM: 640.0,
            amplitudeM: 72.0,
          },
        },
        {
          kind: 'DirectionalMountainMask',
          id: 'mountains',
          algorithmVersion: 1,
          config: {
            chains: [
              {
                anchorsXzM: [
                  [-510.0, 475.0],
                  [-225.0, 540.0],
                  [35.0, 565.0],
                  [315.0, 525.0],
                  [575.0, 415.0],
                ],
                widthM: 54.0,
                falloffM: 385.0,
                strength: 1.0,
              },
              {
                anchorsXzM: [
                  [545.0, 560.0],
                  [605.0, 175.0],
                  [575.0, -495.0],
                ],
                widthM: 50.0,
                falloffM: 355.0,
                strength: 0.92,
              },
              {
                anchorsXzM: [
                  [585.0, -530.0],
                  [135.0, -585.0],
                  [-450.0, -535.0],
                ],
                widthM: 48.0,
                falloffM: 350.0,
                strength: 0.86,
              },
              {
                anchorsXzM: [
                  [-545.0, -495.0],
                  [-600.0, -305.0],
                  [-535.0, -130.0],
                ],
                widthM: 50.0,
                falloffM: 355.0,
                strength: 0.94,
              },
              {
                anchorsXzM: [
                  [-520.0, 365.0],
                  [-595.0, 485.0],
                  [-420.0, 595.0],
                ],
                widthM: 46.0,
                falloffM: 325.0,
                strength: 0.8,
              },
              {
                anchorsXzM: [
                  [-570.0, -230.0],
                  [-625.0, 20.0],
                  [-565.0, 290.0],
                ],
                widthM: 50.0,
                falloffM: 350.0,
                strength: 0.68,
              },
            ],
            smoothUnion: 0.42,
          },
        },
        {
          kind: 'MaskedRidges',
          id: 'ridges',
          algorithmVersion: 1,
          config: {
            amplitudeM: 212.0,
            bands: [
              { purpose: 'Massif', wavelengthM: 640.0, amplitudeWeight: 1.0, sharpness: 1.55 },
              { purpose: 'Secondary', wavelengthM: 290.0, amplitudeWeight: 0.56, sharpness: 1.75 },
              { purpose: 'Crag', wavelengthM: 132.0, amplitudeWeight: 0.24, sharpness: 1.9 },
            ],
          },
        },
        {
          kind: 'DeterministicErosion',
          id: 'erosion',
          algorithmVersion: 1,
          config: {
            iterations: 32,
            thermalRate: 0.15,
            incisionRate: 0.08,
            haloSamples: 1,
            boundary: 'Clamp',
          },
        },
        {
          kind: 'GameplayCarve',
          id: 'carve',
          algorithmVersion: 1,
          config: {
            smoothingM: 2.0,
          },
        },
        {
          kind: 'SurfaceClassification',
          id: 'classify',
          algorithmVersion: 1,
          config: {
            moistureBias: 0.1,
            exposureBias: 0.0,
          },
        },
      ],
      constraints: [
        {
          id: 'showcase_entry_road',
          kind: 'Road',
          pointsXzM: [
            [-320.0, -180.0],
            [-120.0, -80.0],
            [0.0, -20.0],
            [140.0, 50.0],
            [320.0, 180.0],
          ],
          radiusM: 6.0,
          blendM: 4.0,
          targetHeightM: 0.0,
        },
      ],
      requiredOutputs: ['Height', 'SemanticWeights', 'GameplayMask'],
      budgets: {
        maxBuildTimeMs: 3000,
        maxPeakMemoryBytes: 268435456,
        maxOperatorCount: 7,
        maxErosionIterations: 32,
      },
    },
  },
};

export const DEFAULT_TERRAIN_MATERIAL_CATALOG: TerrainMaterialCatalog = {
  schemaEpoch: 2,
  activeMaterial: 'default',
  materials: {
    default: {
      schemaMajor: 1,
      textures: {
        albedoArrayPath: 'textures/terrain/terrain_albedo_array.ktx2',
        normalRoughnessArrayPath: 'textures/terrain/terrain_normal_roughness_array.ktx2',
        layers: ['Grass', 'DirtPath', 'Rock'],
      },
      physicalTextureScalePerM: 0.08,
      macroSurface: {
        algorithm: 'SnapshotSignalsV1',
        grass: {
          colorLinear: [0.18, 0.31, 0.1],
          roughness: 0.88,
          reflectance: 0.22,
          clearcoat: 0.0,
          clearcoatRoughness: 0.6,
        },
        dirt: {
          colorLinear: [0.3, 0.21, 0.105],
          roughness: 0.82,
          reflectance: 0.26,
          clearcoat: 0.0,
          clearcoatRoughness: 0.6,
        },
        rock: {
          colorLinear: [0.31, 0.3, 0.265],
          roughness: 0.72,
          reflectance: 0.34,
          clearcoat: 0.0,
          clearcoatRoughness: 0.55,
        },
        damp: {
          colorLinear: [0.105, 0.195, 0.088],
          roughness: 0.62,
          reflectance: 0.36,
          clearcoat: 0.04,
          clearcoatRoughness: 0.56,
        },
      },
      detailLod: {
        dampTintLinear: [0.72, 0.82, 0.68],
        dampStrength: 0.65,
        mesoFadeMPerPixel: [0.45, 2.3],
        microFadeMPerPixel: [0.14, 1.05],
        mesoDetailWeight: 0.85,
        microNormalStrength: 0.78,
      },
    },
  },
};
