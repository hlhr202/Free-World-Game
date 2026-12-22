import { useCallback, useEffect, type MutableRefObject } from 'react';
import type { EditorMode, EditorMountContext } from '@free-world/engine';
import { DOMAIN_LABELS_CN, type AuthoringDomain } from '@free-world/shared';
import { studioToast } from '@free-world/ui';
import {
  addTerrainConstraintToActiveRecipe,
  ALL_AUTHORING_DOMAINS,
  createLevelGroup,
  formatClockLabel,
  getActiveTerrainRecipeEntry,
  isEditableElementFocused,
  isInstanceLockedInLevel,
  placePrefabInstanceAt,
  registerExternalModelAndPlace,
} from '../state/level-actions';
import {
  deleteGroupAndReparentOrRemove,
  deleteInstances,
  duplicateGroup,
  duplicateInstances,
  snapInstancesToGround,
} from '../state/level-mutations';
import {
  createIslandWaterBody,
  createLakeInFrontOfPoint,
  createRiverWaterBody,
  duplicateWaterBody,
} from '../state/water-mutations';
import type {
  StudioInspectorTab,
  StudioLogEntry,
  StudioSelection,
  ViewportToolMode,
  WaterCreationMode,
} from '../state/studio-types';
import type { StudioViewportController } from '../viewport/studio-viewport-controller';

export interface UseWorkbenchActionsParams {
  host: EditorMountContext;
  open: boolean;
  mode: EditorMode;
  setFallbackMode: (m: EditorMode) => void;
  selection: StudioSelection;
  setSelection: (sel: StudioSelection) => void;
  inspectorTab: StudioInspectorTab;
  setInspectorTab: (tab: StudioInspectorTab) => void;
  setTool: (tool: ViewportToolMode) => void;
  setWaterCreationMode: (mode: WaterCreationMode) => void;
  setCommandOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  onRequestClose: () => void;
  viewportCtrlRef: MutableRefObject<StudioViewportController | null>;
  appendLog: (message: string, level?: StudioLogEntry['level']) => void;
}

export function useWorkbenchActions(params: UseWorkbenchActionsParams) {
  const {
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
    onRequestClose,
    viewportCtrlRef,
    appendLog,
  } = params;

  const sampleTerrainHeight = useCallback(
    (x: number, z: number): number => {
      if (host.engineHost) return host.engineHost.sampleTerrainHeight(x, z);
      return host.gameplaySession?.sampleTerrainHeight(x, z) ?? 0;
    },
    [host.engineHost, host.gameplaySession],
  );

  const selectWithTab = useCallback(
    (next: StudioSelection, targetTab?: StudioInspectorTab) => {
      setSelection(next);
      if (targetTab) {
        setInspectorTab(targetTab);
        return;
      }
      if (!next) return;
      if (
        next.kind === 'instances' ||
        next.kind === 'group' ||
        next.kind === 'constraint' ||
        next.kind === 'mountainChain' ||
        next.kind === 'waterBody'
      ) {
        setInspectorTab('node');
      } else if (next.kind === 'world') {
        setInspectorTab(next.section === 'combat' ? 'combat' : 'terrain');
      }
    },
    [setInspectorTab, setSelection],
  );

  const applyMode = useCallback(
    (next: EditorMode) => {
      if (host.engineHost) {
        host.engineHost.setMode(next);
      } else {
        const api = host.store.getState();
        if (next === 'play') api.enterPlaySnapshot();
        else api.exitPlaySnapshot();
        setFallbackMode(next);
      }
      appendLog(
        next === 'play' ? '已开始试玩（按 F5 返回编辑模式）' : '已停止试玩并还原编辑状态',
        'info',
      );
    },
    [appendLog, host.engineHost, host.store, setFallbackMode],
  );

  const togglePlay = useCallback(() => {
    applyMode(mode === 'edit' ? 'play' : 'edit');
  }, [applyMode, mode]);

  const saveAll = useCallback(async () => {
    const state = host.store.getState();
    const dirty = ALL_AUTHORING_DOMAINS.filter((d) => state.domains[d].dirty);
    const targets: AuthoringDomain[] = dirty.length > 0 ? [...dirty] : ['level'];
    const results = await Promise.all(targets.map((d) => state.saveDomain(d)));
    const fallback = results.find((r) => r.status === 'exported-fallback');
    const names = targets.map((d) => DOMAIN_LABELS_CN[d]).join('、');
    if (fallback && fallback.status === 'exported-fallback') {
      const msg = `本地保存服务未连接，已导出文件：${fallback.filename}`;
      studioToast.info(msg);
      appendLog(msg, 'warning');
    } else {
      const msg = `已保存配置：${names}`;
      studioToast.success(msg);
      appendLog(msg, 'success');
    }
  }, [appendLog, host.store]);

  const exportDomain = useCallback(
    (domain?: AuthoringDomain) => {
      const resolved: AuthoringDomain =
        domain ??
        (inspectorTab === 'combat'
          ? 'gameplay'
          : inspectorTab === 'terrain'
            ? selection?.kind === 'world' && selection.section === 'sky'
              ? 'environment'
              : 'terrainRecipe'
            : 'level');
      const { filename } = host.store.getState().exportDomainJson(resolved);
      const msg = `已导出 ${DOMAIN_LABELS_CN[resolved]} (${filename})`;
      studioToast.success(msg);
      appendLog(msg, 'info');
    },
    [appendLog, host.store, inspectorTab, selection],
  );

  const handleUndo = useCallback(() => {
    const s = host.store.getState();
    if (mode === 'play' || s.playSnapshot !== null) {
      studioToast.warning('试玩中不支持撤销，请先按 F5 退出试玩');
      return;
    }
    const label = s.undoStack.at(-1)?.label;
    if (s.undo()) appendLog(label ? `已撤销：${label}` : '已执行撤销', 'info');
  }, [appendLog, host.store, mode]);

  const handleRedo = useCallback(() => {
    const s = host.store.getState();
    if (mode === 'play' || s.playSnapshot !== null) {
      studioToast.warning('试玩中不支持重做，请先按 F5 退出试玩');
      return;
    }
    const label = s.redoStack.at(-1)?.label;
    if (s.redo()) appendLog(label ? `已重做：${label}` : '已执行重做', 'info');
  }, [appendLog, host.store, mode]);

  const handleDuplicateSelected = useCallback(() => {
    if (selection?.kind === 'instances') {
      const cloned = duplicateInstances(host.store, selection.ids);
      const firstCloned = cloned[0];
      if (firstCloned !== undefined) {
        selectWithTab({ kind: 'instances', ids: cloned, primaryId: firstCloned }, 'node');
        appendLog(`已原位复制 ${cloned.length} 个场景节点`, 'success');
      }
    } else if (selection?.kind === 'group') {
      const newGid = duplicateGroup(host.store, selection.groupId);
      if (newGid) {
        selectWithTab({ kind: 'group', groupId: newGid }, 'node');
        appendLog('已复制分组及其子节点', 'success');
      }
    } else if (selection?.kind === 'waterBody') {
      const clonedId = duplicateWaterBody(host.store, selection.waterBodyId);
      if (clonedId) {
        selectWithTab(
          { kind: 'waterBody', waterBodyId: clonedId, pointIndex: 0, handlePart: 'center' },
          'node',
        );
        appendLog('已原位复制水体', 'success');
      }
    }
  }, [appendLog, host.store, selectWithTab, selection]);

  const handleDeleteSelected = useCallback(() => {
    if (!selection) return;
    if (selection.kind === 'instances') {
      const removed = deleteInstances(host.store, selection.ids);
      if (removed > 0) {
        setSelection(null);
        appendLog(`已删除 ${removed} 个场景节点`, 'info');
      } else {
        studioToast.warning('选中的节点处于锁定状态，无法删除');
      }
    } else if (selection.kind === 'group') {
      deleteGroupAndReparentOrRemove(host.store, selection.groupId, false);
      setSelection(null);
      appendLog('已删除分组（子节点已保留至上级）', 'info');
    } else if (
      selection.kind === 'constraint' ||
      selection.kind === 'mountainChain' ||
      selection.kind === 'waterBody' ||
      selection.kind === 'coastline'
    ) {
      const res = viewportCtrlRef.current?.splines.deleteActivePoint(selection);
      if (res?.removed) {
        setSelection(res.nextSelection);
        appendLog(
          selection.kind === 'waterBody'
            ? '已删除水体控制点'
            : selection.kind === 'coastline'
              ? '已删除海岸线控制点'
              : '已删除路径控制点',
          'info',
        );
      } else if (res?.reason) {
        studioToast.warning(res.reason);
      }
    }
  }, [appendLog, host.store, selection, setSelection, viewportCtrlRef]);

  const handleSelectAllInstances = useCallback(() => {
    const level = host.store.getState().getEffectiveState('level');
    const ids = level.instances
      .filter((i) => !isInstanceLockedInLevel(i, level) && i.visible !== false)
      .map((i) => i.id);
    const firstId = ids[0];
    if (firstId !== undefined) {
      selectWithTab({ kind: 'instances', ids, primaryId: firstId }, 'node');
      appendLog(`已全选 ${ids.length} 个未锁定场景节点`, 'info');
    }
  }, [appendLog, host.store, selectWithTab]);

  const handlePlacePrefabInFront = useCallback(
    (prefabId: string) => {
      const pos = viewportCtrlRef.current?.getPointInFrontOfCamera(6.5) ?? [0, 0, -8];
      const id = placePrefabInstanceAt(host.store, prefabId, pos, sampleTerrainHeight);
      selectWithTab({ kind: 'instances', ids: [id], primaryId: id }, 'node');
      const defName = host.store.getState().getEffectiveState('prefabs').prefabs[
        prefabId
      ]?.displayName;
      const msg = `已创建节点「${defName ?? id}」`;
      studioToast.success(msg);
      appendLog(msg, 'success');
    },
    [appendLog, host.store, sampleTerrainHeight, selectWithTab, viewportCtrlRef],
  );

  const handlePlaceExternalModelInFront = useCallback(
    (payload: { assetPath: string; name: string; category: string }) => {
      const pos = viewportCtrlRef.current?.getPointInFrontOfCamera(7) ?? [0, 0, -8];
      const { instanceId } = registerExternalModelAndPlace(
        host.store,
        payload,
        pos,
        sampleTerrainHeight,
      );
      selectWithTab({ kind: 'instances', ids: [instanceId], primaryId: instanceId }, 'node');
      const msg = `已放置外部模型「${payload.name}」`;
      studioToast.success(msg);
      appendLog(msg, 'success');
    },
    [appendLog, host.store, sampleTerrainHeight, selectWithTab, viewportCtrlRef],
  );

  const handleCreateConstraint = useCallback(
    (kind: 'Road' | 'Flatten') => {
      const target = viewportCtrlRef.current?.cameraCtrl.orbitTarget;
      const centerXz: [number, number] = target ? [target.x, target.z] : [0, -6];
      const idx = addTerrainConstraintToActiveRecipe(
        host.store,
        kind,
        centerXz,
        sampleTerrainHeight,
      );
      if (idx >= 0) {
        setTool('spline');
        selectWithTab(
          { kind: 'constraint', constraintIndex: idx, pointIndex: 0, handlePart: 'center' },
          'node',
        );
        const label = kind === 'Road' ? '地形道路' : '场地平整区';
        studioToast.success(`已新增${label}，可在三维视口直接拖动路径控制点`);
        appendLog(`已新增${label} #${idx + 1}`, 'success');
      }
    },
    [appendLog, host.store, sampleTerrainHeight, selectWithTab, setTool, viewportCtrlRef],
  );

  const handleSnapInstances = useCallback(
    (ids: string[]) => {
      const count = snapInstancesToGround(host.store, ids, sampleTerrainHeight);
      if (count > 0) {
        const msg = `已将 ${count} 个节点贴合地面高度`;
        studioToast.success(msg);
        appendLog(msg, 'success');
      }
    },
    [appendLog, host.store, sampleTerrainHeight],
  );

  const handleCreateWaterInFront = useCallback(
    (kind: 'Lake' | 'Island') => {
      const target = viewportCtrlRef.current?.cameraCtrl.orbitTarget;
      const centerXz: [number, number] = target ? [target.x, target.z] : [-40, 20];
      const createdId =
        kind === 'Lake'
          ? createLakeInFrontOfPoint(host.store, centerXz, sampleTerrainHeight)
          : createIslandWaterBody(host.store, centerXz);
      if (createdId) {
        setWaterCreationMode(null);
        setTool('spline');
        const nextSel: StudioSelection = {
          kind: 'waterBody',
          waterBodyId: createdId,
          pointIndex: 0,
          handlePart: 'center',
        };
        selectWithTab(nextSel, 'node');
        window.setTimeout(() => viewportCtrlRef.current?.focusSelection(nextSel), 16);
        const label = kind === 'Lake' ? '湖泊' : '水中沙洲岛';
        studioToast.success(`已新增${label}，可在三维视口直接拖拽轮廓与水位手柄`);
        appendLog(`已新增${label} (${createdId})`, 'success');
      }
    },
    [
      appendLog,
      host.store,
      sampleTerrainHeight,
      selectWithTab,
      setTool,
      setWaterCreationMode,
      viewportCtrlRef,
    ],
  );

  const handleTraceSpringRiver = useCallback(
    (startX: number, startZ: number) => {
      const tracedNodes = host.engineHost?.traceSpringRiverValley(startX, startZ) ?? null;

      let createdId: string | null = null;
      if (tracedNodes && tracedNodes.length >= 2) {
        createdId = createRiverWaterBody(host.store, [], {
          name: '泉眼顺谷河',
          nodes: tracedNodes,
        });
      } else {
        const fallbackPts: Array<[number, number]> = [[startX, startZ]];
        let cx = startX;
        let cz = startZ;
        let vx = 0;
        let vz = 0;
        const activeRecipe = getActiveTerrainRecipeEntry(host.store).recipe;
        const domainBound = activeRecipe
          ? Math.min(activeRecipe.domain.extentM[0], activeRecipe.domain.extentM[1]) * 0.5 - 30
          : 1250;
        for (let step = 0; step < 36; step += 1) {
          const stepH = 6.0;
          const gx =
            (sampleTerrainHeight(cx + stepH, cz) - sampleTerrainHeight(cx - stepH, cz)) /
            (2 * stepH);
          const gz =
            (sampleTerrainHeight(cx, cz + stepH) - sampleTerrainHeight(cx, cz - stepH)) /
            (2 * stepH);
          const gLen = Math.hypot(gx, gz);
          if (gLen < 1e-4) break;
          vx = vx * 0.55 - (gx / gLen) * 0.45;
          vz = vz * 0.55 - (gz / gLen) * 0.45;
          const vLen = Math.hypot(vx, vz) || 1;
          cx += (vx / vLen) * 14;
          cz += (vz / vLen) * 14;
          if (Math.abs(cx) > domainBound || Math.abs(cz) > domainBound) break;
          if (step % 5 === 4) fallbackPts.push([cx, cz]);
        }
        if (fallbackPts.length < 2) {
          fallbackPts.push([startX + 35, startZ - 35]);
        }
        createdId = createRiverWaterBody(host.store, fallbackPts, {
          name: '泉眼顺谷河',
          halfWidthM: 5.5,
          depthM: 1.0,
        });
      }

      if (createdId) {
        setTool('spline');
        const nextSel: StudioSelection = {
          kind: 'waterBody',
          waterBodyId: createdId,
          pointIndex: 0,
          handlePart: 'center',
        };
        selectWithTab(nextSel, 'node');
        studioToast.success('已沿山谷自动生成泉眼河流，可继续拖动节点精修');
        appendLog(`已从 (${startX.toFixed(1)}, ${startZ.toFixed(1)}) 顺谷自动建河`, 'success');
      }
    },
    [appendLog, host.engineHost, host.store, sampleTerrainHeight, selectWithTab, setTool],
  );

  const handleCreateEmptyGroup = useCallback(() => {
    const parent = selection?.kind === 'group' ? selection.groupId : null;
    const gid = createLevelGroup(host.store, parent);
    selectWithTab({ kind: 'group', groupId: gid }, 'node');
    appendLog('已新建空分组', 'info');
  }, [appendLog, host.store, selectWithTab, selection]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.code === 'KeyK') {
        e.preventDefault();
        setCommandOpen((v) => !v);
        return;
      }
      if (mod && e.code === 'KeyS') {
        e.preventDefault();
        void saveAll();
        return;
      }
      if (e.code === 'F5') {
        e.preventDefault();
        togglePlay();
        return;
      }
      if (!host.engineHost && e.code === 'F3') {
        e.preventDefault();
        onRequestClose();
        return;
      }
      if (isEditableElementFocused() || mode !== 'edit') return;

      if (mod && (e.code === 'KeyZ' || e.code === 'KeyY')) {
        e.preventDefault();
        if (e.code === 'KeyY' || e.shiftKey) handleRedo();
        else handleUndo();
      } else if (mod && e.code === 'KeyD') {
        e.preventDefault();
        handleDuplicateSelected();
      } else if (mod && e.code === 'KeyA') {
        e.preventDefault();
        handleSelectAllInstances();
      } else if (e.code === 'Delete') {
        e.preventDefault();
        handleDeleteSelected();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleDeleteSelected,
    handleDuplicateSelected,
    handleRedo,
    handleSelectAllInstances,
    handleUndo,
    host.engineHost,
    mode,
    onRequestClose,
    open,
    saveAll,
    setCommandOpen,
    togglePlay,
  ]);

  return {
    sampleTerrainHeight,
    selectWithTab,
    applyMode,
    togglePlay,
    saveAll,
    exportDomain,
    handleUndo,
    handleRedo,
    handleDuplicateSelected,
    handleDeleteSelected,
    handleSelectAllInstances,
    handlePlacePrefabInFront,
    handlePlaceExternalModelInFront,
    handleCreateConstraint,
    handleCreateWaterInFront,
    handleTraceSpringRiver,
    handleSnapInstances,
    handleCreateEmptyGroup,
  };
}

export function createLogEntry(
  message: string,
  level: StudioLogEntry['level'] = 'info',
): StudioLogEntry {
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    time: formatClockLabel(),
    level,
    message,
  };
}
