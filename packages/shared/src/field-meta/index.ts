import type { AuthoringDomain } from '../schemas';
import {
  GAMEPLAY_FIELD_META,
  GAMEPLAY_SECTIONS_CN,
  WEAPON_SLOTS_CN,
  WEAPON_SLOT_LABELS_CN,
} from './combat-meta';
import type { DomainSectionMeta, FieldMeta } from './types';
import {
  ENVIRONMENT_FIELD_META,
  ENVIRONMENT_SECTIONS_CN,
  LEVEL_FIELD_META,
  LEVEL_SECTIONS_CN,
  PREFABS_FIELD_META,
  PREFABS_SECTIONS_CN,
  TERRAIN_MATERIAL_FIELD_META,
  TERRAIN_MATERIAL_SECTIONS_CN,
  TERRAIN_RECIPE_FIELD_META,
  TERRAIN_RECIPE_SECTIONS_CN,
  VEGETATION_FIELD_META,
  VEGETATION_SECTIONS_CN,
} from './world-meta';

export * from './types';
export {
  ENVIRONMENT_FIELD_META,
  ENVIRONMENT_SECTIONS_CN,
  GAMEPLAY_FIELD_META,
  GAMEPLAY_SECTIONS_CN,
  LEVEL_FIELD_META,
  LEVEL_SECTIONS_CN,
  PREFABS_FIELD_META,
  PREFABS_SECTIONS_CN,
  TERRAIN_MATERIAL_FIELD_META,
  TERRAIN_MATERIAL_SECTIONS_CN,
  TERRAIN_RECIPE_FIELD_META,
  TERRAIN_RECIPE_SECTIONS_CN,
  VEGETATION_FIELD_META,
  VEGETATION_SECTIONS_CN,
  WEAPON_SLOTS_CN,
  WEAPON_SLOT_LABELS_CN,
};

export const DOMAIN_LABELS_CN: Record<AuthoringDomain, string> = {
  level: '场景层级',
  prefabs: '预制体',
  terrainRecipe: '地形与道路',
  terrainMaterial: '地表材质',
  vegetation: '植被与树木',
  environment: '天空与光照',
  gameplay: '角色与战斗手感',
};

export const DOMAIN_DESCRIPTIONS_CN: Record<AuthoringDomain, string> = {
  level: '场景节点层级、分组文件夹、显隐锁定与空间变换',
  prefabs: '可复用的几何体、功能标记点与外部 glTF 模型预制体模板',
  terrainRecipe: '地形随机种子、山脉走向、热力流水侵蚀与道路平整路径',
  terrainMaterial: '草地、泥土、岩石与潮湿低地的地表贴图平铺与粗糙度',
  vegetation: '风场方向强度、道路留白避让、高密度草海、灌木与森林树木',
  environment: '昼夜时间流逝、太阳月亮角度、大气散射、体积云天气与画面曝光调色',
  gameplay: '角色移动跳跃、翻滚体力、越肩镜头、1~7 号武器连段手感与敌人 AI',
};

export const DOMAIN_SECTIONS_CN: Record<AuthoringDomain, readonly DomainSectionMeta[]> = {
  level: LEVEL_SECTIONS_CN,
  prefabs: PREFABS_SECTIONS_CN,
  terrainRecipe: TERRAIN_RECIPE_SECTIONS_CN,
  terrainMaterial: TERRAIN_MATERIAL_SECTIONS_CN,
  vegetation: VEGETATION_SECTIONS_CN,
  environment: ENVIRONMENT_SECTIONS_CN,
  gameplay: GAMEPLAY_SECTIONS_CN,
};

export const DOMAIN_FIELD_META: Record<AuthoringDomain, Readonly<Record<string, FieldMeta>>> = {
  level: LEVEL_FIELD_META,
  prefabs: PREFABS_FIELD_META,
  terrainRecipe: TERRAIN_RECIPE_FIELD_META,
  terrainMaterial: TERRAIN_MATERIAL_FIELD_META,
  vegetation: VEGETATION_FIELD_META,
  environment: ENVIRONMENT_FIELD_META,
  gameplay: GAMEPLAY_FIELD_META,
};

const TOP_RECORD_CONTAINERS = new Set([
  'prefabs',
  'profiles',
  'recipes',
  'materials',
  'environmentBundles',
  'timeOfDay',
  'sky',
  'clouds',
  'familyArtifacts',
]);

const DOMAIN_RELATIVE_PREFIXES: Record<AuthoringDomain, readonly string[]> = {
  level: ['instances.*'],
  prefabs: ['prefabs.*'],
  terrainRecipe: ['recipes.*', 'profiles.*'],
  terrainMaterial: ['materials.*'],
  vegetation: ['profiles.*'],
  environment: ['timeOfDay.*', 'sky.*', 'clouds.*', 'environmentBundles.*'],
  gameplay: ['profiles.*'],
};

function toSegments(path: string | readonly (string | number)[]): string[] {
  if (typeof path === 'string') {
    const trimmed = path.trim();
    return trimmed.length === 0 ? [] : trimmed.split('.');
  }
  return path.map((seg) => String(seg));
}

function normalizeNumericOnly(segments: readonly string[]): string {
  return segments.map((s) => (s === '*' || /^\d+$/.test(s) ? '*' : s)).join('.');
}

export function resolveWildcardPath(path: string | readonly (string | number)[]): string {
  const rawSegments = toSegments(path);
  const normalizedSegments: string[] = [];

  for (const [index, segment] of rawSegments.entries()) {
    if (segment === '*' || /^\d+$/.test(segment)) {
      normalizedSegments.push('*');
      continue;
    }
    const rootSegment = normalizedSegments[0];
    if (index === 1 && rootSegment !== undefined && TOP_RECORD_CONTAINERS.has(rootSegment)) {
      normalizedSegments.push('*');
      continue;
    }
    if (
      index === 2 &&
      rootSegment === 'weaponAssets' &&
      normalizedSegments[1] === 'animationPacks'
    ) {
      normalizedSegments.push('*');
      continue;
    }
    if (
      index === 3 &&
      rootSegment === 'profiles' &&
      normalizedSegments[1] === '*' &&
      (normalizedSegments[2] === 'weaponArchetypes' || normalizedSegments[2] === 'enemyArchetypes')
    ) {
      normalizedSegments.push('*');
      continue;
    }
    normalizedSegments.push(segment);
  }
  return normalizedSegments.join('.');
}

function matchInRegistry(
  registry: Readonly<Record<string, FieldMeta>>,
  segments: readonly string[],
): FieldMeta | undefined {
  if (segments.length === 0) return undefined;

  const exactKey = segments.join('.');
  if (Object.hasOwn(registry, exactKey)) return registry[exactKey];

  const numericWildcard = normalizeNumericOnly(segments);
  if (Object.hasOwn(registry, numericWildcard)) return registry[numericWildcard];

  const firstSegment = segments[0];
  if (
    segments.length >= 2 &&
    firstSegment !== undefined &&
    TOP_RECORD_CONTAINERS.has(firstSegment)
  ) {
    const partialSegments = [firstSegment, '*', ...segments.slice(2)].map((segment) =>
      segment === '*' || /^\d+$/.test(segment) ? '*' : segment,
    );
    const partialKey = partialSegments.join('.');
    if (Object.hasOwn(registry, partialKey)) return registry[partialKey];
  }

  const fullWildcard = resolveWildcardPath(segments);
  if (Object.hasOwn(registry, fullWildcard)) return registry[fullWildcard];

  if (fullWildcard.endsWith('.*')) {
    const parentKey = fullWildcard.slice(0, -2);
    const parentMeta = registry[parentKey];
    if (
      parentMeta &&
      (parentMeta.widget === 'vec2' ||
        parentMeta.widget === 'vec3' ||
        parentMeta.widget === 'color')
    ) {
      return parentMeta;
    }
  }
  return undefined;
}

export function lookupFieldMeta(
  domain: AuthoringDomain,
  path: string | readonly (string | number)[],
): FieldMeta | undefined {
  const registry = DOMAIN_FIELD_META[domain];
  if (!registry) return undefined;
  const segments = toSegments(path);
  if (segments.length === 0) return undefined;

  const direct = matchInRegistry(registry, segments);
  if (direct) return direct;

  for (const prefix of DOMAIN_RELATIVE_PREFIXES[domain]) {
    const prefixed = [...prefix.split('.'), ...segments];
    const hit = matchInRegistry(registry, prefixed);
    if (hit) return hit;
  }
  return undefined;
}

export function listDomainSections(domain: AuthoringDomain): readonly DomainSectionMeta[] {
  return DOMAIN_SECTIONS_CN[domain];
}
