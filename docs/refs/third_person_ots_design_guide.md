# 第三人称越肩镜头研究摘要

## 文档 Ownership

- **维护：**Gameplay/Camera 维护者维护与项目镜头、瞄准和可读性相关的研究结论。
- **不维护：**不维护通用 OTS 参数表、引擎专属 Spring Arm 教程或未实现的快捷键设计。
- **更新条件：**镜头行为、瞄准方案或引用代码路径改变时更新。

本文是研究材料，不是已批准合同。它不表示本项目已实现 ADS、肩位切换、镜头碰撞、准心 UI 或骨骼 IK。

## 可复用原则

- 探索与瞄准镜头应分别评估视野、角色遮挡和目标可读性，不用单一固定 offset 解决全部场景。
- 相机与武器起点不同，射击需显式处理视差和近距离遮挡。
- “稍微靠右”不是可验证的需求；若进入实现，应定义空间、过渡、碰撞和输入边界。

## 当前项目对照

`crates/logic/game-gameplay/src/camera/mod.rs` 是 gameplay orbit 与鼠标锁定的 source of truth；`crates/logic/game-gameplay/src/combat/ranged.rs` 实现 Bow 的右键瞄准和镜头目标到枪口方向的解析。当前没有代码支持 `Q` 肩位切换、Spring Arm 碰撞、crosshair state 或通用 IK，因此不得把这些研究建议写成已实现功能。
