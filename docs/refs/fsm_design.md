# 动作 FSM 研究摘要

## 文档 Ownership

- **维护：**Gameplay 维护者在参考结论仍与项目相关时维护摘要和代码指针。
- **不维护：**不维护外部 Unity/Godot 示例的逐段实现、迁移教程或动作数值。
- **更新条件：**项目 FSM 模型、关键参考结论或 source of truth 路径变化时更新。

本文是项目相关研究，不是已批准的产品、架构或实现合同。它从继承式 2D FSM 资料中提炼可讨论的原则，不能据此推定本项目已实现 dash、wall slide、counter 或动画事件桥接。

## 与项目相关的结论

- 同一角色在同一时刻应有一个明确的主动作状态；伤害无敌、连段缓冲等正交信息应独立表示。
- 状态切换应集中走受检验的通道，避免任意系统直接改状态。
- 连段手感通常依赖输入缓冲、明确的取消窗口和按数据驱动的段数；动画表现需与逻辑时序分别验证。
- 终态应 fail closed，避免死亡或不可用状态被普通输入重新唤醒。

## 当前实现对照

当前项目没有采用资料中的继承层级。`crates/logic/game-gameplay/src/combat/fsm.rs` 的 `PlayerAction` enum 与纯 transition helpers 是动作状态的 source of truth；`transition_player_action` 是受控切换入口。`crates/logic/game-gameplay/src/combat/combo.rs` 承担连段段数、缓冲和取消窗口，`player/mod.rs` 与 `combat/mod.rs` 分别读取移动和战斗输入。

因此，新增动作时应先确认状态优先级、可中断性与数据所有权，再决定是否需要新的状态或正交组件。本摘要不替代这些代码和测试。
