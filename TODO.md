# TODO 与后续演进清单

本文档汇总项目中已预留强类型契约但尚未实现的能力模块（均配有 `src/schemas/todo-contracts.test.ts` 单测守护），以及后续公网分发与玩法扩展任务。

---

## 一、已预留代码契约的核心待办 (`src/**/*.todo.ts`)

### 1. 物理水体渲染与流体交互平台 (`TODO(water-platform)`)

- **契约文件**：[src/rendering/water/water-contract.todo.ts](./src/rendering/water/water-contract.todo.ts)
- **设计参考**：[docs/design/natural-language-map-intent-terrain-water-platform.md](./docs/design/natural-language-map-intent-terrain-water-platform.md)
- **目标方案**：
  - 插入渲染槽位：`after-clouds-before-transparents`（体积云合成之后、透明物体之前）。
  - 基于场景深度缓冲的 TSL **Beer-Lambert 水下折射吸收与散射**。
  - 溪流/河道采用 **Valve 双相位 FlowMap** 驱动法线与岸边泡沫。
  - 湖泊/海面采用 **`rgba16float` WebGPU Compute Stockham 频谱 IFFT** 实时波浪合成。
  - 实现 `WaterSurfaceQuery` 接口供角色浮力、涉水音效与水花粒子采样。

### 2. 自然语言地图意图编译器 (`TODO(nl-map-compiler)`)

- **契约文件**：[src/schemas/map-intent.todo.ts](./src/schemas/map-intent.todo.ts)
- **设计参考**：[docs/design/natural-language-map-intent-terrain-water-platform.md](./docs/design/natural-language-map-intent-terrain-water-platform.md)
- **目标方案**：
  - 将自然语言描述与地标/路径约束（`MapIntentSchema`：生态群落、地标点、道路/河床折线、起伏尺度）异步编译为确定性的 `TerrainRecipe` 操作算子链，并在 Studio 编辑器（`F3`）中提供一键预览与回退。

### 3. 多区块无缝流式加载、浮动原点与全局水文网络 (`TODO(multi-region-hydrology)`)

- **契约文件**：[src/schemas/multi-region.todo.ts](./src/schemas/multi-region.todo.ts)
- **目标方案**：
  - 从当前单区块（`1600 × 1600 m` `showcase_main`）扩展至多 `RegionBounds` 动态流式加载与卸载。
  - 引入 `FloatingOriginContext` 消除超大世界坐标下的 GPU 单精度浮点抖动。
  - 建立跨区块连续的河网高程单调下降约束与流域拓扑。

### 4. 独立 MCP Stdio 调试与创作桥接进程 (`TODO(mcp-stdio-adapter)`)

- **契约文件**：[src/editor/mcp-stdio.todo.ts](./src/editor/mcp-stdio.todo.ts)
- **目标方案**：
  - 基于 `MCP_HTTP_ROUTE_MAP` 封装轻量级 Node/TS Stdio CLI，将开发服务器的 `/__debug/health`、`/__debug/snapshot`、`/__debug/command`、`/__debug/screenshot` 与 `/__authoring/save` 暴露为标准 MCP 工具供外部 AI Agent 直接调用。

---

## 二、Web 首屏体积与流式分发优化

1. **地表 KTX2 纹理数组渐进式 Mip 流式加载**
   - 当前 `assets/textures/terrain/terrain_albedo_array.ktx2`（`15.2 MB`）与 `terrain_normal_roughness_array.ktx2`（`15.6 MB`）占首屏传输体积约 `50%`。
   - 可利用 `assets/textures/terrain/` 中保留的开发期高分 `.jpg` 与 `tools/asset-pipeline/convert_terrain_ktx2.sh` 拆分出 `512²` 首屏快速启动包（`< 2 MB`），进入场景后后台流式替换 `2K/4K` 高精层。
2. **体积云 `128³` 主噪声图集 Worker 程序化生成**
   - 参考 `tools/asset-pipeline/generate_cloud_noise.rs` 在 WebWorker 或 WebGPU Compute 中直接生成 Perlin-Worley `128³` 与 `64³` 3D 纹理，可进一步削减 `~8.9 MB` 首屏贴图下载。
3. **生产构建代码分包 (`manualChunks / codeSplitting`)**
   - 在 `vite.config.ts` 中将 `three`、`@dimforge/rapier3d-compat` 与业务代码拆分为独立长期缓存 Chunk。

---

## 三、玩法、角色与音效扩展

1. **多兵种敌人与多波次遭遇战**
   - `models/KayKit_Adventurers_2.0_FREE/`、`models/KayKit_Skeletons_1.1_FREE/` 与 `models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/` 已完整保留法师、游侠、盗贼、盾卫及中世纪建筑源模型，可直接扩展远程骷髅射手、精英守卫与多据点遭遇。
2. **空间化音效与环境声场**
   - 基于 `src/audio/audio-bus.ts` 接入脚步材质音（草地/泥路/岩石）、风吹林叶环境音、武器挥砍/命中与弓弩装填音效。
