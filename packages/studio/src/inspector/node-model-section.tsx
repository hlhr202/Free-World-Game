import { useMemo } from 'react';
import type {
  ColliderMode,
  DocumentStore,
  LevelInstance,
  PrefabDefinition,
} from '@free-world/shared';
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  CatalogCombobox,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@free-world/ui';
import { buildCatalogOptions, useDocumentState } from './inspector-utils';

export function NodeModelCollisionSection({
  store,
  primaryInstance,
  prefabDef,
  updateInstance,
}: {
  store: DocumentStore;
  primaryInstance: LevelInstance;
  prefabDef: PrefabDefinition | undefined;
  updateInstance: (mutator: (inst: LevelInstance) => void, label: string) => void;
}) {
  const state = useDocumentState(store);
  const prefabOptions = useMemo(() => buildCatalogOptions(state, 'prefabs'), [state]);
  const enemyOptions = useMemo(() => buildCatalogOptions(state, 'enemyArchetypes'), [state]);

  const externalBody =
    prefabDef?.source.kind === 'Concrete' && prefabDef.source.spec.body.kind === 'ExternalScene'
      ? prefabDef.source.spec.body
      : null;

  return (
    <AccordionItem value="model">
      <AccordionTrigger>模型与碰撞</AccordionTrigger>
      <AccordionContent contentClassName="flex flex-col gap-2.5">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">关联预制体</span>
          <CatalogCombobox
            ariaLabel="关联预制体"
            value={primaryInstance.prefab}
            options={prefabOptions}
            onChange={(nextPrefab) => {
              if (nextPrefab) {
                updateInstance((inst) => void (inst.prefab = nextPrefab), '更换关联预制体');
              }
            }}
          />
        </div>

        {prefabDef && (
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">预制体碰撞模式</span>
            <Select<ColliderMode>
              value={prefabDef.colliderMode}
              onValueChange={(nextMode) => {
                if (!nextMode) return;
                store.getState().updateDraft(
                  'prefabs',
                  (draft) => {
                    const p = draft.prefabs[prefabDef.id];
                    if (p) p.colliderMode = nextMode;
                  },
                  '修改预制体碰撞模式',
                );
              }}
            >
              <SelectTrigger aria-label="预制体碰撞模式">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">自动匹配碰撞体</SelectItem>
                <SelectItem value="none">无碰撞</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}

        {externalBody && prefabDef && (
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">外部模型路径</span>
            <Input
              aria-label="外部模型路径"
              value={externalBody.assetPath}
              className="font-mono text-[11px]"
              onChange={(e) => {
                const nextPath = e.target.value;
                store.getState().updateDraft(
                  'prefabs',
                  (draft) => {
                    const p = draft.prefabs[prefabDef.id];
                    if (
                      p?.source.kind === 'Concrete' &&
                      p.source.spec.body.kind === 'ExternalScene'
                    ) {
                      p.source.spec.body.assetPath = nextPath;
                    }
                  },
                  '修改外部模型路径',
                );
              }}
            />
          </div>
        )}

        {primaryInstance.prefab === 'gameplay/enemy_spawn' && (
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">敌人种类</span>
            <CatalogCombobox
              ariaLabel="敌人种类"
              value={primaryInstance.enemyArchetype ?? 'placeholder_grunt'}
              options={enemyOptions}
              onChange={(nextEnemy) =>
                updateInstance(
                  (inst) => void (inst.enemyArchetype = nextEnemy || null),
                  '修改刷怪点敌人种类',
                )
              }
            />
          </div>
        )}
      </AccordionContent>
    </AccordionItem>
  );
}
