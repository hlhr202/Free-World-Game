import {
  ArrowDownToLine,
  Box,
  Compass,
  Folder,
  Layers,
  Mountain,
  Swords,
  Trash2,
} from 'lucide-react';
import type { DocumentStore, LevelGroup, LevelInstance } from '@free-world/shared';
import {
  Badge,
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  studioToast,
} from '@free-world/ui';
import { SwitchRow } from './inspector-utils';
import type { StudioInspectorTab, StudioSelection } from './types';

export const ROOT_GROUP_VALUE = '__root__';

export function EmptyNodePrompt({
  onTabChange,
}: {
  onTabChange: (tab: StudioInspectorTab) => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-4 py-10 text-center">
      <div className="flex size-10 items-center justify-center rounded-full border border-border bg-neutral-900/80 text-muted-foreground">
        <Box className="size-4.5" />
      </div>
      <p className="max-w-64 text-xs leading-relaxed text-muted-foreground">
        在左侧层级或中央场景中选择一个节点，或切换到上方「地形环境」「战斗手感」页签调整全局参数
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
        <Button size="xs" variant="secondary" onClick={() => onTabChange('terrain')}>
          <Mountain className="size-3.5" />
          前往地形环境
        </Button>
        <Button size="xs" variant="secondary" onClick={() => onTabChange('combat')}>
          <Swords className="size-3.5" />
          前往战斗手感
        </Button>
      </div>
    </div>
  );
}

export function GroupInspectorPanel({
  store,
  group,
  groups,
  levelDirty,
  onSelect,
}: {
  store: DocumentStore;
  group: LevelGroup;
  groups: readonly LevelGroup[];
  levelDirty: boolean;
  onSelect: (selection: StudioSelection) => void;
}) {
  const updateGroup = (mutator: (g: LevelGroup) => void, label: string) => {
    store.getState().updateDraft(
      'level',
      (draft) => {
        const target = draft.groups?.find((g) => g.id === group.id);
        if (target) mutator(target);
      },
      label,
    );
  };

  const allowedParents = groups.filter((g) => g.id !== group.id);

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Folder className="size-3.5 text-amber-300" />
          <span className="text-xs font-semibold text-foreground">分组属性</span>
        </div>
        <Badge variant={levelDirty ? 'warning' : 'success'}>
          {levelDirty ? '未保存' : '已保存'}
        </Badge>
      </div>

      <div className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-neutral-900/45 p-2.5">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">分组名称</span>
          <Input
            value={group.name}
            aria-label="分组名称"
            onChange={(e) => updateGroup((g) => void (g.name = e.target.value), '重命名分组')}
          />
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">上级分组</span>
          <Select
            value={group.parentId ?? ROOT_GROUP_VALUE}
            onValueChange={(val) => {
              if (val === null) return;
              updateGroup(
                (g) => void (g.parentId = val === ROOT_GROUP_VALUE ? null : val),
                '移动上级分组',
              );
            }}
          >
            <SelectTrigger aria-label="上级分组">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ROOT_GROUP_VALUE}>无（顶层分组）</SelectItem>
              {allowedParents.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <SwitchRow
          label="显示"
          description="隐藏后该分组下的节点在视口中不可见"
          checked={group.visible ?? true}
          onCheckedChange={(checked) =>
            updateGroup((g) => void (g.visible = checked), '切换分组显示状态')
          }
        />
        <SwitchRow
          label="防误选锁定"
          description="开启后防止在 3D 视口中误点或拖动该组节点"
          checked={group.locked ?? false}
          onCheckedChange={(checked) =>
            updateGroup((g) => void (g.locked = checked), '切换分组锁定状态')
          }
        />
      </div>

      <Button
        size="sm"
        variant="destructive"
        onClick={() => {
          store.getState().updateDraft(
            'level',
            (draft) => {
              const fallbackParent = group.parentId ?? null;
              if (draft.groups) {
                for (const g of draft.groups) {
                  if (g.parentId === group.id) g.parentId = fallbackParent;
                }
                draft.groups = draft.groups.filter((g) => g.id !== group.id);
              }
              for (const inst of draft.instances) {
                if (inst.parentId === group.id) inst.parentId = fallbackParent;
              }
            },
            `删除分组 ${group.name}`,
          );
          onSelect(null);
          studioToast.success(`已删除分组「${group.name}」，组内节点已上移`);
        }}
      >
        <Trash2 className="size-3.5" />
        删除分组
      </Button>
    </div>
  );
}

export function BatchInstancesPanel({
  store,
  selectedIds,
  selectedInstances,
  groups,
  levelDirty,
  onSnapToGround,
  onFocusSelection,
}: {
  store: DocumentStore;
  selectedIds: string[];
  selectedInstances: readonly LevelInstance[];
  groups: readonly LevelGroup[];
  levelDirty: boolean;
  onSnapToGround: (ids: string[]) => void;
  onFocusSelection?: (() => void) | undefined;
}) {
  const allVisible = selectedInstances.every((inst) => inst.visible ?? true);
  const allLocked =
    selectedInstances.length > 0 && selectedInstances.every((inst) => Boolean(inst.locked));
  const firstInstance = selectedInstances[0];
  const sharedParent =
    firstInstance !== undefined &&
    selectedInstances.every((inst) => (inst.parentId ?? null) === (firstInstance.parentId ?? null))
      ? (firstInstance.parentId ?? ROOT_GROUP_VALUE)
      : '';

  const batchUpdate = (mutator: (inst: LevelInstance) => void, label: string) => {
    store.getState().updateDraft(
      'level',
      (draft) => {
        for (const inst of draft.instances) {
          if (selectedIds.includes(inst.id)) mutator(inst);
        }
      },
      label,
    );
  };

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Layers className="size-3.5 text-sky-400" />
          <span className="text-xs font-semibold text-foreground">
            已选中 {selectedInstances.length} 个节点
          </span>
        </div>
        <Badge variant={levelDirty ? 'warning' : 'success'}>
          {levelDirty ? '未保存' : '已保存'}
        </Badge>
      </div>

      <div className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-neutral-900/45 p-2.5">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">所属分组</span>
          <Select
            value={sharedParent}
            onValueChange={(val) => {
              if (!val) return;
              batchUpdate(
                (inst) => void (inst.parentId = val === ROOT_GROUP_VALUE ? null : val),
                '批量修改节点分组',
              );
            }}
          >
            <SelectTrigger aria-label="批量所属分组">
              <SelectValue placeholder="多个不同分组（点击统一归组）" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ROOT_GROUP_VALUE}>无（顶层节点）</SelectItem>
              {groups.map((g) => (
                <SelectItem key={g.id} value={g.id}>
                  {g.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <SwitchRow
          label="批量显示"
          checked={allVisible}
          onCheckedChange={(checked) =>
            batchUpdate((inst) => void (inst.visible = checked), '批量切换节点显示')
          }
        />
        <SwitchRow
          label="批量锁定"
          checked={allLocked}
          onCheckedChange={(checked) =>
            batchUpdate((inst) => void (inst.locked = checked), '批量切换节点锁定')
          }
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Button size="sm" variant="secondary" onClick={() => onSnapToGround(selectedIds)}>
          <ArrowDownToLine className="size-3.5" />
          全部贴合地面
        </Button>
        <Button size="sm" variant="outline" onClick={() => onFocusSelection?.()}>
          <Compass className="size-3.5" />
          聚焦选中项
        </Button>
      </div>
    </div>
  );
}
