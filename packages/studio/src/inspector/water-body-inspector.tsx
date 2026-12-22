import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Crosshair,
  Droplets,
  Mountain,
  Plus,
  Trash2,
  Waves,
} from 'lucide-react';
import type { EngineHost } from '@free-world/engine';
import type {
  DocumentStore,
  IslandWaterBody,
  LakeElevationMode,
  LakeShelfProfile,
  LakeWaterBody,
  RiverNode,
  RiverWaterBody,
  TerrainRecipe,
} from '@free-world/shared';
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
import {
  deleteWaterBody,
  detectRiverConfluence,
  resolveLakeEffectiveElevationM,
  reverseRiverDirection,
  updateWaterBodyById,
} from '../state/water-mutations';
import { SliderScrubberField, SwitchRow } from './inspector-utils';
import { SplinePointList } from './spline-point-list';
import type { StudioLogEntry, StudioSelection } from './types';
import { WaterOpticalFields } from './water-optical-fields';

export interface WaterBodyInspectorProps {
  store: DocumentStore;
  recipe: TerrainRecipe;
  engineHost?: EngineHost | undefined;
  selection: Extract<NonNullable<StudioSelection>, { kind: 'waterBody' }>;
  onSelect: (selection: StudioSelection) => void;
  onActivateSplineTool?: (() => void) | undefined;
  beginTx: (label: string) => void;
  endTx: () => void;
  onLog?: ((message: string, level?: StudioLogEntry['level']) => void) | undefined;
}

const SHELF_PROFILE_CN: Record<LakeShelfProfile, string> = {
  SandyBeach: '缓坡沙滩',
  AlpineTarn: '陡岸冰斗湖',
  TerracedFord: '阶梯浅滩',
};

export function WaterBodyInspector({
  store,
  recipe,
  engineHost,
  selection,
  onSelect,
  onActivateSplineTool,
  beginTx,
  endTx,
  onLog,
}: WaterBodyInspectorProps) {
  const body = recipe.waterBodies.find((b) => b.id === selection.waterBodyId);
  const sampleHeight = (x: number, z: number): number =>
    engineHost ? engineHost.sampleTerrainHeight(x, z) : 0;

  if (!body) {
    return (
      <div className="flex flex-col gap-2 p-3 text-xs text-muted-foreground">
        <span>当前选中的水体已不存在。</span>
        <Button size="xs" variant="outline" onClick={() => onSelect(null)}>
          返回节点选择
        </Button>
      </div>
    );
  }

  const removeCurrentBody = () => {
    deleteWaterBody(store, body.id);
    onSelect(null);
    studioToast.success(`已删除水体「${body.name}」`);
    onLog?.(`已删除水体「${body.name}」`, 'info');
  };

  if (body.kind === 'Lake') {
    const updateLake = (mutator: (l: LakeWaterBody) => void, label: string) =>
      updateWaterBodyById(
        store,
        body.id,
        (target) => {
          if (target.kind === 'Lake') mutator(target);
        },
        label,
      );
    const effectiveElev = resolveLakeEffectiveElevationM(body, sampleHeight);

    return (
      <div className="flex flex-col gap-3 p-3" data-testid="water-body-inspector-lake">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Droplets className="size-3.5 text-cyan-400" />
            <span className="text-xs font-semibold text-foreground">湖泊样条编辑器</span>
          </div>
          <Badge variant="secondary">湖泊</Badge>
        </div>

        <Button
          size="sm"
          variant="secondary"
          className="w-full justify-center"
          onClick={() => {
            onActivateSplineTool?.();
            studioToast.info('已切换至 3D 视口湖泊手柄编辑（支持垂直拖水位与 Alt+点击插点）');
          }}
        >
          <Crosshair className="size-3.5" />
          在 3D 视口中拖拽湖岸与水位手柄
        </Button>

        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-neutral-900/45 p-2.5">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">水体名称</span>
            <Input
              value={body.name}
              aria-label="湖泊名称"
              onChange={(e) => updateLake((l) => void (l.name = e.target.value), '重命名湖泊')}
            />
          </div>

          <SwitchRow
            label="启用该湖泊"
            checked={body.enabled}
            onCheckedChange={(checked) =>
              updateLake((l) => void (l.enabled = checked), '切换湖泊开关')
            }
          />

          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">水位确定方式</span>
            <Select<LakeElevationMode>
              value={body.elevationMode}
              onValueChange={(val) => {
                if (val) updateLake((l) => void (l.elevationMode = val), '切换湖泊水位模式');
              }}
            >
              <SelectTrigger aria-label="水位确定方式">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="AutoBasinFit">自动贴合洼地水位</SelectItem>
                <SelectItem value="Manual">手动指定水面高度</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <SliderScrubberField
            label={
              body.elevationMode === 'AutoBasinFit'
                ? `基准水面高度（自动拟合约 ${effectiveElev.toFixed(1)}m）`
                : '手动水面高度'
            }
            value={body.surfaceElevationM}
            min={-120}
            max={260}
            step={0.2}
            unit="m"
            onChange={(v) =>
              updateLake((l) => {
                l.elevationMode = 'Manual';
                l.surfaceElevationM = v;
              }, '调整湖泊水面高度')
            }
            onTransactionStart={() => beginTx('调整湖泊水面高度')}
            onTransactionEnd={endTx}
          />

          <SliderScrubberField
            label="最大水深"
            value={body.maxDepthM}
            min={0.3}
            max={40}
            step={0.2}
            unit="m"
            onChange={(v) => updateLake((l) => void (l.maxDepthM = v), '调整湖泊最大水深')}
            onTransactionStart={() => beginTx('调整湖泊最大水深')}
            onTransactionEnd={endTx}
          />

          <SliderScrubberField
            label="浅滩岸架宽度"
            value={body.shelfWidthM}
            min={1}
            max={60}
            step={0.5}
            unit="m"
            onChange={(v) => updateLake((l) => void (l.shelfWidthM = v), '调整湖泊岸架宽度')}
            onTransactionStart={() => beginTx('调整湖泊岸架宽度')}
            onTransactionEnd={endTx}
          />

          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">湖岸剖面类型</span>
            <Select<LakeShelfProfile>
              value={body.shelfProfile}
              onValueChange={(val) => {
                if (val) updateLake((l) => void (l.shelfProfile = val), '切换湖岸剖面类型');
              }}
            >
              <SelectTrigger aria-label="湖岸剖面类型">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(['SandyBeach', 'AlpineTarn', 'TerracedFord'] as const).map((prof) => (
                  <SelectItem key={prof} value={prof}>
                    {SHELF_PROFILE_CN[prof]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <SliderScrubberField
            label="下坡天然筑坝坡比"
            value={body.embankmentSlopeRatio}
            min={0.6}
            max={6}
            step={0.1}
            onChange={(v) =>
              updateLake((l) => void (l.embankmentSlopeRatio = v), '调整下坡筑坝坡比')
            }
            onTransactionStart={() => beginTx('调整下坡筑坝坡比')}
            onTransactionEnd={endTx}
          />
        </div>

        <WaterOpticalFields
          opticalPreset={body.opticalPreset}
          opticalOverride={body.opticalOverride}
          onPresetChange={(preset) =>
            updateLake((l) => void (l.opticalPreset = preset), '切换湖泊水质预设')
          }
          onOverrideChange={(override) =>
            updateLake((l) => void (l.opticalOverride = override), '调整湖泊光学覆盖')
          }
          beginTx={beginTx}
          endTx={endTx}
        />

        <Separator />

        <div className="text-[10.5px] text-muted-foreground">
          提示：在 3D 视口中按住 Alt + 点击闭合湖岸线段可直接插入中点。
        </div>

        <SplinePointList
          title="闭合湖岸控制点"
          points={body.pointsXzM}
          selectedPointIndex={selection.pointIndex}
          minPoints={3}
          step={0.5}
          accentColor="sky"
          onSelectPoint={(pointIndex) =>
            onSelect({
              kind: 'waterBody',
              waterBodyId: body.id,
              pointIndex,
              handlePart: 'center',
            })
          }
          onAddPoint={() => {
            const pts = body.pointsXzM;
            const last = pts.at(-1) ?? [0, 0];
            const first = pts[0] ?? [last[0] + 16, last[1]];
            const mid: [number, number] = [
              roundNum((last[0] + first[0]) * 0.5, 1),
              roundNum((last[1] + first[1]) * 0.5, 1),
            ];
            updateLake((l) => void l.pointsXzM.push(mid), '新增湖岸控制点');
            onSelect({
              kind: 'waterBody',
              waterBodyId: body.id,
              pointIndex: pts.length,
              handlePart: 'center',
            });
          }}
          onUpdatePoint={(idx, pt) =>
            updateLake((l) => void (l.pointsXzM[idx] = pt), '移动湖岸控制点')
          }
          onSwapPoints={(a, b) =>
            updateLake((l) => {
              const pa = l.pointsXzM[a];
              const pb = l.pointsXzM[b];
              if (!pa || !pb) return;
              l.pointsXzM[a] = pb;
              l.pointsXzM[b] = pa;
            }, '调整湖岸点顺序')
          }
          onDeletePoint={(idx) =>
            updateLake((l) => void l.pointsXzM.splice(idx, 1), '删除湖岸控制点')
          }
          onScrubStart={() => beginTx('移动湖岸控制点')}
          onScrubEnd={endTx}
        />

        <Button size="xs" variant="destructive" className="self-end" onClick={removeCurrentBody}>
          <Trash2 className="size-3" />
          删除该湖泊
        </Button>
      </div>
    );
  }

  if (body.kind === 'River') {
    const updateRiver = (mutator: (r: RiverWaterBody) => void, label: string) =>
      updateWaterBodyById(
        store,
        body.id,
        (target) => {
          if (target.kind === 'River') mutator(target);
        },
        label,
      );
    const confluence = detectRiverConfluence(body, recipe, sampleHeight);

    const updateNode = (idx: number, mutator: (n: RiverNode) => void, label: string) =>
      updateRiver((r) => {
        const node = r.nodes[idx];
        if (node) mutator(node);
      }, label);

    return (
      <div className="flex flex-col gap-3 p-3" data-testid="water-body-inspector-river">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Waves className="size-3.5 text-cyan-400" />
            <span className="text-xs font-semibold text-foreground">有向河流样条编辑器</span>
          </div>
          <Badge variant="secondary">河流</Badge>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-md border border-cyan-500/35 bg-cyan-950/20 px-2.5 py-1.5 text-[11px]">
          <span className="text-muted-foreground">下游汇流状态</span>
          {confluence ? (
            <Badge variant="success" data-testid="river-confluence-status-badge">
              已汇入：{confluence.targetName} ({confluence.targetElevationM.toFixed(1)}m)
            </Badge>
          ) : (
            <Badge variant="outline" data-testid="river-confluence-status-badge">
              自由河口（未汇入湖海）
            </Badge>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              onActivateSplineTool?.();
              studioToast.info('已切换至 3D 河流控制点与河宽侧翼拖拽模式');
            }}
          >
            <Crosshair className="size-3" />
            视口拖拽手柄
          </Button>
          <Button
            size="xs"
            variant="outline"
            data-testid="river-reverse-direction-btn"
            onClick={() => {
              if (reverseRiverDirection(store, body.id)) {
                studioToast.success('已反转河流上下游流向');
                onLog?.(`已反转河流「${body.name}」的上下游流向`, 'info');
              }
            }}
          >
            <ArrowLeftRight className="size-3" />
            反转上下游流向
          </Button>
        </div>

        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-neutral-900/45 p-2.5">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">河流名称</span>
            <Input
              value={body.name}
              aria-label="河流名称"
              onChange={(e) => updateRiver((r) => void (r.name = e.target.value), '重命名河流')}
            />
          </div>

          <SwitchRow
            label="启用该河流"
            checked={body.enabled}
            onCheckedChange={(checked) =>
              updateRiver((r) => void (r.enabled = checked), '切换河流开关')
            }
          />

          <SliderScrubberField
            label="最小顺流坡降"
            value={body.minHydraulicSlope}
            min={0.0002}
            max={0.08}
            step={0.0005}
            precision={4}
            onChange={(v) => updateRiver((r) => void (r.minHydraulicSlope = v), '调整最小顺流坡降')}
            onTransactionStart={() => beginTx('调整最小顺流坡降')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="河床基础下切深度"
            value={body.incisionDepthM}
            min={0}
            max={12}
            step={0.05}
            unit="m"
            onChange={(v) => updateRiver((r) => void (r.incisionDepthM = v), '调整河床基础下切')}
            onTransactionStart={() => beginTx('调整河床基础下切')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="两岸边坡过渡宽度"
            value={body.bankBlendM}
            min={0.5}
            max={80}
            step={0.5}
            unit="m"
            onChange={(v) => updateRiver((r) => void (r.bankBlendM = v), '调整河岸过渡宽度')}
            onTransactionStart={() => beginTx('调整河岸过渡宽度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="河岸缓坡坡比"
            value={body.bankSlopeRatio}
            min={1.2}
            max={8.0}
            step={0.1}
            onChange={(v) => updateRiver((r) => void (r.bankSlopeRatio = v), '调整河岸缓坡坡比')}
            onTransactionStart={() => beginTx('调整河岸缓坡坡比')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="入海冲积扇规模"
            value={body.alluvialFanScale}
            min={0}
            max={2.5}
            step={0.05}
            onChange={(v) =>
              updateRiver((r) => void (r.alluvialFanScale = v), '调整入海冲积扇规模')
            }
            onTransactionStart={() => beginTx('调整入海冲积扇规模')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="总体流速倍率"
            value={body.flowSpeedScale}
            min={0.1}
            max={3.5}
            step={0.05}
            onChange={(v) => updateRiver((r) => void (r.flowSpeedScale = v), '调整河流流速倍率')}
            onTransactionStart={() => beginTx('调整河流流速倍率')}
            onTransactionEnd={endTx}
          />
        </div>

        <WaterOpticalFields
          opticalPreset={body.opticalPreset}
          opticalOverride={body.opticalOverride}
          onPresetChange={(preset) =>
            updateRiver((r) => void (r.opticalPreset = preset), '切换河流水质预设')
          }
          onOverrideChange={(override) =>
            updateRiver((r) => void (r.opticalOverride = override), '调整河流光学覆盖')
          }
          beginTx={beginTx}
          endTx={endTx}
        />

        <Separator />

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-foreground">
              河道逐节点参数（上游 → 下游 · {body.nodes.length} 点）
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                const last = body.nodes.at(-1);
                const prev = body.nodes.at(-2);
                const dx = last && prev ? last.xzM[0] - prev.xzM[0] : 25;
                const dz = last && prev ? last.xzM[1] - prev.xzM[1] : 0;
                const nextNode: RiverNode = {
                  xzM: [
                    roundNum((last?.xzM[0] ?? 0) + dx * 0.65, 1),
                    roundNum((last?.xzM[1] ?? 0) + dz * 0.65, 1),
                  ],
                  halfWidthM: last?.halfWidthM ?? 6.5,
                  depthM: last?.depthM ?? 1.2,
                  elevationOffsetM: last?.elevationOffsetM ?? 0,
                };
                updateRiver((r) => void r.nodes.push(nextNode), '追加下游河流节点');
                onSelect({
                  kind: 'waterBody',
                  waterBodyId: body.id,
                  pointIndex: body.nodes.length,
                  handlePart: 'center',
                });
              }}
            >
              <Plus className="size-3" />+ 追加节点
            </Button>
          </div>

          <div className="flex flex-col gap-2">
            {body.nodes.map((node, idx) => {
              const isSelected = selection.pointIndex === idx;
              const roleTag =
                idx === 0 ? '源头' : idx === body.nodes.length - 1 ? '河口' : `#${idx + 1}`;
              return (
                <div
                  key={idx}
                  onClick={() =>
                    onSelect({
                      kind: 'waterBody',
                      waterBodyId: body.id,
                      pointIndex: idx,
                      handlePart: 'center',
                    })
                  }
                  className={`flex flex-col gap-1.5 rounded-md border p-2 transition-colors ${
                    isSelected
                      ? 'border-cyan-400/65 bg-cyan-500/12'
                      : 'border-border/70 bg-neutral-900/50 hover:border-neutral-600'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                      {roleTag}
                    </Badge>
                    <div className="flex items-center gap-0.5">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-5"
                        disabled={idx === 0}
                        title="上移节点"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateRiver((r) => {
                            const a = r.nodes[idx - 1];
                            const b = r.nodes[idx];
                            if (!a || !b) return;
                            r.nodes[idx - 1] = b;
                            r.nodes[idx] = a;
                          }, '调整河流节点顺序');
                        }}
                      >
                        <ArrowUp className="size-3" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-5"
                        disabled={idx === body.nodes.length - 1}
                        title="下移节点"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateRiver((r) => {
                            const a = r.nodes[idx];
                            const b = r.nodes[idx + 1];
                            if (!a || !b) return;
                            r.nodes[idx] = b;
                            r.nodes[idx + 1] = a;
                          }, '调整河流节点顺序');
                        }}
                      >
                        <ArrowDown className="size-3" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-5 text-red-300 hover:text-red-200"
                        disabled={body.nodes.length <= 2}
                        title="删除节点"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateRiver((r) => void r.nodes.splice(idx, 1), '删除河流节点');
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
                        updateNode(idx, (n) => void (n.xzM = [x, n.xzM[1]]), '调整河流节点坐标')
                      }
                      onScrubStart={() => beginTx('调整河流节点坐标')}
                      onScrubEnd={endTx}
                    />
                    <NumberScrubber
                      label="Z"
                      unit="m"
                      step={0.5}
                      value={node.xzM[1]}
                      onChange={(z) =>
                        updateNode(idx, (n) => void (n.xzM = [n.xzM[0], z]), '调整河流节点坐标')
                      }
                      onScrubStart={() => beginTx('调整河流节点坐标')}
                      onScrubEnd={endTx}
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    <NumberScrubber
                      label="半宽"
                      unit="m"
                      min={1}
                      max={60}
                      step={0.25}
                      value={node.halfWidthM}
                      onChange={(w) =>
                        updateNode(idx, (n) => void (n.halfWidthM = w), '调整河道半宽')
                      }
                      onScrubStart={() => beginTx('调整河道半宽')}
                      onScrubEnd={endTx}
                    />
                    <NumberScrubber
                      label="水深"
                      unit="m"
                      min={0.15}
                      max={15}
                      step={0.05}
                      value={node.depthM}
                      onChange={(d) => updateNode(idx, (n) => void (n.depthM = d), '调整主槽水深')}
                      onScrubStart={() => beginTx('调整主槽水深')}
                      onScrubEnd={endTx}
                    />
                    <NumberScrubber
                      label="微调"
                      unit="m"
                      min={-25}
                      max={25}
                      step={0.1}
                      value={node.elevationOffsetM}
                      onChange={(o) =>
                        updateNode(idx, (n) => void (n.elevationOffsetM = o), '微调节点高程偏移')
                      }
                      onScrubStart={() => beginTx('微调节点高程偏移')}
                      onScrubEnd={endTx}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <Button size="xs" variant="destructive" className="self-end" onClick={removeCurrentBody}>
          <Trash2 className="size-3" />
          删除该河流
        </Button>
      </div>
    );
  }

  const updateIsland = (mutator: (i: IslandWaterBody) => void, label: string) =>
    updateWaterBodyById(
      store,
      body.id,
      (target) => {
        if (target.kind === 'Island') mutator(target);
      },
      label,
    );

  return (
    <div className="flex flex-col gap-3 p-3" data-testid="water-body-inspector-island">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Mountain className="size-3.5 text-emerald-400" />
          <span className="text-xs font-semibold text-foreground">水中沙洲岛编辑器</span>
        </div>
        <Badge variant="secondary">沙洲岛</Badge>
      </div>

      <Button
        size="sm"
        variant="secondary"
        className="w-full justify-center"
        onClick={() => {
          onActivateSplineTool?.();
          studioToast.info('已切换至 3D 视口沙洲轮廓节点拖拽模式');
        }}
      >
        <Crosshair className="size-3.5" />
        在 3D 视口中拖拽沙洲轮廓
      </Button>

      <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-neutral-900/45 p-2.5">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">沙洲名称</span>
          <Input
            value={body.name}
            aria-label="沙洲名称"
            onChange={(e) => updateIsland((i) => void (i.name = e.target.value), '重命名沙洲岛')}
          />
        </div>

        <SwitchRow
          label="启用该沙洲岛"
          checked={body.enabled}
          onCheckedChange={(checked) =>
            updateIsland((i) => void (i.enabled = checked), '切换沙洲开关')
          }
        />

        <SliderScrubberField
          label="高出水面高度"
          value={body.crestAboveWaterM}
          min={0.1}
          max={25}
          step={0.1}
          unit="m"
          onChange={(v) =>
            updateIsland((i) => void (i.crestAboveWaterM = v), '调整沙洲高出水面高度')
          }
          onTransactionStart={() => beginTx('调整沙洲高出水面高度')}
          onTransactionEnd={endTx}
        />

        <SliderScrubberField
          label="入水缓坡宽度"
          value={body.shoreFalloffM}
          min={1}
          max={40}
          step={0.5}
          unit="m"
          onChange={(v) => updateIsland((i) => void (i.shoreFalloffM = v), '调整沙洲入水缓坡')}
          onTransactionStart={() => beginTx('调整沙洲入水缓坡')}
          onTransactionEnd={endTx}
        />
      </div>

      <Separator />

      <SplinePointList
        title="沙洲闭合轮廓点"
        points={body.pointsXzM}
        selectedPointIndex={selection.pointIndex}
        minPoints={3}
        step={0.5}
        accentColor="amber"
        onSelectPoint={(pointIndex) =>
          onSelect({
            kind: 'waterBody',
            waterBodyId: body.id,
            pointIndex,
            handlePart: 'center',
          })
        }
        onAddPoint={() => {
          const pts = body.pointsXzM;
          const last = pts.at(-1) ?? [0, 0];
          const first = pts[0] ?? [last[0] + 10, last[1]];
          updateIsland(
            (i) =>
              void i.pointsXzM.push([
                roundNum((last[0] + first[0]) * 0.5, 1),
                roundNum((last[1] + first[1]) * 0.5, 1),
              ]),
            '新增沙洲轮廓点',
          );
        }}
        onUpdatePoint={(idx, pt) =>
          updateIsland((i) => void (i.pointsXzM[idx] = pt), '移动沙洲轮廓点')
        }
        onSwapPoints={(a, b) =>
          updateIsland((i) => {
            const pa = i.pointsXzM[a];
            const pb = i.pointsXzM[b];
            if (!pa || !pb) return;
            i.pointsXzM[a] = pb;
            i.pointsXzM[b] = pa;
          }, '调整沙洲轮廓点顺序')
        }
        onDeletePoint={(idx) =>
          updateIsland((i) => void i.pointsXzM.splice(idx, 1), '删除沙洲轮廓点')
        }
        onScrubStart={() => beginTx('移动沙洲轮廓点')}
        onScrubEnd={endTx}
      />

      <Button size="xs" variant="destructive" className="self-end" onClick={removeCurrentBody}>
        <Trash2 className="size-3" />
        删除该沙洲岛
      </Button>
    </div>
  );
}
