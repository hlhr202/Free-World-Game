import type { LevelDocument } from '../schemas/level';

const IDENTITY_ROT = { x: 0.0, y: 0.0, z: 0.0, w: 1.0 };
const UNIT_SCALE: [number, number, number] = [1.0, 1.0, 1.0];

export const DEFAULT_LEVEL_DOCUMENT: LevelDocument = {
  schemaEpoch: 2,
  instances: [
    {
      id: 'pillar_northeast',
      prefab: 'scene/pillar',
      transform: { translation: [4.5, 2.5, 4.5], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'pillar_northwest',
      prefab: 'scene/pillar',
      transform: { translation: [-4.5, 2.5, 4.5], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'pillar_southeast',
      prefab: 'scene/pillar',
      transform: { translation: [4.5, 2.5, -4.5], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'pillar_southwest',
      prefab: 'scene/pillar',
      transform: { translation: [-4.5, 2.5, -4.5], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'broken_wall_east',
      prefab: 'scene/broken_wall',
      transform: { translation: [7.0, 1.5, -2.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'broken_wall_west',
      prefab: 'scene/broken_wall',
      transform: { translation: [-7.0, 1.0, 2.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'rock_northeast',
      prefab: 'scene/rock',
      transform: { translation: [7.5, 0.4, 6.5], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'rock_southwest',
      prefab: 'scene/rock',
      transform: { translation: [-7.0, 0.25, -5.5], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'rock_north',
      prefab: 'scene/rock',
      transform: { translation: [3.5, 0.2, 8.5], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'objective_beacon_visual',
      prefab: 'scene/beacon',
      transform: { translation: [0.0, 1.25, 0.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'reflection_wet_dielectric_plane',
      prefab: 'scene/reflection_wet_dielectric_plane',
      transform: { translation: [0.0, 0.0, -9.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'reflection_polished_metal_sphere',
      prefab: 'scene/reflection_polished_metal_sphere',
      transform: { translation: [-2.0, 0.0, -9.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'reflection_varnished_dielectric_cube',
      prefab: 'scene/reflection_varnished_dielectric_cube',
      transform: { translation: [0.0, 0.0, -9.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'reflection_rough_control_cylinder',
      prefab: 'scene/reflection_rough_control_cylinder',
      transform: { translation: [2.0, 0.0, -9.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'encounter_trigger',
      prefab: 'gameplay/encounter_trigger',
      transform: { translation: [0.0, 0.0, -4.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'objective_beacon',
      prefab: 'gameplay/objective_beacon',
      transform: { translation: [0.0, 1.25, 0.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'player_spawn',
      prefab: 'gameplay/player_spawn',
      transform: { translation: [0.0, 0.0, -14.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
    },
    {
      id: 'enemy_spawn',
      prefab: 'gameplay/enemy_spawn',
      transform: { translation: [2.5, 0.0, 0.0], rotation: IDENTITY_ROT, scale: UNIT_SCALE },
      enemyArchetype: 'placeholder_grunt',
    },
  ],
  skyProfile: 'default',
  worldTerrain: {
    terrainProfile: 'default',
    recipe: 'showcase/cdlod',
    materialProfile: 'default',
    vegetationProfile: 'default',
    renderer: { kind: 'UnifiedCdlod', contractVersion: 1 },
  },
  environmentBundleProfile: 'default',
  timeOfDayProfile: 'day',
  cloudOverride: { kind: 'Profile', profile: 'fair' },
  cloudProfile: 'fair',
  gameplayProfile: 'default',
};
