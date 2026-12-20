import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createDocumentStore, MAX_UNDO_ENTRIES, type DocumentStore } from './document-store';
import {
  DEFAULT_ENVIRONMENT_CATALOG,
  DEFAULT_GAMEPLAY_CATALOG,
  DEFAULT_LEVEL_DOCUMENT,
  DEFAULT_PREFABS_CATALOG,
  DEFAULT_TERRAIN_MATERIAL_CATALOG,
  DEFAULT_TERRAIN_RECIPE_CATALOG,
  DEFAULT_VEGETATION_CATALOG,
} from '../data';
import {
  EnvironmentCatalogSchema,
  GameplayCatalogSchema,
  LevelDocumentSchema,
  PrefabsCatalogSchema,
  TerrainMaterialCatalogSchema,
  TerrainRecipeCatalogSchema,
  VegetationCatalogSchema,
} from '../schemas';

describe('transcribed .ron defaults and Zod v4 schemas', () => {
  it('validates all 7 default domains cleanly against their Zod schemas', () => {
    expect(EnvironmentCatalogSchema.parse(DEFAULT_ENVIRONMENT_CATALOG)).toBeTruthy();
    expect(TerrainRecipeCatalogSchema.parse(DEFAULT_TERRAIN_RECIPE_CATALOG)).toBeTruthy();
    expect(TerrainMaterialCatalogSchema.parse(DEFAULT_TERRAIN_MATERIAL_CATALOG)).toBeTruthy();
    expect(VegetationCatalogSchema.parse(DEFAULT_VEGETATION_CATALOG)).toBeTruthy();
    expect(GameplayCatalogSchema.parse(DEFAULT_GAMEPLAY_CATALOG)).toBeTruthy();
    expect(LevelDocumentSchema.parse(DEFAULT_LEVEL_DOCUMENT)).toBeTruthy();
    expect(PrefabsCatalogSchema.parse(DEFAULT_PREFABS_CATALOG)).toBeTruthy();
  });

  it('preserves exact counts and key invariants from source .ron assets', () => {
    expect(DEFAULT_LEVEL_DOCUMENT.instances).toHaveLength(18);
    expect(Object.keys(DEFAULT_PREFABS_CATALOG.prefabs)).toHaveLength(23);
    expect(Object.keys(DEFAULT_GAMEPLAY_CATALOG.profiles.default!.weaponArchetypes)).toHaveLength(
      7,
    );
    expect(DEFAULT_VEGETATION_CATALOG.treeSpecies[0]!.variantSeeds).toHaveLength(6);

    const recipe = DEFAULT_TERRAIN_RECIPE_CATALOG.recipes['showcase/cdlod']!;
    expect(recipe.operators).toHaveLength(7);
    const mountains = recipe.operators.find((op) => op.kind === 'DirectionalMountainMask');
    expect(mountains?.kind === 'DirectionalMountainMask' && mountains.config.chains).toHaveLength(
      6,
    );
    expect(recipe.constraints[0]?.id).toBe('showcase_entry_road');
    expect(recipe.constraints[0]?.targetHeightM).toBe(0.0);

    expect(Object.keys(DEFAULT_ENVIRONMENT_CATALOG.clouds)).toEqual(
      expect.arrayContaining(['clear', 'fair', 'overcast', 'best', 'default']),
    );
    expect(Object.keys(DEFAULT_ENVIRONMENT_CATALOG.sky)).toEqual(
      expect.arrayContaining(['default', 'hazy']),
    );
    expect(DEFAULT_ENVIRONMENT_CATALOG.timeOfDay.day!.keyframes).toHaveLength(4);
  });
});

describe('DocumentStore', () => {
  let store: DocumentStore;

  beforeEach(() => {
    store = createDocumentStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rolls back invalid updateDraft without mutating state, dirty flag, revision, or undoStack', () => {
    const before = store.getState().domains.environment;
    expect(() =>
      store.getState().updateDraft(
        'environment',
        (draft) => {
          draft.clouds.fair!.coverage = 1.8; // violates .max(1)
        },
        'invalid cloud coverage',
      ),
    ).toThrow();

    const after = store.getState().domains.environment;
    expect(after.draftSource).toBe(before.draftSource);
    expect(after.dirty).toBe(false);
    expect(after.revision).toBe(0);
    expect(store.getState().undoStack).toHaveLength(0);
  });

  it('rolls back invalid setSessionOverride without mutating sessionOverride or cache', () => {
    const initialEffective = store.getState().getEffectiveState('environment');
    expect(() =>
      store.getState().setSessionOverride('environment', {
        clouds: { fair: { density: -5 } },
      }),
    ).toThrow();

    expect(store.getState().domains.environment.sessionOverride).toBeNull();
    expect(store.getState().getEffectiveState('environment')).toBe(initialEffective);
  });

  it('merges draftSource + sessionOverride and memoizes getEffectiveState by reference identity', () => {
    const s1 = store.getState().getEffectiveState('environment');
    const s2 = store.getState().getEffectiveState('environment');
    expect(s1).toBe(s2);

    store.getState().setSessionOverride('environment', {
      clouds: { fair: { coverage: 0.45 } },
    });

    const s3 = store.getState().getEffectiveState('environment');
    const s4 = store.getState().getEffectiveState('environment');
    expect(s3).toBe(s4);
    expect(s3).not.toBe(s1);
    expect(s3.clouds.fair!.coverage).toBe(0.45);
    expect(s3.clouds.fair!.density).toBe(0.62);
    expect(store.getState().domains.environment.draftSource.clouds.fair!.coverage).toBe(0.48);
    expect(store.getState().domains.environment.dirty).toBe(false);

    store.getState().clearSessionOverride('environment');
    const s5 = store.getState().getEffectiveState('environment');
    expect(s5).toBe(store.getState().domains.environment.draftSource);
    expect(s5.clouds.fair!.coverage).toBe(0.48);
  });

  it('supports global cross-domain Immer patch undo/redo symmetry and dirty tracking', () => {
    store.getState().updateDraft(
      'level',
      (draft) => {
        draft.instances[0]!.transform.translation[1] = 9.0;
      },
      'raise pillar',
    );
    store.getState().updateDraft(
      'gameplay',
      (draft) => {
        draft.profiles.default!.locomotion.speed = 8.5;
      },
      'boost speed',
    );

    expect(store.getState().domains.level.dirty).toBe(true);
    expect(store.getState().domains.gameplay.dirty).toBe(true);
    expect(store.getState().undoStack).toHaveLength(2);

    expect(store.getState().undo()).toBe(true);
    expect(store.getState().domains.gameplay.draftSource.profiles.default!.locomotion.speed).toBe(
      6.0,
    );
    expect(store.getState().domains.gameplay.dirty).toBe(false);
    expect(store.getState().domains.level.dirty).toBe(true);

    expect(store.getState().undo()).toBe(true);
    expect(store.getState().domains.level.draftSource.instances[0]!.transform.translation[1]).toBe(
      2.5,
    );
    expect(store.getState().domains.level.dirty).toBe(false);
    expect(store.getState().undo()).toBe(false);

    expect(store.getState().redo()).toBe(true);
    expect(store.getState().domains.level.draftSource.instances[0]!.transform.translation[1]).toBe(
      9.0,
    );
    expect(store.getState().redo()).toBe(true);
    expect(store.getState().domains.gameplay.draftSource.profiles.default!.locomotion.speed).toBe(
      8.5,
    );
    expect(store.getState().redo()).toBe(false);

    // New edit clears redoStack after an undo
    expect(store.getState().undo()).toBe(true);
    expect(store.getState().redoStack).toHaveLength(1);
    store.getState().updateDraft(
      'gameplay',
      (draft) => {
        draft.profiles.default!.locomotion.speed = 7.2;
      },
      'new speed',
    );
    expect(store.getState().redoStack).toHaveLength(0);
  });

  it('caps undoStack at MAX_UNDO_ENTRIES (200)', () => {
    for (let i = 1; i <= 215; i += 1) {
      store.getState().updateDraft(
        'gameplay',
        (draft) => {
          draft.profiles.default!.locomotion.speed = 6.0 + i * 0.01;
        },
        `step ${i}`,
      );
    }
    expect(store.getState().undoStack).toHaveLength(MAX_UNDO_ENTRIES);
    expect(store.getState().undoStack[0]!.label).toBe('step 16');
  });

  it('isolates F5 Play snapshot changes without polluting undoStack or savedSource', () => {
    store.getState().updateDraft(
      'level',
      (draft) => {
        draft.instances[0]!.transform.translation[0] = 12.0;
      },
      'pre-play move',
    );
    const prePlayDraft = store.getState().domains.level.draftSource;
    const prePlayUndoLen = store.getState().undoStack.length;

    store.getState().enterPlaySnapshot();
    store.getState().updateDraft(
      'level',
      (draft) => {
        draft.instances[0]!.transform.translation[0] = 99.0;
      },
      'transient play move',
    );
    store.getState().setSessionOverride('environment', {
      clouds: { fair: { coverage: 0.1 } },
    });

    expect(store.getState().domains.level.draftSource.instances[0]!.transform.translation[0]).toBe(
      99.0,
    );
    expect(store.getState().undoStack).toHaveLength(prePlayUndoLen);

    store.getState().exitPlaySnapshot();
    expect(store.getState().domains.level.draftSource).toBe(prePlayDraft);
    expect(store.getState().domains.environment.sessionOverride).toBeNull();
    expect(store.getState().domains.level.dirty).toBe(true);
    expect(store.getState().domains.level.savedSource.instances[0]!.transform.translation[0]).toBe(
      4.5,
    );
    expect(store.getState().undoStack).toHaveLength(prePlayUndoLen);
  });

  it('saves via /__authoring/save when available and falls back to exportDomainJson on 404/network error', async () => {
    store.getState().updateDraft(
      'terrainMaterial',
      (draft) => {
        draft.materials.default!.physicalTextureScalePerM = 0.12;
      },
      'adjust tex scale',
    );
    expect(store.getState().domains.terrainMaterial.dirty).toBe(true);

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    const okResult = await store.getState().saveDomain('terrainMaterial');
    expect(okResult).toEqual({ status: 'saved', domain: 'terrainMaterial' });
    expect(fetchMock).toHaveBeenCalledWith(
      '/__authoring/save',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(store.getState().domains.terrainMaterial.dirty).toBe(false);
    expect(
      store.getState().domains.terrainMaterial.savedSource.materials.default!
        .physicalTextureScalePerM,
    ).toBe(0.12);

    // Trigger another edit and simulate non-dev 404 fallback
    store.getState().updateDraft(
      'terrainMaterial',
      (draft) => {
        draft.materials.default!.physicalTextureScalePerM = 0.16;
      },
      'second edit',
    );
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });
    const exportSpy = vi.spyOn(store.getState(), 'exportDomainJson');

    const fallbackResult = await store.getState().saveDomain('terrainMaterial');
    expect(fallbackResult.status).toBe('exported-fallback');
    if (fallbackResult.status === 'exported-fallback') {
      expect(fallbackResult.filename).toBe('terrain_material.json');
    }
    expect(exportSpy).toHaveBeenCalledWith('terrainMaterial');
    expect(store.getState().domains.terrainMaterial.dirty).toBe(true);
  });
});
