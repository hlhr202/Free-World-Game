# Studio 编辑器、状态存储与实时调试接口

本文档说明 `@free-world/shared`、`@free-world/engine` 与 `@free-world/studio` 之间的状态同步架构、Studio 工作台核心模块，以及供开发保存和 Coding Agent 运行时验证使用的 HTTP 端点协议。

---

## 1. 工程分包与依赖隔离

- `@free-world/shared`：仅依赖 `zod`、`immer`、`zustand`。维护 7 大配置域（`level`、`prefabs`、`terrainRecipe`、`terrainMaterial`、`environment`、`vegetation`、`gameplay`）的 Zod Schema、默认数据、[field-meta](../packages/shared/src/field-meta/index.ts) 中文界面元数据及 `DocumentStore`。
- `@free-world/engine`：纯 WebGPU 引擎与玩法内核，不依赖 `react` 或任何 UI 组件库；通过 [engine-host.ts](../packages/engine/src/host/engine-host.ts) 暴露画布挂载、双相机切换、时间倍率与试玩复位能力。
- `@free-world/ui`：基于 `@base-ui/react`、Tailwind CSS v4 与 BaseCN 构建的基础控件及引擎专用复合输入框（标签拖拽数值框 `NumberScrubber`、欧拉角输入 `EulerInput`、三维向量框 `Vec3Field`、关联搜索框 `CatalogCombobox`）。
- `@free-world/studio`：全中文停靠式编辑器工作台（[editor-shell.tsx](../packages/studio/src/editor-shell.tsx)），既可从 [studio.html](../studio.html) 直接进入，也可在 [index.html](../index.html) 游戏运行中按 `F3` 动态 `import()` 挂载。
- **生产构建代码分包**（[vite.config.ts](../vite.config.ts)）：基于 Rolldown `codeSplitting.groups` 将第三方与业务代码拆分为独立内容哈希长效缓存分包（`three` 渲染内核、`rapier` 异步按需加载物理包、`shared-vendor` 状态与校验库、`studio-vendor` React/UI 组件库、`bootstrap` 引擎业务包、`editor-shell` 编辑器业务包及独立地形/云噪声 Worker 包），保证 [index.html](../index.html) 首屏零 React 与编辑器依赖预加载。

---

## 2. `DocumentStore` 状态分层与事务撤销

状态仓库位于 [document-store.ts](../packages/shared/src/store/document-store.ts)，统一管理全部 7 个配置域：

- **`savedSource`**：与已保存配置对齐的基线数据。
- **`draftSource`**：编辑模式下修改的未保存草稿，基于 Immer 维护多步撤销/重做栈；连续拖拽 3D 变换手柄、滑块或 `NumberScrubber` 时，通过 `beginTransaction(label)` 与 `commitTransaction()` 将中间帧合并为单条撤销记录。
- **`sessionOverride`**：试玩模式（`F5`）下实时调整角色/武器/环境参数产生的试玩临时值；可通过 `promoteSessionToDraft(domain, path?)` 一键写入正式草稿。
- **`effectiveState`**：由草稿（或已保存基线）叠加试玩临时值派生的当前生效配置，交由引擎侧 [runtime-sync.ts](../packages/engine/src/core/runtime-sync.ts) 单一入口做增量同步（按节点 ID 增量更新场景物体与碰撞体，对 `terrainRecipe` 修改执行 `300 ms` 防抖后台 Worker 重烘焙并热替换高度场与植被）。

---

## 3. `EngineHost` 与 Studio 工作台模块

1. **`EngineHost` 控制边界**（[engine-host.ts](../packages/engine/src/host/engine-host.ts)）：
   - `mountCanvasTo(container)`：将 WebGPU 画布停靠至工作台中央视口容器，通过 `ResizeObserver` 自适应视口实际像素尺寸，并在编辑模式下自动隐藏游戏内玩家血条与武器 HUD。
   - **双相机隔离**：独立维护 `editorCamera`（保留自由漫游/环绕视角与透视/正交状态）与 `gameCamera`（由 `CameraRig` 驱动），切换试玩与编辑互不覆盖。
   - **完整试玩复位与慢放**：退出试玩时完整还原 `DocumentStore` 快照、玩家坐标/血量/耐力/弹药、飞行投射物、骷髅初始站位与遭遇战阶段；支持 `setTimeScale(0 | 0.25 | 0.5 | 1.0)` 与 `stepSingleFrame()` 逐帧校验攻击判定。
2. **工作台四大区域**（`packages/studio/src/`）：
   - `workbench/`：顶部菜单栏、主工具栏、`Ctrl/Cmd+K` 全局命令搜索与可拖拽缩放的四向停靠面板布局。
   - `hierarchy/`：支持文件夹分组、多选、显示/隐藏、防误选锁定、重命名、复制与右键菜单的场景层级树。
   - `viewport/`：对齐 Unity / Cocos Creator 的环绕/平移/飞行漫游控制器（快捷键见 [keymap.md](./keymap.md)）、变换坐标轴、右上角方向盒、自适应地面网格、选中包围盒线框，以及直接在 3D 视口拖拽修改道路/平整区、山脉走势与海洋海岸/内陆湖河的双速路径手柄（[spline-handles.ts](../packages/studio/src/viewport/spline-handles.ts)、[spline-mutations.ts](../packages/studio/src/viewport/spline-mutations.ts)）。其中道路与场地约束节点支持平面位置球、垂直高程拖拽手柄、左右半宽侧翼手柄、`Alt + 点击线段` 插入中点以及拖拽期 3D 可变宽路面网格带即时预览；水系与海岸线手柄详见 [water/gameplay-and-studio.md](./water/gameplay-and-studio.md)。
   - `inspector/`、`assets/` 与 `bottom-dock/`：按领域组织的中文属性检查器，包含节点变换、三维路径节点检查器（[spline-inspector.tsx](../packages/studio/src/inspector/spline-inspector.tsx)，支持逐节点坐标/高程/半宽与单点/全线「贴合当前地形高程」、挖填边坡比与圆角宽度）、地形水文湖河、天空与体积云面板（[terrain-sky-panel.tsx](../packages/studio/src/inspector/terrain-sky-panel.tsx)，含 24 小时时间轴、体积云噪声与当前关键帧的「月光照度 / 月相盈亏 / 月亮高度角」实时调节）、角色涉水与战斗手感，以及工具栏「涉水渡口热力图」开关；底部停靠区提供资源面板（浏览预制体及 `models/` 下外部 glTF/GLB 模型并拖入 3D 视口射线贴地放置）、日志控制台与实时「性能监控」面板（[profiler-panel.tsx](../packages/studio/src/bottom-dock/profiler-panel.tsx)，展示逐阶段 GPU 硬件时间戳 / CPU 编码延迟排行、未归类 Pass 告警与峰值重置，采集架构见 [rendering-and-world.md](./rendering-and-world.md)）。

---

## 4. 开发期创作保存与实时调试 HTTP 接口

由 Vite 插件 [assets-debug-plugin.ts](../vite-plugins/assets-debug-plugin.ts)、[authoring-endpoints.ts](../vite-plugins/authoring-endpoints.ts) 与 [debug-endpoints.ts](../vite-plugins/debug-endpoints.ts) 在开发/预览服务器挂载，客户端桥接位于 [dev-debug-controller.ts](../packages/engine/src/host/dev-debug-controller.ts)：

### 4.1 创作与资产扫描接口（`/__authoring/*`）

- `GET /__authoring/assets`：递归扫描 `models/` 目录，返回可在资源面板浏览和拖入场景的 `.glb / .gltf` 模型分类清单。
- `GET /__authoring/manifest`：一次读取 `packages/shared/src/data/authored/` 下全部已保存域的 JSON 快照映射表。
- `GET /__authoring/load/<domain>`：读取单个配置域已保存的 `authored/<domain>.json`（尚未保存过对应域时返回 `404`，前端采用内置默认配置）。
- `POST /__authoring/save`：请求体 `{ "domain": "<domain>", "data": { ... } }`，采用临时文件写入加原子 `rename` 保存至 `packages/shared/src/data/authored/<domain>.json`（合法 `domain` 为 `level`、`environment`、`vegetation`、`gameplay`、`terrain_recipe`、`terrain_material`、`prefabs`）。

### 4.2 Agent 运行时真实验证接口（`/__debug/*`）

Coding Agent 在修改渲染、物理、战斗或编辑器交互后，可通过以下接口读取运行态指标、下发控制指令并抓取真实 WebGPU 画面：

- `GET /__debug/health`：查看调试服务运行模式、最新快照时间戳与待执行命令队列长度。
- `GET /__debug/snapshot?waitMs=2000`：读取引擎实时上报的 `SceneRuntimeSnapshot`（含画质档位、地形分块与缝合指标、太阳高度角与地平线可见度、体积云覆盖率、草海/森林/稀疏植被实例统计、水体与涉水诊断字段 `water`（[water/rendering-and-waves.md](./water/rendering-and-waves.md)）、逐阶段 CPU/GPU 渲染延迟快照 `renderProfile` 与设备断开诊断 `deviceLost`（[rendering-and-world.md](./rendering-and-world.md)）、玩家与敌人战斗状态及帧耗时）。
- `POST /__debug/command`：向浏览器运行实例下发调试指令并可选等待执行结果（`?waitMs=3000`），如切换时间/天气/画质、传送角色（`teleportPlayer`）、开关涉水热力图（`setWadingHeatmap`）、重置渲染阶段延迟峰值（`resetRenderProfilePeaks`）、开关 Studio 编辑模式、重置遭遇战及触发截图采样。
- `GET /__debug/screenshot`：获取最近一次由 WebGPU 画布采集上传的真实 PNG 画面字节流，供视觉与渲染回归核验。
