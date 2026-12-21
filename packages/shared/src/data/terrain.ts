import type {
  OceanConfig,
  TerrainMaterialCatalog,
  TerrainRecipeCatalog,
  WaterBody,
  WaterOpticalOverride,
  WaterOpticalPresetId,
} from '../schemas/terrain';

export interface WaterOpticalPresetDefinition extends WaterOpticalOverride {
  labelCn: string;
}

export const WATER_OPTICAL_PRESETS: Readonly<
  Record<WaterOpticalPresetId, WaterOpticalPresetDefinition>
> = {
  AlpineClear: {
    labelCn: '高山清泉',
    extinctionRgbPerM: [0.42, 0.085, 0.055],
    scatterAlbedoLinear: [0.015, 0.085, 0.105],
    foamIntensityScale: 1.0,
    causticsIntensityScale: 1.15,
  },
  MountainStream: {
    labelCn: '林间溪流',
    extinctionRgbPerM: [0.36, 0.11, 0.095],
    scatterAlbedoLinear: [0.025, 0.095, 0.082],
    foamIntensityScale: 1.15,
    causticsIntensityScale: 1.0,
  },
  SiltyRiver: {
    labelCn: '冲积浑河',
    extinctionRgbPerM: [1.15, 0.82, 0.96],
    scatterAlbedoLinear: [0.16, 0.135, 0.075],
    foamIntensityScale: 0.9,
    causticsIntensityScale: 0.35,
  },
  DeepOcean: {
    labelCn: '深邃外海',
    extinctionRgbPerM: [0.48, 0.12, 0.048],
    scatterAlbedoLinear: [0.012, 0.052, 0.098],
    foamIntensityScale: 1.0,
    causticsIntensityScale: 0.85,
  },
};

export const DEFAULT_OCEAN_CONFIG: OceanConfig = {
  enabled: true,
  seaLevelM: -28.0,
  airWallHalfExtentM: 784.0,
  coastalBeachWidthM: 16.0,
  waveAmplitudeScale: 1.0,
  opticalPreset: 'DeepOcean',
  opticalOverride: null,
};

export const DEFAULT_SHOWCASE_WATER_BODIES: WaterBody[] = [
  {
    kind: 'River',
    id: 'glacier_headwater_creek',
    name: '北坡冰川源头溪',
    enabled: true,
    nodes: [
      { xzM: [-198.0, 345.0], halfWidthM: 5.5, depthM: 0.65, elevationOffsetM: 0.0 },
      { xzM: [-190.0, 302.0], halfWidthM: 6.0, depthM: 0.74, elevationOffsetM: 0.0 },
      { xzM: [-182.0, 260.0], halfWidthM: 6.5, depthM: 0.85, elevationOffsetM: 0.0 },
      { xzM: [-174.0, 222.0], halfWidthM: 7.0, depthM: 0.98, elevationOffsetM: 0.0 },
      { xzM: [-169.0, 190.0], halfWidthM: 7.6, depthM: 1.25, elevationOffsetM: 0.0 },
    ],
    minHydraulicSlope: 0.0025,
    incisionDepthM: 0.45,
    bankBlendM: 13.0,
    flowSpeedScale: 1.25,
    opticalPreset: 'MountainStream',
    opticalOverride: null,
  },
  {
    kind: 'Lake',
    id: 'alpine_basin_lake',
    name: '高山盆地镜湖',
    enabled: true,
    pointsXzM: [
      [-178.0, 200.0],
      [-162.0, 202.0],
      [-154.0, 178.0],
      [-128.0, 174.0],
      [-102.0, 160.0],
      [-94.0, 136.0],
      [-106.0, 112.0],
      [-126.0, 102.0],
      [-130.0, 80.0],
      [-146.0, 72.0],
      [-162.0, 86.0],
      [-186.0, 94.0],
      [-212.0, 108.0],
      [-200.0, 132.0],
      [-222.0, 158.0],
      [-196.0, 180.0],
    ],
    elevationMode: 'AutoBasinFit',
    surfaceElevationM: -2.8,
    maxDepthM: 5.4,
    shelfWidthM: 12.0,
    shelfProfile: 'SandyBeach',
    embankmentSlopeRatio: 1.9,
    opticalPreset: 'AlpineClear',
    opticalOverride: null,
  },
  {
    kind: 'Island',
    id: 'lake_ruin_islet',
    name: '湖心沙洲',
    enabled: true,
    pointsXzM: [
      [-168.0, 154.0],
      [-157.0, 159.0],
      [-149.0, 150.0],
      [-152.0, 140.0],
      [-145.0, 130.0],
      [-146.0, 119.0],
      [-152.0, 111.0],
      [-158.0, 117.0],
      [-163.0, 128.0],
      [-172.0, 136.0],
      [-173.0, 146.0],
    ],
    crestAboveWaterM: 1.65,
    shoreFalloffM: 9.5,
  },
  {
    kind: 'River',
    id: 'meadow_ford_outlet_river',
    name: '草原涉水渡口河',
    enabled: true,
    nodes: [
      { xzM: [-145.0, 84.0], halfWidthM: 6.2, depthM: 1.35, elevationOffsetM: 0.0 },
      { xzM: [-126.0, 52.0], halfWidthM: 5.8, depthM: 0.98, elevationOffsetM: 0.0 },
      { xzM: [-82.0, 8.0], halfWidthM: 6.4, depthM: 0.85, elevationOffsetM: 0.0 },
      { xzM: [-42.0, -36.0], halfWidthM: 9.5, depthM: 0.66, elevationOffsetM: 0.0 },
      { xzM: [-130.0, -172.0], halfWidthM: 7.4, depthM: 1.15, elevationOffsetM: 0.0 },
      { xzM: [-240.0, -268.0], halfWidthM: 8.6, depthM: 1.5, elevationOffsetM: 0.0 },
      { xzM: [-340.0, -358.0], halfWidthM: 10.6, depthM: 2.0, elevationOffsetM: 0.0 },
      { xzM: [-435.0, -445.0], halfWidthM: 14.0, depthM: 2.8, elevationOffsetM: 0.0 },
      { xzM: [-525.0, -525.0], halfWidthM: 18.0, depthM: 3.8, elevationOffsetM: 0.0 },
    ],
    minHydraulicSlope: 0.0025,
    incisionDepthM: 0.85,
    bankBlendM: 8.0,
    flowSpeedScale: 1.0,
    opticalPreset: 'MountainStream',
    opticalOverride: null,
  },
];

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
      rootSeed: 778402156,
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
      ocean: DEFAULT_OCEAN_CONFIG,
      waterBodies: DEFAULT_SHOWCASE_WATER_BODIES,
      operators: [
        {
          kind: 'BaseLandform',
          id: 'base',
          algorithmVersion: 1,
          config: {
            baseHeightM: 8.0,
            amplitudeM: 26.0,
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
              rimHeightM: 22.0,
            },
          },
        },
        {
          kind: 'DomainWarp',
          id: 'warp',
          algorithmVersion: 1,
          config: {
            wavelengthM: 640.0,
            amplitudeM: 154.0,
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
                  [-405.0, 375.0],
                  [-195.0, 435.0],
                  [35.0, 455.0],
                  [275.0, 425.0],
                  [445.0, 325.0],
                ],
                widthM: 50.0,
                falloffM: 325.0,
                strength: 1.0,
              },
              {
                anchorsXzM: [
                  [440.0, 390.0],
                  [485.0, 145.0],
                  [445.0, -370.0],
                ],
                widthM: 48.0,
                falloffM: 315.0,
                strength: 0.92,
              },
              {
                anchorsXzM: [
                  [440.0, -395.0],
                  [125.0, -470.0],
                  [-195.0, -445.0],
                ],
                widthM: 46.0,
                falloffM: 305.0,
                strength: 0.84,
              },
              {
                anchorsXzM: [
                  [-390.0, 285.0],
                  [-440.0, 365.0],
                  [-320.0, 430.0],
                ],
                widthM: 44.0,
                falloffM: 280.0,
                strength: 0.82,
              },
              {
                anchorsXzM: [
                  [-445.0, -125.0],
                  [-485.0, 65.0],
                  [-430.0, 250.0],
                ],
                widthM: 46.0,
                falloffM: 305.0,
                strength: 0.78,
              },
              {
                anchorsXzM: [
                  [-310.0, 265.0],
                  [-250.0, 330.0],
                  [-120.0, 365.0],
                ],
                widthM: 38.0,
                falloffM: 245.0,
                strength: 0.62,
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
              { purpose: 'Massif', wavelengthM: 640.0, amplitudeWeight: 1.0, sharpness: 3.0 },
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
        coastalSand: {
          colorLinear: [0.46, 0.39, 0.27],
          roughness: 0.84,
          reflectance: 0.28,
          clearcoat: 0.0,
          clearcoatRoughness: 0.45,
        },
        riverPebble: {
          colorLinear: [0.27, 0.25, 0.22],
          roughness: 0.66,
          reflectance: 0.36,
          clearcoat: 0.08,
          clearcoatRoughness: 0.35,
        },
        siltMud: {
          colorLinear: [0.14, 0.13, 0.095],
          roughness: 0.58,
          reflectance: 0.32,
          clearcoat: 0.1,
          clearcoatRoughness: 0.38,
        },
      },
      shoreWetness: {
        wetBandHeightM: 0.65,
        porosityDarkeningScale: 1.0,
        wetClearcoatStrength: 0.78,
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
