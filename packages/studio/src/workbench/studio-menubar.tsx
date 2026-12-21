import { Search } from 'lucide-react';
import { DOMAIN_LABELS_CN, type AuthoringDomain } from '@free-world/shared';
import {
  Kbd,
  Menubar,
  MenubarCheckboxItem,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from '@free-world/ui';
import { ALL_AUTHORING_DOMAINS } from '../state/level-actions';
import type { StudioLayoutPreset, ViewportHelperVisibility } from '../state/studio-types';

export interface StudioMenubarProps {
  mode: 'edit' | 'play';
  dirtyCount: number;
  canUndo: boolean;
  canRedo: boolean;
  hasSelection: boolean;
  hasSessionOverrides: boolean;
  helpers: ViewportHelperVisibility;
  combatGizmosOn: boolean;
  perfOverlayOn: boolean;
  physicsGizmosOn: boolean;
  onSaveAll: () => void;
  onExportDomain: (domain?: AuthoringDomain) => void;
  onRequestDiscard: () => void;
  onRequestResetDefault: () => void;
  onRequestClose: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onSelectAllInstances: () => void;
  onClearSessionOverrides: () => void;
  onCreateEmptyGroup: () => void;
  onCreatePrefab: (prefabId: string) => void;
  onCreateRoadConstraint: () => void;
  onCreateFlattenConstraint: () => void;
  onHelpersChange: (patch: Partial<ViewportHelperVisibility>) => void;
  onToggleCombatGizmos: () => void;
  onTogglePerfOverlay: () => void;
  onTogglePhysicsGizmos: () => void;
  onResetEditorCamera: () => void;
  onApplyLayoutPreset: (preset: StudioLayoutPreset | 'reset') => void;
  onOpenShortcutsDialog: () => void;
  onOpenCommandDialog: () => void;
}

const PRIMITIVE_CREATES: ReadonlyArray<[string, string]> = [
  ['editor/cube', '立方体'],
  ['editor/cylinder', '圆柱体'],
  ['editor/sphere', '球体'],
  ['editor/plane', '平面'],
];

const SCENE_CREATES: ReadonlyArray<[string, string]> = [
  ['scene/pillar', '石柱'],
  ['scene/broken_wall', '残破墙体'],
  ['scene/rock', '岩石'],
  ['scene/beacon', '发光信标'],
  ['scene/ruin_base', '遗迹基座'],
];

const GAMEPLAY_CREATES: ReadonlyArray<[string, string]> = [
  ['gameplay/player_spawn', '玩家出生点'],
  ['gameplay/enemy_spawn', '骷髅刷怪点'],
  ['gameplay/encounter_trigger', '遭遇触发器'],
  ['gameplay/objective_beacon', '目标信标'],
];

export function StudioMenubar(props: StudioMenubarProps) {
  const inPlay = props.mode === 'play';

  return (
    <header
      data-testid="studio-menubar"
      className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/95 px-2 text-xs select-none"
    >
      <div className="flex items-center gap-1.5">
        <span className="rounded bg-neutral-800/90 px-1.5 py-0.5 text-[11px] font-semibold tracking-wide text-foreground">
          自由世界工作台
        </span>

        <Menubar className="h-7 border-0 bg-transparent px-0">
          <MenubarMenu>
            <MenubarTrigger>文件</MenubarTrigger>
            <MenubarContent className="w-56">
              <MenubarItem onClick={props.onSaveAll}>
                保存全部{props.dirtyCount > 0 ? ` (${props.dirtyCount})` : ''}
                <MenubarShortcut>Ctrl+S</MenubarShortcut>
              </MenubarItem>

              <MenubarSub>
                <MenubarSubTrigger>导出当前配置 JSON</MenubarSubTrigger>
                <MenubarSubContent className="w-44">
                  <MenubarItem onClick={() => props.onExportDomain()}>导出当前活动配置</MenubarItem>
                  <MenubarSeparator />
                  {ALL_AUTHORING_DOMAINS.map((domain) => (
                    <MenubarItem key={domain} onClick={() => props.onExportDomain(domain)}>
                      {DOMAIN_LABELS_CN[domain]}
                    </MenubarItem>
                  ))}
                </MenubarSubContent>
              </MenubarSub>

              <MenubarSeparator />
              <MenubarItem disabled={props.dirtyCount === 0} onClick={props.onRequestDiscard}>
                放弃未保存修改...
              </MenubarItem>
              <MenubarItem onClick={props.onRequestResetDefault}>恢复默认配置...</MenubarItem>
              <MenubarSeparator />
              <MenubarItem onClick={props.onRequestClose}>
                关闭编辑器
                <MenubarShortcut>F3</MenubarShortcut>
              </MenubarItem>
            </MenubarContent>
          </MenubarMenu>

          <MenubarMenu>
            <MenubarTrigger>编辑</MenubarTrigger>
            <MenubarContent className="w-56">
              <MenubarItem disabled={inPlay || !props.canUndo} onClick={props.onUndo}>
                撤销
                <MenubarShortcut>Ctrl+Z</MenubarShortcut>
              </MenubarItem>
              <MenubarItem disabled={inPlay || !props.canRedo} onClick={props.onRedo}>
                重做
                <MenubarShortcut>Ctrl+Shift+Z</MenubarShortcut>
              </MenubarItem>
              <MenubarSeparator />
              <MenubarItem disabled={!props.hasSelection} onClick={props.onDuplicateSelected}>
                复制选中节点
                <MenubarShortcut>Ctrl+D</MenubarShortcut>
              </MenubarItem>
              <MenubarItem
                variant="destructive"
                disabled={!props.hasSelection}
                onClick={props.onDeleteSelected}
              >
                删除选中节点
                <MenubarShortcut>Delete</MenubarShortcut>
              </MenubarItem>
              <MenubarItem onClick={props.onSelectAllInstances}>
                全选场景节点
                <MenubarShortcut>Ctrl+A</MenubarShortcut>
              </MenubarItem>
              <MenubarSeparator />
              <MenubarItem
                disabled={!props.hasSessionOverrides}
                onClick={props.onClearSessionOverrides}
              >
                清空试玩临时修改
              </MenubarItem>
            </MenubarContent>
          </MenubarMenu>

          <MenubarMenu>
            <MenubarTrigger>创建</MenubarTrigger>
            <MenubarContent className="w-52">
              <MenubarItem onClick={props.onCreateEmptyGroup}>新建空分组</MenubarItem>
              <MenubarSeparator />
              <MenubarSub>
                <MenubarSubTrigger>基础几何体</MenubarSubTrigger>
                <MenubarSubContent className="w-40">
                  {PRIMITIVE_CREATES.map(([id, label]) => (
                    <MenubarItem key={id} onClick={() => props.onCreatePrefab(id)}>
                      {label}
                    </MenubarItem>
                  ))}
                </MenubarSubContent>
              </MenubarSub>

              <MenubarSub>
                <MenubarSubTrigger>场景建筑与岩石</MenubarSubTrigger>
                <MenubarSubContent className="w-40">
                  {SCENE_CREATES.map(([id, label]) => (
                    <MenubarItem key={id} onClick={() => props.onCreatePrefab(id)}>
                      {label}
                    </MenubarItem>
                  ))}
                </MenubarSubContent>
              </MenubarSub>

              <MenubarSub>
                <MenubarSubTrigger>出生点与触发器</MenubarSubTrigger>
                <MenubarSubContent className="w-44">
                  {GAMEPLAY_CREATES.map(([id, label]) => (
                    <MenubarItem key={id} onClick={() => props.onCreatePrefab(id)}>
                      {label}
                    </MenubarItem>
                  ))}
                </MenubarSubContent>
              </MenubarSub>

              <MenubarSeparator />
              <MenubarItem onClick={props.onCreateRoadConstraint}>新增地形道路</MenubarItem>
              <MenubarItem onClick={props.onCreateFlattenConstraint}>新增场地平整区</MenubarItem>
            </MenubarContent>
          </MenubarMenu>

          <MenubarMenu>
            <MenubarTrigger>视图</MenubarTrigger>
            <MenubarContent className="w-56">
              <MenubarCheckboxItem
                checked={props.helpers.grid}
                onCheckedChange={(v) => props.onHelpersChange({ grid: Boolean(v) })}
              >
                显示地面网格
              </MenubarCheckboxItem>
              <MenubarCheckboxItem
                checked={props.helpers.splines}
                onCheckedChange={(v) => props.onHelpersChange({ splines: Boolean(v) })}
              >
                显示地形路径线
              </MenubarCheckboxItem>
              <MenubarCheckboxItem
                checked={props.helpers.spawnPreview}
                onCheckedChange={(v) => props.onHelpersChange({ spawnPreview: Boolean(v) })}
              >
                玩家镜头预览小窗
              </MenubarCheckboxItem>
              <MenubarSeparator />
              <MenubarCheckboxItem
                checked={props.combatGizmosOn}
                onCheckedChange={props.onToggleCombatGizmos}
              >
                攻击与受击判定框
                <MenubarShortcut>F2</MenubarShortcut>
              </MenubarCheckboxItem>
              <MenubarCheckboxItem
                checked={props.perfOverlayOn}
                onCheckedChange={props.onTogglePerfOverlay}
              >
                性能浮层
                <MenubarShortcut>F4</MenubarShortcut>
              </MenubarCheckboxItem>
              <MenubarCheckboxItem
                checked={props.physicsGizmosOn}
                onCheckedChange={props.onTogglePhysicsGizmos}
              >
                物理碰撞线框
                <MenubarShortcut>F7</MenubarShortcut>
              </MenubarCheckboxItem>
              <MenubarSeparator />
              <MenubarItem onClick={props.onResetEditorCamera}>重置编辑相机视角</MenubarItem>
            </MenubarContent>
          </MenubarMenu>

          <MenubarMenu>
            <MenubarTrigger>布局</MenubarTrigger>
            <MenubarContent className="w-48">
              <MenubarItem onClick={() => props.onApplyLayoutPreset('default')}>
                默认布局
              </MenubarItem>
              <MenubarItem onClick={() => props.onApplyLayoutPreset('wide-inspector')}>
                宽屏属性检查器
              </MenubarItem>
              <MenubarItem onClick={() => props.onApplyLayoutPreset('minimal-viewport')}>
                极简大视口
              </MenubarItem>
              <MenubarItem onClick={() => props.onApplyLayoutPreset('reset')}>
                重置面板尺寸
              </MenubarItem>
              <MenubarSeparator />
              <MenubarItem onClick={props.onOpenShortcutsDialog}>快捷键说明</MenubarItem>
            </MenubarContent>
          </MenubarMenu>
        </Menubar>
      </div>

      <button
        type="button"
        data-testid="studio-command-trigger"
        onClick={props.onOpenCommandDialog}
        className="inline-flex h-6 w-64 max-w-[42vw] cursor-pointer items-center justify-between gap-2 rounded-md border border-border bg-neutral-900/90 px-2 text-[11px] text-muted-foreground transition-colors hover:border-neutral-600 hover:text-foreground"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
          <Search className="size-3 shrink-0" />
          <span className="truncate">搜索节点 / 资源 / 命令...</span>
        </span>
        <Kbd className="h-4 px-1 text-[10px]">⌘K</Kbd>
      </button>
    </header>
  );
}
