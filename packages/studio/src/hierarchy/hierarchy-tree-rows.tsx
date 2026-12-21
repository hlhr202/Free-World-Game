import type { DragEvent, MouseEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Cuboid,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  Lock,
  LockOpen,
} from 'lucide-react';
import type { DocumentStore, LevelDocument, LevelGroup, LevelInstance } from '@free-world/shared';
import {
  createLevelGroup,
  isInstanceDirty,
  isInstanceLockedInLevel,
  isInstanceVisibleInLevel,
} from '../state/level-actions';
import {
  deleteGroupAndReparentOrRemove,
  deleteInstances,
  duplicateGroup,
  duplicateInstances,
  moveGroupToParent,
  moveInstancesToGroup,
  resetInstancesTransform,
  toggleGroupCollapsed,
  toggleGroupLocked,
  toggleGroupVisible,
  toggleInstanceLocked,
  toggleInstanceVisible,
} from '../state/level-mutations';
import type { StudioInspectorTab, StudioSelection } from '../state/studio-types';
import { HierarchyRowContextMenu } from './hierarchy-context-menu';

export const INTERNAL_NODE_DRAG_MIME = 'application/x-free-world-hierarchy-node';

export interface RenamingState {
  kind: 'instance' | 'group';
  id: string;
  draft: string;
}

export interface HierarchyTreeCtx {
  store: DocumentStore;
  level: LevelDocument;
  savedLevel: LevelDocument;
  groups: readonly LevelGroup[];
  filteredInstances: readonly LevelInstance[];
  selection: StudioSelection;
  renaming: RenamingState | null;
  setRenaming: (next: RenamingState | null) => void;
  commitRename: () => void;
  dropGroupId: string | null;
  setDropGroupId: (id: string | null) => void;
  hasFilter: boolean;
  onInstanceClick: (e: MouseEvent, inst: LevelInstance) => void;
  onNodeDrop: (e: DragEvent, targetParentId: string | null) => void;
  onSelect: (selection: StudioSelection, targetTab?: StudioInspectorTab) => void;
  onFocusSelection: (override?: StudioSelection) => void;
  onSnapInstancesToGround: (instanceIds: string[]) => void;
  sampleTerrainHeight?: ((x: number, z: number) => number) | undefined;
  onLog?: ((message: string, level?: 'info' | 'success' | 'warning' | 'error') => void) | undefined;
}

export function HierarchyInstanceRow({
  inst,
  depth,
  ctx,
}: {
  inst: LevelInstance;
  depth: number;
  ctx: HierarchyTreeCtx;
}) {
  const { store, level, savedLevel, groups, selection, renaming, setRenaming, commitRename } = ctx;
  const selected = selection?.kind === 'instances' && selection.ids.includes(inst.id);
  const effVis = isInstanceVisibleInLevel(inst, level);
  const effLock = isInstanceLockedInLevel(inst, level);
  const dirty = isInstanceDirty(inst, savedLevel);
  const isRenamingThis = renaming?.kind === 'instance' && renaming.id === inst.id;
  const actionIds = selected && selection?.kind === 'instances' ? selection.ids : [inst.id];

  return (
    <HierarchyRowContextMenu
      kind="instance"
      targetId={inst.id}
      currentParentId={inst.parentId}
      locked={effLock}
      groups={groups}
      onFocus={() => {
        const sel: StudioSelection = { kind: 'instances', ids: [inst.id], primaryId: inst.id };
        ctx.onSelect(sel, 'node');
        ctx.onFocusSelection(sel);
      }}
      onDuplicate={() => {
        const cloned = duplicateInstances(store, actionIds);
        const firstClonedId = cloned[0];
        if (firstClonedId !== undefined) {
          ctx.onSelect({ kind: 'instances', ids: cloned, primaryId: firstClonedId }, 'node');
          ctx.onLog?.(`已复制 ${cloned.length} 个场景节点`, 'success');
        }
      }}
      onStartRename={() =>
        setRenaming({ kind: 'instance', id: inst.id, draft: inst.name ?? inst.id })
      }
      onSnapToGround={() => ctx.onSnapInstancesToGround(actionIds)}
      onMoveToGroup={(gid) => moveInstancesToGroup(store, actionIds, gid)}
      onCreateChildGroup={() => {
        const gid = createLevelGroup(store, inst.parentId ?? null);
        moveInstancesToGroup(store, actionIds, gid);
      }}
      onResetTransform={() => resetInstancesTransform(store, actionIds, ctx.sampleTerrainHeight)}
      onDelete={() => {
        if (deleteInstances(store, actionIds) > 0) ctx.onSelect(null);
      }}
    >
      <div
        role="treeitem"
        tabIndex={0}
        aria-selected={selected}
        draggable={!isRenamingThis}
        onDragStart={(e) => {
          e.dataTransfer.setData(
            INTERNAL_NODE_DRAG_MIME,
            JSON.stringify({ kind: 'instances', ids: actionIds }),
          );
          e.dataTransfer.effectAllowed = 'move';
        }}
        onClick={(e) => ctx.onInstanceClick(e, inst)}
        onDoubleClick={() =>
          ctx.onFocusSelection({ kind: 'instances', ids: [inst.id], primaryId: inst.id })
        }
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
        className={`group flex h-6 cursor-pointer items-center gap-1.5 rounded-md pr-1.5 text-xs transition-colors outline-none select-none ${
          selected
            ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-500/40'
            : 'text-foreground/90 hover:bg-accent/70'
        } ${!effVis ? 'opacity-45' : ''}`}
      >
        <Cuboid className="size-3 shrink-0 text-sky-400/85" />
        {isRenamingThis ? (
          <input
            autoFocus
            value={renaming.draft}
            onChange={(e) => setRenaming({ ...renaming, draft: e.target.value })}
            onBlur={commitRename}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename();
              else if (e.key === 'Escape') setRenaming(null);
            }}
            className="h-5 min-w-0 flex-1 rounded border border-sky-400 bg-neutral-950 px-1.5 text-xs text-foreground outline-none"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate">{inst.name?.trim() || inst.id}</span>
        )}
        {dirty && (
          <span title="存在未保存修改" className="size-1.5 shrink-0 rounded-full bg-amber-400" />
        )}
        <button
          type="button"
          title={inst.visible === false ? '显示节点' : '隐藏节点'}
          onClick={(e) => {
            e.stopPropagation();
            toggleInstanceVisible(store, inst.id);
          }}
          className={`inline-flex size-4.5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-neutral-800 hover:text-foreground ${
            inst.visible === false
              ? 'opacity-100 text-amber-300'
              : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          {inst.visible === false ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
        </button>
        <button
          type="button"
          title={inst.locked ? '解锁节点' : '锁定节点（防止视口误选）'}
          onClick={(e) => {
            e.stopPropagation();
            toggleInstanceLocked(store, inst.id);
          }}
          className={`inline-flex size-4.5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-neutral-800 hover:text-foreground ${
            inst.locked ? 'opacity-100 text-amber-300' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          {inst.locked ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
        </button>
      </div>
    </HierarchyRowContextMenu>
  );
}

export function HierarchyGroupSubtree({
  grp,
  depth,
  ctx,
}: {
  grp: LevelGroup;
  depth: number;
  ctx: HierarchyTreeCtx;
}) {
  const { store, groups, filteredInstances, selection, renaming, setRenaming, commitRename } = ctx;
  const selected = selection?.kind === 'group' && selection.groupId === grp.id;
  const childGroups = groups.filter((g) => g.parentId === grp.id);
  const childInstances = filteredInstances.filter((i) => i.parentId === grp.id);
  const isDropTarget = ctx.dropGroupId === grp.id;
  const isRenamingThis = renaming?.kind === 'group' && renaming.id === grp.id;
  const collapsed = Boolean(grp.collapsed) && !ctx.hasFilter;

  return (
    <div className="flex flex-col">
      <HierarchyRowContextMenu
        kind="group"
        targetId={grp.id}
        currentParentId={grp.parentId}
        locked={Boolean(grp.locked)}
        groups={groups}
        onFocus={() => ctx.onFocusSelection({ kind: 'group', groupId: grp.id })}
        onDuplicate={() => {
          const newId = duplicateGroup(store, grp.id);
          if (newId) ctx.onSelect({ kind: 'group', groupId: newId }, 'node');
        }}
        onStartRename={() => setRenaming({ kind: 'group', id: grp.id, draft: grp.name })}
        onMoveToGroup={(parentId) => moveGroupToParent(store, grp.id, parentId)}
        onCreateChildGroup={() => {
          const cid = createLevelGroup(store, grp.id);
          ctx.onSelect({ kind: 'group', groupId: cid }, 'node');
        }}
        onDelete={() => {
          deleteGroupAndReparentOrRemove(store, grp.id, false);
          ctx.onSelect(null);
        }}
      >
        <div
          role="treeitem"
          tabIndex={0}
          aria-selected={selected}
          draggable={!isRenamingThis}
          onDragStart={(e) => {
            e.dataTransfer.setData(
              INTERNAL_NODE_DRAG_MIME,
              JSON.stringify({ kind: 'group', groupId: grp.id }),
            );
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(INTERNAL_NODE_DRAG_MIME)) return;
            e.preventDefault();
            e.stopPropagation();
            ctx.setDropGroupId(grp.id);
          }}
          onDragLeave={() => {
            if (ctx.dropGroupId === grp.id) ctx.setDropGroupId(null);
          }}
          onDrop={(e) => ctx.onNodeDrop(e, grp.id)}
          onClick={() => ctx.onSelect({ kind: 'group', groupId: grp.id }, 'node')}
          onDoubleClick={() => ctx.onFocusSelection({ kind: 'group', groupId: grp.id })}
          style={{ paddingLeft: `${depth * 14 + 4}px` }}
          className={`group flex h-6 cursor-pointer items-center gap-1 rounded-md pr-1.5 text-xs transition-colors outline-none select-none ${
            isDropTarget
              ? 'bg-emerald-500/20 ring-1 ring-emerald-400'
              : selected
                ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-500/40'
                : 'text-foreground hover:bg-accent/70'
          } ${grp.visible === false ? 'opacity-45' : ''}`}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleGroupCollapsed(store, grp.id);
            }}
            className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground"
          >
            {collapsed ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
          </button>
          {collapsed ? (
            <Folder className="size-3.5 shrink-0 text-amber-300" />
          ) : (
            <FolderOpen className="size-3.5 shrink-0 text-amber-300" />
          )}
          {isRenamingThis ? (
            <input
              autoFocus
              value={renaming.draft}
              onChange={(e) => setRenaming({ ...renaming, draft: e.target.value })}
              onBlur={commitRename}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                else if (e.key === 'Escape') setRenaming(null);
              }}
              className="h-5 min-w-0 flex-1 rounded border border-sky-400 bg-neutral-950 px-1.5 text-xs text-foreground outline-none"
            />
          ) : (
            <span className="min-w-0 flex-1 truncate font-medium">{grp.name}</span>
          )}
          <span className="text-[10px] text-muted-foreground">{childInstances.length}</span>
          <button
            type="button"
            title={grp.visible === false ? '显示分组' : '隐藏分组'}
            onClick={(e) => {
              e.stopPropagation();
              toggleGroupVisible(store, grp.id);
            }}
            className={`inline-flex size-4.5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-neutral-800 hover:text-foreground ${
              grp.visible === false
                ? 'opacity-100 text-amber-300'
                : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            {grp.visible === false ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
          </button>
          <button
            type="button"
            title={grp.locked ? '解锁分组' : '锁定分组'}
            onClick={(e) => {
              e.stopPropagation();
              toggleGroupLocked(store, grp.id);
            }}
            className={`inline-flex size-4.5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-neutral-800 hover:text-foreground ${
              grp.locked ? 'opacity-100 text-amber-300' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            {grp.locked ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
          </button>
        </div>
      </HierarchyRowContextMenu>
      {!collapsed && (
        <div className="flex flex-col">
          {childGroups.map((cg) => (
            <HierarchyGroupSubtree key={cg.id} grp={cg} depth={depth + 1} ctx={ctx} />
          ))}
          {childInstances.map((ci) => (
            <HierarchyInstanceRow key={ci.id} inst={ci} depth={depth + 1} ctx={ctx} />
          ))}
        </div>
      )}
    </div>
  );
}
