import {
  type Raycaster,
  type Vector2,
  Vector3,
  type Object3D,
  type PerspectiveCamera,
} from 'three/webgpu';
import type { GameplaySession } from '@free-world/engine';
import type { DocumentStore } from '@free-world/shared';
import {
  getActiveTerrainRecipeEntry,
  isEditableElementFocused,
  isInstanceLockedInLevel,
  isInstanceVisibleInLevel,
  placePrefabInstanceAt,
  registerExternalModelAndPlace,
} from '../state/level-actions';
import type {
  StudioDragAssetPayload,
  StudioSelection,
  ViewportToolMode,
} from '../state/studio-types';
import { insertCoastlineMidpoint, insertWaterBodyMidpoint } from '../state/water-mutations';
import { raycastGroundAndProps, type StudioSpatialHelpers } from './spatial-helpers';
import { readSplineHandleTag, type EditorSplineSystem } from './spline-handles';
import { insertConstraintMidpoint } from './spline-mutations';
import { findClosestSegmentInsertion } from './water-preview-geometry';

export function resolvePickedInstanceId(obj: Object3D | null): string | null {
  for (let curr: Object3D | null = obj; curr; curr = curr.parent) {
    const rawInstanceId: unknown = curr.userData['instanceId'];
    if (typeof rawInstanceId === 'string') return rawInstanceId;
    if (curr.name.startsWith('Enemy_')) return curr.name.slice(6);
  }
  return null;
}

export function performViewportSingleClick(params: {
  e: PointerEvent;
  raycaster: Raycaster;
  ndc: Vector2;
  camera: PerspectiveCamera;
  store: DocumentStore;
  tool: ViewportToolMode;
  selection: StudioSelection;
  helpers: StudioSpatialHelpers;
  splines: EditorSplineSystem;
  gameplaySession?: GameplaySession | undefined;
  sampleTerrainHeight: (x: number, z: number) => number;
  onSelect: (selection: StudioSelection) => void;
  onNotice?:
    | ((message: string, level?: 'info' | 'success' | 'warning' | 'error') => void)
    | undefined;
}): void {
  const {
    e,
    raycaster,
    ndc,
    camera,
    store,
    tool,
    selection,
    helpers,
    splines,
    gameplaySession,
    sampleTerrainHeight,
    onSelect,
    onNotice,
  } = params;

  raycaster.setFromCamera(ndc, camera);

  if (
    tool === 'spline' &&
    e.altKey &&
    (selection?.kind === 'waterBody' ||
      selection?.kind === 'coastline' ||
      selection?.kind === 'constraint')
  ) {
    const groundHit = raycastGroundAndProps({
      raycaster,
      camera,
      ndc,
      gameplaySession,
      sampleTerrainHeight,
    });
    const { recipe } = getActiveTerrainRecipeEntry(store);
    if (groundHit && recipe) {
      if (selection.kind === 'waterBody') {
        const body = recipe.waterBodies.find((b) => b.id === selection.waterBodyId);
        if (body) {
          const pts = body.kind === 'River' ? body.nodes.map((n) => n.xzM) : body.pointsXzM;
          const hitSeg = findClosestSegmentInsertion(
            groundHit[0],
            groundHit[2],
            pts,
            body.kind !== 'River',
          );
          if (hitSeg) {
            const insertedIdx = insertWaterBodyMidpoint(
              store,
              body.id,
              hitSeg.segmentIndex,
              hitSeg.projectedXz,
            );
            if (insertedIdx >= 0) {
              onSelect({
                kind: 'waterBody',
                waterBodyId: body.id,
                pointIndex: insertedIdx,
                handlePart: 'center',
              });
              onNotice?.(`已在「${body.name}」线段中点插入控制点`, 'success');
            }
          }
        }
      } else if (selection.kind === 'coastline') {
        const hitSeg = findClosestSegmentInsertion(
          groundHit[0],
          groundHit[2],
          recipe.ocean.coastlinePointsXzM,
          true,
        );
        if (hitSeg) {
          const insertedIdx = insertCoastlineMidpoint(
            store,
            hitSeg.segmentIndex,
            hitSeg.projectedXz,
          );
          if (insertedIdx >= 0) {
            onSelect({ kind: 'coastline', pointIndex: insertedIdx });
            onNotice?.('已在海岸线线段中点插入控制点', 'success');
          }
        }
      } else {
        const constraint = recipe.constraints[selection.constraintIndex];
        if (constraint && constraint.nodes.length >= 2) {
          const hitSeg = findClosestSegmentInsertion(
            groundHit[0],
            groundHit[2],
            constraint.nodes.map((n) => n.xzM),
            false,
          );
          if (hitSeg) {
            const insertedIdx = insertConstraintMidpoint(
              store,
              selection.constraintIndex,
              hitSeg.segmentIndex,
              hitSeg.projectedXz,
              sampleTerrainHeight,
            );
            if (insertedIdx >= 0) {
              onSelect({
                kind: 'constraint',
                constraintIndex: selection.constraintIndex,
                pointIndex: insertedIdx,
                handlePart: 'center',
              });
              onNotice?.(`已在路径「${constraint.id}」线段中点插入节点`, 'success');
            }
          }
        }
      }
    }
    return;
  }

  if (
    tool === 'spline' &&
    e.shiftKey &&
    (selection?.kind === 'constraint' ||
      selection?.kind === 'mountainChain' ||
      selection?.kind === 'waterBody' ||
      selection?.kind === 'coastline')
  ) {
    const groundHit = raycastGroundAndProps({
      raycaster,
      camera,
      ndc,
      gameplaySession,
      sampleTerrainHeight,
    });
    if (groundHit) {
      const nextSel = splines.appendPoint(selection, groundHit[0], groundHit[2]);
      onSelect(nextSel);
      onNotice?.('已在地形点击位置追加控制点', 'success');
    }
    return;
  }

  if (splines.isSplinesVisible()) {
    const splineHits = raycaster.intersectObjects([...splines.getHandleMeshes()], false);
    const tag = splineHits[0] ? readSplineHandleTag(splineHits[0].object) : null;
    if (tag) {
      onSelect(tag);
      return;
    }
  }

  const level = store.getState().getEffectiveState('level');
  const roots: Object3D[] = [
    ...helpers.intentMarkersGroup.children,
    ...(gameplaySession
      ? [
          ...gameplaySession.worldProps.group.children,
          ...gameplaySession.enemySystem.group.children,
        ]
      : []),
  ];
  const hits = raycaster.intersectObjects(roots, true);
  let pickedId: string | null = null;
  for (const hit of hits) {
    const id = resolvePickedInstanceId(hit.object);
    if (!id) continue;
    const inst = level.instances.find((item) => item.id === id);
    if (!inst || isInstanceLockedInLevel(inst, level) || !isInstanceVisibleInLevel(inst, level)) {
      continue;
    }
    pickedId = id;
    break;
  }

  const additive = e.shiftKey || e.metaKey || e.ctrlKey;
  if (!pickedId) {
    if (!additive) onSelect(null);
    return;
  }

  if (additive && selection?.kind === 'instances') {
    const exists = selection.ids.includes(pickedId);
    const nextIds = exists
      ? selection.ids.filter((id) => id !== pickedId)
      : [...selection.ids, pickedId];
    const lastNextId = nextIds.at(-1);
    onSelect(
      lastNextId !== undefined ? { kind: 'instances', ids: nextIds, primaryId: lastNextId } : null,
    );
    return;
  }
  onSelect({ kind: 'instances', ids: [pickedId], primaryId: pickedId });
}

export function performViewportMarqueeSelect(params: {
  start: { x: number; y: number };
  end: { x: number; y: number };
  e: PointerEvent;
  canvas: HTMLCanvasElement;
  camera: PerspectiveCamera;
  store: DocumentStore;
  selection: StudioSelection;
  resolveSceneObject: (id: string) => Object3D | null;
  onSelect: (selection: StudioSelection) => void;
}): void {
  const { start, end, e, canvas, camera, store, selection, resolveSceneObject, onSelect } = params;
  const r = canvas.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return;
  const [minX, maxX] = [Math.min(start.x, end.x) - r.left, Math.max(start.x, end.x) - r.left];
  const [minY, maxY] = [Math.min(start.y, end.y) - r.top, Math.max(start.y, end.y) - r.top];

  const level = store.getState().getEffectiveState('level');
  const boxedIds: string[] = [];
  const proj = new Vector3();

  for (const inst of level.instances) {
    if (isInstanceLockedInLevel(inst, level) || !isInstanceVisibleInLevel(inst, level)) continue;
    const obj = resolveSceneObject(inst.id);
    if (obj) obj.getWorldPosition(proj);
    else proj.set(...inst.transform.translation);
    proj.project(camera);
    if (proj.z < -1 || proj.z > 1) continue;
    const px = (proj.x * 0.5 + 0.5) * r.width;
    const py = (-proj.y * 0.5 + 0.5) * r.height;
    if (px >= minX && px <= maxX && py >= minY && py <= maxY) boxedIds.push(inst.id);
  }

  const additive = e.shiftKey || e.metaKey || e.ctrlKey;
  const prevIds = additive && selection?.kind === 'instances' ? selection.ids : [];
  const merged = Array.from(new Set([...prevIds, ...boxedIds]));
  const lastMergedId = merged.at(-1);
  onSelect(
    lastMergedId !== undefined ? { kind: 'instances', ids: merged, primaryId: lastMergedId } : null,
  );
}

export { isEditableElementFocused };

export function instantiateDroppedAsset(params: {
  store: DocumentStore;
  payload: StudioDragAssetPayload;
  worldPos: readonly [number, number, number];
  sampleTerrainHeight: (x: number, z: number) => number;
  onSelect: (selection: StudioSelection) => void;
  onNotice?:
    | ((message: string, level?: 'info' | 'success' | 'warning' | 'error') => void)
    | undefined;
}): string {
  const { store, payload, worldPos, sampleTerrainHeight, onSelect, onNotice } = params;
  if (payload.kind === 'prefab') {
    const id = placePrefabInstanceAt(store, payload.prefabId, worldPos, sampleTerrainHeight);
    onSelect({ kind: 'instances', ids: [id], primaryId: id });
    onNotice?.(`已在场景放置预制体「${payload.label}」`, 'success');
    return id;
  }
  const { instanceId } = registerExternalModelAndPlace(
    store,
    payload,
    worldPos,
    sampleTerrainHeight,
  );
  onSelect({ kind: 'instances', ids: [instanceId], primaryId: instanceId });
  onNotice?.(`已放置外部模型「${payload.name}」`, 'success');
  return instanceId;
}
