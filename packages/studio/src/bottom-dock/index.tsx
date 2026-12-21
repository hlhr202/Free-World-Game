import { Gauge, Package, Terminal } from 'lucide-react';
import type { EngineHost } from '@free-world/engine';
import type { DocumentStore } from '@free-world/shared';
import { Badge, BcnTabsList, BcnTabsTrigger, Tabs, TabsContent } from '@free-world/ui';
import { AssetBrowser, STUDIO_ASSET_DRAG_MIME, type StudioDragAssetPayload } from '../assets';
import { useDocumentState } from '../inspector/inspector-utils';
import type { StudioBottomTab, StudioLogEntry } from '../inspector/types';
import { ConsolePanel } from './console-panel';
import { ProfilerPanel } from './profiler-panel';

export { STUDIO_ASSET_DRAG_MIME };
export type { StudioBottomTab, StudioDragAssetPayload, StudioLogEntry };

export interface StudioBottomDockProps {
  store: DocumentStore;
  engineHost?: EngineHost | undefined;
  activeTab: StudioBottomTab;
  onTabChange: (tab: StudioBottomTab) => void;
  logs: readonly StudioLogEntry[];
  onClearLogs?: (() => void) | undefined;
  onPlacePrefab?: ((prefabId: string) => void) | undefined;
  onPlaceExternalModel?:
    | ((payload: { assetPath: string; name: string; category: string }) => void)
    | undefined;
  onLog?: ((message: string, level?: StudioLogEntry['level']) => void) | undefined;
}

export function StudioBottomDock({
  store,
  engineHost,
  activeTab,
  onTabChange,
  logs,
  onClearLogs,
  onPlacePrefab,
  onPlaceExternalModel,
  onLog,
}: StudioBottomDockProps) {
  const state = useDocumentState(store);
  const dirtyCount = Object.values(state.domains).filter((d) => d.dirty).length;
  const prefabCount = Object.keys(state.getEffectiveState('prefabs').prefabs).length;

  return (
    <section
      data-slot="studio-bottom-dock"
      className="flex h-full min-h-0 w-full flex-col bg-neutral-950/95 text-xs text-foreground"
    >
      <Tabs
        value={activeTab}
        onValueChange={(next) => {
          if (next === 'assets' || next === 'console' || next === 'profiler') {
            onTabChange(next);
          }
        }}
        className="flex h-full min-h-0 flex-col gap-0"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/80 px-3 py-1">
          <BcnTabsList>
            <BcnTabsTrigger value="assets" className="flex-none px-3">
              <Package className="size-3.5" />
              <span>资源</span>
              <span className="font-mono text-[10px] opacity-70">{prefabCount}+</span>
            </BcnTabsTrigger>
            <BcnTabsTrigger value="console" className="flex-none px-3">
              <Terminal className="size-3.5" />
              <span>控制台</span>
              {dirtyCount > 0 && (
                <Badge variant="warning" className="h-4 px-1 text-[9.5px]">
                  {dirtyCount} 未保存
                </Badge>
              )}
            </BcnTabsTrigger>
            <BcnTabsTrigger value="profiler" className="flex-none px-3">
              <Gauge className="size-3.5" />
              <span>性能监控</span>
            </BcnTabsTrigger>
          </BcnTabsList>

          <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">
            支持从资源面板直接拖拽模型至 3D 场景地面摆放
          </span>
        </div>

        <TabsContent value="assets" className="min-h-0 flex-1 overflow-hidden">
          <AssetBrowser
            store={store}
            onPlacePrefab={onPlacePrefab}
            onPlaceExternalModel={onPlaceExternalModel}
            onLog={onLog}
          />
        </TabsContent>

        <TabsContent value="console" className="min-h-0 flex-1 overflow-hidden">
          <ConsolePanel store={store} logs={logs} onClearLogs={onClearLogs} onLog={onLog} />
        </TabsContent>

        <TabsContent value="profiler" className="min-h-0 flex-1 overflow-hidden">
          <ProfilerPanel engineHost={engineHost} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
