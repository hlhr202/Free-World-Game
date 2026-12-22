import { TransformControls } from 'three/addons/controls/TransformControls.js';
import {
  Group,
  MathUtils,
  Quaternion,
  Vector3,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
} from 'three/webgpu';
import type { DocumentStore, TransformSpec } from '@free-world/shared';
import { isInstanceLockedInLevel, roundNum } from '../state/level-actions';
import type {
  SnapSettings,
  StudioSelection,
  TransformSpace,
  ViewportToolMode,
  WaterConfluenceSnapInfo,
} from '../state/studio-types';
import type { StudioSpatialHelpers } from './spatial-helpers';
import type { EditorSplineSystem } from './spline-handles';

const DUAL_SPEED_PAUSE_COMMIT_MS = 180;

interface InstanceBaseline {
  id: string;
  pos: Vector3;
  quat: Quaternion;
  scale: Vector3;
}

export interface ViewportGizmoDriverOptions {
  store: DocumentStore;
  camera: PerspectiveCamera;
  canvas: HTMLCanvasElement;
  scene: Scene;
  helpers: StudioSpatialHelpers;
  splines: EditorSplineSystem;
  resolveSceneObject: (id: string) => Object3D | null;
  sampleTerrainHeight: (x: number, z: number) => number;
  onConfluenceSnapChange?: ((snap: WaterConfluenceSnapInfo | null) => void) | undefined;
}

export class ViewportGizmoDriver {
  private readonly transformControls: TransformControls;
  private readonly gizmoHelper: Object3D;
  private readonly gizmoPivot = new Group();
  private selection: StudioSelection = null;
  private tool: ViewportToolMode = 'translate';
  private space: TransformSpace = 'world';
  private dragging = false;
  private dragStartPivotPos = new Vector3();
  private dragStartPivotQuatInv = new Quaternion();
  private dragStartPivotScale = new Vector3(1, 1, 1);
  private dragBaselines: InstanceBaseline[] = [];
  private pauseCommitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: ViewportGizmoDriverOptions) {
    this.gizmoPivot.name = 'StudioGizmoPivot';
    this.transformControls = new TransformControls(opts.camera, opts.canvas);
    this.transformControls.enabled = false;
    this.gizmoHelper = this.transformControls.getHelper();
    this.gizmoHelper.visible = false;
    opts.scene.add(this.gizmoPivot, this.gizmoHelper);
    this.transformControls.addEventListener('dragging-changed', this.onGizmoDragging);
    this.transformControls.addEventListener('objectChange', this.onGizmoObjectChange);
  }

  isDragging = (): boolean => this.dragging;
  hasActiveAxis = (): boolean => this.transformControls.axis !== null;

  configure(params: {
    editActive: boolean;
    tool: ViewportToolMode;
    space: TransformSpace;
    snap: SnapSettings;
    selection: StudioSelection;
  }): void {
    this.tool = params.tool;
    this.space = params.space;
    this.selection = params.selection;

    this.transformControls.setSpace(params.space);
    this.transformControls.setTranslationSnap(
      params.snap.enabled ? params.snap.translateStep : null,
    );
    this.transformControls.setRotationSnap(
      params.snap.enabled ? MathUtils.degToRad(params.snap.rotateStepDeg) : null,
    );
    this.transformControls.setScaleSnap(params.snap.enabled ? params.snap.scaleStep : null);

    if (!params.editActive) {
      this.detach();
      return;
    }
    if (!this.dragging) this.syncAttachment();
  }

  syncAttachment(): void {
    const sel = this.selection;
    if (sel?.kind === 'instances') {
      this.opts.helpers.updateSelectionBox(sel.ids, this.opts.resolveSceneObject);
    } else {
      this.opts.helpers.updateSelectionBox([], this.opts.resolveSceneObject);
    }

    if (this.tool === 'hand' || !sel) {
      this.detach();
      return;
    }

    if (
      sel.kind === 'constraint' ||
      sel.kind === 'mountainChain' ||
      sel.kind === 'waterBody' ||
      sel.kind === 'coastline'
    ) {
      const pos = this.opts.splines.getActivePointWorldPos(sel);
      if (!pos) {
        this.detach();
        return;
      }
      const isVerticalElevationHandle =
        (sel.kind === 'waterBody' || sel.kind === 'constraint') && sel.handlePart === 'elevation';
      this.gizmoPivot.position.copy(pos);
      this.gizmoPivot.quaternion.identity();
      this.gizmoPivot.scale.set(1, 1, 1);
      this.transformControls.setMode('translate');
      this.transformControls.showX = !isVerticalElevationHandle;
      this.transformControls.showY = isVerticalElevationHandle;
      this.transformControls.showZ = !isVerticalElevationHandle;
      this.transformControls.enabled = true;
      this.transformControls.attach(this.gizmoPivot);
      this.gizmoHelper.visible = true;
      return;
    }

    if (sel.kind === 'instances' && this.tool !== 'spline') {
      const level = this.opts.store.getState().getEffectiveState('level');
      const unlocked = sel.ids
        .map((id) => level.instances.find((i) => i.id === id))
        .filter((inst): inst is NonNullable<typeof inst> =>
          Boolean(inst && !isInstanceLockedInLevel(inst, level)),
        );
      const firstUnlocked = unlocked[0];
      if (!firstUnlocked) {
        this.detach();
        return;
      }

      const center = new Vector3();
      for (const inst of unlocked) {
        const obj = this.opts.resolveSceneObject(inst.id);
        center.add(
          obj ? obj.getWorldPosition(new Vector3()) : new Vector3(...inst.transform.translation),
        );
      }
      center.divideScalar(unlocked.length);

      const primary = unlocked.find((i) => i.id === sel.primaryId) ?? firstUnlocked;
      const r = primary.transform.rotation;
      this.gizmoPivot.position.copy(center);
      if (unlocked.length === 1 && this.space === 'local') {
        this.gizmoPivot.quaternion.set(r.x, r.y, r.z, r.w);
      } else {
        this.gizmoPivot.quaternion.identity();
      }
      this.gizmoPivot.scale.set(1, 1, 1);
      this.transformControls.setMode(this.tool);
      this.transformControls.showX = true;
      this.transformControls.showY = true;
      this.transformControls.showZ = true;
      this.transformControls.enabled = true;
      this.transformControls.attach(this.gizmoPivot);
      this.gizmoHelper.visible = true;
      return;
    }

    this.detach();
  }

  detach(): void {
    this.transformControls.enabled = false;
    this.transformControls.detach();
    this.gizmoHelper.visible = false;
  }

  private clearPauseCommitTimer(): void {
    if (this.pauseCommitTimer !== null) {
      clearTimeout(this.pauseCommitTimer);
      this.pauseCommitTimer = null;
    }
  }

  private scheduleDualSpeedPauseCommit(label: string): void {
    this.clearPauseCommitTimer();
    this.pauseCommitTimer = setTimeout(() => {
      this.pauseCommitTimer = null;
      if (!this.dragging) return;
      const storeApi = this.opts.store.getState();
      if (storeApi.activeTransaction) {
        storeApi.commitTransaction();
        storeApi.beginTransaction(label);
      }
    }, DUAL_SPEED_PAUSE_COMMIT_MS);
  }

  private readonly onGizmoDragging = (e: { value?: unknown }): void => {
    const active = Boolean(e.value);
    if (active) {
      this.dragging = true;
      const storeApi = this.opts.store.getState();
      this.dragStartPivotPos.copy(this.gizmoPivot.position);
      this.dragStartPivotQuatInv.copy(this.gizmoPivot.quaternion).invert();
      this.dragStartPivotScale.copy(this.gizmoPivot.scale);
      this.dragBaselines = [];

      if (this.selection?.kind === 'instances') {
        const level = storeApi.getEffectiveState('level');
        for (const id of this.selection.ids) {
          const inst = level.instances.find((i) => i.id === id);
          if (!inst || isInstanceLockedInLevel(inst, level)) continue;
          const obj = this.opts.resolveSceneObject(id);
          const pos = obj
            ? obj.getWorldPosition(new Vector3())
            : new Vector3(...inst.transform.translation);
          const r = inst.transform.rotation;
          this.dragBaselines.push({
            id,
            pos,
            quat: new Quaternion(r.x, r.y, r.z, r.w),
            scale: new Vector3(...inst.transform.scale),
          });
        }
        storeApi.beginTransaction(`变换场景节点 (${this.dragBaselines.length} 项)`);
      } else if (
        this.selection?.kind === 'constraint' ||
        this.selection?.kind === 'mountainChain' ||
        this.selection?.kind === 'waterBody' ||
        this.selection?.kind === 'coastline'
      ) {
        const txLabel =
          this.selection.kind === 'waterBody'
            ? '拖动水体样条手柄'
            : this.selection.kind === 'coastline'
              ? '拖动海岸线控制点'
              : '拖动地形路径控制点';
        storeApi.beginTransaction(txLabel);
      }
      return;
    }

    this.clearPauseCommitTimer();
    this.opts.onConfluenceSnapChange?.(null);
    this.opts.store.getState().commitTransaction();
    this.dragBaselines = [];
    window.setTimeout(() => {
      this.dragging = false;
      this.syncAttachment();
    }, 0);
  };

  private readonly onGizmoObjectChange = (): void => {
    if (!this.dragging || !this.selection) return;
    if (
      this.selection.kind === 'constraint' ||
      this.selection.kind === 'mountainChain' ||
      this.selection.kind === 'waterBody' ||
      this.selection.kind === 'coastline'
    ) {
      const px = this.gizmoPivot.position.x;
      const py = this.gizmoPivot.position.y;
      const pz = this.gizmoPivot.position.z;
      if (this.selection.kind === 'mountainChain') {
        this.gizmoPivot.position.y = this.opts.sampleTerrainHeight(px, pz) + 0.65;
      }
      const confluence = this.opts.splines.updatePointPosition(this.selection, px, pz, py);
      if (this.selection.kind === 'waterBody') {
        this.opts.onConfluenceSnapChange?.(confluence);
        this.opts.splines.rebuild(this.selection, undefined, confluence?.targetKind === 'Ocean');
        this.scheduleDualSpeedPauseCommit('拖动水体样条手柄');
      } else if (this.selection.kind === 'coastline') {
        this.opts.splines.rebuild(this.selection, undefined, true);
        this.scheduleDualSpeedPauseCommit('拖动海岸线控制点');
      } else if (this.selection.kind === 'constraint') {
        this.opts.splines.rebuild(this.selection);
        this.scheduleDualSpeedPauseCommit('拖动地形路径控制点');
      } else {
        this.opts.splines.rebuild(this.selection);
      }
      return;
    }

    if (this.selection.kind === 'instances' && this.dragBaselines.length > 0) {
      const deltaPos = this.gizmoPivot.position.clone().sub(this.dragStartPivotPos);
      const deltaQuat = this.gizmoPivot.quaternion.clone().multiply(this.dragStartPivotQuatInv);
      const sx = this.gizmoPivot.scale.x / (this.dragStartPivotScale.x || 1);
      const sy = this.gizmoPivot.scale.y / (this.dragStartPivotScale.y || 1);
      const sz = this.gizmoPivot.scale.z / (this.dragStartPivotScale.z || 1);

      const nextMap = new Map<string, TransformSpec>();
      for (const base of this.dragBaselines) {
        const rel = base.pos.clone().sub(this.dragStartPivotPos);
        rel.multiply(new Vector3(sx, sy, sz)).applyQuaternion(deltaQuat);
        const nextPos = this.dragStartPivotPos.clone().add(deltaPos).add(rel);
        const nextQuat = deltaQuat.clone().multiply(base.quat).normalize();
        const nextScale = new Vector3(
          Math.max(0.02, base.scale.x * sx),
          Math.max(0.02, base.scale.y * sy),
          Math.max(0.02, base.scale.z * sz),
        );
        nextMap.set(base.id, {
          translation: [roundNum(nextPos.x, 3), roundNum(nextPos.y, 3), roundNum(nextPos.z, 3)],
          rotation: {
            x: roundNum(nextQuat.x, 4),
            y: roundNum(nextQuat.y, 4),
            z: roundNum(nextQuat.z, 4),
            w: roundNum(nextQuat.w, 4),
          },
          scale: [roundNum(nextScale.x, 3), roundNum(nextScale.y, 3), roundNum(nextScale.z, 3)],
        });
      }

      this.opts.store.getState().updateDraft(
        'level',
        (draft) => {
          for (const inst of draft.instances) {
            const tr = nextMap.get(inst.id);
            if (tr) inst.transform = tr;
          }
        },
        '拖动变换手柄',
      );
      this.opts.helpers.updateSelectionBox(this.selection.ids, this.opts.resolveSceneObject);
    }
  };

  dispose(): void {
    this.clearPauseCommitTimer();
    this.transformControls.removeEventListener('dragging-changed', this.onGizmoDragging);
    this.transformControls.removeEventListener('objectChange', this.onGizmoObjectChange);
    this.transformControls.detach();
    this.transformControls.dispose();
    this.opts.scene.remove(this.gizmoPivot, this.gizmoHelper);
  }
}
