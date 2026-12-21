# 键鼠与触屏操作绑定表

本表列出当前 WebGPU 游戏运行态、手机横屏触控与 Studio 工作台实际生效的输入绑定及对应源码位置。

---

## 1. 实机游玩模式（Play Mode）

| 输入                                | 触发条件                 | 动作说明                                                                   | 源码位置                                                                                                                     |
| :---------------------------------- | :----------------------- | :------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `W` / `A` / `S` / `D`               | 按住                     | 相对当前相机朝向的前 / 左 / 后 / 右移动                                    | [player-controller.ts](../packages/engine/src/gameplay/player/player-controller.ts)                                          |
| `Space`                             | 按下起跳；上升期松开截断 | 地面起跳与可变高度跳跃                                                     | [player-controller.ts](../packages/engine/src/gameplay/player/player-controller.ts)                                          |
| `Left Shift`                        | 按下（耐力与冷却就绪）   | 向移动方向翻滚闪避（含无敌帧并取消近战后摇）                               | [player-controller.ts](../packages/engine/src/gameplay/player/player-controller.ts)                                          |
| `1` – `7`                           | 按下                     | 切换武器：1 单手剑、2 双手巨剑、3 双持匕首、4 徒手、5 长弓、6 重弩、7 法杖 | [weapon-controller.ts](../packages/engine/src/gameplay/weapons/weapon-controller.ts)                                         |
| 鼠标左键 或 `J`                     | 按下                     | 近战轻击连段（空中跳劈）；弓/弩射击；法杖瞬发轻法球                        | [weapon-controller.ts](../packages/engine/src/gameplay/weapons/weapon-controller.ts)                                         |
| 鼠标右键                            | 按住（部分松手触发）     | 巨剑旋风斩；双匕蓄力松手突刺；弓/弩越肩瞄准；法杖吟唱蓄力重法球            | [weapon-controller.ts](../packages/engine/src/gameplay/weapons/weapon-controller.ts)                                         |
| `R`                                 | 按下（弓/弩弹药未满）    | 远程武器装填                                                               | [weapon-controller.ts](../packages/engine/src/gameplay/weapons/weapon-controller.ts)                                         |
| `F8` 或 长按 `Backspace` (`≥ 0.8s`) | 任意时刻                 | 满状态重置玩家位置与当前遭遇战                                             | [input.ts](../packages/engine/src/core/input.ts)、[gameplay-session.ts](../packages/engine/src/gameplay/gameplay-session.ts) |
| `AltLeft` / `AltRight`              | 按住                     | 临时释放鼠标指针锁定并暂停镜头旋转                                         | [input.ts](../packages/engine/src/core/input.ts)                                                                             |
| `N` / `M` / `F9`                    | 按下                     | `N` 循环切换昼夜锚点；`M` 循环切换云层天气；`F9` 循环切换画质档位          | [bootstrap.ts](../packages/engine/src/bootstrap.ts)                                                                          |
| `F2` / `F4` / `F7`                  | 按下                     | `F2` 攻击/受击判定框；`F4` 性能监控浮层；`F7` Rapier3D 物理碰撞网格        | [debug-gizmos.ts](../packages/engine/src/ui/debug-gizmos.ts)                                                                 |
| `F3`                                | 按下                     | 在纯游戏画面与 Studio 工作台之间切换（首次按需动态加载编辑器）             | [dev-debug-controller.ts](../packages/engine/src/host/dev-debug-controller.ts)                                               |

---

## 2. Studio 编辑器模式

| 输入                                    | 生效范围           | 动作说明                                                           | 源码位置                                                                                       |
| :-------------------------------------- | :----------------- | :----------------------------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| `F5`                                    | Studio 全局        | 开始试玩 / 停止试玩并完整还原编辑初态                              | [studio-workbench.tsx](../packages/studio/src/workbench/studio-workbench.tsx)                  |
| `Alt + 鼠标左键拖动`                    | 场景视口           | 围绕当前焦点或选中物体环绕旋转（Orbit）                            | [camera-rig-editor.ts](../packages/studio/src/viewport/camera-rig-editor.ts)                   |
| `鼠标中键拖动`（或 `Q` 模式下左键拖动） | 场景视口           | 上下左右平移视角（Pan）                                            | [camera-rig-editor.ts](../packages/studio/src/viewport/camera-rig-editor.ts)                   |
| `鼠标滚轮`                              | 场景视口           | 沿视线平滑推拉缩放；右键飞行时滚轮调节漫游速度                     | [camera-rig-editor.ts](../packages/studio/src/viewport/camera-rig-editor.ts)                   |
| `鼠标右键按住 + 拖动`                   | 场景视口           | 原地自由旋转编辑相机朝向                                           | [camera-rig-editor.ts](../packages/studio/src/viewport/camera-rig-editor.ts)                   |
| `鼠标右键按住 + W/A/S/D/Q/E`            | 场景视口           | 自由飞行漫游（按住 `Shift` 加速，`Q` 下降 / `E` 上升）             | [camera-rig-editor.ts](../packages/studio/src/viewport/camera-rig-editor.ts)                   |
| `鼠标左键点击 / 空白处拖拽框选`         | 场景视口           | 点选单个物体或矩形框选多个物体（配合 `Shift / Ctrl / Cmd` 加减选） | [viewport-picking.ts](../packages/studio/src/viewport/viewport-picking.ts)                     |
| `Q` / `W` / `E` / `R`                   | 编辑态（非输入框） | 切换工具：观察 (`Q`) / 移动 (`W`) / 旋转 (`E`) / 缩放 (`R`)        | [studio-viewport-controller.ts](../packages/studio/src/viewport/studio-viewport-controller.ts) |
| `X` / `G`                               | 编辑态（非输入框） | `X` 切换世界 / 自身坐标系；`G` 开关网格步长吸附                    | [studio-viewport-controller.ts](../packages/studio/src/viewport/studio-viewport-controller.ts) |
| `F`（或双击层级节点）                   | 编辑态             | 将编辑相机平滑聚焦至当前选中物体或路径                             | [viewport-focus.ts](../packages/studio/src/viewport/viewport-focus.ts)                         |
| `Shift + 左键点击地面`                  | 路径点工具激活时   | 在当前选中的地形道路、平整区或山脉折线末尾追加控制点               | [spline-handles.ts](../packages/studio/src/viewport/spline-handles.ts)                         |
| `Ctrl/Cmd + D`                          | 编辑态选中节点     | 原位复制选中的场景节点或分组                                       | [studio-workbench.tsx](../packages/studio/src/workbench/studio-workbench.tsx)                  |
| `F2`（层级树内）/ `Delete`              | 编辑态选中节点     | 重命名选中节点 / 删除选中的节点或路径控制点                        | [hierarchy-panel.tsx](../packages/studio/src/hierarchy/hierarchy-panel.tsx)                    |
| `Ctrl/Cmd + Z`、`Ctrl/Cmd + Shift + Z`  | 编辑态             | 按完整操作事务撤销 / 重做                                          | [document-store.ts](../packages/shared/src/store/document-store.ts)                            |
| `Ctrl/Cmd + S`                          | Studio 全局        | 保存所有未保存的配置域 JSON                                        | [studio-workbench.tsx](../packages/studio/src/workbench/studio-workbench.tsx)                  |
| `Ctrl/Cmd + K`                          | Studio 全局        | 打开全局命令、节点与模型资源快速搜索框                             | [studio-dialogs.tsx](../packages/studio/src/workbench/studio-dialogs.tsx)                      |

---

## 3. 手机横屏触控面板（TouchControls）

触屏设备（`pointer: coarse` 且 `maxTouchPoints > 0`）或 URL 携带 `?touch=1` 时启用（`?touch=0` 强制关闭）；竖屏状态下自动暂停输入并提示旋转至横屏。

| 触控区域 / 按钮                  | 手势           | 动作说明                                                   | 源码位置                                                         |
| :------------------------------- | :------------- | :--------------------------------------------------------- | :--------------------------------------------------------------- |
| 左侧 42% 屏幕区域                | 按住拖动       | 动态浮动摇杆，支持 360° 方向与推杆幅度速度控制             | [touch-controls.ts](../packages/engine/src/ui/touch-controls.ts) |
| 右侧空白区 / 技能键上拖动        | 单指或多指滑动 | 自由旋转相机视角（越肩瞄准态自动降低转向灵敏度）           | [touch-controls.ts](../packages/engine/src/ui/touch-controls.ts) |
| 右下主攻击键                     | 点击 / 按住    | 近战连段、弓弩射击或法杖瞬发法球                           | [touch-controls.ts](../packages/engine/src/ui/touch-controls.ts) |
| 扇形环绕键（闪避 / 跳跃 / 技能） | 点击或按住     | 翻滚闪避、可变高度跳跃、当前武器右键特殊技能或越肩瞄准切换 | [touch-controls.ts](../packages/engine/src/ui/touch-controls.ts) |
| 装填键（仅弓 / 弩显示）          | 点击           | 远程武器弹药装填                                           | [touch-controls.ts](../packages/engine/src/ui/touch-controls.ts) |
| 顶部快捷胶囊                     | 点击           | 1–7 武器切换、画质/昼夜/天气切换、重置遭遇战与全屏横屏锁定 | [touch-icons.ts](../packages/engine/src/ui/touch-icons.ts)       |
