import { useState } from 'react';
import {
  Copy,
  Droplets,
  Eye,
  EyeOff,
  Mountain,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Waves,
} from 'lucide-react';
import type { EngineHost } from '@free-world/engine';
import type { DocumentStore, TerrainRecipe, WaterBody } from '@free-world/shared';
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  Button,
  Input,
  Separator,
  studioToast,
} from '@free-world/ui';
import {
  clearAllWaterBodies,
  deleteWaterBody,
  duplicateWaterBody,
  renameWaterBody,
  restoreShowcaseWaterBodies,
  toggleWaterBodyEnabled,
  updateActiveOceanConfig,
} from '../state/water-mutations';
import { SliderScrubberField, SwitchRow } from './inspector-utils';
import type {
  StudioInspectorTab,
  StudioLogEntry,
  StudioSelection,
  WaterCreationMode,
} from './types';
import { WaterOpticalFields } from './water-optical-fields';

const WATER_KIND_LABEL_CN: Record<WaterBody['kind'], string> = {
  Lake: '湖泊',
  River: '河流',
  Island: '沙洲岛',
};

export interface TerrainWaterPanelProps {
  store: DocumentStore;
  recipe: TerrainRecipe;
  engineHost?: EngineHost | undefined;
  selection: StudioSelection;
  onSelect: (selection: StudioSelection) => void;
  onTabChange: (tab: StudioInspectorTab) => void;
  onFocusSelection?: ((override?: StudioSelection) => void) | undefined;
  onActivateSplineTool?: (() => void) | undefined;
  waterCreationMode?: WaterCreationMode | undefined;
  onStartWaterCreation?: ((mode: WaterCreationMode) => void) | undefined;
  onCreateWaterInFront?: ((kind: 'Lake' | 'Island') => void) | undefined;
  beginTx: (label: string) => void;
  endTx: () => void;
  onLog?: ((message: string, level?: StudioLogEntry['level']) => void) | undefined;
}

export function TerrainWaterPanel({
  store,
  recipe,
  selection,
  onSelect,
  onTabChange,
  onFocusSelection,
  onActivateSplineTool,
  waterCreationMode,
  onStartWaterCreation,
  onCreateWaterInFront,
  beginTx,
  endTx,
  onLog,
}: TerrainWaterPanelProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const ocean = recipe.ocean;
  const oceanFocused = selection?.kind === 'world' && selection.section === 'water';

  const commitRename = (bodyId: string) => {
    renameWaterBody(store, bodyId, renameDraft);
    setRenamingId(null);
  };

  return (
    <AccordionItem value="water">
      <AccordionTrigger data-testid="terrain-water-accordion-trigger">
        <span className="flex items-center gap-1.5">
          <Waves className="size-3.5 text-cyan-400" />
          <span>水文与海洋湖河 ({recipe.waterBodies.length})</span>
        </span>
      </AccordionTrigger>
      <AccordionContent contentClassName="flex flex-col gap-3">
        <div
          data-testid="studio-ocean-config-card"
          onClick={() => {
            if (!oceanFocused) onSelect({ kind: 'world', section: 'water' });
          }}
          className={`flex flex-col gap-2 rounded-md border p-2 transition-colors ${
            oceanFocused
              ? 'border-cyan-400/70 bg-cyan-500/10'
              : 'border-border/75 bg-neutral-900/50 hover:border-cyan-500/40'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-cyan-200">环岛无尽海洋</span>
            <Badge
              variant={ocean.enabled ? 'success' : 'outline'}
              className="h-4 px-1.5 text-[10px]"
            >
              {ocean.enabled ? '海岛模式' : '纯内陆地图'}
            </Badge>
          </div>

          <SwitchRow
            label="启用环岛海洋"
            description="关闭后切换为无海洋与无海岸沙滩的纯内陆地形"
            checked={ocean.enabled}
            onCheckedChange={(enabled) => {
              updateActiveOceanConfig(store, (o) => void (o.enabled = enabled), '切换环岛海洋开关');
              onLog?.(enabled ? '已启用环岛海洋' : '已关闭环岛海洋（纯内陆模式）', 'info');
            }}
          />

          {ocean.enabled && (
            <>
              <SliderScrubberField
                label="海平面高度"
                value={ocean.seaLevelM}
                min={-120}
                max={120}
                step={0.5}
                unit="m"
                onChange={(v) =>
                  updateActiveOceanConfig(store, (o) => void (o.seaLevelM = v), '调整海平面高度')
                }
                onTransactionStart={() => beginTx('调整海平面高度')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="远海空气墙半径"
                description="选中海洋卡片时在三维视口显示虚线边界框"
                value={ocean.airWallHalfExtentM}
                min={160}
                max={792}
                step={2}
                unit="m"
                onChange={(v) =>
                  updateActiveOceanConfig(
                    store,
                    (o) => void (o.airWallHalfExtentM = v),
                    '调整远海空气墙半径',
                  )
                }
                onTransactionStart={() => beginTx('调整远海空气墙半径')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="海岸沙滩宽度"
                value={ocean.coastalBeachWidthM}
                min={0}
                max={60}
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
              <SliderScrubberField
                label="外海波浪振幅倍率"
                value={ocean.waveAmplitudeScale}
                min={0}
                max={3}
                step={0.05}
                onChange={(v) =>
                  updateActiveOceanConfig(
                    store,
                    (o) => void (o.waveAmplitudeScale = v),
                    '调整外海波浪倍率',
                  )
                }
                onTransactionStart={() => beginTx('调整外海波浪倍率')}
                onTransactionEnd={endTx}
              />

              <WaterOpticalFields
                opticalPreset={ocean.opticalPreset}
                opticalOverride={ocean.opticalOverride}
                onPresetChange={(preset) =>
                  updateActiveOceanConfig(
                    store,
                    (o) => void (o.opticalPreset = preset),
                    '切换海洋水质预设',
                  )
                }
                onOverrideChange={(override) =>
                  updateActiveOceanConfig(
                    store,
                    (o) => void (o.opticalOverride = override),
                    '修改海洋自定义光学参数',
                  )
                }
                beginTx={beginTx}
                endTx={endTx}
              />
            </>
          )}
        </div>

        <Separator />

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-foreground">水体交互创建工具</span>
            {waterCreationMode && (
              <Button
                size="xs"
                variant="ghost"
                className="h-5 px-1.5 text-[10px] text-amber-300"
                onClick={() => onStartWaterCreation?.(null)}
              >
                退出绘制
              </Button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <Button
              size="xs"
              data-testid="studio-add-lake-btn"
              variant={waterCreationMode === 'lake-polygon' ? 'active' : 'secondary'}
              onClick={() => {
                if (onCreateWaterInFront) {
                  onCreateWaterInFront('Lake');
                } else {
                  onStartWaterCreation?.(
                    waterCreationMode === 'lake-polygon' ? null : 'lake-polygon',
                  );
                }
              }}
            >
              <Plus className="size-3" />+ 新增湖泊
            </Button>

            <Button
              size="xs"
              data-testid="studio-draw-lake-polygon-btn"
              variant={waterCreationMode === 'lake-polygon' ? 'active' : 'outline'}
              onClick={() =>
                onStartWaterCreation?.(waterCreationMode === 'lake-polygon' ? null : 'lake-polygon')
              }
            >
              <Droplets className="size-3" />
              点选围湖 (3+点)
            </Button>

            <Button
              size="xs"
              data-testid="studio-draw-river-btn"
              variant={waterCreationMode === 'river-draw' ? 'active' : 'secondary'}
              onClick={() =>
                onStartWaterCreation?.(waterCreationMode === 'river-draw' ? null : 'river-draw')
              }
            >
              <Waves className="size-3" />+ 手绘河流
            </Button>

            <Button
              size="xs"
              data-testid="studio-spring-valley-river-btn"
              variant={waterCreationMode === 'spring-valley' ? 'active' : 'secondary'}
              onClick={() =>
                onStartWaterCreation?.(
                  waterCreationMode === 'spring-valley' ? null : 'spring-valley',
                )
              }
            >
              <Sparkles className="size-3 text-cyan-300" />+ 泉眼顺谷自动建河
            </Button>

            <Button
              size="xs"
              data-testid="studio-add-island-btn"
              variant={waterCreationMode === 'island-place' ? 'active' : 'outline'}
              className="col-span-2"
              onClick={() => {
                if (onStartWaterCreation) {
                  onStartWaterCreation(
                    waterCreationMode === 'island-place' ? null : 'island-place',
                  );
                } else {
                  onCreateWaterInFront?.('Island');
                }
              }}
            >
              <Mountain className="size-3" />+ 水中沙洲岛
            </Button>
          </div>
        </div>

        <Separator />

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold text-foreground">
              内陆水体列表 ({recipe.waterBodies.length})
            </span>
            <div className="flex items-center gap-1">
              <Button
                size="xs"
                variant="ghost"
                className="h-5 px-1.5 text-[10px]"
                title="恢复内置示范湖河"
                onClick={() => {
                  restoreShowcaseWaterBodies(store);
                  studioToast.success('已恢复默认示范水系');
                  onLog?.('已恢复默认示范水系', 'info');
                }}
              >
                <RotateCcw className="size-2.5" />
                恢复示范
              </Button>
              <Button
                size="xs"
                variant="ghost"
                className="h-5 px-1.5 text-[10px] text-red-300 hover:text-red-200"
                disabled={recipe.waterBodies.length === 0}
                onClick={() => {
                  clearAllWaterBodies(store);
                  if (selection?.kind === 'waterBody') onSelect(null);
                  studioToast.info('已清空全部内陆水体');
                  onLog?.('已清空全部内陆水体', 'warning');
                }}
              >
                清空
              </Button>
            </div>
          </div>

          {recipe.waterBodies.length === 0 ? (
            <div className="rounded-md border border-dashed border-border p-3 text-center text-[11px] text-muted-foreground">
              暂无内陆湖河，点击上方工具即可创建或恢复示范水系。
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {recipe.waterBodies.map((body) => {
                const active = selection?.kind === 'waterBody' && selection.waterBodyId === body.id;
                const pointCount =
                  body.kind === 'River' ? body.nodes.length : body.pointsXzM.length;
                const isRenaming = renamingId === body.id;

                return (
                  <div
                    key={body.id}
                    data-testid={`water-body-row-${body.id}`}
                    className={`flex flex-col gap-1.5 rounded-md border p-2 transition-colors ${
                      active
                        ? 'border-cyan-400/70 bg-cyan-500/12'
                        : 'border-border/70 bg-neutral-900/45 hover:border-neutral-600'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      {isRenaming ? (
                        <Input
                          value={renameDraft}
                          autoFocus
                          className="h-6 flex-1 text-xs"
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={() => commitRename(body.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitRename(body.id);
                            } else if (e.key === 'Escape') {
                              setRenamingId(null);
                            }
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            const nextSel: StudioSelection = {
                              kind: 'waterBody',
                              waterBodyId: body.id,
                              pointIndex: 0,
                              handlePart: 'center',
                            };
                            onSelect(nextSel);
                            onActivateSplineTool?.();
                            onFocusSelection?.(nextSel);
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                        >
                          <Badge
                            variant={body.enabled ? 'secondary' : 'outline'}
                            className="h-4 shrink-0 px-1 text-[10px]"
                          >
                            {WATER_KIND_LABEL_CN[body.kind]}
                          </Badge>
                          <span
                            className={`truncate text-xs font-medium ${
                              body.enabled
                                ? 'text-foreground'
                                : 'text-muted-foreground line-through'
                            }`}
                          >
                            {body.name}
                          </span>
                        </button>
                      )}

                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-6"
                          title={body.enabled ? '停用并隐藏该水体' : '启用该水体'}
                          onClick={() => toggleWaterBodyEnabled(store, body.id)}
                        >
                          {body.enabled ? (
                            <Eye className="size-3 text-cyan-300" />
                          ) : (
                            <EyeOff className="size-3 text-muted-foreground" />
                          )}
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-6"
                          title="重命名"
                          onClick={() => {
                            setRenamingId(body.id);
                            setRenameDraft(body.name);
                          }}
                        >
                          <Pencil className="size-3" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-6"
                          title="复制水体"
                          onClick={() => {
                            const clonedId = duplicateWaterBody(store, body.id);
                            if (clonedId) {
                              onSelect({
                                kind: 'waterBody',
                                waterBodyId: clonedId,
                                pointIndex: 0,
                                handlePart: 'center',
                              });
                              onLog?.(`已复制水体「${body.name}」`, 'success');
                            }
                          }}
                        >
                          <Copy className="size-3" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-6 text-red-300 hover:text-red-200"
                          title="删除水体"
                          onClick={() => {
                            if (deleteWaterBody(store, body.id)) {
                              if (active) onSelect(null);
                              onLog?.(`已删除水体「${body.name}」`, 'info');
                            }
                          }}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                      <span>
                        {body.kind === 'Lake'
                          ? `水位 ${body.surfaceElevationM.toFixed(1)}m · 深 ${body.maxDepthM.toFixed(1)}m`
                          : body.kind === 'River'
                            ? `${pointCount} 节点 · 流速 ${body.flowSpeedScale.toFixed(2)}x`
                            : `高出水面 ${body.crestAboveWaterM.toFixed(1)}m`}
                      </span>
                      <Button
                        size="xs"
                        variant="ghost"
                        className="h-5 px-1.5 text-[10px]"
                        onClick={() => {
                          onSelect({
                            kind: 'waterBody',
                            waterBodyId: body.id,
                            pointIndex: 0,
                            handlePart: 'center',
                          });
                          onActivateSplineTool?.();
                          onTabChange('node');
                        }}
                      >
                        编辑节点 ({pointCount})
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </AccordionContent>
    </AccordionItem>
  );
}
