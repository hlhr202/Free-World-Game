import { useEffect, useState } from 'react';
import { Loader2, Plus, RefreshCw, Route, Trash2 } from 'lucide-react';
import type { TerrainBuildState } from '@free-world/engine';
import type { TerrainConstraint, TerrainRecipe } from '@free-world/shared';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  Button,
  NumberScrubber,
  Switch,
} from '@free-world/ui';
import { roundNum } from '../state/level-actions';
import { SliderScrubberField, useDocumentState } from './inspector-utils';
import { TerrainLandformErosionPanels } from './terrain-landform-panel';
import { TerrainMaterialPanel } from './terrain-material-panel';
import { TerrainSkyPanel } from './terrain-sky-panel';
import { TerrainWaterPanel } from './terrain-water-panel';
import type { StudioInspectorProps } from './types';

const CONSTRAINT_TYPE_CN: Record<TerrainConstraint['kind'], string> = {
  Road: '道路',
  Platform: '平台',
  Flatten: '平整区',
};

export function TerrainEnvInspector({
  store,
  engineHost,
  selection,
  onSelect,
  onTabChange,
  onFocusSelection,
  onActivateSplineTool,
  waterCreationMode,
  onStartWaterCreation,
  onCreateWaterInFront,
  onLog,
}: StudioInspectorProps) {
  const state = useDocumentState(store);
  const recipeCat = state.getEffectiveState('terrainRecipe');
  const recipe = recipeCat.recipes[recipeCat.activeRecipe] ?? Object.values(recipeCat.recipes)[0];

  const [autoRebuild, setAutoRebuild] = useState<boolean>(
    () => engineHost?.isAutoTerrainRebuildEnabled() ?? true,
  );
  const [buildState, setBuildState] = useState<TerrainBuildState>(
    () =>
      engineHost?.getTerrainBuildState() ?? {
        status: 'idle',
        lastBuildTimeMs: null,
        error: null,
      },
  );

  useEffect(() => {
    if (!engineHost) {
      return undefined;
    }
    setAutoRebuild(engineHost.isAutoTerrainRebuildEnabled());
    return engineHost.subscribeTerrainBuildState((next) => setBuildState(next));
  }, [engineHost]);

  const beginTx = (label: string) => {
    if (!store.getState().activeTransaction) store.getState().beginTransaction(label);
  };
  const endTx = () => {
    if (store.getState().activeTransaction) store.getState().commitTransaction();
  };

  const updateRecipe = (mutator: (r: TerrainRecipe) => void, label: string) => {
    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        const target = draft.recipes[draft.activeRecipe] ?? Object.values(draft.recipes)[0];
        if (target) mutator(target);
      },
      label,
    );
  };

  if (!recipe) {
    return <div className="p-3 text-xs text-muted-foreground">未找到生效的地形生成配方。</div>;
  }

  const carveIdx = recipe.operators.findIndex((o) => o.kind === 'GameplayCarve');
  const carveOp = carveIdx >= 0 ? recipe.operators[carveIdx] : undefined;

  const addConstraint = (kind: TerrainConstraint['kind']) => {
    const nextIdx = recipe.constraints.length;
    const prefix = kind === 'Road' ? 'road' : 'flatten_zone';
    const nextId = `${prefix}_${nextIdx + 1}`;
    const rawPts: ReadonlyArray<readonly [number, number]> =
      kind === 'Road'
        ? [
            [-60, -40],
            [0, 0],
            [60, 40],
          ]
        : [
            [-20, -20],
            [20, 20],
          ];
    const halfWidthM = kind === 'Road' ? 5.5 : 16;
    const nodes = rawPts.map(([x, z]) => ({
      xzM: [x, z] as [number, number],
      elevationM: roundNum(engineHost ? engineHost.sampleTerrainHeight(x, z) : 0, 2),
      halfWidthM,
    }));
    updateRecipe(
      (r) =>
        void r.constraints.push({
          id: nextId,
          kind,
          nodes,
          blendM: kind === 'Road' ? 4.5 : 8,
          cutSlopeRatio: 2.7,
          fillSlopeRatio: 2.3,
          roundingM: 8.0,
        }),
      kind === 'Road' ? '新增地形道路' : '新增平整场地',
    );
    onSelect({ kind: 'constraint', constraintIndex: nextIdx, pointIndex: 0, handlePart: 'center' });
    onActivateSplineTool?.();
    onLog?.(`已创建${CONSTRAINT_TYPE_CN[kind]}「${nextId}」`, 'success');
  };

  return (
    <div className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-neutral-900/75 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">地形实时更新</span>
          {buildState.status === 'building' ? (
            <Badge data-testid="terrain-build-status-badge" variant="warning">
              <Loader2 className="size-3 animate-spin" />
              正在生成地形...
            </Badge>
          ) : buildState.status === 'error' ? (
            <Badge
              data-testid="terrain-build-status-badge"
              variant="destructive"
              title={buildState.error ?? undefined}
            >
              生成出错
            </Badge>
          ) : (
            <Badge data-testid="terrain-build-status-badge" variant="success">
              {buildState.lastBuildTimeMs !== null
                ? `已就绪 (${Math.round(buildState.lastBuildTimeMs)} ms)`
                : '已就绪'}
            </Badge>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
            <Switch
              checked={autoRebuild}
              onCheckedChange={(checked) => {
                setAutoRebuild(checked);
                engineHost?.setAutoTerrainRebuild(checked);
              }}
            />
            <span>自动后台更新</span>
          </label>
          <Button
            size="xs"
            variant="secondary"
            disabled={buildState.status === 'building'}
            onClick={() => {
              void engineHost?.rebuildTerrainNow();
              onLog?.('已手动触发地形重新生成', 'info');
            }}
          >
            <RefreshCw className="size-3" />
            立即重新生成
          </Button>
        </div>
      </div>

      <Accordion
        type="multiple"
        defaultValue={['water', 'landform', 'erosion', 'roads', 'material-foliage', 'sky-clouds']}
      >
        <TerrainWaterPanel
          store={store}
          recipe={recipe}
          engineHost={engineHost}
          selection={selection}
          onSelect={onSelect}
          onTabChange={onTabChange}
          onFocusSelection={onFocusSelection}
          onActivateSplineTool={onActivateSplineTool}
          waterCreationMode={waterCreationMode}
          onStartWaterCreation={onStartWaterCreation}
          onCreateWaterInFront={onCreateWaterInFront}
          beginTx={beginTx}
          endTx={endTx}
          onLog={onLog}
        />

        <TerrainLandformErosionPanels
          recipe={recipe}
          selection={selection}
          onSelect={onSelect}
          onTabChange={onTabChange}
          updateRecipe={updateRecipe}
          beginTx={beginTx}
          endTx={endTx}
        />

        <AccordionItem value="roads">
          <AccordionTrigger>
            <span className="flex items-center gap-1.5">
              <Route className="size-3.5 text-amber-400" />
              <span>道路与场地平整 ({recipe.constraints.length})</span>
            </span>
          </AccordionTrigger>
          <AccordionContent contentClassName="flex flex-col gap-2.5">
            {carveOp?.kind === 'GameplayCarve' && (
              <SliderScrubberField
                label="场地边缘柔化半径"
                value={carveOp.config.smoothingM}
                min={0}
                max={20}
                step={0.2}
                unit="m"
                onChange={(v) =>
                  updateRecipe((r) => {
                    const op = r.operators[carveIdx];
                    if (op?.kind === 'GameplayCarve') op.config.smoothingM = v;
                  }, '调整场地柔化半径')
                }
                onTransactionStart={() => beginTx('调整场地柔化半径')}
                onTransactionEnd={endTx}
              />
            )}

            <div className="grid grid-cols-2 gap-1.5">
              <Button size="xs" variant="secondary" onClick={() => addConstraint('Road')}>
                <Plus className="size-3" />+ 新增道路
              </Button>
              <Button size="xs" variant="outline" onClick={() => addConstraint('Flatten')}>
                <Plus className="size-3" />+ 新增平整区
              </Button>
            </div>

            {recipe.constraints.length === 0 ? (
              <div className="rounded-md border border-dashed border-border p-3 text-center text-[11px] text-muted-foreground">
                暂无道路或平整场地，点击上方按钮添加。
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {recipe.constraints.map((c, idx) => {
                  const active =
                    selection?.kind === 'constraint' && selection.constraintIndex === idx;
                  return (
                    <div
                      key={`${c.id}-${idx}`}
                      className={`flex flex-col gap-2 rounded-md border p-2 transition-colors ${
                        active
                          ? 'border-amber-400/65 bg-amber-500/10'
                          : 'border-border/70 bg-neutral-900/45'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            onSelect({ kind: 'constraint', constraintIndex: idx, pointIndex: 0 });
                            onActivateSplineTool?.();
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                        >
                          <Badge variant="outline" className="h-4 px-1 text-[10px]">
                            {CONSTRAINT_TYPE_CN[c.kind]}
                          </Badge>
                          <span className="truncate text-xs font-medium text-foreground">
                            {c.id}
                          </span>
                        </button>
                        <div className="flex items-center gap-1">
                          <Button
                            size="xs"
                            variant="ghost"
                            data-testid={`constraint-edit-nodes-btn-${idx}`}
                            onClick={() => {
                              onSelect({
                                kind: 'constraint',
                                constraintIndex: idx,
                                pointIndex: 0,
                                handlePart: 'center',
                              });
                              onTabChange('node');
                            }}
                          >
                            节点 ({c.nodes.length})
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-6 text-red-300 hover:text-red-200"
                            title="删除"
                            onClick={() =>
                              updateRecipe(
                                (r) => void r.constraints.splice(idx, 1),
                                '删除道路或平整场地',
                              )
                            }
                          >
                            <Trash2 className="size-3" />
                          </Button>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-1.5">
                        <NumberScrubber
                          label="融合"
                          unit="m"
                          min={0}
                          max={80}
                          step={0.5}
                          value={c.blendM}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              if (r.constraints[idx]) r.constraints[idx].blendM = v;
                            }, '调整路肩融合宽度')
                          }
                          onScrubStart={() => beginTx('调整路肩融合宽度')}
                          onScrubEnd={endTx}
                        />
                        <NumberScrubber
                          label="挖坡"
                          min={0.5}
                          max={8}
                          step={0.1}
                          value={c.cutSlopeRatio}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              if (r.constraints[idx]) r.constraints[idx].cutSlopeRatio = v;
                            }, '调整挖方切坡坡比')
                          }
                          onScrubStart={() => beginTx('调整挖方切坡坡比')}
                          onScrubEnd={endTx}
                        />
                        <NumberScrubber
                          label="圆角"
                          unit="m"
                          min={0}
                          max={40}
                          step={0.5}
                          value={c.roundingM}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              if (r.constraints[idx]) r.constraints[idx].roundingM = v;
                            }, '调整边坡圆角宽度')
                          }
                          onScrubStart={() => beginTx('调整边坡圆角宽度')}
                          onScrubEnd={endTx}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </AccordionContent>
        </AccordionItem>

        <TerrainMaterialPanel store={store} />
        <TerrainSkyPanel store={store} engineHost={engineHost} />
      </Accordion>
    </div>
  );
}
