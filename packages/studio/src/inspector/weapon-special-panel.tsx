import type { GameplayProfile, WeaponArchetype, WeaponArchetypeId } from '@free-world/shared';
import { NumberScrubber, Separator } from '@free-world/ui';
import { SliderScrubberField } from './inspector-utils';

export function WeaponSpecialPanel({
  slotId,
  special,
  profile,
  updateProfile,
  updateWeapon,
  beginTx,
  endTx,
}: {
  slotId: WeaponArchetypeId;
  special: Extract<WeaponArchetype['module'], { kind: 'MeleeCombo' }>['special'];
  profile: GameplayProfile;
  updateProfile: (mutator: (p: GameplayProfile) => void, label: string) => void;
  updateWeapon: (
    id: WeaponArchetypeId,
    mutator: (w: WeaponArchetype) => void,
    label: string,
  ) => void;
  beginTx: (label: string) => void;
  endTx: () => void;
}) {
  if (special.kind === 'SpinChannel') {
    return (
      <>
        <Separator />
        <span className="text-[11px] font-semibold text-amber-300">特殊技：持续旋风斩</span>
        <SliderScrubberField
          label="旋风斩单跳伤害"
          value={profile.playerCombat.core.spinHitboxDamage}
          min={0}
          max={300}
          step={1}
          onChange={(v) =>
            updateProfile((p) => void (p.playerCombat.core.spinHitboxDamage = v), '调整旋风斩伤害')
          }
          onTransactionStart={() => beginTx('调整旋风斩伤害')}
          onTransactionEnd={endTx}
        />
        <SliderScrubberField
          label="旋风斩判定半径"
          value={profile.playerCombat.core.spinHitboxRadius}
          min={0.2}
          max={8}
          step={0.05}
          unit="m"
          onChange={(v) =>
            updateProfile((p) => void (p.playerCombat.core.spinHitboxRadius = v), '调整旋风斩半径')
          }
          onTransactionStart={() => beginTx('调整旋风斩半径')}
          onTransactionEnd={endTx}
        />
        <div className="grid grid-cols-2 gap-1.5">
          <NumberScrubber
            label="间隔"
            unit="s"
            min={0.05}
            max={2}
            step={0.02}
            value={special.tickInterval}
            onChange={(v) =>
              updateWeapon(
                slotId,
                (w) => {
                  if (w.module.kind === 'MeleeCombo' && w.module.special.kind === 'SpinChannel') {
                    w.module.special.tickInterval = v;
                  }
                },
                '调整旋风斩间隔',
              )
            }
            onScrubStart={() => beginTx('调整旋风斩间隔')}
            onScrubEnd={endTx}
          />
          <NumberScrubber
            label="倍速"
            min={0.2}
            max={4}
            step={0.05}
            value={special.playbackSpeed}
            onChange={(v) =>
              updateWeapon(
                slotId,
                (w) => {
                  if (w.module.kind === 'MeleeCombo' && w.module.special.kind === 'SpinChannel') {
                    w.module.special.playbackSpeed = v;
                  }
                },
                '调整旋风斩倍速',
              )
            }
            onScrubStart={() => beginTx('调整旋风斩倍速')}
            onScrubEnd={endTx}
          />
        </div>
      </>
    );
  }

  if (special.kind === 'ChargeDash') {
    return (
      <>
        <Separator />
        <span className="text-[11px] font-semibold text-amber-300">特殊技：蓄力突刺冲锋</span>
        <SliderScrubberField
          label="蓄力突刺爆发伤害"
          value={profile.playerCombat.core.dashHitboxDamage}
          min={0}
          max={500}
          step={1}
          onChange={(v) =>
            updateProfile(
              (p) => void (p.playerCombat.core.dashHitboxDamage = v),
              '调整蓄力突刺伤害',
            )
          }
          onTransactionStart={() => beginTx('调整蓄力突刺伤害')}
          onTransactionEnd={endTx}
        />
        <SliderScrubberField
          label="蓄力突刺判定半径"
          value={profile.playerCombat.core.dashHitboxRadius}
          min={0.2}
          max={8}
          step={0.05}
          unit="m"
          onChange={(v) =>
            updateProfile(
              (p) => void (p.playerCombat.core.dashHitboxRadius = v),
              '调整突刺判定半径',
            )
          }
          onTransactionStart={() => beginTx('调整突刺判定半径')}
          onTransactionEnd={endTx}
        />
        <div className="grid grid-cols-2 gap-1.5">
          <NumberScrubber
            label="冲锋"
            unit="s"
            min={0.02}
            max={1}
            step={0.01}
            value={special.thrustInSeconds}
            onChange={(v) =>
              updateWeapon(
                slotId,
                (w) => {
                  if (w.module.kind === 'MeleeCombo' && w.module.special.kind === 'ChargeDash') {
                    w.module.special.thrustInSeconds = v;
                  }
                },
                '调整突刺冲锋耗时',
              )
            }
            onScrubStart={() => beginTx('调整突刺冲锋耗时')}
            onScrubEnd={endTx}
          />
          <NumberScrubber
            label="收刀"
            unit="s"
            min={0}
            max={2}
            step={0.02}
            value={special.settleSeconds}
            onChange={(v) =>
              updateWeapon(
                slotId,
                (w) => {
                  if (w.module.kind === 'MeleeCombo' && w.module.special.kind === 'ChargeDash') {
                    w.module.special.settleSeconds = v;
                  }
                },
                '调整突刺收招停顿',
              )
            }
            onScrubStart={() => beginTx('调整突刺收招停顿')}
            onScrubEnd={endTx}
          />
        </div>
      </>
    );
  }

  return null;
}
