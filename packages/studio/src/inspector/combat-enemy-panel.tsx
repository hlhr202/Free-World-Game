import { useState, type ReactNode } from 'react';
import { ChevronDown, Database, Skull } from 'lucide-react';
import type { DocumentStore, EnemyArchetype } from '@free-world/shared';
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  CatalogCombobox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  NumberScrubber,
  type CatalogOption,
} from '@free-world/ui';
import { SliderScrubberField } from './inspector-utils';
import { MetadataForm } from './metadata-form';

export function CombatEnemyAndAdvancedPanel({
  activeEnemyKey,
  onSelectEnemyKey,
  enemy,
  enemyOptions,
  sectionBadgeNode,
  updateEnemy,
  beginTx,
  endTx,
}: {
  activeEnemyKey: string;
  onSelectEnemyKey: (key: string) => void;
  enemy: EnemyArchetype | undefined;
  enemyOptions: readonly CatalogOption[];
  sectionBadgeNode: ReactNode;
  updateEnemy: (mutator: (e: EnemyArchetype) => void, label: string) => void;
  beginTx: (label: string) => void;
  endTx: () => void;
}) {
  return (
    <AccordionItem value="enemies">
      <AccordionTrigger>
        <span className="flex w-full items-center gap-1.5">
          <Skull className="size-3.5 text-purple-300" />
          <span>敌人属性与 AI</span>
          {sectionBadgeNode}
        </span>
      </AccordionTrigger>
      <AccordionContent contentClassName="flex flex-col gap-2.5">
        <CatalogCombobox
          ariaLabel="选择敌人种类"
          value={activeEnemyKey}
          options={enemyOptions}
          onChange={(val) => {
            if (val) onSelectEnemyKey(val);
          }}
        />

        {enemy && (
          <>
            <SliderScrubberField
              label="敌人最大生命值"
              value={enemy.healthMax}
              min={10}
              max={2000}
              step={5}
              onChange={(v) => updateEnemy((e) => void (e.healthMax = v), '调整敌人生命值')}
              onTransactionStart={() => beginTx('调整敌人生命值')}
              onTransactionEnd={endTx}
            />
            <SliderScrubberField
              label="索敌警戒半径"
              value={enemy.ai.aggroRange}
              min={1}
              max={60}
              step={0.5}
              unit="m"
              onChange={(v) => updateEnemy((e) => void (e.ai.aggroRange = v), '调整警戒半径')}
              onTransactionStart={() => beginTx('调整警戒半径')}
              onTransactionEnd={endTx}
            />
            <SliderScrubberField
              label="追击移动速度"
              value={enemy.ai.chaseSpeed}
              min={0.5}
              max={20}
              step={0.1}
              unit="m/s"
              onChange={(v) => updateEnemy((e) => void (e.ai.chaseSpeed = v), '调整追击速度')}
              onTransactionStart={() => beginTx('调整追击速度')}
              onTransactionEnd={endTx}
            />
            <SliderScrubberField
              label="脱战回归距离倍率"
              value={enemy.ai.leashFactor}
              min={1}
              max={6}
              step={0.1}
              onChange={(v) => updateEnemy((e) => void (e.ai.leashFactor = v), '调整脱战距离倍率')}
              onTransactionStart={() => beginTx('调整脱战距离倍率')}
              onTransactionEnd={endTx}
            />
            <div className="grid grid-cols-3 gap-1.5">
              <NumberScrubber
                label="伤害"
                min={0}
                max={500}
                step={1}
                value={enemy.combat.attackHitboxDamage}
                onChange={(v) =>
                  updateEnemy((e) => void (e.combat.attackHitboxDamage = v), '调整敌人攻击伤害')
                }
                onScrubStart={() => beginTx('调整敌人攻击伤害')}
                onScrubEnd={endTx}
              />
              <NumberScrubber
                label="半径"
                unit="m"
                min={0.2}
                max={6}
                step={0.05}
                value={enemy.combat.attackHitboxRadius}
                onChange={(v) =>
                  updateEnemy((e) => void (e.combat.attackHitboxRadius = v), '调整敌人攻击半径')
                }
                onScrubStart={() => beginTx('调整敌人攻击半径')}
                onScrubEnd={endTx}
              />
              <NumberScrubber
                label="间隔"
                unit="s"
                min={0.1}
                max={8}
                step={0.05}
                value={enemy.combat.attackCooldownDuration}
                onChange={(v) =>
                  updateEnemy((e) => void (e.combat.attackCooldownDuration = v), '调整敌人攻击间隔')
                }
                onScrubStart={() => beginTx('调整敌人攻击间隔')}
                onScrubEnd={endTx}
              />
            </div>
          </>
        )}
      </AccordionContent>
    </AccordionItem>
  );
}

export function AdvancedMetadataDrawer({ store }: { store: DocumentStore }) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="mt-1 rounded-lg border border-border/75 bg-neutral-900/45 p-2.5"
    >
      <CollapsibleTrigger className="flex w-full items-center justify-between text-xs font-semibold text-foreground">
        <span className="flex items-center gap-1.5">
          <Database className="size-3.5 text-muted-foreground" />
          <span>高级完整数据检查</span>
        </span>
        <ChevronDown
          className={`size-3.5 text-muted-foreground transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <MetadataForm store={store} initialDomain="prefabs" />
      </CollapsibleContent>
    </Collapsible>
  );
}
