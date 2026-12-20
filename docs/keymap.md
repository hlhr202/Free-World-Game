# 键鼠绑定

本表列出当前 WebGPU 运行时与 Studio 编辑器实际生效的输入绑定及对应源码位置。

## 实机游玩模式 (Play Mode)

| 输入                              | 条件                       | 当前动作                                                                   | 代码位置                                                     |
| --------------------------------- | -------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `W` / `A` / `S` / `D`             | 按住                       | 相对镜头朝向的前 / 左 / 后 / 右移动。                                      | `src/gameplay/player/player-controller.ts`                   |
| `Space`                           | 按下；松开可截断起跳速度   | 跳跃（仅地面可起跳）。                                                     | `src/gameplay/player/player-controller.ts`                   |
| `Left Shift`                      | 按下；耐力与冷却允许       | 翻滚闪避（带无敌帧）。                                                     | `src/gameplay/player/player-controller.ts`                   |
| `1` – `7`                         | 按下                       | 切换武器栏：1 单手剑、2 双手剑、3 双匕首、4 徒手、5 长弓、6 重弩、7 法杖。 | `src/gameplay/weapons/weapon-controller.ts`                  |
| `J` 或 鼠标左键                   | 按下                       | 近战轻攻击连段（空中触发跳劈）；远程武器发射箭矢/弩箭；法杖发射法术弹。    | `src/gameplay/weapons/weapon-controller.ts`                  |
| 鼠标右键                          | 按住                       | 长弓/重弩进入越肩瞄准；双手剑旋风斩；双匕首蓄力突进；法杖吟唱蓄力。        | `src/gameplay/weapons/weapon-controller.ts`                  |
| `R`                               | 按下（远程武器且弹药未满） | 武器装填（与场景重置完全解耦）。                                           | `src/gameplay/weapons/weapon-controller.ts`                  |
| `F8` 或 长按 `Backspace` (≥ 0.8s) | 任意时刻                   | 重置玩家出生点与当前遭遇战状态。                                           | `src/core/input.ts`、`src/gameplay/gameplay-session.ts`      |
| `AltLeft` / `AltRight`            | 按住                       | 临时释放鼠标指针锁定并暂停镜头环绕。                                       | `src/core/input.ts`                                          |
| `N`                               | 按下                       | 循环切换昼夜时间锚点（晴日 / 黄金时刻 / 夜晚）。                           | `src/main.ts`                                                |
| `M`                               | 按下                       | 循环切换体积云天气预设（晴朗 / 阴天 / 无云 / 最佳层积云）。                | `src/main.ts`                                                |
| `F9`                              | 按下                       | 循环切换画质档位（`balanced` / `high` / `low`）。                          | `src/main.ts`                                                |
| `F2` / `F4` / `F7`                | 按下                       | 分别切换战斗 Hitbox/Hurtbox 线框、性能诊断浮层、Rapier3D 物理碰撞线框。    | `src/gameplay/gameplay-session.ts`、`src/ui/debug-gizmos.ts` |
| `F3`                              | 按下                       | 呼出或收起 Studio 编辑界面（首次按下时按需懒加载编辑器代码包）。           | `src/main.ts`                                                |

## Studio 编辑器模式 (`F3`)

| 输入                                       | 条件                      | 当前动作                                                                     | 代码位置                                     |
| ------------------------------------------ | ------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------- |
| `F3`                                       | 任意时刻                  | 显示 / 隐藏 Studio 编辑器覆盖层。                                            | `src/main.ts`、`src/editor/editor-shell.tsx` |
| `F5`                                       | Studio 打开时             | 在 `Edit` 编辑态与 `Play` 快照试玩态之间切换（退出试玩自动还原快照）。       | `src/editor/editor-shell.tsx`                |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3`             | Studio 打开时             | 分别开关左侧层级树 (`Tree`)、右侧检视器 (`Insp`)、底部日志台 (`Log`)。       | `src/editor/editor-shell.tsx`                |
| `W` / `E` / `R`                            | `Edit` 模式且非输入框焦点 | 切换变换 Gizmo 模式：平移 (`Translate`) / 旋转 (`Rotate`) / 缩放 (`Scale`)。 | `src/editor/viewport-controls.ts`            |
| `X` / `G`                                  | `Edit` 模式且非输入框焦点 | `X` 切换 `World / Local` 坐标系；`G` 开关网格吸附 (`Snap`)。                 | `src/editor/viewport-controls.ts`            |
| 鼠标右键按住 + 拖动                        | `Edit` 模式视口内         | 自由飞行相机视角旋转。                                                       | `src/editor/viewport-controls.ts`            |
| 鼠标右键按住 + `W/A/S/D/Q/E`               | `Edit` 模式视口内         | 自由飞行相机空间漫游（配合 `Shift` 加速）；滚轮调节飞行步幅或缩放。          | `src/editor/viewport-controls.ts`            |
| `Delete` / `Backspace`                     | `Edit` 模式选中关卡实例时 | 删除当前选中的关卡实例。                                                     | `src/editor/viewport-controls.ts`            |
| `Cmd/Ctrl+Z`、`Cmd/Ctrl+Shift+Z`、`Ctrl+Y` | `Edit` 模式               | 文档草稿多步撤销 (`Undo`) / 重做 (`Redo`)。                                  | `src/editor/editor-shell.tsx`                |

## 手机横屏触控面板 (`TouchControls`)

触屏设备（`pointer: coarse` 且 `maxTouchPoints > 0`）或 URL 携带 `?touch=1` 时启用（`?touch=0` 强制禁用）；竖屏下自动暂停触屏输入并提示旋转至横屏。

| 区域 / 按钮               | 手势                 | 当前动作                                                                          | 代码位置                   |
| ------------------------- | -------------------- | --------------------------------------------------------------------------------- | -------------------------- |
| 左侧 42% 屏幕区域         | 按住并拖动           | 动态浮动模拟摇杆，支持 360° 方向与推杆幅度（慢走至奔跑）速度调制。                | `src/ui/touch-controls.ts` |
| 右侧空白区域 / 技能键上   | 单指滑动（支持多指） | 自由环绕镜头（瞄准态自动降低灵敏度；按住普攻/技能/闪避/跳跃拖动亦可同步转视角）。 | `src/ui/touch-controls.ts` |
| 右下扇形主按钮（普攻）    | 点击 / 按住          | 普攻连段、远程射击或法杖法术弹（图标与文案随武器自动切换）。                      | `src/ui/touch-controls.ts` |
| 扇形环绕键（闪避 / 跳跃） | 点击 / 按住          | 翻滚闪避（同时自动退出弓弩瞄准锁定）、起跳与松手截断。                            | `src/ui/touch-controls.ts` |
| 扇形环绕键（武器技能）    | 点击或按住（随武器） | 巨剑按住旋风斩、双匕按住蓄力松手突进、弓/弩点击切换越肩瞄准、法杖按住吟唱蓄力。   | `src/ui/touch-controls.ts` |
| 装填键（仅弓 / 弩显示）   | 点击                 | 远程弹药装填（空弹夹时高亮提示）。                                                | `src/ui/touch-controls.ts` |
| 右上武器胶囊 / 左上工具   | 点击                 | 1–7 武器速切；左上快捷切换画质、昼夜、天气、重置遭遇战与全屏横屏锁定。            | `src/ui/touch-icons.ts`    |
