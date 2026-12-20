import { applyPatches, enablePatches, produceWithPatches, type Draft, type Patch } from 'immer';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { z } from 'zod';
import { DEFAULT_DOMAIN_DATA } from '../data';
import {
  AUTHORING_SAVE_KEYS,
  DOMAIN_SCHEMAS,
  type AuthoringDomain,
  type DomainMap,
} from '../schemas';

enablePatches();

export const MAX_UNDO_ENTRIES = 200;
export type { DomainMap };
export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends Record<string, unknown>
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

export interface DomainDocument<T> {
  schema: z.ZodType<T>;
  savedSource: T;
  draftSource: T;
  sessionOverride: DeepPartial<T> | null;
  dirty: boolean;
  revision: number;
}

export interface PatchEntry {
  domain: AuthoringDomain;
  patches: Patch[];
  inversePatches: Patch[];
  label: string;
  timestamp: number;
}

export interface PlaySnapshot {
  drafts: Record<AuthoringDomain, unknown>;
  sessionOverrides: Record<AuthoringDomain, unknown | null>;
}

export type SaveResult =
  | { status: 'saved'; domain: AuthoringDomain }
  | { status: 'exported-fallback'; domain: AuthoringDomain; filename: string; notice: string };

export interface DocumentStoreState {
  domains: { [K in AuthoringDomain]: DomainDocument<DomainMap[K]> };
  undoStack: PatchEntry[];
  redoStack: PatchEntry[];
  playSnapshot: PlaySnapshot | null;
  lastNotice: string | null;
  getEffectiveState: <K extends AuthoringDomain>(domain: K) => DomainMap[K];
  updateDraft: <K extends AuthoringDomain>(
    domain: K,
    recipe: (draft: Draft<DomainMap[K]>) => void,
    label: string,
  ) => void;
  setSessionOverride: <K extends AuthoringDomain>(
    domain: K,
    patch: DeepPartial<DomainMap[K]> | null,
  ) => void;
  clearSessionOverride: (domain: AuthoringDomain) => void;
  undo: () => boolean;
  redo: () => boolean;
  enterPlaySnapshot: () => void;
  exitPlaySnapshot: () => void;
  saveDomain: (domain: AuthoringDomain) => Promise<SaveResult>;
  exportDomainJson: (domain: AuthoringDomain) => { filename: string; json: string };
}

export type DocumentStore = StoreApi<DocumentStoreState>;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function deepMerge<T>(base: T, override: unknown): T {
  if (override === undefined) return base;
  if (!isObj(base) || !isObj(override)) return override as T;
  const out: Record<string, unknown> = { ...base };
  for (const k of Object.keys(override)) {
    if (override[k] !== undefined) out[k] = k in out ? deepMerge(out[k], override[k]) : override[k];
  }
  return out as T;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]))
  );
}

export function createDocumentStore(overrides?: Partial<DomainMap>): DocumentStore {
  const cache = new Map<
    AuthoringDomain,
    { draftRef: unknown; overrideRef: unknown; value: unknown }
  >();
  const keys = Object.keys(DOMAIN_SCHEMAS) as AuthoringDomain[];
  const domains = {} as DocumentStoreState['domains'];
  for (const k of keys) {
    const schema = DOMAIN_SCHEMAS[k] as z.ZodType<unknown>;
    const parsed = schema.parse(overrides?.[k] ?? DEFAULT_DOMAIN_DATA[k]);
    (domains as Record<AuthoringDomain, DomainDocument<unknown>>)[k] = {
      schema,
      savedSource: parsed,
      draftSource: parsed,
      sessionOverride: null,
      dirty: false,
      revision: 0,
    };
  }

  return createStore<DocumentStoreState>((set, get) => {
    const setDoc = (
      domain: AuthoringDomain,
      patch: Partial<DomainDocument<unknown>>,
      extra?: Partial<DocumentStoreState>,
    ) => {
      const s = get();
      set({
        ...extra,
        domains: {
          ...s.domains,
          [domain]: { ...(s.domains[domain] as DomainDocument<unknown>), ...patch },
        },
      });
    };
    const step = (undo: boolean): boolean => {
      const s = get();
      if (s.playSnapshot !== null) return false;
      const entry = (undo ? s.undoStack : s.redoStack).at(-1);
      if (!entry) return false;
      const doc = s.domains[entry.domain] as DomainDocument<unknown>;
      const next = doc.schema.parse(
        applyPatches(doc.draftSource as object, undo ? entry.inversePatches : entry.patches),
      );
      const push = (arr: PatchEntry[]) => [...arr, entry].slice(-MAX_UNDO_ENTRIES);
      setDoc(
        entry.domain,
        { draftSource: next, dirty: !deepEqual(doc.savedSource, next), revision: doc.revision + 1 },
        {
          undoStack: undo ? s.undoStack.slice(0, -1) : push(s.undoStack),
          redoStack: undo ? push(s.redoStack) : s.redoStack.slice(0, -1),
        },
      );
      return true;
    };

    return {
      domains,
      undoStack: [],
      redoStack: [],
      playSnapshot: null,
      lastNotice: null,

      getEffectiveState: <K extends AuthoringDomain>(domain: K): DomainMap[K] => {
        const doc = get().domains[domain];
        const hit = cache.get(domain);
        if (hit && hit.draftRef === doc.draftSource && hit.overrideRef === doc.sessionOverride)
          return hit.value as DomainMap[K];
        const value =
          doc.sessionOverride === null
            ? doc.draftSource
            : doc.schema.parse(deepMerge(doc.draftSource, doc.sessionOverride));
        cache.set(domain, { draftRef: doc.draftSource, overrideRef: doc.sessionOverride, value });
        return value;
      },

      updateDraft: (domain, recipe, label) => {
        const s = get();
        const doc = s.domains[domain] as DomainDocument<DomainMap[typeof domain]>;
        const [nextDraft, patches, inversePatches] = produceWithPatches(doc.draftSource, recipe);
        if (patches.length === 0) return;
        const validated = doc.schema.parse(nextDraft);
        const playing = s.playSnapshot !== null;
        const entry = { domain, patches, inversePatches, label, timestamp: Date.now() };
        setDoc(
          domain,
          {
            draftSource: validated,
            dirty: !deepEqual(doc.savedSource, validated),
            revision: doc.revision + 1,
          },
          {
            undoStack: playing ? s.undoStack : [...s.undoStack, entry].slice(-MAX_UNDO_ENTRIES),
            redoStack: playing ? s.redoStack : [],
          },
        );
      },

      setSessionOverride: (domain, patch) => {
        if (patch === null) return get().clearSessionOverride(domain);
        const doc = get().domains[domain] as DomainDocument<DomainMap[typeof domain]>;
        const nextOverride = (
          doc.sessionOverride ? deepMerge(doc.sessionOverride, patch) : patch
        ) as DeepPartial<DomainMap[typeof domain]>;
        const value = doc.schema.parse(deepMerge(doc.draftSource, nextOverride));
        cache.set(domain, { draftRef: doc.draftSource, overrideRef: nextOverride, value });
        setDoc(domain, { sessionOverride: nextOverride, revision: doc.revision + 1 });
      },

      clearSessionOverride: (domain) => {
        const doc = get().domains[domain];
        if (doc.sessionOverride !== null)
          setDoc(domain, { sessionOverride: null, revision: doc.revision + 1 });
      },

      undo: () => step(true),
      redo: () => step(false),

      enterPlaySnapshot: () => {
        const s = get();
        if (s.playSnapshot !== null) return;
        const pick = (f: 'draftSource' | 'sessionOverride') =>
          Object.fromEntries(keys.map((k) => [k, s.domains[k][f]])) as Record<
            AuthoringDomain,
            unknown
          >;
        set({
          playSnapshot: { drafts: pick('draftSource'), sessionOverrides: pick('sessionOverride') },
        });
      },

      exitPlaySnapshot: () => {
        const s = get();
        const snap = s.playSnapshot;
        if (!snap) return;
        const next = { ...s.domains };
        for (const k of keys) {
          const doc = s.domains[k];
          const d = snap.drafts[k];
          const o = snap.sessionOverrides[k] as DomainDocument<unknown>['sessionOverride'];
          if (doc.draftSource !== d || doc.sessionOverride !== o) {
            (next as Record<AuthoringDomain, DomainDocument<unknown>>)[k] = {
              ...doc,
              draftSource: d,
              sessionOverride: o,
              dirty: !deepEqual(doc.savedSource, d),
              revision: doc.revision + 1,
            };
          }
        }
        set({ domains: next, playSnapshot: null });
      },

      exportDomainJson: (domain) => {
        const doc = get().domains[domain];
        const filename = `${AUTHORING_SAVE_KEYS[domain]}.json`;
        const json = JSON.stringify(doc.schema.parse(doc.draftSource), null, 2);
        if (typeof document !== 'undefined' && typeof URL?.createObjectURL === 'function') {
          const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
          Object.assign(document.createElement('a'), { href: url, download: filename }).click();
          URL.revokeObjectURL(url);
        }
        return { filename, json };
      },

      saveDomain: async (domain) => {
        const doc = get().domains[domain] as DomainDocument<DomainMap[typeof domain]>;
        const validated = doc.schema.parse(doc.draftSource);
        const key = AUTHORING_SAVE_KEYS[domain];
        try {
          const res = await fetch('/__authoring/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ domain: key, data: validated }),
          });
          if (res.ok) {
            setDoc(
              domain,
              {
                savedSource: validated,
                dirty: !deepEqual(validated, get().domains[domain].draftSource),
              },
              { lastNotice: `Saved ${key} to dev workspace.` },
            );
            return { status: 'saved', domain };
          }
        } catch {
          // Non-dev fallback below
        }
        const { filename } = get().exportDomainJson(domain);
        const notice = `Authoring endpoint unavailable; exported ${filename} for manual save.`;
        set({ lastNotice: notice });
        return { status: 'exported-fallback', domain, filename, notice };
      },
    };
  });
}

export const documentStore = createDocumentStore();
