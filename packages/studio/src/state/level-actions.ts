import {
  deepEqual,
  type AuthoringDomain,
  type DocumentStore,
  type LevelDocument,
  type LevelGroup,
  type LevelInstance,
  type PrefabDefinition,
  type PrefabsCatalog,
  type TerrainConstraint,
  type TerrainRecipe,
  type TransformSpec,
} from '@free-world/shared';

export const ALL_AUTHORING_DOMAINS: readonly AuthoringDomain[] = [
  'level',
  'prefabs',
  'terrainRecipe',
  'terrainMaterial',
  'vegetation',
  'environment',
  'gameplay',
];

export const roundNum = (value: number, digits = 3): number => {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
};

export function isEditableElementFocused(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return el.getAttribute('cmdk-input') !== null;
}

function padTwoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatClockLabel(): string {
  const now = new Date();
  return `${padTwoDigits(now.getHours())}:${padTwoDigits(now.getMinutes())}:${padTwoDigits(now.getSeconds())}`;
}

export function getActiveTerrainRecipeEntry(store: DocumentStore): {
  recipeKey: string;
  recipe: TerrainRecipe | undefined;
} {
  const cat = store.getState().getEffectiveState('terrainRecipe');
  const key =
    cat.activeRecipe && cat.recipes[cat.activeRecipe]
      ? cat.activeRecipe
      : cat.recipes['showcase/cdlod']
        ? 'showcase/cdlod'
        : (Object.keys(cat.recipes)[0] ?? 'showcase/cdlod');
  return { recipeKey: key, recipe: cat.recipes[key] };
}

export function getInstanceLabel(inst: LevelInstance, prefabs?: PrefabsCatalog): string {
  const custom = inst.name?.trim();
  if (custom) return custom;
  const defName = prefabs?.prefabs[inst.prefab]?.displayName;
  return defName ? `${defName} (${inst.id})` : inst.id;
}

export function isGroupAncestor(
  groups: readonly LevelGroup[],
  candidateAncestorId: string,
  targetGroupId: string | null | undefined,
): boolean {
  if (!targetGroupId) return false;
  const map = new Map(groups.map((g) => [g.id, g]));
  const visited = new Set<string>();
  let curr: string | null | undefined = targetGroupId;
  while (curr && !visited.has(curr)) {
    if (curr === candidateAncestorId) return true;
    visited.add(curr);
    curr = map.get(curr)?.parentId;
  }
  return false;
}

export function isGroupEffectivelyVisible(
  groupId: string | null | undefined,
  groups: readonly LevelGroup[],
): boolean {
  if (!groupId) return true;
  const map = new Map(groups.map((g) => [g.id, g]));
  const visited = new Set<string>();
  let curr: string | null | undefined = groupId;
  while (curr && !visited.has(curr)) {
    visited.add(curr);
    const g = map.get(curr);
    if (!g) break;
    if (g.visible === false) return false;
    curr = g.parentId;
  }
  return true;
}

export function isGroupEffectivelyLocked(
  groupId: string | null | undefined,
  groups: readonly LevelGroup[],
): boolean {
  if (!groupId) return false;
  const map = new Map(groups.map((g) => [g.id, g]));
  const visited = new Set<string>();
  let curr: string | null | undefined = groupId;
  while (curr && !visited.has(curr)) {
    visited.add(curr);
    const g = map.get(curr);
    if (!g) break;
    if (g.locked === true) return true;
    curr = g.parentId;
  }
  return false;
}

export function isInstanceVisibleInLevel(inst: LevelInstance, level: LevelDocument): boolean {
  if (inst.visible === false) return false;
  return isGroupEffectivelyVisible(inst.parentId, level.groups ?? []);
}

export function isInstanceLockedInLevel(inst: LevelInstance, level: LevelDocument): boolean {
  if (inst.locked === true) return true;
  return isGroupEffectivelyLocked(inst.parentId, level.groups ?? []);
}

export function isInstanceDirty(inst: LevelInstance, savedLevel: LevelDocument): boolean {
  const saved = savedLevel.instances.find((item) => item.id === inst.id);
  if (!saved) return true;
  return !deepEqual(inst, saved);
}

export function resolvePrefabGroundOffset(prefabId: string, prefabs: PrefabsCatalog): number {
  let curr: PrefabDefinition | undefined = prefabs.prefabs[prefabId];
  const visited = new Set<string>();
  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    if (curr.source.kind === 'Concrete') {
      const pl = curr.source.spec.placement;
      if (pl?.kind === 'TerrainGrounded') return pl.yOffset;
      const body = curr.source.spec.body;
      if (body.kind === 'Primitive') {
        if (body.mesh.kind === 'Box') return body.mesh.size[1] * 0.5;
        if (body.mesh.kind === 'Cylinder') return body.mesh.height * 0.5;
        if (body.mesh.kind === 'Sphere') return body.mesh.radius;
      }
      return 0;
    }
    curr = prefabs.prefabs[curr.source.basePrefab];
  }
  return 0;
}

export function createLevelGroup(
  store: DocumentStore,
  parentId: string | null = null,
  customName?: string,
): string {
  const level = store.getState().getEffectiveState('level');
  const existing = new Set((level.groups ?? []).map((g) => g.id));
  let idx = 1;
  while (existing.has(`group_${idx}`)) idx += 1;
  const id = `group_${idx}`;
  const name = customName?.trim() || `新建分组 ${idx}`;
  store.getState().updateDraft(
    'level',
    (draft) => {
      draft.groups ??= [];
      draft.groups.push({
        id,
        name,
        parentId,
        visible: true,
        locked: false,
        collapsed: false,
      });
    },
    `新建分组 ${name}`,
  );
  return id;
}

export function placePrefabInstanceAt(
  store: DocumentStore,
  prefabId: string,
  worldPos: readonly [number, number, number],
  sampleHeight?: (x: number, z: number) => number,
  parentId: string | null = null,
): string {
  const state = store.getState();
  const level = state.getEffectiveState('level');
  const prefabs = state.getEffectiveState('prefabs');
  const used = new Set(level.instances.map((i) => i.id));
  const rawSlug = (prefabId.split('/').pop() ?? 'prop').replace(/[^a-zA-Z0-9_]/g, '_') || 'prop';
  let idx = 1;
  while (used.has(`${rawSlug}_${idx}`)) idx += 1;
  const id = `${rawSlug}_${idx}`;
  const def = prefabs.prefabs[prefabId];
  const offset = resolvePrefabGroundOffset(prefabId, prefabs);
  const baseY = sampleHeight ? sampleHeight(worldPos[0], worldPos[2]) + offset : worldPos[1];
  const transform: TransformSpec = {
    translation: [roundNum(worldPos[0], 2), roundNum(baseY, 2), roundNum(worldPos[2], 2)],
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    scale: [1, 1, 1],
  };
  const displayName = def?.displayName ? `${def.displayName} ${idx}` : id;
  const extra = prefabId === 'gameplay/enemy_spawn' ? { enemyArchetype: 'placeholder_grunt' } : {};
  state.updateDraft(
    'level',
    (draft) => {
      draft.instances.push({
        id,
        name: displayName,
        prefab: prefabId,
        parentId,
        visible: true,
        locked: false,
        transform,
        ...extra,
      });
    },
    `放置节点 ${displayName}`,
  );
  return id;
}

export function registerExternalModelAndPlace(
  store: DocumentStore,
  payload: { assetPath: string; name: string; category: string },
  worldPos: readonly [number, number, number],
  sampleHeight?: (x: number, z: number) => number,
): { prefabId: string; instanceId: string } {
  const state = store.getState();
  const prefabs = state.getEffectiveState('prefabs');

  let matchedId: string | null = null;
  for (const [id, def] of Object.entries(prefabs.prefabs)) {
    if (
      def.source.kind === 'Concrete' &&
      def.source.spec.body.kind === 'ExternalScene' &&
      def.source.spec.body.assetPath === payload.assetPath
    ) {
      matchedId = id;
      break;
    }
  }

  if (!matchedId) {
    const cleanSlug =
      payload.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'model';
    let candidate = `ext/${cleanSlug}`;
    let suffix = 2;
    while (prefabs.prefabs[candidate]) {
      candidate = `ext/${cleanSlug}_${suffix}`;
      suffix += 1;
    }
    matchedId = candidate;
    const prefabIdToWrite = matchedId;
    state.updateDraft(
      'prefabs',
      (draft) => {
        draft.prefabs[prefabIdToWrite] = {
          schemaEpoch: draft.schemaEpoch,
          id: prefabIdToWrite,
          displayName: payload.name,
          colliderMode: 'auto',
          source: {
            kind: 'Concrete',
            spec: {
              body: {
                kind: 'ExternalScene',
                assetPath: payload.assetPath,
                sceneIndex: 0,
              },
              placement: { kind: 'TerrainGrounded', yOffset: 0 },
              tags: ['external_scene', payload.category],
            },
          },
        };
      },
      `注册外部模型预制体 ${payload.name}`,
    );
  }

  const groundY = sampleHeight ? sampleHeight(worldPos[0], worldPos[2]) : worldPos[1];
  const instanceId = placePrefabInstanceAt(
    store,
    matchedId,
    [worldPos[0], groundY, worldPos[2]],
    sampleHeight,
  );
  return { prefabId: matchedId, instanceId };
}

export function addTerrainConstraintToActiveRecipe(
  store: DocumentStore,
  kind: 'Road' | 'Flatten' | 'Platform',
  centerXz: readonly [number, number],
  sampleHeight?: (x: number, z: number) => number,
): number {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
  if (!recipe) return -1;
  const used = new Set(recipe.constraints.map((c) => c.id));
  const prefix = kind === 'Road' ? 'road' : kind === 'Flatten' ? 'flatten' : 'platform';
  let idx = 1;
  while (used.has(`${prefix}_${idx}`)) idx += 1;
  const cx = roundNum(centerXz[0], 1);
  const cz = roundNum(centerXz[1], 1);
  const sampleElevation = (x: number, z: number): number =>
    roundNum(sampleHeight ? sampleHeight(x, z) : 6, 2);

  const buildNode = (x: number, z: number, halfWidthM: number) => {
    const rx = roundNum(x, 1);
    const rz = roundNum(z, 1);
    return {
      xzM: [rx, rz] as [number, number],
      elevationM: sampleElevation(rx, rz),
      halfWidthM,
    };
  };

  const nextConstraint: TerrainConstraint =
    kind === 'Road'
      ? {
          id: `${prefix}_${idx}`,
          kind: 'Road',
          nodes: [
            buildNode(cx - 10, cz - 6, 4.5),
            buildNode(cx, cz, 4.5),
            buildNode(cx + 12, cz + 8, 4.5),
          ],
          blendM: 4.5,
          cutSlopeRatio: 2.7,
          fillSlopeRatio: 2.3,
          roundingM: 8.0,
        }
      : {
          id: `${prefix}_${idx}`,
          kind,
          nodes: [buildNode(cx - 8, cz - 8, 12.0), buildNode(cx + 8, cz + 8, 12.0)],
          blendM: 6.0,
          cutSlopeRatio: 2.7,
          fillSlopeRatio: 2.3,
          roundingM: 8.0,
        };

  let createdIndex = recipe.constraints.length;
  store.getState().updateDraft(
    'terrainRecipe',
    (draft) => {
      const targetRecipe = draft.recipes[recipeKey];
      if (!targetRecipe) return;
      targetRecipe.constraints.push(nextConstraint);
      createdIndex = targetRecipe.constraints.length - 1;
    },
    kind === 'Road' ? `新增地形道路 ${nextConstraint.id}` : `新增场地平整区 ${nextConstraint.id}`,
  );
  return createdIndex;
}
