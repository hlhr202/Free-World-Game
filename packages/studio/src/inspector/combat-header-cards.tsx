import { useState } from 'react';
import { Check, RotateCcw, ShieldAlert, UserPlus } from 'lucide-react';
import type { EngineHost } from '@free-world/engine';
import type { DocumentStore } from '@free-world/shared';
import { Badge, Button, Switch, studioToast } from '@free-world/ui';
import type { StudioLogEntry } from './types';

export type CombatSectionId = 'locomotion' | 'water' | 'dodge' | 'camera' | 'weapons' | 'enemies';

export function buildCombatSectionPaths(
  profileKey: string,
): Record<CombatSectionId, ReadonlyArray<readonly string[]>> {
  const p = ['profiles', profileKey];
  const core = [...p, 'playerCombat', 'core'];
  return {
    locomotion: [
      [...p, 'locomotion', 'speed'],
      [...p, 'locomotion', 'rotationLerpSpeed'],
      [...p, 'locomotion', 'jumpSpeed'],
      [...p, 'locomotion', 'gravity'],
      [...p, 'locomotion', 'jumpCutMultiplier'],
    ],
    water: [[...p, 'locomotion', 'water']],
    dodge: [
      [...p, 'locomotion', 'dodgeDistance'],
      [...p, 'locomotion', 'dodgeDuration'],
      [...p, 'locomotion', 'dodgeCooldown'],
      [...core, 'dodgeIframeDuration'],
      [...core, 'dodgeStaminaCost'],
      [...core, 'attackStaminaCost'],
      [...core, 'healthMax'],
      [...core, 'staminaMax'],
      [...core, 'staminaRegenRate'],
    ],
    camera: [[...p, 'camera']],
    weapons: [
      [...p, 'weaponArchetypes'],
      [...p, 'playerCombat', 'ranged'],
      [...p, 'playerCombat', 'cast'],
      [...core, 'attackStartupDuration'],
      [...core, 'attackActiveDuration'],
      [...core, 'attackRecoveryDuration'],
      [...core, 'attackHitboxOffset'],
      [...core, 'attackHitboxRadius'],
      [...core, 'attackHitboxDamage'],
      [...core, 'spinHitboxRadius'],
      [...core, 'spinHitboxDamage'],
      [...core, 'dashHitboxRadius'],
      [...core, 'dashHitboxDamage'],
      [...core, 'hitFlashDuration'],
      [...core, 'knockbackDistance'],
      [...core, 'knockbackDuration'],
      [...core, 'hitReactionDuration'],
      [...core, 'cameraImpulseMagnitude'],
      [...core, 'cameraImpulseDuration'],
    ],
    enemies: [[...p, 'enemyArchetypes']],
  };
}

export function CombatSessionBar({
  store,
  mode,
  hasAnySessionOverride,
  dirty,
  writeToSession,
  onLog,
}: {
  store: DocumentStore;
  mode: 'edit' | 'play';
  hasAnySessionOverride: boolean;
  dirty: boolean;
  writeToSession: boolean;
  onLog?: ((message: string, level?: StudioLogEntry['level']) => void) | undefined;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-neutral-900/75 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">
          {mode === 'play' ? '试玩实时调参中' : '战斗手感调优'}
        </span>
        {hasAnySessionOverride ? (
          <Badge variant="warning">试玩临时值</Badge>
        ) : dirty ? (
          <Badge variant="warning">未保存</Badge>
        ) : (
          <Badge variant="success">已保存</Badge>
        )}
      </div>
      <p className="text-[11px] leading-snug text-muted-foreground">
        {writeToSession
          ? '当前拖动滑块下一帧立即作用于实机角色；满意后点击「写入正式草稿」即可永久保留。'
          : '当前处于编辑模式，参数改动直接计入正式草稿并支持撤销。'}
      </p>
      <div className="grid grid-cols-2 gap-1.5">
        <Button
          size="xs"
          variant="default"
          disabled={!hasAnySessionOverride}
          onClick={() => {
            if (store.getState().promoteSessionToDraft('gameplay')) {
              studioToast.success('已将战斗手感参数写入正式草稿');
              onLog?.('已将战斗手感试玩参数写入正式草稿', 'success');
            }
          }}
        >
          <Check className="size-3" />
          写入正式草稿
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={!hasAnySessionOverride}
          onClick={() => {
            store.getState().clearSessionOverride('gameplay');
            studioToast.info('已清空战斗手感临时修改');
            onLog?.('已清空战斗手感试玩临时值', 'info');
          }}
        >
          <RotateCcw className="size-3" />
          清空临时修改
        </Button>
      </div>
    </div>
  );
}

export function CombatDebugBar({
  engineHost,
  activeEnemyKey,
  onLog,
}: {
  engineHost?: EngineHost | undefined;
  activeEnemyKey: string;
  onLog?: ((message: string, level?: StudioLogEntry['level']) => void) | undefined;
}) {
  const [combatGizmos, setCombatGizmos] = useState(
    () => engineHost?.isCombatGizmosVisible() ?? false,
  );
  const [physicsGizmos, setPhysicsGizmos] = useState(
    () => engineHost?.isPhysicsGizmosVisible() ?? false,
  );

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/80 bg-neutral-900/50 p-2.5">
      <span className="text-[11px] font-semibold text-foreground">战斗判定与靶场调试</span>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex cursor-pointer items-center justify-between gap-1.5 rounded border border-border/60 bg-neutral-950/60 px-2 py-1 text-[11px] select-none">
          <span className="truncate">攻击/受击判定框 (F2)</span>
          <Switch
            checked={combatGizmos}
            onCheckedChange={(checked) => {
              setCombatGizmos(checked);
              engineHost?.setCombatGizmosVisible(checked);
            }}
          />
        </label>
        <label className="flex cursor-pointer items-center justify-between gap-1.5 rounded border border-border/60 bg-neutral-950/60 px-2 py-1 text-[11px] select-none">
          <span className="truncate">物理碰撞线框 (F7)</span>
          <Switch
            checked={physicsGizmos}
            onCheckedChange={(checked) => {
              setPhysicsGizmos(checked);
              engineHost?.setPhysicsGizmosVisible(checked);
            }}
          />
        </label>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Button
          size="xs"
          variant="secondary"
          onClick={() => {
            const id = engineHost?.spawnTestEnemyInFrontOfPlayer(activeEnemyKey);
            studioToast.info('已在角色正前方刷出测试骷髅');
            onLog?.(`已在面前生成测试敌人 ${id ?? activeEnemyKey}`, 'info');
          }}
        >
          <UserPlus className="size-3" />+ 面前刷测试骷髅
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            engineHost?.resetCombatEncounter();
            studioToast.success('已满状态重置玩家与战斗遭遇');
            onLog?.('已满状态重置战斗遭遇 (F8)', 'info');
          }}
        >
          <ShieldAlert className="size-3" />
          满状态重置战斗 (F8)
        </Button>
      </div>
    </div>
  );
}
