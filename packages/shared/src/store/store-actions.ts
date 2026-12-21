import { produceWithPatches } from 'immer';
import { DEFAULT_DOMAIN_DATA } from '../data';
import type { AuthoringDomain } from '../schemas';
import type {
  ActiveTransaction,
  DocumentStoreState,
  DomainDocument,
  PatchEntry,
  PlaySnapshot,
} from './document-store';
import { MAX_UNDO_ENTRIES } from './document-store';
import {
  applyDiffToDraft,
  deepEqual,
  getAtPath,
  hasPath,
  removeOverrideAtPath,
  setAtPath,
} from './patch-utils';

export function commitTxState(
  s: DocumentStoreState,
): { nextState: Partial<DocumentStoreState>; changed: boolean } | null {
  const tx: ActiveTransaction | null = s.activeTransaction;
  if (!tx) return null;
  const nextDomains = { ...s.domains };
  const entries: PatchEntry[] = [];
  const now = Date.now();
  let changed = false;

  for (const domain of Object.keys(tx.baselines) as AuthoringDomain[]) {
    const baseline = tx.baselines[domain];
    const doc = s.domains[domain] as DomainDocument<unknown>;
    if (deepEqual(baseline, doc.draftSource)) {
      if (doc.draftSource !== baseline) {
        (nextDomains as Record<AuthoringDomain, DomainDocument<unknown>>)[domain] = {
          ...doc,
          draftSource: baseline,
          dirty: !deepEqual(doc.savedSource, baseline),
        };
      }
      continue;
    }
    const [, patches, inversePatches] = produceWithPatches(baseline as object, (draft) =>
      applyDiffToDraft(draft, doc.draftSource),
    );
    if (patches.length > 0) {
      changed = true;
      entries.push({ domain, patches, inversePatches, label: tx.label, timestamp: now });
    }
  }

  const playing = s.playSnapshot !== null;
  return {
    changed,
    nextState: {
      domains: nextDomains,
      activeTransaction: null,
      undoStack:
        playing || entries.length === 0
          ? s.undoStack
          : [...s.undoStack, ...entries].slice(-MAX_UNDO_ENTRIES),
      redoStack: playing || entries.length === 0 ? s.redoStack : [],
    },
  };
}

export function cancelTxState(s: DocumentStoreState): Partial<DocumentStoreState> | null {
  const tx = s.activeTransaction;
  if (!tx) return null;
  const nextDomains = { ...s.domains };
  for (const domain of Object.keys(tx.baselines) as AuthoringDomain[]) {
    const baseline = tx.baselines[domain];
    const doc = s.domains[domain] as DomainDocument<unknown>;
    if (doc.draftSource !== baseline) {
      (nextDomains as Record<AuthoringDomain, DomainDocument<unknown>>)[domain] = {
        ...doc,
        draftSource: baseline,
        dirty: !deepEqual(doc.savedSource, baseline),
        revision: doc.revision + 1,
      };
    }
  }
  return { domains: nextDomains, activeTransaction: null };
}

export function promoteSessionState(
  s: DocumentStoreState,
  domain: AuthoringDomain,
  path?: readonly (string | number)[],
): Partial<DocumentStoreState> | null {
  const doc = s.domains[domain] as DomainDocument<unknown>;
  const snap = s.playSnapshot;
  if (!snap && doc.sessionOverride === null) return null;

  const effective = s.getEffectiveState(domain);
  const subPath = path && path.length > 0 ? path : null;
  if (subPath && !hasPath(effective, subPath)) return null;

  const editBase = snap ? snap.drafts[domain] : doc.draftSource;
  const applyTarget = (draft: unknown) => {
    if (subPath) setAtPath(draft, subPath, getAtPath(effective, subPath));
    else applyDiffToDraft(draft, effective);
  };

  const [nextEditRaw, patches, inversePatches] = produceWithPatches(
    editBase as object,
    applyTarget,
  );
  const nextEditDraft = doc.schema.parse(nextEditRaw);
  const nextLiveDraft =
    doc.draftSource === editBase
      ? nextEditDraft
      : doc.schema.parse(produceWithPatches(doc.draftSource as object, applyTarget)[0]);
  const nextOverride = (
    subPath ? removeOverrideAtPath(doc.sessionOverride, subPath, nextLiveDraft) : null
  ) as DomainDocument<unknown>['sessionOverride'];

  if (
    patches.length === 0 &&
    deepEqual(nextLiveDraft, doc.draftSource) &&
    deepEqual(nextOverride, doc.sessionOverride)
  ) {
    return null;
  }

  const nextSnap: PlaySnapshot | null = snap
    ? {
        drafts: { ...snap.drafts, [domain]: nextEditDraft },
        sessionOverrides: {
          ...snap.sessionOverrides,
          [domain]: subPath
            ? removeOverrideAtPath(snap.sessionOverrides[domain], subPath, nextEditDraft)
            : null,
        },
      }
    : null;

  const label = subPath ? `写入正式草稿: ${subPath.join('.')}` : `写入正式草稿: ${domain}`;
  const nextUndo =
    patches.length > 0
      ? [...s.undoStack, { domain, patches, inversePatches, label, timestamp: Date.now() }].slice(
          -MAX_UNDO_ENTRIES,
        )
      : s.undoStack;

  return {
    domains: {
      ...s.domains,
      [domain]: {
        ...doc,
        draftSource: nextLiveDraft,
        sessionOverride: nextOverride,
        dirty: !deepEqual(doc.savedSource, nextLiveDraft),
        revision: doc.revision + 1,
      },
    },
    playSnapshot: nextSnap,
    undoStack: nextUndo,
    redoStack: patches.length > 0 ? [] : s.redoStack,
  };
}

export function resetDefaultState(
  s: DocumentStoreState,
  domain: AuthoringDomain,
): Partial<DocumentStoreState> | null {
  const doc = s.domains[domain] as DomainDocument<unknown>;
  const snap = s.playSnapshot;
  const target = doc.schema.parse(DEFAULT_DOMAIN_DATA[domain]);
  const editBase = snap ? snap.drafts[domain] : doc.draftSource;
  const [nextRaw, patches, inversePatches] = produceWithPatches(editBase as object, (draft) =>
    applyDiffToDraft(draft, target),
  );
  const validated = doc.schema.parse(nextRaw);
  if (
    patches.length === 0 &&
    deepEqual(doc.draftSource, validated) &&
    doc.sessionOverride === null
  ) {
    return null;
  }
  const entry: PatchEntry = {
    domain,
    patches,
    inversePatches,
    label: `恢复默认配置: ${domain}`,
    timestamp: Date.now(),
  };
  return {
    domains: {
      ...s.domains,
      [domain]: {
        ...doc,
        draftSource: validated,
        sessionOverride: null,
        dirty: !deepEqual(doc.savedSource, validated),
        revision: doc.revision + 1,
      },
    },
    playSnapshot: snap
      ? {
          drafts: { ...snap.drafts, [domain]: validated },
          sessionOverrides: { ...snap.sessionOverrides, [domain]: null },
        }
      : null,
    undoStack: patches.length > 0 ? [...s.undoStack, entry].slice(-MAX_UNDO_ENTRIES) : s.undoStack,
    redoStack: patches.length > 0 ? [] : s.redoStack,
  };
}

export function discardDraftsState(
  s: DocumentStoreState,
  targets: readonly AuthoringDomain[],
): Partial<DocumentStoreState> | null {
  const nextDomains = { ...s.domains };
  const entries: PatchEntry[] = [];
  const now = Date.now();
  let snap = s.playSnapshot;
  let changed = false;

  for (const k of targets) {
    const doc = s.domains[k] as DomainDocument<unknown>;
    const editBase = snap ? snap.drafts[k] : doc.draftSource;
    const [nextRaw, patches, inversePatches] = produceWithPatches(editBase as object, (draft) =>
      applyDiffToDraft(draft, doc.savedSource),
    );
    const validated = doc.schema.parse(nextRaw);
    if (
      patches.length === 0 &&
      deepEqual(doc.draftSource, validated) &&
      doc.sessionOverride === null
    ) {
      continue;
    }
    changed = true;
    if (patches.length > 0) {
      entries.push({
        domain: k,
        patches,
        inversePatches,
        label: `放弃未保存修改: ${k}`,
        timestamp: now,
      });
    }
    (nextDomains as Record<AuthoringDomain, DomainDocument<unknown>>)[k] = {
      ...doc,
      draftSource: validated,
      sessionOverride: null,
      dirty: false,
      revision: doc.revision + 1,
    };
    if (snap) {
      snap = {
        drafts: { ...snap.drafts, [k]: validated },
        sessionOverrides: { ...snap.sessionOverrides, [k]: null },
      };
    }
  }
  if (!changed) return null;
  return {
    domains: nextDomains,
    playSnapshot: snap,
    undoStack:
      entries.length > 0 ? [...s.undoStack, ...entries].slice(-MAX_UNDO_ENTRIES) : s.undoStack,
    redoStack: entries.length > 0 ? [] : s.redoStack,
  };
}
