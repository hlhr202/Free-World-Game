import type { ColliderMode, DocumentStore, PrefabDefinition } from '@free-world/shared';
import type { StudioDragAssetPayload } from '../inspector/types';

export const STUDIO_ASSET_DRAG_MIME = 'application/x-free-world-asset';
export type { StudioDragAssetPayload };

export type AssetFolderKey =
  | 'all'
  | 'scene_prefabs'
  | 'gameplay_prefabs'
  | 'medieval'
  | 'prototype'
  | 'characters'
  | 'skeletons';

export type ExternalAssetCategory = 'medieval' | 'prototype' | 'characters' | 'skeletons';

export interface DiscoveredExternalModel {
  id: string;
  name: string;
  category: ExternalAssetCategory;
  categoryLabel: string;
  assetPath: string;
}

export interface AssetFolderDef {
  key: AssetFolderKey;
  label: string;
}

export const ASSET_FOLDERS_CN: readonly AssetFolderDef[] = [
  { key: 'all', label: '全部资源' },
  { key: 'scene_prefabs', label: '场景预制体' },
  { key: 'gameplay_prefabs', label: '出生点与触发器' },
  { key: 'medieval', label: 'KayKit 中世纪建筑' },
  { key: 'prototype', label: 'KayKit 原型积木' },
  { key: 'characters', label: '冒险者与武器' },
  { key: 'skeletons', label: '骷髅与怪物' },
];

export const FALLBACK_EXTERNAL_MODELS: readonly DiscoveredExternalModel[] = [
  {
    id: 'medieval/building_castle_green',
    name: 'building_castle_green',
    category: 'medieval',
    categoryLabel: 'KayKit 中世纪建筑',
    assetPath:
      '/models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/Assets/gltf/buildings/green/building_castle_green.gltf',
  },
  {
    id: 'medieval/building_tower_B_green',
    name: 'building_tower_B_green',
    category: 'medieval',
    categoryLabel: 'KayKit 中世纪建筑',
    assetPath:
      '/models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/Assets/gltf/buildings/green/building_tower_B_green.gltf',
  },
  {
    id: 'medieval/building_windmill_green',
    name: 'building_windmill_green',
    category: 'medieval',
    categoryLabel: 'KayKit 中世纪建筑',
    assetPath:
      '/models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/Assets/gltf/buildings/green/building_windmill_green.gltf',
  },
  {
    id: 'medieval/building_blacksmith_green',
    name: 'building_blacksmith_green',
    category: 'medieval',
    categoryLabel: 'KayKit 中世纪建筑',
    assetPath:
      '/models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/Assets/gltf/buildings/green/building_blacksmith_green.gltf',
  },
  {
    id: 'medieval/barrel',
    name: 'barrel',
    category: 'medieval',
    categoryLabel: 'KayKit 中世纪建筑',
    assetPath:
      '/models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/Assets/gltf/decoration/props/barrel.gltf',
  },
  {
    id: 'prototype/Primitive_Stairs',
    name: 'Primitive_Stairs',
    category: 'prototype',
    categoryLabel: 'KayKit 原型积木',
    assetPath: '/models/KayKit_Prototype_Bits_1.1_FREE/Assets/gltf/Primitive_Stairs.gltf',
  },
  {
    id: 'prototype/Primitive_Wall',
    name: 'Primitive_Wall',
    category: 'prototype',
    categoryLabel: 'KayKit 原型积木',
    assetPath: '/models/KayKit_Prototype_Bits_1.1_FREE/Assets/gltf/Primitive_Wall.gltf',
  },
  {
    id: 'prototype/Pillar_A',
    name: 'Pillar_A',
    category: 'prototype',
    categoryLabel: 'KayKit 原型积木',
    assetPath: '/models/KayKit_Prototype_Bits_1.1_FREE/Assets/gltf/Pillar_A.gltf',
  },
  {
    id: 'prototype/Door_A_Decorated',
    name: 'Door_A_Decorated',
    category: 'prototype',
    categoryLabel: 'KayKit 原型积木',
    assetPath: '/models/KayKit_Prototype_Bits_1.1_FREE/Assets/gltf/Door_A_Decorated.gltf',
  },
  {
    id: 'characters/Knight',
    name: 'Knight',
    category: 'characters',
    categoryLabel: '冒险者与武器',
    assetPath: '/models/KayKit_Adventurers_2.0_FREE/Characters/gltf/Knight.glb',
  },
  {
    id: 'characters/Mage',
    name: 'Mage',
    category: 'characters',
    categoryLabel: '冒险者与武器',
    assetPath: '/models/KayKit_Adventurers_2.0_FREE/Characters/gltf/Mage.glb',
  },
  {
    id: 'characters/sword_2handed',
    name: 'sword_2handed',
    category: 'characters',
    categoryLabel: '冒险者与武器',
    assetPath: '/models/KayKit_Adventurers_2.0_FREE/Assets/gltf/sword_2handed.gltf',
  },
  {
    id: 'skeletons/Skeleton_Warrior',
    name: 'Skeleton_Warrior',
    category: 'skeletons',
    categoryLabel: '骷髅与怪物',
    assetPath: '/models/KayKit_Skeletons_1.1_FREE/characters/gltf/Skeleton_Warrior.glb',
  },
  {
    id: 'skeletons/Skeleton_Mage',
    name: 'Skeleton_Mage',
    category: 'skeletons',
    categoryLabel: '骷髅与怪物',
    assetPath: '/models/KayKit_Skeletons_1.1_FREE/characters/gltf/Skeleton_Mage.glb',
  },
  {
    id: 'skeletons/Skeleton_Minion',
    name: 'Skeleton_Minion',
    category: 'skeletons',
    categoryLabel: '骷髅与怪物',
    assetPath: '/models/KayKit_Skeletons_1.1_FREE/characters/gltf/Skeleton_Minion.glb',
  },
];

export async function fetchExternalModelCatalog(
  signal?: AbortSignal,
): Promise<{ assets: readonly DiscoveredExternalModel[]; isFallback: boolean }> {
  try {
    const res = await fetch('/__authoring/assets', {
      method: 'GET',
      signal: signal ?? null,
    });
    if (res.ok) {
      const parsed = (await res.json()) as {
        ok?: boolean;
        assets?: DiscoveredExternalModel[];
      };
      if (parsed.ok && Array.isArray(parsed.assets) && parsed.assets.length > 0) {
        return { assets: parsed.assets, isFallback: false };
      }
    }
  } catch {
    return { assets: FALLBACK_EXTERNAL_MODELS, isFallback: true };
  }
  return { assets: FALLBACK_EXTERNAL_MODELS, isFallback: true };
}

export function classifyPrefabFolder(
  prefab: PrefabDefinition,
): 'scene_prefabs' | 'gameplay_prefabs' {
  if (prefab.id.startsWith('gameplay/')) return 'gameplay_prefabs';
  if (prefab.source.kind === 'Concrete' && prefab.source.spec.body.kind === 'IntentMarker') {
    return 'gameplay_prefabs';
  }
  return 'scene_prefabs';
}

export function registerExternalModelAsPrefab(
  store: DocumentStore,
  model: { assetPath: string; name: string; category: string },
  opts?: { displayName?: string; colliderMode?: ColliderMode },
): string {
  const safeStem = model.name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const baseId = `external/${model.category}_${safeStem || 'model'}`;
  const existing = store.getState().getEffectiveState('prefabs').prefabs;

  let prefabId = baseId;
  let suffix = 2;
  for (let cur = existing[prefabId]; cur !== undefined; cur = existing[prefabId]) {
    if (
      cur.source.kind === 'Concrete' &&
      cur.source.spec.body.kind === 'ExternalScene' &&
      cur.source.spec.body.assetPath === model.assetPath
    ) {
      return prefabId;
    }
    prefabId = `${baseId}_${suffix++}`;
  }

  const displayName = opts?.displayName?.trim() || model.name;
  const colliderMode: ColliderMode = opts?.colliderMode ?? 'auto';

  store.getState().updateDraft(
    'prefabs',
    (draft) => {
      draft.prefabs[prefabId] = {
        schemaEpoch: draft.schemaEpoch,
        id: prefabId,
        displayName,
        colliderMode,
        source: {
          kind: 'Concrete',
          spec: {
            body: {
              kind: 'ExternalScene',
              assetPath: model.assetPath,
              sceneIndex: 0,
            },
            placement: { kind: 'TerrainGrounded', yOffset: 0 },
          },
        },
      };
    },
    `注册外部模型预制体 ${displayName}`,
  );

  return prefabId;
}
