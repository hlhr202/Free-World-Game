import type { z } from 'zod';
import type { DocumentStoreState } from '../core/document-store';
import type { AuthoringDomain } from '../schemas';
import type { EditorMountContext, EditorTab } from './editor-shell';

export const ALL_DOMAINS: readonly AuthoringDomain[] = [
  'level',
  'environment',
  'terrainRecipe',
  'terrainMaterial',
  'vegetation',
  'gameplay',
  'prefabs',
];

export const TABS: ReadonlyArray<[EditorTab, string]> = [
  ['object', 'Object'],
  ['material', 'Material'],
  ['world', 'World'],
  ['lookdev', 'LookDev'],
  ['session', 'Session'],
  ['diagnostics', 'Diagnostics'],
];

export const AGG_TAB = {
  terrain: 'material',
  vegetation: 'world',
  atmosphere: 'lookdev',
  gameplay: 'session',
} as const;

export const PANEL_KEYS: Record<string, 'tree' | 'insp' | 'con'> = {
  Digit1: 'tree',
  Digit2: 'insp',
  Digit3: 'con',
};

export function collectDiag(host: EditorMountContext, s: DocumentStoreState): string {
  const w = (window as unknown as { __SCENE_STATE__?: Record<string, unknown> }).__SCENE_STATE__;
  const dom = Object.fromEntries(
    ALL_DOMAINS.map((d) => [
      d,
      {
        dirty: s.domains[d].dirty,
        rev: s.domains[d].revision,
        ov: s.domains[d].sessionOverride !== null,
      },
    ]),
  );
  const rt = {
    gameplay: host.gameplaySession?.getWorldState() ?? w?.gameplay ?? null,
    terrain: host.terrainSystem?.getDiagnostics() ?? null,
    grass: host.grassSystem?.getDiagnostics() ?? w?.grass ?? null,
    forest: host.forestSystem?.getDiagnostics() ?? w?.forest ?? null,
  };
  return JSON.stringify({ domains: dom, runtime: rt }, null, 2);
}

export function syncRuntimeDomains(host: EditorMountContext, s: DocumentStoreState): void {
  const env = s.getEffectiveState('environment');
  const bn = env.environmentBundles[env.activeBundle];
  if (bn?.timeOfDayProfile && env.timeOfDay[bn.timeOfDayProfile])
    host.atmosphere?.setTimeOfDayProfile(env.timeOfDay[bn.timeOfDayProfile]!, true);
  if (bn?.skyProfile && env.sky[bn.skyProfile])
    host.atmosphere?.setSkyProfile(env.sky[bn.skyProfile]!);
  host.cloudSystem?.setCatalog(env);
  const tm = s.getEffectiveState('terrainMaterial');
  if (tm.materials[tm.activeMaterial])
    host.terrainSystem?.applyMaterialConfig(tm.materials[tm.activeMaterial]!);
  const veg = s.getEffectiveState('vegetation');
  const vp = veg.profiles[veg.activeProfile];
  if (vp) {
    host.grassSystem?.applyVegetationProfile(vp);
    host.sparseFoliageSystem?.applyVegetationProfile(vp);
  }
}

export const isTyping = (): boolean =>
  ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName ?? '');

export type PathSegment = string | number;

export interface ZodDefLike {
  type?: string;
  innerType?: z.ZodTypeAny;
  shape?: Record<string, z.ZodTypeAny>;
  items?: z.ZodTypeAny[];
  element?: z.ZodTypeAny;
  entries?: Record<string, string | number>;
  values?: unknown[];
  options?: z.ZodTypeAny[];
  discriminator?: string;
  valueType?: z.ZodTypeAny;
}

export const getDef = (s: z.ZodTypeAny): ZodDefLike =>
  (s as unknown as { _zod?: { def?: ZodDefLike }; def?: ZodDefLike })._zod?.def ?? {};

export function unwrapSchema(schema: z.ZodTypeAny) {
  let inner = schema;
  let isNullable = false;
  for (let i = 0; i < 8; i++) {
    const def = getDef(inner);
    if (def.type === 'nullable' && def.innerType) {
      isNullable = true;
      inner = def.innerType;
    } else if (
      def.innerType &&
      ['optional', 'default', 'readonly', 'catch'].includes(def.type ?? '')
    )
      inner = def.innerType;
    else break;
  }
  return { inner, isNullable };
}

export function getAt(obj: unknown, path: readonly PathSegment[]): unknown {
  let curr: unknown = obj;
  for (const seg of path) {
    if (curr === null || typeof curr !== 'object') return undefined;
    curr = (curr as Record<string | number, unknown>)[seg];
  }
  return curr;
}

export function setAtMut(obj: unknown, path: readonly PathSegment[], value: unknown): void {
  if (!path.length || obj === null || typeof obj !== 'object') return;
  let curr = obj as Record<string | number, unknown>;
  for (let i = 0; i < path.length - 1; i++) {
    const next = curr[path[i]!];
    if (next === null || typeof next !== 'object') return;
    curr = next as Record<string | number, unknown>;
  }
  curr[path[path.length - 1]!] = value;
}

function cloneWithSet(obj: unknown, path: readonly PathSegment[], value: unknown): unknown {
  if (!path.length) return value;
  const [head, ...rest] = path;
  if (Array.isArray(obj)) {
    const copy = [...obj];
    copy[head as number] = cloneWithSet(copy[head as number], rest, value);
    return copy;
  }
  const rec = (obj && typeof obj === 'object' ? obj : {}) as Record<string | number, unknown>;
  return { ...rec, [head!]: cloneWithSet(rec[head!], rest, value) };
}

export function buildSessionPatch(
  doc: unknown,
  path: readonly PathSegment[],
  value: unknown,
): Record<string, unknown> {
  const ai = path.findIndex(
    (s, i) => typeof s === 'number' || Array.isArray(getAt(doc, path.slice(0, i))),
  );
  if (ai > 0) {
    const ap = path.slice(0, ai);
    return buildSessionPatch(doc, ap, cloneWithSet(getAt(doc, ap), path.slice(ai), value));
  }
  return path.reduceRight<unknown>((acc, seg) => ({ [String(seg)]: acc }), value) as Record<
    string,
    unknown
  >;
}

export const isColor = (lbl: string, len: number): boolean =>
  (len === 3 || len === 4) && /color|tint|emissive|albedo/i.test(lbl);

export const rgbToHex = (c: readonly number[]): string =>
  `#${[0, 1, 2]
    .map((i) =>
      Math.round(Math.min(1, Math.max(0, c[i] ?? 0)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

export const hexToRgb = (h: string): [number, number, number] =>
  [1, 3, 5].map((i) => Number((Number.parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3))) as [
    number,
    number,
    number,
  ];
