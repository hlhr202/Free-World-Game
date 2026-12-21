import { grp, num, ref, sel, sld, vec, type DomainSectionMeta, type FieldMeta } from './types';
import {
  WEAPON_ENEMY_FIELD_META,
  WEAPON_SLOTS_CN,
  WEAPON_SLOT_LABELS_CN,
} from './weapon-enemy-meta';

export { WEAPON_SLOTS_CN, WEAPON_SLOT_LABELS_CN };

export const GAMEPLAY_SECTIONS_CN: readonly DomainSectionMeta[] = [
  {
    id: 'locomotion',
    title: '移动与跳跃',
    description: '地面奔跑速度、转向响应、起跳初速度、重力与松键短跳比例',
  },
  {
    id: 'dodge-stamina',
    title: '翻滚与体力',
    description: '翻滚距离、时长、无敌帧、冷却时间以及玩家生命值与体力恢复',
  },
  {
    id: 'camera',
    title: '越肩镜头',
    description: '常规环绕距离、鼠标灵敏度、瞄准越肩偏移与切镜平滑度',
  },
  {
    id: 'combat-core',
    title: '近战判定与打击反馈',
    description: '普攻前摇/判定/后摇时长、判定球半径伤害、击退与镜头震动',
  },
  {
    id: 'ranged-cast',
    title: '远程箭矢与法术投射',
    description: '箭矢与法球飞行速度、伤害、碰撞半径、装填与吟唱时间',
  },
  {
    id: 'weapons',
    title: '1~7 号武器动作',
    description: '单手剑、双手巨剑、双持匕首、徒手、长弓、重弩与法杖独立连段手感',
  },
  {
    id: 'enemies',
    title: '敌人属性与 AI',
    description: '敌人血量、警戒半径、追击速度、脱战距离倍率与攻击窗口',
  },
];

const G_LM = '移动与跳跃';
const G_DS = '翻滚与体力';
const G_CM = '越肩镜头';
const G_CC = '近战判定与打击反馈';
const G_RC = '远程箭矢与法术投射';
const P = 'profiles.*';
const PC = 'profiles.*.playerCombat';

const playerEntries: ReadonlyArray<readonly [string, FieldMeta]> = [
  [
    'activeProfile',
    ref('当前战斗手感配置', G_LM, '正在生效的角色、镜头、武器与敌人配置表', 'gameplayProfiles'),
  ],
  [`${P}.locomotion`, grp('移动与跳跃', G_LM, '角色地面移动、转向与跳跃物理参数')],
  [`${P}.locomotion.speed`, sld('奔跑速度', G_LM, '角色常规地面移动速度', 0.5, 30, 0.1, 'm/s')],
  [
    `${P}.locomotion.rotationLerpSpeed`,
    sld('转向响应速度', G_LM, '角色朝移动方向转身的插值快慢', 1, 40, 0.5),
  ],
  [
    `${P}.locomotion.jumpSpeed`,
    sld('起跳初速度', G_LM, '按下跳跃键瞬间的向上垂直速度', 1, 30, 0.1, 'm/s'),
  ],
  [
    `${P}.locomotion.gravity`,
    num('重力加速度', G_LM, '角色腾空下落加速度（负值向下）', -60, -1, 0.5, 'm/s'),
  ],
  [
    `${P}.locomotion.jumpCutMultiplier`,
    sld('松键截断起跳比例', G_LM, '提前松开空格键时保留的上升速度比例', 0, 1, 0.02),
  ],
  [`${P}.locomotion.water`, grp('涉水与深水游泳', G_LM, '浅滩涉水阻力、水流推力与深水游泳规则')],
  [
    `${P}.locomotion.water.deepWaterRule`,
    sel('深水玩法规则', G_LM, '选择超过胸口深水时进入耐力游泳或直接冲回安全浅岸', [
      { value: 'StaminaSwim', label: '耐力游泳 + 力竭冲回岸边' },
      { value: 'FordOnlyReturn', label: '仅浅滩涉水（入深水即冲回岸边）' },
    ]),
  ],
  [
    `${P}.locomotion.water.wadeMinSpeedScale`,
    sld('涉水最低移速比例', G_LM, '齐腰涉水时流体阻力作用下的最低地面移动比例', 0.1, 1, 0.02),
  ],
  [
    `${P}.locomotion.water.currentDriftScale`,
    sld('河道水流推力倍率', G_LM, '缩放河流顺流速度对涉水与游泳角色的漂移推力', 0, 3, 0.05),
  ],
  [
    `${P}.locomotion.water.swimSpeedMps`,
    sld('常规游泳速度', G_LM, '深水划水游动时的基础前进速度', 0.5, 12, 0.1, 'm/s'),
  ],
  [
    `${P}.locomotion.water.swimSprintMultiplier`,
    sld('冲刺游泳倍率', G_LM, '按住冲刺键游泳时的速度放大倍数', 1, 2.5, 0.02),
  ],
  [
    `${P}.locomotion.water.swimStaminaDrainPerSec`,
    sld('常规游泳每秒耗耐力', G_LM, '常规泳速持续游动时每秒扣除的体力值', 0, 60, 0.5),
  ],
  [
    `${P}.locomotion.water.swimSprintStaminaDrainPerSec`,
    sld('冲刺游泳每秒耗耐力', G_LM, '加速冲刺游泳时每秒扣除的体力值', 0, 100, 1),
  ],
  [
    `${P}.locomotion.water.exhaustionHpPenaltyRatio`,
    sld(
      '力竭回岸扣血比例',
      G_LM,
      '深水力竭被冲回浅岸时扣除的最大生命值比例（保留至少 1 点）',
      0,
      0.9,
      0.01,
    ),
  ],
  [
    `${P}.locomotion.dodgeDistance`,
    sld('翻滚位移距离', G_DS, '单次翻滚向前推进的总地面距离', 0.5, 15, 0.1, 'm'),
  ],
  [
    `${P}.locomotion.dodgeDuration`,
    sld('翻滚持续时长', G_DS, '从翻滚起步到恢复移动所需的秒数', 0.05, 2, 0.01, 's'),
  ],
  [
    `${P}.locomotion.dodgeCooldown`,
    num('翻滚冷却时间', G_DS, '两次连续翻滚之间的最小间隔时间', 0, 10, 0.05, 's'),
  ],
  [
    `${PC}.core.dodgeIframeDuration`,
    sld('翻滚无敌帧时长', G_DS, '翻滚开始后免疫敌人伤害的无敌保护时间', 0, 2, 0.01, 's'),
  ],
  [`${PC}.core.dodgeStaminaCost`, num('翻滚体力消耗', G_DS, '每次翻滚扣除的体力值', 0, 100, 1)],
  [
    `${PC}.core.attackStaminaCost`,
    num('攻击体力消耗', G_DS, '每次挥砍或射击扣除的体力值', 0, 100, 1),
  ],
  [`${PC}.core.healthMax`, num('玩家最大生命值', G_DS, '玩家角色的生命值上限', 1, 5000, 5)],
  [`${PC}.core.staminaMax`, num('玩家体力上限', G_DS, '玩家角色的体力槽最大值', 1, 1000, 5)],
  [
    `${PC}.core.staminaRegenRate`,
    num('每秒体力恢复量', G_DS, '未消耗体力时每秒自然回复的体力值', 0, 200, 1),
  ],
  [`${P}.camera`, grp('越肩镜头', G_CM, '常规第三人称跟随与远程越肩瞄准镜头参数')],
  [
    `${P}.camera.orbit.distance`,
    sld('常规跟随距离', G_CM, '非瞄准状态下镜头与角色的距离', 1, 40, 0.2, 'm'),
  ],
  [
    `${P}.camera.orbit.sensitivity`,
    vec(
      '鼠标视角灵敏度',
      G_CM,
      '鼠标横向与纵向旋转镜头的灵敏系数',
      'vec2',
      0.0005,
      undefined,
      0.0005,
      0.05,
      4,
    ),
  ],
  [
    `${P}.camera.orbit.pitchMin`,
    num('常规俯仰下限', G_CM, '镜头最低仰视弧度限制', -1.5, 1.5, 0.02),
  ],
  [
    `${P}.camera.orbit.pitchMax`,
    num('常规俯仰上限', G_CM, '镜头最高俯视弧度限制', -1.5, 1.55, 0.02),
  ],
  [
    `${P}.camera.aim.distance`,
    sld('瞄准拉近距离', G_CM, '按住右键越肩瞄准时镜头离角色的距离', 0.5, 15, 0.1, 'm'),
  ],
  [
    `${P}.camera.aim.shoulderOffset`,
    sld('越肩水平偏移', G_CM, '瞄准时镜头向右肩外侧偏移的距离', -3, 3, 0.05, 'm'),
  ],
  [
    `${P}.camera.aim.pivotHeight`,
    num('镜头焦点高度', G_CM, '镜头旋转围绕的角色胸肩离地高度', 0.2, 4, 0.05, 'm'),
  ],
  [
    `${P}.camera.aim.verticalOffset`,
    num('瞄准垂直偏移', G_CM, '瞄准状态下镜头额外上下偏移量', -2, 2, 0.05, 'm'),
  ],
  [
    `${P}.camera.aim.convergenceDistance`,
    num('准星视线汇聚距离', G_CM, '屏幕准星与箭矢弹道交汇的目标距离', 2, 200, 1, 'm'),
  ],
  [
    `${P}.camera.aim.pitchMin`,
    num('瞄准俯仰下限', G_CM, '越肩瞄准时的最低仰角弧度', -1.5, 1.5, 0.02),
  ],
  [
    `${P}.camera.aim.pitchMax`,
    num('瞄准俯仰上限', G_CM, '越肩瞄准时的最高俯角弧度', -1.5, 1.55, 0.02),
  ],
  [
    `${P}.camera.aim.blendRate`,
    sld('切镜过渡速度', G_CM, '常规视角与越肩瞄准视角之间平滑推拉的速度', 1, 40, 0.5),
  ],
  [
    `${PC}.core.attackStartupDuration`,
    num('普攻前摇时长', G_CC, '按下攻击键到产生伤害判定前的抬手时间', 0, 2, 0.01, 's'),
  ],
  [
    `${PC}.core.attackActiveDuration`,
    num('普攻判定生效时长', G_CC, '近战攻击判定球保持激活的有效窗口时间', 0, 2, 0.01, 's'),
  ],
  [
    `${PC}.core.attackRecoveryDuration`,
    num('普攻后摇时长', G_CC, '伤害判定结束到角色完全收招的时间', 0, 3, 0.01, 's'),
  ],
  [
    `${PC}.core.attackHitboxOffset`,
    num('近战判定球前向距离', G_CC, '攻击判定球中心位于角色正前方的距离', -2, 6, 0.05, 'm'),
  ],
  [
    `${PC}.core.attackHitboxRadius`,
    sld('近战判定球半径', G_CC, '普通近战挥砍命中检测球体的半径大小', 0.1, 8, 0.05, 'm'),
  ],
  [
    `${PC}.core.attackHitboxDamage`,
    num('近战基础伤害', G_CC, '单次普通近战命中的生命值扣减量', 0, 1000, 1),
  ],
  [
    `${PC}.core.spinHitboxRadius`,
    num('旋风斩判定半径', G_CC, '双手巨剑持续旋风斩的周身伤害半径', 0.1, 10, 0.05, 'm'),
  ],
  [
    `${PC}.core.spinHitboxDamage`,
    num('旋风斩单次伤害', G_CC, '旋风斩每跳命中敌人造成的伤害值', 0, 1000, 1),
  ],
  [
    `${PC}.core.dashHitboxRadius`,
    num('蓄力突刺判定半径', G_CC, '双持匕首蓄力突刺冲锋的碰撞判定半径', 0.1, 10, 0.05, 'm'),
  ],
  [
    `${PC}.core.dashHitboxDamage`,
    num('蓄力突刺伤害', G_CC, '蓄力突刺命中敌人造成的爆发伤害', 0, 1000, 1),
  ],
  [
    `${PC}.core.hitFlashDuration`,
    num('受击闪白时长', G_CC, '命中目标瞬间模型高亮闪白的反馈时长', 0, 1, 0.01, 's'),
  ],
  [
    `${PC}.core.knockbackDistance`,
    num('命中击退距离', G_CC, '攻击命中敌人时将其向后推开的距离', 0, 15, 0.1, 'm'),
  ],
  [
    `${PC}.core.knockbackDuration`,
    num('击退位移时长', G_CC, '被击退目标向后滑行的持续时间', 0, 2, 0.01, 's'),
  ],
  [
    `${PC}.core.hitReactionDuration`,
    num('受击硬直时长', G_CC, '玩家被敌人击中后的动作受创停顿时间', 0, 3, 0.02, 's'),
  ],
  [
    `${PC}.core.cameraImpulseMagnitude`,
    sld('命中镜头震动强度', G_CC, '攻击命中瞬间触发的屏幕打击感震幅', 0, 5, 0.05),
  ],
  [
    `${PC}.core.cameraImpulseDuration`,
    num('命中镜头震动时长', G_CC, '屏幕打击震动衰减归零的持续时间', 0, 2, 0.01, 's'),
  ],
  [
    `${PC}.ranged.projectileSpeed`,
    num('箭矢飞行速度', G_RC, '长弓与重弩射出箭矢的初速度', 1, 150, 0.5, 'm/s'),
  ],
  [
    `${PC}.ranged.projectileDamage`,
    num('远程箭矢伤害', G_RC, '箭矢命中敌人造成的伤害值', 0, 1000, 1),
  ],
  [
    `${PC}.ranged.projectileRadius`,
    num('箭矢碰撞半径', G_RC, '箭矢飞行碰撞检测球体半径', 0.02, 3, 0.02, 'm'),
  ],
  [
    `${PC}.ranged.projectileLifetime`,
    num('箭矢存活时间', G_RC, '未命中目标时箭矢自动销毁的秒数', 0.2, 20, 0.1, 's'),
  ],
  [
    `${PC}.ranged.projectileGravity`,
    num('箭矢下坠加速度', G_RC, '0 为直线平射，负值产生抛物线下坠', -40, 10, 0.2, 'm/s'),
  ],
  [
    `${PC}.ranged.spawnForward`,
    num('发射点前向偏移', G_RC, '箭矢生成位置相对角色中心的前移距离', -1, 4, 0.05, 'm'),
  ],
  [
    `${PC}.ranged.spawnHeight`,
    num('发射点离地高度', G_RC, '箭矢生成位置距离脚底的垂直高度', 0, 4, 0.05, 'm'),
  ],
  [`${PC}.ranged.magazine`, num('弹匣箭袋容量', G_RC, '需要重新装填前可连续发射的次数', 1, 100, 1)],
  [
    `${PC}.ranged.reloadDuration`,
    num('装填耗时', G_RC, '打空弹药后完成装填所需的秒数', 0.1, 10, 0.05, 's'),
  ],
  [
    `${PC}.ranged.lockOnRange`,
    num('远程锁定距离', G_RC, '自动吸附瞄准前方敌人的最大有效距离', 1, 100, 0.5, 'm'),
  ],
  [
    `${PC}.cast.castTime`,
    num('法术吟唱时间', G_RC, '蓄力释放重法球所需的吟唱准备时长', 0.05, 10, 0.05, 's'),
  ],
  [
    `${PC}.cast.projectileSpeed`,
    num('重法球飞行速度', G_RC, '吟唱完成的重型法球飞行速度', 1, 150, 0.5, 'm/s'),
  ],
  [
    `${PC}.cast.projectileDamage`,
    num('重法球伤害', G_RC, '重法球命中敌人造成的伤害值', 0, 1000, 1),
  ],
  [
    `${PC}.cast.projectileRadius`,
    num('重法球碰撞半径', G_RC, '重法球的球形命中判定半径', 0.05, 5, 0.05, 'm'),
  ],
  [
    `${PC}.cast.projectileLifetime`,
    num('重法球存活时间', G_RC, '重法球在空中飞行的最大持续秒数', 0.2, 20, 0.1, 's'),
  ],
  [
    `${PC}.cast.projectileGravity`,
    num('重法球下坠重力', G_RC, '重法球飞行受重力下坠的速度变化', -40, 10, 0.2, 'm/s'),
  ],
  [
    `${PC}.cast.spawnForward`,
    num('施法点前向偏移', G_RC, '法术生成点位于角色前方的距离', -1, 4, 0.05, 'm'),
  ],
  [
    `${PC}.cast.spawnHeight`,
    num('施法点离地高度', G_RC, '法术生成点离角色脚底的高度', 0, 4, 0.05, 'm'),
  ],
  [`${PC}.cast.boltDamage`, num('速射法弹伤害', G_RC, '轻击瞬发奥术法弹的单发伤害', 0, 1000, 1)],
  [
    `${PC}.cast.boltSpeed`,
    num('速射法弹速度', G_RC, '轻击瞬发奥术法弹的飞行速度', 1, 150, 0.5, 'm/s'),
  ],
  [
    `${PC}.cast.boltRadius`,
    num('速射法弹碰撞半径', G_RC, '轻击法弹的碰撞检测半径', 0.05, 3, 0.02, 'm'),
  ],
  [
    `${PC}.cast.lockRange`,
    num('法术锁定距离', G_RC, '法杖自动锁定敌人的最大射程', 1, 100, 0.5, 'm'),
  ],
];

export const GAMEPLAY_FIELD_META: Record<string, FieldMeta> = {
  ...Object.fromEntries(playerEntries),
  ...WEAPON_ENEMY_FIELD_META,
};
