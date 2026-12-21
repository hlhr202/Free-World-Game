import type { ReactNode } from 'react';
import { Camera, Flame, Footprints, Waves } from 'lucide-react';
import type { DeepWaterRule, GameplayProfile } from '@free-world/shared';
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  NumberScrubber,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@free-world/ui';
import type { CombatSectionId } from './combat-header-cards';
import { SliderScrubberField } from './inspector-utils';

export function CombatPlayerPanels({
  profile,
  renderSectionBadges,
  updateProfile,
  beginTx,
  endTx,
}: {
  profile: GameplayProfile;
  renderSectionBadges: (sec: CombatSectionId, titleCn: string) => ReactNode;
  updateProfile: (mutator: (p: GameplayProfile) => void, label: string) => void;
  beginTx: (label: string) => void;
  endTx: () => void;
}) {
  return (
    <>
      <AccordionItem value="locomotion">
        <AccordionTrigger>
          <span className="flex w-full items-center gap-1.5">
            <Footprints className="size-3.5 text-sky-400" />
            <span>移动与跳跃</span>
            {renderSectionBadges('locomotion', '移动与跳跃')}
          </span>
        </AccordionTrigger>
        <AccordionContent contentClassName="flex flex-col gap-2.5">
          <SliderScrubberField
            label="地面移动速度"
            value={profile.locomotion.speed}
            min={0.5}
            max={25}
            step={0.1}
            unit="m/s"
            onChange={(v) => updateProfile((p) => void (p.locomotion.speed = v), '调整移动速度')}
            onTransactionStart={() => beginTx('调整移动速度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="转向响应速度"
            value={profile.locomotion.rotationLerpSpeed}
            min={1}
            max={36}
            step={0.5}
            onChange={(v) =>
              updateProfile((p) => void (p.locomotion.rotationLerpSpeed = v), '调整转向响应')
            }
            onTransactionStart={() => beginTx('调整转向响应')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="跳跃初速度"
            value={profile.locomotion.jumpSpeed}
            min={1}
            max={25}
            step={0.1}
            unit="m/s"
            onChange={(v) =>
              updateProfile((p) => void (p.locomotion.jumpSpeed = v), '调整跳跃初速度')
            }
            onTransactionStart={() => beginTx('调整跳跃初速度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="重力加速度"
            value={profile.locomotion.gravity}
            min={-50}
            max={-2}
            step={0.5}
            unit="m/s"
            onChange={(v) =>
              updateProfile((p) => void (p.locomotion.gravity = v), '调整重力加速度')
            }
            onTransactionStart={() => beginTx('调整重力加速度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="松键截断起跳比例"
            value={profile.locomotion.jumpCutMultiplier}
            min={0}
            max={1}
            step={0.02}
            onChange={(v) =>
              updateProfile((p) => void (p.locomotion.jumpCutMultiplier = v), '调整松键起跳比例')
            }
            onTransactionStart={() => beginTx('调整松键起跳比例')}
            onTransactionEnd={endTx}
          />
        </AccordionContent>
      </AccordionItem>

      <AccordionItem value="water">
        <AccordionTrigger>
          <span className="flex w-full items-center gap-1.5">
            <Waves className="size-3.5 text-cyan-400" />
            <span>角色涉水与深水游泳</span>
            {renderSectionBadges('water', '角色涉水与深水游泳')}
          </span>
        </AccordionTrigger>
        <AccordionContent contentClassName="flex flex-col gap-2.5">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">深水区交互规则</span>
            <Select<DeepWaterRule>
              value={profile.locomotion.water.deepWaterRule}
              onValueChange={(val) => {
                if (val) {
                  updateProfile(
                    (p) => void (p.locomotion.water.deepWaterRule = val),
                    '切换深水区规则',
                  );
                }
              }}
            >
              <SelectTrigger
                aria-label="深水区交互规则"
                data-testid="combat-deep-water-rule-select"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="StaminaSwim">耐力游泳 + 力竭冲回岸边</SelectItem>
                <SelectItem value="FordOnlyReturn">仅浅滩涉水（入深水即冲回岸边）</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <SliderScrubberField
            label="深涉水最低移速比例"
            value={profile.locomotion.water.wadeMinSpeedScale}
            min={0.2}
            max={1}
            step={0.02}
            onChange={(v) =>
              updateProfile(
                (p) => void (p.locomotion.water.wadeMinSpeedScale = v),
                '调整涉水最低移速比例',
              )
            }
            onTransactionStart={() => beginTx('调整涉水最低移速比例')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="河道水流推力倍率"
            value={profile.locomotion.water.currentDriftScale}
            min={0}
            max={3}
            step={0.05}
            onChange={(v) =>
              updateProfile(
                (p) => void (p.locomotion.water.currentDriftScale = v),
                '调整河道水流推力',
              )
            }
            onTransactionStart={() => beginTx('调整河道水流推力')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="常规游泳速度"
            value={profile.locomotion.water.swimSpeedMps}
            min={1}
            max={12}
            step={0.1}
            unit="m/s"
            onChange={(v) =>
              updateProfile((p) => void (p.locomotion.water.swimSpeedMps = v), '调整常规游泳速度')
            }
            onTransactionStart={() => beginTx('调整常规游泳速度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="冲刺游泳倍率"
            value={profile.locomotion.water.swimSprintMultiplier}
            min={1}
            max={2.5}
            step={0.02}
            onChange={(v) =>
              updateProfile(
                (p) => void (p.locomotion.water.swimSprintMultiplier = v),
                '调整冲刺游泳倍率',
              )
            }
            onTransactionStart={() => beginTx('调整冲刺游泳倍率')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="常规游泳每秒耗体"
            value={profile.locomotion.water.swimStaminaDrainPerSec}
            min={0}
            max={50}
            step={0.5}
            unit="/s"
            onChange={(v) =>
              updateProfile(
                (p) => void (p.locomotion.water.swimStaminaDrainPerSec = v),
                '调整游泳每秒耗体',
              )
            }
            onTransactionStart={() => beginTx('调整游泳每秒耗体')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="冲刺游泳每秒耗体"
            value={profile.locomotion.water.swimSprintStaminaDrainPerSec}
            min={0}
            max={80}
            step={0.5}
            unit="/s"
            onChange={(v) =>
              updateProfile(
                (p) => void (p.locomotion.water.swimSprintStaminaDrainPerSec = v),
                '调整冲刺游泳耗体',
              )
            }
            onTransactionStart={() => beginTx('调整冲刺游泳耗体')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="力竭冲回岸边扣血比例"
            value={profile.locomotion.water.exhaustionHpPenaltyRatio}
            min={0}
            max={0.5}
            step={0.01}
            onChange={(v) =>
              updateProfile(
                (p) => void (p.locomotion.water.exhaustionHpPenaltyRatio = v),
                '调整力竭扣血比例',
              )
            }
            onTransactionStart={() => beginTx('调整力竭扣血比例')}
            onTransactionEnd={endTx}
          />
        </AccordionContent>
      </AccordionItem>

      <AccordionItem value="dodge">
        <AccordionTrigger>
          <span className="flex w-full items-center gap-1.5">
            <Flame className="size-3.5 text-amber-400" />
            <span>翻滚与体力</span>
            {renderSectionBadges('dodge', '翻滚与体力')}
          </span>
        </AccordionTrigger>
        <AccordionContent contentClassName="flex flex-col gap-2.5">
          <SliderScrubberField
            label="翻滚位移距离"
            value={profile.locomotion.dodgeDistance}
            min={0.5}
            max={12}
            step={0.1}
            unit="m"
            onChange={(v) =>
              updateProfile((p) => void (p.locomotion.dodgeDistance = v), '调整翻滚距离')
            }
            onTransactionStart={() => beginTx('调整翻滚距离')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="翻滚持续时间"
            value={profile.locomotion.dodgeDuration}
            min={0.05}
            max={1.5}
            step={0.01}
            unit="s"
            onChange={(v) =>
              updateProfile((p) => void (p.locomotion.dodgeDuration = v), '调整翻滚时长')
            }
            onTransactionStart={() => beginTx('调整翻滚时长')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="翻滚无敌帧时长"
            value={profile.playerCombat.core.dodgeIframeDuration}
            min={0}
            max={1.5}
            step={0.01}
            unit="s"
            onChange={(v) =>
              updateProfile(
                (p) => void (p.playerCombat.core.dodgeIframeDuration = v),
                '调整无敌帧时长',
              )
            }
            onTransactionStart={() => beginTx('调整无敌帧时长')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="翻滚冷却间隔"
            value={profile.locomotion.dodgeCooldown}
            min={0}
            max={6}
            step={0.05}
            unit="s"
            onChange={(v) =>
              updateProfile((p) => void (p.locomotion.dodgeCooldown = v), '调整翻滚冷却')
            }
            onTransactionStart={() => beginTx('调整翻滚冷却')}
            onTransactionEnd={endTx}
          />
          <div className="grid grid-cols-3 gap-1.5">
            <NumberScrubber
              label="翻滚耗体"
              min={0}
              max={100}
              step={1}
              value={profile.playerCombat.core.dodgeStaminaCost}
              onChange={(v) =>
                updateProfile(
                  (p) => void (p.playerCombat.core.dodgeStaminaCost = v),
                  '调整翻滚耗体',
                )
              }
              onScrubStart={() => beginTx('调整翻滚耗体')}
              onScrubEnd={endTx}
            />
            <NumberScrubber
              label="最大体力"
              min={10}
              max={1000}
              step={5}
              value={profile.playerCombat.core.staminaMax}
              onChange={(v) =>
                updateProfile((p) => void (p.playerCombat.core.staminaMax = v), '调整最大体力')
              }
              onScrubStart={() => beginTx('调整最大体力')}
              onScrubEnd={endTx}
            />
            <NumberScrubber
              label="每秒恢复"
              min={0}
              max={200}
              step={1}
              value={profile.playerCombat.core.staminaRegenRate}
              onChange={(v) =>
                updateProfile(
                  (p) => void (p.playerCombat.core.staminaRegenRate = v),
                  '调整体力恢复速率',
                )
              }
              onScrubStart={() => beginTx('调整体力恢复速率')}
              onScrubEnd={endTx}
            />
          </div>
        </AccordionContent>
      </AccordionItem>

      <AccordionItem value="camera">
        <AccordionTrigger>
          <span className="flex w-full items-center gap-1.5">
            <Camera className="size-3.5 text-emerald-400" />
            <span>越肩与瞄准镜头</span>
            {renderSectionBadges('camera', '越肩与瞄准镜头')}
          </span>
        </AccordionTrigger>
        <AccordionContent contentClassName="flex flex-col gap-2.5">
          <SliderScrubberField
            label="常规跟随距离"
            value={profile.camera.orbit.distance}
            min={1.5}
            max={30}
            step={0.2}
            unit="m"
            onChange={(v) =>
              updateProfile((p) => void (p.camera.orbit.distance = v), '调整跟随距离')
            }
            onTransactionStart={() => beginTx('调整跟随距离')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="镜头焦点离地高度"
            value={profile.camera.aim.pivotHeight}
            min={0.3}
            max={3.5}
            step={0.05}
            unit="m"
            onChange={(v) =>
              updateProfile((p) => void (p.camera.aim.pivotHeight = v), '调整镜头焦点高度')
            }
            onTransactionStart={() => beginTx('调整镜头焦点高度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="越肩瞄准距离"
            value={profile.camera.aim.distance}
            min={0.6}
            max={10}
            step={0.1}
            unit="m"
            onChange={(v) => updateProfile((p) => void (p.camera.aim.distance = v), '调整瞄准距离')}
            onTransactionStart={() => beginTx('调整瞄准距离')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="越肩横向偏移"
            value={profile.camera.aim.shoulderOffset}
            min={-2.5}
            max={2.5}
            step={0.05}
            unit="m"
            onChange={(v) =>
              updateProfile((p) => void (p.camera.aim.shoulderOffset = v), '调整越肩横向偏移')
            }
            onTransactionStart={() => beginTx('调整越肩横向偏移')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="准星汇聚距离"
            value={profile.camera.aim.convergenceDistance}
            min={2}
            max={150}
            step={1}
            unit="m"
            onChange={(v) =>
              updateProfile((p) => void (p.camera.aim.convergenceDistance = v), '调整准星汇聚距离')
            }
            onTransactionStart={() => beginTx('调整准星汇聚距离')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="切镜推拉响应速度"
            value={profile.camera.aim.blendRate}
            min={1}
            max={35}
            step={0.5}
            onChange={(v) =>
              updateProfile((p) => void (p.camera.aim.blendRate = v), '调整切镜响应速度')
            }
            onTransactionStart={() => beginTx('调整切镜响应速度')}
            onTransactionEnd={endTx}
          />
          <SliderScrubberField
            label="鼠标视角灵敏度"
            value={profile.camera.orbit.sensitivity[0]}
            min={0.0005}
            max={0.03}
            step={0.0005}
            precision={4}
            onChange={(v) =>
              updateProfile((p) => void (p.camera.orbit.sensitivity = [v, v]), '调整镜头鼠标灵敏度')
            }
            onTransactionStart={() => beginTx('调整镜头鼠标灵敏度')}
            onTransactionEnd={endTx}
          />
        </AccordionContent>
      </AccordionItem>
    </>
  );
}
