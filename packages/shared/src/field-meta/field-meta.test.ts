import { describe, expect, it } from 'vite-plus/test';
import {
  BANNED_JARGON_WORDS,
  DOMAIN_DESCRIPTIONS_CN,
  DOMAIN_FIELD_META,
  DOMAIN_LABELS_CN,
  DOMAIN_SECTIONS_CN,
  WEAPON_ARCHETYPE_IDS,
  WEAPON_SLOTS_CN,
  WEAPON_SLOT_LABELS_CN,
  findBannedJargonWord,
  listDomainSections,
  lookupFieldMeta,
  resolveWildcardPath,
} from './index';
import type { AuthoringDomain } from '../schemas';

const ALL_DOMAINS: readonly AuthoringDomain[] = [
  'level',
  'prefabs',
  'terrainRecipe',
  'terrainMaterial',
  'vegetation',
  'environment',
  'gameplay',
];

describe('field-meta plain-Chinese terminology & anti-jargon guardrail', () => {
  it('contains zero banned AI/jargon words in any exported label, description, section, or option', () => {
    const violations: string[] = [];

    const checkText = (context: string, text: string | undefined) => {
      if (!text) return;
      for (const word of BANNED_JARGON_WORDS) {
        if (text.includes(word)) {
          violations.push(`${context} contains banned word "${word}": "${text}"`);
        }
      }
      expect(findBannedJargonWord(text)).toBeNull();
    };

    for (const domain of ALL_DOMAINS) {
      checkText(`DOMAIN_LABELS_CN.${domain}`, DOMAIN_LABELS_CN[domain]);
      checkText(`DOMAIN_DESCRIPTIONS_CN.${domain}`, DOMAIN_DESCRIPTIONS_CN[domain]);

      for (const section of DOMAIN_SECTIONS_CN[domain]) {
        checkText(`${domain}.section[${section.id}].title`, section.title);
        checkText(`${domain}.section[${section.id}].description`, section.description);
      }

      for (const [pathKey, meta] of Object.entries(DOMAIN_FIELD_META[domain])) {
        checkText(`${domain}.${pathKey}.label`, meta.label);
        checkText(`${domain}.${pathKey}.description`, meta.description);
        checkText(`${domain}.${pathKey}.section`, meta.section);
        if (meta.options) {
          for (const opt of meta.options) {
            checkText(`${domain}.${pathKey}.option[${opt.value}]`, opt.label);
          }
        }
      }
    }

    for (const slot of WEAPON_SLOTS_CN) {
      checkText(`WEAPON_SLOTS_CN[${slot.id}].label`, slot.label);
      checkText(`WEAPON_SLOTS_CN[${slot.id}].description`, slot.description);
    }
    for (const [k, label] of Object.entries(WEAPON_SLOT_LABELS_CN)) {
      checkText(`WEAPON_SLOT_LABELS_CN.${k}`, label);
    }

    expect(violations).toEqual([]);
  });

  it('covers all 7 domains and all 7 weapon slots with direct Chinese names', () => {
    for (const domain of ALL_DOMAINS) {
      expect(DOMAIN_LABELS_CN[domain].length).toBeGreaterThan(0);
      expect(listDomainSections(domain).length).toBeGreaterThanOrEqual(3);
      expect(Object.keys(DOMAIN_FIELD_META[domain]).length).toBeGreaterThan(10);
    }

    expect(WEAPON_SLOTS_CN).toHaveLength(7);
    for (const id of WEAPON_ARCHETYPE_IDS) {
      expect(WEAPON_SLOT_LABELS_CN[id]).toBeTruthy();
      expect(
        lookupFieldMeta('gameplay', ['profiles', 'default', 'weaponArchetypes', id])?.label,
      ).toBe(WEAPON_SLOT_LABELS_CN[id]);
    }
  });
});

describe('resolveWildcardPath & lookupFieldMeta', () => {
  it('normalizes numeric indices and dynamic record keys (including slash keys) to wildcards', () => {
    expect(resolveWildcardPath(['instances', 3, 'transform', 'translation'])).toBe(
      'instances.*.transform.translation',
    );
    expect(resolveWildcardPath('instances.12.transform.rotation')).toBe(
      'instances.*.transform.rotation',
    );
    expect(
      resolveWildcardPath([
        'recipes',
        'showcase/cdlod',
        'operators',
        2,
        'config',
        'chains',
        0,
        'widthM',
      ]),
    ).toBe('recipes.*.operators.*.config.chains.*.widthM');
    expect(resolveWildcardPath(['prefabs', 'scene/pillar', 'colliderMode'])).toBe(
      'prefabs.*.colliderMode',
    );
    expect(
      resolveWildcardPath([
        'profiles',
        'default',
        'weaponArchetypes',
        'two_hand_melee',
        'module',
        'combo',
        'segmentThrust',
        1,
      ]),
    ).toBe('profiles.*.weaponArchetypes.*.module.combo.segmentThrust.*');
  });

  it('resolves units, ranges, steps, and catalogRefs across world & combat domains', () => {
    const posMeta = lookupFieldMeta('level', ['instances', 0, 'transform', 'translation']);
    expect(posMeta?.label).toBe('位置');
    expect(posMeta?.unit).toBe('m');
    expect(posMeta?.widget).toBe('vec3');

    const rotMeta = lookupFieldMeta('level', ['instances', 0, 'transform', 'rotation']);
    expect(rotMeta?.label).toBe('旋转');
    expect(rotMeta?.unit).toBe('°');
    expect(rotMeta?.widget).toBe('quat');

    const prefabRef = lookupFieldMeta('level', ['instances', 4, 'prefab']);
    expect(prefabRef?.catalogRef).toBe('prefabs');

    const enemyRef = lookupFieldMeta('level', ['instances', 17, 'enemyArchetype']);
    expect(enemyRef?.catalogRef).toBe('enemyArchetypes');

    const erosionIter = lookupFieldMeta('terrainRecipe', [
      'recipes',
      'showcase/cdlod',
      'operators',
      4,
      'config',
      'iterations',
    ]);
    expect(erosionIter?.unit).toBe('轮');
    expect(erosionIter?.step).toBe(1);

    const grassDensity = lookupFieldMeta('vegetation', [
      'profiles',
      'default',
      'dense',
      'layers',
      0,
      'value',
      'densityPerSquareMeter',
    ]);
    expect(grassDensity?.unit).toBe('/m²');

    const sunLux = lookupFieldMeta('environment', ['timeOfDay', 'day', 'baseIlluminanceLux']);
    expect(sunLux?.unit).toBe('lux');

    const runSpeed = lookupFieldMeta('gameplay', ['profiles', 'default', 'locomotion', 'speed']);
    expect(runSpeed?.label).toBe('奔跑速度');
    expect(runSpeed?.unit).toBe('m/s');
    expect(runSpeed?.min).toBe(0.5);

    // Also supports profile-relative convenience lookup
    expect(lookupFieldMeta('gameplay', ['locomotion', 'speed'])).toEqual(runSpeed);
    expect(
      lookupFieldMeta('gameplay', ['enemyArchetypes', 'placeholder_grunt', 'ai', 'aggroRange'])
        ?.unit,
    ).toBe('m');
  });
});
