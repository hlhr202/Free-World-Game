import { useEffect, useRef, useState, type DragEvent, type MutableRefObject } from 'react';
import { Box, Crosshair, Grid3x3, RotateCcw, Skull, Waypoints } from 'lucide-react';
import type { EditorCameraPose, EditorMountContext } from '@free-world/engine';
import type { LevelDocument } from '@free-world/shared';
import { BcnTabsList, BcnTabsTrigger, Button, Separator, Tabs, Toggle } from '@free-world/ui';
import {
  STUDIO_ASSET_DRAG_MIME,
  type MarqueeRect,
  type SnapSettings,
  type StudioDragAssetPayload,
  type StudioSelection,
  type StudioViewTab,
  type TransformSpace,
  type ViewportHelperVisibility,
  type ViewportToolMode,
  type WaterConfluenceSnapInfo,
  type WaterCreationMode,
} from '../state/studio-types';
import { StudioViewportController } from './studio-viewport-controller';
import { ViewGizmoOverlay } from './view-gizmo-overlay';

export interface ViewportPanelProps {
  host: EditorMountContext;
  open: boolean;
  mode: 'edit' | 'play';
  viewTab: StudioViewTab;
  onViewTabChange: (tab: StudioViewTab) => void;
  tool: ViewportToolMode;
  onToolChange: (tool: ViewportToolMode) => void;
  space: TransformSpace;
  onSpaceChange: (space: TransformSpace) => void;
  snap: SnapSettings;
  onSnapToggle: () => void;
  helpers: ViewportHelperVisibility;
  onHelpersChange: (patch: Partial<ViewportHelperVisibility>) => void;
  selection: StudioSelection;
  onSelect: (selection: StudioSelection) => void;
  waterCreationMode: WaterCreationMode;
  onWaterCreationModeChange: (mode: WaterCreationMode) => void;
  onTraceSpringRiver: (startX: number, startZ: number) => void;
  level: LevelDocument;
  combatGizmosOn: boolean;
  physicsGizmosOn: boolean;
  onToggleCombatGizmos: () => void;
  onTogglePhysicsGizmos: () => void;
  onSpawnTestEnemy: () => void;
  onResetCombat: () => void;
  onLog: (message: string, level?: 'info' | 'success' | 'warning' | 'error') => void;
  controllerRef: MutableRefObject<StudioViewportController | null>;
}

function parseDraggedAsset(e: DragEvent<HTMLDivElement>): StudioDragAssetPayload | null {
  try {
    const raw = e.dataTransfer.getData(STUDIO_ASSET_DRAG_MIME);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StudioDragAssetPayload;
    if (parsed && (parsed.kind === 'prefab' || parsed.kind === 'externalModel')) return parsed;
  } catch {
    return null;
  }
  return null;
}

export function ViewportPanel({
  host,
  open,
  mode,
  viewTab,
  onViewTabChange,
  tool,
  onToolChange,
  space,
  onSpaceChange,
  snap,
  onSnapToggle,
  helpers,
  onHelpersChange,
  selection,
  onSelect,
  waterCreationMode,
  onWaterCreationModeChange,
  onTraceSpringRiver,
  level,
  combatGizmosOn,
  physicsGizmosOn,
  onToggleCombatGizmos,
  onTogglePhysicsGizmos,
  onSpawnTestEnemy,
  onResetCombat,
  onLog,
  controllerRef,
}: ViewportPanelProps) {
  const viewportMountRef = useRef<HTMLDivElement | null>(null);
  const stashedScenePoseRef = useRef<EditorCameraPose | null>(null);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [isOrthographic, setIsOrthographic] = useState(false);
  const [flySpeedToast, setFlySpeedToast] = useState<number | null>(null);
  const [waterDraftPointCount, setWaterDraftPointCount] = useState(0);
  const [confluenceSnap, setConfluenceSnap] = useState<WaterConfluenceSnapInfo | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [dropHoverCoords, setDropHoverCoords] = useState<readonly [number, number, number] | null>(
    null,
  );
  const flySpeedTimerRef = useRef<number | null>(null);

  const callbacksRef = useRef({
    onSelect,
    onToolChange,
    onSpaceChange,
    onSnapToggle,
    onWaterCreationModeChange,
    onTraceSpringRiver,
    onLog,
  });
  callbacksRef.current = {
    onSelect,
    onToolChange,
    onSpaceChange,
    onSnapToggle,
    onWaterCreationModeChange,
    onTraceSpringRiver,
    onLog,
  };

  useEffect(() => {
    const mountEl = viewportMountRef.current;
    if (!open || !mountEl) {
      return undefined;
    }
    host.engineHost?.setStudioOpen(true);
    host.engineHost?.mountCanvasTo(mountEl);
    return () => {
      host.engineHost?.mountCanvasTo(null);
    };
  }, [host.engineHost, open]);

  useEffect(() => {
    const canvas = host.engineHost?.getCanvas() ?? host.canvas;
    const scene = host.engineHost?.getScene() ?? host.scene;
    const camera = host.engineHost?.getCamera() ?? host.camera;
    if (!canvas || !scene || !camera) {
      return undefined;
    }

    const ctrl = new StudioViewportController({
      store: host.store,
      canvas,
      scene,
      camera,
      engineHost: host.engineHost,
      gameplaySession: host.gameplaySession,
      onSelect: (sel) => callbacksRef.current.onSelect(sel),
      onToolChange: (next) => callbacksRef.current.onToolChange(next),
      onSpaceChange: (next) => callbacksRef.current.onSpaceChange(next),
      onSnapToggle: () => callbacksRef.current.onSnapToggle(),
      onMarqueeChange: setMarquee,
      onProjectionChange: setIsOrthographic,
      onWaterCreationModeChange: (m) => callbacksRef.current.onWaterCreationModeChange(m),
      onWaterDraftCountChange: setWaterDraftPointCount,
      onConfluenceSnapChange: setConfluenceSnap,
      onTraceSpringRiver: (x, z) => callbacksRef.current.onTraceSpringRiver(x, z),
      onFlySpeedChange: (spd) => {
        setFlySpeedToast(spd);
        if (flySpeedTimerRef.current !== null) window.clearTimeout(flySpeedTimerRef.current);
        flySpeedTimerRef.current = window.setTimeout(() => setFlySpeedToast(null), 1100);
      },
      onNotice: (msg, lv) => callbacksRef.current.onLog(msg, lv),
    });
    controllerRef.current = ctrl;

    return () => {
      if (flySpeedTimerRef.current !== null) window.clearTimeout(flySpeedTimerRef.current);
      ctrl.dispose();
      controllerRef.current = null;
    };
  }, [controllerRef, host]);

  useEffect(() => {
    controllerRef.current?.setState({
      active: open,
      mode,
      viewTab,
      tool,
      space,
      snap,
      gridVisible: helpers.grid,
      splinesVisible: helpers.splines,
      selection,
      waterCreationMode,
    });
  }, [
    controllerRef,
    helpers.grid,
    helpers.splines,
    mode,
    open,
    selection,
    snap,
    space,
    tool,
    viewTab,
    waterCreationMode,
  ]);

  const handleSwitchViewTab = (nextTab: StudioViewTab) => {
    if (nextTab === viewTab) return;
    if (mode === 'edit' && host.engineHost) {
      if (nextTab === 'game') {
        stashedScenePoseRef.current = host.engineHost.getEditorCameraPose();
        const spawnPose = host.engineHost.getPlayerSpawnPreviewPose();
        host.engineHost.setEditorCameraPose(spawnPose);
      } else if (stashedScenePoseRef.current) {
        host.engineHost.setEditorCameraPose(stashedScenePoseRef.current);
        stashedScenePoseRef.current = null;
      }
    }
    onViewTabChange(nextTab);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes(STUDIO_ASSET_DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!isDragOver) setIsDragOver(true);
    if (mode === 'edit' && viewTab !== 'scene') handleSwitchViewTab('scene');
    const hit = controllerRef.current?.updateAssetDragOver(e.clientX, e.clientY) ?? null;
    setDropHoverCoords(hit);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDragOver(false);
    setDropHoverCoords(null);
    controllerRef.current?.clearAssetDrag();
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    setIsDragOver(false);
    setDropHoverCoords(null);
    const payload = parseDraggedAsset(e);
    if (!payload) {
      controllerRef.current?.clearAssetDrag();
      return;
    }
    e.preventDefault();
    controllerRef.current?.dropAssetAt(payload, e.clientX, e.clientY);
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-neutral-950">
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/95 px-2 text-xs select-none">
        <div className="flex items-center gap-2">
          <Tabs
            value={mode === 'play' ? 'game' : viewTab}
            onValueChange={(val) => handleSwitchViewTab(val as StudioViewTab)}
          >
            <BcnTabsList className="h-6">
              <BcnTabsTrigger value="scene" disabled={mode === 'play'} className="h-5 px-2.5">
                场景
              </BcnTabsTrigger>
              <BcnTabsTrigger value="game" className="h-5 px-2.5">
                游戏
              </BcnTabsTrigger>
            </BcnTabsList>
          </Tabs>

          {mode === 'edit' && viewTab === 'game' && (
            <span className="text-[11px] text-amber-300">
              玩家视角预览中（切回「场景」继续三维布景，或按 F5 开始试玩）
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 overflow-x-auto">
          <Toggle
            size="sm"
            pressed={helpers.grid}
            onPressedChange={(v) => onHelpersChange({ grid: v })}
            aria-label="显示地面网格"
          >
            <Grid3x3 className="size-3" />
            网格
          </Toggle>
          <Toggle
            size="sm"
            pressed={helpers.splines}
            onPressedChange={(v) => onHelpersChange({ splines: v })}
            aria-label="显示地形路径线"
          >
            <Waypoints className="size-3" />
            路径线
          </Toggle>
          <Separator orientation="vertical" className="mx-0.5 h-4" />
          <Toggle
            size="sm"
            pressed={combatGizmosOn}
            onPressedChange={onToggleCombatGizmos}
            aria-label="攻击判定框 F2"
          >
            <Crosshair className="size-3" />
            攻击判定框 F2
          </Toggle>
          <Toggle
            size="sm"
            pressed={physicsGizmosOn}
            onPressedChange={onTogglePhysicsGizmos}
            aria-label="碰撞线框 F7"
          >
            <Box className="size-3" />
            碰撞线框 F7
          </Toggle>
          <Separator orientation="vertical" className="mx-0.5 h-4" />
          <Button size="xs" variant="outline" onClick={onSpawnTestEnemy} className="h-6 gap-1">
            <Skull className="size-3 text-rose-400" />+ 刷测试骷髅
          </Button>
          <Button size="xs" variant="ghost" onClick={onResetCombat} className="h-6 gap-1">
            <RotateCcw className="size-3" />
            重置战斗 F8
          </Button>
        </div>
      </div>

      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative min-h-0 flex-1 overflow-hidden ${
          isDragOver ? 'ring-2 ring-emerald-400/80 ring-inset' : ''
        }`}
      >
        <div
          ref={viewportMountRef}
          data-testid="studio-viewport-mount"
          className="h-full w-full overflow-hidden"
        />

        <ViewGizmoOverlay
          visible={mode === 'edit' && viewTab === 'scene'}
          isOrthographic={isOrthographic}
          tool={tool}
          flySpeedToast={flySpeedToast}
          dropHoverCoords={dropHoverCoords}
          marquee={marquee}
          showSpawnCard={helpers.spawnPreview}
          level={level}
          selection={selection}
          waterCreationMode={waterCreationMode}
          waterDraftPointCount={waterDraftPointCount}
          confluenceSnap={confluenceSnap}
          onFinishWaterCreation={() => controllerRef.current?.finishWaterCreation()}
          onCancelWaterCreation={() => controllerRef.current?.cancelWaterCreation()}
          onAlignAxis={(axis) => controllerRef.current?.alignAxis(axis)}
          onToggleProjection={() => void controllerRef.current?.toggleProjection()}
          onResetOverview={() => controllerRef.current?.resetOverview()}
          onPreviewSpawnView={() => handleSwitchViewTab('game')}
        />
      </div>
    </div>
  );
}
