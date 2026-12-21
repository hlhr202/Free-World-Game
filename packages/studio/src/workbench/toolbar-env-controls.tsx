import { Clock, Loader2 } from 'lucide-react';
import type { QualityTier, TerrainBuildState } from '@free-world/engine';
import {
  Badge,
  Button,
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
  Slider,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@free-world/ui';

export interface ToolbarEnvironmentControlsProps {
  terrainBuildState: TerrainBuildState;
  onRebuildTerrainNow: () => void;
  normalizedTime: number;
  timePreset: string;
  onTimePresetChange: (preset: string) => void;
  onNormalizedTimeChange: (value: number) => void;
  cloudProfile: string;
  onCloudProfileChange: (profile: string) => void;
  qualityTier: QualityTier;
  onQualityTierChange: (tier: QualityTier) => void;
}

function formatNormalizedClock(norm: number): string {
  const clamped = ((norm % 1) + 1) % 1;
  const totalMinutes = Math.round(clamped * 24 * 60) % (24 * 60);
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function ToolbarEnvironmentControls(props: ToolbarEnvironmentControlsProps) {
  const tb = props.terrainBuildState;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={props.onRebuildTerrainNow}
            className="inline-flex cursor-pointer items-center"
          >
            {tb.status === 'building' ? (
              <Badge variant="warning" className="h-6 gap-1 px-2">
                <Loader2 className="size-3 animate-spin" />
                正在更新地形...
              </Badge>
            ) : tb.status === 'error' ? (
              <Badge variant="destructive" className="h-6 px-2">
                地形生成失败
              </Badge>
            ) : (
              <Badge variant="outline" className="h-6 px-2 text-emerald-300">
                {tb.lastBuildTimeMs !== null
                  ? `地形已就绪 · ${Math.round(tb.lastBuildTimeMs)}ms`
                  : '地形已就绪'}
              </Badge>
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent>点击立即重新烘焙三维地形与植被高度</TooltipContent>
      </Tooltip>

      <div className="inline-flex items-center gap-1">
        <span className="text-[11px] text-muted-foreground">时间</span>
        <Select
          value={props.timePreset}
          onValueChange={(v) => {
            if (v) props.onTimePresetChange(v);
          }}
        >
          <SelectTrigger className="h-7 w-[78px]" aria-label="时间预设">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="day">白天</SelectItem>
            <SelectItem value="golden_hour">黄昏</SelectItem>
            <SelectItem value="night">夜晚</SelectItem>
          </SelectContent>
        </Select>

        <Popover>
          <PopoverTrigger asChild>
            <Button size="xs" variant="outline" className="h-7 gap-1 px-2 font-mono">
              <Clock className="size-3 text-amber-300" />
              {formatNormalizedClock(props.normalizedTime)}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-64" align="end">
            <PopoverHeader>
              <PopoverTitle>
                昼夜时间 ({formatNormalizedClock(props.normalizedTime)} / 00:00–24:00)
              </PopoverTitle>
            </PopoverHeader>
            <Slider
              min={0}
              max={1}
              step={0.005}
              value={props.normalizedTime}
              onValueChange={(val) => {
                const num = Array.isArray(val) ? (val[0] ?? 0.25) : val;
                props.onNormalizedTimeChange(num);
              }}
            />
            <div className="mt-2 flex items-center justify-between text-[10.5px] text-muted-foreground">
              <span>00:00 深夜</span>
              <span>06:00 白天</span>
              <span>17:15 黄昏</span>
              <span>24:00</span>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <div className="inline-flex items-center gap-1">
        <span className="text-[11px] text-muted-foreground">天气</span>
        <Select
          value={props.cloudProfile}
          onValueChange={(v) => {
            if (v) props.onCloudProfileChange(v);
          }}
        >
          <SelectTrigger className="h-7 w-[86px]" aria-label="天气预设">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="fair">少云</SelectItem>
            <SelectItem value="best">浓积云</SelectItem>
            <SelectItem value="overcast">阴天</SelectItem>
            <SelectItem value="clear">无云</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="inline-flex items-center gap-1">
        <span className="text-[11px] text-muted-foreground">画质</span>
        <Select
          value={props.qualityTier}
          onValueChange={(v) => {
            if (v) props.onQualityTierChange(v as QualityTier);
          }}
        >
          <SelectTrigger className="h-7 w-[78px]" aria-label="画质档位">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="low">低</SelectItem>
            <SelectItem value="balanced">均衡</SelectItem>
            <SelectItem value="high">高</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
