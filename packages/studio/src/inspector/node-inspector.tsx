import { useEffect, useMemo, useState } from 'react';
import { ArrowDownToLine, RotateCcw } from 'lucide-react';
import type { LevelInstance } from '@free-world/shared';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  Button,
  EulerInput,
  IDENTITY_QUATERNION,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Vec3Field,
  studioToast,
} from '@free-world/ui';
import { SwitchRow, useDocumentState } from './inspector-utils';
import {
  BatchInstancesPanel,
  EmptyNodePrompt,
  GroupInspectorPanel,
  ROOT_GROUP_VALUE,
} from './node-group-batch-panels';
import { NodeModelCollisionSection } from './node-model-section';
import { SplineInspector } from './spline-inspector';
import type { StudioInspectorProps } from './types';

export function NodeInspector({
  store,
  engineHost,
  selection,
  onSelect,
  onTabChange,
  onSnapInstancesToGround,
  onFocusSelection,
  onActivateSplineTool,
  onLog,
}: StudioInspectorProps) {
  const state = useDocumentState(store);
  const level = state.getEffectiveState('level');
  const prefabsCat = state.getEffectiveState('prefabs');
  const levelDirty = state.domains.level.dirty;
  const groups = level.groups ?? [];

  const primaryInstance = useMemo(() => {
    if (selection?.kind !== 'instances') return undefined;
    return (
      level.instances.find((inst) => inst.id === selection.primaryId) ??
      level.instances.find((inst) => selection.ids.includes(inst.id))
    );
  }, [level.instances, selection]);

  const [idDraft, setIdDraft] = useState('');
  useEffect(() => {
    if (primaryInstance) setIdDraft(primaryInstance.id);
  }, [primaryInstance?.id]);

  const beginTransformTx = () => {
    if (!store.getState().activeTransaction) store.getState().beginTransaction('调整节点变换');
  };
  const endTransformTx = () => {
    if (store.getState().activeTransaction) store.getState().commitTransaction();
  };

  const snapIdsToGround = (ids: string[]) => {
    if (onSnapInstancesToGround) {
      onSnapInstancesToGround(ids);
      return;
    }
    store.getState().updateDraft(
      'level',
      (draft) => {
        for (const inst of draft.instances) {
          if (!ids.includes(inst.id)) continue;
          const [x, , z] = inst.transform.translation;
          const groundY = engineHost ? engineHost.sampleTerrainHeight(x, z) : 0;
          const def = prefabsCat.prefabs[inst.prefab];
          const yOff =
            def?.source.kind === 'Concrete' ? (def.source.spec.placement?.yOffset ?? 0) : 0;
          inst.transform.translation[1] = Math.round((groundY + yOff) * 100) / 100;
        }
      },
      '节点贴合地面',
    );
    studioToast.success(`已将 ${ids.length} 个节点贴合地面高度`);
    onLog?.(`已将 ${ids.length} 个节点贴合地面`, 'info');
  };

  if (selection === null || selection.kind === 'world') {
    return <EmptyNodePrompt onTabChange={onTabChange} />;
  }

  if (
    selection.kind === 'constraint' ||
    selection.kind === 'mountainChain' ||
    selection.kind === 'waterBody' ||
    selection.kind === 'coastline'
  ) {
    return (
      <SplineInspector
        store={store}
        engineHost={engineHost}
        selection={selection}
        onSelect={onSelect}
        onActivateSplineTool={onActivateSplineTool}
        onLog={onLog}
      />
    );
  }

  if (selection.kind === 'group') {
    const group = groups.find((g) => g.id === selection.groupId);
    if (!group) return <div className="p-3 text-xs text-muted-foreground">分组已被移除。</div>;
    return (
      <GroupInspectorPanel
        store={store}
        group={group}
        groups={groups}
        levelDirty={levelDirty}
        onSelect={onSelect}
      />
    );
  }

  if (selection.ids.length > 1) {
    const selectedInstances = level.instances.filter((inst) => selection.ids.includes(inst.id));
    return (
      <BatchInstancesPanel
        store={store}
        selectedIds={selection.ids}
        selectedInstances={selectedInstances}
        groups={groups}
        levelDirty={levelDirty}
        onSnapToGround={snapIdsToGround}
        onFocusSelection={onFocusSelection}
      />
    );
  }

  if (!primaryInstance) {
    return <div className="p-3 text-xs text-muted-foreground">未找到当前选中的场景节点。</div>;
  }

  const prefabDef = prefabsCat.prefabs[primaryInstance.prefab];

  const updateInstance = (mutator: (inst: LevelInstance) => void, label: string) => {
    store.getState().updateDraft(
      'level',
      (draft) => {
        const target = draft.instances.find((item) => item.id === primaryInstance.id);
        if (target) mutator(target);
      },
      label,
    );
  };

  const commitInstanceIdRename = () => {
    const cleaned = idDraft.trim();
    if (!cleaned || cleaned === primaryInstance.id) {
      setIdDraft(primaryInstance.id);
      return;
    }
    if (level.instances.some((item) => item.id === cleaned)) {
      studioToast.warning(`节点标识「${cleaned}」已存在，请换一个唯一标识`);
      setIdDraft(primaryInstance.id);
      return;
    }
    updateInstance((inst) => void (inst.id = cleaned), '修改节点标识');
    onSelect({ kind: 'instances', ids: [cleaned], primaryId: cleaned });
  };

  return (
    <div className="px-3 py-2">
      <Accordion type="multiple" defaultValue={['info', 'transform', 'model']}>
        <AccordionItem value="info">
          <AccordionTrigger>
            <span className="flex items-center gap-2">
              <span>节点信息</span>
              <Badge
                variant={levelDirty ? 'warning' : 'success'}
                className="h-4 px-1.5 text-[10px]"
              >
                {levelDirty ? '未保存' : '已保存'}
              </Badge>
            </span>
          </AccordionTrigger>
          <AccordionContent contentClassName="flex flex-col gap-2.5">
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-muted-foreground">显示名称</span>
              <Input
                aria-label="显示名称"
                placeholder={prefabDef?.displayName ?? primaryInstance.id}
                value={primaryInstance.name ?? ''}
                onChange={(e) =>
                  updateInstance(
                    (inst) => void (inst.name = e.target.value || undefined),
                    '修改节点显示名称',
                  )
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-muted-foreground">节点标识 (ID)</span>
              <Input
                aria-label="节点标识"
                value={idDraft}
                className="font-mono text-[11px]"
                onChange={(e) => setIdDraft(e.target.value)}
                onBlur={commitInstanceIdRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitInstanceIdRename();
                  }
                }}
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-muted-foreground">所属分组</span>
              <Select
                value={primaryInstance.parentId ?? ROOT_GROUP_VALUE}
                onValueChange={(val) => {
                  if (val === null) return;
                  updateInstance(
                    (inst) => void (inst.parentId = val === ROOT_GROUP_VALUE ? null : val),
                    '修改节点所属分组',
                  );
                }}
              >
                <SelectTrigger aria-label="所属分组">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ROOT_GROUP_VALUE}>无（顶层节点）</SelectItem>
                  {groups.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <SwitchRow
              label="在场景中显示"
              checked={primaryInstance.visible ?? true}
              onCheckedChange={(checked) =>
                updateInstance((inst) => void (inst.visible = checked), '切换节点显示')
              }
            />
            <SwitchRow
              label="锁定防误触"
              checked={primaryInstance.locked ?? false}
              onCheckedChange={(checked) =>
                updateInstance((inst) => void (inst.locked = checked), '切换节点锁定')
              }
            />
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="transform">
          <AccordionTrigger>变换</AccordionTrigger>
          <AccordionContent contentClassName="flex flex-col gap-2.5">
            <Vec3Field
              label="位置"
              unit="m"
              step={0.1}
              precision={2}
              value={primaryInstance.transform.translation}
              onChange={(p) =>
                updateInstance(
                  (inst) => void (inst.transform.translation = [p[0], p[1], p[2]]),
                  '移动节点位置',
                )
              }
              onReset={() =>
                updateInstance((inst) => void (inst.transform.translation = [0, 0, 0]), '位置归零')
              }
              onTransactionStart={beginTransformTx}
              onTransactionEnd={endTransformTx}
            />

            <EulerInput
              label="旋转"
              quaternion={primaryInstance.transform.rotation}
              onChange={(q) =>
                updateInstance((inst) => void (inst.transform.rotation = q), '旋转节点角度')
              }
              onReset={() =>
                updateInstance(
                  (inst) => void (inst.transform.rotation = { ...IDENTITY_QUATERNION }),
                  '重置节点旋转',
                )
              }
              onTransactionStart={beginTransformTx}
              onTransactionEnd={endTransformTx}
            />

            <Vec3Field
              label="缩放"
              step={0.05}
              min={0.01}
              max={100}
              precision={2}
              value={primaryInstance.transform.scale}
              onChange={(s) =>
                updateInstance(
                  (inst) => void (inst.transform.scale = [s[0], s[1], s[2]]),
                  '缩放节点比例',
                )
              }
              onReset={() =>
                updateInstance((inst) => void (inst.transform.scale = [1, 1, 1]), '重置节点缩放')
              }
              onTransactionStart={beginTransformTx}
              onTransactionEnd={endTransformTx}
            />

            <div className="grid grid-cols-2 gap-2 pt-1">
              <Button
                size="xs"
                variant="secondary"
                onClick={() => snapIdsToGround([primaryInstance.id])}
              >
                <ArrowDownToLine className="size-3" />
                贴合地面
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  updateInstance((inst) => {
                    inst.transform.translation = [0, 0, 0];
                    inst.transform.rotation = { ...IDENTITY_QUATERNION };
                    inst.transform.scale = [1, 1, 1];
                  }, '重置节点变换')
                }
              >
                <RotateCcw className="size-3" />
                重置变换
              </Button>
            </div>
          </AccordionContent>
        </AccordionItem>

        <NodeModelCollisionSection
          store={store}
          primaryInstance={primaryInstance}
          prefabDef={prefabDef}
          updateInstance={updateInstance}
        />
      </Accordion>
    </div>
  );
}
