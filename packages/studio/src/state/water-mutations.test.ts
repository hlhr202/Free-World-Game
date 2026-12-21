import { describe, expect, it } from 'vite-plus/test';
import { createDocumentStore, findBannedJargonWord } from '@free-world/shared';
import { getActiveTerrainRecipeEntry } from './level-actions';
import {
  clearAllWaterBodies,
  createIslandWaterBody,
  createLakeInFrontOfPoint,
  createLakeWaterBody,
  createRiverWaterBody,
  deleteWaterBody,
  detectRiverConfluence,
  duplicateWaterBody,
  insertWaterBodyMidpoint,
  renameWaterBody,
  restoreShowcaseWaterBodies,
  reverseRiverDirection,
  toggleWaterBodyEnabled,
  updateActiveOceanConfig,
} from './water-mutations';
import {
  appendSplinePoint,
  computeSplineSelectionBounds,
  deleteActiveSplinePoint,
  getActiveSplinePointWorldPos,
  LAKE_ELEVATION_HANDLE_LIFT_M,
  updateSplinePointPosition,
} from '../viewport/spline-mutations';
import {
  buildClosedBasinPreviewGeometry,
  buildOceanAirWallBoundaryLine,
  buildRiverFlowChevrons,
  buildRiverRibbonPreviewGeometry,
  classifyFlowSpeedColorHex,
  FLOW_COLOR_MODERATE_HEX,
  FLOW_COLOR_RAPID_HEX,
  FLOW_COLOR_SLOW_HEX,
  sampleRiverPreviewCurve,
} from '../viewport/water-preview-geometry';

function sampleSlopingTestHeight(x: number, z: number): number {
  return Math.max(-35, 10 - Math.hypot(x, z) * 0.04);
}

describe('Studio water workbench mutations, dual-speed handles, and preview geometry', () => {
  it('supports ocean toggles, sea level edits, water body CRUD, undo/redo, and showcase restore', () => {
    const store = createDocumentStore();
    const initialCount = getActiveTerrainRecipeEntry(store).recipe?.waterBodies.length ?? 0;
    expect(initialCount).toBeGreaterThanOrEqual(4);

    updateActiveOceanConfig(
      store,
      (ocean) => {
        ocean.enabled = false;
        ocean.seaLevelM = -18.5;
        ocean.airWallHalfExtentM = 640;
      },
      '切换环岛海洋开关',
    );
    let recipe = getActiveTerrainRecipeEntry(store).recipe;
    expect(recipe?.ocean.enabled).toBe(false);
    expect(recipe?.ocean.seaLevelM).toBe(-18.5);
    expect(recipe?.ocean.airWallHalfExtentM).toBe(640);

    const lakeId = createLakeInFrontOfPoint(store, [40, 30], () => 6.0);
    expect(lakeId).not.toBeNull();
    if (!lakeId) throw new Error('Expected lakeId');

    renameWaterBody(store, lakeId, '东坡测试镜湖');
    toggleWaterBodyEnabled(store, lakeId, false);
    const clonedId = duplicateWaterBody(store, lakeId);
    expect(clonedId).not.toBeNull();

    recipe = getActiveTerrainRecipeEntry(store).recipe;
    const createdLake = recipe?.waterBodies.find((b) => b.id === lakeId);
    expect(createdLake?.name).toBe('东坡测试镜湖');
    expect(createdLake?.enabled).toBe(false);
    expect(recipe?.waterBodies.length).toBe(initialCount + 2);

    expect(deleteWaterBody(store, lakeId)).toBe(true);
    expect(getActiveTerrainRecipeEntry(store).recipe?.waterBodies.length).toBe(initialCount + 1);

    clearAllWaterBodies(store);
    expect(getActiveTerrainRecipeEntry(store).recipe?.waterBodies).toHaveLength(0);

    restoreShowcaseWaterBodies(store);
    expect(getActiveTerrainRecipeEntry(store).recipe?.waterBodies.length).toBe(initialCount);

    expect(store.getState().undo()).toBe(true);
    expect(getActiveTerrainRecipeEntry(store).recipe?.waterBodies).toHaveLength(0);
    expect(store.getState().redo()).toBe(true);
    expect(getActiveTerrainRecipeEntry(store).recipe?.waterBodies.length).toBe(initialCount);

    for (const entry of store.getState().undoStack) {
      expect(findBannedJargonWord(entry.label)).toBeNull();
    }
  });

  it('supports vertical Lake elevation handle, River lateral width wings, reversal, confluence snap, and midpoint insert', () => {
    const store = createDocumentStore();
    const flatHeight = sampleSlopingTestHeight;

    const lakeId = createLakeWaterBody(
      store,
      [
        [80, 80],
        [140, 80],
        [140, 140],
        [80, 140],
      ],
      flatHeight,
      '测试汇流湖',
    );
    expect(lakeId).not.toBeNull();
    if (!lakeId) throw new Error('Expected lakeId');

    const elevSel = {
      kind: 'waterBody' as const,
      waterBodyId: lakeId,
      pointIndex: 0,
      handlePart: 'elevation' as const,
    };
    const elevPos = getActiveSplinePointWorldPos(store, elevSel, flatHeight);
    expect(elevPos).not.toBeNull();
    updateSplinePointPosition(
      store,
      elevSel,
      elevPos?.x ?? 110,
      elevPos?.z ?? 110,
      3.5 + LAKE_ELEVATION_HANDLE_LIFT_M,
      flatHeight,
    );
    const updatedLake = getActiveTerrainRecipeEntry(store).recipe?.waterBodies.find(
      (b) => b.id === lakeId,
    );
    expect(updatedLake?.kind).toBe('Lake');
    if (updatedLake?.kind === 'Lake') {
      expect(updatedLake.elevationMode).toBe('Manual');
      expect(updatedLake.surfaceElevationM).toBeCloseTo(3.5, 2);
    }

    const insertedLakeIdx = insertWaterBodyMidpoint(store, lakeId, 0, [110, 80]);
    expect(insertedLakeIdx).toBe(1);

    const riverId = createRiverWaterBody(
      store,
      [
        [10, 10],
        [50, 50],
        [110, 110],
      ],
      { name: '测试支流', halfWidthM: 6, depthM: 1.1 },
    );
    expect(riverId).not.toBeNull();
    if (!riverId) throw new Error('Expected riverId');

    const recipe = getActiveTerrainRecipeEntry(store).recipe;
    const river = recipe?.waterBodies.find((b) => b.id === riverId);
    expect(river?.kind).toBe('River');
    if (river?.kind === 'River' && recipe) {
      const confluence = detectRiverConfluence(river, recipe, flatHeight);
      expect(confluence?.targetKind).toBe('Lake');
      expect(confluence?.targetName).toBe('测试汇流湖');
    }

    const widthWingSel = {
      kind: 'waterBody' as const,
      waterBodyId: riverId,
      pointIndex: 1,
      handlePart: 'widthLeft' as const,
    };
    const wingPos = getActiveSplinePointWorldPos(store, widthWingSel, flatHeight);
    expect(wingPos).not.toBeNull();
    updateSplinePointPosition(
      store,
      widthWingSel,
      (wingPos?.x ?? 50) - 7,
      (wingPos?.z ?? 50) + 7,
      undefined,
      flatHeight,
    );
    const widenedRiver = getActiveTerrainRecipeEntry(store).recipe?.waterBodies.find(
      (b) => b.id === riverId,
    );
    expect(widenedRiver?.kind).toBe('River');
    if (widenedRiver?.kind === 'River') {
      expect(widenedRiver.nodes[1]?.halfWidthM).toBeGreaterThan(10);
    }

    const tailSel = {
      kind: 'waterBody' as const,
      waterBodyId: riverId,
      pointIndex: 2,
      handlePart: 'center' as const,
    };
    const snapOnDrag = updateSplinePointPosition(store, tailSel, 112, 112, undefined, flatHeight);
    expect(snapOnDrag?.targetKind).toBe('Lake');
    expect(snapOnDrag?.targetName).toBe('测试汇流湖');

    expect(reverseRiverDirection(store, riverId)).toBe(true);
    const reversedRiver = getActiveTerrainRecipeEntry(store).recipe?.waterBodies.find(
      (b) => b.id === riverId,
    );
    if (reversedRiver?.kind === 'River') {
      expect(reversedRiver.nodes[0]?.xzM).toEqual([112, 112]);
    }

    const appended = appendSplinePoint(store, tailSel, 0, 0);
    expect(appended).toEqual({
      kind: 'waterBody',
      waterBodyId: riverId,
      pointIndex: 3,
      handlePart: 'center',
    });
    const del = deleteActiveSplinePoint(store, appended);
    expect(del.removed).toBe(true);

    const islandId = createIslandWaterBody(store, [110, 110], 10, '测试沙洲');
    expect(islandId).not.toBeNull();
    if (islandId) {
      const bounds = computeSplineSelectionBounds(
        store,
        { kind: 'waterBody', waterBodyId: islandId },
        flatHeight,
      );
      expect(bounds?.radius).toBeGreaterThanOrEqual(10);
    }
  });

  it('generates translucent basin/ribbon preview geometry, speed-coded flow chevrons, and ocean boundary box', () => {
    expect(classifyFlowSpeedColorHex(0.5)).toBe(FLOW_COLOR_SLOW_HEX);
    expect(classifyFlowSpeedColorHex(1.2)).toBe(FLOW_COLOR_MODERATE_HEX);
    expect(classifyFlowSpeedColorHex(2.4)).toBe(FLOW_COLOR_RAPID_HEX);

    const basin = buildClosedBasinPreviewGeometry(
      [
        [0, 0],
        [40, 0],
        [40, 40],
        [0, 40],
      ],
      -2.5,
    );
    expect(basin).not.toBeNull();
    expect(basin?.getAttribute('position').count).toBeGreaterThan(20);
    basin?.dispose();

    const samples = sampleRiverPreviewCurve({
      nodes: [
        { xzM: [0, 0], halfWidthM: 4, depthM: 1.0, elevationOffsetM: 0 },
        { xzM: [60, 0], halfWidthM: 8, depthM: 1.4, elevationOffsetM: 0 },
        { xzM: [120, 40], halfWidthM: 10, depthM: 1.6, elevationOffsetM: 0 },
      ],
      minHydraulicSlope: 0.004,
      incisionDepthM: 0.85,
      flowSpeedScale: 1.2,
      sampleTerrainHeight: (x) => 25 - x * 0.12,
    });
    expect(samples.length).toBeGreaterThan(15);

    const ribbon = buildRiverRibbonPreviewGeometry(samples);
    expect(ribbon).not.toBeNull();
    expect(ribbon?.getAttribute('position').count).toBe(samples.length * 2);
    ribbon?.dispose();

    const chevrons = buildRiverFlowChevrons(samples, 0.5);
    const totalChevronFloats =
      chevrons.slowPositions.length +
      chevrons.moderatePositions.length +
      chevrons.rapidPositions.length;
    expect(totalChevronFloats).toBeGreaterThan(0);

    const airWallBox = buildOceanAirWallBoundaryLine(784, -28);
    expect(airWallBox.geometry.getAttribute('position').count).toBe(24);
    airWallBox.geometry.dispose();
  });
});
