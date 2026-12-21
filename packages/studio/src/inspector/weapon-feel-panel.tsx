import { useState } from 'react';
import {
  WEAPON_SLOTS_CN,
  type GameplayProfile,
  type WeaponArchetype,
  type WeaponArchetypeId,
} from '@free-world/shared';
import { Badge, BcnTabsList, BcnTabsTrigger, Separator, Tabs, TabsContent } from '@free-world/ui';
import { SliderScrubberField } from './inspector-utils';
import { WeaponMeleePanel } from './weapon-melee-panel';

export interface WeaponFeelPanelProps {
  profile: GameplayProfile;
  knownClipsByPack: Record<string, readonly string[]>;
  updateProfile: (mutator: (p: GameplayProfile) => void, label: string) => void;
  beginTx: (label: string) => void;
  endTx: () => void;
}

const SHORT_TAB_LABELS: Record<WeaponArchetypeId, string> = {
  one_hand_melee: '1 单手剑',
  two_hand_melee: '2 双手剑',
  dual_melee: '3 双匕首',
  unarmed: '4 徒手',
  bow: '5 长弓',
  two_hand_ranged: '6 重弩',
  magic: '7 法杖',
};

export function WeaponFeelPanel({
  profile,
  knownClipsByPack,
  updateProfile,
  beginTx,
  endTx,
}: WeaponFeelPanelProps) {
  const [activeSlot, setActiveSlot] = useState<WeaponArchetypeId>('one_hand_melee');

  const updateWeapon = (
    id: WeaponArchetypeId,
    mutator: (w: WeaponArchetype) => void,
    label: string,
  ) => {
    updateProfile((p) => {
      const w = p.weaponArchetypes[id];
      if (w) mutator(w);
    }, label);
  };

  return (
    <div className="flex flex-col gap-2.5">
      <Tabs
        value={activeSlot}
        onValueChange={(val) => {
          if (typeof val === 'string') setActiveSlot(val as WeaponArchetypeId);
        }}
      >
        <BcnTabsList className="grid h-auto w-full grid-cols-4 gap-1 p-1">
          {WEAPON_SLOTS_CN.map((slot) => (
            <BcnTabsTrigger key={slot.id} value={slot.id} className="h-6 px-1.5 text-[10.5px]">
              {SHORT_TAB_LABELS[slot.id]}
            </BcnTabsTrigger>
          ))}
        </BcnTabsList>

        {WEAPON_SLOTS_CN.map((slot) => {
          const weapon = profile.weaponArchetypes[slot.id];
          if (!weapon) return null;
          const mod = weapon.module;

          return (
            <TabsContent key={slot.id} value={slot.id} className="flex flex-col gap-2.5 pt-1">
              <div className="flex items-center justify-between rounded-md border border-border/70 bg-neutral-900/55 px-2.5 py-1.5">
                <div className="flex flex-col">
                  <span className="text-xs font-semibold text-foreground">
                    {SHORT_TAB_LABELS[slot.id]}
                  </span>
                  <span className="text-[10.5px] text-muted-foreground">{slot.description}</span>
                </div>
                <Badge variant="outline">
                  {mod.kind === 'MeleeCombo'
                    ? '近战连击'
                    : mod.kind === 'RangedAim'
                      ? '远程瞄准'
                      : '法术吟唱'}
                </Badge>
              </div>

              {mod.kind === 'MeleeCombo' && (
                <WeaponMeleePanel
                  slotId={slot.id}
                  comboModule={mod}
                  profile={profile}
                  knownClipsByPack={knownClipsByPack}
                  updateProfile={updateProfile}
                  updateWeapon={updateWeapon}
                  beginTx={beginTx}
                  endTx={endTx}
                />
              )}

              {mod.kind === 'RangedAim' && (
                <>
                  <SliderScrubberField
                    label="箭矢单发伤害"
                    value={profile.playerCombat.ranged.projectileDamage}
                    min={0}
                    max={500}
                    step={1}
                    onChange={(v) =>
                      updateProfile(
                        (p) => void (p.playerCombat.ranged.projectileDamage = v),
                        '调整箭矢伤害',
                      )
                    }
                    onTransactionStart={() => beginTx('调整箭矢伤害')}
                    onTransactionEnd={endTx}
                  />
                  <SliderScrubberField
                    label="箭矢飞行初速度"
                    value={profile.playerCombat.ranged.projectileSpeed}
                    min={2}
                    max={120}
                    step={0.5}
                    unit="m/s"
                    onChange={(v) =>
                      updateProfile(
                        (p) => void (p.playerCombat.ranged.projectileSpeed = v),
                        '调整箭矢飞行速度',
                      )
                    }
                    onTransactionStart={() => beginTx('调整箭矢飞行速度')}
                    onTransactionEnd={endTx}
                  />
                  <SliderScrubberField
                    label="弹匣箭袋容量"
                    value={profile.playerCombat.ranged.magazine}
                    min={1}
                    max={50}
                    step={1}
                    precision={0}
                    onChange={(v) =>
                      updateProfile(
                        (p) => void (p.playerCombat.ranged.magazine = Math.max(1, Math.round(v))),
                        '调整箭袋容量',
                      )
                    }
                    onTransactionStart={() => beginTx('调整箭袋容量')}
                    onTransactionEnd={endTx}
                  />
                  <SliderScrubberField
                    label="装填耗时"
                    value={profile.playerCombat.ranged.reloadDuration}
                    min={0.1}
                    max={6}
                    step={0.05}
                    unit="s"
                    onChange={(v) =>
                      updateProfile(
                        (p) => void (p.playerCombat.ranged.reloadDuration = v),
                        '调整装填耗时',
                      )
                    }
                    onTransactionStart={() => beginTx('调整装填耗时')}
                    onTransactionEnd={endTx}
                  />
                  <SliderScrubberField
                    label="放箭收手保持时长"
                    value={mod.releaseHoldSeconds}
                    min={0}
                    max={2}
                    step={0.02}
                    unit="s"
                    onChange={(v) =>
                      updateWeapon(
                        slot.id,
                        (w) => {
                          if (w.module.kind === 'RangedAim') w.module.releaseHoldSeconds = v;
                        },
                        '调整放箭收手时长',
                      )
                    }
                    onTransactionStart={() => beginTx('调整放箭收手时长')}
                    onTransactionEnd={endTx}
                  />
                </>
              )}

              {mod.kind === 'Cast' && (
                <>
                  <SliderScrubberField
                    label="法术吟唱时间"
                    value={profile.playerCombat.cast.castTime}
                    min={0.05}
                    max={5}
                    step={0.05}
                    unit="s"
                    onChange={(v) =>
                      updateProfile(
                        (p) => void (p.playerCombat.cast.castTime = v),
                        '调整法术吟唱时间',
                      )
                    }
                    onTransactionStart={() => beginTx('调整法术吟唱时间')}
                    onTransactionEnd={endTx}
                  />
                  <SliderScrubberField
                    label="重法球伤害"
                    value={profile.playerCombat.cast.projectileDamage}
                    min={0}
                    max={500}
                    step={1}
                    onChange={(v) =>
                      updateProfile(
                        (p) => void (p.playerCombat.cast.projectileDamage = v),
                        '调整重法球伤害',
                      )
                    }
                    onTransactionStart={() => beginTx('调整重法球伤害')}
                    onTransactionEnd={endTx}
                  />
                  <SliderScrubberField
                    label="重法球飞行速度"
                    value={profile.playerCombat.cast.projectileSpeed}
                    min={2}
                    max={100}
                    step={0.5}
                    unit="m/s"
                    onChange={(v) =>
                      updateProfile(
                        (p) => void (p.playerCombat.cast.projectileSpeed = v),
                        '调整重法球速度',
                      )
                    }
                    onTransactionStart={() => beginTx('调整重法球速度')}
                    onTransactionEnd={endTx}
                  />
                  <SliderScrubberField
                    label="速射奥术法弹伤害"
                    value={profile.playerCombat.cast.boltDamage}
                    min={0}
                    max={300}
                    step={1}
                    onChange={(v) =>
                      updateProfile(
                        (p) => void (p.playerCombat.cast.boltDamage = v),
                        '调整速射法弹伤害',
                      )
                    }
                    onTransactionStart={() => beginTx('调整速射法弹伤害')}
                    onTransactionEnd={endTx}
                  />
                  <SliderScrubberField
                    label="速射奥术法弹速度"
                    value={profile.playerCombat.cast.boltSpeed}
                    min={2}
                    max={120}
                    step={0.5}
                    unit="m/s"
                    onChange={(v) =>
                      updateProfile(
                        (p) => void (p.playerCombat.cast.boltSpeed = v),
                        '调整速射法弹速度',
                      )
                    }
                    onTransactionStart={() => beginTx('调整速射法弹速度')}
                    onTransactionEnd={endTx}
                  />
                </>
              )}

              <Separator />
              <SliderScrubberField
                label="命中镜头震动强度"
                value={profile.playerCombat.core.cameraImpulseMagnitude}
                min={0}
                max={3}
                step={0.05}
                onChange={(v) =>
                  updateProfile(
                    (p) => void (p.playerCombat.core.cameraImpulseMagnitude = v),
                    '调整命中镜头震动',
                  )
                }
                onTransactionStart={() => beginTx('调整命中镜头震动')}
                onTransactionEnd={endTx}
              />
            </TabsContent>
          );
        })}
      </Tabs>
    </div>
  );
}
