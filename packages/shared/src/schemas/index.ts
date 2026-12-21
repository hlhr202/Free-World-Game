import type { z } from 'zod';
import { EnvironmentCatalogSchema, type EnvironmentCatalog } from './environment';
import { GameplayCatalogSchema, type GameplayCatalog } from './gameplay';
import { LevelDocumentSchema, type LevelDocument } from './level';
import { PrefabsCatalogSchema, type PrefabsCatalog } from './prefab';
import {
  TerrainMaterialCatalogSchema,
  TerrainRecipeCatalogSchema,
  type TerrainMaterialCatalog,
  type TerrainRecipeCatalog,
} from './terrain';
import { VegetationCatalogSchema, type VegetationCatalog } from './vegetation';

export * from './environment';
export * from './terrain';
export * from './vegetation';
export * from './gameplay';
export * from './prefab';
export * from './level';

export interface DomainMap {
  level: LevelDocument;
  environment: EnvironmentCatalog;
  terrainRecipe: TerrainRecipeCatalog;
  terrainMaterial: TerrainMaterialCatalog;
  vegetation: VegetationCatalog;
  gameplay: GameplayCatalog;
  prefabs: PrefabsCatalog;
}

export type AuthoringDomain = keyof DomainMap;

export const DOMAIN_SCHEMAS: { [K in AuthoringDomain]: z.ZodType<DomainMap[K]> } = {
  level: LevelDocumentSchema,
  environment: EnvironmentCatalogSchema,
  terrainRecipe: TerrainRecipeCatalogSchema,
  terrainMaterial: TerrainMaterialCatalogSchema,
  vegetation: VegetationCatalogSchema,
  gameplay: GameplayCatalogSchema,
  prefabs: PrefabsCatalogSchema,
};

export const AUTHORING_SAVE_KEYS: Record<AuthoringDomain, string> = {
  level: 'level',
  environment: 'environment',
  terrainRecipe: 'terrain_recipe',
  terrainMaterial: 'terrain_material',
  vegetation: 'vegetation',
  gameplay: 'gameplay',
  prefabs: 'prefabs',
};
