import { Vector3, type Object3D } from 'three/webgpu';
import type { DocumentStore, RiverWaterBody, TerrainRecipe, WaterBody } from '@free-world/shared';
import { getActiveTerrainRecipeEntry, roundNum } from '../state/level-actions';
import type {
  StudioSelection,
  WaterConfluenceSnapInfo,
  WaterHandlePart,
} from '../state/studio-types';
import {
  detectRiverConfluence,
  detectRiverConfluenceAtPoint,
  resolveLakeEffectiveElevationM,
} from '../state/water-mutations';
import {
  computeNodeLateralNormalXz,
  computePointsBoundingSphere,
  computePolygonCentroidXz,
  projectPointOntoAxisDistance,
  sampleRiverPreviewCurve,
} from './water-preview-geometry';

export type SplineHandleTag =
  | { kind: 'constraint'; constraintIndex: number; pointIndex: number }
  | { kind: 'mountainChain'; operatorIndex: number; chainIndex: number; pointIndex: number }
  | {
      kind: 'waterBody';
      waterBodyId: string;
      pointIndex: number;
      handlePart: WaterHandlePart;
    };

export const LAKE_ELEVATION_HANDLE_LIFT_M = 2.4;

export function readSplineHandleTag(obj: Object3D | null): SplineHandleTag | null {
  for (let curr: Object3D | null = obj; curr; curr = curr.parent) {
    const tag = curr.userData['splineHandle'] as SplineHandleTag | undefined;
    if (
      tag &&
      (tag.kind === 'constraint' || tag.kind === 'mountainChain' || tag.kind === 'waterBody')
    ) {
      return tag;
    }
  }
  return null;
}

export function resolveRiverNodeSurfaceY(
  river: RiverWaterBody,
  nodeIndex: number,
  recipe: TerrainRecipe,
  sampleTerrainHeight: (x: number, z: number) => number,
): number {
  const confluence = detectRiverConfluence(river, recipe, sampleTerrainHeight);
  const samples = sampleRiverPreviewCurve({
    nodes: river.nodes,
    minHydraulicSlope: river.minHydraulicSlope,
    incisionDepthM: river.incisionDepthM,
    flowSpeedScale: river.flowSpeedScale,
    sampleTerrainHeight,
    confluenceElevationM: confluence?.targetElevationM,
    subdivisionsPerSegment: 4,
  });
  const clampedIdx = Math.max(0, Math.min(river.nodes.length - 1, nodeIndex));
  const targetSampleIndex = Math.min(samples.length - 1, clampedIdx * 4);
  const found = samples[targetSampleIndex];
  if (found) return found.y;
  const fallbackNode = river.nodes[clampedIdx];
  if (!fallbackNode) return 0;
  return (
    sampleTerrainHeight(fallbackNode.xzM[0], fallbackNode.xzM[1]) -
    river.incisionDepthM +
    fallbackNode.elevationOffsetM
  );
}

function findWaterBody(recipe: TerrainRecipe, id: string): WaterBody | undefined {
  return recipe.waterBodies.find((b) => b.id === id);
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
  if (selection.kind === 'waterBody') {
    const body = findWaterBody(recipe, selection.waterBodyId);
    if (!body) return null;
    if (body.kind === 'Lake') {
      const surfaceY = resolveLakeEffectiveElevationM(body, sampleTerrainHeight);
      if (selection.handlePart === 'elevation') {
        const [cx, cz] = computePolygonCentroidXz(body.pointsXzM);
        return new Vector3(cx, surfaceY + LAKE_ELEVATION_HANDLE_LIFT_M, cz);
      }
      const pt = body.pointsXzM[selection.pointIndex ?? 0];
      return pt ? new Vector3(pt[0], surfaceY + 0.45, pt[1]) : null;
    }
    if (body.kind === 'River') {
      const nodeIdx = Math.max(0, Math.min(body.nodes.length - 1, selection.pointIndex ?? 0));
      const node = body.nodes[nodeIdx];
      if (!node) return null;
      const surfaceY = resolveRiverNodeSurfaceY(body, nodeIdx, recipe, sampleTerrainHeight);
      if (selection.handlePart === 'widthLeft' || selection.handlePart === 'widthRight') {
        const [nx, nz] = computeNodeLateralNormalXz(
          body.nodes.map((n) => n.xzM),
          nodeIdx,
        );
        const sideSign = selection.handlePart === 'widthLeft' ? 1 : -1;
        return new Vector3(
          node.xzM[0] + nx * node.halfWidthM * sideSign,
          surfaceY + 0.55,
          node.xzM[1] + nz * node.halfWidthM * sideSign,
        );
      }
      return new Vector3(node.xzM[0], surfaceY + 0.55, node.xzM[1]);
    }
    const pt = body.pointsXzM[selection.pointIndex ?? 0];
    return pt ? new Vector3(pt[0], sampleTerrainHeight(pt[0], pt[1]) + 0.5, pt[1]) : null;
  }
  return null;
}

export function updateSplinePointPosition(
  store: DocumentStore,
  selection: StudioSelection,
  nextX: number,
  nextZ: number,
  nextY?: number,
  sampleTerrainHeight?: (x: number, z: number) => number,
): WaterConfluenceSnapInfo | null {
  const { recipeKey, recipe } = getActiveTerrainRecipeEntry(store);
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
    return null;
  }
  if (selection?.kind === 'mountainChain') {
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
    return null;
  }
  if (selection?.kind === 'waterBody' && recipe) {
    const body = findWaterBody(recipe, selection.waterBodyId);
    if (!body) return null;
    if (body.kind === 'Lake' && selection.handlePart === 'elevation' && nextY !== undefined) {
      const targetElev = roundNum(
        Math.max(-120, Math.min(260, nextY - LAKE_ELEVATION_HANDLE_LIFT_M)),
        2,
      );
      store.getState().updateDraft(
        'terrainRecipe',
        (draft) => {
          const target = draft.recipes[recipeKey]?.waterBodies.find(
            (b) => b.id === selection.waterBodyId,
          );
          if (target?.kind === 'Lake') {
            target.elevationMode = 'Manual';
            target.surfaceElevationM = targetElev;
          }
        },
        '拖拽湖泊水面高度',
      );
      return null;
    }

    if (
      body.kind === 'River' &&
      (selection.handlePart === 'widthLeft' || selection.handlePart === 'widthRight')
    ) {
      const nodeIdx = selection.pointIndex ?? 0;
      const node = body.nodes[nodeIdx];
      if (!node) return null;
      const [nx, nz] = computeNodeLateralNormalXz(
        body.nodes.map((n) => n.xzM),
        nodeIdx,
      );
      const proj = projectPointOntoAxisDistance(node.xzM[0], node.xzM[1], nx, nz, rx, rz);
      const nextHalfWidth = Math.max(1.0, Math.min(60, roundNum(Math.abs(proj), 2)));
      store.getState().updateDraft(
        'terrainRecipe',
        (draft) => {
          const target = draft.recipes[recipeKey]?.waterBodies.find(
            (b) => b.id === selection.waterBodyId,
          );
          if (target?.kind === 'River' && target.nodes[nodeIdx]) {
            target.nodes[nodeIdx].halfWidthM = nextHalfWidth;
          }
        },
        '拖拽河流节点半宽',
      );
      return null;
    }

    const ptIdx = selection.pointIndex ?? 0;
    let confluenceSnap: WaterConfluenceSnapInfo | null = null;
    if (body.kind === 'River' && ptIdx === body.nodes.length - 1 && sampleTerrainHeight) {
      confluenceSnap = detectRiverConfluenceAtPoint([rx, rz], recipe, sampleTerrainHeight);
    }

    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        const target = draft.recipes[recipeKey]?.waterBodies.find(
          (b) => b.id === selection.waterBodyId,
        );
        if (!target) return;
        if (target.kind === 'River') {
          const node = target.nodes[ptIdx];
          if (node) node.xzM = [rx, rz];
        } else if (target.pointsXzM[ptIdx]) {
          target.pointsXzM[ptIdx] = [rx, rz];
        }
      },
      '移动水体样条控制点',
    );
    return confluenceSnap;
  }
  return null;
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

  if (selection.kind === 'waterBody') {
    const body = findWaterBody(recipe, selection.waterBodyId);
    if (!body) return selection;
    if (body.kind === 'River') {
      const nextIdx = body.nodes.length;
      const tail = body.nodes.at(-1);
      store.getState().updateDraft(
        'terrainRecipe',
        (draft) => {
          const target = draft.recipes[recipeKey]?.waterBodies.find(
            (b) => b.id === selection.waterBodyId,
          );
          if (target?.kind === 'River') {
            target.nodes.push({
              xzM: [rx, rz],
              halfWidthM: tail?.halfWidthM ?? 6.5,
              depthM: tail?.depthM ?? 1.2,
              elevationOffsetM: tail?.elevationOffsetM ?? 0,
            });
          }
        },
        `追加河流控制点 #${nextIdx + 1}`,
      );
      return {
        kind: 'waterBody',
        waterBodyId: selection.waterBodyId,
        pointIndex: nextIdx,
        handlePart: 'center',
      };
    }

    const nextIdx = body.pointsXzM.length;
    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        const target = draft.recipes[recipeKey]?.waterBodies.find(
          (b) => b.id === selection.waterBodyId,
        );
        if (target && target.kind !== 'River') {
          target.pointsXzM.push([rx, rz]);
        }
      },
      `新增水体轮廓点 #${nextIdx + 1}`,
    );
    return {
      kind: 'waterBody',
      waterBodyId: selection.waterBodyId,
      pointIndex: nextIdx,
      handlePart: 'center',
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

  if (selection.kind === 'waterBody') {
    const body = findWaterBody(recipe, selection.waterBodyId);
    if (!body) return { removed: false, nextSelection: null };
    if (body.kind === 'River') {
      if (body.nodes.length <= 2) {
        return {
          removed: false,
          nextSelection: selection,
          reason: '河流样条至少需要保留 2 个节点',
        };
      }
      const ptIdx = Math.min(selection.pointIndex ?? 0, body.nodes.length - 1);
      store.getState().updateDraft(
        'terrainRecipe',
        (draft) => {
          const target = draft.recipes[recipeKey]?.waterBodies.find(
            (b) => b.id === selection.waterBodyId,
          );
          if (target?.kind === 'River') target.nodes.splice(ptIdx, 1);
        },
        '删除河流控制点',
      );
      return {
        removed: true,
        nextSelection: {
          kind: 'waterBody',
          waterBodyId: selection.waterBodyId,
          pointIndex: Math.max(0, ptIdx - 1),
          handlePart: 'center',
        },
      };
    }

    if (body.pointsXzM.length <= 3) {
      return {
        removed: false,
        nextSelection: selection,
        reason: '闭合湖泊与沙洲轮廓至少需要保留 3 个控制点',
      };
    }
    const ptIdx = Math.min(selection.pointIndex ?? 0, body.pointsXzM.length - 1);
    store.getState().updateDraft(
      'terrainRecipe',
      (draft) => {
        const target = draft.recipes[recipeKey]?.waterBodies.find(
          (b) => b.id === selection.waterBodyId,
        );
        if (target && target.kind !== 'River') target.pointsXzM.splice(ptIdx, 1);
      },
      '删除水体轮廓控制点',
    );
    return {
      removed: true,
      nextSelection: {
        kind: 'waterBody',
        waterBodyId: selection.waterBodyId,
        pointIndex: Math.max(0, ptIdx - 1),
        handlePart: 'center',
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
    if (selection.pointIndex !== undefined) {
      const p = c.pointsXzM[selection.pointIndex];
      if (p) {
        return {
          center: new Vector3(p[0], sampleTerrainHeight(p[0], p[1]), p[1]),
          radius: Math.max(6, c.radiusM * 1.5),
        };
      }
    }
    pts = c.pointsXzM;
  } else if (selection.kind === 'mountainChain') {
    const op = recipe.operators[selection.operatorIndex];
    if (op?.kind !== 'DirectionalMountainMask') return null;
    pts = op.config.chains[selection.chainIndex]?.anchorsXzM;
  } else if (selection.kind === 'waterBody') {
    const body = findWaterBody(recipe, selection.waterBodyId);
    if (!body) return null;
    pts = body.kind === 'River' ? body.nodes.map((n) => n.xzM) : body.pointsXzM;
  }
  if (!pts || pts.length === 0) return null;
  return computePointsBoundingSphere(pts, sampleTerrainHeight);
}
