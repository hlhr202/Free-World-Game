import type { PrefabMaterialSpec, PrefabsCatalog } from '../schemas/prefab';

const mat = (
  red: number,
  green: number,
  blue: number,
  roughness: number,
  metallic: number,
  reflectance = 0.5,
  clearcoat = 0.0,
  clearcoatRoughness = 0.5,
  emissiveLinearRgba: [number, number, number, number] | null = null,
): PrefabMaterialSpec => ({
  baseColorSrgba: { red, green, blue, alpha: 1.0 },
  roughness,
  metallic,
  reflectance,
  clearcoat,
  clearcoatRoughness,
  emissiveLinearRgba,
});

const EDITOR_MAT = mat(0.5, 0.5, 0.5, 0.8, 0.1);
const ID_ROT = { x: 0.0, y: 0.0, z: 0.0, w: 1.0 };
const ONE: [number, number, number] = [1.0, 1.0, 1.0];

export const DEFAULT_PREFABS_CATALOG: PrefabsCatalog = {
  schemaEpoch: 2,
  prefabs: {
    'editor/cube': {
      schemaEpoch: 2,
      id: 'editor/cube',
      displayName: '立方体',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Box', size: [1.0, 1.0, 1.0] },
            material: EDITOR_MAT,
          },
        },
      },
    },
    'editor/cylinder': {
      schemaEpoch: 2,
      id: 'editor/cylinder',
      displayName: '圆柱体',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Cylinder', radius: 0.5, height: 1.0 },
            material: EDITOR_MAT,
          },
        },
      },
    },
    'editor/plane': {
      schemaEpoch: 2,
      id: 'editor/plane',
      displayName: '平面',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Plane', size: [5.0, 5.0] },
            material: EDITOR_MAT,
          },
        },
      },
    },
    'editor/sphere': {
      schemaEpoch: 2,
      id: 'editor/sphere',
      displayName: '球体',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: { kind: 'Primitive', mesh: { kind: 'Sphere', radius: 0.5 }, material: EDITOR_MAT },
        },
      },
    },
    'gameplay/encounter_trigger': {
      schemaEpoch: 2,
      id: 'gameplay/encounter_trigger',
      displayName: '遭遇触发器',
      colliderMode: 'none',
      source: {
        kind: 'Concrete',
        spec: {
          body: { kind: 'IntentMarker', marker: 'EncounterTrigger' },
          placement: { kind: 'TerrainGrounded', yOffset: 0.0 },
          semantic: { kind: 'Gameplay', role: 'EncounterTrigger' },
        },
      },
    },
    'gameplay/enemy_spawn': {
      schemaEpoch: 2,
      id: 'gameplay/enemy_spawn',
      displayName: '敌人出生点',
      colliderMode: 'none',
      source: {
        kind: 'Concrete',
        spec: {
          body: { kind: 'IntentMarker', marker: 'EnemySpawn' },
          placement: { kind: 'TerrainGrounded', yOffset: 0.0 },
          semantic: { kind: 'Gameplay', role: 'EnemySpawn' },
        },
      },
    },
    'gameplay/objective_beacon': {
      schemaEpoch: 2,
      id: 'gameplay/objective_beacon',
      displayName: '目标信标',
      colliderMode: 'none',
      source: {
        kind: 'Concrete',
        spec: {
          body: { kind: 'IntentMarker', marker: 'ObjectiveBeacon' },
          placement: { kind: 'TerrainGrounded', yOffset: 1.25 },
          semantic: { kind: 'Gameplay', role: 'ObjectiveBeacon' },
        },
      },
    },
    'gameplay/placeholder_enemy_visual': {
      schemaEpoch: 2,
      id: 'gameplay/placeholder_enemy_visual',
      displayName: '敌人占位视觉',
      colliderMode: 'none',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Sphere', radius: 0.5 },
            material: mat(0.3, 0.55, 0.3, 0.75, 0.1, 0.5, 0.0, 0.5, [0.05, 0.15, 0.05, 1.0]),
          },
        },
      },
    },
    'gameplay/player_spawn': {
      schemaEpoch: 2,
      id: 'gameplay/player_spawn',
      displayName: '玩家出生点',
      colliderMode: 'none',
      source: {
        kind: 'Concrete',
        spec: {
          body: { kind: 'IntentMarker', marker: 'PlayerSpawn' },
          placement: { kind: 'TerrainGrounded', yOffset: 0.0 },
          semantic: { kind: 'Gameplay', role: 'PlayerSpawn' },
        },
      },
    },
    'scene/banner': {
      schemaEpoch: 2,
      id: 'scene/banner',
      displayName: '遗迹旗帜',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Box', size: [0.18, 1.2, 0.7] },
            material: mat(0.22, 0.06, 0.04, 0.7, 0.0),
          },
        },
      },
    },
    'scene/beacon': {
      schemaEpoch: 2,
      id: 'scene/beacon',
      displayName: '发光信标',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Cylinder', radius: 0.4, height: 2.5 },
            material: mat(0.05, 0.08, 0.12, 0.3, 0.8, 0.5, 0.0, 0.5, [0.2, 0.8, 1.0, 1.0]),
          },
          placement: { kind: 'TerrainGrounded', yOffset: 1.25 },
          semantic: { kind: 'SceneElement', role: 'EmissiveBeacon' },
        },
      },
    },
    'scene/broken_wall': {
      schemaEpoch: 2,
      id: 'scene/broken_wall',
      displayName: '残破墙体',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Box', size: [8.0, 2.4, 0.8] },
            material: mat(0.32, 0.29, 0.26, 0.9, 0.0),
          },
          semantic: { kind: 'SceneElement', role: 'BrokenWall' },
        },
      },
    },
    'scene/external_ruin': {
      schemaEpoch: 2,
      id: 'scene/external_ruin',
      displayName: '外部遗迹',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: { kind: 'ExternalScene', assetPath: 'prefabs/external/ruin.gltf', sceneIndex: 0 },
          semantic: { kind: 'SceneElement', role: 'Rock' },
          tags: ['external_scene', 'placeholder'],
        },
      },
    },
    'scene/lantern': {
      schemaEpoch: 2,
      id: 'scene/lantern',
      displayName: '灯笼',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Sphere', radius: 0.25 },
            material: mat(1.0, 0.58, 0.16, 0.35, 0.1, 0.5, 0.0, 0.5, [1.0, 0.25, 0.03, 1.0]),
          },
        },
      },
    },
    'scene/pillar': {
      schemaEpoch: 2,
      id: 'scene/pillar',
      displayName: '石柱',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Cylinder', radius: 0.6, height: 5.0 },
            material: mat(0.42, 0.39, 0.35, 0.75, 0.15),
          },
          semantic: { kind: 'SceneElement', role: 'Pillar' },
        },
      },
    },
    'scene/reflection_polished_metal_sphere': {
      schemaEpoch: 2,
      id: 'scene/reflection_polished_metal_sphere',
      displayName: '抛光金属球',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Sphere', radius: 1.15 },
            material: mat(0.6, 0.62, 0.66, 0.08, 0.95),
          },
          placement: { kind: 'TerrainGrounded', yOffset: 1.15 },
        },
      },
    },
    'scene/reflection_rough_control_cylinder': {
      schemaEpoch: 2,
      id: 'scene/reflection_rough_control_cylinder',
      displayName: '粗糙度对照圆柱',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Cylinder', radius: 0.85, height: 1.8 },
            material: mat(0.35, 0.36, 0.34, 0.92, 0.0),
          },
          placement: { kind: 'TerrainGrounded', yOffset: 0.9 },
        },
      },
    },
    'scene/reflection_varnished_dielectric_cube': {
      schemaEpoch: 2,
      id: 'scene/reflection_varnished_dielectric_cube',
      displayName: '清漆电介质立方体',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Box', size: [1.8, 1.8, 1.8] },
            material: mat(0.28, 0.08, 0.03, 0.32, 0.0, 0.55, 0.85, 0.12),
          },
          placement: { kind: 'TerrainGrounded', yOffset: 0.9 },
        },
      },
    },
    'scene/reflection_wet_dielectric_plane': {
      schemaEpoch: 2,
      id: 'scene/reflection_wet_dielectric_plane',
      displayName: '潮湿电介质平面',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Plane', size: [4.0, 4.0] },
            material: mat(0.06, 0.1, 0.14, 0.12, 0.0, 0.65, 0.65, 0.1),
          },
          placement: { kind: 'TerrainGrounded', yOffset: 0.03 },
        },
      },
    },
    'scene/rock': {
      schemaEpoch: 2,
      id: 'scene/rock',
      displayName: '岩石',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Sphere', radius: 0.5 },
            material: mat(0.3, 0.26, 0.22, 0.95, 0.0),
          },
          placement: { kind: 'TerrainGrounded', yOffset: 0.5 },
          semantic: { kind: 'SceneElement', role: 'Rock' },
        },
      },
    },
    'scene/ruin_base': {
      schemaEpoch: 2,
      id: 'scene/ruin_base',
      displayName: '遗迹基座',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Box', size: [3.0, 1.0, 2.0] },
            material: mat(0.36, 0.34, 0.3, 0.78, 0.08),
          },
        },
      },
      children: [
        {
          id: 'banner',
          prefab: 'scene/banner',
          transform: { translation: [0.0, 1.1, -0.8], rotation: ID_ROT, scale: ONE },
        },
        {
          id: 'inner',
          prefab: 'scene/ruin_inner',
          transform: { translation: [0.0, 0.7, 0.0], rotation: ID_ROT, scale: ONE },
        },
      ],
    },
    'scene/ruin_inner': {
      schemaEpoch: 2,
      id: 'scene/ruin_inner',
      displayName: '内部遗迹',
      colliderMode: 'auto',
      source: {
        kind: 'Concrete',
        spec: {
          body: {
            kind: 'Primitive',
            mesh: { kind: 'Box', size: [1.8, 0.35, 1.8] },
            material: mat(0.28, 0.3, 0.34, 0.8, 0.05),
          },
        },
      },
      children: [
        {
          id: 'lantern',
          prefab: 'scene/lantern',
          transform: { translation: [0.0, 1.1, 0.0], rotation: ID_ROT, scale: ONE },
        },
      ],
    },
    'scene/ruin_variant': {
      schemaEpoch: 2,
      id: 'scene/ruin_variant',
      displayName: '遗迹变体',
      colliderMode: 'auto',
      source: {
        kind: 'Variant',
        basePrefab: 'scene/ruin_base',
        rootOverrides: { tags: ['variant'] },
      },
      childOverrides: [
        {
          target: 'inner',
          transform: { translation: [0.5, 0.8, 0.0], rotation: ID_ROT, scale: ONE },
          overrides: { tags: ['inherited_override'] },
        },
      ],
      removedChildren: ['banner'],
    },
  },
};
