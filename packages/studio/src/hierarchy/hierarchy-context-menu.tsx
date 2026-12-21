import type { ReactNode } from 'react';
import {
  ArrowDownToLine,
  Copy,
  Focus,
  FolderInput,
  FolderPlus,
  Pencil,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { LevelGroup } from '@free-world/shared';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@free-world/ui';
import { isGroupAncestor } from '../state/level-actions';

export interface HierarchyRowContextMenuProps {
  children: ReactNode;
  kind: 'instance' | 'group';
  targetId: string;
  currentParentId: string | null | undefined;
  locked: boolean;
  groups: readonly LevelGroup[];
  onFocus: () => void;
  onDuplicate: () => void;
  onStartRename: () => void;
  onSnapToGround?: () => void;
  onMoveToGroup: (parentGroupId: string | null) => void;
  onCreateChildGroup: () => void;
  onResetTransform?: () => void;
  onDelete: () => void;
}

export function HierarchyRowContextMenu({
  children,
  kind,
  targetId,
  currentParentId,
  locked,
  groups,
  onFocus,
  onDuplicate,
  onStartRename,
  onSnapToGround,
  onMoveToGroup,
  onCreateChildGroup,
  onResetTransform,
  onDelete,
}: HierarchyRowContextMenuProps) {
  const validGroups = groups.filter((g) => {
    if (kind === 'group') {
      if (g.id === targetId) return false;
      if (isGroupAncestor(groups, targetId, g.id)) return false;
    }
    return true;
  });

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onClick={onFocus}>
          <Focus className="size-3.5 text-sky-400" />
          聚焦视角
          <ContextMenuShortcut>F</ContextMenuShortcut>
        </ContextMenuItem>

        <ContextMenuItem onClick={onDuplicate}>
          <Copy className="size-3.5" />
          原位复制
          <ContextMenuShortcut>Ctrl+D</ContextMenuShortcut>
        </ContextMenuItem>

        <ContextMenuItem onClick={onStartRename}>
          <Pencil className="size-3.5" />
          重命名
          <ContextMenuShortcut>F2</ContextMenuShortcut>
        </ContextMenuItem>

        {kind === 'instance' && onSnapToGround && (
          <ContextMenuItem disabled={locked} onClick={onSnapToGround}>
            <ArrowDownToLine className="size-3.5 text-emerald-400" />
            贴合地面
          </ContextMenuItem>
        )}

        <ContextMenuSeparator />

        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <FolderInput className="size-3.5" />
            移入分组...
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-44">
            <ContextMenuItem disabled={!currentParentId} onClick={() => onMoveToGroup(null)}>
              移至根层级
            </ContextMenuItem>
            {validGroups.length > 0 && <ContextMenuSeparator />}
            {validGroups.map((g) => (
              <ContextMenuItem
                key={g.id}
                disabled={currentParentId === g.id}
                onClick={() => onMoveToGroup(g.id)}
              >
                {g.name}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>

        <ContextMenuItem onClick={onCreateChildGroup}>
          <FolderPlus className="size-3.5 text-amber-300" />
          新建子分组
        </ContextMenuItem>

        {kind === 'instance' && onResetTransform && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem disabled={locked} onClick={onResetTransform}>
              <RotateCcw className="size-3.5" />
              重置变换
            </ContextMenuItem>
          </>
        )}

        <ContextMenuSeparator />

        <ContextMenuItem variant="destructive" disabled={locked} onClick={onDelete}>
          <Trash2 className="size-3.5" />
          删除
          <ContextMenuShortcut>Delete</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
