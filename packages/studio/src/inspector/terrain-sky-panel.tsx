import { useMemo } from 'react';
import { Clock, Cloud, Sparkles, Sun } from 'lucide-react';
import type { EngineHost } from '@free-world/engine';
import type { DocumentStore } from '@free-world/shared';
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  CatalogCombobox,
  Separator,
} from '@free-world/ui';
import { SliderScrubberField, buildCatalogOptions, useDocumentState } from './inspector-utils';

const TIME_ANCHORS: ReadonlyArray<{ key: string; label: string; time: number }> = [
  { key: 'morning', label: '清晨', time: 0.12 },
  { key: 'day', label: '白天', time: 0.25 },
  { key: 'golden_hour', label: '黄昏', time: 0.72 },
  { key: 'night', label: '夜晚', time: 0.0 },
];

function formatClock24(normalizedTime: number): string {
  const wrapped = ((normalizedTime % 1) + 1) % 1;
  const totalMinutes = Math.round(wrapped * 24 * 60) % (24 * 60);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

export function TerrainSkyPanel({
  store,
  engineHost,
}: {
  store: DocumentStore;
  engineHost?: EngineHost | undefined;
}) {
  const state = useDocumentState(store);
  const envCat = state.getEffectiveState('environment');
  const bundle =
    envCat.environmentBundles[envCat.activeBundle] ?? Object.values(envCat.environmentBundles)[0];
  const todKey = bundle?.timeOfDayProfile ?? Object.keys(envCat.timeOfDay)[0] ?? 'day';
  const tod = envCat.timeOfDay[todKey] ?? Object.values(envCat.timeOfDay)[0];
  const skyKey = bundle?.skyProfile ?? Object.keys(envCat.sky)[0] ?? 'default';
  const sky = envCat.sky[skyKey] ?? Object.values(envCat.sky)[0];
  const cloudKey =
    engineHost?.getCloudProfile() ??
    bundle?.cloudProfile ??
    Object.keys(envCat.clouds)[0] ??
    'fair';
  const cloud = envCat.clouds[cloudKey] ?? Object.values(envCat.clouds)[0];

  const cloudOptions = useMemo(() => buildCatalogOptions(state, 'clouds'), [state]);

  const beginTx = (label: string) => {
    if (!store.getState().activeTransaction) store.getState().beginTransaction(label);
  };
  const endTx = () => {
    if (store.getState().activeTransaction) store.getState().commitTransaction();
  };

  const currentNormTime = engineHost?.getTimeOfDay() ?? tod?.startNormalizedTime ?? 0.25;
  const activeKeyframeIndex = useMemo(() => {
    if (!tod || tod.keyframes.length === 0) return 0;
    let bestIdx = 0;
    let bestDist = Infinity;
    tod.keyframes.forEach((kf, idx) => {
      const dist = Math.abs(kf.normalizedTime - currentNormTime);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });
    return bestIdx;
  }, [tod, currentNormTime]);

  const activeSample = tod?.keyframes[activeKeyframeIndex]?.sample;

  return (
    <AccordionItem value="sky-clouds">
      <AccordionTrigger>
        <span className="flex items-center gap-1.5">
          <Sun className="size-3.5 text-amber-300" />
          <span>天空、时间与体积云</span>
        </span>
      </AccordionTrigger>
      <AccordionContent contentClassName="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1 font-medium">
              <Clock className="size-3" />
              时间锚点与 24 小时进度
            </span>
            <span className="font-mono text-foreground">{formatClock24(currentNormTime)}</span>
          </div>
          <div className="grid grid-cols-4 gap-1">
            {TIME_ANCHORS.map((a) => (
              <Button
                key={a.key}
                size="xs"
                variant="outline"
                onClick={() => {
                  engineHost?.setTimeAnchor(a.key, 0.8);
                  store.getState().updateDraft(
                    'environment',
                    (draft) => {
                      const t = draft.timeOfDay[todKey] ?? Object.values(draft.timeOfDay)[0];
                      if (t) t.startNormalizedTime = a.time;
                    },
                    `切换时间至${a.label}`,
                  );
                }}
              >
                {a.label}
              </Button>
            ))}
          </div>
        </div>

        <SliderScrubberField
          label="24 小时时间滑块"
          value={Math.round(currentNormTime * 24 * 100) / 100}
          min={0}
          max={24}
          step={0.1}
          unit="h"
          onChange={(hours) => {
            const norm = Math.max(0, Math.min(1, hours / 24));
            engineHost?.setTimeOfDay(norm);
            store.getState().updateDraft(
              'environment',
              (draft) => {
                const t = draft.timeOfDay[todKey] ?? Object.values(draft.timeOfDay)[0];
                if (t) t.startNormalizedTime = norm;
              },
              '调整昼夜时间',
            );
          }}
          onTransactionStart={() => beginTx('调整昼夜时间')}
          onTransactionEnd={endTx}
        />

        <Separator />

        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <Cloud className="size-3" />
            云层天气预设
          </span>
          <CatalogCombobox
            ariaLabel="云层天气预设"
            value={cloudKey}
            options={cloudOptions}
            onChange={(nextPreset) => {
              if (!nextPreset) return;
              engineHost?.setCloudProfile(nextPreset, 1.0);
              store.getState().updateDraft(
                'environment',
                (draft) => {
                  const b =
                    draft.environmentBundles[draft.activeBundle] ??
                    Object.values(draft.environmentBundles)[0];
                  if (b) b.cloudProfile = nextPreset;
                },
                '切换云层天气预设',
              );
            }}
          />
        </div>

        {cloud && (
          <>
            <SliderScrubberField
              label="云层覆盖率"
              value={cloud.coverage}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) =>
                store.getState().updateDraft(
                  'environment',
                  (draft) => {
                    const c = draft.clouds[cloudKey] ?? Object.values(draft.clouds)[0];
                    if (c) c.coverage = v;
                  },
                  '调整云层覆盖率',
                )
              }
              onTransactionStart={() => beginTx('调整云层覆盖率')}
              onTransactionEnd={endTx}
            />
            <SliderScrubberField
              label="云体浓密度"
              value={cloud.density}
              min={0}
              max={2.5}
              step={0.02}
              onChange={(v) =>
                store.getState().updateDraft(
                  'environment',
                  (draft) => {
                    const c = draft.clouds[cloudKey] ?? Object.values(draft.clouds)[0];
                    if (c) c.density = v;
                  },
                  '调整云体浓密度',
                )
              }
              onTransactionStart={() => beginTx('调整云体浓密度')}
              onTransactionEnd={endTx}
            />
            <SliderScrubberField
              label="云底海拔高度"
              value={cloud.baseHeightM}
              min={300}
              max={8000}
              step={50}
              unit="m"
              onChange={(v) =>
                store.getState().updateDraft(
                  'environment',
                  (draft) => {
                    const c = draft.clouds[cloudKey] ?? Object.values(draft.clouds)[0];
                    if (c) {
                      c.baseHeightM = v;
                      if (c.topHeightM <= v + 200) c.topHeightM = v + 500;
                    }
                  },
                  '调整云底高度',
                )
              }
              onTransactionStart={() => beginTx('调整云底高度')}
              onTransactionEnd={endTx}
            />
            <SliderScrubberField
              label="云顶海拔高度"
              value={cloud.topHeightM}
              min={600}
              max={12000}
              step={50}
              unit="m"
              onChange={(v) =>
                store.getState().updateDraft(
                  'environment',
                  (draft) => {
                    const c = draft.clouds[cloudKey] ?? Object.values(draft.clouds)[0];
                    if (c) c.topHeightM = Math.max(c.baseHeightM + 200, v);
                  },
                  '调整云顶高度',
                )
              }
              onTransactionStart={() => beginTx('调整云顶高度')}
              onTransactionEnd={endTx}
            />
          </>
        )}

        <Separator />

        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
          <Sparkles className="size-3.5 text-amber-300" />
          <span>太阳照度与大气雾效</span>
        </div>

        {tod && (
          <SliderScrubberField
            label="正午太阳基准照度"
            value={tod.baseIlluminanceLux}
            min={1000}
            max={160000}
            step={1000}
            unit="lux"
            precision={0}
            onChange={(v) =>
              store.getState().updateDraft(
                'environment',
                (draft) => {
                  const t = draft.timeOfDay[todKey] ?? Object.values(draft.timeOfDay)[0];
                  if (t) t.baseIlluminanceLux = v;
                },
                '调整太阳基准照度',
              )
            }
            onTransactionStart={() => beginTx('调整太阳基准照度')}
            onTransactionEnd={endTx}
          />
        )}

        {activeSample && (
          <SliderScrubberField
            label="远景大气雾效浓度"
            value={activeSample.fogDensity}
            min={0}
            max={0.002}
            step={0.00001}
            precision={5}
            onChange={(v) =>
              store.getState().updateDraft(
                'environment',
                (draft) => {
                  const t = draft.timeOfDay[todKey] ?? Object.values(draft.timeOfDay)[0];
                  const kf = t?.keyframes[activeKeyframeIndex];
                  if (kf) kf.sample.fogDensity = v;
                },
                '调整大气雾效浓度',
              )
            }
            onTransactionStart={() => beginTx('调整大气雾效浓度')}
            onTransactionEnd={endTx}
          />
        )}

        {sky && (
          <SliderScrubberField
            label="大气散射密度倍率"
            value={sky.mediumDensityMultiplier}
            min={0.1}
            max={3}
            step={0.02}
            onChange={(v) =>
              store.getState().updateDraft(
                'environment',
                (draft) => {
                  const s = draft.sky[skyKey] ?? Object.values(draft.sky)[0];
                  if (s) s.mediumDensityMultiplier = v;
                },
                '调整大气散射密度',
              )
            }
            onTransactionStart={() => beginTx('调整大气散射密度')}
            onTransactionEnd={endTx}
          />
        )}
      </AccordionContent>
    </AccordionItem>
  );
}
