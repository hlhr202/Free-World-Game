import { useEffect, useState, type ReactNode } from 'react';
import {
  Activity,
  Cpu,
  Gauge,
  Layers,
  Mountain,
  RotateCcw,
  Shield,
  Sparkles,
  Sprout,
  Trees,
  Waves,
} from 'lucide-react';
import type {
  EngineHost,
  LiveDebugSnapshot,
  QualityTier,
  RenderProfileSnapshot,
  RenderStageCategory,
  RenderStageTimingEntry,
} from '@free-world/engine';
import { Badge, Button, Progress, ScrollArea } from '@free-world/ui';

export interface ProfilerPanelProps {
  engineHost?: EngineHost | undefined;
}

const QUALITY_LABELS_CN: Record<QualityTier, string> = {
  low: '低档流畅',
  balanced: '均衡标准',
  high: '高档精细',
};

const ENCOUNTER_PHASE_CN: Record<string, string> = {
  idle: '探索待机',
  engaged: '战斗交锋中',
  active: '战斗进行中',
  cleared: '区域敌人已肃清',
  completed: '目标已完成',
  defeated: '玩家倒地',
};

const STAGE_CATEGORY_LABELS_CN: Record<RenderStageCategory, string> = {
  'host-cpu': 'CPU 主循环',
  compute: 'Compute',
  shadow: '阴影',
  geometry: '主几何',
  lighting: '光照反射',
  atmosphere: '云水大气',
  post: '后处理',
};

function RenderStageBreakdownCard({
  profile,
  onResetPeaks,
}: {
  profile: RenderProfileSnapshot;
  onResetPeaks: () => void;
}) {
  const hostStages = profile.stages.filter((stage) => stage.category === 'host-cpu');
  const gpuStages = profile.stages
    .filter(
      (stage) =>
        stage.category !== 'host-cpu' &&
        (stage.active || (stage.gpuMs ?? 0) >= 0.005 || stage.cpuMs >= 0.005),
    )
    .toSorted((left, right) => {
      const leftPrimary = left.gpuMs ?? left.cpuMs;
      const rightPrimary = right.gpuMs ?? right.cpuMs;
      return rightPrimary - leftPrimary;
    });

  const dominantStage = profile.stages.find((stage) => stage.id === profile.dominantStageId);

  const renderStageRow = (stage: RenderStageTimingEntry, isHostCpu: boolean) => {
    const primaryMs = isHostCpu ? stage.cpuMs : (stage.gpuMs ?? stage.cpuMs);
    const peakMs = isHostCpu ? stage.cpuPeakMs : (stage.gpuPeakMs ?? stage.cpuPeakMs);
    const isDominant = !isHostCpu && stage.id === profile.dominantStageId;
    const isUnclassified = stage.id.endsWith('.unclassified');
    const barWidthPct = Math.max(2, Math.min(100, stage.sharePct));
    return (
      <div
        key={stage.id}
        className={`flex flex-col gap-1 rounded border px-2 py-1.5 ${
          isUnclassified
            ? 'border-rose-500/60 bg-rose-950/25'
            : isDominant
              ? 'border-amber-400/50 bg-amber-950/20'
              : 'border-border/50 bg-neutral-950/45'
        }`}
      >
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 whitespace-nowrap rounded bg-neutral-800 px-1 py-0.2 text-[9px] text-muted-foreground">
              {STAGE_CATEGORY_LABELS_CN[stage.category]}
            </span>
            <span className="truncate font-medium text-foreground">{stage.label}</span>
            {!isHostCpu && (
              <span className="font-mono text-[10px] text-muted-foreground">
                ×{stage.passCount}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
            <span className={isDominant ? 'font-semibold text-amber-300' : 'text-foreground'}>
              {primaryMs.toFixed(2)} ms
            </span>
            <span className="text-[10px] text-muted-foreground">
              峰 {peakMs.toFixed(2)} · {stage.sharePct.toFixed(1)}%
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-800">
            <div
              className={`h-full rounded-full ${
                isUnclassified ? 'bg-rose-400' : isDominant ? 'bg-amber-400' : 'bg-emerald-400/80'
              }`}
              style={{ width: `${barWidthPct}%` }}
            />
          </div>
          {!isHostCpu && stage.gpuMs !== null && (
            <span className="shrink-0 font-mono text-[9px] text-muted-foreground">
              CPU编码 {stage.cpuMs.toFixed(2)}ms
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="col-span-full flex flex-col gap-2.5 rounded-lg border border-border/75 bg-neutral-900/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Layers className="size-3.5 text-amber-300" />
          <span className="text-xs font-semibold text-foreground">
            渲染子流程延迟拆解（WebGPU 硬件时间戳 + CPU 编码）
          </span>
          <Badge variant={profile.gpuTimestampSupported ? 'success' : 'warning'}>
            {profile.gpuTimestampSupported ? 'GPU Timestamp 已启用' : 'CPU 编码回退计时'}
          </Badge>
          <Badge variant={profile.unclassifiedPassCount === 0 ? 'secondary' : 'destructive'}>
            {profile.unclassifiedPassCount === 0
              ? '全阶段已纳管 (0 未归类)'
              : `未归类 Pass: ${profile.unclassifiedPassCount}`}
          </Badge>
          {dominantStage && <Badge variant="warning">最高开销：{dominantStage.label}</Badge>}
        </div>
        <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
          <span className="font-mono">
            GPU 总计:{' '}
            <strong className="text-foreground">
              {profile.totalGpuMs !== null ? `${profile.totalGpuMs.toFixed(2)} ms` : '--'}
            </strong>
            {profile.totalGpuPeakMs !== null && ` (峰 ${profile.totalGpuPeakMs.toFixed(2)} ms)`}
          </span>
          <span className="font-mono">
            CPU 帧逻辑:{' '}
            <strong className="text-foreground">{profile.totalCpuFrameMs.toFixed(2)} ms</strong>
          </span>
          <span className="font-mono">
            Pass: R{profile.totalRenderPasses} / C{profile.totalComputePasses}
          </span>
          <Button
            size="xs"
            variant="outline"
            className="h-5 gap-1 px-1.5 text-[10px]"
            onClick={onResetPeaks}
          >
            <RotateCcw className="size-2.5" />
            重置峰值
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-3">
        <div className="flex flex-col gap-1.5 lg:col-span-2">
          <span className="text-[10px] font-medium text-muted-foreground">
            GPU Render / Compute 子流程耗时排行（按当前耗时降序）
          </span>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {gpuStages.length > 0 ? (
              gpuStages.map((stage) => renderStageRow(stage, false))
            ) : (
              <div className="text-[11px] text-muted-foreground">
                正在采集首帧 GPU Pass 时间戳...
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-[10px] font-medium text-muted-foreground">
            主线程 CPU 帧阶段耗时拆解
          </span>
          <div className="flex flex-col gap-1.5">
            {hostStages.map((stage) => renderStageRow(stage, true))}
          </div>
        </div>
      </div>
    </div>
  );
}

function readNum(bag: Record<string, unknown> | undefined, key: string, fallback = 0): number {
  const v = bag?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function readBool(bag: Record<string, unknown> | undefined, key: string): boolean {
  return Boolean(bag?.[key]);
}

function MetricCard({
  icon,
  title,
  badge,
  children,
}: {
  icon: ReactNode;
  title: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col justify-between gap-2 rounded-lg border border-border/75 bg-neutral-900/60 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          {icon}
          <span className="truncate">{title}</span>
        </div>
        {badge}
      </div>
      <div className="flex flex-col gap-1 text-[11px] text-muted-foreground">{children}</div>
    </div>
  );
}

export function ProfilerPanel({ engineHost }: ProfilerPanelProps) {
  const [snap, setSnap] = useState<LiveDebugSnapshot | null>(
    () => engineHost?.getDiagnosticsSnapshot() ?? null,
  );

  useEffect(() => {
    setSnap(engineHost?.getDiagnosticsSnapshot() ?? null);
    if (!engineHost) {
      return undefined;
    }
    const timer = setInterval(() => {
      setSnap(engineHost.getDiagnosticsSnapshot());
    }, 250);
    return () => clearInterval(timer);
  }, [engineHost]);

  if (!snap) {
    return (
      <div className="flex h-full items-center justify-center bg-neutral-950/90 p-6 text-xs text-muted-foreground">
        正在等待 WebGPU 渲染管线实时性能采样数据...
      </div>
    );
  }

  const frameBudgetPct = Math.min(100, Math.round((snap.frameMs / 16.67) * 100));
  const rawPos = snap.player['position'];
  const playerPos: [number, number, number] =
    Array.isArray(rawPos) &&
    typeof rawPos[0] === 'number' &&
    typeof rawPos[1] === 'number' &&
    typeof rawPos[2] === 'number'
      ? [rawPos[0], rawPos[1], rawPos[2]]
      : [0, 0, 0];
  const aliveEnemies = snap.enemies.filter((e) => readNum(e, 'hp', 1) > 0).length;
  const phaseCn = ENCOUNTER_PHASE_CN[snap.encounter.phase] ?? snap.encounter.phase;
  const waterInfo = snap.water;

  return (
    <ScrollArea className="h-full w-full bg-neutral-950/90">
      <div className="grid grid-cols-1 gap-2.5 p-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {snap.renderProfile && (
          <RenderStageBreakdownCard
            profile={snap.renderProfile}
            onResetPeaks={() => engineHost?.resetRenderProfilePeaks()}
          />
        )}
        <MetricCard
          icon={<Gauge className="size-3.5 text-emerald-400" />}
          title="帧率与耗时"
          badge={
            <Badge
              variant={snap.fps >= 50 ? 'success' : snap.fps >= 30 ? 'warning' : 'destructive'}
            >
              {snap.fps.toFixed(1)} FPS
            </Badge>
          }
        >
          <div className="flex items-center justify-between">
            <span>单帧耗时</span>
            <span className="font-mono text-foreground">{snap.frameMs.toFixed(2)} ms</span>
          </div>
          <Progress value={frameBudgetPct} />
          <span className="text-[10px]">60 FPS 预算占比 {frameBudgetPct}% (基准 16.67 ms)</span>
        </MetricCard>

        <MetricCard
          icon={<Sparkles className="size-3.5 text-amber-300" />}
          title="画质档位"
          badge={<Badge variant="secondary">{QUALITY_LABELS_CN[snap.quality]}</Badge>}
        >
          <div className="grid grid-cols-3 gap-1 pb-0.5">
            {(['low', 'balanced', 'high'] as const).map((tier) => (
              <Button
                key={tier}
                size="xs"
                variant={snap.quality === tier ? 'active' : 'outline'}
                className="h-5 px-1 text-[10px]"
                onClick={() => engineHost?.setQualityTier(tier)}
              >
                {tier === 'low' ? '低' : tier === 'balanced' ? '均衡' : '高'}
              </Button>
            ))}
          </div>
          <div className="flex items-center justify-between">
            <span>太阳仰角 / 云层</span>
            <span className="font-mono text-foreground">
              {snap.tod.sunElevationDeg.toFixed(1)}° · {(snap.clouds.coverage * 100).toFixed(0)}%
            </span>
          </div>
        </MetricCard>

        <MetricCard
          icon={<Mountain className="size-3.5 text-sky-400" />}
          title="地形块与无缝状态"
          badge={
            <Badge variant={snap.cdlod.coverageHoles === 0 ? 'success' : 'destructive'}>
              {snap.cdlod.terrainReady ? '无缝就绪' : '构建中'}
            </Badge>
          }
        >
          <div className="flex items-center justify-between">
            <span>活跃四叉树地形块</span>
            <span className="font-mono text-foreground">{snap.cdlod.activePatches}</span>
          </div>
          <div className="flex items-center justify-between">
            <span>裂缝漏洞 / 邻块级差</span>
            <span className="font-mono text-foreground">
              {snap.cdlod.coverageHoles} / Δ{snap.cdlod.maxNeighborDelta}
            </span>
          </div>
          {snap.cdlod.buildTimeMs !== null && snap.cdlod.buildTimeMs !== undefined && (
            <div className="flex items-center justify-between">
              <span>最近地形生成耗时</span>
              <span className="font-mono text-foreground">
                {Math.round(snap.cdlod.buildTimeMs)} ms
              </span>
            </div>
          )}
        </MetricCard>

        <MetricCard
          icon={<Sprout className="size-3.5 text-emerald-400" />}
          title="GPU 草海实例"
          badge={
            <Badge variant={readBool(snap.grass, 'enabled') ? 'success' : 'outline'}>
              {readBool(snap.grass, 'enabled') ? '开启' : '关闭'}
            </Badge>
          }
        >
          <div className="flex items-center justify-between">
            <span>GPU 剔除线程数</span>
            <span className="font-mono text-foreground">
              {readNum(snap.grass, 'candidateThreads').toLocaleString()}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>近 / 中 / 远池容量</span>
            <span className="font-mono text-foreground">
              {readNum(snap.grass, 'nearCapacity')} / {readNum(snap.grass, 'midCapacity')} /{' '}
              {readNum(snap.grass, 'farCapacity')}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>最远可见距离</span>
            <span className="font-mono text-foreground">
              {readNum(snap.grass, 'cullDistanceM')} m
            </span>
          </div>
        </MetricCard>

        <MetricCard
          icon={<Trees className="size-3.5 text-green-400" />}
          title="四级 LOD 森林树木"
          badge={
            <Badge variant={readBool(snap.trees, 'loaded') ? 'success' : 'outline'}>
              {readBool(snap.trees, 'loaded') ? '已载入' : '未载入'}
            </Badge>
          }
        >
          <div className="flex items-center justify-between">
            <span>驻留树木总株数</span>
            <span className="font-mono text-foreground">
              {readNum(snap.trees, 'treeCount').toLocaleString()}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>树种变体 / 绘制批次</span>
            <span className="font-mono text-foreground">
              {readNum(snap.trees, 'variantCount')} 种 / {readNum(snap.trees, 'totalDraws')} 批
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>投影误差阈值</span>
            <span className="font-mono text-foreground">
              {readNum(snap.trees, 'projectedErrorTargetPx')} px
            </span>
          </div>
        </MetricCard>

        <MetricCard
          icon={<Cpu className="size-3.5 text-cyan-400" />}
          title="物理与树干碰撞池"
          badge={
            <Badge variant={snap.encounter.physicsReady ? 'success' : 'warning'}>
              {snap.encounter.physicsReady ? '物理就绪' : '初始化'}
            </Badge>
          }
        >
          <div className="flex items-center justify-between">
            <span>近场活跃树干碰撞体</span>
            <span className="font-mono text-foreground">
              {snap.encounter.activeTreeColliders ?? 0}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>飞行中箭矢与法球</span>
            <span className="font-mono text-foreground">
              {snap.encounter.activeProjectiles ?? 0}
            </span>
          </div>
        </MetricCard>

        <MetricCard
          icon={<Shield className="size-3.5 text-rose-400" />}
          title="玩家坐标与遭遇战状态"
          badge={<Badge variant="secondary">{phaseCn}</Badge>}
        >
          <div className="flex items-center justify-between">
            <span>玩家世界坐标</span>
            <span className="font-mono text-foreground">
              ({playerPos[0].toFixed(1)}, {playerPos[1].toFixed(1)}, {playerPos[2].toFixed(1)})
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>场内敌人存活 / 总数</span>
            <span className="font-mono text-foreground">
              {aliveEnemies} / {snap.enemies.length}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>当前运行状态</span>
            <span className="inline-flex items-center gap-1 text-foreground">
              <Activity className="size-3 text-emerald-400" />
              {snap.editorMode.playMode ? '实机试玩模式' : '场景编辑模式'}
            </span>
          </div>
        </MetricCard>

        {waterInfo && (
          <MetricCard
            icon={<Waves className="size-3.5 text-cyan-400" />}
            title="水文渲染与角色涉水"
            badge={
              <Badge variant={waterInfo.oceanEnabled ? 'success' : 'outline'}>
                {waterInfo.oceanEnabled ? '环岛海洋开启' : '纯内陆'}
              </Badge>
            }
          >
            <div className="flex items-center justify-between">
              <span>海平面 / 内陆水体</span>
              <span className="font-mono text-foreground">
                {waterInfo.seaLevelM.toFixed(1)}m · {waterInfo.waterBodyCount} 处
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>活跃水块 / 涟漪源</span>
              <span className="font-mono text-foreground">
                {waterInfo.activeWaterPatches} / {waterInfo.activeRippleImpulses}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>涉水深度 / 流速</span>
              <span className="font-mono text-foreground">
                {waterInfo.playerSubmergedDepthM.toFixed(2)}m ·{' '}
                {waterInfo.playerWaterFlowSpeedMps.toFixed(2)} m/s
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>涉水状态</span>
              <span className="font-mono text-cyan-200">{waterInfo.playerWaterMode}</span>
            </div>
          </MetricCard>
        )}
      </div>
    </ScrollArea>
  );
}
