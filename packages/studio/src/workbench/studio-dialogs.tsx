import { useState } from 'react';
import { Cuboid, Folder, Layers, PlusCircle, Sparkles } from 'lucide-react';
import { DOMAIN_LABELS_CN, type AuthoringDomain, type DocumentStore } from '@free-world/shared';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Kbd,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@free-world/ui';
import { ALL_AUTHORING_DOMAINS, getInstanceLabel } from '../state/level-actions';
import type { StudioBottomTab, StudioInspectorTab, StudioSelection } from '../state/studio-types';

const SHORTCUT_ROWS: ReadonlyArray<readonly [string, string]> = [
  ['Alt + 鼠标左键拖动', '围绕当前焦点环绕旋转视角'],
  ['鼠标中键拖动 / Q 模式左键拖动', '上下左右平移编辑相机'],
  ['鼠标滚轮', '沿视线推拉缩放；按住右键时滚轮调节飞行速度'],
  ['鼠标右键 + W / A / S / D / Q / E', '三维视口自由飞行漫游（按住 Shift 加速 2.6 倍）'],
  ['鼠标左键点击 / 拖拽矩形框', '点选或框选多个场景物体（配合 Shift / Ctrl 加减选）'],
  ['Q / W / E / R', '切换 观察 / 移动 / 旋转 / 缩放 工具'],
  ['X / G', '切换 世界/自身 坐标系 · 开关网格吸附'],
  ['F（或双击层级节点）', '将编辑相机平滑推近并聚焦到选中节点或路径'],
  ['Ctrl/Cmd + D', '原位复制选中的场景节点或分组'],
  ['F2（层级面板内）/ Delete', '重命名节点 · 删除选中节点或路径点'],
  ['Ctrl/Cmd + S', '保存全部未保存的配置文件'],
  ['Ctrl/Cmd + Z / Ctrl/Cmd + Shift + Z', '按完整事务撤销 / 重做'],
  ['Ctrl/Cmd + K', '打开全局节点、预制体与命令快速搜索框'],
  ['F5 / F3', '开始或停止试玩 · 在游戏画面与编辑器之间切换'],
];

export function ShortcutsHelpDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>三维视口操控与快捷键说明</DialogTitle>
          <DialogDescription>
            操作习惯与 Unity 官方中文版及 Cocos Creator 保持一致
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-96 overflow-y-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-[11px] text-muted-foreground">
                <th className="px-3 py-2 font-semibold">按键 / 鼠标操作</th>
                <th className="px-3 py-2 font-semibold">功能说明</th>
              </tr>
            </thead>
            <tbody>
              {SHORTCUT_ROWS.map(([keys, desc]) => (
                <tr key={keys} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    <Kbd>{keys}</Kbd>
                  </td>
                  <td className="px-3 py-1.5 text-muted-foreground">{desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function DiscardChangesDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认放弃所有未保存修改？</AlertDialogTitle>
          <AlertDialogDescription>
            此操作会将所有配置草稿回退到上一次已保存的状态，未保存的修改将被丢弃。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            确认放弃修改
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ResetDomainDefaultDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (domain: AuthoringDomain | 'all') => void;
}) {
  const [target, setTarget] = useState<AuthoringDomain | 'all'>('level');

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>恢复出厂默认配置</AlertDialogTitle>
          <AlertDialogDescription>
            选择需要恢复为内置初始值的配置模块（可在恢复后使用撤销回退）：
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="py-1">
          <Select
            value={target}
            onValueChange={(v) => {
              if (v) setTarget(v as AuthoringDomain | 'all');
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部 7 项配置模块</SelectItem>
              {ALL_AUTHORING_DOMAINS.map((d) => (
                <SelectItem key={d} value={d}>
                  {DOMAIN_LABELS_CN[d]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => onConfirm(target)}>
            恢复默认配置
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export interface StudioCommandDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  store: DocumentStore;
  onSelectAndFocus: (sel: StudioSelection, tab?: StudioInspectorTab) => void;
  onPlacePrefab: (prefabId: string) => void;
  onSwitchInspectorTab: (tab: StudioInspectorTab) => void;
  onSwitchBottomTab: (tab: StudioBottomTab) => void;
  onSaveAll: () => void;
  onTogglePlay: () => void;
  onCreateRoad: () => void;
  onCreateFlatten: () => void;
  onOpenShortcuts: () => void;
}

export function StudioCommandDialog(props: StudioCommandDialogProps) {
  const s = props.store.getState();
  const level = s.getEffectiveState('level');
  const prefabs = s.getEffectiveState('prefabs');
  const groups = level.groups ?? [];

  const run = (fn: () => void) => {
    props.onOpenChange(false);
    fn();
  };

  return (
    <CommandDialog open={props.open} onOpenChange={props.onOpenChange}>
      <CommandInput placeholder="输入关键字定位场景节点、预制体、属性页或执行命令..." />
      <CommandList>
        <CommandEmpty>未找到匹配的节点、资源或命令</CommandEmpty>

        <CommandGroup heading="常用命令与面板">
          <CommandItem onSelect={() => run(props.onSaveAll)}>
            <Sparkles className="size-3.5 text-emerald-400" />
            保存全部未保存配置
            <CommandShortcut>Ctrl+S</CommandShortcut>
          </CommandItem>
          <CommandItem onSelect={() => run(props.onTogglePlay)}>
            <Sparkles className="size-3.5 text-amber-300" />
            开始 / 停止试玩
            <CommandShortcut>F5</CommandShortcut>
          </CommandItem>
          <CommandItem onSelect={() => run(props.onCreateRoad)}>
            <PlusCircle className="size-3.5 text-amber-400" />
            新增地形道路路径
          </CommandItem>
          <CommandItem onSelect={() => run(props.onCreateFlatten)}>
            <PlusCircle className="size-3.5 text-emerald-400" />
            新增场地平整区域
          </CommandItem>
          <CommandItem onSelect={() => run(() => props.onSwitchInspectorTab('terrain'))}>
            <Layers className="size-3.5 text-sky-400" />
            打开属性检查器：地形环境
          </CommandItem>
          <CommandItem onSelect={() => run(() => props.onSwitchInspectorTab('combat'))}>
            <Layers className="size-3.5 text-rose-400" />
            打开属性检查器：战斗手感
          </CommandItem>
          <CommandItem onSelect={() => run(() => props.onSwitchBottomTab('assets'))}>
            <Layers className="size-3.5" />
            打开底部面板：资源库
          </CommandItem>
          <CommandItem onSelect={() => run(() => props.onSwitchBottomTab('profiler'))}>
            <Layers className="size-3.5" />
            打开底部面板：性能监控
          </CommandItem>
          <CommandItem onSelect={() => run(props.onOpenShortcuts)}>
            <Sparkles className="size-3.5" />
            查看快捷键说明表
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading={`场景节点 (${level.instances.length})`}>
          {level.instances.map((inst) => (
            <CommandItem
              key={inst.id}
              value={`${getInstanceLabel(inst, prefabs)} ${inst.id} ${inst.prefab}`}
              onSelect={() =>
                run(() =>
                  props.onSelectAndFocus(
                    { kind: 'instances', ids: [inst.id], primaryId: inst.id },
                    'node',
                  ),
                )
              }
            >
              <Cuboid className="size-3.5 text-sky-400" />
              <span>{getInstanceLabel(inst, prefabs)}</span>
              <CommandShortcut>{inst.prefab}</CommandShortcut>
            </CommandItem>
          ))}
        </CommandGroup>

        {groups.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="层级分组">
              {groups.map((grp) => (
                <CommandItem
                  key={grp.id}
                  value={`${grp.name} ${grp.id}`}
                  onSelect={() =>
                    run(() => props.onSelectAndFocus({ kind: 'group', groupId: grp.id }, 'node'))
                  }
                >
                  <Folder className="size-3.5 text-amber-300" />
                  <span>{grp.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        <CommandSeparator />

        <CommandGroup heading="放置预制体到视角前方">
          {Object.values(prefabs.prefabs).map((def) => (
            <CommandItem
              key={def.id}
              value={`放置 ${def.displayName} ${def.id}`}
              onSelect={() => run(() => props.onPlacePrefab(def.id))}
            >
              <PlusCircle className="size-3.5 text-emerald-400" />
              <span>放置：{def.displayName}</span>
              <CommandShortcut>{def.id}</CommandShortcut>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
