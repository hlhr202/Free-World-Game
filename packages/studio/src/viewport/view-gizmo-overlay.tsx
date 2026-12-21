import { Camera, Compass, Eye, Navigation, RotateCcw, Waves } from 'lucide-react';
import type { LevelDocument } from '@free-world/shared';
import { Badge, Button, Tooltip, TooltipContent, TooltipTrigger } from '@free-world/ui';
import { roundNum } from '../state/level-actions';
import type {
  MarqueeRect,
  StudioSelection,
  ViewAxisDirection,
  ViewportToolMode,
  WaterConfluenceSnapInfo,
  WaterCreationMode,
} from '../state/studio-types';

export interface ViewGizmoOverlayProps {
  visible: boolean;
  isOrthographic: boolean;
  tool: ViewportToolMode;
  flySpeedToast: number | null;
  dropHoverCoords: readonly [number, number, number] | null;
  marquee: MarqueeRect | null;
  showSpawnCard: boolean;
  level: LevelDocument;
  selection: StudioSelection;
  waterCreationMode?: WaterCreationMode | undefined;
  waterDraftPointCount?: number | undefined;
  confluenceSnap?: WaterConfluenceSnapInfo | null | undefined;
  onFinishWaterCreation?: (() => void) | undefined;
  onCancelWaterCreation?: (() => void) | undefined;
  onAlignAxis: (axis: ViewAxisDirection) => void;
  onToggleProjection: () => void;
  onResetOverview: () => void;
  onPreviewSpawnView: () => void;
}

const AXIS_BUTTONS: ReadonlyArray<{
  axis: ViewAxisDirection;
  label: string;
  tone: string;
}> = [
  {
    axis: '+Y',
    label: '上 +Y',
    tone: 'border-emerald-500/45 text-emerald-300 hover:bg-emerald-500/20',
  },
  {
    axis: '-Y',
    label: '下 -Y',
    tone: 'border-emerald-500/25 text-emerald-200/75 hover:bg-emerald-500/15',
  },
  { axis: '-Z', label: '前 -Z', tone: 'border-sky-500/45 text-sky-300 hover:bg-sky-500/20' },
  { axis: '+Z', label: '后 +Z', tone: 'border-sky-500/25 text-sky-200/75 hover:bg-sky-500/15' },
  { axis: '+X', label: '右 +X', tone: 'border-rose-500/45 text-rose-300 hover:bg-rose-500/20' },
  { axis: '-X', label: '左 -X', tone: 'border-rose-500/25 text-rose-200/75 hover:bg-rose-500/15' },
];

export function ViewGizmoOverlay({
  visible,
  isOrthographic,
  tool,
  flySpeedToast,
  dropHoverCoords,
  marquee,
  showSpawnCard,
  level,
  selection,
  waterCreationMode,
  waterDraftPointCount = 0,
  confluenceSnap,
  onFinishWaterCreation,
  onCancelWaterCreation,
  onAlignAxis,
  onToggleProjection,
  onResetOverview,
  onPreviewSpawnView,
}: ViewGizmoOverlayProps) {
  if (!visible) return null;

  const spawnInst = level.instances.find((i) => i.prefab === 'gameplay/player_spawn');
  const isSpawnSelected =
    selection?.kind === 'instances' && Boolean(spawnInst && selection.ids.includes(spawnInst.id));
  const shouldRenderSpawnCard = (showSpawnCard || isSpawnSelected) && Boolean(spawnInst);

  return (
    <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden select-none">
      {marquee && marquee.width > 2 && marquee.height > 2 && (
        <div
          data-testid="studio-selection-marquee"
          className="absolute border border-sky-400 bg-sky-400/15"
          style={{
            left: `${marquee.x}px`,
            top: `${marquee.y}px`,
            width: `${marquee.width}px`,
            height: `${marquee.height}px`,
          }}
        />
      )}

      {flySpeedToast !== null && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 rounded-full border border-border bg-neutral-950/90 px-3 py-1 text-[11px] font-medium text-foreground shadow-lg backdrop-blur-sm">
          <span className="inline-flex items-center gap-1.5">
            <Navigation className="size-3 text-sky-400" />
            飞行速度：{flySpeedToast.toFixed(1)} m/s
          </span>
        </div>
      )}

      {waterCreationMode && (
        <div
          data-testid="studio-water-creation-banner"
          className="pointer-events-auto absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border border-cyan-400/50 bg-neutral-950/92 px-3 py-1 text-[11px] text-cyan-100 shadow-lg backdrop-blur-sm"
        >
          <Waves className="size-3.5 text-cyan-400" />
          <span>
            {waterCreationMode === 'lake-polygon'
              ? `围湖绘制模式（已点 ${waterDraftPointCount} 点，满 3 点后按 Enter 或右键闭合）`
              : waterCreationMode === 'river-draw'
                ? `手绘河流模式（已点 ${waterDraftPointCount} 点，满 2 点后按 Enter 或右键完成）`
                : waterCreationMode === 'spring-valley'
                  ? '泉眼顺谷建河：左键单击山坡任意位置自动顺谷寻路生成河流'
                  : '水中沙洲岛：左键单击水面或湖心位置放置闭合沙洲岛'}
          </span>
          {(waterCreationMode === 'lake-polygon' && waterDraftPointCount >= 3) ||
          (waterCreationMode === 'river-draw' && waterDraftPointCount >= 2) ? (
            <Button
              size="xs"
              variant="secondary"
              className="h-5 px-2 text-[10px]"
              onClick={onFinishWaterCreation}
            >
              完成
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="ghost"
            className="h-5 px-2 text-[10px] text-muted-foreground"
            onClick={onCancelWaterCreation}
          >
            取消 (Esc)
          </Button>
        </div>
      )}

      {confluenceSnap && (
        <div
          data-testid="studio-confluence-snap-badge"
          className="absolute top-12 left-1/2 -translate-x-1/2 rounded-full border border-emerald-400/60 bg-emerald-950/90 px-3 py-1 text-[11px] font-medium text-emerald-100 shadow-lg backdrop-blur-sm"
        >
          已汇入：{confluenceSnap.targetName}（水位 {confluenceSnap.targetElevationM.toFixed(1)} m）
        </div>
      )}

      {tool === 'spline' && flySpeedToast === null && !waterCreationMode && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 rounded-full border border-amber-500/35 bg-neutral-950/90 px-3 py-1 text-[11px] text-amber-200 shadow-lg backdrop-blur-sm">
          路径点模式：拖动球形手柄改形 · Shift+左键追加点 · Alt+点击线段插入中点 · Delete 删除点
        </div>
      )}

      {dropHoverCoords && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md border border-emerald-500/45 bg-neutral-950/92 px-3 py-1.5 text-[11px] text-emerald-200 shadow-xl backdrop-blur-sm">
          松开鼠标放置到地面 ({roundNum(dropHoverCoords[0], 1)}m, {roundNum(dropHoverCoords[1], 1)}
          m, {roundNum(dropHoverCoords[2], 1)}m)
        </div>
      )}

      <div
        data-testid="studio-view-gizmo"
        className="pointer-events-auto absolute top-2.5 right-2.5 flex w-[134px] flex-col gap-1 rounded-lg border border-border/80 bg-neutral-950/82 p-1.5 shadow-lg backdrop-blur-md"
      >
        <div className="flex items-center justify-between px-0.5 text-[10.5px] text-muted-foreground">
          <span className="inline-flex items-center gap-1 font-medium text-foreground/90">
            <Compass className="size-3 text-sky-400" />
            方向盒
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onResetOverview}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <RotateCcw className="size-2.5" />
                复位
              </button>
            </TooltipTrigger>
            <TooltipContent side="left">重置编辑相机俯瞰视角</TooltipContent>
          </Tooltip>
        </div>

        <div className="grid grid-cols-2 gap-1">
          {AXIS_BUTTONS.map(({ axis, label, tone }) => (
            <button
              key={axis}
              type="button"
              onClick={() => onAlignAxis(axis)}
              className={`h-5 cursor-pointer rounded border bg-neutral-900/85 px-1.5 font-mono text-[10px] font-medium transition-colors ${tone}`}
            >
              {label}
            </button>
          ))}
        </div>

        <Button
          size="xs"
          variant={isOrthographic ? 'active' : 'outline'}
          onClick={onToggleProjection}
          className="h-5 w-full text-[10.5px]"
        >
          {isOrthographic ? '正交投影' : '透视投影'}
        </Button>
      </div>

      {shouldRenderSpawnCard && spawnInst && (
        <div
          data-testid="studio-spawn-preview-card"
          className="pointer-events-auto absolute right-2.5 bottom-2.5 flex w-56 flex-col gap-1.5 rounded-lg border border-sky-500/35 bg-neutral-950/88 p-2.5 text-[11px] shadow-xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 font-medium text-sky-200">
              <Camera className="size-3.5 text-sky-400" />
              玩家出生点视角
            </span>
            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
              出生点
            </Badge>
          </div>
          <div className="font-mono text-[10.5px] text-muted-foreground">
            坐标：({roundNum(spawnInst.transform.translation[0], 1)}m,{' '}
            {roundNum(spawnInst.transform.translation[1], 1)}m,{' '}
            {roundNum(spawnInst.transform.translation[2], 1)}m)
          </div>
          <Button
            size="xs"
            variant="secondary"
            onClick={onPreviewSpawnView}
            className="h-6 w-full gap-1 text-[11px]"
          >
            <Eye className="size-3" />
            预览玩家开场镜头
          </Button>
        </div>
      )}
    </div>
  );
}
