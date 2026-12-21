export const isObj = (v: unknown): v is Record<string, unknown> =>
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

export function clonePlain<T>(val: T): T {
  if (Array.isArray(val)) return val.map((item) => clonePlain(item)) as unknown as T;
  if (isObj(val)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(val)) out[k] = clonePlain(val[k]);
    return out as T;
  }
  return val;
}

/**
 * Mutates an Immer draft in-place so its structure equals `target`, generating
 * minimal surgical Immer patches across arrays and nested plain objects.
 */
export function applyDiffToDraft(draft: unknown, target: unknown): void {
  if (Object.is(draft, target) || deepEqual(draft, target)) return;

  if (Array.isArray(draft) && Array.isArray(target)) {
    const minLen = Math.min(draft.length, target.length);
    for (let i = 0; i < minLen; i += 1) {
      const dv = draft[i];
      const tv = target[i];
      if (deepEqual(dv, tv)) continue;
      if ((isObj(dv) && isObj(tv)) || (Array.isArray(dv) && Array.isArray(tv))) {
        applyDiffToDraft(dv, tv);
      } else {
        draft[i] = clonePlain(tv);
      }
    }
    if (target.length > draft.length) {
      for (let i = draft.length; i < target.length; i += 1) {
        draft.push(clonePlain(target[i]));
      }
    } else if (target.length < draft.length) {
      draft.splice(target.length, draft.length - target.length);
    }
    return;
  }

  if (isObj(draft) && isObj(target)) {
    for (const k of Object.keys(draft)) {
      if (!Object.hasOwn(target, k)) delete draft[k];
    }
    for (const k of Object.keys(target)) {
      const tv = target[k];
      if (!Object.hasOwn(draft, k)) {
        draft[k] = clonePlain(tv);
        continue;
      }
      const dv = draft[k];
      if (deepEqual(dv, tv)) continue;
      if ((isObj(dv) && isObj(tv)) || (Array.isArray(dv) && Array.isArray(tv))) {
        applyDiffToDraft(dv, tv);
      } else {
        draft[k] = clonePlain(tv);
      }
    }
  }
}

export function hasPath(root: unknown, path: readonly (string | number)[]): boolean {
  let cur: unknown = root;
  for (const seg of path) {
    if (Array.isArray(cur)) {
      const idx = typeof seg === 'number' ? seg : Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return false;
      cur = cur[idx];
    } else if (isObj(cur)) {
      const key = String(seg);
      if (!Object.hasOwn(cur, key)) return false;
      cur = cur[key];
    } else {
      return false;
    }
  }
  return true;
}

export function getAtPath(root: unknown, path: readonly (string | number)[]): unknown {
  let cur: unknown = root;
  for (const seg of path) {
    if (Array.isArray(cur)) {
      cur = cur[typeof seg === 'number' ? seg : Number(seg)];
    } else if (isObj(cur)) {
      cur = cur[String(seg)];
    } else {
      return undefined;
    }
  }
  return cur;
}

export function setAtPath(
  draft: unknown,
  path: readonly (string | number)[],
  value: unknown,
): void {
  if (path.length === 0) {
    applyDiffToDraft(draft, value);
    return;
  }
  let cur: unknown = draft;
  for (let i = 0; i < path.length - 1; i += 1) {
    const seg = path[i]!;
    if (Array.isArray(cur)) {
      cur = cur[typeof seg === 'number' ? seg : Number(seg)];
    } else if (isObj(cur)) {
      const key = String(seg);
      if (!Object.hasOwn(cur, key) || cur[key] === null || cur[key] === undefined) {
        cur[key] = typeof path[i + 1] === 'number' ? [] : {};
      }
      cur = cur[key];
    } else {
      return;
    }
  }
  const last = path[path.length - 1]!;
  if (Array.isArray(cur)) {
    const idx = typeof last === 'number' ? last : Number(last);
    if (!Number.isInteger(idx) || idx < 0) return;
    if ((isObj(cur[idx]) && isObj(value)) || (Array.isArray(cur[idx]) && Array.isArray(value))) {
      applyDiffToDraft(cur[idx], value);
    } else if (!deepEqual(cur[idx], value)) {
      cur[idx] = clonePlain(value);
    }
  } else if (isObj(cur)) {
    const key = String(last);
    if (!Object.hasOwn(cur, key)) {
      cur[key] = clonePlain(value);
    } else if (
      (isObj(cur[key]) && isObj(value)) ||
      (Array.isArray(cur[key]) && Array.isArray(value))
    ) {
      applyDiffToDraft(cur[key], value);
    } else if (!deepEqual(cur[key], value)) {
      cur[key] = clonePlain(value);
    }
  }
}

export function removeOverrideAtPath(
  override: unknown,
  path: readonly (string | number)[],
  nextDraftRoot?: unknown,
  fullPath: readonly (string | number)[] = path,
): unknown {
  if (override === null || override === undefined || path.length === 0) return null;
  if (Array.isArray(override)) {
    if (nextDraftRoot !== undefined) {
      const prefix = fullPath.slice(0, fullPath.length - path.length);
      if (deepEqual(override, getAtPath(nextDraftRoot, prefix))) return null;
    }
    return override;
  }
  if (!isObj(override)) return override;
  const [head, ...rest] = path;
  const key = String(head);
  if (!Object.hasOwn(override, key)) return override;

  const out: Record<string, unknown> = {};
  for (const k of Object.keys(override)) {
    if (k !== key) out[k] = override[k];
  }
  if (rest.length > 0) {
    const child = removeOverrideAtPath(override[key], rest, nextDraftRoot, fullPath);
    if (child !== null && child !== undefined) out[key] = child;
  }
  return Object.keys(out).length === 0 ? null : out;
}
