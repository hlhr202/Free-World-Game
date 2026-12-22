import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type MouseEvent,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  CloudSun,
  FolderPlus,
  Mountain,
  Search,
  Swords,
  Waves,
  Waypoints,
  X,
} from 'lucide-react';
import type { DocumentStore, LevelInstance } from '@free-world/shared';
import {
  Badge,
  Button,
  Input,
  ScrollArea,
  Separator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@free-world/ui';
import {
  createLevelGroup,
  getActiveTerrainRecipeEntry,
  getInstanceLabel,
} from '../state/level-actions';
import {
  moveGroupToParent,
  moveInstancesToGroup,
  renameLevelGroup,
  renameLevelInstance,
} from '../state/level-mutations';
import type { StudioInspectorTab, StudioSelection } from '../state/studio-types';
import {
  HierarchyGroupSubtree,
  HierarchyInstanceRow,
  INTERNAL_NODE_DRAG_MIME,
  type HierarchyTreeCtx,
  type RenamingState,
} from './hierarchy-tree-rows';

export interface HierarchyPanelProps {
  store: DocumentStore;
  selection: StudioSelection;
  onSelect: (selection: StudioSelection, targetTab?: StudioInspectorTab) => void;
  onFocusSelection: (override?: StudioSelection) => void;
  onSnapInstancesToGround: (instanceIds: string[]) => void;
  sampleTerrainHeight?: ((x: number, z: number) => number) | undefined;
  onLog?: ((message: string, level?: 'info' | 'success' | 'warning' | 'error') => void) | undefined;
}

export function HierarchyPanel({
  store,
  selection,
  onSelect,
  onFocusSelection,
  onSnapInstancesToGround,
  sampleTerrainHeight,
  onLog,
}: HierarchyPanelProps) {
  const s = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [filterText, setFilterText] = useState('');
  const [renaming, setRenaming] = useState<RenamingState | null>(null);
  const [dropGroupId, setDropGroupId] = useState<string | null>(null);
  const [pathsExpanded, setPathsExpanded] = useState(false);
  const [waterExpanded, setWaterExpanded] = useState(true);

  const level = s.getEffectiveState('level');
  const savedLevel = s.domains.level.savedSource;
  const prefabs = s.getEffectiveState('prefabs');
  const groups = level.groups ?? [];
  const { recipe } = getActiveTerrainRecipeEntry(store);
  const constraints = recipe?.constraints ?? [];
  const waterBodies = recipe?.waterBodies ?? [];

  const q = filterText.trim().toLowerCase();
  const filteredInstances = useMemo(() => {
    if (!q) return level.instances;
    return level.instances.filter((inst) => {
      const label = getInstanceLabel(inst, prefabs).toLowerCase();
      return (
        label.includes(q) ||
        inst.id.toLowerCase().includes(q) ||
        inst.prefab.toLowerCase().includes(q)
      );
    });
  }, [level.instances, prefabs, q]);

  const orderedVisibleIds = useMemo(() => filteredInstances.map((i) => i.id), [filteredInstances]);

  useEffect(() => {
    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.code !== 'F2' || renaming) return;
      if (!rootRef.current?.contains(document.activeElement)) return;
      if (selection?.kind === 'instances' && selection.primaryId) {
        const inst = level.instances.find((i) => i.id === selection.primaryId);
        if (inst) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setRenaming({ kind: 'instance', id: inst.id, draft: inst.name ?? inst.id });
        }
      } else if (selection?.kind === 'group') {
        const grp = groups.find((g) => g.id === selection.groupId);
        if (grp) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setRenaming({ kind: 'group', id: grp.id, draft: grp.name });
        }
      }
    };
    window.addEventListener('keydown', onKeyDownCapture, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDownCapture, { capture: true });
  }, [groups, level.instances, renaming, selection]);

  const commitRename = () => {
    if (!renaming) return;
    if (renaming.kind === 'instance') renameLevelInstance(store, renaming.id, renaming.draft);
    else renameLevelGroup(store, renaming.id, renaming.draft);
    setRenaming(null);
  };

  const onInstanceClick = (e: MouseEvent, inst: LevelInstance) => {
    if (e.shiftKey && selection?.kind === 'instances') {
      const anchorIdx = orderedVisibleIds.indexOf(selection.primaryId);
      const targetIdx = orderedVisibleIds.indexOf(inst.id);
      if (anchorIdx !== -1 && targetIdx !== -1) {
        const [lo, hi] = anchorIdx < targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
        onSelect(
          { kind: 'instances', ids: orderedVisibleIds.slice(lo, hi + 1), primaryId: inst.id },
          'node',
        );
        return;
      }
    }
    if ((e.metaKey || e.ctrlKey) && selection?.kind === 'instances') {
      const exists = selection.ids.includes(inst.id);
      const nextIds = exists
        ? selection.ids.filter((id) => id !== inst.id)
        : [...selection.ids, inst.id];
      const lastId = nextIds.at(-1);
      onSelect(
        lastId !== undefined ? { kind: 'instances', ids: nextIds, primaryId: lastId } : null,
        'node',
      );
      return;
    }
    onSelect({ kind: 'instances', ids: [inst.id], primaryId: inst.id }, 'node');
  };

  const onNodeDrop = (e: DragEvent, targetParentId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDropGroupId(null);
    const raw = e.dataTransfer.getData(INTERNAL_NODE_DRAG_MIME);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as
        | { kind: 'instances'; ids: string[] }
        | { kind: 'group'; groupId: string };
      if (parsed.kind === 'instances') moveInstancesToGroup(store, parsed.ids, targetParentId);
      else if (parsed.kind === 'group') moveGroupToParent(store, parsed.groupId, targetParentId);
    } catch {
      onLog?.('忽略无效的层级拖拽数据', 'warning');
    }
  };

  const treeCtx: HierarchyTreeCtx = {
    store,
    level,
    savedLevel,
    groups,
    filteredInstances,
    selection,
    renaming,
    setRenaming,
    commitRename,
    dropGroupId,
    setDropGroupId,
    hasFilter: Boolean(q),
    onInstanceClick,
    onNodeDrop,
    onSelect,
    onFocusSelection,
    onSnapInstancesToGround,
    sampleTerrainHeight,
    onLog,
  };

  const terrainDirty =
    s.domains.terrainRecipe.dirty || s.domains.terrainMaterial.dirty || s.domains.vegetation.dirty;
  const skyDirty = s.domains.environment.dirty;
  const combatDirty = s.domains.gameplay.dirty || s.domains.gameplay.sessionOverride !== null;

  const validGroupIdSet = new Set(groups.map((g) => g.id));
  const rootGroups = groups.filter((g) => !g.parentId || !validGroupIdSet.has(g.parentId));
  const rootInstances = filteredInstances.filter(
    (i) => !i.parentId || !validGroupIdSet.has(i.parentId),
  );

  return (
    <div ref={rootRef} className="flex h-full w-full flex-col overflow-hidden text-xs">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border px-2.5">
        <div className="flex items-center gap-1.5">
          <span className="font-semibold text-foreground">层级</span>
          <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
            {level.instances.length}
          </Badge>
          {s.domains.level.dirty && (
            <span title="场景层级有未保存修改" className="size-2 rounded-full bg-amber-400" />
          )}
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                const gid = createLevelGroup(store, null);
                onSelect({ kind: 'group', groupId: gid }, 'node');
              }}
              className="h-6 px-1.5"
            >
              <FolderPlus className="size-3.5" />
              新建分组
            </Button>
          </TooltipTrigger>
          <TooltipContent>在场景层级中新建空文件夹分组</TooltipContent>
        </Tooltip>
      </div>

      <div className="relative shrink-0 border-b border-border p-1.5">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder="筛选场景节点或预制体..."
          className="h-6 pr-6 pl-7 text-xs"
        />
        {filterText && (
          <button
            type="button"
            onClick={() => setFilterText('')}
            className="absolute top-1/2 right-3 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-0.5 p-1.5">
          <div className="px-1.5 py-0.5 text-[10.5px] font-semibold text-muted-foreground">
            世界与全局系统
          </div>
          {[
            {
              section: 'terrain' as const,
              tab: 'terrain' as const,
              label: '地形与道路',
              icon: <Mountain className="size-3.5 text-emerald-400" />,
              dirty: terrainDirty,
            },
            {
              section: 'water' as const,
              tab: 'terrain' as const,
              label: '水文与海洋湖河',
              icon: <Waves className="size-3.5 text-cyan-400" />,
              dirty: s.domains.terrainRecipe.dirty,
            },
            {
              section: 'sky' as const,
              tab: 'terrain' as const,
              label: '天空与光照',
              icon: <CloudSun className="size-3.5 text-amber-300" />,
              dirty: skyDirty,
            },
            {
              section: 'combat' as const,
              tab: 'combat' as const,
              label: '角色与战斗手感',
              icon: <Swords className="size-3.5 text-rose-400" />,
              dirty: combatDirty,
            },
          ].map((item) => {
            const active = selection?.kind === 'world' && selection.section === item.section;
            return (
              <button
                key={item.section}
                type="button"
                onClick={() => onSelect({ kind: 'world', section: item.section }, item.tab)}
                className={`flex h-6 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs transition-colors ${
                  active
                    ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-500/40'
                    : 'text-foreground/90 hover:bg-accent/70'
                }`}
              >
                {item.icon}
                <span className="flex-1 truncate">{item.label}</span>
                {item.dirty && <span className="size-1.5 rounded-full bg-amber-400" />}
              </button>
            );
          })}

          {waterBodies.length > 0 && (
            <div className="mt-0.5 flex flex-col">
              <button
                type="button"
                onClick={() => setWaterExpanded((v) => !v)}
                className="flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              >
                {waterExpanded ? (
                  <ChevronDown className="size-3" />
                ) : (
                  <ChevronRight className="size-3" />
                )}
                <Waves className="size-3 text-cyan-400" />
                <span className="flex-1 text-left">内陆水体 ({waterBodies.length})</span>
              </button>
              {waterExpanded &&
                waterBodies.map((body) => {
                  const sel = selection?.kind === 'waterBody' && selection.waterBodyId === body.id;
                  const kindLabel =
                    body.kind === 'Lake' ? '湖泊' : body.kind === 'River' ? '河流' : '沙洲';
                  const ptCount = body.kind === 'River' ? body.nodes.length : body.pointsXzM.length;
                  return (
                    <button
                      key={body.id}
                      type="button"
                      onClick={() =>
                        onSelect(
                          {
                            kind: 'waterBody',
                            waterBodyId: body.id,
                            pointIndex: 0,
                            handlePart: 'center',
                          },
                          'node',
                        )
                      }
                      onDoubleClick={() =>
                        onFocusSelection({ kind: 'waterBody', waterBodyId: body.id })
                      }
                      className={`flex h-6 cursor-pointer items-center gap-1.5 rounded-md pr-2 pl-6 text-left text-xs ${
                        sel
                          ? 'bg-cyan-500/20 text-cyan-100 ring-1 ring-cyan-500/40'
                          : 'text-foreground/85 hover:bg-accent/70'
                      }`}
                    >
                      <span className={`truncate ${body.enabled ? '' : 'line-through opacity-60'}`}>
                        {kindLabel} · {body.name}
                      </span>
                      <span className="ml-auto text-[10px] text-muted-foreground">
                        {ptCount} 点
                      </span>
                    </button>
                  );
                })}
            </div>
          )}

          {constraints.length > 0 && (
            <div className="mt-0.5 flex flex-col">
              <button
                type="button"
                onClick={() => setPathsExpanded((v) => !v)}
                className="flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              >
                {pathsExpanded ? (
                  <ChevronDown className="size-3" />
                ) : (
                  <ChevronRight className="size-3" />
                )}
                <Waypoints className="size-3 text-amber-400" />
                <span className="flex-1 text-left">地形路径与平整 ({constraints.length})</span>
              </button>
              {pathsExpanded &&
                constraints.map((c, idx) => {
                  const sel = selection?.kind === 'constraint' && selection.constraintIndex === idx;
                  const kindLabel =
                    c.kind === 'Road' ? '道路' : c.kind === 'Flatten' ? '平整区' : '平台';
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() =>
                        onSelect(
                          {
                            kind: 'constraint',
                            constraintIndex: idx,
                            pointIndex: 0,
                            handlePart: 'center',
                          },
                          'node',
                        )
                      }
                      onDoubleClick={() =>
                        onFocusSelection({ kind: 'constraint', constraintIndex: idx })
                      }
                      className={`flex h-6 cursor-pointer items-center gap-1.5 rounded-md pr-2 pl-6 text-left text-xs ${
                        sel
                          ? 'bg-amber-500/20 text-amber-100 ring-1 ring-amber-500/40'
                          : 'text-foreground/85 hover:bg-accent/70'
                      }`}
                    >
                      <span className="truncate">
                        {kindLabel} · {c.id}
                      </span>
                      <span className="ml-auto text-[10px] text-muted-foreground">
                        {c.nodes.length} 点
                      </span>
                    </button>
                  );
                })}
            </div>
          )}

          <Separator className="my-1.5" />

          <div
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(INTERNAL_NODE_DRAG_MIME)) return;
              e.preventDefault();
              setDropGroupId('__root__');
            }}
            onDragLeave={() => {
              if (dropGroupId === '__root__') setDropGroupId(null);
            }}
            onDrop={(e) => onNodeDrop(e, null)}
            className={`flex items-center justify-between rounded px-1.5 py-0.5 text-[10.5px] font-semibold text-muted-foreground ${
              dropGroupId === '__root__' ? 'bg-emerald-500/20 text-emerald-200' : ''
            }`}
          >
            <span>场景节点 ({filteredInstances.length})</span>
            {dropGroupId === '__root__' && <span>松开移至根层级</span>}
          </div>

          {rootGroups.map((g) => (
            <HierarchyGroupSubtree key={g.id} grp={g} depth={0} ctx={treeCtx} />
          ))}
          {rootInstances.map((inst) => (
            <HierarchyInstanceRow key={inst.id} inst={inst} depth={0} ctx={treeCtx} />
          ))}

          {filteredInstances.length === 0 && (
            <div className="py-6 text-center text-[11px] text-muted-foreground">
              {q ? '未找到匹配的场景节点' : '场景中暂无节点，可从菜单「创建」或底部「资源」拖入'}
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
