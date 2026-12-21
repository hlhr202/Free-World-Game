# 物理碰撞、角色状态机与武器战斗规格

本文档说明 `@free-world/engine` 中 Rapier3D 物理世界、越肩防穿墙相机、双层角色动作状态机、7 类武器流派以及敌人遭遇战的现行规格。默认战斗与镜头数值定义在 [gameplay.ts](../packages/shared/src/data/gameplay.ts)，数据结构校验定义在 [gameplay.ts](../packages/shared/src/schemas/gameplay.ts)。

---

## 1. Rapier3D 物理与空间查询

物理封装位于 [physics-world.ts](../packages/engine/src/physics/physics-world.ts)：

- **地形、远海空气墙与静态场景碰撞**：基于地形高度数组构建 `ColliderDesc.heightfield`，并按海洋配置同步生成四面远海边界空气墙（详见 [water/gameplay-and-studio.md](./water/gameplay-and-studio.md)）；关卡实例（遗迹、石柱、断墙及 `ExternalScene` 外部 glTF 模型）由 [world-props.ts](../packages/engine/src/gameplay/world-props.ts) 按节点 ID 增量同步变换矩阵与静态碰撞体。
- **近场树干碰撞池**：以玩家为中心，在进入半径 `20 m` / 退出半径 `28 m` 范围内动态复用最多 `64` 个圆柱体树干碰撞器，与森林渲染共享同一份树木实例坐标表。
- **角色运动求解**：玩家与敌人统一采用胶囊体（半径 `0.35 m`、总高 `1.8 m`）配合 `KinematicCharacterController`（最大爬坡角 `50°`、自动跨台阶与斜坡贴地吸附）。连段突进、翻滚位移与受击击退全部汇总至角色控制器步进求解，防止穿墙越界。

---

## 2. 轨道与越肩瞄准双态相机

相机系统位于 [camera-rig.ts](../packages/engine/src/gameplay/camera/camera-rig.ts)：

- **探索环绕与越肩瞄准平滑切换**：常规探索采用第三人称环绕跟随；手持长弓或重弩按住右键（或触屏点击瞄准键）时平滑过渡至右肩越肩视野（OTS），收窄 FOV 并激活屏幕中心准星。
- **弹簧臂防穿墙与受击冲量**：每帧从角色观察锚点向理想机位执行球体扫描（Spring-Arm Sweep），遇到地形或建筑自动前推镜头避免穿模；支持命中与受击镜头震动冲量衰减。

---

## 3. 正交双层角色状态机与骨骼动画

玩家控制与状态机位于 [player-controller.ts](../packages/engine/src/gameplay/player/player-controller.ts)、[locomotion-fsm.ts](../packages/engine/src/gameplay/player/locomotion-fsm.ts) 与 [kaykit-rig.ts](../packages/engine/src/gameplay/player/kaykit-rig.ts)：

1. **下层运动状态机（`LocomotionFSM`）**：
   - `Grounded (Idle | Move)`：相对相机朝向移动与平滑转向。
   - `Airborne`：起跳初速度 `8.5 m/s`、重力 `-20.0 m/s²`；上升阶段松开跳跃键按比例截断上升速度以实现可变跳跃高度。
   - `Dodging`：消耗耐力向输入方向翻滚 `3.5 m`（时长 `0.25 s`，附带无敌帧并可强制取消当前近战后摇）。
   - `Dashing`：双持匕首蓄力突进等技能位移态。
   - `Swimming`：深水浮力踩水、水面划水游动与力竭/深水回岸状态，同源水文采样与四阶段涉水规则见 [water/gameplay-and-studio.md](./water/gameplay-and-studio.md)。
   - `HitStagger` / `Dead`：受击硬直、红闪反馈与死亡终态锁死。
2. **骨骼动画绑定**：加载 `Knight.glb` 并将 `KayKit_Character_Animations_1.1` 中的移动、近战、远程动画剪辑按骨骼名重定向至同一 `AnimationMixer`，精确控制攻击前摇裁剪、挥砍播放速率与跳劈空中定格帧。

---

## 4. 七类武器控制器与投射物碰撞

上层武器策略位于 [weapon-controller.ts](../packages/engine/src/gameplay/weapons/weapon-controller.ts)、[weapon-types.ts](../packages/engine/src/gameplay/weapons/weapon-types.ts) 与 [projectiles.ts](../packages/engine/src/gameplay/weapons/projectiles.ts)（数字键 `1`–`7` 实时切换，操作键位见 [keymap.md](./keymap.md)）：

| 槽位 | 武器类型                   | 普攻机制                                                           | 右键特殊机制与弹药                                     |
| :--- | :------------------------- | :----------------------------------------------------------------- | :----------------------------------------------------- |
| `1`  | 单手剑 (`OneHandMelee`)    | 3 段轻击连段（斜斩 → 劈砍 → 横斩），空中触发跳劈并锁定冲击帧至落地 | 连段支持输入缓冲与后摇取消窗口                         |
| `2`  | 双手巨剑 (`TwoHandMelee`)  | 3 段大步幅重击连段                                                 | 按住右键持续移动旋风斩（周期性范围伤害）               |
| `3`  | 双持匕首 (`DualMelee`)     | 高攻速双持 2 段连段                                                | 按住右键原地收刀蓄力，松开向前高速贯穿突刺             |
| `4`  | 徒手格斗 (`Unarmed`)       | 拳击 → 踢击 2 段近身连段                                           | 无武器轻快连段                                         |
| `5`  | 长弓 (`Bow`)               | 未瞄准时自动朝向 `15 m` 内最近存活敌人腰射；瞄准态沿准星发射       | 按住右键越肩瞄准（双射线收敛），`8` 发箭袋，`R` 键装填 |
| `6`  | 双手重弩 (`TwoHandRanged`) | 独立弩箭挂点与射击动作，支持腰射锁定与越肩精确射击                 | 按住右键越肩瞄准，`R` 键装填                           |
| `7`  | 魔法杖 (`Magic`)           | 左键瞬发轻型追踪/直线法球（`14 m` 自动索敌）                       | 按住右键吟唱蓄力释放高伤重型发光法球                   |

- **双射线瞄准与连续弹道阻挡**：越肩射击先从相机中心发射最长 `25 m` Rapier 射线定位瞄准收敛点（同时检测敌人受击框与地形/建筑碰撞），再由武器发射点朝收敛点生成投射物；飞行中的箭矢与法球每帧执行连续线段/球体扫描，命中地形、岩石、墙壁或近场树干即真实阻挡销毁。

---

## 5. 敌人 AI、遭遇战与 HUD 表现

- **骷髅守卫状态机**（[enemy-system.ts](../packages/engine/src/gameplay/enemies/enemy-system.ts)）：绑定 `KayKit_Skeletons_1.1_FREE` 骨骼角色，执行 `Idle -> Alert -> Chase -> Attack -> Hit -> Dead` 状态流转与超出追击半径后的脱战回归（Leash）。
- **区域遭遇战协调**（[encounter-system.ts](../packages/engine/src/gameplay/encounter/encounter-system.ts)）：玩家踏入触发区域（`EncounterTrigger`）激活目标信标（`ObjectiveBeacon`）与守卫仇恨，击败守卫后切换信标状态并弹出通关横幅；支持一键满状态重置。
- **游戏内 HUD 与调试线框**（[hud.ts](../packages/engine/src/ui/hud.ts)、[debug-gizmos.ts](../packages/engine/src/ui/debug-gizmos.ts)）：纯 DOM 绘制生命/耐力条、1–7 武器栏、弹药装填进度、蓄力条、准星与敌人头顶血条；开发期支持独立开关攻击/受击判定球、性能监控面板与 Rapier 物理碰撞线框。
