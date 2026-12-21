import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { Button, NumberScrubber } from '@free-world/ui';

export interface SplinePointListProps {
  title: string;
  points: ReadonlyArray<readonly [number, number]>;
  selectedPointIndex?: number | undefined;
  minPoints: number;
  step?: number | undefined;
  accentColor?: 'amber' | 'sky' | undefined;
  onSelectPoint: (index: number) => void;
  onAddPoint: () => void;
  onUpdatePoint: (index: number, nextPt: [number, number]) => void;
  onSwapPoints: (indexA: number, indexB: number) => void;
  onDeletePoint: (index: number) => void;
  onScrubStart: () => void;
  onScrubEnd: () => void;
}

export function SplinePointList({
  title,
  points,
  selectedPointIndex,
  minPoints,
  step = 0.5,
  accentColor = 'amber',
  onSelectPoint,
  onAddPoint,
  onUpdatePoint,
  onSwapPoints,
  onDeletePoint,
  onScrubStart,
  onScrubEnd,
}: SplinePointListProps) {
  const activeClass =
    accentColor === 'sky'
      ? 'border-sky-400/60 bg-sky-500/10'
      : 'border-amber-400/60 bg-amber-500/10';

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-foreground">
          {title} ({points.length})
        </span>
        <Button size="xs" variant="outline" onClick={onAddPoint}>
          <Plus className="size-3" />+ 新增节点
        </Button>
      </div>

      <div className="flex flex-col gap-1.5">
        {points.map((pt, idx) => {
          const isSelected = selectedPointIndex === idx;
          return (
            <div
              key={idx}
              onClick={() => onSelectPoint(idx)}
              className={`flex items-center gap-1.5 rounded-md border p-1.5 transition-colors ${
                isSelected
                  ? activeClass
                  : 'border-border/70 bg-neutral-900/50 hover:border-neutral-600'
              }`}
            >
              <span className="w-6 shrink-0 text-center font-mono text-[10.5px] text-muted-foreground">
                #{idx + 1}
              </span>
              <NumberScrubber
                label="X"
                unit="m"
                step={step}
                value={pt[0]}
                onChange={(x) => onUpdatePoint(idx, [x, pt[1]])}
                onScrubStart={onScrubStart}
                onScrubEnd={onScrubEnd}
              />
              <NumberScrubber
                label="Z"
                unit="m"
                step={step}
                value={pt[1]}
                onChange={(z) => onUpdatePoint(idx, [pt[0], z])}
                onScrubStart={onScrubStart}
                onScrubEnd={onScrubEnd}
              />
              <Button
                size="icon"
                variant="ghost"
                className="size-6 shrink-0"
                disabled={idx === 0}
                title="上移节点"
                onClick={(e) => {
                  e.stopPropagation();
                  onSwapPoints(idx - 1, idx);
                }}
              >
                <ArrowUp className="size-3" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="size-6 shrink-0"
                disabled={idx === points.length - 1}
                title="下移节点"
                onClick={(e) => {
                  e.stopPropagation();
                  onSwapPoints(idx, idx + 1);
                }}
              >
                <ArrowDown className="size-3" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="size-6 shrink-0 text-red-300 hover:text-red-200"
                disabled={points.length <= minPoints}
                title={points.length <= minPoints ? `至少需要保留 ${minPoints} 个节点` : '删除节点'}
                onClick={(e) => {
                  e.stopPropagation();
                  onDeletePoint(idx);
                }}
              >
                <Trash2 className="size-3" />
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
