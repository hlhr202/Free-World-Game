# 动作关键帧与判定窗口参考

## 文档 Ownership

- **维护：**Gameplay 与动画维护者维护当前实现的简要索引和 source of truth 指针。
- **不维护：**不维护完整 clip 清单、所有武器变体的数值快照或未来动画设计。
- **更新条件：**攻击时序、基础连段、跳劈、动作输入或动画代码路径改变时更新。

本页是当前实现的阅读索引，不是独立的平衡合同。数值、可用动作和资源缺失时的 fallback 以代码与已加载 profile 为准。

## Source Of Truth

- `crates/logic/game-gameplay/src/combat/mod.rs`：`CombatTuning`、攻击三相、hitbox 与输入入口。
- `crates/logic/game-gameplay/src/combat/combo.rs`：每个 melee profile 的段数、clip、前冲、缓冲、取消和重置数据。
- `crates/logic/game-gameplay/src/player/mod.rs`：跳跃、闪避与垂直运动参数。
- `crates/logic/game-gameplay/src/player/animation.rs`：KayKit asset URI、clip 解析、windowed playback 与 Jump Chop hold。

## 已核对的基础行为

| 行为       | 当前实现摘要                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1H 轻攻击  | `J`/左键在近战上下文触发；默认 `ComboTuning` 为 diagonal、chop、horizontal 三段，前冲为 `0.6/0.9/1.4`。                          |
| 攻击时序   | 默认 Startup/Active/Recovery 为 `0.12/0.10/0.25s`；hitbox 只在 Active 存在。                                                     |
| 连段       | 默认缓冲窗口 `0.35s`、Recovery 的取消比例 `0.5`、重置 `0.6s`；实际段数由当前 weapon profile 决定。                               |
| Jump Chop  | 离地攻击使用 `Melee_1H_Attack_Jump_Chop`；动画代码以 `skip=0.4`、freeze fraction `0.72` 处理表现，逻辑在落地前保持攻击结束边界。 |
| 跳跃与闪避 | 默认跳跃 `8.5`、重力 `-20`、松键倍率 `0.45`；闪避距离/时长/冷却为 `3.5/0.25/1.2s`。                                              |

现有 animation graph 会从 KayKit `Rig_Medium` 包加载 idle、walk、jump、dodge、melee 及 weapon profile 所需 clip。资源不可用时存在代码定义的 fallback；因此截图、playtest 和 loaded profile 才能证明最终表现。本页不应替代 [键鼠绑定](../keymap.md) 或具体 profile 数据。
