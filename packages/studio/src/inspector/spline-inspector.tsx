import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  Crosshair,
  Mountain,
  Plus,
  RotateCcw,
  Route,
  Trash2,
  Waves,
} from 'lucide-react';
import type { EngineHost } from '@free-world/engine';
import type { DocumentStore, TerrainConstraint, TerrainConstraintNode } from '@free-world/shared';
import {
  Badge,
  Button,
  Input,
  NumberScrubber,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  studioToast,
} from '@free-world/ui';
import { roundNum } from '../state/level-actions';
import { resetOceanCoastlineToDefault, updateActiveOceanConfig } from '../state/water-mutations';
import {
  snapAllConstraintNodesToTerrain,
  snapConstraintNodeToTerrain,
} from '../viewport/spline-mutations';
import { SliderScrubberField, useDocumentState } from './inspector-utils';
import { SplinePointList } from './spline-point-list';
import type { StudioLogEntry, StudioSelection } from './types';
import { WaterBodyInspector } from './water-body-inspector';

export interface SplineInspectorProps {
  store: DocumentStore;
  engineHost?: EngineHost | undefined;
  selection:
    | Extract<NonNullable<StudioSelection>, { kind: 'constraint' }>
    | Extract<NonNullable<StudioSelection>, { kind: 'mountainChain' }>
    | Extract<NonNullable<StudioSelection>, { kind: 'waterBody' }>
    | Extract<NonNullable<StudioSelection>, { kind: 'coastline' }>;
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

  const sampleHeight = (x: number, z: number): number =>
    engineHost ? engineHost.sampleTerrainHeight(x, z) : 0;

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

  if (selection.kind === 'coastline') {
    const ocean = recipe.ocean;
    return (
      <div className="flex flex-col gap-3 p-3" data-testid="spline-inspector-coastline">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Waves className="size-3.5 text-amber-300" />
            <span className="text-xs font-semibold text-foreground">海岛海岸线样条编辑器</span>
          </div>
          <Badge variant="secondary">闭合岸线</Badge>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              onActivateSplineTool?.();
              studioToast.info('已切换至 3D 视口海岸线节点拖拽模式（支持 Alt+点击插入中点）');
            }}
          >
            <Crosshair className="size-3" />
            视口拖拽节点
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              resetOceanCoastlineToDefault(store);
              studioToast.success('已重置默认海岸线轮廓');
              onLog?.('已重置默认海岸线轮廓', 'info');
            }}
          >
            <RotateCcw className="size-3" />
            重置默认海岸线
          </Button>
        </div>

        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-neutral-900/45 p-2.5">
          <SliderScrubberField
            label="滨海缓坡平原宽度"
            value={ocean.coastalLowlandWidthM}
            min={40}
            max={600}
            step={5}
            unit="m"
            onChange={(v) =>
              updateActiveOceanConfig(
                store,
                (o) => void (o.coastalLowlandWidthM = v),
                '调整滨海缓坡平原宽度',
              )
            }
            onTransactionStart={() => beginTx('调整滨海缓坡平原宽度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="岸线自然微扰"
            value={ocean.coastlineMicroPerturbM}
            min={0}
            max={45}
            step={0.5}
            unit="m"
            onChange={(v) =>
              updateActiveOceanConfig(
                store,
                (o) => void (o.coastlineMicroPerturbM = v),
                '调整岸线自然微扰',
              )
            }
            onTransactionStart={() => beginTx('调整岸线自然微扰')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="海岸沙滩宽度"
            value={ocean.coastalBeachWidthM}
            min={0}
            max={120}
            step={0.5}
            unit="m"
            onChange={(v) =>
              updateActiveOceanConfig(
                store,
                (o) => void (o.coastalBeachWidthM = v),
                '调整海岸沙滩宽度',
              )
            }
            onTransactionStart={() => beginTx('调整海岸沙滩宽度')}
            onTransactionEnd={endTx}
          />
        </div>

        <Separator />

        <div className="text-[10.5px] text-muted-foreground">
          提示：在 3D 视口中按住 Alt + 点击闭合海岸线线段可直接插入中点。
        </div>

        <SplinePointList
          title="闭合海岸线控制点"
          points={ocean.coastlinePointsXzM}
          selectedPointIndex={selection.pointIndex}
          minPoints={4}
          step={5}
          accentColor="amber"
          onSelectPoint={(pointIndex) => onSelect({ kind: 'coastline', pointIndex })}
          onAddPoint={() => {
            const pts = ocean.coastlinePointsXzM;
            const last = pts.at(-1) ?? [0, 900];
            const first = pts[0] ?? [last[0] + 100, last[1]];
            updateActiveOceanConfig(
              store,
              (o) =>
                void o.coastlinePointsXzM.push([
                  roundNum((last[0] + first[0]) * 0.5, 1),
                  roundNum((last[1] + first[1]) * 0.5, 1),
                ]),
              '新增海岸线控制点',
            );
            onSelect({ kind: 'coastline', pointIndex: pts.length });
          }}
          onUpdatePoint={(idx, pt) =>
            updateActiveOceanConfig(
              store,
              (o) => void (o.coastlinePointsXzM[idx] = pt),
              '移动海岸线控制点',
            )
          }
          onSwapPoints={(a, b) =>
            updateActiveOceanConfig(
              store,
              (o) => {
                const pa = o.coastlinePointsXzM[a];
                const pb = o.coastlinePointsXzM[b];
                if (!pa || !pb) return;
                o.coastlinePointsXzM[a] = pb;
                o.coastlinePointsXzM[b] = pa;
              },
              '调整海岸线节点顺序',
            )
          }
          onDeletePoint={(idx) =>
            updateActiveOceanConfig(
              store,
              (o) => void o.coastlinePointsXzM.splice(idx, 1),
              '删除海岸线控制点',
            )
          }
          onScrubStart={() => beginTx('移动海岸线控制点')}
          onScrubEnd={endTx}
        />
      </div>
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

    const updateNode = (idx: number, mutator: (n: TerrainConstraintNode) => void, label: string) =>
      updateConstraint((c) => {
        const node = c.nodes[idx];
        if (node) mutator(node);
      }, label);

    return (
      <div className="flex flex-col gap-3 p-3" data-testid="spline-inspector-constraint">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Route className="size-3.5 text-amber-400" />
            <span className="text-xs font-semibold text-foreground">三维路径与道路节点编辑器</span>
          </div>
          <Badge variant="secondary">{CONSTRAINT_KIND_LABELS[constraint.kind]}</Badge>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              onActivateSplineTool?.();
              studioToast.info(
                '已切换至 3D 视口道路节点编辑（支持垂直高程手柄、左右半宽侧翼与 Alt+点击插点）',
              );
            }}
          >
            <Crosshair className="size-3" />
            视口三维手柄
          </Button>
          <Button
            size="xs"
            variant="outline"
            data-testid="constraint-snap-all-elevation-btn"
            onClick={() => {
              const count = snapAllConstraintNodesToTerrain(
                store,
                selection.constraintIndex,
                sampleHeight,
              );
              studioToast.success(`已将全部 ${count} 个节点贴合当前地形高程`);
              onLog?.(`已将路径「${constraint.id}」全线贴合当前地形高程`, 'info');
            }}
          >
            <ArrowDownToLine className="size-3" />
            全线贴合地形高程
          </Button>
        </div>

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
            label="路肩融合宽度"
            value={constraint.blendM}
            min={0}
            max={80}
            step={0.5}
            unit="m"
            onChange={(v) => updateConstraint((c) => void (c.blendM = v), '调整路肩融合宽度')}
            onTransactionStart={() => beginTx('调整路肩融合宽度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="挖方切坡坡比"
            value={constraint.cutSlopeRatio}
            min={0.5}
            max={8}
            step={0.1}
            onChange={(v) =>
              updateConstraint((c) => void (c.cutSlopeRatio = v), '调整挖方切坡坡比')
            }
            onTransactionStart={() => beginTx('调整挖方切坡坡比')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="填方路堤坡比"
            value={constraint.fillSlopeRatio}
            min={0.5}
            max={8}
            step={0.1}
            onChange={(v) =>
              updateConstraint((c) => void (c.fillSlopeRatio = v), '调整填方路堤坡比')
            }
            onTransactionStart={() => beginTx('调整填方路堤坡比')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="坡顶坡脚圆角宽度"
            value={constraint.roundingM}
            min={0}
            max={40}
            step={0.5}
            unit="m"
            onChange={(v) => updateConstraint((c) => void (c.roundingM = v), '调整边坡圆角宽度')}
            onTransactionStart={() => beginTx('调整边坡圆角宽度')}
            onTransactionEnd={endTx}
          />
        </div>

        <Separator />

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-foreground">
              三维逐节点控制 ({constraint.nodes.length} 点)
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                const nodes = constraint.nodes;
                const last = nodes.at(-1);
                const prev = nodes.at(-2);
                const dx = last && prev ? last.xzM[0] - prev.xzM[0] : 20;
                const dz = last && prev ? last.xzM[1] - prev.xzM[1] : 0;
                const nextX = roundNum((last?.xzM[0] ?? 0) + dx * 0.6, 1);
                const nextZ = roundNum((last?.xzM[1] ?? 0) + dz * 0.6, 1);
                const nextNode: TerrainConstraintNode = {
                  xzM: [nextX, nextZ],
                  elevationM: roundNum(sampleHeight(nextX, nextZ), 2),
                  halfWidthM: last?.halfWidthM ?? 4.5,
                };
                updateConstraint((c) => void c.nodes.push(nextNode), '新增路径控制点');
                onSelect({
                  kind: 'constraint',
                  constraintIndex: selection.constraintIndex,
                  pointIndex: nodes.length,
                  handlePart: 'center',
                });
                onLog?.(`已在路径「${constraint.id}」末尾新增节点`, 'info');
              }}
            >
              <Plus className="size-3" />+ 新增节点
            </Button>
          </div>

          <div className="flex flex-col gap-2">
            {constraint.nodes.map((node, idx) => {
              const isSelected = (selection.pointIndex ?? 0) === idx;
              const roleTag =
                idx === 0 ? '起点' : idx === constraint.nodes.length - 1 ? '终点' : `#${idx + 1}`;
              return (
                <div
                  key={idx}
                  onClick={() =>
                    onSelect({
                      kind: 'constraint',
                      constraintIndex: selection.constraintIndex,
                      pointIndex: idx,
                      handlePart: 'center',
                    })
                  }
                  className={`flex flex-col gap-1.5 rounded-md border p-2 transition-colors ${
                    isSelected
                      ? 'border-amber-400/65 bg-amber-500/12'
                      : 'border-border/70 bg-neutral-900/50 hover:border-neutral-600'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                      {roleTag}
                    </Badge>
                    <div className="flex items-center gap-0.5">
                      <Button
                        size="xs"
                        variant="ghost"
                        className="h-5 px-1.5 text-[10px]"
                        data-testid={`constraint-node-snap-btn-${idx}`}
                        title="贴合当前地形高程"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (
                            snapConstraintNodeToTerrain(
                              store,
                              selection.constraintIndex,
                              idx,
                              sampleHeight,
                            )
                          ) {
                            studioToast.info(`节点 #${idx + 1} 已贴合当前地形高程`);
                          }
                        }}
                      >
                        <ArrowDownToLine className="size-2.5" />
                        贴合当前地形高程
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-5"
                        disabled={idx === 0}
                        title="上移节点"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateConstraint((c) => {
                            const a = c.nodes[idx - 1];
                            const b = c.nodes[idx];
                            if (!a || !b) return;
                            c.nodes[idx - 1] = b;
                            c.nodes[idx] = a;
                          }, '调整路径节点顺序');
                        }}
                      >
                        <ArrowUp className="size-3" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-5"
                        disabled={idx === constraint.nodes.length - 1}
                        title="下移节点"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateConstraint((c) => {
                            const a = c.nodes[idx];
                            const b = c.nodes[idx + 1];
                            if (!a || !b) return;
                            c.nodes[idx] = b;
                            c.nodes[idx + 1] = a;
                          }, '调整路径节点顺序');
                        }}
                      >
                        <ArrowDown className="size-3" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-5 text-red-300 hover:text-red-200"
                        disabled={constraint.nodes.length <= 1}
                        title="删除节点"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateConstraint((c) => void c.nodes.splice(idx, 1), '删除路径节点');
                        }}
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <NumberScrubber
                      label="X"
                      unit="m"
                      step={0.5}
                      value={node.xzM[0]}
                      onChange={(x) =>
                        updateNode(idx, (n) => void (n.xzM = [x, n.xzM[1]]), '移动路径节点')
                      }
                      onScrubStart={() => beginTx('移动路径节点')}
                      onScrubEnd={endTx}
                    />
                    <NumberScrubber
                      label="Z"
                      unit="m"
                      step={0.5}
                      value={node.xzM[1]}
                      onChange={(z) =>
                        updateNode(idx, (n) => void (n.xzM = [n.xzM[0], z]), '移动路径节点')
                      }
                      onScrubStart={() => beginTx('移动路径节点')}
                      onScrubEnd={endTx}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <NumberScrubber
                      label="高程 Y"
                      unit="m"
                      min={-200}
                      max={600}
                      step={0.2}
                      value={node.elevationM}
                      onChange={(y) =>
                        updateNode(idx, (n) => void (n.elevationM = y), '调整路径节点高程')
                      }
                      onScrubStart={() => beginTx('调整路径节点高程')}
                      onScrubEnd={endTx}
                    />
                    <NumberScrubber
                      label="半宽"
                      unit="m"
                      min={0.5}
                      max={120}
                      step={0.25}
                      value={node.halfWidthM}
                      onChange={(w) =>
                        updateNode(idx, (n) => void (n.halfWidthM = w), '调整路径节点半宽')
                      }
                      onScrubStart={() => beginTx('调整路径节点半宽')}
                      onScrubEnd={endTx}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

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
