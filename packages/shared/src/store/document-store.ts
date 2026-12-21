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
import { deepEqual, deepMerge } from './patch-utils';
import {
  cancelTxState,
  commitTxState,
  discardDraftsState,
  promoteSessionState,
  resetDefaultState,
} from './store-actions';

enablePatches();

export { deepEqual, deepMerge };
export const MAX_UNDO_ENTRIES = 200;
export type { DomainMap };
export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends Record<string, unknown>
    ? { [K in keyof T]?: DeepPartial<T[K]> | undefined }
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
  sessionOverrides: Record<AuthoringDomain, unknown>;
}

export interface ActiveTransaction {
  label: string;
  startedAt: number;
  baselines: Partial<Record<AuthoringDomain, unknown>>;
}

export type SaveResult =
  | { status: 'saved'; domain: AuthoringDomain }
  | { status: 'exported-fallback'; domain: AuthoringDomain; filename: string; notice: string };

export interface DocumentStoreState {
  domains: { [K in AuthoringDomain]: DomainDocument<DomainMap[K]> };
  undoStack: PatchEntry[];
  redoStack: PatchEntry[];
  playSnapshot: PlaySnapshot | null;
  activeTransaction: ActiveTransaction | null;
  lastNotice: string | null;
  getEffectiveState: <K extends AuthoringDomain>(domain: K) => DomainMap[K];
  updateDraft: <K extends AuthoringDomain>(
    domain: K,
    recipe: (draft: Draft<DomainMap[K]>) => void,
    label: string,
  ) => void;
  beginTransaction: (label: string) => void;
  commitTransaction: () => boolean;
  cancelTransaction: () => boolean;
  setSessionOverride: <K extends AuthoringDomain>(
    domain: K,
    patch: DeepPartial<DomainMap[K]> | null,
  ) => void;
  clearSessionOverride: (domain: AuthoringDomain) => void;
  promoteSessionToDraft: (domain: AuthoringDomain, path?: readonly (string | number)[]) => boolean;
  resetDomainToDefault: (domain: AuthoringDomain) => boolean;
  discardDraftChanges: (domain?: AuthoringDomain) => boolean;
  undo: () => boolean;
  redo: () => boolean;
  enterPlaySnapshot: () => void;
  exitPlaySnapshot: () => void;
  saveDomain: (domain: AuthoringDomain) => Promise<SaveResult>;
  exportDomainJson: (domain: AuthoringDomain) => { filename: string; json: string };
}

export type DocumentStore = StoreApi<DocumentStoreState>;

async function postAuthoringSave(domainKey: string, payload: unknown): Promise<boolean> {
  try {
    const response = await fetch('/__authoring/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain: domainKey, data: payload }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function createDocumentStore(overrides?: Partial<DomainMap>): DocumentStore {
  const cache = new Map<
    AuthoringDomain,
    { draftRef: unknown; overrideRef: unknown; value: unknown }
  >();
  const keys = Object.keys(DOMAIN_SCHEMAS) as AuthoringDomain[];
  const domains = {} as DocumentStoreState['domains'];
  for (const k of keys) {
    const schema = DOMAIN_SCHEMAS[k] as z.ZodType;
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
      if (get().activeTransaction !== null) get().commitTransaction();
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
      activeTransaction: null,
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
        const tx = s.activeTransaction;
        if (tx !== null) {
          const baselines = Object.hasOwn(tx.baselines, domain)
            ? tx.baselines
            : { ...tx.baselines, [domain]: doc.draftSource };
          setDoc(
            domain,
            {
              draftSource: validated,
              dirty: !deepEqual(doc.savedSource, validated),
              revision: doc.revision + 1,
            },
            { activeTransaction: { ...tx, baselines } },
          );
          return;
        }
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

      beginTransaction: (label) => {
        if (get().activeTransaction !== null) get().commitTransaction();
        set({
          activeTransaction: { label: label || '批量修改', startedAt: Date.now(), baselines: {} },
        });
      },

      commitTransaction: () => {
        const res = commitTxState(get());
        if (!res) return false;
        set(res.nextState);
        return res.changed;
      },

      cancelTransaction: () => {
        const next = cancelTxState(get());
        if (!next) return false;
        set(next);
        return true;
      },

      setSessionOverride: (domain, patch) => {
        if (patch === null) {
          get().clearSessionOverride(domain);
          return;
        }
        const doc = get().domains[domain] as DomainDocument<DomainMap[typeof domain]>;
        const nextOverride = doc.sessionOverride ? deepMerge(doc.sessionOverride, patch) : patch;
        const value = doc.schema.parse(deepMerge(doc.draftSource, nextOverride));
        cache.set(domain, { draftRef: doc.draftSource, overrideRef: nextOverride, value });
        setDoc(domain, { sessionOverride: nextOverride, revision: doc.revision + 1 });
      },

      clearSessionOverride: (domain) => {
        const doc = get().domains[domain];
        if (doc.sessionOverride !== null)
          setDoc(domain, { sessionOverride: null, revision: doc.revision + 1 });
      },

      promoteSessionToDraft: (domain, path) => {
        if (get().activeTransaction !== null) get().commitTransaction();
        const next = promoteSessionState(get(), domain, path);
        if (!next) return false;
        set(next);
        return true;
      },

      resetDomainToDefault: (domain) => {
        if (get().activeTransaction !== null) get().commitTransaction();
        const next = resetDefaultState(get(), domain);
        if (!next) return false;
        set(next);
        return true;
      },

      discardDraftChanges: (domain) => {
        if (get().activeTransaction !== null) get().commitTransaction();
        const next = discardDraftsState(get(), domain ? [domain] : keys);
        if (!next) return false;
        set(next);
        return true;
      },

      undo: () => step(true),
      redo: () => step(false),

      enterPlaySnapshot: () => {
        if (get().activeTransaction !== null) get().commitTransaction();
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
        if (get().activeTransaction !== null) get().cancelTransaction();
        const s = get();
        const snap = s.playSnapshot;
        if (!snap) return;
        const next = { ...s.domains };
        for (const k of keys) {
          const doc = s.domains[k];
          const d = snap.drafts[k];
          const o = snap.sessionOverrides[k];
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
        if (get().activeTransaction !== null) get().commitTransaction();
        const doc = get().domains[domain] as DomainDocument<DomainMap[typeof domain]>;
        const validated = doc.schema.parse(doc.draftSource);
        const key = AUTHORING_SAVE_KEYS[domain];
        const savedRemotely = await postAuthoringSave(key, validated);
        if (savedRemotely) {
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
        const { filename } = get().exportDomainJson(domain);
        const notice = `Authoring endpoint unavailable; exported ${filename} for manual save.`;
        set({ lastNotice: notice });
        return { status: 'exported-fallback', domain, filename, notice };
      },
    };
  });
}

export const documentStore = createDocumentStore();
