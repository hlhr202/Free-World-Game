import { Dices, Droplets, Mountain, Plus, Trash2 } from 'lucide-react';
import type { TerrainRecipe } from '@free-world/shared';
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  NumberScrubber,
  studioToast,
} from '@free-world/ui';
import { SliderScrubberField } from './inspector-utils';
import type { StudioInspectorTab, StudioSelection } from './types';

export interface TerrainLandformErosionPanelsProps {
  recipe: TerrainRecipe;
  selection: StudioSelection;
  onSelect: (selection: StudioSelection) => void;
  onTabChange: (tab: StudioInspectorTab) => void;
  updateRecipe: (mutator: (r: TerrainRecipe) => void, label: string) => void;
  beginTx: (label: string) => void;
  endTx: () => void;
}

export function TerrainLandformErosionPanels({
  recipe,
  selection,
  onSelect,
  onTabChange,
  updateRecipe,
  beginTx,
  endTx,
}: TerrainLandformErosionPanelsProps) {
  const baseIdx = recipe.operators.findIndex((o) => o.kind === 'BaseLandform');
  const warpIdx = recipe.operators.findIndex((o) => o.kind === 'DomainWarp');
  const mtnIdx = recipe.operators.findIndex((o) => o.kind === 'DirectionalMountainMask');
  const ridgeIdx = recipe.operators.findIndex((o) => o.kind === 'MaskedRidges');
  const erosionIdx = recipe.operators.findIndex((o) => o.kind === 'DeterministicErosion');
  const surfaceIdx = recipe.operators.findIndex((o) => o.kind === 'SurfaceClassification');

  const baseOp = baseIdx >= 0 ? recipe.operators[baseIdx] : undefined;
  const warpOp = warpIdx >= 0 ? recipe.operators[warpIdx] : undefined;
  const mtnOp = mtnIdx >= 0 ? recipe.operators[mtnIdx] : undefined;
  const ridgeOp = ridgeIdx >= 0 ? recipe.operators[ridgeIdx] : undefined;
  const erosionOp = erosionIdx >= 0 ? recipe.operators[erosionIdx] : undefined;
  const surfaceOp = surfaceIdx >= 0 ? recipe.operators[surfaceIdx] : undefined;

  return (
    <>
      <AccordionItem value="landform">
        <AccordionTrigger>
          <span className="flex items-center gap-1.5">
            <Mountain className="size-3.5 text-sky-400" />
            <span>基础地貌与山脉走向</span>
          </span>
        </AccordionTrigger>
        <AccordionContent contentClassName="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-muted-foreground">随机种子</span>
            <div className="flex items-center gap-1.5">
              <NumberScrubber
                value={recipe.rootSeed}
                min={0}
                max={4294967295}
                step={1}
                precision={0}
                ariaLabel="地形随机种子"
                className="w-32"
                onChange={(v) =>
                  updateRecipe(
                    (r) => void (r.rootSeed = Math.max(0, Math.round(v))),
                    '修改地形随机种子',
                  )
                }
              />
              <Button
                size="xs"
                variant="outline"
                title="随机更换地形种子"
                onClick={() => {
                  const seed = Math.floor(Math.random() * 1_000_000_000);
                  updateRecipe((r) => void (r.rootSeed = seed), '随机更换地形种子');
                }}
              >
                <Dices className="size-3" />
                换种
              </Button>
            </div>
          </div>

          {baseOp?.kind === 'BaseLandform' && (
            <>
              <SliderScrubberField
                label="基础海拔"
                value={baseOp.config.baseHeightM}
                min={-120}
                max={200}
                step={1}
                unit="m"
                onChange={(v) =>
                  updateRecipe((r) => {
                    const op = r.operators[baseIdx];
                    if (op?.kind === 'BaseLandform') op.config.baseHeightM = v;
                  }, '调整基础海拔')
                }
                onTransactionStart={() => beginTx('调整基础海拔')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="地貌起伏幅度"
                value={baseOp.config.amplitudeM}
                min={0}
                max={250}
                step={1}
                unit="m"
                onChange={(v) =>
                  updateRecipe((r) => {
                    const op = r.operators[baseIdx];
                    if (op?.kind === 'BaseLandform') op.config.amplitudeM = v;
                  }, '调整地貌起伏幅度')
                }
                onTransactionStart={() => beginTx('调整地貌起伏幅度')}
                onTransactionEnd={endTx}
              />
            </>
          )}

          {warpOp?.kind === 'DomainWarp' && (
            <>
              <SliderScrubberField
                label="空间扭曲波长"
                value={warpOp.config.wavelengthM}
                min={50}
                max={2400}
                step={10}
                unit="m"
                onChange={(v) =>
                  updateRecipe((r) => {
                    const op = r.operators[warpIdx];
                    if (op?.kind === 'DomainWarp') op.config.wavelengthM = v;
                  }, '调整扭曲波长')
                }
                onTransactionStart={() => beginTx('调整扭曲波长')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="空间扭曲幅度"
                value={warpOp.config.amplitudeM}
                min={0}
                max={300}
                step={2}
                unit="m"
                onChange={(v) =>
                  updateRecipe((r) => {
                    const op = r.operators[warpIdx];
                    if (op?.kind === 'DomainWarp') op.config.amplitudeM = v;
                  }, '调整扭曲幅度')
                }
                onTransactionStart={() => beginTx('调整扭曲幅度')}
                onTransactionEnd={endTx}
              />
            </>
          )}

          {ridgeOp?.kind === 'MaskedRidges' && (
            <>
              <SliderScrubberField
                label="山峰脊线总高度"
                value={ridgeOp.config.amplitudeM}
                min={0}
                max={500}
                step={2}
                unit="m"
                onChange={(v) =>
                  updateRecipe((r) => {
                    const op = r.operators[ridgeIdx];
                    if (op?.kind === 'MaskedRidges') op.config.amplitudeM = v;
                  }, '调整山峰脊线高度')
                }
                onTransactionStart={() => beginTx('调整山峰脊线高度')}
                onTransactionEnd={endTx}
              />
              {ridgeOp.config.bands[0] && (
                <SliderScrubberField
                  label="主山脉脊线锐度"
                  value={ridgeOp.config.bands[0].sharpness}
                  min={0.2}
                  max={4}
                  step={0.05}
                  onChange={(v) =>
                    updateRecipe((r) => {
                      const op = r.operators[ridgeIdx];
                      if (op?.kind === 'MaskedRidges' && op.config.bands[0]) {
                        op.config.bands[0].sharpness = v;
                      }
                    }, '调整脊线锐度')
                  }
                  onTransactionStart={() => beginTx('调整脊线锐度')}
                  onTransactionEnd={endTx}
                />
              )}
            </>
          )}

          {mtnOp?.kind === 'DirectionalMountainMask' && (
            <div className="flex flex-col gap-1.5 pt-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-foreground">
                  山脉走势折线 ({mtnOp.config.chains.length})
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const nextIdx = mtnOp.config.chains.length;
                    updateRecipe((r) => {
                      const op = r.operators[mtnIdx];
                      if (op?.kind === 'DirectionalMountainMask') {
                        op.config.chains.push({
                          anchorsXzM: [
                            [-260, 420],
                            [0, 480],
                            [260, 420],
                          ],
                          widthM: 50,
                          falloffM: 340,
                          strength: 0.9,
                        });
                      }
                    }, '新增山脉链');
                    onSelect({ kind: 'mountainChain', operatorIndex: mtnIdx, chainIndex: nextIdx });
                    onTabChange('node');
                  }}
                >
                  <Plus className="size-3" />+ 新增山脉链
                </Button>
              </div>

              <div className="flex flex-col gap-1">
                {mtnOp.config.chains.map((chain, cIdx) => {
                  const active =
                    selection?.kind === 'mountainChain' &&
                    selection.operatorIndex === mtnIdx &&
                    selection.chainIndex === cIdx;
                  return (
                    <div
                      key={cIdx}
                      onClick={() => {
                        onSelect({
                          kind: 'mountainChain',
                          operatorIndex: mtnIdx,
                          chainIndex: cIdx,
                        });
                        onTabChange('node');
                      }}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-xs transition-colors ${
                        active
                          ? 'border-sky-400/60 bg-sky-500/12'
                          : 'border-border/70 bg-neutral-900/45 hover:border-neutral-600'
                      }`}
                    >
                      <span className="truncate">
                        山脉链 #{cIdx + 1}（{chain.anchorsXzM.length} 节点 · 宽 {chain.widthM}m）
                      </span>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-5 text-red-300 hover:text-red-200"
                        title="删除山脉链"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateRecipe((r) => {
                            const op = r.operators[mtnIdx];
                            if (op?.kind === 'DirectionalMountainMask') {
                              op.config.chains.splice(cIdx, 1);
                            }
                          }, '删除山脉链');
                          studioToast.info(`已删除山脉链 #${cIdx + 1}`);
                        }}
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </AccordionContent>
      </AccordionItem>

      <AccordionItem value="erosion">
        <AccordionTrigger>
          <span className="flex items-center gap-1.5">
            <Droplets className="size-3.5 text-cyan-400" />
            <span>热力与流水侵蚀</span>
          </span>
        </AccordionTrigger>
        <AccordionContent contentClassName="flex flex-col gap-2.5">
          {erosionOp?.kind === 'DeterministicErosion' && (
            <>
              <SliderScrubberField
                label="侵蚀迭代轮数"
                value={erosionOp.config.iterations}
                min={0}
                max={128}
                step={1}
                precision={0}
                unit="轮"
                onChange={(v) =>
                  updateRecipe((r) => {
                    const rounds = Math.max(0, Math.round(v));
                    const op = r.operators[erosionIdx];
                    if (op?.kind === 'DeterministicErosion') op.config.iterations = rounds;
                    if (r.budgets.maxErosionIterations < rounds) {
                      r.budgets.maxErosionIterations = rounds;
                    }
                  }, '调整侵蚀迭代轮数')
                }
                onTransactionStart={() => beginTx('调整侵蚀迭代轮数')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="热力崩塌速率"
                value={erosionOp.config.thermalRate}
                min={0}
                max={1}
                step={0.01}
                onChange={(v) =>
                  updateRecipe((r) => {
                    const op = r.operators[erosionIdx];
                    if (op?.kind === 'DeterministicErosion') op.config.thermalRate = v;
                  }, '调整热力崩塌速率')
                }
                onTransactionStart={() => beginTx('调整热力崩塌速率')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="流水下切速率"
                value={erosionOp.config.incisionRate}
                min={0}
                max={1}
                step={0.01}
                onChange={(v) =>
                  updateRecipe((r) => {
                    const op = r.operators[erosionIdx];
                    if (op?.kind === 'DeterministicErosion') op.config.incisionRate = v;
                  }, '调整流水下切速率')
                }
                onTransactionStart={() => beginTx('调整流水下切速率')}
                onTransactionEnd={endTx}
              />
            </>
          )}

          {surfaceOp?.kind === 'SurfaceClassification' && (
            <>
              <SliderScrubberField
                label="地表湿润偏置"
                value={surfaceOp.config.moistureBias}
                min={-1}
                max={1}
                step={0.02}
                onChange={(v) =>
                  updateRecipe((r) => {
                    const op = r.operators[surfaceIdx];
                    if (op?.kind === 'SurfaceClassification') op.config.moistureBias = v;
                  }, '调整地表湿润偏置')
                }
                onTransactionStart={() => beginTx('调整地表湿润偏置')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="坡面暴露裸岩偏置"
                value={surfaceOp.config.exposureBias}
                min={-1}
                max={1}
                step={0.02}
                onChange={(v) =>
                  updateRecipe((r) => {
                    const op = r.operators[surfaceIdx];
                    if (op?.kind === 'SurfaceClassification') op.config.exposureBias = v;
                  }, '调整坡面暴露偏置')
                }
                onTransactionStart={() => beginTx('调整坡面暴露偏置')}
                onTransactionEnd={endTx}
              />
            </>
          )}
        </AccordionContent>
      </AccordionItem>
    </>
  );
}
