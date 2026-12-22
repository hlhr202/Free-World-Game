import { Vector3, type Object3D, type PerspectiveCamera } from 'three/webgpu';
import type { EngineHost, GameplaySession } from '@free-world/engine';
import type { DocumentStore } from '@free-world/shared';
import type { MarqueeRect, StudioSelection } from '../state/studio-types';
import type { EditorCameraController } from './camera-rig-editor';
import type { StudioSpatialHelpers } from './spatial-helpers';
import type { EditorSplineSystem } from './spline-handles';

export function bindViewportSubscriptions(params: {
  store: DocumentStore;
  engineHost?: EngineHost | undefined;
  gameplaySession?: GameplaySession | undefined;
  isEditActive: () => boolean;
  onSync: (opts: { levelChanged: boolean; terrainChanged: boolean }) => void;
}): () => void {
  const { store, engineHost, gameplaySession, isEditActive, onSync } = params;
  let prevLevelRev = store.getState().domains.level.revision;
  let prevPrefabRev = store.getState().domains.prefabs.revision;
  let prevTerrainRev = store.getState().domains.terrainRecipe.revision;

  const storeUnsub = store.subscribe((s) => {
    const levelChanged =
      s.domains.level.revision !== prevLevelRev || s.domains.prefabs.revision !== prevPrefabRev;
    const terrainChanged = s.domains.terrainRecipe.revision !== prevTerrainRev;
    prevLevelRev = s.domains.level.revision;
    prevPrefabRev = s.domains.prefabs.revision;
    prevTerrainRev = s.domains.terrainRecipe.revision;
    if (levelChanged && !engineHost) {
      gameplaySession?.worldProps.syncFromLevel(
        s.getEffectiveState('level'),
        s.getEffectiveState('prefabs'),
      );
    }
    if ((levelChanged || terrainChanged) && isEditActive()) {
      onSync({ levelChanged, terrainChanged });
    }
  });

  const terrainUnsub = engineHost?.subscribeTerrainBuildState((st) => {
    if (st.status === 'idle' && isEditActive()) {
      onSync({ levelChanged: true, terrainChanged: true });
    }
  });

  return () => {
    storeUnsub();
    terrainUnsub?.();
  };
}

export function computeViewportMarqueeRect(
  canvas: HTMLCanvasElement,
  downPos: { x: number; y: number },
  clientX: number,
  clientY: number,
): MarqueeRect {
  const r = canvas.getBoundingClientRect();
  const x1 = Math.max(0, Math.min(r.width, downPos.x - r.left));
  const y1 = Math.max(0, Math.min(r.height, downPos.y - r.top));
  const x2 = Math.max(0, Math.min(r.width, clientX - r.left));
  const y2 = Math.max(0, Math.min(r.height, clientY - r.top));
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

export function computeGroundPointInFrontOfCamera(
  camera: PerspectiveCamera,
  sampleTerrainHeight: (x: number, z: number) => number,
  distanceM = 6.5,
): [number, number, number] {
  const fwd = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const pos = camera.position.clone().addScaledVector(fwd, distanceM);
  return [pos.x, sampleTerrainHeight(pos.x, pos.z), pos.z];
}

export function focusViewportOnSelection(params: {
  selection: StudioSelection;
  store: DocumentStore;
  cameraCtrl: EditorCameraController;
  helpers: StudioSpatialHelpers;
  splines: EditorSplineSystem;
  resolveSceneObject: (id: string) => Object3D | null;
}): void {
  const { selection, store, cameraCtrl, helpers, splines, resolveSceneObject } = params;
  if (!selection) return;

  if (
    selection.kind === 'constraint' ||
    selection.kind === 'mountainChain' ||
    selection.kind === 'waterBody' ||
    selection.kind === 'coastline'
  ) {
    const b = splines.computeBounds(selection);
    if (b) cameraCtrl.focusPoint(b.center, b.radius);
    return;
  }

  const level = store.getState().getEffectiveState('level');
  const targetIds =
    selection.kind === 'instances'
      ? selection.ids
      : selection.kind === 'group'
        ? level.instances.filter((i) => i.parentId === selection.groupId).map((i) => i.id)
        : [];
  if (targetIds.length === 0) return;

  const box = helpers.updateSelectionBox(targetIds, resolveSceneObject);
  if (box && !box.isEmpty()) {
    const center = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    cameraCtrl.focusPoint(center, Math.max(2.5, size.length() * 0.5));
    if (selection.kind !== 'instances') helpers.updateSelectionBox([], resolveSceneObject);
    return;
  }

  const inst = level.instances.find((i) => i.id === targetIds[0]);
  if (inst) cameraCtrl.focusPoint(new Vector3(...inst.transform.translation), 3.5);
}
