export const isPlainRecord = (candidate: unknown): candidate is Record<string, unknown> =>
  typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate);

export const isUnknownArray = (candidate: unknown): candidate is unknown[] =>
  Array.isArray(candidate);

export function deepMerge<T>(base: T, override: unknown): T {
  if (override === undefined) return base;
  if (!isPlainRecord(base) || !isPlainRecord(override)) return override as T;
  const merged: Record<string, unknown> = { ...base };
  for (const key of Object.keys(override)) {
    if (override[key] !== undefined) {
      merged[key] = key in merged ? deepMerge(merged[key], override[key]) : override[key];
    }
  }
  return merged as T;
}

export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (isUnknownArray(left)) {
    return (
      isUnknownArray(right) &&
      left.length === right.length &&
      left.every((entry, index) => deepEqual(entry, right[index]))
    );
  }
  if (!isPlainRecord(left) || !isPlainRecord(right)) return false;
  const leftKeys = Object.keys(left);
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every((key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]))
  );
}

export function clonePlainValue(source: unknown): unknown {
  if (isUnknownArray(source)) {
    return source.map((element) => clonePlainValue(element));
  }
  if (isPlainRecord(source)) {
    const clonedRecord: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      clonedRecord[key] = clonePlainValue(source[key]);
    }
    return clonedRecord;
  }
  return source;
}

export function applyDiffToDraft(draft: unknown, target: unknown): void {
  if (Object.is(draft, target) || deepEqual(draft, target)) return;

  if (isUnknownArray(draft) && isUnknownArray(target)) {
    const minLength = Math.min(draft.length, target.length);
    for (let index = 0; index < minLength; index += 1) {
      const draftElement = draft[index];
      const targetElement = target[index];
      if (deepEqual(draftElement, targetElement)) continue;
      if (
        (isPlainRecord(draftElement) && isPlainRecord(targetElement)) ||
        (isUnknownArray(draftElement) && isUnknownArray(targetElement))
      ) {
        applyDiffToDraft(draftElement, targetElement);
      } else {
        draft[index] = clonePlainValue(targetElement);
      }
    }
    if (target.length > draft.length) {
      for (let index = draft.length; index < target.length; index += 1) {
        draft.push(clonePlainValue(target[index]));
      }
    } else if (target.length < draft.length) {
      draft.splice(target.length, draft.length - target.length);
    }
    return;
  }

  if (isPlainRecord(draft) && isPlainRecord(target)) {
    for (const key of Object.keys(draft)) {
      if (!Object.hasOwn(target, key)) delete draft[key];
    }
    for (const key of Object.keys(target)) {
      const targetField = target[key];
      if (!Object.hasOwn(draft, key)) {
        draft[key] = clonePlainValue(targetField);
        continue;
      }
      const draftField = draft[key];
      if (deepEqual(draftField, targetField)) continue;
      if (
        (isPlainRecord(draftField) && isPlainRecord(targetField)) ||
        (isUnknownArray(draftField) && isUnknownArray(targetField))
      ) {
        applyDiffToDraft(draftField, targetField);
      } else {
        draft[key] = clonePlainValue(targetField);
      }
    }
  }
}

export function hasPath(root: unknown, pathSegments: readonly (string | number)[]): boolean {
  let cursor: unknown = root;
  for (const segment of pathSegments) {
    if (isUnknownArray(cursor)) {
      const index = typeof segment === 'number' ? segment : Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= cursor.length) return false;
      cursor = cursor[index];
    } else if (isPlainRecord(cursor)) {
      const key = String(segment);
      if (!Object.hasOwn(cursor, key)) return false;
      cursor = cursor[key];
    } else {
      return false;
    }
  }
  return true;
}

export function getAtPath(root: unknown, pathSegments: readonly (string | number)[]): unknown {
  let cursor: unknown = root;
  for (const segment of pathSegments) {
    if (isUnknownArray(cursor)) {
      cursor = cursor[typeof segment === 'number' ? segment : Number(segment)];
    } else if (isPlainRecord(cursor)) {
      cursor = cursor[String(segment)];
    } else {
      return undefined;
    }
  }
  return cursor;
}

export function setAtPath(
  draft: unknown,
  pathSegments: readonly (string | number)[],
  nextValue: unknown,
): void {
  const leafSegment = pathSegments.at(-1);
  if (leafSegment === undefined) {
    applyDiffToDraft(draft, nextValue);
    return;
  }
  let cursor: unknown = draft;
  for (let index = 0; index < pathSegments.length - 1; index += 1) {
    const segment = pathSegments[index];
    if (segment === undefined) return;
    if (isUnknownArray(cursor)) {
      cursor = cursor[typeof segment === 'number' ? segment : Number(segment)];
    } else if (isPlainRecord(cursor)) {
      const key = String(segment);
      if (!Object.hasOwn(cursor, key) || cursor[key] === null || cursor[key] === undefined) {
        cursor[key] = typeof pathSegments[index + 1] === 'number' ? [] : {};
      }
      cursor = cursor[key];
    } else {
      return;
    }
  }
  if (isUnknownArray(cursor)) {
    const index = typeof leafSegment === 'number' ? leafSegment : Number(leafSegment);
    if (!Number.isInteger(index) || index < 0) return;
    if (
      (isPlainRecord(cursor[index]) && isPlainRecord(nextValue)) ||
      (isUnknownArray(cursor[index]) && isUnknownArray(nextValue))
    ) {
      applyDiffToDraft(cursor[index], nextValue);
    } else if (!deepEqual(cursor[index], nextValue)) {
      cursor[index] = clonePlainValue(nextValue);
    }
  } else if (isPlainRecord(cursor)) {
    const key = String(leafSegment);
    if (!Object.hasOwn(cursor, key)) {
      cursor[key] = clonePlainValue(nextValue);
    } else if (
      (isPlainRecord(cursor[key]) && isPlainRecord(nextValue)) ||
      (isUnknownArray(cursor[key]) && isUnknownArray(nextValue))
    ) {
      applyDiffToDraft(cursor[key], nextValue);
    } else if (!deepEqual(cursor[key], nextValue)) {
      cursor[key] = clonePlainValue(nextValue);
    }
  }
}

export function removeOverrideAtPath(
  override: unknown,
  pathSegments: readonly (string | number)[],
  nextDraftRoot?: unknown,
  fullPath: readonly (string | number)[] = pathSegments,
): unknown {
  if (override === null || override === undefined || pathSegments.length === 0) return null;
  if (isUnknownArray(override)) {
    if (nextDraftRoot !== undefined) {
      const prefix = fullPath.slice(0, fullPath.length - pathSegments.length);
      if (deepEqual(override, getAtPath(nextDraftRoot, prefix))) return null;
    }
    return override;
  }
  if (!isPlainRecord(override)) return override;
  const [head, ...rest] = pathSegments;
  const key = String(head);
  if (!Object.hasOwn(override, key)) return override;

  const trimmedRecord: Record<string, unknown> = {};
  for (const existingKey of Object.keys(override)) {
    if (existingKey !== key) trimmedRecord[existingKey] = override[existingKey];
  }
  if (rest.length > 0) {
    const child = removeOverrideAtPath(override[key], rest, nextDraftRoot, fullPath);
    if (child !== null && child !== undefined) trimmedRecord[key] = child;
  }
  return Object.keys(trimmedRecord).length === 0 ? null : trimmedRecord;
}
