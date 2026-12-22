import { describe, expect, it } from 'vite-plus/test';
import { createDocumentStore, findBannedJargonWord } from '@free-world/shared';
import {
  addTerrainConstraintToActiveRecipe,
  createLevelGroup,
  getActiveTerrainRecipeEntry,
  isInstanceLockedInLevel,
  isInstanceVisibleInLevel,
  placePrefabInstanceAt,
  registerExternalModelAndPlace,
} from './level-actions';
import {
  deleteInstances,
  duplicateInstances,
  moveGroupToParent,
  moveInstancesToGroup,
  renameLevelInstance,
  snapInstancesToGround,
  toggleGroupLocked,
  toggleGroupVisible,
} from './level-mutations';
import {
  appendSplinePoint,
  CONSTRAINT_ELEVATION_HANDLE_LIFT_M,
  deleteActiveSplinePoint,
  getActiveSplinePointWorldPos,
  insertConstraintMidpoint,
  snapAllConstraintNodesToTerrain,
  snapConstraintNodeToTerrain,
  updateSplinePointPosition,
} from '../viewport/spline-mutations';

function findRequiredLevelInstance(
  level: ReturnType<
    ReturnType<typeof createDocumentStore>['getState']
  >['domains']['level']['draftSource'],
  instanceId: string,
) {
  const found = level.instances.find((i) => i.id === instanceId);
  if (!found) {
    throw new Error(`Expected instance ${instanceId} in level`);
  }
  return found;
}

function sampleTestRoadTerrainHeight(x: number, z: number): number {
  return 5.2 + x * 0.1 - z * 0.05;
}

describe('Studio workbench level & spline state actions', () => {
  it('manages nested groups, cycle guards, inherited visibility, and lock protection', () => {
    const store = createDocumentStore();
    const g1 = createLevelGroup(store, null, '建筑群');
    const g2 = createLevelGroup(store, g1, '城墙组');

    expect(moveGroupToParent(store, g1, g2)).toBe(false);

    const instId = placePrefabInstanceAt(store, 'scene/pillar', [10, 0, -5], () => 4.2, g2);
    renameLevelInstance(store, instId, '北门石柱');

    let level = store.getState().getEffectiveState('level');
    let inst = findRequiredLevelInstance(level, instId);
    expect(inst.name).toBe('北门石柱');
    expect(isInstanceVisibleInLevel(inst, level)).toBe(true);
    expect(isInstanceLockedInLevel(inst, level)).toBe(false);

    toggleGroupVisible(store, g1);
    toggleGroupLocked(store, g1);
    level = store.getState().getEffectiveState('level');
    inst = findRequiredLevelInstance(level, instId);
    expect(isInstanceVisibleInLevel(inst, level)).toBe(false);
    expect(isInstanceLockedInLevel(inst, level)).toBe(true);

    expect(deleteInstances(store, [instId])).toBe(0);

    toggleGroupLocked(store, g1);
    moveInstancesToGroup(store, [instId], null);
    expect(snapInstancesToGround(store, [instId], () => 12.5)).toBe(1);
    level = store.getState().getEffectiveState('level');
    expect(level.instances.find((i) => i.id === instId)?.transform.translation[1]).toBe(15);

    const clones = duplicateInstances(store, [instId]);
    expect(clones).toHaveLength(1);
    expect(deleteInstances(store, [instId, ...clones])).toBe(2);
  });

  it('registers ExternalScene prefabs on asset drop and reuses existing matching prefabs', () => {
    const store = createDocumentStore();
    const first = registerExternalModelAndPlace(
      store,
      {
        assetPath: '/models/kaykit-medieval/wall_arched.gltf',
        name: 'wall_arched',
        category: 'medieval',
      },
      [6, 0, -10],
      () => 3.75,
    );
    expect(first.prefabId).toBe('ext/wall_arched');

    const prefabs = store.getState().getEffectiveState('prefabs');
    const def = prefabs.prefabs[first.prefabId];
    expect(def?.source.kind).toBe('Concrete');
    if (def?.source.kind === 'Concrete') {
      expect(def.source.spec.body.kind).toBe('ExternalScene');
      expect(def.source.spec.placement).toEqual({ kind: 'TerrainGrounded', yOffset: 0 });
    }

    const second = registerExternalModelAndPlace(
      store,
      {
        assetPath: '/models/kaykit-medieval/wall_arched.gltf',
        name: 'wall_arched',
        category: 'medieval',
      },
      [8, 0, -12],
      () => 4.5,
    );
    expect(second.prefabId).toBe(first.prefabId);
    expect(second.instanceId).not.toBe(first.instanceId);
  });

  it('creates, edits 3D per-node position/elevation/width handles, snaps elevation, inserts, and deletes road nodes within transactions', () => {
    const store = createDocumentStore();
    const idx = addTerrainConstraintToActiveRecipe(
      store,
      'Road',
      [4, -8],
      sampleTestRoadTerrainHeight,
    );
    expect(idx).toBeGreaterThanOrEqual(0);

    const initialConstraint = getActiveTerrainRecipeEntry(store).recipe?.constraints[idx];
    expect(initialConstraint?.nodes).toHaveLength(3);
    expect(initialConstraint?.cutSlopeRatio).toBe(2.7);
    expect(initialConstraint?.fillSlopeRatio).toBe(2.3);
    expect(initialConstraint?.roundingM).toBe(8.0);

    const appendedSel = appendSplinePoint(
      store,
      { kind: 'constraint', constraintIndex: idx, pointIndex: 2, handlePart: 'center' },
      24.4,
      -18.6,
      sampleTestRoadTerrainHeight,
    );
    expect(appendedSel).toEqual({
      kind: 'constraint',
      constraintIndex: idx,
      pointIndex: 3,
      handlePart: 'center',
    });
    expect(
      getActiveTerrainRecipeEntry(store).recipe?.constraints[idx]?.nodes[3]?.elevationM,
    ).toBeCloseTo(sampleTestRoadTerrainHeight(24.4, -18.6), 2);

    const undoBeforeTx = store.getState().undoStack.length;
    store.getState().beginTransaction('拖动地形路径控制点');
    updateSplinePointPosition(store, appendedSel, 26.0, -19.0);
    updateSplinePointPosition(store, appendedSel, 28.5, -21.25);
    store.getState().commitTransaction();

    expect(store.getState().undoStack.length).toBe(undoBeforeTx + 1);
    const { recipe } = getActiveTerrainRecipeEntry(store);
    expect(recipe?.constraints[idx]?.nodes[3]?.xzM).toEqual([28.5, -21.25]);

    const elevSel = {
      kind: 'constraint' as const,
      constraintIndex: idx,
      pointIndex: 3,
      handlePart: 'elevation' as const,
    };
    const elevHandlePos = getActiveSplinePointWorldPos(store, elevSel, sampleTestRoadTerrainHeight);
    expect(elevHandlePos).not.toBeNull();
    updateSplinePointPosition(
      store,
      elevSel,
      28.5,
      -21.25,
      19.5 + CONSTRAINT_ELEVATION_HANDLE_LIFT_M,
    );
    expect(
      getActiveTerrainRecipeEntry(store).recipe?.constraints[idx]?.nodes[3]?.elevationM,
    ).toBeCloseTo(19.5, 2);

    const widthSel = {
      kind: 'constraint' as const,
      constraintIndex: idx,
      pointIndex: 1,
      handlePart: 'widthLeft' as const,
    };
    const wingPos = getActiveSplinePointWorldPos(store, widthSel, sampleTestRoadTerrainHeight);
    expect(wingPos).not.toBeNull();
    updateSplinePointPosition(store, widthSel, (wingPos?.x ?? 4) - 6, (wingPos?.z ?? -8) + 8);
    expect(
      getActiveTerrainRecipeEntry(store).recipe?.constraints[idx]?.nodes[1]?.halfWidthM,
    ).toBeGreaterThan(5);

    expect(snapConstraintNodeToTerrain(store, idx, 3, sampleTestRoadTerrainHeight)).toBe(true);
    expect(
      getActiveTerrainRecipeEntry(store).recipe?.constraints[idx]?.nodes[3]?.elevationM,
    ).toBeCloseTo(sampleTestRoadTerrainHeight(28.5, -21.25), 2);

    const midIdx = insertConstraintMidpoint(store, idx, 1, [10, -4], sampleTestRoadTerrainHeight);
    expect(midIdx).toBe(2);
    expect(getActiveTerrainRecipeEntry(store).recipe?.constraints[idx]?.nodes).toHaveLength(5);

    expect(snapAllConstraintNodesToTerrain(store, idx, () => 14.25)).toBe(5);
    for (const node of getActiveTerrainRecipeEntry(store).recipe?.constraints[idx]?.nodes ?? []) {
      expect(node.elevationM).toBe(14.25);
    }

    const delRes = deleteActiveSplinePoint(store, {
      kind: 'constraint',
      constraintIndex: idx,
      pointIndex: 4,
      handlePart: 'center',
    });
    expect(delRes.removed).toBe(true);
    expect(getActiveTerrainRecipeEntry(store).recipe?.constraints[idx]?.nodes).toHaveLength(4);

    for (const entry of store.getState().undoStack) {
      expect(findBannedJargonWord(entry.label)).toBeNull();
    }
  });
});
