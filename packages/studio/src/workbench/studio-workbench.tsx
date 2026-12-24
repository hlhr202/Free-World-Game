import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type {
  EditorMode,
  EditorMountContext,
  QualityTier,
  TerrainBuildState,
} from '@free-world/engine';
import { DOMAIN_LABELS_CN } from '@free-world/shared';
import {
  StudioToaster,
  studioToast,
  TooltipProvider,
  type GroupImperativeHandle,
} from '@free-world/ui';
import { ALL_AUTHORING_DOMAINS } from '../state/level-actions';
import {
  DEFAULT_HELPER_VISIBILITY,
  DEFAULT_SNAP_SETTINGS,
  type SnapSettings,
  type StudioBottomTab,
  type StudioInspectorTab,
  type StudioLayoutPreset,
  type StudioLogEntry,
  type StudioSelection,
  type StudioViewTab,
  type TransformSpace,
  type ViewportHelperVisibility,
  type ViewportToolMode,
  type WaterCreationMode,
} from '../state/studio-types';
import type { StudioViewportController } from '../viewport/studio-viewport-controller';
import {
  DiscardChangesDialog,
  ResetDomainDefaultDialog,
  ShortcutsHelpDialog,
  StudioCommandDialog,
} from './studio-dialogs';
import { StudioMenubar } from './studio-menubar';
import { StudioToolbar } from './studio-toolbar';
import { createLogEntry, useWorkbenchActions } from './use-workbench-actions';
import { WorkbenchDockLayout } from './workbench-dock-layout';

export interface StudioShellBridge {
  setOpen: (open: boolean) => void;
  setMode: (mode: EditorMode) => void;
  getOpen: () => boolean;
  getMode: () => EditorMode;
}

export function StudioWorkbench({
  host,
  bridge,
}: {
  host: EditorMountContext;
  bridge: StudioShellBridge;
}) {
  const storeState = useSyncExternalStore(
    host.store.subscribe,
    host.store.getState,
    host.store.getState,
  );
  const [open, setOpen] = useState(true);
  const [fallbackMode, setFallbackMode] = useState<EditorMode>('edit');
  const [, setHostRev] = useState(0);
  const [terrainBuildState, setTerrainBuildState] = useState<TerrainBuildState>(
    () =>
      host.engineHost?.getTerrainBuildState() ?? {
        status: 'idle',
        lastBuildTimeMs: null,
        error: null,
      },
  );

  const [selection, setSelection] = useState<StudioSelection>(null);
  const [inspectorTab, setInspectorTab] = useState<StudioInspectorTab>('node');
  const [bottomTab, setBottomTab] = useState<StudioBottomTab>('assets');
  const [viewTab, setViewTab] = useState<StudioViewTab>('scene');
  const [tool, setTool] = useState<ViewportToolMode>('translate');
  const [waterCreationMode, setWaterCreationMode] = useState<WaterCreationMode>(null);
  const [fallbackWadingHeatmap, setFallbackWadingHeatmap] = useState(false);
  const [space, setSpace] = useState<TransformSpace>('world');
  const [snap, setSnap] = useState<SnapSettings>(DEFAULT_SNAP_SETTINGS);
  const [helpers, setHelpers] = useState<ViewportHelperVisibility>(DEFAULT_HELPER_VISIBILITY);
  const [logs, setLogs] = useState<StudioLogEntry[]>(() => [
    createLogEntry('工作台已就绪（按住右键 + WASD 飞行，Alt + 左键环绕，按 F5 开始试玩）', 'info'),
  ]);

  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [fallbackQuality, setFallbackQuality] = useState<QualityTier>(
    host.qualityTier ?? 'balanced',
  );
  const [fallbackTime, setFallbackTime] = useState(
    () => host.atmosphere?.getCelestialState().normalizedTime ?? 0.5,
  );
  const [fallbackCloud, setFallbackCloud] = useState('fair');

  const viewportCtrlRef = useRef<StudioViewportController | null>(null);
  const mainGroupRef = useRef<GroupImperativeHandle | null>(null);
  const centerGroupRef = useRef<GroupImperativeHandle | null>(null);

  const mode: EditorMode = host.engineHost ? host.engineHost.getMode() : fallbackMode;

  const appendLog = useCallback((message: string, level: StudioLogEntry['level'] = 'info') => {
    setLogs((prev) => [...prev.slice(-199), createLogEntry(message, level)]);
  }, []);

  useEffect(() => {
    const unsubHost = host.engineHost?.subscribe(() => setHostRev((n) => n + 1));
    const unsubTerrain = host.engineHost?.subscribeTerrainBuildState(setTerrainBuildState);
    const onFnKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'F2' || e.code === 'F4' || e.code === 'F7') setHostRev((n) => n + 1);
    };
    window.addEventListener('keyup', onFnKeyUp);
    return () => {
      unsubHost?.();
      unsubTerrain?.();
      window.removeEventListener('keyup', onFnKeyUp);
    };
  }, [host.engineHost]);

  const requestClose = useCallback(() => {
    host.engineHost?.mountCanvasTo(null);
    if (host.onRequestClose) host.onRequestClose();
    else if (host.engineHost) host.engineHost.setStudioOpen(false);
    else setOpen(false);
  }, [host]);

  const actions = useWorkbenchActions({
    host,
    open,
    mode,
    setFallbackMode,
    selection,
    setSelection,
    inspectorTab,
    setInspectorTab,
    setTool,
    setWaterCreationMode,
    setCommandOpen,
    onRequestClose: requestClose,
    viewportCtrlRef,
    appendLog,
  });

  Object.assign(bridge, {
    setOpen: (nextOpen: boolean) => {
      if (!nextOpen) host.engineHost?.mountCanvasTo(null);
      setOpen(nextOpen);
    },
    setMode: (nextMode: EditorMode) => actions.applyMode(nextMode),
    getOpen: () => open,
    getMode: () => mode,
  });

  if (!open) return null;

  const dirtyCount = ALL_AUTHORING_DOMAINS.filter((d) => storeState.domains[d].dirty).length;
  const hasSessionOverrides = ALL_AUTHORING_DOMAINS.some(
    (d) => storeState.domains[d].sessionOverride !== null,
  );
  const level = storeState.getEffectiveState('level');
  const combatGizmosOn = host.engineHost?.isCombatGizmosVisible() ?? false;
  const perfOverlayOn = host.engineHost?.isPerfOverlayVisible() ?? false;
  const physicsGizmosOn = host.engineHost?.isPhysicsGizmosVisible() ?? false;
  const wadingHeatmapOn = host.engineHost?.isWadingHeatmapEnabled() ?? fallbackWadingHeatmap;
  const toggleWadingHeatmap = () => {
    const next = !wadingHeatmapOn;
    if (host.engineHost) {
      host.engineHost.setWadingHeatmapEnabled(next);
    } else {
      setFallbackWadingHeatmap(next);
    }
    appendLog(next ? '已开启涉水渡口热力图着色' : '已关闭涉水渡口热力图着色', 'info');
  };
  const timeScale = host.engineHost?.getTimeScale() ?? 1;
  const normalizedTime = host.engineHost ? host.engineHost.getTimeOfDay() : fallbackTime;
  const activeAnchor = host.engineHost?.getTimeAnchor();
  const timePreset =
    activeAnchor && ['day', 'golden_hour', 'night'].includes(activeAnchor)
      ? activeAnchor
      : normalizedTime < 0.21 || normalizedTime >= 0.81
        ? 'night'
        : normalizedTime >= 0.7
          ? 'golden_hour'
          : 'day';
  const cloudProfile = host.engineHost ? host.engineHost.getCloudProfile() : fallbackCloud;
  const qualityTier = host.engineHost ? host.engineHost.getQualityTier() : fallbackQuality;

  const applyLayoutPreset = (preset: StudioLayoutPreset | 'reset') => {
    if (preset === 'default' || preset === 'reset') {
      mainGroupRef.current?.setLayout({ hierarchy: 19, center: 56, inspector: 25 });
      centerGroupRef.current?.setLayout({ viewport: 69, 'bottom-dock': 31 });
    } else if (preset === 'wide-inspector') {
      mainGroupRef.current?.setLayout({ hierarchy: 16, center: 48, inspector: 36 });
      centerGroupRef.current?.setLayout({ viewport: 72, 'bottom-dock': 28 });
    } else if (preset === 'minimal-viewport') {
      mainGroupRef.current?.setLayout({ hierarchy: 0, center: 77, inspector: 23 });
      centerGroupRef.current?.setLayout({ viewport: 100, 'bottom-dock': 0 });
    }
  };

  return (
    <TooltipProvider>
      <StudioToaster>
        <div
          data-testid="studio-editor-root"
          className="fixed inset-0 z-[60] flex flex-col bg-background text-foreground"
        >
          <StudioMenubar
            mode={mode}
            dirtyCount={dirtyCount}
            canUndo={storeState.undoStack.length > 0}
            canRedo={storeState.redoStack.length > 0}
            hasSelection={selection !== null && selection.kind !== 'world'}
            hasSessionOverrides={hasSessionOverrides}
            helpers={helpers}
            combatGizmosOn={combatGizmosOn}
            perfOverlayOn={perfOverlayOn}
            physicsGizmosOn={physicsGizmosOn}
            onSaveAll={() => void actions.saveAll()}
            onExportDomain={actions.exportDomain}
            onRequestDiscard={() => setDiscardOpen(true)}
            onRequestResetDefault={() => setResetOpen(true)}
            onRequestClose={requestClose}
            onUndo={actions.handleUndo}
            onRedo={actions.handleRedo}
            onDuplicateSelected={actions.handleDuplicateSelected}
            onDeleteSelected={actions.handleDeleteSelected}
            onSelectAllInstances={actions.handleSelectAllInstances}
            onClearSessionOverrides={() => {
              for (const d of ALL_AUTHORING_DOMAINS) host.store.getState().clearSessionOverride(d);
              studioToast.info('已清空试玩临时修改');
              appendLog('已清空所有试玩临时修改', 'info');
            }}
            onCreateEmptyGroup={actions.handleCreateEmptyGroup}
            onCreatePrefab={actions.handlePlacePrefabInFront}
            onCreateRoadConstraint={() => actions.handleCreateConstraint('Road')}
            onCreateFlattenConstraint={() => actions.handleCreateConstraint('Flatten')}
            onHelpersChange={(patch) => setHelpers((prev) => ({ ...prev, ...patch }))}
            onToggleCombatGizmos={() => host.engineHost?.setCombatGizmosVisible(!combatGizmosOn)}
            onTogglePerfOverlay={() => host.engineHost?.setPerfOverlayVisible(!perfOverlayOn)}
            onTogglePhysicsGizmos={() => host.engineHost?.setPhysicsGizmosVisible(!physicsGizmosOn)}
            onResetEditorCamera={() => viewportCtrlRef.current?.resetOverview()}
            onApplyLayoutPreset={applyLayoutPreset}
            onOpenShortcutsDialog={() => setShortcutsOpen(true)}
            onOpenCommandDialog={() => setCommandOpen(true)}
          />

          <StudioToolbar
            mode={mode}
            dirtyCount={dirtyCount}
            canUndo={storeState.undoStack.length > 0}
            canRedo={storeState.redoStack.length > 0}
            lastUndoLabel={storeState.undoStack.at(-1)?.label}
            lastRedoLabel={storeState.redoStack.at(-1)?.label}
            tool={tool}
            onToolChange={setTool}
            space={space}
            onSpaceToggle={() => setSpace((s) => (s === 'world' ? 'local' : 'world'))}
            snap={snap}
            onSnapChange={(patch) => setSnap((prev) => ({ ...prev, ...patch }))}
            hasInstanceSelection={selection?.kind === 'instances' && selection.ids.length > 0}
            onSnapSelectionToGround={() => {
              if (selection?.kind === 'instances') actions.handleSnapInstances(selection.ids);
            }}
            wadingHeatmapOn={wadingHeatmapOn}
            onToggleWadingHeatmap={toggleWadingHeatmap}
            onSaveAll={() => void actions.saveAll()}
            onUndo={actions.handleUndo}
            onRedo={actions.handleRedo}
            onTogglePlay={actions.togglePlay}
            onStepSingleFrame={() => host.engineHost?.stepSingleFrame(1 / 60)}
            timeScale={timeScale}
            onTimeScaleChange={(sc) => host.engineHost?.setTimeScale(sc)}
            terrainBuildState={terrainBuildState}
            onRebuildTerrainNow={() => void host.engineHost?.rebuildTerrainNow()}
            normalizedTime={normalizedTime}
            timePreset={timePreset}
            onTimePresetChange={(preset) => {
              if (host.engineHost) host.engineHost.setTimeAnchor(preset, 0.8);
              else {
                const t = preset === 'night' ? 0 : preset === 'golden_hour' ? 0.74 : 0.5;
                setFallbackTime(t);
                host.atmosphere?.setNormalizedTime(t);
              }
            }}
            onNormalizedTimeChange={(val) => {
              if (host.engineHost) host.engineHost.setTimeOfDay(val);
              else {
                setFallbackTime(val);
                host.atmosphere?.setNormalizedTime(val);
              }
            }}
            cloudProfile={cloudProfile}
            onCloudProfileChange={(prof) => {
              if (host.engineHost) host.engineHost.setCloudProfile(prof, 0.6);
              else {
                setFallbackCloud(prof);
                host.cloudSystem?.setProfile(prof, 0.6);
              }
            }}
            qualityTier={qualityTier}
            onQualityTierChange={(tier) => {
              if (host.engineHost) host.engineHost.setQualityTier(tier);
              else {
                setFallbackQuality(tier);
                host.onQualityTierChange?.(tier);
              }
            }}
          />

          <WorkbenchDockLayout
            host={host}
            open={open}
            mode={mode}
            level={level}
            selection={selection}
            onSelectWithTab={actions.selectWithTab}
            inspectorTab={inspectorTab}
            onInspectorTabChange={setInspectorTab}
            bottomTab={bottomTab}
            onBottomTabChange={setBottomTab}
            viewTab={viewTab}
            onViewTabChange={setViewTab}
            tool={tool}
            onToolChange={setTool}
            waterCreationMode={waterCreationMode}
            onWaterCreationModeChange={setWaterCreationMode}
            onCreateWaterInFront={actions.handleCreateWaterInFront}
            onTraceSpringRiver={actions.handleTraceSpringRiver}
            space={space}
            onSpaceChange={setSpace}
            snap={snap}
            onSnapToggle={() => setSnap((prev) => ({ ...prev, enabled: !prev.enabled }))}
            helpers={helpers}
            onHelpersChange={(patch) => setHelpers((prev) => ({ ...prev, ...patch }))}
            combatGizmosOn={combatGizmosOn}
            physicsGizmosOn={physicsGizmosOn}
            logs={logs}
            onClearLogs={() => setLogs([])}
            onAppendLog={appendLog}
            onSnapInstances={actions.handleSnapInstances}
            onPlacePrefab={actions.handlePlacePrefabInFront}
            onPlaceExternalModel={actions.handlePlaceExternalModelInFront}
            sampleTerrainHeight={actions.sampleTerrainHeight}
            viewportCtrlRef={viewportCtrlRef}
            mainGroupRef={mainGroupRef}
            centerGroupRef={centerGroupRef}
          />

          <StudioCommandDialog
            open={commandOpen}
            onOpenChange={setCommandOpen}
            store={host.store}
            onSelectAndFocus={(sel, tab) => {
              actions.selectWithTab(sel, tab);
              window.setTimeout(() => viewportCtrlRef.current?.focusSelection(sel), 16);
            }}
            onPlacePrefab={actions.handlePlacePrefabInFront}
            onSwitchInspectorTab={setInspectorTab}
            onSwitchBottomTab={setBottomTab}
            onSaveAll={() => void actions.saveAll()}
            onTogglePlay={actions.togglePlay}
            onCreateRoad={() => actions.handleCreateConstraint('Road')}
            onCreateFlatten={() => actions.handleCreateConstraint('Flatten')}
            onOpenShortcuts={() => setShortcutsOpen(true)}
          />

          <ShortcutsHelpDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />

          <DiscardChangesDialog
            open={discardOpen}
            onOpenChange={setDiscardOpen}
            onConfirm={() => {
              if (host.store.getState().discardDraftChanges()) {
                studioToast.info('已放弃所有未保存的草稿修改');
                appendLog('已放弃所有未保存修改', 'warning');
              }
            }}
          />

          <ResetDomainDefaultDialog
            open={resetOpen}
            onOpenChange={setResetOpen}
            onConfirm={(target) => {
              const api = host.store.getState();
              if (target === 'all') {
                for (const d of ALL_AUTHORING_DOMAINS) api.resetDomainToDefault(d);
                studioToast.info('已恢复全部配置模块的默认值');
                appendLog('已恢复全部配置模块的默认值', 'warning');
              } else {
                api.resetDomainToDefault(target);
                const name = DOMAIN_LABELS_CN[target];
                studioToast.info(`已将「${name}」恢复为默认配置`);
                appendLog(`已将「${name}」恢复为默认配置`, 'warning');
              }
            }}
          />
        </div>
      </StudioToaster>
    </TooltipProvider>
  );
}
