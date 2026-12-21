import { SlidersHorizontal } from 'lucide-react';
import { Badge, BcnTabsList, BcnTabsTrigger, ScrollArea, Tabs, TabsContent } from '@free-world/ui';
import { CombatFeelInspector } from './combat-feel-inspector';
import { useDocumentState } from './inspector-utils';
import { NodeInspector } from './node-inspector';
import { TerrainEnvInspector } from './terrain-env-inspector';
import type {
  StudioBottomTab,
  StudioDragAssetPayload,
  StudioInspectorProps,
  StudioInspectorTab,
  StudioLogEntry,
  StudioSelection,
} from './types';

export type {
  StudioBottomTab,
  StudioDragAssetPayload,
  StudioInspectorProps,
  StudioInspectorTab,
  StudioLogEntry,
  StudioSelection,
};

export function StudioInspector(props: StudioInspectorProps) {
  const { store, activeTab, onTabChange } = props;
  const state = useDocumentState(store);

  const hasSessionOverride = Object.values(state.domains).some((d) => d.sessionOverride !== null);
  const hasDirtyDraft = Object.values(state.domains).some((d) => d.dirty);

  return (
    <aside
      data-slot="studio-inspector"
      className="flex h-full min-h-0 w-full flex-col bg-neutral-950/95 text-xs text-foreground"
    >
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/80 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <SlidersHorizontal className="size-3.5 text-muted-foreground" />
            <h2 className="text-xs font-semibold tracking-wide text-foreground select-none">
              属性检查器
            </h2>
          </div>
          {hasSessionOverride ? (
            <Badge variant="warning" className="h-4 px-1.5 text-[10px]">
              试玩临时值
            </Badge>
          ) : hasDirtyDraft ? (
            <Badge variant="warning" className="h-4 px-1.5 text-[10px]">
              未保存
            </Badge>
          ) : (
            <Badge variant="success" className="h-4 px-1.5 text-[10px]">
              已保存
            </Badge>
          )}
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(next) => {
            if (next === 'node' || next === 'terrain' || next === 'combat') {
              onTabChange(next);
            }
          }}
          className="gap-0"
        >
          <BcnTabsList className="grid w-full grid-cols-3">
            <BcnTabsTrigger value="node">节点</BcnTabsTrigger>
            <BcnTabsTrigger value="terrain">地形环境</BcnTabsTrigger>
            <BcnTabsTrigger value="combat">战斗手感</BcnTabsTrigger>
          </BcnTabsList>
        </Tabs>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <Tabs
          value={activeTab}
          onValueChange={(next) => {
            if (next === 'node' || next === 'terrain' || next === 'combat') {
              onTabChange(next);
            }
          }}
          className="gap-0"
        >
          <TabsContent value="node">
            <NodeInspector {...props} />
          </TabsContent>
          <TabsContent value="terrain">
            <TerrainEnvInspector {...props} />
          </TabsContent>
          <TabsContent value="combat">
            <CombatFeelInspector {...props} />
          </TabsContent>
        </Tabs>
      </ScrollArea>
    </aside>
  );
}
