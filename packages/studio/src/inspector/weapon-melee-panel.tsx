import type { GameplayProfile, WeaponArchetype, WeaponArchetypeId } from '@free-world/shared';
import {
  NumberScrubber,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@free-world/ui';
import { SliderScrubberField, SwitchRow } from './inspector-utils';
import { WeaponSpecialPanel } from './weapon-special-panel';

export interface WeaponMeleePanelProps {
  slotId: WeaponArchetypeId;
  comboModule: Extract<WeaponArchetype['module'], { kind: 'MeleeCombo' }>;
  profile: GameplayProfile;
  knownClipsByPack: Record<string, readonly string[]>;
  updateProfile: (mutator: (p: GameplayProfile) => void, label: string) => void;
  updateWeapon: (
    id: WeaponArchetypeId,
    mutator: (w: WeaponArchetype) => void,
    label: string,
  ) => void;
  beginTx: (label: string) => void;
  endTx: () => void;
}

export function WeaponMeleePanel({
  slotId,
  comboModule,
  profile,
  knownClipsByPack,
  updateProfile,
  updateWeapon,
  beginTx,
  endTx,
}: WeaponMeleePanelProps) {
  return (
    <>
      <SliderScrubberField
        label="近战单段基础伤害"
        value={profile.playerCombat.core.attackHitboxDamage}
        min={0}
        max={500}
        step={1}
        onChange={(v) =>
          updateProfile((p) => void (p.playerCombat.core.attackHitboxDamage = v), '调整近战伤害')
        }
        onTransactionStart={() => beginTx('调整近战伤害')}
        onTransactionEnd={endTx}
      />
      <SliderScrubberField
        label="近战判定球半径"
        value={profile.playerCombat.core.attackHitboxRadius}
        min={0.1}
        max={6}
        step={0.05}
        unit="m"
        onChange={(v) =>
          updateProfile(
            (p) => void (p.playerCombat.core.attackHitboxRadius = v),
            '调整近战判定球半径',
          )
        }
        onTransactionStart={() => beginTx('调整近战判定球半径')}
        onTransactionEnd={endTx}
      />
      <div className="grid grid-cols-3 gap-1.5">
        <NumberScrubber
          label="前摇"
          unit="s"
          min={0}
          max={2}
          step={0.01}
          value={profile.playerCombat.core.attackStartupDuration}
          onChange={(v) =>
            updateProfile(
              (p) => void (p.playerCombat.core.attackStartupDuration = v),
              '调整普攻前摇',
            )
          }
          onScrubStart={() => beginTx('调整普攻前摇')}
          onScrubEnd={endTx}
        />
        <NumberScrubber
          label="判定"
          unit="s"
          min={0}
          max={2}
          step={0.01}
          value={profile.playerCombat.core.attackActiveDuration}
          onChange={(v) =>
            updateProfile(
              (p) => void (p.playerCombat.core.attackActiveDuration = v),
              '调整普攻判定时长',
            )
          }
          onScrubStart={() => beginTx('调整普攻判定时长')}
          onScrubEnd={endTx}
        />
        <NumberScrubber
          label="后摇"
          unit="s"
          min={0}
          max={3}
          step={0.01}
          value={profile.playerCombat.core.attackRecoveryDuration}
          onChange={(v) =>
            updateProfile(
              (p) => void (p.playerCombat.core.attackRecoveryDuration = v),
              '调整普攻后摇',
            )
          }
          onScrubStart={() => beginTx('调整普攻后摇')}
          onScrubEnd={endTx}
        />
      </div>

      <SliderScrubberField
        label="整体攻速倍率"
        value={comboModule.combo.attackSpeedScale}
        min={0.25}
        max={3.5}
        step={0.05}
        onChange={(v) =>
          updateWeapon(
            slotId,
            (w) => {
              if (w.module.kind === 'MeleeCombo') w.module.combo.attackSpeedScale = v;
            },
            '调整武器攻速倍率',
          )
        }
        onTransactionStart={() => beginTx('调整武器攻速倍率')}
        onTransactionEnd={endTx}
      />
      <SliderScrubberField
        label="后摇可取消窗口比例"
        value={comboModule.combo.cancelFraction}
        min={0}
        max={1}
        step={0.02}
        onChange={(v) =>
          updateWeapon(
            slotId,
            (w) => {
              if (w.module.kind === 'MeleeCombo') w.module.combo.cancelFraction = v;
            },
            '调整后摇可取消窗口',
          )
        }
        onTransactionStart={() => beginTx('调整后摇可取消窗口')}
        onTransactionEnd={endTx}
      />
      <div className="grid grid-cols-2 gap-1.5">
        <NumberScrubber
          label="突进时长"
          unit="s"
          min={0.02}
          max={1.5}
          step={0.01}
          value={comboModule.combo.thrustDuration}
          onChange={(v) =>
            updateWeapon(
              slotId,
              (w) => {
                if (w.module.kind === 'MeleeCombo') w.module.combo.thrustDuration = v;
              },
              '调整垫步突进时长',
            )
          }
          onScrubStart={() => beginTx('调整垫步突进时长')}
          onScrubEnd={endTx}
        />
        <NumberScrubber
          label="预输入"
          unit="s"
          min={0}
          max={1.5}
          step={0.02}
          value={comboModule.combo.bufferWindow}
          onChange={(v) =>
            updateWeapon(
              slotId,
              (w) => {
                if (w.module.kind === 'MeleeCombo') w.module.combo.bufferWindow = v;
              },
              '调整预输入窗口',
            )
          }
          onScrubStart={() => beginTx('调整预输入窗口')}
          onScrubEnd={endTx}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-semibold text-foreground">
          连段分步突进与速度 ({comboModule.combo.segmentClips.length} 段)
        </span>
        {comboModule.combo.segmentClips.map((clipRef, idx) => {
          const clips = knownClipsByPack[clipRef.pack] ?? [clipRef.clip];
          return (
            <div
              key={idx}
              className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-neutral-900/45 p-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-foreground">第 {idx + 1} 段</span>
                <Select<string>
                  value={clipRef.clip}
                  onValueChange={(nextClip) => {
                    if (!nextClip) return;
                    updateWeapon(
                      slotId,
                      (w) => {
                        if (w.module.kind === 'MeleeCombo' && w.module.combo.segmentClips[idx]) {
                          w.module.combo.segmentClips[idx]!.clip = nextClip;
                        }
                      },
                      '更换连段动画片段',
                    );
                  }}
                >
                  <SelectTrigger className="h-6 w-44 text-[10.5px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {clips.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <NumberScrubber
                  label="突进"
                  unit="m"
                  min={0}
                  max={8}
                  step={0.05}
                  value={comboModule.combo.segmentThrust[idx] ?? 0}
                  onChange={(v) =>
                    updateWeapon(
                      slotId,
                      (w) => {
                        if (w.module.kind === 'MeleeCombo') w.module.combo.segmentThrust[idx] = v;
                      },
                      '调整单段突进距离',
                    )
                  }
                  onScrubStart={() => beginTx('调整单段突进距离')}
                  onScrubEnd={endTx}
                />
                <NumberScrubber
                  label="倍速"
                  min={0.2}
                  max={4}
                  step={0.05}
                  value={comboModule.combo.segmentSpeedScale[idx] ?? 1}
                  onChange={(v) =>
                    updateWeapon(
                      slotId,
                      (w) => {
                        if (w.module.kind === 'MeleeCombo') {
                          w.module.combo.segmentSpeedScale[idx] = v;
                        }
                      },
                      '调整单段攻速倍率',
                    )
                  }
                  onScrubStart={() => beginTx('调整单段攻速倍率')}
                  onScrubEnd={endTx}
                />
                <NumberScrubber
                  label="起帧"
                  min={0}
                  max={0.8}
                  step={0.01}
                  value={comboModule.combo.segmentStartFraction[idx] ?? 0}
                  onChange={(v) =>
                    updateWeapon(
                      slotId,
                      (w) => {
                        if (w.module.kind === 'MeleeCombo') {
                          w.module.combo.segmentStartFraction[idx] = v;
                        }
                      },
                      '调整单段起始裁剪',
                    )
                  }
                  onScrubStart={() => beginTx('调整单段起始裁剪')}
                  onScrubEnd={endTx}
                />
              </div>
              <SwitchRow
                label="反向播放此段挥砍"
                checked={comboModule.combo.segmentReverse[idx] ?? false}
                onCheckedChange={(checked) =>
                  updateWeapon(
                    slotId,
                    (w) => {
                      if (w.module.kind === 'MeleeCombo') {
                        w.module.combo.segmentReverse[idx] = checked;
                      }
                    },
                    '切换连段倒放',
                  )
                }
              />
            </div>
          );
        })}
      </div>

      <WeaponSpecialPanel
        slotId={slotId}
        special={comboModule.special}
        profile={profile}
        updateProfile={updateProfile}
        updateWeapon={updateWeapon}
        beginTx={beginTx}
        endTx={endTx}
      />
    </>
  );
}
