import type { Camera as ThreeCamera, Object3D as ThreeObject3D } from 'three';
import {
  TransformControls,
  type TransformControlsMode,
} from 'three/addons/controls/TransformControls.js';
import {
  BoxGeometry,
  Euler,
  Group,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  Raycaster,
  SphereGeometry,
  Vector2,
  Vector3,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
} from 'three/webgpu';
import type { DocumentStore } from '../core/document-store';
import type { GameplaySession } from '../gameplay/gameplay-session';
import type { TransformSpec } from '../schemas/prefab';

export type TransformSpace = 'world' | 'local';
export interface ViewportControlsOptions {
  store: DocumentStore;
  canvas: HTMLCanvasElement;
  scene: Scene;
  camera: PerspectiveCamera;
  gameplaySession?: GameplaySession;
  onSelectInstance?: (instanceId: string | null) => void;
  onStateChange?: () => void;
}
export interface ViewportTransformState {
  mode: TransformControlsMode;
  space: TransformSpace;
  snapEnabled: boolean;
  selectedInstanceId: string | null;
}

const MARKER_COLORS: Record<string, number> = {
  'gameplay/player_spawn': 0x38bdf8,
  'gameplay/enemy_spawn': 0xf87171,
  'gameplay/encounter_trigger': 0xfacc15,
};
const KEY_MODES: Record<string, TransformControlsMode> = {
  KeyW: 'translate',
  KeyE: 'rotate',
  KeyR: 'scale',
};
const roundN = (n: number, d: number) => Number(n.toFixed(d));
const isEditableFocused = () => {
  const el = document.activeElement;
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  );
};
function resolveInstanceId(obj: Object3D | null): string | null {
  for (let curr: Object3D | null = obj; curr; curr = curr.parent) {
    if (typeof curr.userData?.instanceId === 'string') return curr.userData.instanceId;
    if (curr.name.startsWith('Enemy_')) return curr.name.slice(6);
  }
  return null;
}

export class ViewportControls {
  private readonly transformControls: TransformControls;
  private readonly gizmoHelper: Object3D;
  private readonly intentMarkersGroup = new Group();
  private readonly markerObjects = new Map<string, Group>();
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private readonly flyEuler = new Euler(0, 0, 0, 'YXZ');
  private readonly fwdVec = new Vector3();
  private readonly rightVec = new Vector3();
  private readonly heldKeys = new Set<string>();
  private st = {
    active: false,
    mode: 'edit' as 'edit' | 'play',
    selectedId: null as string | null,
    txMode: 'translate' as TransformControlsMode,
    space: 'world' as TransformSpace,
    snap: false,
    rightDrag: false,
    dirtyDrag: false,
    wasGizmoDrag: false,
    rafId: 0,
    lastTickMs: 0,
    lastLevelRev: 0,
    disposed: false,
  };
  private lastMouse = { x: 0, y: 0 };
  private leftDownPos: { x: number; y: number } | null = null;
  private storeUnsubscribe: (() => void) | null = null;

  constructor(private readonly opts: ViewportControlsOptions) {
    this.transformControls = new TransformControls(
      opts.camera as unknown as ThreeCamera,
      opts.canvas,
    );
    this.transformControls.enabled = false;
    this.gizmoHelper = this.transformControls.getHelper() as unknown as Object3D;
    this.gizmoHelper.visible = false;
    this.intentMarkersGroup.name = 'EditorIntentMarkers';
    this.intentMarkersGroup.visible = false;
    opts.scene.add(this.gizmoHelper, this.intentMarkersGroup);
    this.bindGizmo(true);
    this.bindListeners(true);
    this.st.lastLevelRev = opts.store.getState().domains.level.revision;
    this.storeUnsubscribe = opts.store.subscribe((s) => {
      if (s.domains.level.revision !== this.st.lastLevelRev) {
        this.st.lastLevelRev = s.domains.level.revision;
        this.syncLevelToScene();
      }
    });
  }

  private bindGizmo(add: boolean): void {
    const tc = this.transformControls;
    const fn = (add ? tc.addEventListener : tc.removeEventListener).bind(tc);
    fn('dragging-changed', this.onGizmoDragging);
    fn('objectChange', this.onGizmoChange);
    fn('mouseUp', this.onGizmoMouseUp);
  }

  private bindListeners(add: boolean): void {
    const c = this.opts.canvas;
    const cFn = (add ? c.addEventListener : c.removeEventListener).bind(c);
    const wFn = (add ? window.addEventListener : window.removeEventListener).bind(window);
    cFn('pointerdown', this.onPointerDown as EventListener);
    cFn('wheel', this.onWheel as EventListener, add ? { passive: true } : undefined);
    cFn('contextmenu', this.onContextMenu as EventListener);
    wFn('pointerup', this.onPointerUp as EventListener);
    wFn('pointermove', this.onPointerMove as EventListener);
    wFn('keydown', this.onKeyDown as EventListener);
    wFn('keyup', this.onKeyUp as EventListener);
    wFn('blur', this.onBlur as EventListener);
  }

  getTransformState = (): ViewportTransformState => ({
    mode: this.st.txMode,
    space: this.st.space,
    snapEnabled: this.st.snap,
    selectedInstanceId: this.st.selectedId,
  });
  isEditModeActive = () => this.st.active && this.st.mode === 'edit';

  setEditorActive(active: boolean, mode: 'edit' | 'play'): void {
    if (this.st.disposed) return;
    this.st.active = active;
    this.st.mode = mode;
    const editActive = this.isEditModeActive();
    this.opts.gameplaySession?.setPaused(editActive);
    this.transformControls.enabled = editActive;
    this.intentMarkersGroup.visible = editActive;
    if (editActive) {
      if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
      this.flyEuler.setFromQuaternion(this.opts.camera.quaternion, 'YXZ');
      this.syncIntentMarkers();
      this.attachSelection();
      this.startFlyLoop();
    } else {
      if (this.st.rafId !== 0) {
        window.cancelAnimationFrame(this.st.rafId);
        this.st.rafId = 0;
      }
      this.heldKeys.clear();
      this.st.rightDrag = false;
      this.transformControls.detach();
      this.gizmoHelper.visible = false;
    }
    this.opts.onStateChange?.();
  }

  selectInstance(instanceId: string | null): void {
    this.st.selectedId = instanceId;
    if (this.isEditModeActive()) this.attachSelection();
    this.opts.onStateChange?.();
  }
  setTransformMode(mode: TransformControlsMode): void {
    this.st.txMode = mode;
    this.transformControls.setMode(mode);
    this.opts.onStateChange?.();
  }
  toggleTransformSpace(): TransformSpace {
    this.st.space = this.st.space === 'world' ? 'local' : 'world';
    this.transformControls.setSpace(this.st.space);
    this.opts.onStateChange?.();
    return this.st.space;
  }
  toggleSnap(): boolean {
    this.st.snap = !this.st.snap;
    this.transformControls.setTranslationSnap(this.st.snap ? 0.5 : null);
    this.transformControls.setRotationSnap(this.st.snap ? MathUtils.degToRad(15) : null);
    this.transformControls.setScaleSnap(this.st.snap ? 0.1 : null);
    this.opts.onStateChange?.();
    return this.st.snap;
  }
  focusSelected(): void {
    const target =
      this.st.selectedId && this.isEditModeActive()
        ? this.resolveTargetObject(this.st.selectedId)
        : null;
    if (!target) return;
    const pos = target.getWorldPosition(new Vector3());
    const dir = new Vector3(0, 0, -1).applyQuaternion(this.opts.camera.quaternion);
    this.opts.camera.position.copy(pos).addScaledVector(dir, -7.5);
    this.opts.camera.position.y = Math.max(this.opts.camera.position.y, pos.y + 2.5);
    this.opts.camera.lookAt(pos);
    this.flyEuler.setFromQuaternion(this.opts.camera.quaternion, 'YXZ');
  }

  addPrefabInstance(prefabId: string): string {
    const dir = new Vector3(0, 0, -1).applyQuaternion(this.opts.camera.quaternion);
    const sp = this.opts.camera.position.clone().addScaledVector(dir, 5.5);
    const gy = this.getTerrainHeight(sp.x, sp.z);
    if (Number.isFinite(gy)) sp.y = gy + 0.5;
    const used = new Set(
      this.opts.store
        .getState()
        .getEffectiveState('level')
        .instances.map((i) => i.id),
    );
    const slug = prefabId.split('/').pop() ?? 'prop';
    let n = 1;
    while (used.has(`${slug}_${n}`)) n++;
    const id = `${slug}_${n}`;
    const tr: TransformSpec = {
      translation: [roundN(sp.x, 2), roundN(sp.y, 2), roundN(sp.z, 2)],
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      scale: [1, 1, 1],
    };
    const extra =
      prefabId === 'gameplay/enemy_spawn' ? { enemyArchetype: 'placeholder_grunt' } : {};
    this.opts.store
      .getState()
      .updateDraft(
        'level',
        (d) => void d.instances.push({ id, prefab: prefabId, transform: tr, ...extra }),
        `Add ${id}`,
      );
    this.selectInstance(id);
    this.opts.onSelectInstance?.(id);
    return id;
  }

  deleteInstance(instanceId: string): void {
    this.opts.store.getState().updateDraft(
      'level',
      (d) => {
        d.instances = d.instances.filter((i) => i.id !== instanceId);
      },
      `Delete ${instanceId}`,
    );
    if (this.st.selectedId === instanceId) {
      this.selectInstance(null);
      this.opts.onSelectInstance?.(null);
    }
  }

  private getTerrainHeight(x: number, z: number): number {
    const wp = this.opts.gameplaySession?.worldProps as
      | { sampleTerrainHeight?: ((x: number, z: number) => number) | null }
      | undefined;
    return wp?.sampleTerrainHeight ? wp.sampleTerrainHeight(x, z) : 0;
  }

  private syncLevelToScene(): void {
    if (this.st.disposed) return;
    const s = this.opts.store.getState();
    this.opts.gameplaySession?.worldProps.syncFromLevel(
      s.getEffectiveState('level'),
      s.getEffectiveState('prefabs'),
    );
    if (this.isEditModeActive()) {
      this.syncIntentMarkers();
      this.attachSelection();
    }
  }

  private syncIntentMarkers(): void {
    for (const grp of this.markerObjects.values()) this.intentMarkersGroup.remove(grp);
    this.markerObjects.clear();
    const s = this.opts.store.getState();
    const prefabs = s.getEffectiveState('prefabs');
    for (const inst of s.getEffectiveState('level').instances) {
      const def = prefabs.prefabs[inst.prefab];
      if (def?.source.kind !== 'Concrete' || def.source.spec.body.kind !== 'IntentMarker') continue;
      const geo =
        inst.prefab === 'gameplay/encounter_trigger'
          ? new BoxGeometry(1.2, 1.2, 1.2)
          : new SphereGeometry(0.42, 12, 10);
      const mat = new MeshBasicMaterial({
        color: MARKER_COLORS[inst.prefab] ?? 0x34d399,
        wireframe: true,
        transparent: true,
        opacity: 0.85,
      });
      const grp = new Group();
      grp.name = `Marker_${inst.id}`;
      grp.userData.instanceId = inst.id;
      const mesh = new Mesh(geo, mat);
      mesh.userData.instanceId = inst.id;
      grp.add(mesh);
      const [tx, ty, tz] = inst.transform.translation;
      const r = inst.transform.rotation;
      grp.position.set(tx, ty === 0 ? this.getTerrainHeight(tx, tz) + 0.5 : ty, tz);
      grp.quaternion.set(r.x, r.y, r.z, r.w);
      grp.scale.set(...inst.transform.scale);
      this.intentMarkersGroup.add(grp);
      this.markerObjects.set(inst.id, grp);
    }
  }

  private resolveTargetObject = (id: string): Object3D | null =>
    this.opts.gameplaySession?.worldProps.getPropObject(id) ?? this.markerObjects.get(id) ?? null;

  private attachSelection(): void {
    const target =
      this.isEditModeActive() && this.st.selectedId
        ? this.resolveTargetObject(this.st.selectedId)
        : null;
    if (!target) {
      this.transformControls.detach();
      this.gizmoHelper.visible = false;
      return;
    }
    this.transformControls.attach(target as unknown as ThreeObject3D);
    this.gizmoHelper.visible = true;
  }

  private readonly onGizmoDragging = (e: { value?: unknown }) => {
    if (e.value) {
      this.st.dirtyDrag = false;
      this.st.wasGizmoDrag = true;
    }
  };
  private readonly onGizmoChange = () => {
    this.st.dirtyDrag = true;
  };
  private readonly onGizmoMouseUp = () => {
    const id = this.st.selectedId;
    const obj = this.transformControls.object as unknown as Object3D | undefined;
    if (!this.st.dirtyDrag || !id || !obj) return;
    this.st.dirtyDrag = false;
    const {
      position: p,
      quaternion: q,
      scale: s,
    } = obj as { position: Vector3; quaternion: Quaternion; scale: Vector3 };
    const tr: TransformSpec = {
      translation: [roundN(p.x, 3), roundN(p.y, 3), roundN(p.z, 3)],
      rotation: { x: roundN(q.x, 4), y: roundN(q.y, 4), z: roundN(q.z, 4), w: roundN(q.w, 4) },
      scale: [roundN(s.x, 3), roundN(s.y, 3), roundN(s.z, 3)],
    };
    this.opts.store.getState().updateDraft(
      'level',
      (d) => {
        const inst = d.instances.find((item) => item.id === id);
        if (inst) inst.transform = tr;
      },
      `Transform ${id}`,
    );
  };

  private readonly onPointerDown = (e: PointerEvent) => {
    if (!this.isEditModeActive()) return;
    if (e.button === 2) {
      this.st.rightDrag = true;
      this.lastMouse = { x: e.clientX, y: e.clientY };
    } else if (e.button === 0) {
      this.leftDownPos = { x: e.clientX, y: e.clientY };
      this.st.wasGizmoDrag = false;
    }
  };
  private readonly onPointerMove = (e: PointerEvent) => {
    if (!this.isEditModeActive() || !this.st.rightDrag) return;
    const dx = e.movementX || e.movementY ? e.movementX : e.clientX - this.lastMouse.x;
    const dy = e.movementX || e.movementY ? e.movementY : e.clientY - this.lastMouse.y;
    this.lastMouse = { x: e.clientX, y: e.clientY };
    this.flyEuler.y -= dx * 0.0035;
    this.flyEuler.x = MathUtils.clamp(this.flyEuler.x - dy * 0.0035, -1.5, 1.5);
    this.opts.camera.quaternion.setFromEuler(this.flyEuler);
  };
  private readonly onPointerUp = (e: PointerEvent) => {
    if (e.button === 2) {
      this.st.rightDrag = false;
      return;
    }
    if (e.button !== 0 || !this.isEditModeActive() || !this.leftDownPos) return;
    const down = this.leftDownPos;
    this.leftDownPos = null;
    if (this.st.wasGizmoDrag || this.transformControls.axis !== null) {
      this.st.wasGizmoDrag = false;
      return;
    }
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
    const r = this.opts.canvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    this.ndc.set(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      -((e.clientY - r.top) / r.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, this.opts.camera);
    const gs = this.opts.gameplaySession;
    const roots: Object3D[] = [
      ...this.intentMarkersGroup.children,
      ...(gs ? [...gs.worldProps.group.children, ...gs.enemySystem.group.children] : []),
    ];
    const hits = this.raycaster.intersectObjects(roots, true);
    const hitId = hits.length ? resolveInstanceId(hits[0]!.object) : null;
    this.selectInstance(hitId);
    this.opts.onSelectInstance?.(hitId);
  };
  private readonly onWheel = (e: WheelEvent) => {
    if (this.isEditModeActive()) {
      this.fwdVec.set(0, 0, -1).applyQuaternion(this.opts.camera.quaternion);
      this.opts.camera.position.addScaledVector(this.fwdVec, -Math.sign(e.deltaY) * 1.8);
    }
  };
  private readonly onContextMenu = (e: MouseEvent) => {
    if (this.isEditModeActive()) e.preventDefault();
  };
  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (!this.isEditModeActive()) return;
    this.heldKeys.add(e.code);
    if (this.st.rightDrag || e.ctrlKey || e.metaKey || e.altKey || isEditableFocused()) return;
    const m = KEY_MODES[e.code];
    if (m) this.setTransformMode(m);
    else if (e.code === 'KeyX') this.toggleTransformSpace();
    else if (e.code === 'KeyG') this.toggleSnap();
    else if (e.code === 'KeyF') this.focusSelected();
  };
  private readonly onKeyUp = (e: KeyboardEvent) => void this.heldKeys.delete(e.code);
  private readonly onBlur = () => {
    this.heldKeys.clear();
    this.st.rightDrag = false;
  };

  private startFlyLoop(): void {
    if (this.st.rafId !== 0) return;
    this.st.lastTickMs = performance.now();
    const tick = (nowMs: number) => {
      if (!this.isEditModeActive() || this.st.disposed) {
        this.st.rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (nowMs - this.st.lastTickMs) / 1000));
      this.st.lastTickMs = nowMs;
      if (!isEditableFocused()) {
        const fly = this.st.rightDrag;
        const k = (c: string) => (this.heldKeys.has(c) ? 1 : 0);
        const fwd = (fly ? k('KeyW') - k('KeyS') : 0) + k('ArrowUp') - k('ArrowDown');
        const strafe = (fly ? k('KeyD') - k('KeyA') : 0) + k('ArrowRight') - k('ArrowLeft');
        const vert = fly ? k('KeyE') - k('KeyQ') : 0;
        if (fwd || strafe || vert) {
          const sp = 14 * (k('ShiftLeft') || k('ShiftRight') ? 2.6 : 1) * dt;
          this.fwdVec.set(0, 0, -1).applyQuaternion(this.opts.camera.quaternion);
          this.rightVec.set(1, 0, 0).applyQuaternion(this.opts.camera.quaternion);
          this.opts.camera.position
            .addScaledVector(this.fwdVec, fwd * sp)
            .addScaledVector(this.rightVec, strafe * sp);
          this.opts.camera.position.y += vert * sp;
        }
      }
      this.st.rafId = window.requestAnimationFrame(tick);
    };
    this.st.rafId = window.requestAnimationFrame(tick);
  }

  dispose(): void {
    if (this.st.disposed) return;
    this.st.disposed = true;
    if (this.st.rafId !== 0) window.cancelAnimationFrame(this.st.rafId);
    this.st.rafId = 0;
    this.opts.gameplaySession?.setPaused(false);
    this.storeUnsubscribe?.();
    this.storeUnsubscribe = null;
    this.bindGizmo(false);
    this.transformControls.detach();
    this.transformControls.dispose();
    this.opts.scene.remove(this.gizmoHelper, this.intentMarkersGroup);
    this.bindListeners(false);
    this.markerObjects.clear();
  }
}
