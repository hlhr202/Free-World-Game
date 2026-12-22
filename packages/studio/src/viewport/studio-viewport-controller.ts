import {
  Raycaster,
  Vector2,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
} from 'three/webgpu';
import type { EngineHost, GameplaySession } from '@free-world/engine';
import type { DocumentStore } from '@free-world/shared';
import type {
  MarqueeRect,
  SnapSettings,
  StudioDragAssetPayload,
  StudioSelection,
  TransformSpace,
  ViewAxisDirection,
  ViewportToolMode,
  WaterConfluenceSnapInfo,
  WaterCreationMode,
} from '../state/studio-types';
import {
  createIslandWaterBody,
  createLakeWaterBody,
  createRiverWaterBody,
} from '../state/water-mutations';
import { EditorCameraController } from './camera-rig-editor';
import { raycastGroundAndProps, StudioSpatialHelpers } from './spatial-helpers';
import { EditorSplineSystem } from './spline-handles';
import {
  bindViewportSubscriptions,
  computeGroundPointInFrontOfCamera,
  computeViewportMarqueeRect,
  focusViewportOnSelection,
} from './viewport-focus';
import { ViewportGizmoDriver } from './viewport-gizmo-driver';
import {
  instantiateDroppedAsset,
  isEditableElementFocused,
  performViewportMarqueeSelect,
  performViewportSingleClick,
} from './viewport-picking';

export interface StudioViewportControllerOptions {
  store: DocumentStore;
  canvas: HTMLCanvasElement;
  scene: Scene;
  camera: PerspectiveCamera;
  engineHost?: EngineHost | undefined;
  gameplaySession?: GameplaySession | undefined;
  onSelect: (selection: StudioSelection) => void;
  onToolChange?: ((tool: ViewportToolMode) => void) | undefined;
  onSpaceChange?: ((space: TransformSpace) => void) | undefined;
  onSnapToggle?: (() => void) | undefined;
  onMarqueeChange?: ((rect: MarqueeRect | null) => void) | undefined;
  onFlySpeedChange?: ((speedMps: number) => void) | undefined;
  onProjectionChange?: ((isOrthographic: boolean) => void) | undefined;
  onWaterCreationModeChange?: ((mode: WaterCreationMode) => void) | undefined;
  onWaterDraftCountChange?: ((count: number) => void) | undefined;
  onConfluenceSnapChange?: ((snap: WaterConfluenceSnapInfo | null) => void) | undefined;
  onTraceSpringRiver?: ((startX: number, startZ: number) => void) | undefined;
  onNotice?:
    | ((message: string, level?: 'info' | 'success' | 'warning' | 'error') => void)
    | undefined;
}

export class StudioViewportController {
  readonly cameraCtrl: EditorCameraController;
  readonly helpers: StudioSpatialHelpers;
  readonly splines: EditorSplineSystem;
  private readonly gizmo: ViewportGizmoDriver;
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private readonly heldKeys = new Set<string>();

  private active = false;
  private mode: 'edit' | 'play' = 'edit';
  private viewTab: 'scene' | 'game' = 'scene';
  private tool: ViewportToolMode = 'translate';
  private space: TransformSpace = 'world';
  private selection: StudioSelection = null;
  private waterCreationMode: WaterCreationMode = null;
  private waterDraftPoints: Array<[number, number]> = [];
  private dragMode: 'none' | 'fly' | 'orbit' | 'pan' | 'marquee' = 'none';
  private pointerDownPos: { x: number; y: number } | null = null;
  private rightDownPos: { x: number; y: number } | null = null;
  private altClickInsertCandidate = false;
  private lastMouse = { x: 0, y: 0 };
  private rafId = 0;
  private lastTickMs = 0;
  private unsubAll: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly opts: StudioViewportControllerOptions) {
    this.cameraCtrl = new EditorCameraController({
      camera: opts.camera,
      engineHost: opts.engineHost,
      onFlySpeedChange: opts.onFlySpeedChange,
      onProjectionChange: opts.onProjectionChange,
    });
    this.helpers = new StudioSpatialHelpers(opts.scene);
    this.splines = new EditorSplineSystem(opts.scene, opts.store, this.sampleTerrainHeight);
    this.gizmo = new ViewportGizmoDriver({
      store: opts.store,
      camera: opts.camera,
      canvas: opts.canvas,
      scene: opts.scene,
      helpers: this.helpers,
      splines: this.splines,
      resolveSceneObject: this.resolveSceneObject,
      sampleTerrainHeight: this.sampleTerrainHeight,
      onConfluenceSnapChange: opts.onConfluenceSnapChange,
    });

    this.bindEvents(true);
    this.unsubAll = bindViewportSubscriptions({
      store: opts.store,
      engineHost: opts.engineHost,
      gameplaySession: opts.gameplaySession,
      isEditActive: this.isInteractiveSceneEdit,
      onSync: ({ levelChanged, terrainChanged }) => {
        if (levelChanged) this.helpers.syncIntentMarkers(opts.store, this.sampleTerrainHeight);
        if (terrainChanged) this.rebuildSplineOverlay();
        if (!this.gizmo.isDragging()) this.gizmo.syncAttachment();
      },
    });
  }

  readonly sampleTerrainHeight = (x: number, z: number): number =>
    this.opts.engineHost
      ? this.opts.engineHost.sampleTerrainHeight(x, z)
      : (this.opts.gameplaySession?.sampleTerrainHeight(x, z) ?? 0);

  private readonly resolveSceneObject = (id: string): Object3D | null =>
    this.opts.gameplaySession?.worldProps.getPropObject(id) ??
    this.helpers.getMarkerObject(id) ??
    null;

  isInteractiveSceneEdit = (): boolean =>
    this.active && this.mode === 'edit' && this.viewTab === 'scene';

  private bindEvents(add: boolean): void {
    const c = this.opts.canvas;
    if (add) {
      c.addEventListener('pointerdown', this.onPointerDown);
      c.addEventListener('wheel', this.onWheel, { passive: false });
      c.addEventListener('contextmenu', this.onContextMenu);
      window.addEventListener('pointermove', this.onPointerMove);
      window.addEventListener('pointerup', this.onPointerUp);
      window.addEventListener('keydown', this.onKeyDown);
      window.addEventListener('keyup', this.onKeyUp);
      window.addEventListener('blur', this.onBlur);
      return;
    }
    c.removeEventListener('pointerdown', this.onPointerDown);
    c.removeEventListener('wheel', this.onWheel);
    c.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }

  private rebuildSplineOverlay(): void {
    this.splines.rebuild(
      this.selection,
      this.waterCreationMode
        ? { mode: this.waterCreationMode, points: this.waterDraftPoints }
        : undefined,
    );
  }

  setState(params: {
    active: boolean;
    mode: 'edit' | 'play';
    viewTab: 'scene' | 'game';
    tool: ViewportToolMode;
    space: TransformSpace;
    snap: SnapSettings;
    gridVisible: boolean;
    splinesVisible: boolean;
    selection: StudioSelection;
    waterCreationMode?: WaterCreationMode | undefined;
  }): void {
    if (this.disposed) return;
    const wasEdit = this.isInteractiveSceneEdit();
    const prevCreationMode = this.waterCreationMode;
    this.active = params.active;
    this.mode = params.mode;
    this.viewTab = params.viewTab;
    this.tool = params.tool;
    this.space = params.space;
    this.selection = params.selection;
    this.waterCreationMode = params.waterCreationMode ?? null;
    if (prevCreationMode !== this.waterCreationMode) {
      this.waterDraftPoints = [];
      this.opts.onWaterDraftCountChange?.(0);
    }

    const editNow = this.isInteractiveSceneEdit();
    if (!this.opts.engineHost) {
      this.opts.gameplaySession?.setPaused(this.active && this.mode === 'edit');
    }

    this.helpers.setGridEnabled(params.gridVisible);
    this.helpers.setEditActive(editNow);
    this.splines.setSplinesVisible(params.splinesVisible, editNow);

    if (editNow) {
      if (!wasEdit) {
        if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
        this.cameraCtrl.syncFromCamera();
        this.startLoop();
      }
      this.helpers.syncIntentMarkers(this.opts.store, this.sampleTerrainHeight);
      this.rebuildSplineOverlay();
    } else {
      this.stopLoop();
      this.heldKeys.clear();
      this.dragMode = 'none';
      this.opts.onMarqueeChange?.(null);
    }
    this.gizmo.configure({
      editActive: editNow && !this.waterCreationMode,
      tool: params.tool,
      space: params.space,
      snap: params.snap,
      selection: params.selection,
    });
  }

  finishWaterCreation(): void {
    const mode = this.waterCreationMode;
    const pts = [...this.waterDraftPoints];
    if (mode === 'lake-polygon' && pts.length >= 3) {
      const id = createLakeWaterBody(this.opts.store, pts, this.sampleTerrainHeight);
      if (id) {
        this.opts.onSelect({
          kind: 'waterBody',
          waterBodyId: id,
          pointIndex: 0,
          handlePart: 'center',
        });
        this.opts.onToolChange?.('spline');
        this.opts.onNotice?.(`已闭合创建湖泊（${pts.length} 控制点）`, 'success');
      }
    } else if (mode === 'river-draw' && pts.length >= 2) {
      const id = createRiverWaterBody(this.opts.store, pts);
      if (id) {
        this.opts.onSelect({
          kind: 'waterBody',
          waterBodyId: id,
          pointIndex: 0,
          handlePart: 'center',
        });
        this.opts.onToolChange?.('spline');
        this.opts.onNotice?.(`已创建手绘河流（${pts.length} 节点）`, 'success');
      }
    }
    this.waterDraftPoints = [];
    this.opts.onWaterDraftCountChange?.(0);
    this.opts.onWaterCreationModeChange?.(null);
    this.rebuildSplineOverlay();
  }

  cancelWaterCreation(): void {
    this.waterDraftPoints = [];
    this.opts.onWaterDraftCountChange?.(0);
    this.opts.onWaterCreationModeChange?.(null);
    this.rebuildSplineOverlay();
  }

  private updateNdc(clientX: number, clientY: number): DOMRect | null {
    const r = this.opts.canvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    this.ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    return r;
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!this.isInteractiveSceneEdit()) return;
    this.lastMouse = { x: e.clientX, y: e.clientY };
    this.altClickInsertCandidate = false;
    if (e.button === 2) {
      this.rightDownPos = { x: e.clientX, y: e.clientY };
      this.dragMode = 'fly';
      return;
    }
    if (e.button === 1 || (e.button === 0 && this.tool === 'hand' && !e.altKey)) {
      e.preventDefault();
      this.dragMode = 'pan';
      return;
    }
    if (e.button === 0 && e.altKey) {
      e.preventDefault();
      if (
        this.tool === 'spline' &&
        (this.selection?.kind === 'waterBody' ||
          this.selection?.kind === 'coastline' ||
          this.selection?.kind === 'constraint')
      ) {
        this.altClickInsertCandidate = true;
        this.pointerDownPos = { x: e.clientX, y: e.clientY };
      }
      this.dragMode = 'orbit';
      return;
    }
    if (e.button === 0 && !this.gizmo.hasActiveAxis()) {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.isInteractiveSceneEdit()) return;
    const dx = e.clientX - this.lastMouse.x;
    const dy = e.clientY - this.lastMouse.y;
    this.lastMouse = { x: e.clientX, y: e.clientY };

    if (this.dragMode === 'fly') {
      this.cameraCtrl.freeLook(dx, dy);
      return;
    }
    if (this.dragMode === 'orbit') {
      this.cameraCtrl.orbit(dx, dy);
      return;
    }
    if (this.dragMode === 'pan') {
      this.cameraCtrl.pan(dx, dy);
      return;
    }

    if (this.pointerDownPos && !this.gizmo.isDragging() && !this.gizmo.hasActiveAxis()) {
      const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (dist > 5 && this.tool !== 'spline') {
        this.dragMode = 'marquee';
        this.opts.onMarqueeChange?.(
          computeViewportMarqueeRect(this.opts.canvas, this.pointerDownPos, e.clientX, e.clientY),
        );
      }
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    const prevMode = this.dragMode;
    const downPos = this.pointerDownPos;
    const rightDown = this.rightDownPos;
    const altInsert = this.altClickInsertCandidate;
    this.pointerDownPos = null;
    this.rightDownPos = null;
    this.altClickInsertCandidate = false;

    if (prevMode === 'fly') {
      this.dragMode = 'none';
      if (
        e.button === 2 &&
        rightDown &&
        this.waterCreationMode &&
        Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y) <= 5
      ) {
        if (
          (this.waterCreationMode === 'lake-polygon' && this.waterDraftPoints.length >= 3) ||
          (this.waterCreationMode === 'river-draw' && this.waterDraftPoints.length >= 2)
        ) {
          this.finishWaterCreation();
        } else {
          this.cancelWaterCreation();
        }
      }
      return;
    }
    if (prevMode === 'orbit') {
      this.dragMode = 'none';
      if (
        altInsert &&
        downPos &&
        Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) <= 5 &&
        this.updateNdc(e.clientX, e.clientY)
      ) {
        performViewportSingleClick({
          e,
          raycaster: this.raycaster,
          ndc: this.ndc,
          camera: this.opts.camera,
          store: this.opts.store,
          tool: this.tool,
          selection: this.selection,
          helpers: this.helpers,
          splines: this.splines,
          gameplaySession: this.opts.gameplaySession,
          sampleTerrainHeight: this.sampleTerrainHeight,
          onSelect: this.opts.onSelect,
          onNotice: this.opts.onNotice,
        });
      }
      return;
    }
    if (prevMode === 'pan') {
      this.dragMode = 'none';
      return;
    }
    if (prevMode === 'marquee' && downPos) {
      this.dragMode = 'none';
      this.opts.onMarqueeChange?.(null);
      performViewportMarqueeSelect({
        start: downPos,
        end: { x: e.clientX, y: e.clientY },
        e,
        canvas: this.opts.canvas,
        camera: this.opts.camera,
        store: this.opts.store,
        selection: this.selection,
        resolveSceneObject: this.resolveSceneObject,
        onSelect: this.opts.onSelect,
      });
      return;
    }
    if (e.button !== 0 || !downPos || !this.isInteractiveSceneEdit()) return;
    if (this.gizmo.isDragging() || this.gizmo.hasActiveAxis()) return;
    if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) <= 5) {
      if (!this.updateNdc(e.clientX, e.clientY)) return;
      if (this.waterCreationMode) {
        const hit = raycastGroundAndProps({
          raycaster: this.raycaster,
          camera: this.opts.camera,
          ndc: this.ndc,
          gameplaySession: this.opts.gameplaySession,
          sampleTerrainHeight: this.sampleTerrainHeight,
        });
        if (!hit) return;
        if (this.waterCreationMode === 'spring-valley') {
          this.opts.onTraceSpringRiver?.(hit[0], hit[2]);
          this.cancelWaterCreation();
          return;
        }
        if (this.waterCreationMode === 'island-place') {
          const id = createIslandWaterBody(this.opts.store, [hit[0], hit[2]]);
          if (id) {
            this.opts.onSelect({
              kind: 'waterBody',
              waterBodyId: id,
              pointIndex: 0,
              handlePart: 'center',
            });
            this.opts.onToolChange?.('spline');
            this.opts.onNotice?.('已在点击位置创建水中沙洲岛', 'success');
          }
          this.cancelWaterCreation();
          return;
        }
        this.waterDraftPoints.push([hit[0], hit[2]]);
        this.opts.onWaterDraftCountChange?.(this.waterDraftPoints.length);
        this.rebuildSplineOverlay();
        return;
      }

      performViewportSingleClick({
        e,
        raycaster: this.raycaster,
        ndc: this.ndc,
        camera: this.opts.camera,
        store: this.opts.store,
        tool: this.tool,
        selection: this.selection,
        helpers: this.helpers,
        splines: this.splines,
        gameplaySession: this.opts.gameplaySession,
        sampleTerrainHeight: this.sampleTerrainHeight,
        onSelect: this.opts.onSelect,
        onNotice: this.opts.onNotice,
      });
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    if (!this.isInteractiveSceneEdit()) return;
    e.preventDefault();
    this.cameraCtrl.handleWheel(e.deltaY, this.dragMode === 'fly');
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    if (this.isInteractiveSceneEdit()) e.preventDefault();
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.isInteractiveSceneEdit()) return;
    this.heldKeys.add(e.code);
    if (this.waterCreationMode && !isEditableElementFocused()) {
      if (e.code === 'Enter') {
        e.preventDefault();
        this.finishWaterCreation();
        return;
      }
      if (e.code === 'Escape') {
        e.preventDefault();
        this.cancelWaterCreation();
        return;
      }
    }
    if (
      this.dragMode === 'fly' ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      isEditableElementFocused()
    ) {
      return;
    }
    if (e.code === 'KeyQ') this.opts.onToolChange?.('hand');
    else if (e.code === 'KeyW') this.opts.onToolChange?.('translate');
    else if (e.code === 'KeyE') this.opts.onToolChange?.('rotate');
    else if (e.code === 'KeyR') this.opts.onToolChange?.('scale');
    else if (e.code === 'KeyX') {
      this.opts.onSpaceChange?.(this.space === 'world' ? 'local' : 'world');
    } else if (e.code === 'KeyG') this.opts.onSnapToggle?.();
    else if (e.code === 'KeyF') this.focusSelection();
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => void this.heldKeys.delete(e.code);
  private readonly onBlur = (): void => {
    this.heldKeys.clear();
    this.dragMode = 'none';
  };

  focusSelection(override?: StudioSelection): void {
    focusViewportOnSelection({
      selection: override ?? this.selection,
      store: this.opts.store,
      cameraCtrl: this.cameraCtrl,
      helpers: this.helpers,
      splines: this.splines,
      resolveSceneObject: this.resolveSceneObject,
    });
  }

  alignAxis = (axis: ViewAxisDirection): void => this.cameraCtrl.alignAxis(axis);
  toggleProjection = (): boolean => this.cameraCtrl.toggleProjection();
  resetOverview = (): void => this.cameraCtrl.resetOverview();

  updateAssetDragOver(clientX: number, clientY: number): [number, number, number] | null {
    if (!this.isInteractiveSceneEdit() || !this.updateNdc(clientX, clientY)) {
      this.helpers.setGhostPreview(null);
      return null;
    }
    const hit = raycastGroundAndProps({
      raycaster: this.raycaster,
      camera: this.opts.camera,
      ndc: this.ndc,
      gameplaySession: this.opts.gameplaySession,
      sampleTerrainHeight: this.sampleTerrainHeight,
      includeProps: true,
    });
    this.helpers.setGhostPreview(hit);
    return hit;
  }

  clearAssetDrag = (): void => this.helpers.setGhostPreview(null);

  dropAssetAt(payload: StudioDragAssetPayload, clientX: number, clientY: number): string | null {
    const hit = this.updateAssetDragOver(clientX, clientY);
    this.helpers.setGhostPreview(null);
    return instantiateDroppedAsset({
      store: this.opts.store,
      payload,
      worldPos: hit ?? this.getPointInFrontOfCamera(7.5),
      sampleTerrainHeight: this.sampleTerrainHeight,
      onSelect: this.opts.onSelect,
      onNotice: this.opts.onNotice,
    });
  }

  getPointInFrontOfCamera = (distanceM = 6.5): [number, number, number] =>
    computeGroundPointInFrontOfCamera(this.opts.camera, this.sampleTerrainHeight, distanceM);

  private startLoop(): void {
    if (this.rafId !== 0) return;
    this.lastTickMs = performance.now();
    const step = (nowMs: number) => {
      if (!this.isInteractiveSceneEdit() || this.disposed) {
        this.rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (nowMs - this.lastTickMs) / 1000));
      this.lastTickMs = nowMs;
      this.cameraCtrl.tick(nowMs, dt, this.dragMode === 'fly', this.heldKeys);
      this.helpers.updateAdaptiveGrid(this.opts.camera, this.sampleTerrainHeight);
      this.splines.tick(nowMs * 0.001);
      this.rafId = window.requestAnimationFrame(step);
    };
    this.rafId = window.requestAnimationFrame(step);
  }

  private stopLoop(): void {
    if (this.rafId !== 0) window.cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopLoop();
    if (!this.opts.engineHost) this.opts.gameplaySession?.setPaused(false);
    this.unsubAll?.();
    this.bindEvents(false);
    this.gizmo.dispose();
    this.helpers.dispose();
    this.splines.dispose();
  }
}
