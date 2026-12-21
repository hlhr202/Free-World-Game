import {
  grp,
  num,
  ref,
  sel,
  sld,
  sw,
  txt,
  vec,
  type FieldMeta,
  type WeaponArchetypeId,
  type WeaponSlotMeta,
} from './types';

export const WEAPON_SLOTS_CN: readonly WeaponSlotMeta[] = [
  {
    slot: 1,
    id: 'one_hand_melee',
    label: '单手剑',
    category: 'melee',
    description: '均衡三连斩，收招灵活易衔接翻滚',
  },
  {
    slot: 2,
    id: 'two_hand_melee',
    label: '双手巨剑',
    category: 'melee',
    description: '大范围重劈三连段，重击支持持续旋风斩',
  },
  {
    slot: 3,
    id: 'dual_melee',
    label: '双持匕首',
    category: 'melee',
    description: '高频快攻双斩，重击支持蓄力突刺冲锋',
  },
  {
    slot: 4,
    id: 'unarmed',
    label: '徒手',
    category: 'melee',
    description: '贴身直拳与飞踢格斗连段',
  },
  {
    slot: 5,
    id: 'bow',
    label: '长弓',
    category: 'ranged',
    description: '拉弓瞄准远程射击，支持越肩精准狙击',
  },
  {
    slot: 6,
    id: 'two_hand_ranged',
    label: '重弩',
    category: 'ranged',
    description: '高初速弩箭直射，带弹匣装填节奏',
  },
  {
    slot: 7,
    id: 'magic',
    label: '法杖',
    category: 'magic',
    description: '吟唱释放追踪重法球与速射奥术法弹',
  },
];

export const WEAPON_SLOT_LABELS_CN: Record<WeaponArchetypeId, string> & Record<string, string> = {
  one_hand_melee: '单手剑',
  two_hand_melee: '双手巨剑',
  dual_melee: '双持匕首',
  unarmed: '徒手',
  bow: '长弓',
  two_hand_ranged: '重弩',
  magic: '法杖',
};

const S_WP = '1~7 号武器动作';
const S_EN = '敌人属性与 AI';
const WP = 'profiles.*.weaponArchetypes';
const EN = 'profiles.*.enemyArchetypes';

export const WEAPON_ENEMY_FIELD_META: Record<string, FieldMeta> = Object.fromEntries([
  [`${WP}.one_hand_melee`, grp('单手剑', S_WP, '1 号栏位：单手剑三段连斩参数')],
  [`${WP}.two_hand_melee`, grp('双手巨剑', S_WP, '2 号栏位：双手巨剑三连重斩与旋风斩参数')],
  [`${WP}.dual_melee`, grp('双持匕首', S_WP, '3 号栏位：双持匕首快斩与蓄力突刺参数')],
  [`${WP}.unarmed`, grp('徒手', S_WP, '4 号栏位：徒手直拳与踢击连段参数')],
  [`${WP}.bow`, grp('长弓', S_WP, '5 号栏位：长弓拉弦瞄准与放箭参数')],
  [`${WP}.two_hand_ranged`, grp('重弩', S_WP, '6 号栏位：双手重弩平射与装填参数')],
  [`${WP}.magic`, grp('法杖', S_WP, '7 号栏位：法杖吟唱与奥术施法参数')],
  [`${WP}.*`, grp('武器动作配置', S_WP, '武器模型绑定、握持角度与连击/射击参数')],
  [`${WP}.*.meshes.mainHand`, txt('主手武器模型', S_WP, '挂载在角色右手骨骼的 glTF 武器路径')],
  [`${WP}.*.meshes.offHand`, txt('副手武器模型', S_WP, '挂载在角色左手骨骼的 glTF 武器路径')],
  [
    `${WP}.*.grip.idleEulerDeg`,
    vec('待机握持角度', S_WP, '日常持握时武器在手掌骨骼的欧拉旋转角', 'vec3', 1, '°'),
  ],
  [
    `${WP}.*.grip.fireEulerDeg`,
    vec('射击握持角度', S_WP, '开火释放瞬间武器在手掌骨骼的欧拉旋转角', 'vec3', 1, '°'),
  ],
  [
    `${WP}.*.grip.aimEulerDeg`,
    vec('瞄准握持角度', S_WP, '越肩瞄准时武器在手掌骨骼的欧拉旋转角', 'vec3', 1, '°'),
  ],
  [
    `${WP}.*.module.kind`,
    sel('武器动作机制', S_WP, '武器采用的底层战斗控制模式', [
      { value: 'MeleeCombo', label: '近战多段连击' },
      { value: 'RangedAim', label: '远程瞄准射击' },
      { value: 'Cast', label: '法术吟唱释放' },
    ]),
  ],
  [
    `${WP}.*.module.combo.segmentClips`,
    grp('连段动画序列', S_WP, '按连击顺序依次播放的挥砍动画片段'),
  ],
  [`${WP}.*.module.combo.segmentClips.*.pack`, txt('动画资源包', S_WP, '所属角色动作包名称')],
  [
    `${WP}.*.module.combo.segmentClips.*.clip`,
    txt('动画片段名', S_WP, '动作包内的具体挥砍片段名称'),
  ],
  [
    `${WP}.*.module.combo.segmentThrust`,
    grp('各段向前突进距离', S_WP, '每一段挥砍出刀时向前垫步推进的距离列表'),
  ],
  [
    `${WP}.*.module.combo.segmentThrust.*`,
    num('单段突进距离', S_WP, '该段连击出招时向前滑步推进的距离', 0, 10, 0.05, 'm'),
  ],
  [
    `${WP}.*.module.combo.thrustDuration`,
    num('垫步突进时长', S_WP, '出刀向前垫步位移持续的秒数', 0.02, 2, 0.01, 's'),
  ],
  [
    `${WP}.*.module.combo.comboResetTime`,
    num('连段超时重置时间', S_WP, '收招后超过此秒数未继续按键则回到第一段', 0.1, 5, 0.05, 's'),
  ],
  [
    `${WP}.*.module.combo.bufferWindow`,
    num('按键预输入窗口', S_WP, '当前动作结束前提前缓存下次攻击按键的宽容时间', 0, 2, 0.02, 's'),
  ],
  [
    `${WP}.*.module.combo.cancelFraction`,
    sld('后摇可取消窗口比例', S_WP, '动作播放超过该比例后允许衔接下一段或翻滚取消', 0, 1, 0.02),
  ],
  [
    `${WP}.*.module.combo.segmentStartFraction`,
    grp('各段起始裁剪比例', S_WP, '跳过各段原始动画开头缓慢起手的比例列表'),
  ],
  [
    `${WP}.*.module.combo.segmentStartFraction.*`,
    num('起始裁剪比例', S_WP, '从动画该进度位置直接切入播放，让出招更利落', 0, 1, 0.01),
  ],
  [
    `${WP}.*.module.combo.segmentReverse`,
    grp('各段动画倒放开关', S_WP, '控制特定连击段是否反向播放动作'),
  ],
  [`${WP}.*.module.combo.segmentReverse.*`, sw('倒放此段动画', S_WP, '开启后反向回挥此段挥砍动画')],
  [
    `${WP}.*.module.combo.attackSpeedScale`,
    sld('整体攻速倍率', S_WP, '该武器所有连段动画的全局播放速度倍率', 0.2, 4, 0.05),
  ],
  [
    `${WP}.*.module.combo.segmentSpeedScale`,
    grp('各段独立攻速倍率', S_WP, '针对每一段连击单独微调快慢的速度倍率'),
  ],
  [
    `${WP}.*.module.combo.segmentSpeedScale.*`,
    num('单段攻速倍率', S_WP, '该段连击相对于整体攻速的额外倍率', 0.2, 4, 0.05),
  ],
  [
    `${WP}.*.module.special.kind`,
    sel('重击特殊技类型', S_WP, '长按或重击触发的武器专属战技', [
      { value: 'None', label: '无特殊技' },
      { value: 'SpinChannel', label: '持续旋风斩' },
      { value: 'ChargeDash', label: '蓄力突刺' },
    ]),
  ],
  [
    `${WP}.*.module.special.tickInterval`,
    num('旋风斩伤害间隔', S_WP, '持续旋转期间每隔多少秒造成一次范围伤害', 0.05, 2, 0.02, 's'),
  ],
  [
    `${WP}.*.module.special.playbackSpeed`,
    num('旋风斩动画倍速', S_WP, '旋风斩循环动画播放速率', 0.2, 4, 0.05),
  ],
  [
    `${WP}.*.module.special.thrustFreezeFraction`,
    num('突刺定帧比例', S_WP, '刺出极点时的动作顿感定格位置比例', 0, 1, 0.02),
  ],
  [
    `${WP}.*.module.special.thrustInSeconds`,
    num('突刺冲锋耗时', S_WP, '蓄力完毕向前高速冲刺的持续时间', 0.02, 1, 0.01, 's'),
  ],
  [
    `${WP}.*.module.special.chargeCoilFraction`,
    num('蓄力收身比例', S_WP, '蓄力准备阶段停留在收身架势的动画比例', 0, 1, 0.02),
  ],
  [
    `${WP}.*.module.special.settleSeconds`,
    num('突刺收招停顿', S_WP, '突刺命中后站稳收刀的恢复时长', 0, 2, 0.02, 's'),
  ],
  [
    `${WP}.*.module.releaseHoldSeconds`,
    num('放箭收手保持时长', S_WP, '射出箭矢后维持射击姿势的时间', 0, 2, 0.02, 's'),
  ],
  [`${EN}.placeholder_grunt`, grp('骷髅步兵', S_EN, '基础近战骷髅怪物的血量、仇恨与挥砍参数')],
  [`${EN}.*`, grp('敌人种类配置', S_EN, '敌人外观模型、生命值、巡逻仇恨与攻击判定')],
  [`${EN}.*.visualPrefab`, ref('敌人外观预制体', S_EN, '敌人使用的视觉预制体资源', 'prefabs')],
  [`${EN}.*.healthMax`, num('敌人最大生命值', S_EN, '该类敌人的初始总血量', 1, 10000, 5)],
  [
    `${EN}.*.ai.aggroRange`,
    sld('警戒仇恨半径', S_EN, '玩家进入此距离内敌人将发现并进入战斗', 0.5, 100, 0.5, 'm'),
  ],
  [
    `${EN}.*.ai.leashFactor`,
    num('脱战回归距离倍率', S_EN, '追出警戒半径多少倍距离后放弃追击并返回出生点', 1, 10, 0.1),
  ],
  [
    `${EN}.*.ai.alertDuration`,
    num('发现玩家警觉停顿', S_EN, '刚发现玩家到开始追击前的反应停顿秒数', 0, 5, 0.05, 's'),
  ],
  [
    `${EN}.*.ai.hitReactionDuration`,
    num('敌人受击硬直时长', S_EN, '敌人被击中后中断动作的受创停顿时间', 0, 3, 0.02, 's'),
  ],
  [
    `${EN}.*.ai.deathDuration`,
    num('死亡消散延迟', S_EN, '敌人血量归零倒地后保留模型的秒数', 0, 10, 0.1, 's'),
  ],
  [
    `${EN}.*.ai.chaseSpeed`,
    sld('追击移动速度', S_EN, '敌人向玩家逼近时的地面奔跑速度', 0.5, 30, 0.1, 'm/s'),
  ],
  [
    `${EN}.*.ai.attackRange`,
    num('起手攻击距离', S_EN, '接近玩家到此距离以内时挥刀发起攻击', 0.5, 30, 0.1, 'm'),
  ],
  [
    `${EN}.*.combat.attackStartupDuration`,
    num('敌人攻击前摇', S_EN, '敌人抬手预警到伤害判定生效前的秒数', 0, 3, 0.02, 's'),
  ],
  [
    `${EN}.*.combat.attackActiveDuration`,
    num('敌人判定持续时长', S_EN, '敌人攻击判定球保持激活的窗口时间', 0, 2, 0.01, 's'),
  ],
  [
    `${EN}.*.combat.attackRecoveryDuration`,
    num('敌人攻击后摇', S_EN, '敌人挥击结束后收招破绽持续时间', 0, 3, 0.02, 's'),
  ],
  [
    `${EN}.*.combat.attackHitboxOffset`,
    num('敌人判定球前向偏移', S_EN, '敌人攻击判定球中心位于身前的距离', -2, 6, 0.05, 'm'),
  ],
  [
    `${EN}.*.combat.attackHitboxRadius`,
    num('敌人判定球半径', S_EN, '敌人近战攻击球形伤害范围半径', 0.1, 8, 0.05, 'm'),
  ],
  [
    `${EN}.*.combat.attackHitboxDamage`,
    num('敌人攻击伤害', S_EN, '敌人单次命中玩家扣除的生命值', 0, 1000, 1),
  ],
  [
    `${EN}.*.combat.attackCooldownDuration`,
    num('敌人攻击冷却间隔', S_EN, '完成一次攻击后再次发起下一次攻击的等待时间', 0, 10, 0.05, 's'),
  ],
]);
