import { useEffect, useMemo, useState } from 'react';
import { Clock, Cloud, Dices, Loader2, Moon, RotateCcw, Sparkles, Sun, Wind } from 'lucide-react';
import type { CloudNoiseBuildState, EngineHost } from '@free-world/engine';
import {
  DEFAULT_CLOUD_PROCEDURAL_NOISE,
  type CloudProceduralNoise,
  type DocumentStore,
} from '@free-world/shared';
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  Button,
  CatalogCombobox,
  NumberScrubber,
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
  const cloudNoise = envCat.cloudNoise;

  const [, setHostRev] = useState(0);
  const [cloudNoiseState, setCloudNoiseState] = useState<CloudNoiseBuildState>(
    () =>
      engineHost?.getCloudNoiseBuildState() ?? {
        status: 'idle',
        lastBuildTimeMs: null,
        error: null,
      },
  );

  useEffect(() => {
    if (!engineHost) {
      return undefined;
    }
    const unsubHost = engineHost.subscribe(() => setHostRev((n) => n + 1));
    const unsubCloud = engineHost.subscribeCloudNoiseBuildState((next) => setCloudNoiseState(next));
    return () => {
      unsubHost();
      unsubCloud();
    };
  }, [engineHost]);

  const updateCloudNoise = (
    mutator: (noiseDraft: CloudProceduralNoise) => void,
    label: string,
  ): void => {
    store.getState().updateDraft(
      'environment',
      (draft) => {
        mutator(draft.cloudNoise);
      },
      label,
    );
  };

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
    const wrapped = ((currentNormTime % 1) + 1) % 1;
    let bestIdx = 0;
    let bestDist = Infinity;
    tod.keyframes.forEach((kf, idx) => {
      const raw = Math.abs(kf.normalizedTime - wrapped);
      const dist = Math.min(raw, 1 - raw);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });
    return bestIdx;
  }, [tod, currentNormTime]);

  const activeKeyframe = tod?.keyframes[activeKeyframeIndex];
  const activeSample = activeKeyframe?.sample;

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

        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
              <Wind className="size-3.5 text-sky-300" />
              <span>体积云三维噪声生成</span>
            </span>
            {cloudNoiseState.status === 'building' ? (
              <Badge data-testid="cloud-noise-build-status-badge" variant="warning">
                <Loader2 className="size-3 animate-spin" />
                正在生成云形...
              </Badge>
            ) : cloudNoiseState.status === 'error' ? (
              <Badge
                data-testid="cloud-noise-build-status-badge"
                variant="destructive"
                title={cloudNoiseState.error ?? undefined}
              >
                生成出错
              </Badge>
            ) : (
              <Badge data-testid="cloud-noise-build-status-badge" variant="success">
                {cloudNoiseState.lastBuildTimeMs !== null
                  ? `云形已就绪 (${Math.round(cloudNoiseState.lastBuildTimeMs)} ms)`
                  : '云形已就绪'}
              </Badge>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-muted-foreground">云形噪声种子</span>
            <div className="flex items-center gap-1.5">
              <NumberScrubber
                value={cloudNoise.seed}
                min={0}
                max={4294967295}
                step={1}
                precision={0}
                ariaLabel="云形噪声种子"
                className="w-28"
                onChange={(v) =>
                  updateCloudNoise(
                    (n) => void (n.seed = Math.max(0, Math.round(v))),
                    '修改云形噪声种子',
                  )
                }
              />
              <Button
                size="xs"
                variant="outline"
                title="随机更换云形噪声种子"
                onClick={() => {
                  const nextSeed = Math.floor(Math.random() * 1_000_000_000);
                  updateCloudNoise((n) => void (n.seed = nextSeed), '随机更换云形噪声种子');
                }}
              >
                <Dices className="size-3" />
                换种
              </Button>
              <Button
                size="xs"
                variant="ghost"
                title="恢复默认体积云三维噪声参数"
                onClick={() =>
                  updateCloudNoise((n) => {
                    Object.assign(n, DEFAULT_CLOUD_PROCEDURAL_NOISE);
                  }, '恢复默认体积云噪声参数')
                }
              >
                <RotateCcw className="size-3" />
                默认
              </Button>
            </div>
          </div>

          <SliderScrubberField
            label="连续与团簇混合"
            value={cloudNoise.shapePerlinWeight}
            min={0}
            max={1}
            step={0.02}
            onChange={(v) =>
              updateCloudNoise((n) => void (n.shapePerlinWeight = v), '调整云形连续与团簇混合')
            }
            onTransactionStart={() => beginTx('调整云形连续与团簇混合')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="积云轮廓饱满度"
            value={cloudNoise.billowContrast}
            min={0.5}
            max={2.5}
            step={0.02}
            onChange={(v) =>
              updateCloudNoise((n) => void (n.billowContrast = v), '调整积云轮廓饱满度')
            }
            onTransactionStart={() => beginTx('调整积云轮廓饱满度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="云缘侵蚀精细度"
            value={cloudNoise.detailCrispness}
            min={0.4}
            max={2.2}
            step={0.02}
            onChange={(v) =>
              updateCloudNoise((n) => void (n.detailCrispness = v), '调整云缘侵蚀精细度')
            }
            onTransactionStart={() => beginTx('调整云缘侵蚀精细度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="天穹云团分布密度"
            value={cloudNoise.weatherCellFrequency}
            min={2}
            max={8}
            step={1}
            precision={0}
            onChange={(v) =>
              updateCloudNoise(
                (n) => void (n.weatherCellFrequency = Math.round(v)),
                '调整天穹云团分布密度',
              )
            }
            onTransactionStart={() => beginTx('调整天穹云团分布密度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="高空涡旋气流强度"
            value={cloudNoise.curlTurbulence}
            min={0}
            max={2.5}
            step={0.05}
            onChange={(v) =>
              updateCloudNoise((n) => void (n.curlTurbulence = v), '调整高空涡旋气流强度')
            }
            onTransactionStart={() => beginTx('调整高空涡旋气流强度')}
            onTransactionEnd={endTx}
          />
        </div>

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

        {activeSample && activeKeyframe && (
          <>
            <Separator />
            <div data-testid="studio-moonlight-controls" className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="flex items-center gap-1.5 font-semibold text-foreground">
                  <Moon className="size-3.5 text-sky-300" />
                  <span>夜间月光照明</span>
                </span>
                <span className="font-mono text-[10.5px] text-muted-foreground">
                  关键帧 {formatClock24(activeKeyframe.normalizedTime)}
                </span>
              </div>
              <SliderScrubberField
                label="月光照度"
                value={activeSample.moon.illuminanceLux}
                min={0}
                max={1.5}
                step={0.01}
                unit="lux"
                precision={2}
                onChange={(v) =>
                  store.getState().updateDraft(
                    'environment',
                    (draft) => {
                      const t = draft.timeOfDay[todKey] ?? Object.values(draft.timeOfDay)[0];
                      const kf = t?.keyframes[activeKeyframeIndex];
                      if (kf) kf.sample.moon.illuminanceLux = v;
                    },
                    '调整夜间月光照度',
                  )
                }
                onTransactionStart={() => beginTx('调整夜间月光照度')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="月相盈亏"
                value={activeSample.moon.phase}
                min={0}
                max={1}
                step={0.01}
                precision={2}
                onChange={(v) =>
                  store.getState().updateDraft(
                    'environment',
                    (draft) => {
                      const t = draft.timeOfDay[todKey] ?? Object.values(draft.timeOfDay)[0];
                      const kf = t?.keyframes[activeKeyframeIndex];
                      if (kf) kf.sample.moon.phase = v;
                    },
                    '调整月相盈亏',
                  )
                }
                onTransactionStart={() => beginTx('调整月相盈亏')}
                onTransactionEnd={endTx}
              />
              <SliderScrubberField
                label="月亮高度角"
                value={activeSample.moon.elevationDeg}
                min={-90}
                max={90}
                step={0.5}
                unit="°"
                precision={1}
                onChange={(v) =>
                  store.getState().updateDraft(
                    'environment',
                    (draft) => {
                      const t = draft.timeOfDay[todKey] ?? Object.values(draft.timeOfDay)[0];
                      const kf = t?.keyframes[activeKeyframeIndex];
                      if (kf) kf.sample.moon.elevationDeg = v;
                    },
                    '调整月亮高度角',
                  )
                }
                onTransactionStart={() => beginTx('调整月亮高度角')}
                onTransactionEnd={endTx}
              />
            </div>
          </>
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
