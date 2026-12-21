import { Crosshair, Mountain, Route, Trash2 } from 'lucide-react';
import type { EngineHost } from '@free-world/engine';
import type { DocumentStore, TerrainConstraint } from '@free-world/shared';
import {
  Badge,
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  studioToast,
} from '@free-world/ui';
import { SliderScrubberField, useDocumentState } from './inspector-utils';
import { SplinePointList } from './spline-point-list';
import type { StudioLogEntry, StudioSelection } from './types';
import { WaterBodyInspector } from './water-body-inspector';

export interface SplineInspectorProps {
  store: DocumentStore;
  engineHost?: EngineHost | undefined;
  selection:
    | { kind: 'constraint'; constraintIndex: number; pointIndex?: number | undefined }
    | {
        kind: 'mountainChain';
        operatorIndex: number;
        chainIndex: number;
        pointIndex?: number | undefined;
      }
    | Extract<NonNullable<StudioSelection>, { kind: 'waterBody' }>;
  onSelect: (selection: StudioSelection) => void;
  onActivateSplineTool?: (() => void) | undefined;
  onLog?: ((message: string, level?: StudioLogEntry['level']) => void) | undefined;
}

const CONSTRAINT_KIND_LABELS: Record<TerrainConstraint['kind'], string> = {
  Road: '道路',
  Platform: '平台',
  Flatten: '平整区',
};

export function SplineInspector({
  store,
  engineHost,
  selection,
  onSelect,
  onActivateSplineTool,
  onLog,
}: SplineInspectorProps) {
  const state = useDocumentState(store);
  const recipeCat = state.getEffectiveState('terrainRecipe');
  const recipe = recipeCat.recipes[recipeCat.activeRecipe] ?? Object.values(recipeCat.recipes)[0];

  const beginTx = (label: string) => {
    if (!store.getState().activeTransaction) store.getState().beginTransaction(label);
  };
  const endTx = () => {
    if (store.getState().activeTransaction) store.getState().commitTransaction();
  };

  if (!recipe) {
    return <div className="p-3 text-xs text-muted-foreground">未找到当前生效的地形配方。</div>;
  }

  if (selection.kind === 'waterBody') {
    return (
      <WaterBodyInspector
        store={store}
        recipe={recipe}
        engineHost={engineHost}
        selection={selection}
        onSelect={onSelect}
        onActivateSplineTool={onActivateSplineTool}
        beginTx={beginTx}
        endTx={endTx}
        onLog={onLog}
      />
    );
  }

  if (selection.kind === 'constraint') {
    const constraint = recipe.constraints[selection.constraintIndex];
    if (!constraint) {
      return (
        <div className="flex flex-col gap-2 p-3 text-xs text-muted-foreground">
          <span>当前选中的道路或场地路径已不存在。</span>
          <Button size="xs" variant="outline" onClick={() => onSelect(null)}>
            返回节点选择
          </Button>
        </div>
      );
    }

    const updateConstraint = (mutator: (c: TerrainConstraint) => void, label: string) => {
      store.getState().updateDraft(
        'terrainRecipe',
        (draft) => {
          const r = draft.recipes[draft.activeRecipe] ?? Object.values(draft.recipes)[0];
          const target = r?.constraints[selection.constraintIndex];
          if (target) mutator(target);
        },
        label,
      );
    };

    return (
      <div className="flex flex-col gap-3 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Route className="size-3.5 text-amber-400" />
            <span className="text-xs font-semibold text-foreground">路径与山脉节点编辑器</span>
          </div>
          <Badge variant="secondary">{CONSTRAINT_KIND_LABELS[constraint.kind]}</Badge>
        </div>

        <Button
          size="sm"
          variant="secondary"
          className="w-full justify-center"
          onClick={() => {
            onActivateSplineTool?.();
            studioToast.info('已切换至 3D 视口路径节点拖拽模式');
          }}
        >
          <Crosshair className="size-3.5" />
          在 3D 视口中拖拽节点
        </Button>

        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-neutral-900/45 p-2.5">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">路径名称</span>
            <Input
              value={constraint.id}
              aria-label="路径名称"
              onChange={(e) => {
                const nextId = e.target.value.trim();
                if (nextId) updateConstraint((c) => void (c.id = nextId), '重命名地形路径');
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">约束类型</span>
            <Select<TerrainConstraint['kind']>
              value={constraint.kind}
              onValueChange={(val) => {
                if (val) updateConstraint((c) => void (c.kind = val), '切换地形约束类型');
              }}
            >
              <SelectTrigger aria-label="约束类型">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Road">道路</SelectItem>
                <SelectItem value="Platform">平台</SelectItem>
                <SelectItem value="Flatten">平整区</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <SliderScrubberField
            label="路面半宽"
            value={constraint.radiusM}
            min={0.5}
            max={80}
            step={0.5}
            unit="m"
            onChange={(v) => updateConstraint((c) => void (c.radiusM = v), '调整路面半宽')}
            onTransactionStart={() => beginTx('调整路面半宽')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="边缘过渡宽度"
            value={constraint.blendM}
            min={0}
            max={80}
            step={0.5}
            unit="m"
            onChange={(v) => updateConstraint((c) => void (c.blendM = v), '调整边缘过渡宽度')}
            onTransactionStart={() => beginTx('调整边缘过渡宽度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="目标高度"
            value={constraint.targetHeightM}
            min={-80}
            max={260}
            step={0.2}
            unit="m"
            onChange={(v) => updateConstraint((c) => void (c.targetHeightM = v), '调整目标高度')}
            onTransactionStart={() => beginTx('调整目标高度')}
            onTransactionEnd={endTx}
          />
        </div>

        <Separator />

        <SplinePointList
          title="控制点列表"
          points={constraint.pointsXzM}
          selectedPointIndex={selection.pointIndex}
          minPoints={1}
          step={0.5}
          accentColor="amber"
          onSelectPoint={(pointIndex) =>
            onSelect({ kind: 'constraint', constraintIndex: selection.constraintIndex, pointIndex })
          }
          onAddPoint={() => {
            const pts = constraint.pointsXzM;
            const last = pts[pts.length - 1] ?? [0, 0];
            const prev = pts[pts.length - 2] ?? [last[0] - 20, last[1]];
            const nextPt: [number, number] = [
              Math.round((last[0] + (last[0] - prev[0]) * 0.6) * 10) / 10,
              Math.round((last[1] + (last[1] - prev[1]) * 0.6) * 10) / 10,
            ];
            updateConstraint((c) => void c.pointsXzM.push(nextPt), '新增路径控制点');
            onSelect({
              kind: 'constraint',
              constraintIndex: selection.constraintIndex,
              pointIndex: pts.length,
            });
            onLog?.(`已在路径「${constraint.id}」末尾新增节点`, 'info');
          }}
          onUpdatePoint={(idx, pt) =>
            updateConstraint((c) => void (c.pointsXzM[idx] = pt), '移动路径节点')
          }
          onSwapPoints={(a, b) =>
            updateConstraint((c) => {
              const pointA = c.pointsXzM[a];
              const pointB = c.pointsXzM[b];
              if (!pointA || !pointB) return;
              c.pointsXzM[a] = pointB;
              c.pointsXzM[b] = pointA;
            }, '调整路径节点顺序')
          }
          onDeletePoint={(idx) =>
            updateConstraint((c) => void c.pointsXzM.splice(idx, 1), '删除路径节点')
          }
          onScrubStart={() => beginTx('移动路径节点')}
          onScrubEnd={endTx}
        />

        <Button
          size="xs"
          variant="destructive"
          className="mt-1 self-end"
          onClick={() => {
            store.getState().updateDraft(
              'terrainRecipe',
              (draft) => {
                const r = draft.recipes[draft.activeRecipe] ?? Object.values(draft.recipes)[0];
                r?.constraints.splice(selection.constraintIndex, 1);
              },
              '删除地形路径',
            );
            onSelect(null);
            studioToast.success('已删除该地形路径');
          }}
        >
          <Trash2 className="size-3" />
          删除整条路径
        </Button>
      </div>
    );
  }

  const op = recipe.operators[selection.operatorIndex];
  const chain =
    op?.kind === 'DirectionalMountainMask' ? op.config.chains[selection.chainIndex] : undefined;

  if (!chain || op?.kind !== 'DirectionalMountainMask') {
    return (
      <div className="flex flex-col gap-2 p-3 text-xs text-muted-foreground">
        <span>当前选中的山脉链已不存在。</span>
        <Button size="xs" variant="outline" onClick={() => onSelect(null)}>
          返回节点选择
        </Button>
      </div>
    );
  }

  const updateChain = (mutator: (target: NonNullable<typeof chain>) => void, label: string) => {
    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        const r = draft.recipes[draft.activeRecipe] ?? Object.values(draft.recipes)[0];
        const targetOp = r?.operators[selection.operatorIndex];
        if (targetOp?.kind === 'DirectionalMountainMask') {
          const c = targetOp.config.chains[selection.chainIndex];
          if (c) mutator(c);
        }
      },
      label,
    );
  };

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Mountain className="size-3.5 text-sky-400" />
          <span className="text-xs font-semibold text-foreground">
            山脉走势节点编辑器 #{selection.chainIndex + 1}
          </span>
        </div>
        <Badge variant="secondary">山脉折线</Badge>
      </div>

      <Button
        size="sm"
        variant="secondary"
        className="w-full justify-center"
        onClick={() => {
          onActivateSplineTool?.();
          studioToast.info('已切换至 3D 视口山脉节点拖拽模式');
        }}
      >
        <Crosshair className="size-3.5" />
        在 3D 视口中拖拽节点
      </Button>

      <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-neutral-900/45 p-2.5">
        <SliderScrubberField
          label="山脊核心宽度"
          value={chain.widthM}
          min={5}
          max={300}
          step={1}
          unit="m"
          onChange={(v) => updateChain((c) => void (c.widthM = v), '调整山脊核心宽度')}
          onTransactionStart={() => beginTx('调整山脊核心宽度')}
          onTransactionEnd={endTx}
        />
        <SliderScrubberField
          label="山坡延展宽度"
          value={chain.falloffM}
          min={20}
          max={1000}
          step={5}
          unit="m"
          onChange={(v) => updateChain((c) => void (c.falloffM = v), '调整山坡延展宽度')}
          onTransactionStart={() => beginTx('调整山坡延展宽度')}
          onTransactionEnd={endTx}
        />
        <SliderScrubberField
          label="山脉隆起强度"
          value={chain.strength}
          min={0}
          max={2}
          step={0.02}
          onChange={(v) => updateChain((c) => void (c.strength = v), '调整山脉隆起强度')}
          onTransactionStart={() => beginTx('调整山脉隆起强度')}
          onTransactionEnd={endTx}
        />
      </div>

      <Separator />

      <SplinePointList
        title="山脊折线节点"
        points={chain.anchorsXzM}
        selectedPointIndex={selection.pointIndex}
        minPoints={2}
        step={2}
        accentColor="sky"
        onSelectPoint={(pointIndex) =>
          onSelect({
            kind: 'mountainChain',
            operatorIndex: selection.operatorIndex,
            chainIndex: selection.chainIndex,
            pointIndex,
          })
        }
        onAddPoint={() => {
          const last = chain.anchorsXzM[chain.anchorsXzM.length - 1] ?? [0, 400];
          updateChain((c) => void c.anchorsXzM.push([last[0] + 80, last[1]]), '新增山脉折线节点');
        }}
        onUpdatePoint={(idx, pt) =>
          updateChain((c) => void (c.anchorsXzM[idx] = pt), '移动山脉节点')
        }
        onSwapPoints={(a, b) =>
          updateChain((c) => {
            const pointA = c.anchorsXzM[a];
            const pointB = c.anchorsXzM[b];
            if (!pointA || !pointB) return;
            c.anchorsXzM[a] = pointB;
            c.anchorsXzM[b] = pointA;
          }, '调整山脉节点顺序')
        }
        onDeletePoint={(idx) =>
          updateChain((c) => void c.anchorsXzM.splice(idx, 1), '删除山脉节点')
        }
        onScrubStart={() => beginTx('移动山脉节点')}
        onScrubEnd={endTx}
      />
    </div>
  );
}
