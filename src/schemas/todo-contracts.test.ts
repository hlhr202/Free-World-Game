import { describe, expect, it } from 'vite-plus/test';
import {
  createNoopAudioBus,
  MultiWaveEncounterConfigSchema,
  type BowDrawTransitionTodo,
  type OneHandRangedSlotTodo,
} from '../audio/audio-bus';
import {
  MCP_HTTP_ROUTE_MAP,
  type McpDebugBridgeContract,
  type McpToolName,
} from '../editor/mcp-stdio.todo';
import {
  createNoopWaterQuery,
  createNoopWaterRenderPassSlot,
} from '../rendering/water/water-contract.todo';
import { compileMapIntentToRecipe, MapIntentSchema, NotImplementedError } from './map-intent.todo';
import {
  createNoopHydrologyFlowQuery,
  createSingleRegionFloatingOrigin,
  DEFAULT_SINGLE_REGION_BOUNDS,
  DEFAULT_SINGLE_REGION_ID,
  RegionBoundsSchema,
  RegionIdSchema,
} from './multi-region.todo';

describe('TODO(water-platform) contract', () => {
  it('provides a dry no-op water query and properly ordered pass slot', () => {
    const query = createNoopWaterQuery();
    const sample = query.sampleAt(12, -34, 5.5);

    expect(query.getSeaLevelY()).toBe(0);
    expect(query.isSubmerged(12, -10, -34, 5.5)).toBe(false);
    expect(sample.submerged).toBe(false);
    expect(sample.depthM).toBe(0);
    expect(sample.foamFactor).toBe(0);
    expect(sample.normal).toEqual([0, 1, 0]);
    expect(sample.flowVelocityXz).toEqual([0, 0]);

    const slot = createNoopWaterRenderPassSlot();
    expect(slot.todoTag).toBe('TODO(water-platform)');
    expect(slot.stage).toBe('after-clouds-before-transparents');
    expect(slot.fftStorageFormat).toBe('rgba16float');
    expect(slot.enabled).toBe(false);
    expect(slot.plannedTechniques).toEqual([
      'beer-lambert-absorption',
      'valve-flowmap',
      'stockham-fft-rgba16float',
    ]);
    const passthrough = { node: 'sceneColor' };
    expect(slot.attachPass?.(passthrough, {})).toBe(passthrough);
  });
});

describe('TODO(multi-region-hydrology) schemas & stubs', () => {
  it('validates RegionIdSchema and RegionBoundsSchema with single-region defaults', () => {
    expect(RegionIdSchema.parse(DEFAULT_SINGLE_REGION_ID)).toBe(DEFAULT_SINGLE_REGION_ID);
    expect(RegionBoundsSchema.parse(DEFAULT_SINGLE_REGION_BOUNDS)).toEqual(
      DEFAULT_SINGLE_REGION_BOUNDS,
    );

    expect(() => RegionIdSchema.parse('Invalid Space')).toThrow();
    expect(() =>
      RegionBoundsSchema.parse({
        regionId: DEFAULT_SINGLE_REGION_ID,
        originXzM: [0, 0],
        extentM: [-100, 100],
        elevationRangeM: [0, 100],
      }),
    ).toThrow();
    expect(() =>
      RegionBoundsSchema.parse({
        regionId: DEFAULT_SINGLE_REGION_ID,
        originXzM: [0, 0],
        extentM: [100, 100],
        elevationRangeM: [50, 50],
      }),
    ).toThrow();
  });

  it('provides identity floating origin and dry hydrology query stubs', () => {
    const origin = createSingleRegionFloatingOrigin();
    expect(origin.activeRegionId).toBe(DEFAULT_SINGLE_REGION_ID);
    expect(origin.toLocalPosition(10, 20, -30)).toEqual([10, 20, -30]);
    expect(origin.toWorldPosition(10, 20, -30)).toEqual([10, 20, -30]);

    const flow = createNoopHydrologyFlowQuery();
    expect(flow.regionId).toBe(DEFAULT_SINGLE_REGION_ID);
    expect(flow.sampleFlowAt(0, 0)).toEqual({
      regionId: DEFAULT_SINGLE_REGION_ID,
      accumulation: 0,
      flowDirXz: [0, 0],
      speedMps: 0,
      channelWidthM: 0,
      waterDepthM: 0,
    });
    expect(flow.sampleDrainageBasinId(0, 0)).toBeNull();
  });
});

describe('TODO(nl-map-compiler) schema & compiler stub', () => {
  it('validates MapIntentSchema defaults and structured landmarks/paths', () => {
    const parsedMinimal = MapIntentSchema.parse({
      schemaVersion: 1,
      prompt: 'Misty highland valley with ancient stone bridge',
    });
    expect(parsedMinimal.biome).toBe('temperate_meadow');
    expect(parsedMinimal.worldExtentM).toEqual([1600, 1600]);
    expect(parsedMinimal.playableCoreExtentM).toEqual([200, 200]);
    expect(parsedMinimal.reliefScale).toBe(1.0);
    expect(parsedMinimal.landmarks).toEqual([]);
    expect(parsedMinimal.paths).toEqual([]);

    const parsedFull = MapIntentSchema.parse({
      schemaVersion: 1,
      prompt: 'Alpine ruins connected by mountain trail',
      seed: 42,
      biome: 'alpine_ridge',
      reliefScale: 1.5,
      landmarks: [{ id: 'central_beacon', kind: 'beacon', hintXzM: [0, 0], radiusM: 12 }],
      paths: [
        {
          id: 'ridge_trail',
          kind: 'trail',
          waypointsXzM: [
            [-120, -80],
            [0, 0],
            [120, 80],
          ],
          widthM: 4.5,
        },
      ],
      narrativeTags: ['ruins', 'encounter'],
    });
    expect(parsedFull.landmarks).toHaveLength(1);
    expect(parsedFull.paths).toHaveLength(1);

    expect(() => MapIntentSchema.parse({ schemaVersion: 1, prompt: '' })).toThrow();
  });

  it('rejects compileMapIntentToRecipe with NotImplementedError(TODO(nl-map-compiler))', async () => {
    const call = compileMapIntentToRecipe({
      schemaVersion: 1,
      prompt: 'Alpine valley',
    });
    await expect(call).rejects.toThrow(NotImplementedError);
    await expect(call).rejects.toThrow(/TODO\(nl-map-compiler\)/);
  });
});

describe('TODO(combat-wave-and-audio) contracts', () => {
  it('creates a safe no-op AudioBus', () => {
    const bus = createNoopAudioBus();
    expect(() => {
      bus.playSfx({ kind: 'melee_swing', position: [1, 2, 3], volume: 0.8, pitchScale: 1.05 });
      bus.setAmbientWind(0.42, 0.18);
      bus.updateListener({ position: [0, 1.7, 0], forward: [0, 0, -1], up: [0, 1, 0] });
      bus.dispose();
    }).not.toThrow();
  });

  it('validates MultiWaveEncounterConfigSchema and preserves slot/transition types', () => {
    const parsed = MultiWaveEncounterConfigSchema.parse({
      encounterId: 'ruins_skirmish',
      waves: [
        {
          waveIndex: 0,
          spawnDelaySeconds: 0,
          enemies: [{ archetype: 'placeholder_grunt', count: 2, spawnOffsetXzM: [2.5, 0] }],
        },
        {
          waveIndex: 1,
          spawnDelaySeconds: 3.5,
          enemies: [{ archetype: 'placeholder_grunt', count: 3 }],
        },
      ],
    });
    expect(parsed.completionPolicy).toBe('clear_all_waves');
    expect(parsed.interWaveDelaySeconds).toBe(2.0);
    expect(parsed.waves).toHaveLength(2);

    expect(() =>
      MultiWaveEncounterConfigSchema.parse({
        encounterId: 'empty_waves',
        waves: [],
      }),
    ).toThrow();
    expect(() =>
      MultiWaveEncounterConfigSchema.parse({
        encounterId: 'zero_enemies',
        waves: [
          { waveIndex: 0, spawnDelaySeconds: 0, enemies: [{ archetype: 'grunt', count: 0 }] },
        ],
      }),
    ).toThrow();

    const slot8: OneHandRangedSlotTodo = {
      todoTag: 'TODO(combat-wave-and-audio)',
      slot: 8,
      weaponClass: 'one_hand_ranged',
      candidateMeshes: ['crossbow_1handed.gltf', 'wand.gltf'],
      fireMode: 'semi_auto',
    };
    const bowDraw: BowDrawTransitionTodo = {
      todoTag: 'TODO(combat-wave-and-audio)',
      pack: 'Rig_Medium_CombatRanged',
      clipName: 'Ranged_Bow_Draw',
      blendInSeconds: 0.12,
      nextClip: 'Ranged_Bow_Aiming_Idle',
    };
    expect(slot8.slot).toBe(8);
    expect(bowDraw.clipName).toBe('Ranged_Bow_Draw');
  });
});

describe('TODO(mcp-stdio-adapter) route mapping', () => {
  it('maps every McpToolName onto /__debug/* or /__authoring/*', () => {
    const expectedTools: McpToolName[] = [
      'debug_health',
      'debug_get_snapshot',
      'debug_send_command',
      'debug_get_screenshot',
      'authoring_save_domain',
    ];
    expect(Object.keys(MCP_HTTP_ROUTE_MAP).sort()).toEqual([...expectedTools].sort());

    for (const tool of expectedTools) {
      const binding = MCP_HTTP_ROUTE_MAP[tool];
      expect(binding.path.startsWith('/__debug/') || binding.path.startsWith('/__authoring/')).toBe(
        true,
      );
      expect(['GET', 'POST']).toContain(binding.method);
      expect(binding.description.length).toBeGreaterThan(0);
    }

    const bridgeShapeCheck: Pick<McpDebugBridgeContract, 'todoTag' | 'routeMap'> = {
      todoTag: 'TODO(mcp-stdio-adapter)',
      routeMap: MCP_HTTP_ROUTE_MAP,
    };
    expect(bridgeShapeCheck.routeMap.authoring_save_domain.path).toBe('/__authoring/save');
  });
});
