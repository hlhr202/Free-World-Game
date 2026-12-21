export type FieldUnit = 'm' | '°' | 's' | 'm/s' | '%' | '/m²' | 'lux' | '轮';

export type CatalogRefKind =
  | 'prefabs'
  | 'sky'
  | 'timeOfDay'
  | 'clouds'
  | 'environmentBundles'
  | 'terrainRecipes'
  | 'terrainMaterials'
  | 'vegetationProfiles'
  | 'gameplayProfiles'
  | 'enemyArchetypes';

export type FieldWidgetKind =
  | 'number'
  | 'slider'
  | 'vec2'
  | 'vec3'
  | 'quat'
  | 'color'
  | 'switch'
  | 'select'
  | 'catalog'
  | 'text';

export interface FieldOptionMeta {
  value: string;
  label: string;
}

export interface FieldMeta {
  label: string;
  description?: string;
  unit?: FieldUnit;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  catalogRef?: CatalogRefKind;
  section?: string;
  widget?: FieldWidgetKind;
  options?: readonly FieldOptionMeta[];
  hidden?: boolean;
}

export interface DomainSectionMeta {
  id: string;
  title: string;
  description: string;
}

export const WEAPON_ARCHETYPE_IDS = [
  'one_hand_melee',
  'two_hand_melee',
  'dual_melee',
  'unarmed',
  'bow',
  'two_hand_ranged',
  'magic',
] as const;

export type WeaponArchetypeId = (typeof WEAPON_ARCHETYPE_IDS)[number];

export interface WeaponSlotMeta {
  slot: number;
  id: WeaponArchetypeId;
  label: string;
  category: 'melee' | 'ranged' | 'magic';
  description: string;
}

export const BANNED_JARGON_WORDS = [
  '赋能',
  '闭环',
  '心智',
  '底座',
  '抓手',
  '编排',
  '对齐',
  '颗粒度',
  '全链路',
  '范式',
  '生态',
  '态势',
  '沉浸式',
  '护城河',
  '触达',
  '有界',
  '聚合',
  '语义意图',
  '会话覆盖',
  '有效态',
  '水合',
  '落盘',
  '外观开发',
  'LookDev',
  'ToD',
  'Insp',
] as const;

export function findBannedJargonWord(text: string): string | null {
  for (const word of BANNED_JARGON_WORDS) {
    if (text.includes(word)) return word;
  }
  return null;
}

export const num = (
  label: string,
  section: string,
  description: string,
  min?: number,
  max?: number,
  step?: number,
  unit?: FieldUnit,
  widget: 'number' | 'slider' = 'number',
  precision?: number,
): FieldMeta => ({
  label,
  section,
  description,
  ...(min !== undefined ? { min } : {}),
  ...(max !== undefined ? { max } : {}),
  ...(step !== undefined ? { step } : {}),
  ...(unit !== undefined ? { unit } : {}),
  ...(precision !== undefined ? { precision } : {}),
  widget,
});

export const sld = (
  label: string,
  section: string,
  description: string,
  min: number,
  max: number,
  step: number,
  unit?: FieldUnit,
): FieldMeta => num(label, section, description, min, max, step, unit, 'slider');

export const sw = (label: string, section: string, description: string): FieldMeta => ({
  label,
  section,
  description,
  widget: 'switch',
});

export const txt = (label: string, section: string, description: string): FieldMeta => ({
  label,
  section,
  description,
  widget: 'text',
});

export const ref = (
  label: string,
  section: string,
  description: string,
  catalogRef: CatalogRefKind,
): FieldMeta => ({ label, section, description, catalogRef, widget: 'catalog' });

export const vec = (
  label: string,
  section: string,
  description: string,
  widget: 'vec2' | 'vec3' | 'quat',
  step = 0.1,
  unit?: FieldUnit,
  min?: number,
  max?: number,
  precision?: number,
): FieldMeta => ({
  label,
  section,
  description,
  widget,
  step,
  ...(unit !== undefined ? { unit } : {}),
  ...(min !== undefined ? { min } : {}),
  ...(max !== undefined ? { max } : {}),
  ...(precision !== undefined ? { precision } : {}),
});

export const col = (label: string, section: string, description: string): FieldMeta => ({
  label,
  section,
  description,
  widget: 'color',
});

export const sel = (
  label: string,
  section: string,
  description: string,
  options: readonly FieldOptionMeta[],
): FieldMeta => ({ label, section, description, widget: 'select', options });

export const grp = (label: string, section: string, description: string): FieldMeta => ({
  label,
  section,
  description,
});
