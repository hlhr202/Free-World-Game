import type { MutableRefObject } from 'react';
import type { EditorMode, EditorMountContext } from '@free-world/engine';
import type { LevelDocument } from '@free-world/shared';
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  studioToast,
  type GroupImperativeHandle,
} from '@free-world/ui';
import { StudioBottomDock } from '../bottom-dock';
import { HierarchyPanel } from '../hierarchy/hierarchy-panel';
import { StudioInspector } from '../inspector';
import type {
  SnapSettings,
  StudioBottomTab,
  StudioInspectorTab,
  StudioLogEntry,
  StudioSelection,
  StudioViewTab,
  TransformSpace,
  ViewportHelperVisibility,
  ViewportToolMode,
  WaterCreationMode,
} from '../state/studio-types';
import type { StudioViewportController } from '../viewport/studio-viewport-controller';
import { ViewportPanel } from '../viewport/viewport-panel';

export interface WorkbenchDockLayoutProps {
  host: EditorMountContext;
  open: boolean;
  mode: EditorMode;
  level: LevelDocument;
  selection: StudioSelection;
  onSelectWithTab: (sel: StudioSelection, tab?: StudioInspectorTab) => void;
  inspectorTab: StudioInspectorTab;
  onInspectorTabChange: (tab: StudioInspectorTab) => void;
  bottomTab: StudioBottomTab;
  onBottomTabChange: (tab: StudioBottomTab) => void;
  viewTab: StudioViewTab;
  onViewTabChange: (tab: StudioViewTab) => void;
  tool: ViewportToolMode;
  onToolChange: (tool: ViewportToolMode) => void;
  waterCreationMode: WaterCreationMode;
  onWaterCreationModeChange: (mode: WaterCreationMode) => void;
  onCreateWaterInFront: (kind: 'Lake' | 'Island') => void;
  onTraceSpringRiver: (startX: number, startZ: number) => void;
  space: TransformSpace;
  onSpaceChange: (space: TransformSpace) => void;
  snap: SnapSettings;
  onSnapToggle: () => void;
  helpers: ViewportHelperVisibility;
  onHelpersChange: (patch: Partial<ViewportHelperVisibility>) => void;
  combatGizmosOn: boolean;
  physicsGizmosOn: boolean;
  logs: readonly StudioLogEntry[];
  onClearLogs: () => void;
  onAppendLog: (msg: string, level?: StudioLogEntry['level']) => void;
  onSnapInstances: (ids: string[]) => void;
  onPlacePrefab: (prefabId: string) => void;
  onPlaceExternalModel: (payload: { assetPath: string; name: string; category: string }) => void;
  sampleTerrainHeight: (x: number, z: number) => number;
  viewportCtrlRef: MutableRefObject<StudioViewportController | null>;
  mainGroupRef: MutableRefObject<GroupImperativeHandle | null>;
  centerGroupRef: MutableRefObject<GroupImperativeHandle | null>;
}

export function WorkbenchDockLayout(props: WorkbenchDockLayoutProps) {
  const { host, viewportCtrlRef } = props;

  return (
    <div className="min-h-0 flex-1 overflow-hidden">
      <ResizablePanelGroup
        orientation="horizontal"
        autoSaveId="free-world-studio-main-v1"
        groupRef={props.mainGroupRef}
      >
        <ResizablePanel
          id="hierarchy"
          defaultSize={19}
          minSize={13}
          maxSize={38}
          collapsible
          collapsedSize={0}
        >
          <div data-testid="studio-hierarchy" className="flex h-full w-full flex-col bg-card/95">
            <HierarchyPanel
              store={host.store}
              selection={props.selection}
              onSelect={props.onSelectWithTab}
              onFocusSelection={(ov) => viewportCtrlRef.current?.focusSelection(ov)}
              onSnapInstancesToGround={props.onSnapInstances}
              sampleTerrainHeight={props.sampleTerrainHeight}
              onLog={props.onAppendLog}
            />
          </div>
        </ResizablePanel>

        <ResizableHandle withHandle />

        <ResizablePanel id="center" defaultSize={56} minSize={30}>
          <ResizablePanelGroup
            orientation="vertical"
            autoSaveId="free-world-studio-center-v1"
            groupRef={props.centerGroupRef}
          >
            <ResizablePanel id="viewport" defaultSize={69} minSize={30}>
              <ViewportPanel
                host={host}
                open={props.open}
                mode={props.mode}
                viewTab={props.viewTab}
                onViewTabChange={props.onViewTabChange}
                tool={props.tool}
                onToolChange={props.onToolChange}
                space={props.space}
                onSpaceChange={props.onSpaceChange}
                snap={props.snap}
                onSnapToggle={props.onSnapToggle}
                helpers={props.helpers}
                onHelpersChange={props.onHelpersChange}
                selection={props.selection}
                onSelect={(sel) => props.onSelectWithTab(sel)}
                waterCreationMode={props.waterCreationMode}
                onWaterCreationModeChange={props.onWaterCreationModeChange}
                onTraceSpringRiver={props.onTraceSpringRiver}
                level={props.level}
                combatGizmosOn={props.combatGizmosOn}
                physicsGizmosOn={props.physicsGizmosOn}
                onToggleCombatGizmos={() =>
                  host.engineHost?.setCombatGizmosVisible(!props.combatGizmosOn)
                }
                onTogglePhysicsGizmos={() =>
                  host.engineHost?.setPhysicsGizmosVisible(!props.physicsGizmosOn)
                }
                onSpawnTestEnemy={() => {
                  host.engineHost?.spawnTestEnemyInFrontOfPlayer();
                  studioToast.info('已在角色前方刷新测试骷髅');
                  props.onAppendLog('已在角色前方刷新测试骷髅', 'info');
                }}
                onResetCombat={() => {
                  host.engineHost?.resetCombatEncounter();
                  studioToast.info('已重置战斗状态与敌人站位');
                  props.onAppendLog('已满状态重置战斗遭遇', 'info');
                }}
                onLog={props.onAppendLog}
                controllerRef={viewportCtrlRef}
              />
            </ResizablePanel>

            <ResizableHandle withHandle />

            <ResizablePanel
              id="bottom-dock"
              defaultSize={31}
              minSize={15}
              maxSize={62}
              collapsible
              collapsedSize={0}
            >
              <div
                data-testid="studio-bottom-dock"
                className="flex h-full w-full flex-col bg-card/95"
              >
                <StudioBottomDock
                  store={host.store}
                  engineHost={host.engineHost}
                  activeTab={props.bottomTab}
                  onTabChange={props.onBottomTabChange}
                  logs={props.logs}
                  onClearLogs={props.onClearLogs}
                  onPlacePrefab={props.onPlacePrefab}
                  onPlaceExternalModel={props.onPlaceExternalModel}
                  onLog={props.onAppendLog}
                />
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>

        <ResizableHandle withHandle />

        <ResizablePanel
          id="inspector"
          defaultSize={25}
          minSize={18}
          maxSize={46}
          collapsible
          collapsedSize={0}
        >
          <div data-testid="editor-inspector" className="flex h-full w-full flex-col bg-card/95">
            <StudioInspector
              store={host.store}
              engineHost={host.engineHost}
              mode={props.mode}
              activeTab={props.inspectorTab}
              onTabChange={props.onInspectorTabChange}
              selection={props.selection}
              onSelect={(sel) => props.onSelectWithTab(sel)}
              onSnapInstancesToGround={props.onSnapInstances}
              onFocusSelection={(ov) => viewportCtrlRef.current?.focusSelection(ov)}
              onActivateSplineTool={() => props.onToolChange('spline')}
              waterCreationMode={props.waterCreationMode}
              onStartWaterCreation={props.onWaterCreationModeChange}
              onCreateWaterInFront={props.onCreateWaterInFront}
              onLog={props.onAppendLog}
            />
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
