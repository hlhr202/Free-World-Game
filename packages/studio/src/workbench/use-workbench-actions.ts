import { useCallback, useEffect, type MutableRefObject } from 'react';
import type { EditorMode, EditorMountContext } from '@free-world/engine';
import { DOMAIN_LABELS_CN, type AuthoringDomain } from '@free-world/shared';
import { studioToast } from '@free-world/ui';
import {
  addTerrainConstraintToActiveRecipe,
  ALL_AUTHORING_DOMAINS,
  createLevelGroup,
  formatClockLabel,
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
import type {
  StudioInspectorTab,
  StudioLogEntry,
  StudioSelection,
  ViewportToolMode,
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
        next.kind === 'mountainChain'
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
    } else if (selection.kind === 'constraint' || selection.kind === 'mountainChain') {
      const res = viewportCtrlRef.current?.splines.deleteActivePoint(selection);
      if (res?.removed) {
        setSelection(res.nextSelection);
        appendLog('已删除路径控制点', 'info');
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
        selectWithTab({ kind: 'constraint', constraintIndex: idx, pointIndex: 0 }, 'node');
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
