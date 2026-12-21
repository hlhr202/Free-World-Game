import { Vector3, type Object3D } from 'three/webgpu';
import type { DocumentStore } from '@free-world/shared';
import { getActiveTerrainRecipeEntry, roundNum } from '../state/level-actions';
import type { StudioSelection } from '../state/studio-types';

export type SplineHandleTag =
  | { kind: 'constraint'; constraintIndex: number; pointIndex: number }
  | { kind: 'mountainChain'; operatorIndex: number; chainIndex: number; pointIndex: number };

export function readSplineHandleTag(obj: Object3D | null): SplineHandleTag | null {
  for (let curr: Object3D | null = obj; curr; curr = curr.parent) {
    const tag = curr.userData?.splineHandle as SplineHandleTag | undefined;
    if (tag && (tag.kind === 'constraint' || tag.kind === 'mountainChain')) return tag;
  }
  return null;
}

export function getActiveSplinePointWorldPos(
  store: DocumentStore,
  selection: StudioSelection,
  sampleTerrainHeight: (x: number, z: number) => number,
): Vector3 | null {
  const { recipe } = getActiveTerrainRecipeEntry(store);
  if (!recipe || !selection) return null;
  if (selection.kind === 'constraint') {
    const pt = recipe.constraints[selection.constraintIndex]?.pointsXzM[selection.pointIndex ?? 0];
    return pt ? new Vector3(pt[0], sampleTerrainHeight(pt[0], pt[1]) + 0.45, pt[1]) : null;
  }
  if (selection.kind === 'mountainChain') {
    const op = recipe.operators[selection.operatorIndex];
    if (op?.kind !== 'DirectionalMountainMask') return null;
    const pt = op.config.chains[selection.chainIndex]?.anchorsXzM[selection.pointIndex ?? 0];
    return pt ? new Vector3(pt[0], sampleTerrainHeight(pt[0], pt[1]) + 0.65, pt[1]) : null;
  }
  return null;
}

export function updateSplinePointPosition(
  store: DocumentStore,
  selection: StudioSelection,
  nextX: number,
  nextZ: number,
): void {
  const { recipeKey } = getActiveTerrainRecipeEntry(store);
  const rx = roundNum(nextX, 2);
  const rz = roundNum(nextZ, 2);
  if (selection?.kind === 'constraint') {
    const ptIdx = selection.pointIndex ?? 0;
    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        const c = draft.recipes[recipeKey]?.constraints[selection.constraintIndex];
        if (c?.pointsXzM[ptIdx]) c.pointsXzM[ptIdx] = [rx, rz];
      },
      '移动地形路径控制点',
    );
  } else if (selection?.kind === 'mountainChain') {
    const ptIdx = selection.pointIndex ?? 0;
    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        const op = draft.recipes[recipeKey]?.operators[selection.operatorIndex];
        if (op?.kind !== 'DirectionalMountainMask') return;
        const chain = op.config.chains[selection.chainIndex];
        if (chain?.anchorsXzM[ptIdx]) chain.anchorsXzM[ptIdx] = [rx, rz];
      },
      '移动山脉走势控制点',
    );
  }
}

export function appendSplinePoint(
  store: DocumentStore,
  selection: StudioSelection,
  x: number,
  z: number,
): StudioSelection {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
  if (!recipe || !selection) return selection;
  const rx = roundNum(x, 2);
  const rz = roundNum(z, 2);

  if (selection.kind === 'constraint') {
    const current = recipe.constraints[selection.constraintIndex];
    if (!current) return selection;
    const nextIdx = current.pointsXzM.length;
    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        draft.recipes[recipeKey]?.constraints[selection.constraintIndex]?.pointsXzM.push([rx, rz]);
      },
      `新增路径控制点 #${nextIdx + 1}`,
    );
    return { kind: 'constraint', constraintIndex: selection.constraintIndex, pointIndex: nextIdx };
  }

  if (selection.kind === 'mountainChain') {
    const op = recipe.operators[selection.operatorIndex];
    if (op?.kind !== 'DirectionalMountainMask') return selection;
    const chain = op.config.chains[selection.chainIndex];
    if (!chain) return selection;
    const nextIdx = chain.anchorsXzM.length;
    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        const targetOp = draft.recipes[recipeKey]?.operators[selection.operatorIndex];
        if (targetOp?.kind === 'DirectionalMountainMask') {
          targetOp.config.chains[selection.chainIndex]?.anchorsXzM.push([rx, rz]);
        }
      },
      `新增山脉控制点 #${nextIdx + 1}`,
    );
    return {
      kind: 'mountainChain',
      operatorIndex: selection.operatorIndex,
      chainIndex: selection.chainIndex,
      pointIndex: nextIdx,
    };
  }
  return selection;
}

export function deleteActiveSplinePoint(
  store: DocumentStore,
  selection: StudioSelection,
): { removed: boolean; nextSelection: StudioSelection; reason?: string } {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
  if (!recipe || !selection) return { removed: false, nextSelection: selection };

  if (selection.kind === 'constraint') {
    const c = recipe.constraints[selection.constraintIndex];
    if (!c) return { removed: false, nextSelection: null };
    if (c.pointsXzM.length <= 1) {
      return { removed: false, nextSelection: selection, reason: '路径至少需要保留 1 个控制点' };
    }
    const ptIdx = Math.min(selection.pointIndex ?? 0, c.pointsXzM.length - 1);
    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        draft.recipes[recipeKey]?.constraints[selection.constraintIndex]?.pointsXzM.splice(
          ptIdx,
          1,
        );
      },
      '删除地形路径控制点',
    );
    return {
      removed: true,
      nextSelection: {
        kind: 'constraint',
        constraintIndex: selection.constraintIndex,
        pointIndex: Math.max(0, ptIdx - 1),
      },
    };
  }

  if (selection.kind === 'mountainChain') {
    const op = recipe.operators[selection.operatorIndex];
    if (op?.kind !== 'DirectionalMountainMask') return { removed: false, nextSelection: null };
    const chain = op.config.chains[selection.chainIndex];
    if (!chain) return { removed: false, nextSelection: null };
    if (chain.anchorsXzM.length <= 2) {
      return {
        removed: false,
        nextSelection: selection,
        reason: '山脉折线至少需要保留 2 个控制点',
      };
    }
    const ptIdx = Math.min(selection.pointIndex ?? 0, chain.anchorsXzM.length - 1);
    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        const targetOp = draft.recipes[recipeKey]?.operators[selection.operatorIndex];
        if (targetOp?.kind === 'DirectionalMountainMask') {
          targetOp.config.chains[selection.chainIndex]?.anchorsXzM.splice(ptIdx, 1);
        }
      },
      '删除山脉控制点',
    );
    return {
      removed: true,
      nextSelection: {
        kind: 'mountainChain',
        operatorIndex: selection.operatorIndex,
        chainIndex: selection.chainIndex,
        pointIndex: Math.max(0, ptIdx - 1),
      },
    };
  }
  return { removed: false, nextSelection: selection };
}

export function computeSplineSelectionBounds(
  store: DocumentStore,
  selection: StudioSelection,
  sampleTerrainHeight: (x: number, z: number) => number,
): { center: Vector3; radius: number } | null {
  const { recipe } = getActiveTerrainRecipeEntry(store);
  if (!recipe || !selection) return null;
  let pts: ReadonlyArray<readonly [number, number]> | undefined;
  if (selection.kind === 'constraint') {
    const c = recipe.constraints[selection.constraintIndex];
    if (!c) return null;
    if (selection.pointIndex !== undefined && c.pointsXzM[selection.pointIndex]) {
      const p = c.pointsXzM[selection.pointIndex]!;
      return {
        center: new Vector3(p[0], sampleTerrainHeight(p[0], p[1]), p[1]),
        radius: Math.max(6, c.radiusM * 1.5),
      };
    }
    pts = c.pointsXzM;
  } else if (selection.kind === 'mountainChain') {
    const op = recipe.operators[selection.operatorIndex];
    if (op?.kind !== 'DirectionalMountainMask') return null;
    pts = op.config.chains[selection.chainIndex]?.anchorsXzM;
  }
  if (!pts || pts.length === 0) return null;
  let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [x, z] of pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const radius = Math.max(8, Math.hypot(maxX - minX, maxZ - minZ) * 0.55);
  return { center: new Vector3(cx, sampleTerrainHeight(cx, cz), cz), radius };
}
