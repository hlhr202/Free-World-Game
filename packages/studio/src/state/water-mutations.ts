import {
  DEFAULT_OCEAN_CONFIG,
  DEFAULT_SHOWCASE_WATER_BODIES,
  type DocumentStore,
  type IslandWaterBody,
  type LakeWaterBody,
  type OceanConfig,
  type RiverNode,
  type RiverWaterBody,
  type TerrainRecipe,
  type WaterBody,
} from '@free-world/shared';
import { getActiveTerrainRecipeEntry, roundNum } from './level-actions';
import type { WaterConfluenceSnapInfo } from './studio-types';
import {
  buildRingPolygonPointsXz,
  pointInPolygonXz,
  sampleCentripetalCatmullRom,
} from '../viewport/water-preview-geometry';

export function updateActiveOceanConfig(
  store: DocumentStore,
  mutator: (ocean: OceanConfig) => void,
  label: string,
): void {
  const { recipeKey } = getActiveTerrainRecipeEntry(store);
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      const target = draft.recipes[recipeKey] ?? Object.values(draft.recipes)[0];
      if (target) mutator(target.ocean);
    },
    label,
  );
}

export function updateWaterBodyById(
  store: DocumentStore,
  waterBodyId: string,
  mutator: (body: WaterBody) => void,
  label: string,
): void {
  const { recipeKey } = getActiveTerrainRecipeEntry(store);
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      const target = draft.recipes[recipeKey] ?? Object.values(draft.recipes)[0];
      const body = target?.waterBodies.find((b) => b.id === waterBodyId);
      if (body) mutator(body);
    },
    label,
  );
}

export function estimateLakeBasinElevationM(
  pointsXzM: ReadonlyArray<readonly [number, number]>,
  sampleHeight: (x: number, z: number) => number,
): number {
  const ring = sampleCentripetalCatmullRom(pointsXzM, true, 6);
  const samples: number[] = [];
  for (const [x, z] of ring) {
    const h = sampleHeight(x, z);
    if (Number.isFinite(h)) samples.push(h);
  }
  if (samples.length === 0) return -2.0;
  samples.sort((a, b) => a - b);
  const q25Index = Math.max(0, Math.min(samples.length - 1, Math.floor(samples.length * 0.25)));
  const q25 = samples[q25Index] ?? -2.0;
  return roundNum(q25 - 0.35, 2);
}

function allocateUniqueWaterId(recipe: TerrainRecipe, prefix: string): string {
  const used = new Set(recipe.waterBodies.map((b) => b.id));
  let idx = 1;
  while (used.has(`${prefix}_${idx}`)) idx += 1;
  return `${prefix}_${idx}`;
}

export function createLakeWaterBody(
  store: DocumentStore,
  pointsXzM: ReadonlyArray<readonly [number, number]>,
  sampleHeight: (x: number, z: number) => number,
  customName?: string,
): string | null {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
  if (!recipe || pointsXzM.length < 3) return null;
  const id = allocateUniqueWaterId(recipe, 'lake');
  const ordinal = recipe.waterBodies.filter((b) => b.kind === 'Lake').length + 1;
  const cleanPoints: Array<[number, number]> = pointsXzM.map(([x, z]) => [
    roundNum(x, 1),
    roundNum(z, 1),
  ]);
  const surfaceElevationM = estimateLakeBasinElevationM(cleanPoints, sampleHeight);
  const lake: LakeWaterBody = {
    id,
    name: customName?.trim() || `新建湖泊 ${ordinal}`,
    enabled: true,
    kind: 'Lake',
    pointsXzM: cleanPoints,
    elevationMode: 'AutoBasinFit',
    surfaceElevationM,
    maxDepthM: 5.2,
    shelfWidthM: 12.0,
    shelfProfile: 'SandyBeach',
    embankmentSlopeRatio: 1.9,
    opticalPreset: 'AlpineClear',
    opticalOverride: null,
  };
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      draft.recipes[recipeKey]?.waterBodies.push(lake);
    },
    `新增湖泊 ${lake.name}`,
  );
  return id;
}

export function createLakeInFrontOfPoint(
  store: DocumentStore,
  centerXz: readonly [number, number],
  sampleHeight: (x: number, z: number) => number,
): string | null {
  const points = buildRingPolygonPointsXz(centerXz[0], centerXz[1], 36, 28, 6);
  return createLakeWaterBody(store, points, sampleHeight);
}

export function createRiverWaterBody(
  store: DocumentStore,
  pointsXzM: ReadonlyArray<readonly [number, number]>,
  options?: {
    name?: string | undefined;
    halfWidthM?: number | undefined;
    depthM?: number | undefined;
    nodes?: RiverNode[] | undefined;
  },
): string | null {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
  const rawNodes: RiverNode[] =
    options?.nodes && options.nodes.length >= 2
      ? options.nodes.map((n) => ({
          xzM: [roundNum(n.xzM[0], 1), roundNum(n.xzM[1], 1)],
          halfWidthM: roundNum(n.halfWidthM, 2),
          depthM: roundNum(n.depthM, 2),
          elevationOffsetM: roundNum(n.elevationOffsetM, 2),
        }))
      : pointsXzM.map(([x, z]) => ({
          xzM: [roundNum(x, 1), roundNum(z, 1)],
          halfWidthM: options?.halfWidthM ?? 6.5,
          depthM: options?.depthM ?? 1.2,
          elevationOffsetM: 0,
        }));
  if (!recipe || rawNodes.length < 2) return null;

  const id = allocateUniqueWaterId(recipe, 'river');
  const ordinal = recipe.waterBodies.filter((b) => b.kind === 'River').length + 1;
  const river: RiverWaterBody = {
    id,
    name: options?.name?.trim() || `新建河流 ${ordinal}`,
    enabled: true,
    kind: 'River',
    nodes: rawNodes,
    minHydraulicSlope: 0.0025,
    incisionDepthM: 0.85,
    bankBlendM: 24.0,
    bankSlopeRatio: 3.4,
    alluvialFanScale: 1.0,
    flowSpeedScale: 1.0,
    opticalPreset: 'MountainStream',
    opticalOverride: null,
  };
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      draft.recipes[recipeKey]?.waterBodies.push(river);
    },
    `新增河流 ${river.name}`,
  );
  return id;
}

export function createIslandWaterBody(
  store: DocumentStore,
  centerXz: readonly [number, number],
  radiusM = 12,
  customName?: string,
): string | null {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
  if (!recipe) return null;
  const id = allocateUniqueWaterId(recipe, 'island');
  const ordinal = recipe.waterBodies.filter((b) => b.kind === 'Island').length + 1;
  const island: IslandWaterBody = {
    id,
    name: customName?.trim() || `水中沙洲 ${ordinal}`,
    enabled: true,
    kind: 'Island',
    pointsXzM: buildRingPolygonPointsXz(centerXz[0], centerXz[1], radiusM, radiusM * 0.78, 6),
    crestAboveWaterM: 1.5,
    shoreFalloffM: 10.0,
  };
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      draft.recipes[recipeKey]?.waterBodies.push(island);
    },
    `新增水中沙洲岛 ${island.name}`,
  );
  return id;
}

export function duplicateWaterBody(store: DocumentStore, waterBodyId: string): string | null {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
  if (!recipe) return null;
  const source = recipe.waterBodies.find((b) => b.id === waterBodyId);
  if (!source) return null;
  const prefix = source.kind === 'Lake' ? 'lake' : source.kind === 'River' ? 'river' : 'island';
  const nextId = allocateUniqueWaterId(recipe, prefix);
  const cloned = structuredClone(source);
  cloned.id = nextId;
  cloned.name = `${source.name} 副本`;
  const offsetM = 14;
  if (cloned.kind === 'River') {
    for (const node of cloned.nodes) {
      node.xzM = [roundNum(node.xzM[0] + offsetM, 1), roundNum(node.xzM[1] + offsetM, 1)];
    }
  } else {
    cloned.pointsXzM = cloned.pointsXzM.map(([x, z]) => [
      roundNum(x + offsetM, 1),
      roundNum(z + offsetM, 1),
    ]);
  }
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      draft.recipes[recipeKey]?.waterBodies.push(cloned);
    },
    `复制水体 ${source.name}`,
  );
  return nextId;
}

export function deleteWaterBody(store: DocumentStore, waterBodyId: string): boolean {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
  if (!recipe) return false;
  const target = recipe.waterBodies.find((b) => b.id === waterBodyId);
  if (!target) return false;
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      const r = draft.recipes[recipeKey];
      if (!r) return;
      const idx = r.waterBodies.findIndex((b) => b.id === waterBodyId);
      if (idx >= 0) r.waterBodies.splice(idx, 1);
    },
    `删除水体 ${target.name}`,
  );
  return true;
}

export function toggleWaterBodyEnabled(
  store: DocumentStore,
  waterBodyId: string,
  enabled?: boolean,
): void {
  updateWaterBodyById(
    store,
    waterBodyId,
    (body) => {
      body.enabled = enabled ?? !body.enabled;
    },
    '切换水体启用状态',
  );
}

export function renameWaterBody(store: DocumentStore, waterBodyId: string, nextName: string): void {
  const cleaned = nextName.trim();
  if (!cleaned) return;
  updateWaterBodyById(
    store,
    waterBodyId,
    (body) => {
      body.name = cleaned;
    },
    '重命名水体',
  );
}

export function reverseRiverDirection(store: DocumentStore, waterBodyId: string): boolean {
  const { recipe } = getActiveTerrainRecipeEntry(store);
  const body = recipe?.waterBodies.find((b) => b.id === waterBodyId);
  if (!body || body.kind !== 'River' || body.nodes.length < 2) return false;
  updateWaterBodyById(
    store,
    waterBodyId,
    (target) => {
      if (target.kind === 'River') target.nodes.reverse();
    },
    '反转河流上下游流向',
  );
  return true;
}

export function clearAllWaterBodies(store: DocumentStore): void {
  const { recipeKey } = getActiveTerrainRecipeEntry(store);
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      const r = draft.recipes[recipeKey];
      if (r) r.waterBodies = [];
    },
    '清空内陆水体',
  );
}

export function restoreShowcaseWaterBodies(store: DocumentStore): void {
  const { recipeKey } = getActiveTerrainRecipeEntry(store);
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      const r = draft.recipes[recipeKey];
      if (r) r.waterBodies = structuredClone(DEFAULT_SHOWCASE_WATER_BODIES);
    },
    '恢复默认示范水系',
  );
}

export function resetOceanCoastlineToDefault(store: DocumentStore): void {
  updateActiveOceanConfig(
    store,
    (ocean) => {
      ocean.coastlinePointsXzM = structuredClone(DEFAULT_OCEAN_CONFIG.coastlinePointsXzM);
    },
    '重置默认海岸线',
  );
}

export function insertCoastlineMidpoint(
  store: DocumentStore,
  segmentIndex: number,
  pointXz: readonly [number, number],
): number {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
  if (!recipe || recipe.ocean.coastlinePointsXzM.length < 4) return -1;
  const rx = roundNum(pointXz[0], 1);
  const rz = roundNum(pointXz[1], 1);
  const insertIndex = Math.max(
    0,
    Math.min(recipe.ocean.coastlinePointsXzM.length, segmentIndex + 1),
  );
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      const target = draft.recipes[recipeKey]?.ocean;
      if (!target) return;
      target.coastlinePointsXzM.splice(insertIndex, 0, [rx, rz]);
    },
    '插入海岸线线段中点',
  );
  return insertIndex;
}

export function insertWaterBodyMidpoint(
  store: DocumentStore,
  waterBodyId: string,
  segmentIndex: number,
  pointXz: readonly [number, number],
): number {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
  const body = recipe?.waterBodies.find((b) => b.id === waterBodyId);
  if (!body) return -1;
  const rx = roundNum(pointXz[0], 1);
  const rz = roundNum(pointXz[1], 1);
  const insertIndex = segmentIndex + 1;

  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      const target = draft.recipes[recipeKey]?.waterBodies.find((b) => b.id === waterBodyId);
      if (!target) return;
      if (target.kind === 'River') {
        const a = target.nodes[segmentIndex] ?? target.nodes[0];
        const b = target.nodes[Math.min(target.nodes.length - 1, segmentIndex + 1)] ?? a;
        if (!a || !b) return;
        target.nodes.splice(insertIndex, 0, {
          xzM: [rx, rz],
          halfWidthM: roundNum((a.halfWidthM + b.halfWidthM) * 0.5, 2),
          depthM: roundNum((a.depthM + b.depthM) * 0.5, 2),
          elevationOffsetM: roundNum((a.elevationOffsetM + b.elevationOffsetM) * 0.5, 2),
        });
      } else {
        target.pointsXzM.splice(insertIndex, 0, [rx, rz]);
      }
    },
    '插入水体线段中点',
  );
  return insertIndex;
}

export function resolveLakeEffectiveElevationM(
  lake: LakeWaterBody,
  sampleHeight: (x: number, z: number) => number,
): number {
  if (lake.elevationMode === 'Manual') return lake.surfaceElevationM;
  return estimateLakeBasinElevationM(lake.pointsXzM, sampleHeight);
}

export function detectRiverConfluenceAtPoint(
  endpointXz: readonly [number, number],
  recipe: TerrainRecipe,
  sampleHeight: (x: number, z: number) => number,
): WaterConfluenceSnapInfo | null {
  const [x, z] = endpointXz;
  for (const body of recipe.waterBodies) {
    if (!body.enabled || body.kind !== 'Lake') continue;
    const denseRing = sampleCentripetalCatmullRom(body.pointsXzM, true, 6);
    if (pointInPolygonXz(x, z, denseRing)) {
      return {
        targetName: body.name,
        targetKind: 'Lake',
        targetElevationM: resolveLakeEffectiveElevationM(body, sampleHeight),
        worldX: x,
        worldZ: z,
      };
    }
  }

  if (recipe.ocean.enabled) {
    const groundY = sampleHeight(x, z);
    const coastRing = sampleCentripetalCatmullRom(recipe.ocean.coastlinePointsXzM, true, 6);
    const outsideCoastline = coastRing.length >= 3 && !pointInPolygonXz(x, z, coastRing);
    if (groundY <= recipe.ocean.seaLevelM + 0.6 || outsideCoastline) {
      return {
        targetName: '环岛海洋',
        targetKind: 'Ocean',
        targetElevationM: recipe.ocean.seaLevelM,
        worldX: x,
        worldZ: z,
      };
    }
  }
  return null;
}

export function detectRiverConfluence(
  river: RiverWaterBody,
  recipe: TerrainRecipe,
  sampleHeight: (x: number, z: number) => number,
): WaterConfluenceSnapInfo | null {
  const lastNode = river.nodes.at(-1);
  if (!lastNode) return null;
  return detectRiverConfluenceAtPoint(lastNode.xzM, recipe, sampleHeight);
}
