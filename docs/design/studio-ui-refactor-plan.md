# Studio 编辑器易用性升级与 Monorepo 架构重构方案

> **状态**：设计方案已确认（待启动阶段一实施）  
> **更新日期**：2026-12-21  
> **定位**：指导当前项目 Studio 编辑器全面升级与工程多包拆分的基准设计文档。

---

## 1. 核心目标与已确认原则

针对现有按 `F3` 呼出的简易调试浮层不好用、功能残缺且核心源码逼近单文件 500 行上限的问题，本次重构确立以下五项硬性目标：

1. **工程架构采用多包拆分（方案 C · Monorepo）**：拆分为 `@free-world/shared`、`@free-world/engine`、`@free-world/ui`、`@free-world/studio` 四个独立子包，从物理依赖上隔离游戏引擎与 React 编辑器，同时保留纯游戏入口零编辑器代码体积。
2. **操作习惯对齐 Unity 与 Cocos Creator**：告别遮挡画面的悬浮卡片，改为可拖拽调节尺寸的停靠式工作台；3D 视口相机操控、变换手柄、层级树组织、资源面板拖拽摆放向 Unity / Cocos Creator 标准对齐。
3. **同时兼顾「地形环境创作」与「战斗手感调优」**：既支持修改地形参数自动后台重生成、在 3D 地面上直接拖拽道路与平整区路径点；又支持试玩过程中实时拖动角色/武器/镜头滑块、慢动作逐帧核对攻击判定框，并将满意的试玩参数一键写入正式草稿。
4. **全中文直白界面，禁止 AI 黑话与生硬术语**：所有菜单、面板、按钮、属性名与提示均使用精准直白的中文（对齐 Unity 官方中文版与 Cocos Creator 通用叫法），严禁空洞黑话和生造英文缩写直译。
5. **主要控件大面积采用 `shadcn` + `basecn.dev`**：接入 `basecn.dev` 组件注册表（基于 `@base-ui/react` 与 Tailwind CSS v4 Neutral Dark），所有菜单栏、分栏容器、对话框、右键菜单、下拉搜索、滑块、折叠组、标签页和通知统一使用成熟组件库，杜绝简陋原生表单控件拼凑。

---

## 2. 现状问题诊断

### 2.1 界面与交互痛点

1. **遮挡式浮层布局**：`src/editor/editor-shell.tsx` 使用 `fixed inset-0` 悬浮在全屏画布之上，左右固定宽度面板（`276px` + `356px`）遮挡约 40% 画面，视口中心偏移；编辑模式下底层的玩家血条与武器快捷栏仍在显示，界面互相干扰；面板不支持拖拽调整宽高或保存布局。
2. **缺少资源面板与拖拽摆放**：添加物体只能从下拉框选字符串 ID，点击后盲刷在镜头正前方 `5.5m` 处；仓库 `models/` 目录下现有的数十个 `KayKit` 中世纪建筑、道具与角色模型无法在编辑器中直接浏览和拖入场景。
3. **层级列表实质为一维扁平数组**：`LevelDocument.instances` 不支持文件夹/父子节点分组，没有显示/隐藏（眼睛）与防误选锁定（锁）开关，不支持框选多选、`Ctrl+D` 复制、`F2` 重命名、双击聚焦和右键菜单。
4. **属性面板直接裸露底层数据结构**：`src/editor/schema-form.tsx` 直接按 Zod 内部结构递归生成表单：
   - 旋转直接暴露四元数 `x, y, z, w` 四个浮点数，既不直观，手输非单位四元数还会破坏变换矩阵；
   - 拖动滑块时每次数值变化都直接写入撤销栈，拖一次滑块会产生几十条细碎撤销记录；
   - 超过 4 项的数组被折叠成单选下拉框，且没有任何新增、删除、上下移动按钮；
   - 预制体、天气、敌人种类等跨表引用全部退化为纯文本输入框。
5. **3D 视口操控与空间辅助不足**：仅支持右键飞行漫游，缺少 `Alt+左键` 围绕焦点环绕、`中键` 平移、右上角视角方向盒、地面参考网格、选中物体高亮外框，也无法在 3D 视口中看到或编辑地形道路与山脉走势线。

### 2.2 底层工程架构问题

1. **编辑相机与玩家相机共用同一实例**：`src/main.ts` 只创建了一个 `PerspectiveCamera`，同时传给 `GameplaySession` 和编辑器。在编辑模式飞到高空布景后，按 `F5` 试玩再退回编辑模式，原编辑视角已被玩家越肩相机覆盖丢失。
2. **热更新断链与全场景重复销毁重建**：
   - 修改 `terrainRecipe`（地形种子、山脉、侵蚀、道路）在 `src/core/runtime-sync.ts` 中没有任何监听，改完参数 3D 地形毫无变化；
   - 编辑模式下移动或新建刷怪点（`gameplay/enemy_spawn`），骷髅模型仍停留在启动时的旧坐标；
   - `PrefabBodySchema` 已定义 `ExternalScene` 外部 glTF 模型类型，但 `src/gameplay/world-props.ts` 未实现该分支，仅硬编码了 3 个模型路径；
   - `runtime-sync.ts`、`editor-helpers.ts` 与 `viewport-controls.ts` 三处重复订阅状态仓库；每次移动单个物体松手，`WorldPropsSystem.syncFromLevel` 都会清空并重新创建全图所有静态模型和 Rapier 物理碰撞体。
3. **退出试玩未还原运行状态**：`enterPlaySnapshot / exitPlaySnapshot` 仅回退了 JSON 配置，未还原玩家坐标与血量、敌人仇恨与死亡状态、遭遇战阶段以及工具栏直接改动的昼夜时间。
4. **单文件行数触顶**：`src/main.ts`（494 行）、`src/gameplay/gameplay-session.ts`（498 行）、`src/editor/viewport-controls.ts`（490 行）、`src/gameplay/world-props.ts`（481 行）、`src/editor/editor-shell.tsx`（461 行）均已逼近项目单文件 `< 500` 行硬上限，无法在原文件上直接叠加新功能。

---

## 3. 方案 C：Monorepo 四包工程架构

### 3.1 目录划分与 `pnpm` 工作区约定

基于 **`pnpm` + `pnpm-workspace.yaml`** 与 `vite-plus` 拆分为四个子包（迁移时移除旧 `package-lock.json`，统一使用 `pnpm-lock.yaml` 与 `workspace:*` 内部包协议）：

- **包管理与脚本**：根目录 `package.json` 声明 `"packageManager": "pnpm@12.15.0"`，日常命令统一为 `pnpm install`、`pnpm dev`、`pnpm check`、`pnpm test`、`pnpm build`；添加 BaseCN 组件统一在 `packages/ui` 下执行 `pnpm dlx shadcn@latest add @basecn/<组件名>`。
- **严格依赖隔离兼容**：`pnpm` 默认采用非扁平软链结构，`@free-world/engine` 未声明的包（如 `react`、`@base-ui/react`）在编译与运行时均不可见；同时将 `vite-plugins/assets-debug-plugin.ts` 中对 `three/examples/jsm/libs/basis` 的路径查找从硬编码根目录 `node_modules/three` 改为基于 `createRequire` 从 `@free-world/engine` 解析真实路径。
- **构建与部署无缝衔接**：构建产物仍输出至根目录 `./dist`，保持 Cloudflare 部署（`wrangler.jsonc`）与 Playwright 端到端测试（`playwright.config.ts`）兼容。

```text
free-world-game/
├── pnpm-workspace.yaml          # packages: ['packages/*']
├── pnpm-lock.yaml               # 唯一锁文件（移除原 package-lock.json）
├── package.json                 # packageManager: "pnpm@12.15.0"，统一开发与构建脚本
├── vite.config.ts               # 多入口构建配置（index.html + studio.html）与本地资源/保存插件
├── index.html                   # 纯游戏入口（首屏零 React / 零 Base UI 负载，支持按 F3 动态挂载编辑器）
├── studio.html                  # 独立编辑器入口（直达全屏中文 Studio 工作台）
├── assets/                      # 共享运行时纹理、树木与植被资产（零拷贝）
├── models/                      # 共享 KayKit 角色、武器、骷髅与中世纪建筑源模型库
├── vite-plugins/                # 静态资源服务、模型目录扫描接口、原子保存与实时调试接口
├── tests/e2e/                   # WebGPU 运行时验收与 Studio 编辑器端到端测试
│
└── packages/
    ├── shared/                  # @free-world/shared：数据结构、界面字段元数据与状态管理
    │   ├── package.json         # 仅依赖 zod、immer、zustand（无 three、无 react）
    │   └── src/
    │       ├── schemas/         # 7 大配置域 Zod 定义（扩展节点分组、显隐、锁定字段）
    │       ├── field-meta/      # 字段中文名称、单位、步长、分组标题、跨表关联选项声明
    │       ├── data/            # 默认关卡、地形、材质、植被、环境、战斗数据与 authored/*.json
    │       └── store/           # DocumentStore（支持拖拽事务合并撤销、试玩临时值写回正式草稿）
    │
    ├── engine/                  # @free-world/engine：WebGPU 游戏引擎内核
    │   ├── package.json         # 依赖 @free-world/shared (workspace:*)、three、rapier3d、koota、takram（严禁依赖 react）
    │   └── src/
    │       ├── host/            # EngineHost 控制接口（画布容器切换、双相机管理、时间倍率、试玩重置）
    │       ├── core/            # AssetRegistry、InputManager、Koota World、单一增量 RuntimeSync
    │       ├── workers/         # 地形 7 阶段生成与生态采样 Worker（支持防抖取消与热替换）
    │       ├── rendering/       # WebGPU MRT 管线、大气、体积云、CDLOD 地形、草海、森林、后处理
    │       ├── physics/         # Rapier3D 物理封装
    │       ├── gameplay/        # 角色状态机、7 类武器、越肩镜头、敌人 AI、遭遇战、增量 WorldProps（含 ExternalScene）
    │       └── hud/             # 纯 DOM 游戏内 HUD、手机触屏摇杆、F2/F4/F7 调试线框与首屏加载页
    │
    ├── ui/                      # @free-world/ui：shadcn + basecn.dev 通用与专业控件包
    │   ├── package.json         # 依赖 react、@base-ui/react、lucide-react、class-variance-authority 等
    │   ├── components.json      # 配置 @basecn 注册表 ("https://basecn.dev/r/{name}.json") 与 Neutral Dark
    │   └── src/
    │       ├── components/      # BaseCN / shadcn 标准基础组件
    │       └── editor-inputs/   # 标签拖拽数值框、欧拉角输入框、三维向量框、颜色弹窗、关联搜索框
    │
    └── studio/                  # @free-world/studio：全中文停靠式编辑器工作台
        ├── package.json         # 依赖 @free-world/shared (workspace:*)、@free-world/ui (workspace:*) 及 engine 接口
        └── src/
            ├── workbench/       # 顶部菜单栏、工具栏、可拖拽分栏外壳、画布停靠容器、布局预设管理
            ├── viewport/        # Unity/Cocos 相机控制器、变换手柄、视角方向盒、参考网格、路径点 3D 手柄
            ├── hierarchy/       # 树形层级面板（文件夹分组、多选、显隐/锁定、右键菜单、重命名与复制）
            ├── inspector/       # 属性检查器（节点变换、地形环境面板、战斗手感面板、通用元数据表单）
            ├── assets/          # 资源面板（浏览预制体与 models/ 模型库，拖拽至 3D 视口射线贴地放置）
            └── bottom-dock/     # 底部多标签面板（资源 / 控制台与撤销记录 / 性能监控）
```

### 3.2 核心架构接口改造要求

1. **`EngineHost` 引擎统一控制接口（`packages/engine/src/host/engine-host.ts`）**
   - **画布停靠与自适应分辨率**：提供 `mountCanvasTo(container: HTMLElement)`，结合 `ResizeObserver` 自动按中央视口实际像素宽高更新相机宽高比与 WebGPU 渲染管线尺寸，彻底消除浮层遮挡与无效像素渲染；在编辑态自动隐藏实机血条/武器栏 HUD。
   - **双相机彻底隔离**：维护独立的 `editorCamera`（持久化保存编辑视角坐标、朝向与正交/透视模式）和 `gameCamera`（由 `CameraRig` 驱动）。在 `编辑 <-> 试玩` 之间切换时互不覆盖；编辑态选中出生点或开启小窗时，支持在视口角落渲染玩家镜头预览。
   - **完整试玩（PIE）状态还原**：进入试玩时记录配置快照并重置遭遇战起始状态；退出试玩时，除了恢复 `DocumentStore` 草稿外，完整重置玩家位置/血量/体力/弹药、清空飞行投射物、还原敌人初始站位与存活状态、恢复编辑态的时间与天气。
   - **动作调试时间控制**：主循环支持 `setTimeScale(0 | 0.25 | 0.5 | 1.0)` 与 `stepSingleFrame(dt = 1 / 60)`，供战斗手感慢动作逐帧调试使用。

2. **单一增量热更新与外部模型加载**
   - 删除编辑器内部的重复同步代码，统一由引擎侧 `RuntimeSyncController` 驱动：
     - **场景物体按 ID 增量更新**：`WorldPropsSystem` 比对新旧 `LevelDocument.instances`，仅对新增、删除或属性变化的实例更新 `Object3D` 变换矩阵与单个 Rapier 碰撞体，不再全图清空重建。
     - **支持任意外部 glTF 模型（`ExternalScene`）**：补齐 `WorldPropsSystem` 对 `body.kind === 'ExternalScene'` 的加载、克隆、阴影开启与包围盒静态碰撞体自动生成；开发服务器新增 `GET /__authoring/assets` 自动扫描 `models/` 下的可用 `.glb / .gltf` 清单。
     - **地形配方后台防抖重生成**：监听 `terrainRecipe` 变化，延迟 `300ms` 自动取消旧任务并启动新 `terrain.worker.ts`，生成完毕后热替换地形网格、物理高度场、草地遮罩、树木实例与地平线遮挡（顶栏显示生成进度与耗时）。
     - **刷怪点实时预览**：编辑态移动、新增或修改 `gameplay/enemy_spawn` 的敌人类型时，实时同步预览模型的站位与朝向。

3. **`DocumentStore` 事务合并与试玩写回（`packages/shared/src/store/`）**
   - **连续拖拽合并撤销**：新增 `beginTransaction(label)` 与 `commitTransaction()`。拖动 3D 坐标轴、拖动滑块或按住数值标签左右微调时，中间帧实时刷新画面但不压入撤销栈，鼠标松开时合并为 1 条撤销记录。
   - **试玩临时值一键写入正式草稿**：新增 `promoteSessionToDraft(domain, path?)`，支持在试玩模式下将调好的单个字段或整组战斗手感参数直接写入 `draftSource`，退出试玩后依然保留。
   - **层级结构扩展**：`LevelInstanceSchema` 增加可选字段 `name?: string`（中文显示名）、`parentId?: string | null`（父分组 ID）、`visible?: boolean`（默认 `true`）、`locked?: boolean`（默认 `false`），并新增轻量分组节点列表 `groups?: LevelGroup[]`，保持对现有 `authored/level.json` 的完全向下兼容。

4. **严格代码体量纪律**
   - 所有 `.ts / .tsx` 源码文件严格保持 `< 500` 行，新拆分模块目标控制在 `150 ~ 350` 行以内。

---

## 4. `shadcn` + `basecn.dev` 控件体系规范

在 `packages/ui/components.json` 中配置 `basecn.dev` 官方注册表（基于 `@base-ui/react` 无样式底层组件与 Tailwind CSS v4 Neutral Dark 配色）：

```json
{
  "$schema": "https://ui.shadcn.com/schema.json",
  "style": "new-york",
  "rsc": false,
  "tsx": true,
  "tailwind": {
    "config": "",
    "css": "src/styles/globals.css",
    "baseColor": "neutral",
    "cssVariables": true
  },
  "registries": {
    "@basecn": "https://basecn.dev/r/{name}.json"
  },
  "iconLibrary": "lucide"
}
```

### 4.1 界面区域与组件映射表

| 界面位置             | 必须使用的 `basecn.dev` / `shadcn` 控件                                                                                          | 用途说明                                                                                                              |
| :------------------- | :------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| **工作台主分栏**     | `ResizablePanelGroup`、`ResizablePanel`、`ResizableHandle`                                                                       | 左侧层级、中央视口、底部资源/控制台、右侧属性检查器的双向拖拽调宽调高、折叠展开及本地尺寸记忆。                       |
| **滚动容器**         | `@basecn/scroll-area`、`@basecn/separator`                                                                                       | 所有面板统一使用窄暗色滚动条与标准分割线。                                                                            |
| **顶部菜单栏**       | `@basecn/menubar`                                                                                                                | 提供 `文件`、`编辑`、`创建`、`视图`、`布局` 五组桌面级下拉菜单与快捷键提示。                                          |
| **全局快速搜索**     | `@basecn/command` + `@basecn/dialog`                                                                                             | 按 `Ctrl/Cmd + K` 呼出搜索框，一键定位场景节点、模型文件、配置项或执行编辑器命令。                                    |
| **主工具栏**         | `@basecn/toggle-group`、`@basecn/toggle`、`@basecn/button`、`@basecn/tooltip`、`@basecn/badge`                                   | 变换工具切换（观察/移动/旋转/缩放/路径点）、世界/自身坐标、吸附、试玩/暂停/单帧、碰撞与判定框开关。                   |
| **右键与下拉菜单**   | `@basecn/context-menu`、`@basecn/dropdown-menu`                                                                                  | 层级树节点、资源卡片、3D 视口内的右键快捷操作（聚焦、复制、重命名、贴合地面、移入分组、重置变换、删除）。             |
| **多页签与属性折叠** | `@basecn/tabs`、`@basecn/accordion`、`@basecn/collapsible`                                                                       | 视口 `场景 / 游戏` 页签、底部 `资源 / 控制台 / 性能监控` 页签、右侧属性检查器分类折叠块（彻底替换原生 `<details>`）。 |
| **表单输入控件**     | `@basecn/select`、`@basecn/combobox`、`@basecn/slider`、`@basecn/switch`、`@basecn/checkbox`、`@basecn/input`、`@basecn/popover` | 全面替换原生 `<select>` 与原生复选框；带搜索的预制体/模型/天气选择框；相机参数、吸附步长与颜色拾取浮层。              |
| **对话框与消息通知** | `@basecn/dialog`、`@basecn/alert-dialog`、`@basecn/toast`                                                                        | 外部模型注册为预制体弹窗、恢复默认配置确认框、放弃未保存修改确认框、快捷键说明表、保存与地形生成耗时提示。            |

### 4.2 游戏编辑器专用复合输入控件（`packages/ui/src/editor-inputs/`）

在 BaseCN 基础控件之上封装 4 类引擎高频输入组件：

1. **`NumberScrubber`（标签拖拽数值框）**：鼠标移至字段前缀标签（如 `X`、`Y`、`Z` 或参数图标）显示左右拖拽光标（`ew-resize`），按住左右拖动连续改值（按住 `Shift` 10 倍速、按住 `Alt` 0.1 倍微调），单击可输入精确数字，支持单位后缀显示（`m`、`°`、`s`、`m/s`、`%`），松手自动合并单条撤销。
2. **`EulerInput`（欧拉角旋转框）**：界面展示直观的 `X° / Y° / Z°` 角度值，内部自动与 `Transform.rotation` 单位四元数双向转换，彻底消灭手动编辑四元数。
3. **`Vec3Field`（三维向量框 + 一键重置）**：红（X）、绿（Y）、蓝（Z）色标区分三轴，标题栏附带一键归零/归一按钮。
4. **`CatalogCombobox`（关联配置搜索框）**：针对 `prefab`、`skyProfile`、`cloudProfile`、`enemyArchetype` 等关联字段，自动从对应配置表读取可选项并支持拼音/英文关键字过滤。

---

## 5. 中文界面与用语规范

### 5.1 严禁出现的词汇（AI 黑话与生硬术语黑名单）

界面文案、按钮、提示气泡、控制台日志与属性名称中**禁止**出现以下词汇：

- 空洞黑话：`赋能`、`闭环`、`心智`、`底座`、`抓手`、`编排`、`对齐`、`颗粒度`、`全链路`、`范式`、`生态`、`态势`、`沉浸式`、`护城河`、`触达`。
- 生硬直译与内部缩写：`有界世界系统`、`聚合节点 (Aggregate)`、`语义意图标记 (Intent Marker)`、`会话覆盖 (Session Override)`、`有效态 (Effective State)`、`水合 (Hydrate)`、`落盘`、`外观开发 (LookDev)`、`ToD`、`Insp`。

### 5.2 标准中文术语对照表（对齐 Unity / Cocos Creator）

| 原英文 / 旧版写法                      | 统一标准中文名称                         | 说明                                                 |
| :------------------------------------- | :--------------------------------------- | :--------------------------------------------------- |
| Scene Hierarchy / DocTree              | **层级**                                 | 左侧场景节点与分组树                                 |
| Scene View / Game View                 | **场景** / **游戏**                      | 中央视口顶部页签（编辑相机视角 / 玩家相机视角）      |
| Inspector                              | **属性检查器**                           | 右侧参数编辑面板                                     |
| Assets / Project                       | **资源**                                 | 底部预制体与 `models/` 模型浏览面板                  |
| Console / Log                          | **控制台**                               | 底部操作日志、校验错误与撤销历史列表                 |
| Diagnostics                            | **性能监控**                             | 帧率、帧耗时、绘制调用、地形块、草木数量、碰撞体统计 |
| Saved / Draft * / Session              | **已保存** / **未保存** / **试玩临时值** | 字段与配置文件的修改状态徽标                         |
| Clear / Promote Override               | **清空临时修改** / **写入正式草稿**      | 试玩模式下的参数丢弃与保留按钮                       |
| Transform (Translation/Rotation/Scale) | **变换（位置 / 旋转 / 缩放）**           | 位置单位 `m`，旋转单位 `°`                           |
| World / Local Space                    | **坐标：世界 / 自身**                    | 变换手柄参考坐标系                                   |
| Snap / Ground                          | **网格吸附** / **贴合地面**              | 步长对齐与向下射线贴合地形高度                       |
| Terrain Recipe & Material              | **地形与道路** / **地表材质**            | 地形生成算子、侵蚀、路径约束与贴图参数               |
| Environment & LookDev                  | **天空与光照**                           | 昼夜时间、太阳角度、大气散射、云层天气与曝光         |
| Gameplay & Combat                      | **角色与战斗手感**                       | 移动跳跃、翻滚、越肩镜头、1~7 号武器动作与敌人参数   |

---

## 6. 3D 视口操控与快捷键表（对齐 Unity / Cocos Creator）

| 按键 / 鼠标操作                         | 生效范围           | 功能说明                                                                   |
| :-------------------------------------- | :----------------- | :------------------------------------------------------------------------- |
| `Alt + 鼠标左键拖动`                    | 场景视口           | 围绕当前焦点或选中物体环绕旋转视角（Orbit）                                |
| `鼠标中键拖动`（或 `Q` 模式下左键拖动） | 场景视口           | 上下左右平移视角（Pan）                                                    |
| `鼠标滚轮`                              | 场景视口           | 沿视线方向平滑推拉缩放；按住右键漫游时滚动滚轮可调节飞行速度               |
| `鼠标右键按住 + 拖动`                   | 场景视口           | 原地自由环视旋转镜头                                                       |
| `鼠标右键按住 + W / A / S / D / Q / E`  | 场景视口           | 自由飞行漫游（按住 `Shift` 加速，`Q` 下降 / `E` 上升）                     |
| `鼠标左键点击 / 框选`                   | 场景视口           | 点选单个物体；空白处拖拽矩形框可框选多个物体（配合 `Shift / Ctrl` 加减选） |
| `Q` / `W` / `E` / `R`                   | 编辑态（非输入框） | 切换工具：**观察 (Q)** / **移动 (W)** / **旋转 (E)** / **缩放 (R)**        |
| `X` / `G`                               | 编辑态（非输入框） | `X` 切换 **世界 / 自身** 坐标系；`G` 开关 **网格吸附**                     |
| `F`（或双击层级节点）                   | 编辑态             | 将编辑相机平滑推近并聚焦到当前选中物体或路径                               |
| `Ctrl/Cmd + D`                          | 编辑态选中节点     | 原位复制选中的场景节点或分组                                               |
| `F2`（层级树聚焦时）/ `Delete`          | 编辑态选中节点     | 重命名节点 / 删除选中节点                                                  |
| `Ctrl/Cmd + S`                          | 编辑器全局         | 保存所有未保存的配置文件                                                   |
| `Ctrl/Cmd + Z` / `Ctrl/Cmd + Shift + Z` | 编辑态             | 按完整操作事务撤销 / 重做                                                  |
| `Ctrl/Cmd + K`                          | 编辑器全局         | 打开全局命令与节点/资源快速搜索框                                          |
| `F5`                                    | 编辑器全局         | 开始试玩 / 停止试玩并完整还原编辑初态                                      |
| `F3`                                    | 游戏页 / 编辑器    | 在纯游戏画面与 Studio 工作台之间切换                                       |

视口内同步提供三项常驻空间辅助：

1. **右上角方向盒（ViewGizmo）**：点击 `上(+Y) / 前(-Z) / 右(+X)` 轴锥一键对齐正视图或顶视图，支持一键切换 **透视 / 正交** 投影。
2. **自适应地面参考网格**：`1m` 细网格与 `10m` 主网格随镜头高度平滑淡出，直观判断建筑比例与攻击距离。
3. **选中高亮框**：为选中节点绘制清晰的外包围盒线框，不再仅靠中心坐标轴辨认选中目标。

---

## 7. 两大重点创作工作流设计

### 7.1 地形与环境创作工作流

1. **参数修改后台自动重烘焙**：
   - 在属性检查器「地形与道路」面板中，按 **基础地貌与随机种子**、**山脉走向**、**热力与流水侵蚀**、**道路与场地平整**、**地表材质与草木密度** 分组展示。
   - 默认开启「自动实时更新」：拖动滑块松手 `300ms` 后后台启动 `terrain.worker.ts`，工具栏右侧显示“正在更新地形 (xx ms)”，完成后自动同步刷新 CDLOD 地形网格、Rapier 地形高度场碰撞、GPU 草地排除遮罩与森林树木，无需手动刷新浏览器。
2. **3D 视口直接编辑道路与平整区路径点**：
   - 在场景视口中将 `TerrainConstraint`（道路、平台、平整区域）及 `MountainChain`（山脉折线）绘制为贴合地形起伏的彩色路径线与半透明宽度带。
   - 工具栏切换到 **「路径点」** 工具后，可直接在 3D 地面上点击选中路径控制点并用移动轴拖动改道，按住 `Shift + 左键点击地面` 在路径末尾追加控制点，按 `Delete` 删除控制点，列表同时支持上下排序与新增路径。
3. **环境光照即时对比**：
   - 工具栏直接提供 **时间点（白天 / 黄昏 / 夜晚 + 00:00~24:00 精细滑块）**、**天气（少云 / 浓积云 / 阴天 / 无云）** 与 **画质（低 / 均衡 / 高）** 快捷切换。

### 7.2 角色与战斗手感调优工作流

1. **试玩中实时调参 + 一键写入正式草稿**：
   - 属性检查器设独立 **「战斗手感」** 面板，采用 `@basecn/accordion` 与 `@basecn/tabs` 清晰分区：
     - **移动与跳跃**：奔跑速度、转向响应速度、起跳初速度、重力加速度、松开空格截断起跳比例；
     - **翻滚与体力**：翻滚位移距离、持续时长、无敌帧时长、冷却时间、体力上限与恢复延迟；
     - **越肩镜头**：常规跟随距离/高度、瞄准越肩偏移、瞄准视野角度（FOV）、鼠标灵敏度、弹簧臂防穿墙半径；
     - **1~7 号武器动作**：通过武器页签切换单手剑、双手巨剑、双持匕首、徒手、长弓、重弩、法杖，直接调整每段轻重击伤害、判定球半径、向前突进距离、前摇/判定/后摇时长、后摇可取消窗口比例、特殊技（旋风斩/蓄力突刺/吟唱）耗时、装填时间及命中镜头震动强度；
     - **敌人属性与 AI**：骷髅血量、警戒半径、追击速度、脱战回归距离、攻击前摇与冷却间隔。
   - 按 `F5` 试玩时调整上述任意滑块，下一帧立即作用于当前角色与敌人，修改项标记为 `试玩临时值`；手感调顺后点击字段旁或面板顶部的 **「写入正式草稿」**，即可保留手感参数，同时在按 `F5` 停止试玩时将角色位置、血量和死掉的敌人干净复位。
2. **战斗帧与判定框调试条**：
   - 视口顶部快捷条直接提供：**`攻击/受击判定框 (F2)`**、**`物理碰撞框 (F7)`**、**`动作速度（1.0x / 0.5x 慢放 / 0.25x 慢放）`**、**`单帧推进`**、**`面前刷测试骷髅`** 与 **`满状态重置战斗 (F8)`**，无需记命令行或翻代码即可逐帧校准近战连段与远程弹道。

---

## 8. 资源面板与外部模型接入

1. **目录分类浏览**：底部「资源」面板左侧显示分类目录（`场景预制体`、`出生点与触发器`、`KayKit 中世纪建筑`、`KayKit 原型积木`、`角色与敌人模型`），右侧显示卡片网格与搜索框。
2. **拖拽到地面直接放置**：从「资源」面板按住任意预制体或 `.gltf / .glb` 模型卡片拖入上方 3D 场景视口时，实时从鼠标位置向地形与已有建筑发射射线，显示半透明贴地预览模型；松开鼠标即在落点创建实例并选中（若拖入的是尚未注册预制体的 `models/` 模型，自动生成或提示创建 `ExternalScene` 预制体引用）。

---

## 9. 分阶段实施路线与验收门禁

| 阶段                                                 | 主要改造内容                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 验收标准                                                                                                                                                |
| :--------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **阶段一：Monorepo 四包拆分与 `EngineHost` 解耦**    | 1. 切换至 `pnpm` + `pnpm-workspace.yaml`（清理 `package-lock.json`，建立 `packages/{shared,engine,ui,studio}` 与 `workspace:*` 依赖，修复 `basis` 解码器在 pnpm 非扁平 `node_modules` 下的解析路径）；<br>2. 接入 `basecn.dev` 注册表并通过 `pnpm dlx shadcn@latest` 安装核心 UI 组件；<br>3. 抽离 `EngineHost`，实现双相机隔离、画布容器挂载尺寸自适应、时间慢放倍率与退出试玩完整状态还原；<br>4. 新增 `studio.html` 独立入口并保持 `index.html` 按 `F3` 懒加载兼容。 | `pnpm check`、`pnpm test`、`pnpm build` 全部通过；`pnpm` 严格隔离下 `@free-world/engine` 无法引用 React；现有首屏零编辑器代码泄漏 Playwright 测试通过。 |
| **阶段二：增量热更新、外部模型与事务撤销**           | 1. `WorldPropsSystem` 改为按 ID 增量更新并实现 `ExternalScene` 任意 glTF 模型加载；<br>2. 开发插件新增 `/__authoring/assets` 模型扫描接口；<br>3. 接通 `TerrainRecipe` 300ms 防抖后台重生成与刷怪点实时预览；<br>4. `DocumentStore` 实现连续拖拽事务合并撤销、试玩临时值写入草稿与节点分组结构。                                                                                                                                                                        | 单测覆盖连续拖拽仅生成 1 条撤销记录、试玩写回草稿不丢失；修改地形种子或道路参数后 3D 地形与碰撞体在百毫秒级自动刷新。                                   |
| **阶段三：全中文 BaseCN 工作台、视口与层级树**       | 1. 使用 `Resizable + Menubar + ToggleGroup + ContextMenu + Command` 建成全中文停靠式工作台；<br>2. 完成 Unity/Cocos 标准 `Orbit / Pan / Fly` 相机、方向盒、参考网格、选中外框与框选多选；<br>3. 完成支持文件夹分组、显隐/锁定、复制、重命名与右键菜单的「层级」面板。                                                                                                                                                                                                   | 全界面无英文黑话残留；面板拖拽缩放与折叠持久化正常；视口环绕/平移/漫游/聚焦与切换试玩后编辑相机位置 100% 保持。                                         |
| **阶段四：地形路径 3D 手柄、战斗手感面板与资源拖拽** | 1. 落地 `NumberScrubber`、`EulerInput`、`Vec3Field`、`CatalogCombobox`；<br>2. 完成「地形与道路」面板及 3D 视口道路/平整区路径点可视化拖拽；<br>3. 完成「角色与战斗手感」专项面板与慢动作/判定框/刷怪调试条；<br>4. 完成底部「资源」面板拖拽 `KayKit` 模型射线贴地放置，并补齐 Studio E2E 验收用例。                                                                                                                                                                    | 所有单文件严格 `< 500` 行；Playwright 端到端验证地形改道热更新、试玩调手感写回草稿、模型拖拽贴地放置与保存重读全流程通过。                              |
