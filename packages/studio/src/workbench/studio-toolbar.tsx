import {
  ArrowDownToLine,
  ChevronDown,
  Globe,
  Hand,
  Magnet,
  Maximize2,
  Move,
  Play,
  Redo2,
  RotateCw,
  Save,
  Square,
  StepForward,
  Undo2,
  Waves,
  Waypoints,
} from 'lucide-react';
import {
  Badge,
  Button,
  NumberScrubber,
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Toggle,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@free-world/ui';
import type { SnapSettings, TransformSpace, ViewportToolMode } from '../state/studio-types';
import {
  ToolbarEnvironmentControls,
  type ToolbarEnvironmentControlsProps,
} from './toolbar-env-controls';

export interface StudioToolbarProps extends ToolbarEnvironmentControlsProps {
  mode: 'edit' | 'play';
  dirtyCount: number;
  canUndo: boolean;
  canRedo: boolean;
  lastUndoLabel?: string | undefined;
  lastRedoLabel?: string | undefined;
  tool: ViewportToolMode;
  onToolChange: (tool: ViewportToolMode) => void;
  space: TransformSpace;
  onSpaceToggle: () => void;
  snap: SnapSettings;
  onSnapChange: (patch: Partial<SnapSettings>) => void;
  hasInstanceSelection: boolean;
  onSnapSelectionToGround: () => void;
  wadingHeatmapOn?: boolean | undefined;
  onToggleWadingHeatmap?: (() => void) | undefined;
  onSaveAll: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onTogglePlay: () => void;
  onStepSingleFrame: () => void;
  timeScale: number;
  onTimeScaleChange: (scale: number) => void;
}

export function StudioToolbar(props: StudioToolbarProps) {
  const inPlay = props.mode === 'play';

  return (
    <div
      data-testid="studio-toolbar"
      className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-border bg-card/90 px-2.5 py-1 text-xs select-none"
    >
      <div className="flex flex-wrap items-center gap-1">
        <Badge variant={inPlay ? 'warning' : 'success'} className="px-2 py-0.5">
          {inPlay ? '试玩中' : '编辑模式'}
        </Badge>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="xs"
              variant={props.dirtyCount > 0 ? 'active' : 'outline'}
              onClick={props.onSaveAll}
              className="h-7 gap-1 px-2"
            >
              <Save className="size-3.5" />
              保存{props.dirtyCount > 0 ? ` (${props.dirtyCount})` : ''}
            </Button>
          </TooltipTrigger>
          <TooltipContent shortcut="Ctrl+S">保存所有未保存修改</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="xs"
              variant="outline"
              disabled={inPlay || !props.canUndo}
              onClick={props.onUndo}
              className="h-7 gap-1 px-2"
            >
              <Undo2 className="size-3.5" />
              撤销
            </Button>
          </TooltipTrigger>
          <TooltipContent shortcut="Ctrl+Z">
            {props.lastUndoLabel ? `撤销：${props.lastUndoLabel}` : '撤销上一步修改'}
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="xs"
              variant="outline"
              disabled={inPlay || !props.canRedo}
              onClick={props.onRedo}
              className="h-7 gap-1 px-2"
            >
              <Redo2 className="size-3.5" />
              重做
            </Button>
          </TooltipTrigger>
          <TooltipContent shortcut="Ctrl+Shift+Z">
            {props.lastRedoLabel ? `重做：${props.lastRedoLabel}` : '重做下一步修改'}
          </TooltipContent>
        </Tooltip>

        <Separator orientation="vertical" className="mx-0.5 h-5" />

        <ToggleGroup
          type="single"
          disallowEmpty
          variant="outline"
          size="sm"
          value={props.tool}
          onValueChange={(next) => {
            if (next) props.onToolChange(next as ViewportToolMode);
          }}
        >
          <ToggleGroupItem value="hand" disabled={inPlay} title="观察平移视角 (Q)">
            <Hand className="size-3" />
            观察 (Q)
          </ToggleGroupItem>
          <ToggleGroupItem value="translate" disabled={inPlay} title="移动工具 (W)">
            <Move className="size-3" />
            移动 (W)
          </ToggleGroupItem>
          <ToggleGroupItem value="rotate" disabled={inPlay} title="旋转工具 (E)">
            <RotateCw className="size-3" />
            旋转 (E)
          </ToggleGroupItem>
          <ToggleGroupItem value="scale" disabled={inPlay} title="缩放工具 (R)">
            <Maximize2 className="size-3" />
            缩放 (R)
          </ToggleGroupItem>
          <ToggleGroupItem value="spline" disabled={inPlay} title="地形路径点编辑工具">
            <Waypoints className="size-3" />
            路径点
          </ToggleGroupItem>
        </ToggleGroup>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="xs"
              variant={props.space === 'local' ? 'active' : 'outline'}
              disabled={inPlay}
              onClick={props.onSpaceToggle}
              className="h-7 gap-1 px-2"
            >
              <Globe className="size-3" />
              {props.space === 'world' ? '坐标: 世界 (X)' : '坐标: 自身 (X)'}
            </Button>
          </TooltipTrigger>
          <TooltipContent shortcut="X">切换变换手柄参考坐标系</TooltipContent>
        </Tooltip>

        <div className="inline-flex items-center">
          <Toggle
            size="sm"
            variant="outline"
            disabled={inPlay}
            pressed={props.snap.enabled}
            onPressedChange={(enabled) => props.onSnapChange({ enabled })}
            className="h-7 rounded-r-none border-r-0 px-2"
          >
            <Magnet className="size-3" />
            网格吸附 (G)
          </Toggle>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                size="xs"
                variant="outline"
                disabled={inPlay}
                aria-label="设置吸附步长"
                className="h-7 rounded-l-none px-1.5"
              >
                <ChevronDown className="size-3" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-60" align="start">
              <PopoverHeader>
                <PopoverTitle>网格与角度吸附步长</PopoverTitle>
              </PopoverHeader>
              <div className="flex flex-col gap-2">
                <NumberScrubber
                  label="位移"
                  unit="m"
                  min={0.05}
                  max={20}
                  step={0.05}
                  value={props.snap.translateStep}
                  onChange={(v) => props.onSnapChange({ translateStep: v })}
                />
                <NumberScrubber
                  label="旋转"
                  unit="°"
                  min={1}
                  max={90}
                  step={1}
                  value={props.snap.rotateStepDeg}
                  onChange={(v) => props.onSnapChange({ rotateStepDeg: v })}
                />
                <NumberScrubber
                  label="缩放"
                  min={0.01}
                  max={5}
                  step={0.05}
                  value={props.snap.scaleStep}
                  onChange={(v) => props.onSnapChange({ scaleStep: v })}
                />
              </div>
            </PopoverContent>
          </Popover>
        </div>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="xs"
              variant="outline"
              disabled={inPlay || !props.hasInstanceSelection}
              onClick={props.onSnapSelectionToGround}
              className="h-7 gap-1 px-2"
            >
              <ArrowDownToLine className="size-3" />
              贴合地面
            </Button>
          </TooltipTrigger>
          <TooltipContent>将选中节点垂直贴合至当前地形表面</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Toggle
              size="sm"
              variant="outline"
              data-testid="studio-wading-heatmap-toggle"
              pressed={props.wadingHeatmapOn ?? false}
              onPressedChange={() => props.onToggleWadingHeatmap?.()}
              aria-label="涉水渡口热力图"
              className="h-7 gap-1 px-2"
            >
              <Waves className="size-3 text-cyan-400" />
              涉水渡口热力图
            </Toggle>
          </TooltipTrigger>
          <TooltipContent>
            水深分层着色：翠绿 (&lt;0.35m 浅水) · 琥珀 (0.35~1.22m 涉水减速) · 深红 (&gt;1.38m
            深水区)
          </TooltipContent>
        </Tooltip>
      </div>

      <div className="flex items-center gap-1">
        <Button
          size="xs"
          variant={inPlay ? 'destructive' : 'default'}
          onClick={props.onTogglePlay}
          className="h-7 gap-1 px-2.5 font-semibold"
        >
          {inPlay ? (
            <>
              <Square className="size-3 fill-current" />
              停止试玩 (F5)
            </>
          ) : (
            <>
              <Play className="size-3 fill-current" />
              试玩 (F5)
            </>
          )}
        </Button>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="xs"
              variant="outline"
              disabled={!inPlay}
              onClick={props.onStepSingleFrame}
              className="h-7 gap-1 px-2"
            >
              <StepForward className="size-3.5" />
              单帧
            </Button>
          </TooltipTrigger>
          <TooltipContent>在试玩模式下暂停并逐帧推进动作 (1/60 秒)</TooltipContent>
        </Tooltip>

        <Select
          value={String(props.timeScale)}
          onValueChange={(val) => {
            if (val !== null) props.onTimeScaleChange(Number(val));
          }}
        >
          <SelectTrigger className="h-7 w-[112px]" aria-label="动作速度">
            <SelectValue placeholder="动作速度" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="1">1.0x 正常</SelectItem>
            <SelectItem value="0.5">0.5x 慢放</SelectItem>
            <SelectItem value="0.25">0.25x 极慢</SelectItem>
            <SelectItem value="0">0x 暂停</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <ToolbarEnvironmentControls
        terrainBuildState={props.terrainBuildState}
        onRebuildTerrainNow={props.onRebuildTerrainNow}
        normalizedTime={props.normalizedTime}
        timePreset={props.timePreset}
        onTimePresetChange={props.onTimePresetChange}
        onNormalizedTimeChange={props.onNormalizedTimeChange}
        cloudProfile={props.cloudProfile}
        onCloudProfileChange={props.onCloudProfileChange}
        qualityTier={props.qualityTier}
        onQualityTierChange={props.onQualityTierChange}
      />
    </div>
  );
}
