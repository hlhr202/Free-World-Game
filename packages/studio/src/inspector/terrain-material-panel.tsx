import { Droplets, Palette, Trees } from 'lucide-react';
import type { DocumentStore, MacroSurfaceChannel, ShoreWetnessConfig } from '@free-world/shared';
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  ColorPopover,
  Separator,
} from '@free-world/ui';
import {
  SliderScrubberField,
  SwitchRow,
  hexToLinearTuple,
  linearTupleToHex,
  useDocumentState,
} from './inspector-utils';

type SurfaceLayerKey =
  | 'grass'
  | 'damp'
  | 'dirt'
  | 'rock'
  | 'coastalSand'
  | 'riverPebble'
  | 'siltMud';

const SURFACE_LAYERS: ReadonlyArray<{
  key: SurfaceLayerKey;
  label: string;
  groupTag: '陆地' | '水岸沉积';
}> = [
  { key: 'grass', label: '高山草甸', groupTag: '陆地' },
  { key: 'damp', label: '河岸丰水草甸', groupTag: '陆地' },
  { key: 'dirt', label: '压实泥土与道路', groupTag: '陆地' },
  { key: 'rock', label: '花岗基岩与海蚀崖', groupTag: '陆地' },
  { key: 'coastalSand', label: '海岸与湖滩细沙', groupTag: '水岸沉积' },
  { key: 'riverPebble', label: '溪流分选鹅卵石', groupTag: '水岸沉积' },
  { key: 'siltMud', label: '深湖底与静水淤泥', groupTag: '水岸沉积' },
];

export function TerrainMaterialPanel({ store }: { store: DocumentStore }) {
  const state = useDocumentState(store);
  const matCat = state.getEffectiveState('terrainMaterial');
  const mat = matCat.materials[matCat.activeMaterial] ?? Object.values(matCat.materials)[0];

  const vegCat = state.getEffectiveState('vegetation');
  const veg = vegCat.profiles[vegCat.activeProfile] ?? Object.values(vegCat.profiles)[0];
  const denseLayer = veg?.dense.layers[0];
  const treeLayer = veg?.tree.layers[0];

  const beginTx = (label: string) => {
    if (!store.getState().activeTransaction) store.getState().beginTransaction(label);
  };
  const endTx = () => {
    if (store.getState().activeTransaction) store.getState().commitTransaction();
  };

  const updateSurfaceLayer = (
    layerKey: SurfaceLayerKey,
    mutator: (ch: MacroSurfaceChannel) => void,
    label: string,
  ) => {
    store.getState().updateDraft(
      'terrainMaterial',
      (draft) => {
        const targetMat =
          draft.materials[draft.activeMaterial] ?? Object.values(draft.materials)[0];
        if (targetMat) mutator(targetMat.macroSurface[layerKey]);
      },
      label,
    );
  };

  const updateShoreWetness = (mutator: (wet: ShoreWetnessConfig) => void, label: string) => {
    store.getState().updateDraft(
      'terrainMaterial',
      (draft) => {
        const targetMat =
          draft.materials[draft.activeMaterial] ?? Object.values(draft.materials)[0];
        if (targetMat) mutator(targetMat.shoreWetness);
      },
      label,
    );
  };

  return (
    <AccordionItem value="material-foliage">
      <AccordionTrigger>
        <span className="flex items-center gap-1.5">
          <Palette className="size-3.5 text-emerald-400" />
          <span>地表材质与草木密度</span>
        </span>
      </AccordionTrigger>
      <AccordionContent contentClassName="flex flex-col gap-3">
        {mat && (
          <>
            <SliderScrubberField
              label="每米贴图平铺缩放"
              value={mat.physicalTextureScalePerM}
              min={0.01}
              max={0.5}
              step={0.005}
              precision={3}
              onChange={(v) =>
                store.getState().updateDraft(
                  'terrainMaterial',
                  (draft) => {
                    const m =
                      draft.materials[draft.activeMaterial] ?? Object.values(draft.materials)[0];
                    if (m) m.physicalTextureScalePerM = v;
                  },
                  '调整地表贴图缩放',
                )
              }
              onTransactionStart={() => beginTx('调整地表贴图缩放')}
              onTransactionEnd={endTx}
            />

            <div className="flex flex-col gap-2 rounded-md border border-cyan-500/35 bg-cyan-950/15 p-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-cyan-200">
                <Droplets className="size-3.5 text-cyan-400" />
                <span>水岸毛细湿润带与孔隙暗化</span>
              </div>
              <SliderScrubberField
                label="湿润带爬升高度"
                value={mat.shoreWetness.wetBandHeightM}
                min={0}
                max={5}
                step={0.05}
                unit="m"
                onChange={(v) =>
                  updateShoreWetness((w) => void (w.wetBandHeightM = v), '调整水岸湿润带高度')
                }
                onTransactionStart={() => beginTx('调整水岸湿润带高度')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="孔隙吸水暗化强度"
                value={mat.shoreWetness.porosityDarkeningScale}
                min={0}
                max={1.5}
                step={0.02}
                onChange={(v) =>
                  updateShoreWetness(
                    (w) => void (w.porosityDarkeningScale = v),
                    '调整水岸孔隙暗化强度',
                  )
                }
                onTransactionStart={() => beginTx('调整水岸孔隙暗化强度')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="潮湿水膜清漆强度"
                value={mat.shoreWetness.wetClearcoatStrength}
                min={0}
                max={1}
                step={0.02}
                onChange={(v) =>
                  updateShoreWetness(
                    (w) => void (w.wetClearcoatStrength = v),
                    '调整潮湿水膜清漆强度',
                  )
                }
                onTransactionStart={() => beginTx('调整潮湿水膜清漆强度')}
                onTransactionEnd={endTx}
              />
            </div>

            <div className="grid grid-cols-1 gap-2">
              {SURFACE_LAYERS.map(({ key, label, groupTag }) => {
                const ch = mat.macroSurface[key];
                return (
                  <div
                    key={key}
                    data-testid={`terrain-material-channel-${key}`}
                    className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-neutral-900/45 p-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[11px] font-semibold text-foreground">
                          {label}
                        </span>
                        <Badge variant="outline" className="h-4 px-1 text-[9.5px]">
                          {groupTag}
                        </Badge>
                      </div>
                      <ColorPopover
                        label={`${label}基础颜色`}
                        className="w-28"
                        value={linearTupleToHex(ch.colorLinear)}
                        onChange={(hex) =>
                          updateSurfaceLayer(
                            key,
                            (c) => void (c.colorLinear = hexToLinearTuple(hex)),
                            `修改${label}颜色`,
                          )
                        }
                        onTransactionStart={() => beginTx(`修改${label}颜色`)}
                        onTransactionEnd={endTx}
                      />
                    </div>
                    <SliderScrubberField
                      label="粗糙度"
                      value={ch.roughness}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(v) =>
                        updateSurfaceLayer(key, (c) => void (c.roughness = v), `调整${label}粗糙度`)
                      }
                      onTransactionStart={() => beginTx(`调整${label}粗糙度`)}
                      onTransactionEnd={endTx}
                    />
                    <SliderScrubberField
                      label="表面反射率"
                      value={ch.reflectance}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(v) =>
                        updateSurfaceLayer(
                          key,
                          (c) => void (c.reflectance = v),
                          `调整${label}反射率`,
                        )
                      }
                      onTransactionStart={() => beginTx(`调整${label}反射率`)}
                      onTransactionEnd={endTx}
                    />
                    <SliderScrubberField
                      label="水膜清漆强度"
                      value={ch.clearcoat}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(v) =>
                        updateSurfaceLayer(key, (c) => void (c.clearcoat = v), `调整${label}清漆`)
                      }
                      onTransactionStart={() => beginTx(`调整${label}清漆`)}
                      onTransactionEnd={endTx}
                    />
                  </div>
                );
              })}
            </div>
          </>
        )}

        {veg && (
          <>
            <Separator />
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
              <Trees className="size-3.5 text-emerald-400" />
              <span>近景草海、风场与森林上限</span>
            </div>

            <SwitchRow
              label="启用高密度草海"
              checked={veg.dense.enabled}
              onCheckedChange={(checked) =>
                store.getState().updateDraft(
                  'vegetation',
                  (draft) => {
                    const p =
                      draft.profiles[draft.activeProfile] ?? Object.values(draft.profiles)[0];
                    if (p) p.dense.enabled = checked;
                  },
                  '切换草海开关',
                )
              }
            />

            {denseLayer && (
              <>
                <SliderScrubberField
                  label="近景草丛密度"
                  value={denseLayer.value.densityPerSquareMeter}
                  min={0}
                  max={30}
                  step={0.5}
                  unit="/m²"
                  onChange={(v) =>
                    store.getState().updateDraft(
                      'vegetation',
                      (draft) => {
                        const p =
                          draft.profiles[draft.activeProfile] ?? Object.values(draft.profiles)[0];
                        if (p?.dense.layers[0]) p.dense.layers[0].value.densityPerSquareMeter = v;
                      },
                      '调整近景草丛密度',
                    )
                  }
                  onTransactionStart={() => beginTx('调整近景草丛密度')}
                  onTransactionEnd={endTx}
                />
                <SliderScrubberField
                  label="草叶最大高度"
                  value={denseLayer.value.blade.heightMaxM}
                  min={0.1}
                  max={3}
                  step={0.02}
                  unit="m"
                  onChange={(v) =>
                    store.getState().updateDraft(
                      'vegetation',
                      (draft) => {
                        const p =
                          draft.profiles[draft.activeProfile] ?? Object.values(draft.profiles)[0];
                        const blade = p?.dense.layers[0]?.value.blade;
                        if (blade) {
                          blade.heightMaxM = v;
                          if (blade.heightMinM > v) blade.heightMinM = Math.max(0.05, v * 0.6);
                        }
                      },
                      '调整草叶高度',
                    )
                  }
                  onTransactionStart={() => beginTx('调整草叶高度')}
                  onTransactionEnd={endTx}
                />
              </>
            )}

            <SliderScrubberField
              label="常驻风力强度"
              value={veg.wind.strength}
              min={0}
              max={2.5}
              step={0.02}
              onChange={(v) =>
                store.getState().updateDraft(
                  'vegetation',
                  (draft) => {
                    const p =
                      draft.profiles[draft.activeProfile] ?? Object.values(draft.profiles)[0];
                    if (p) p.wind.strength = v;
                  },
                  '调整风力强度',
                )
              }
              onTransactionStart={() => beginTx('调整风力强度')}
              onTransactionEnd={endTx}
            />

            <SliderScrubberField
              label="阵风浪涌强度"
              value={veg.wind.gustStrength}
              min={0}
              max={2}
              step={0.02}
              onChange={(v) =>
                store.getState().updateDraft(
                  'vegetation',
                  (draft) => {
                    const p =
                      draft.profiles[draft.activeProfile] ?? Object.values(draft.profiles)[0];
                    if (p) p.wind.gustStrength = v;
                  },
                  '调整阵风强度',
                )
              }
              onTransactionStart={() => beginTx('调整阵风强度')}
              onTransactionEnd={endTx}
            />

            {treeLayer && (
              <SliderScrubberField
                label="森林常驻树木上限"
                value={treeLayer.value.residentBudget}
                min={256}
                max={16384}
                step={128}
                precision={0}
                onChange={(v) =>
                  store.getState().updateDraft(
                    'vegetation',
                    (draft) => {
                      const p =
                        draft.profiles[draft.activeProfile] ?? Object.values(draft.profiles)[0];
                      const tl = p?.tree.layers[0];
                      if (tl) {
                        const budget = Math.max(128, Math.round(v));
                        tl.value.residentBudget = budget;
                        tl.value.transitionResidentBudget = budget;
                      }
                    },
                    '调整森林常驻树木上限',
                  )
                }
                onTransactionStart={() => beginTx('调整森林常驻树木上限')}
                onTransactionEnd={endTx}
              />
            )}
          </>
        )}
      </AccordionContent>
    </AccordionItem>
  );
}
