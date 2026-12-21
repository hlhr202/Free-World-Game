import type { DocumentStore, LevelGroup, LevelInstance, TransformSpec } from '@free-world/shared';
import {
  isGroupAncestor,
  isInstanceLockedInLevel,
  resolvePrefabGroundOffset,
  roundNum,
} from './level-actions';

export function renameLevelInstance(
  store: DocumentStore,
  instanceId: string,
  nextName: string,
): void {
  const trimmed = nextName.trim();
  store.getState().updateDraft(
    'level',
    (draft) => {
      const inst = draft.instances.find((i) => i.id === instanceId);
      if (!inst) return;
      if (trimmed) inst.name = trimmed;
      else delete inst.name;
    },
    `重命名节点 ${trimmed || instanceId}`,
  );
}

export function renameLevelGroup(store: DocumentStore, groupId: string, nextName: string): void {
  const trimmed = nextName.trim();
  if (!trimmed) return;
  store.getState().updateDraft(
    'level',
    (draft) => {
      const grp = draft.groups?.find((g) => g.id === groupId);
      if (grp) grp.name = trimmed;
    },
    `重命名分组 ${trimmed}`,
  );
}

export function toggleInstanceVisible(store: DocumentStore, instanceId: string): void {
  store.getState().updateDraft(
    'level',
    (draft) => {
      const inst = draft.instances.find((i) => i.id === instanceId);
      if (inst) inst.visible = inst.visible === false;
    },
    `切换节点显隐 ${instanceId}`,
  );
}

export function toggleInstanceLocked(store: DocumentStore, instanceId: string): void {
  store.getState().updateDraft(
    'level',
    (draft) => {
      const inst = draft.instances.find((i) => i.id === instanceId);
      if (inst) inst.locked = !inst.locked;
    },
    `切换节点锁定 ${instanceId}`,
  );
}

export function toggleGroupVisible(store: DocumentStore, groupId: string): void {
  store.getState().updateDraft(
    'level',
    (draft) => {
      const grp = draft.groups?.find((g) => g.id === groupId);
      if (grp) grp.visible = grp.visible === false;
    },
    `切换分组显隐 ${groupId}`,
  );
}

export function toggleGroupLocked(store: DocumentStore, groupId: string): void {
  store.getState().updateDraft(
    'level',
    (draft) => {
      const grp = draft.groups?.find((g) => g.id === groupId);
      if (grp) grp.locked = !grp.locked;
    },
    `切换分组锁定 ${groupId}`,
  );
}

export function toggleGroupCollapsed(store: DocumentStore, groupId: string): void {
  store.getState().updateDraft(
    'level',
    (draft) => {
      const grp = draft.groups?.find((g) => g.id === groupId);
      if (grp) grp.collapsed = !grp.collapsed;
    },
    `折叠或展开分组 ${groupId}`,
  );
}

export function moveInstancesToGroup(
  store: DocumentStore,
  instanceIds: readonly string[],
  parentGroupId: string | null,
): void {
  if (instanceIds.length === 0) return;
  const targetSet = new Set(instanceIds);
  store.getState().updateDraft(
    'level',
    (draft) => {
      for (const inst of draft.instances) {
        if (targetSet.has(inst.id)) inst.parentId = parentGroupId;
      }
      if (parentGroupId) {
        const grp = draft.groups?.find((g) => g.id === parentGroupId);
        if (grp) grp.collapsed = false;
      }
    },
    parentGroupId ? `移入分组 ${parentGroupId}` : '移至根层级',
  );
}

export function moveGroupToParent(
  store: DocumentStore,
  groupId: string,
  parentGroupId: string | null,
): boolean {
  if (groupId === parentGroupId) return false;
  const groups = store.getState().getEffectiveState('level').groups ?? [];
  if (isGroupAncestor(groups, groupId, parentGroupId)) return false;
  store.getState().updateDraft(
    'level',
    (draft) => {
      const grp = draft.groups?.find((g) => g.id === groupId);
      if (grp) grp.parentId = parentGroupId;
    },
    `移动分组 ${groupId}`,
  );
  return true;
}

export function duplicateInstances(store: DocumentStore, instanceIds: readonly string[]): string[] {
  if (instanceIds.length === 0) return [];
  const level = store.getState().getEffectiveState('level');
  const used = new Set(level.instances.map((i) => i.id));
  const createdIds: string[] = [];
  const clones: LevelInstance[] = [];

  for (const srcId of instanceIds) {
    const src = level.instances.find((i) => i.id === srcId);
    if (!src) continue;
    const base = src.id.replace(/_\d+$/, '');
    let idx = 1;
    while (used.has(`${base}_${idx}`)) idx += 1;
    const nextId = `${base}_${idx}`;
    used.add(nextId);
    createdIds.push(nextId);
    const [tx, ty, tz] = src.transform.translation;
    clones.push({
      ...structuredClone(src),
      id: nextId,
      name: src.name ? `${src.name} 副本` : `${nextId}`,
      locked: false,
      transform: {
        translation: [roundNum(tx + 0.8, 3), ty, roundNum(tz + 0.8, 3)],
        rotation: { ...src.transform.rotation },
        scale: [...src.transform.scale],
      },
    });
  }

  if (clones.length === 0) return [];
  store.getState().updateDraft(
    'level',
    (draft) => {
      draft.instances.push(...clones);
    },
    `复制 ${clones.length} 个场景节点`,
  );
  return createdIds;
}

export function duplicateGroup(store: DocumentStore, groupId: string): string | null {
  const level = store.getState().getEffectiveState('level');
  const groups = level.groups ?? [];
  const srcGroup = groups.find((g) => g.id === groupId);
  if (!srcGroup) return null;

  const usedGroupIds = new Set(groups.map((g) => g.id));
  let gIdx = 1;
  while (usedGroupIds.has(`group_${gIdx}`)) gIdx += 1;
  const newGroupId = `group_${gIdx}`;

  const usedInstIds = new Set(level.instances.map((i) => i.id));
  const childClones: LevelInstance[] = [];
  for (const inst of level.instances) {
    if (inst.parentId !== groupId) continue;
    const base = inst.id.replace(/_\d+$/, '');
    let idx = 1;
    while (usedInstIds.has(`${base}_${idx}`)) idx += 1;
    const nextId = `${base}_${idx}`;
    usedInstIds.add(nextId);
    childClones.push({
      ...structuredClone(inst),
      id: nextId,
      parentId: newGroupId,
      name: inst.name ? `${inst.name} 副本` : nextId,
      locked: false,
    });
  }

  const clonedGroup: LevelGroup = {
    ...srcGroup,
    id: newGroupId,
    name: `${srcGroup.name} 副本`,
    locked: false,
  };

  store.getState().updateDraft(
    'level',
    (draft) => {
      draft.groups ??= [];
      draft.groups.push(clonedGroup);
      draft.instances.push(...childClones);
    },
    `复制分组 ${srcGroup.name}`,
  );
  return newGroupId;
}

export function deleteInstances(store: DocumentStore, instanceIds: readonly string[]): number {
  if (instanceIds.length === 0) return 0;
  const level = store.getState().getEffectiveState('level');
  const removable = new Set(
    instanceIds.filter((id) => {
      const inst = level.instances.find((item) => item.id === id);
      return inst ? !isInstanceLockedInLevel(inst, level) : false;
    }),
  );
  if (removable.size === 0) return 0;
  store.getState().updateDraft(
    'level',
    (draft) => {
      draft.instances = draft.instances.filter((i) => !removable.has(i.id));
    },
    `删除 ${removable.size} 个场景节点`,
  );
  return removable.size;
}

export function deleteGroupAndReparentOrRemove(
  store: DocumentStore,
  groupId: string,
  removeChildren = false,
): void {
  const level = store.getState().getEffectiveState('level');
  const groups = level.groups ?? [];
  const target = groups.find((g) => g.id === groupId);
  if (!target) return;

  const subGroupIds = new Set<string>([groupId]);
  for (const g of groups) {
    if (isGroupAncestor(groups, groupId, g.id)) subGroupIds.add(g.id);
  }

  store.getState().updateDraft(
    'level',
    (draft) => {
      draft.groups = (draft.groups ?? []).filter((g) => !subGroupIds.has(g.id));
      if (removeChildren) {
        draft.instances = draft.instances.filter(
          (i) => !i.parentId || !subGroupIds.has(i.parentId),
        );
      } else {
        for (const inst of draft.instances) {
          if (inst.parentId && subGroupIds.has(inst.parentId)) {
            inst.parentId = target.parentId ?? null;
          }
        }
      }
    },
    `删除分组 ${target.name}`,
  );
}

export function snapInstancesToGround(
  store: DocumentStore,
  instanceIds: readonly string[],
  sampleHeight: (x: number, z: number) => number,
): number {
  if (instanceIds.length === 0) return 0;
  const state = store.getState();
  const level = state.getEffectiveState('level');
  const prefabs = state.getEffectiveState('prefabs');
  const targetIds = new Set(instanceIds);
  let count = 0;

  state.updateDraft(
    'level',
    (draft) => {
      for (const inst of draft.instances) {
        if (!targetIds.has(inst.id) || isInstanceLockedInLevel(inst, level)) continue;
        const [tx, , tz] = inst.transform.translation;
        const offset = resolvePrefabGroundOffset(inst.prefab, prefabs);
        const nextY = roundNum(sampleHeight(tx, tz) + offset, 3);
        inst.transform.translation = [tx, nextY, tz];
        count += 1;
      }
    },
    `贴合地面 (${instanceIds.length} 项)`,
  );
  return count;
}

export function resetInstancesTransform(
  store: DocumentStore,
  instanceIds: readonly string[],
  sampleHeight?: (x: number, z: number) => number,
): void {
  if (instanceIds.length === 0) return;
  const state = store.getState();
  const level = state.getEffectiveState('level');
  const prefabs = state.getEffectiveState('prefabs');
  const targetIds = new Set(instanceIds);

  state.updateDraft(
    'level',
    (draft) => {
      for (const inst of draft.instances) {
        if (!targetIds.has(inst.id) || isInstanceLockedInLevel(inst, level)) continue;
        const [tx, ty, tz] = inst.transform.translation;
        const offset = resolvePrefabGroundOffset(inst.prefab, prefabs);
        const y = sampleHeight ? roundNum(sampleHeight(tx, tz) + offset, 3) : ty;
        const nextTr: TransformSpec = {
          translation: [tx, y, tz],
          rotation: { x: 0, y: 0, z: 0, w: 1 },
          scale: [1, 1, 1],
        };
        inst.transform = nextTr;
      }
    },
    '重置节点变换',
  );
}
