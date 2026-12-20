# Three.js (WebGPU + TSL) + TypeScript + Vite+ 迁移与 3A 重构方案

> **状态**：架构与迁移方案已确认（Confirmed Draft · 待启动 M1 实施）  
> **更新日期**：2026-12-20  
> **目标目录**：`./web/`（与现有 Rust/Bevy/Moon 工作区完全物理隔离，零侵入共享 `../assets` 与 `../models`）  
> **核心原则**：保留并升级全部已落地画质、核心算法与可玩动作能力；借迁移契机彻底清理多 LLM 叠加产生的历史技术债；全面拥抱 **WebGPU (`WebGPURenderer` + TSL + Compute Shaders)** 冲击 3A 级开放世界光影表现；未闭环能力保留为结构化 TypeScript `TODO` 接口契约。

---

## 1. 现状全量审计结论

当前仓库包含 **34 个 Cargo crate（约 41.2 万行非测试 Rust 源码 + 数万行内联契约测试）**、**25 份 WGSL 着色器** 以及约 **451 MB 磁盘资产（其中核心活跃运行时资产约 55 MB）**。审计表明：项目的**底层图形算法与预烘焙美术资产质量很高**，但被包裹在极端膨胀的多 LLM 仪式化架构中。

### 1.1 必须在迁移中重构砍掉的历史包袱

1. **极端代码膨胀与巨型单文件（God-Files）**
   - `crates/editor/game-editor` 高达 **109,967 LOC**（单文件 `inspector.rs` **17,247 LOC**、`commands.rs` **7,451 LOC**、`authoring_executor.rs` **6,617 LOC**）。
   - `crates/runtime/game-world` 高达 **75,960 LOC**（单文件 `rendering/clouds.rs` **12,416 LOC**、`level/content_pipeline.rs` **12,165 LOC**、`level/forest_runtime.rs` **6,697 LOC**、未挂载的 `water_capability.rs` **4,429 LOC**）。
2. **过度设计的修订/收据/LKG 官僚管线（45,000+ LOC 纯内耗）**
   - 为加载 1 行 `assets/levels/default.level.ron`（18 个静态实例 + 1 套地形配方），维护了 `Disk -> Draft -> Candidate -> Accepted -> Session Override -> Effective -> Derived -> Render` 八级单向状态机、一次性 SHA-256 晋升收据链、`game-schema-cutover-verifier`（7,233 LOC + 6.5 MB JSON 清单）、Unix Domain Socket `game-worker` + Python 子进程桥接，以及着色器原子缓冲回读证明（`WATER_EXECUTION_WITNESS`）。
   - `Current / LKG` 双份镜像策略在 `assets/environment/vegetation/world-bakes/` 下产出了 **22,434 个 `.vegpage` 碎文件（200+ MB）**，直接导致 Phase 8 卡死在主机 60 GiB 可用磁盘门禁。
3. **Bevy 0.19 引擎限制导致的绕路实现（在 Three.js WebGPU + TSL 中自然消失）**
   - 开启高画质 SSR 时被迫在运行时将全局不透明管线从 Forward 切换至 Deferred（含 2 帧延迟防崩溃状态机），且默认 `Balanced` 档位被迫关闭 SSR；
   - 云层地面阴影借用 `DirectionalLightTexture` 时被塞入 clustered decal 列表，被迫用 `Rgba8Unorm (alpha = 0)` + 灯光非均匀 `Transform.scale` 绕过红色贴花染色；
   - 草叶双面透射着色被迫拷贝 250 行 Bevy 内部集群/探针 WGSL（`assets/shaders/meadow_lighting.wgsl`），并对动态植被顶点做 `1/2048 m` 世界网格量化以规避 Prepass/Forward 深度抖动；
   - 缺乏轻量自定义实例缓冲，被迫把树木 7 个风场与过渡参数塞进 32-bit `MeshTag` 位域。

### 1.2 审计发现的现存玩法与画面缺陷（迁移时同步修复）

| 类别               | 现存问题定位                                                                                                                                                  | 迁移修复方案                                                                                                              |
| :----------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------ |
| **输入冲突**       | `KeyR` 在 `player/mod.rs` 触发全局场景重置，同时在 `combat/ranged.rs` 触发弓/弩装填，按 `R` 换弹会直接重置关卡                                                | 解耦键位：`R` 专用于远程装填；场景重置改绑 `F8` / 长按 `Backspace`（及 UI/菜单入口）                                      |
| **物理穿透**       | 所有场景 `.prefab.ron` 默认 `PrefabCollision::Disabled`；箭矢与法球仅检测敌人 `Hurtbox` 球体，直接穿山穿墙；角色无法站在场景石块/平台上；相机无防穿墙         | Rapier3D 统一空间权威：场景物体默认启用碰撞体，投射物使用连续射线/球体扫描（ShapeCast/Raycast），新增相机弹簧臂防穿墙碰撞 |
| **位移越界**       | `ComboThrust` 与 `Knockback` 在物理移动结算后直接改写 `Transform`，可单帧推入障碍物                                                                           | 所有位移冲量统一汇总至 `KinematicCharacterController` 步进求解                                                            |
| **闲置美术资产**   | 默认敌人仍是绿色 `Sphere(0.5)`，遗迹全是基础几何柱/盒；而 `models/` 下已有完整 `KayKit_Skeletons_1.1_FREE` 与中世纪遗迹包未接线                               | 接入 `KayKit_Skeletons` 骨骼动画敌人与遗迹模型，同时保留基础几何体 Prefab 兼容                                            |
| **缺失正式 HUD**   | 无玩家血条、体力条、武器栏、弹药装填指示与蓄力条（仅靠左上角开发调试文本），且顶部目标文字 `left: 50%` 未居中偏移                                             | 构建现代轻量化玩家 HUD（生命/体力/1-7 武器槽/弹药/蓄力条/敌人血条/居中横幅），`F2/F4/F7` 保留开发调试层                   |
| **远景地形摩尔纹** | `unified_terrain_fragment.wgsl` 采用 2 相位正余弦波去相关，在远景谷地仍可见周期性等高线条带；且顶点着色器写死 `mix(fine, parent, 0.0)` 未启用连续 Geomorphing | TSL 升级为 **Stochastic Hex-Tiling（随机六边形方差保持去平铺）**，并开启真正的 CDLOD 边界连续顶点 Geomorphing             |

### 1.3 可零转换直接复用的高价值资产与算法清单

仓库内所有活跃运行时模型与压缩纹理均符合标准 Khronos 规范，**Three.js `WebGPURenderer` 可原生直读**：

- **全部 `.glb` 均无私有压缩扩展（`extensionsUsed: None`）**：离线仅用 `meshopt` 做了顶点缓存重排，`GLTFLoader` 无需任何 WASM 解码器即可加载；自定义顶点属性 `_TREE_WIND` (`vec4`) 与 `_GROUND_WIND` (`vec4`) 可直接在 TSL 中通过 `attribute('_tree_wind', 'vec4')` 读取。
- **全部 `.ktx2` 均为 `UASTC + Zstd` 超压缩格式（尺寸均为 4 的倍数）**：`KTX2Loader` 在 WebGPU 下直接转码至硬件原生 `BC7 / ASTC 4×4 / ETC2`。法线粗糙度贴图统一遵循 **`Linear 色彩空间：RGB = OpenGL Y+ 切线空间法线，A = 线性粗糙度（Perceptual Roughness）`**。

| 资产类别             | 仓库路径                                                                                                                                                            | 规格与大小                                                                                                        | Three.js WebGPU 复用方式                                                                     |
| :------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- |
| **地形纹理数组**     | `assets/textures/terrain/terrain_albedo_array.ktx2`<br>`assets/textures/terrain/terrain_normal_roughness_array.ktx2`                                                | `2048×2048 × 3 层` (`Grass`, `DirtPath`, `Rock`), 12 mips, 共 `31 MB`                                             | `KTX2Loader` 直出 `CompressedArrayTexture`，TSL `.depth(layer)` 采样                         |
| **体积云噪声图集**   | `assets/textures/clouds/` (`weather_base_512`, `shape_noise_atlas_128`, `detail_noise_atlas_64`, `curl_noise_128`, `blue_noise_128`)                                | 8-bit PNG，共 `~10.5 MB`                                                                                          | 加载后将 `128³` 与 `64³` 切片一次性解包为原生 WebGPU `Data3DTexture`，省去每步双切片手动插值 |
| **生物树木家族**     | `assets/environment/trees/families/evergreen_broadleaf_v1/b388bf77.../`                                                                                             | 6 变体 × (`lod0/1/2` + `impostor.glb`) + 树皮/树叶 KTX2 + 12 张 `1024²` `8×8` 八面体 Impostor KTX2，共 `~18.6 MB` | `GLTFLoader` + `KTX2Loader` → GPU Instancing / Indirect Draw                                 |
| **稀疏灌木与苔石**   | `assets/environment/vegetation/families/` (`woodland_low_shrub`, `forest_fern`, `meadow_seed_grass`, `meadow_flower`, `rock_moss_set_01`)                           | 每家族 6 近景 + 6 中景 `.glb` + KTX2 图集，共 `~11.5 MB`                                                          | `GLTFLoader` + `KTX2Loader` → GPU 实例化渲染                                                 |
| **角色、武器与动作** | `models/KayKit_Adventurers_2.0_FREE/`<br>`models/KayKit_Character_Animations_1.1/`<br>`models/KayKit_Skeletons_1.1_FREE/` 等                                        | 标准 `.glb` / `.gltf` 骨骼角色、7 套武器模型、近战/远程/移动动画包与遗迹套件                                      | `GLTFLoader` + `SkeletonUtils` 骨骼克隆与按骨骼名动画重定向                                  |
| **字体与语义参数**   | `assets/fonts/NotoSansCJKsc-Regular.otf` + `assets/tuning/catalog.ron` + `assets/environment/profiles.ron` + `assets/gameplay/profiles.ron` + `assets/levels/*.ron` | 调参文本共 `~150 KB`                                                                                              | `.ron` 数值参数一次性精确转录为强类型 TypeScript / JSON 配置模块                             |

> **明确丢弃的冗余产物**：`assets/environment/vegetation/world-bakes/` 下的 22,434 个 `.vegpage` 文件、LKG 重复备份目录，以及 `assets/environment/schema-*` 校验清单（共 220+ MB）不进入新项目打包链路。

---

## 2. 目标工程工具链与技术栈选型

### 2.1 目录放置与零拷贝资产策略

- 新项目置于仓库根目录下的 **`./web/`**。
- 经核对 `moon.yml`，现有 5 个 Moon 任务仅监听 `Cargo.toml`、`Cargo.lock`、`crates`、`assets`、`models`、`tools`，新建 `./web/` 不会破坏任何既有 Rust 构建与校验门禁。
- **开发态（`vp dev`）**：通过 Vite 文件系统白名单与路径映射直接读取 `../assets` 和 `../models`，磁盘零重复拷贝。
- **生产态（`vp build`）**：仅按精确资产清单复制活跃的 ~55 MB `.ktx2` / `.glb` / `.png` / 字体至 `web/dist/`。

### 2.2 Vite+ (`vite-plus` / `vp`) 单文件统一构建配置

采用 VoidZero **Vite+**（统一整合 Vite / Rolldown、Vitest、Oxlint、Oxfmt、`tsrs` 原生高速类型检查与任务编排），全项目仅维护一份类型安全的 `web/vite.config.ts`：

```typescript
import { defineConfig } from 'vite-plus';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    fs: {
      allow: ['..'],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  build: {
    target: 'esnext',
    sourcemap: true,
  },
  test: {
    include: ['src/**/*.test.ts'],
  },
  lint: {
    ignorePatterns: ['dist/**'],
  },
  fmt: {
    semi: true,
    singleQuote: true,
  },
  staged: {
    '*': 'vp check --fix',
  },
});
```

常用开发指令收敛为：

- `vp dev`：启动原生 ESM + TSL 热更新开发服（挂载本地场景保存与 Live Debug 中间件）；
- `vp check`：单次并发完成格式化（Oxfmt）、代码检查（Oxlint）与类型检查（`tsrs`）；
- `vp test`：运行 Vitest 纯算法回归测试与 WebGPU 浏览器测试；
- `vp build`：Rolldown 生产构建。

### 2.3 核心依赖选型矩阵

| 领域                   | 选型                                                     | 选型理由                                                                                                                                      |
| :--------------------- | :------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| **3D 引擎与着色器**    | `three` (`>= 0.185`, `three/webgpu` + `three/tsl`)       | 原生 WebGPU 渲染器 + 自动 WebGL2 兜底；TSL 节点图统一管理材质 AST、Compute Shader、Storage Buffer 与 MRT 后处理 `RenderPipeline`              |
| **物理大气与空气透视** | `@takram/three-atmosphere` (`/webgpu`) + 自研 TSL 云节点 | 原生 WebGPU/TSL 实现的 Bruneton 预计算大气散射 LUT、太阳/月亮双光源光谱、远山真实空气透视与体积光束                                           |
| **3D 物理引擎**        | `@dimforge/rapier3d-compat` (或 SIMD WASM)               | Rust 编译的高性能 WASM 物理引擎，原生提供高度场（Heightfield）、`KinematicCharacterController`（斜坡/台阶/地面吸附）与高速射线/球体扫描       |
| **ECS 数据内核**       | `koota`                                                  | Poimandres 现代 TypeScript ECS，兼顾 SoA 高频数值遍历、AoS Three.js/Rapier 引用挂载与一等公民实体关系查询                                     |
| **响应式文档与校验**   | `zustand` + `immer` + `zod`                              | 用 ~300 行泛型 `DocumentStore<T>` 取代旧版 4.5 万行 Revision/Receipt/LKG 状态机，天然具备 Schema 校验、结构共享 Undo/Redo 与 Session Override |
| **按需编辑器 UI**      | `react` + `react-dom` (React TS, 仅 `F3` 懒加载)         | 游戏纯享模式保持零 UI 框架开销；开启编辑器时与 `koota/react`、`zustand` 原生联动，并由 Zod Schema 自动映射生成 6-Tab Inspector 控件           |

---

## 3. 3A 级 WebGPU + TSL 渲染与 GPU-Driven 世界设计

### 3.1 单遍 MRT `RenderPipeline` 帧拓扑

摒弃传统多遍重绘的 `EffectComposer`，基于 Three.js WebGPU `RenderPipeline` 构建单遍多渲染目标（MRT）延迟/前向混合后处理图：

```mermaid
flowchart LR
  subgraph AsyncCompute["1. 异步 Worker & WebGPU Compute"]
    TW["Terrain Web Worker\n7 阶段配方 + 生态分布种子"]
    FC["Foliage Compute Shader\n环形散点 + 视锥/遮挡剔除 + LOD 分桶"]
    CL["Cloud LUT & Shadow Compute\n64x32 大气透射 + 太阳正交云影图"]
  end

  subgraph MRTPass["2. 主场景单遍 MRT Pass"]
    SP["pass(scene, camera)\nTerrain + Meadow Grass + Forest + Actors"]
    MRT["MRT 输出:\n• HDR Linear Color\n• View Normal\n• Metalness / Roughness\n• Motion Velocity\n• Depth"]
    SP --> MRT
  end

  subgraph LightingPost["3. 3A 光影与大气合成 (TSL Display Nodes)"]
    GI["SSGINode (High) / GTAONode (Balanced)\n单次间接漫反射溢色 + 多重弹射 AO"]
    SSR["SSRNode\n屏幕空间粗糙度反射"]
    VC["Volumetric Cloud Node\nData3DTexture 1/8 稀疏步进 + 时域重投影"]
    AP["Aerial Perspective Node\n真实瑞利/米氏空气透视与体积光束"]
  end

  subgraph FinalOut["4. 时域抗锯齿与电影级调色"]
    TRAA["TRAANode\n时域重投影抗锯齿"]
    BLM["BloomNode\n物理阈值泛光"]
    AGX["EV100 动态曝光 + AgXToneMapping\n+ 色温/饱和度分级"]
    TRAA --> BLM --> AGX
  end

  AsyncCompute --> SP
  MRT --> GI & SSR & VC --> AP --> TRAA
```

### 3.2 大气、天体、动态 IBL 与阴影系统

1. **昼夜时间轴与地平线遮挡**：完整迁移 `catalog.ron` 的 `night (0.0) / day (0.25, 53.3° 仰角, 80,000 lux) / golden_hour (0.72, 18° 仰角)` 关键帧 `SmoothStep` 插值；保留沿太阳方位角在 `1600×1600 m` 高度场上以 `4 m` 步长步进的 **地形地平线太阳遮挡**（`1.0°` 太阳软边缘平滑衰减直射光），以及逆深度无穷远程序化陨石坑月球圆盘（`PrimaryMoonDisk`）。
2. **动态天光探针（Dynamic Sky PMREM）**：分帧将当前大气天空 + 云层覆盖衰减（`CloudLightingSummary` 4Hz 宏观透射率 `T = exp(-coverage * density * 2)`）烘焙为 WebGPU PMREM 环境贴图，提供全场景物理一致的天光漫反射与镜面 IBL。
3. **三级阴影协同**：
   - **近中远景**：`CSMShadowNode`（4 级联阴影，支持级联间平滑淡入与 Vogel Disk PCSS 软阴影过滤，动态 `64 m` 桶量化最大阴影距离防抖动）；
   - **宏观地表**：TSL `compute()` 分帧（Balanced 4 帧 `512²` / High 2 帧 `1024²`）在 `16,384 m` 太阳正交投影域积分云层宏观消光，输出 `R8Unorm` 透射图直接注入全局主方向光节点；
   - **微观接缝**：屏幕空间接触阴影（Screen-Space Contact Shadows），补齐草根、碎石和角色脚底的紧贴阴影。
4. **屏幕空间全局光照（SSGI / GTAO）**：
   - `High` 档启用 `SSGINode`，实时计算阳光照射草地/岩石后的单次间接漫反射色彩溢散（Color Bleeding）与环境遮挡，彻底解决旧版谷底与树荫内部发灰发平的问题；
   - `Balanced` 档启用 `GTAONode` 提供高质量环境光遮挡；`Low` 档仅保留顶点解析根部 AO。

### 3.3 原生 `Data3DTexture` 体积云管线

- **纹理升级**：初始化时通过一次轻量 WebGPU Compute（或 TypedArray 重排）将 `shape_noise_atlas_128_rgba8.png`（`16×8` 切片）与 `detail_noise_atlas_64_rgba8.png`（`8×8` 切片）解包为原生 `Data3DTexture` (`128³` 与 `64³`，硬件 Repeat 三线性过滤)，直接省去旧版每次步进的双 Z 切片 UV 计算与二次采样。
- **步进与重投影**：保留球壳求交（`fair` 配置 `1350 m ~ 4300 m`）、天气贴图自适应 `8x/2x` 空步跳过与命中回退细步、Halton(2,3) 16 帧抖动 + 蓝噪偏移、`1/8` 旋转稀疏晶格采样、双瓣 Henyey-Greenstein（`g = -0.2 / 0.85`）+ Powder 银边散射、多天气（`clear / fair / overcast / best`）平滑过渡，以及基于 `previous_clip_from_world` + 风速向量的 `3×3` 邻域深度兼容 AABB 时域重投影合成。

### 3.4 地形 Worker、CDLOD Geomorphing 与 Stochastic Hex-Tiling 材质

1. **Web Worker 7 阶段确定性地形配方**：
   - 在 `terrain.worker.ts` 中纯 TypeScript 实现 `showcase/cdlod` 全部 7 个算子：`BaseLandform`（4 倍频 OpenSimplex + 盆地边缘）→ `DomainWarp` → `DirectionalMountainMask`（6 条多段线山脊平滑并集）→ `MaskedRidges`（Massif/Secondary/Crag）→ `DeterministicErosion`（32 次热力+下切侵蚀）→ `GameplayCarve`（道路 `showcase_entry_road` 与场地平整）→ `SurfaceClassification`（产出 `Grass / Dirt / Rock / Damp` 语义权重与湿度/暴露度信号）。
   - 同时输出 `1600×1600 m` (`513×513`) 视觉高度/法线/语义图与 `200×200 m` (`129×129`) 玩法核心高度场，通过 `Transferable` `ArrayBuffer` 零拷贝移交主线程（耗时 `< 80 ms`）。
2. **无裂缝 CDLOD + 连续顶点 Geomorphing**：
   - 保留 `32×32` 网格与 `CdlodEdgeMask` 16 套预构建边界缝合索引缓冲（2:1 粗细邻接边自动坍缩奇数顶点消除 T-junction），并在 TSL `positionNode` 中真正开启节点边界附近的父子级高度连续平滑插值（Geomorphing）。
3. **根除远景摩尔纹的 Stochastic Hex-Tiling TSL 材质**：
   - 使用随机六边形网格三点采样 + 方差保持直方图混合（Stochastic Hex-Tiling）采样 `terrain_albedo_array.ktx2` 与 `terrain_normal_roughness_array.ktx2`；
   - 保留 `normal^8` 锐利三平面权重及平缓坡度单次采样快路径（`weights.y > 0.99` 跳过侧面采样）；
   - 按屏幕像素米数（`fwidth(worldPos)`）平滑过渡至 `1024×1024` 宏观地表贴图与预烘焙的 **`1.52x` 远景草毯贴图（`meadow_canopy`：俯视覆盖率 + 掠射角剪影抬升 + 草浪主倾向法线偏转）**，配合 `Damp` 湿润层 Clearcoat 衰减。

### 3.5 100% GPU-Driven 草海与八面体 Impostor 森林（零 `.vegpage` 文件）

1. **GPU Compute 实时草地散点与剔除**：
   - 彻底废除磁盘上的 22,434 个 `.vegpage` 文件。每帧由 WebGPU Compute Shader 在以相机为中心的环形网格上直接读取地形高度、法线、语义权重、生态包络（坡度 `0~55°`、湿度 `0.12~0.92`）及道路/战斗区排除遮罩，用确定性空间 Hash 生成 64-byte `GrassInstance` 记录；
   - 在同一 Compute Pass 内完成 **视锥剔除 + 距离密度衰减 + 投影误差 LOD 分桶（近景 `675/364/255` 顶点三档索引、中景 8 叶、远景 5 叶）**，写入 Storage Buffer 直接驱动 GPU Instanced 绘制。
2. **保留高仿真 22 叶折脊草簇与叶鞘连续弯曲**：
   - 完整移植 `meadow_tuft.rs` 的 6 种草簇变体（3 个基部生长点展开 22 片叶，内侧新叶直立、外层老叶外翻带枯尖、每第 5 片成熟宽叶具备 3 列浅 V 形折脊截面）；
   - TSL `positionNode` 移植 `flex_leaf` **绕叶鞘（Collar）连续 Rodrigues 旋转受力模型**：同时响应跨区连续风波与最多 4 个角色接触球（`contacts`），确保强风叠加角色踩踏下叶长保持率 `> 96%`，无任何肘状折角或瞬间反折；
   - TSL 材质节点实现无贴图 `fwidth` 抗锯齿纵向平行叶脉，以及双面薄介质 BRDF（向光面电介质反射 + 背光面阳光次表面漫透射 + 双面共享天光 IBL）。
3. **4 档 LOD 森林与 64 视角八面体 Impostor**：
   - 在 `terrain.worker.ts` 中根据同一确定性生态种子一次性生成全图树木（`evergreen_broadleaf_v1` 6 变体，最多 `6,144` 棵）与稀疏灌木/蕨类/花草/苔石的紧凑 `Float32Array` 变换表（仅数百 KB，供 GPU 渲染与 CPU Rapier 近场树干碰撞体共享同一权威坐标）；
   - GPU Compute 按 `0.5 px` 投影误差与滞回阈值将可见树实例分桶至 `Lod0`（≤20k 面）、`Lod1`（≤6k 面）、`Lod2`（≤1.5k 面）与 `Lod3`（**`8×8` 64 视角 Z-up 半球八面体 Impostor**），在 TSL 中复现早期 Alpha Discard（跳过空白图集像素法线开销）、树干+枝叶双频风场摇曳，以及 16 级屏幕+世界网格互补抖动过渡（Dither Crossfade）。

### 3.6 画质分档矩阵（Low / Balanced / High）

| 渲染特性                          | Low                            | Balanced (默认基准)                                           | High (3A 满血档)                                                       |
| :-------------------------------- | :----------------------------- | :------------------------------------------------------------ | :--------------------------------------------------------------------- |
| **阴影 (`CSMShadowNode` + 云影)** | 2 Cascades, 无动态云影         | 4 Cascades PCSS + `512²` 云影 (4 帧更新) + 接触阴影           | 4 Cascades 高精 PCSS + `1024²` 云影 (2 帧更新) + 接触阴影              |
| **间接光与反射**                  | 天光颜色近似, 无 SSR           | 动态 `128²` PMREM IBL + **`GTAONode`** + 粗糙度限制 `SSRNode` | 动态 `256²` PMREM IBL + **`SSGINode` (间接光溢色)** + 全精度 `SSRNode` |
| **体积云**                        | 低步数宏云层                   | 1/8 稀疏晶格 + `Data3DTexture` + 时域重投影                   | 更高步进上限 + 精细 `64³` 边缘侵蚀 + 体积光束                          |
| **地形与草木密度**                | 单层主导采样, `0.55x` 植被密度 | 多层反照率 + 主导法线, `1.0x` 密度, `1.52x` 远景草毯          | 全 3 层 Hex-Tiling 法线混合, `1.25x` 密度, 延长近景折脊草簇半径        |
| **抗锯齿与后处理**                | FXAA + AgX                     | **`TRAANode`** + Bloom + AgX                                  | **`TRAANode`** + 高品质 Bloom + 色散/暗角可选 + AgX                    |

---

## 4. 物理、动作玩法、UI 与轻量编辑器重构设计

### 4.1 泛型响应式文档 Store（替代 4.5 万行 Revision/Receipt 管线）

所有可调配置域（`Level`、`Prefab`、`TerrainRecipe`、`TerrainMaterial`、`Environment`、`Vegetation`、`Gameplay`）统一收敛至一个基于 **Zod + Immer + Zustand** 的泛型 `DocumentStore<T>`（约 250~300 行 TS）：

- **`savedSource`**：与磁盘 JSON 对齐的已保存基线；
- **`draftSource`**：编辑器开启时的可编辑草稿，基于 Immer Patches 提供跨领域一致的 `Undo / Redo` 栈（`Cmd/Ctrl+Z`、`Cmd/Ctrl+Shift+Z`）；
- **`sessionOverride`**：运行期/Play 模式下的非持久化临时覆盖补丁；
- **`effectiveState`**：纯派生选择器 `merge(draftSource ?? savedSource, sessionOverride)`，单向驱动渲染、物理与玩法系统。

### 4.2 Rapier3D 物理与空间查询统一化

- **静态世界**：`ColliderDesc.heightfield` 承载地形碰撞；场景 Prefab（石柱、断墙、遗迹、岩石）默认生成 Cuboid / Cylinder / ConvexHull 碰撞体；玩家周围 `20 m` 进入 / `28 m` 退出范围内动态复用最多 `64` 个树干圆柱碰撞池。
- **角色运动**：玩家与敌人均使用胶囊体（`radius: 0.35 m, cylindricalHeight: 1.1 m, totalHeight: 1.8 m`）配合 Rapier `KinematicCharacterController`（`maxSlopeClimbAngle = 50°`、自动台阶跨越、斜坡防滑与地面吸附），同时保留可变高度跳跃（`jumpSpeed = 8.5 m/s`，`gravity = -20.0 m/s²`，上升期松开空格乘以 `jumpCutMultiplier = 0.45`）的精确街机动作手感。
- **射线与扫描**：
  - 轨道相机 ↔ 越肩瞄准相机引入 **防穿墙弹簧臂球体扫描（Camera Spring-Arm Sweep）**；
  - 弓/弩越肩瞄准从屏幕中心做最长 `25 m` Rapier Raycast（同时检测敌人 `Hurtbox` 与场景/地形碰撞），再从武器挂点转向收敛点发射；
  - 箭矢与法球每帧做连续线段/球体扫描，命中地形、岩石、墙壁或树干时真实阻挡销毁（可附着命中特效/插箭表现）。

### 4.3 正交双层角色状态机与 7 武器流派完整迁移

将旧版扁平 12 枚举 + 多个标记同步系统 + `usize::MAX` 动画帧冻结轮询，重构为清晰的两层正交状态机：

1. **下层运动状态机（`LocomotionFSM`）**：`Grounded (Idle | Move)`、`Airborne`、`Dodging`（`Shift`，`20` 体力，`1.2s` 冷却，`0.25s` 位移 `3.5m` 附带 `0.25s` 无敌帧并打断当前近战后摇）、`Dashing`、`HitStagger`（`0.3s` 硬直 + 击退 + `0.15s` 受击红闪 + 镜头震动冲量）、`Dead`。
2. **上层多态武器控制器（`WeaponController` 策略接口，数字键 `1`–`7` 实时切换）**：
   - **`1` 单手剑 (`OneHandMelee`)**：`sword_1handed.gltf`（右手），3 段轻击连段（斜斩 → 劈砍 → 横斩，突进 `[0.6, 0.9, 1.4] m`），支持 `0.35s` 输入缓冲与 `50%` 后摇取消窗口，空中触发 **Jump Chop**（冲击帧锁定至落地）。
   - **`2` 双手巨剑 (`TwoHandMelee`)**：`sword_2handed.gltf`（右手），3 段重连段（突进 `[1.0, 1.4, 2.2] m`）；**按住右键特殊技 `SpinChannel`**：可移动持续旋风斩，每 `0.3s` 触发 `2.2m` 半径 AoE 伤害。
   - **`3` 双持匕首 (`DualMelee`)**：双持 `dagger.gltf`（左右手），`1.35x` 高攻速 2 段连段；**按住右键蓄力 / 松开突刺 `ChargeDash`**：原地蓄力收刀，松开向朝向高速突进 `3.5m`（`1.4m` 半径贯穿伤害）并衔接 `0.3s` 收招定格。
   - **`4` 徒手格斗 (`Unarmed`)**：拳击 → 踢击 2 段高速连段。
   - **`5` 弓箭 (`Bow`)**：`bow_withString.gltf`（左手）+ 动态握持姿态旋转；未瞄准左键 **腰射自动锁定** `15m` 内最近存活敌人（自动转向 `0.45s`）；按住右键平滑切入 **越肩瞄准（OTS Camera + 准星）**，左键双射线收敛射击；`8` 发箭袋，`R` 键 `1.2s` 装填。
   - **`6` 双手弩 (`TwoHandRanged`)**：`crossbow_2handed.gltf`（右手，优先配对 `arrow_crossbow.gltf`），独立持枪/射击/装填动画与握持欧拉角，共享越肩瞄准与腰射机制。
   - **`7` 魔法杖 (`Magic`)**：`staff.gltf`（右手），`14m` 自动索敌；**左键瞬发轻法球**（无前摇，`15` 伤，`26 m/s`）；**按住右键蓄力 `0.6s` 释放重型发光法球**（`35` 伤，`22 m/s`，提前松开自动取消）。
3. **骨骼动画与敌人遭遇**：
   - 封装干净的 `KayKitRigLoader`：加载 `Knight.glb` 后按骨骼名自动绑定 `Rig_Medium_General / MovementBasic / MovementAdvanced / CombatMelee / CombatRanged` 动画剪辑，通过 Three.js `AnimationMixer` 的 `time`、`timeScale`、`crossFadeTo` 和 `clampWhenFinished` 原生控制前摇裁剪与定格帧；
   - 敌人状态机保留 `Idle -> Alert (0.4s) -> Chase -> Attack -> Hit -> Dead` 与脱战回归（Leash），默认视觉可升级为 `KayKit_Skeletons_1.1_FREE` 骨骼角色；完整保留区域触发器（`EncounterTrigger`）→ 中央信标变色（`ObjectiveBeacon`）→ 击败目标通关与一键重置闭环。

### 4.4 玩家 HUD、轻量 Studio Editor (`F3`/`F5`) 与 Live Debug

- **玩家 HUD**：左上或底部简洁现代的 HP/Stamina 双槽、1–7 武器快捷栏高亮、远程弹药与装填进度、法术/突刺蓄力条、瞄准准星、敌人头顶血条、严格水平居中的目标提示与结算横幅；保留 `F2` 战斗判定球/轨迹线、`F4` 帧率/GPU Pass 耗时面板、`F7` Rapier 物理碰撞网格开关。
- **游戏内编辑器（`F3` 懒加载覆盖层，`F5` 切换 `Edit <-> Play`）**：
  - 维持经典的 **顶部菜单栏 + 左侧文档层级树（`Ctrl+1`，对地形/草地/森林仅展示有界聚合节点）+ 右侧 6-Tab Inspector（`Ctrl+2`：`Object / Material / World / LookDev / Session / Diagnostics`）+ 底部日志/诊断台（`Ctrl+3`）+ 中央 3D 视口**；
  - 右侧表单由各领域的 **Zod Schema 自动渲染生成**（取代手写 1.7 万行 UI 分支），醒目区分 `Source Draft` 与 `Session Override`；
  - 中央视口集成 Three.js `TransformControls`（`W/E/R` 平移/旋转/缩放、`X` 世界/局部坐标切换、步长吸附）、点击拾取、Prefab/局部光源放置、退出 Play 模式自动恢复编辑态快照；
  - Vite+ 开发插件内置 `/__authoring/save`（原子 `tmp + rename` 落盘 JSON）与 `/__debug/*`（实时帧快照、性能探针、Canvas PNG 截图导出），代码量浓缩至约 **2,500 行**。

---

## 5. 迁移后项目目录结构（`./web/`）

```text
web/
├── package.json                     # vite-plus, @vitejs/plugin-react, react, react-dom, three, @takram/three-atmosphere, @dimforge/rapier3d-compat, koota, zustand, immer, zod
├── tsconfig.json
├── vite.config.ts                   # Vite+ 单文件配置 + ../assets & ../models 零拷贝映射 + Dev 保存/调试插件
├── index.html
└── src/
    ├── main.ts                      # WebGPU 启动检测、主循环、画质档位与快捷键装配
    ├── core/
    │   ├── world.ts                 # Koota ECS World 与核心 Traits 定义
    │   ├── document-store.ts        # 泛型 Saved / Draft / SessionOverride / Undo-Redo Store
    │   ├── asset-registry.ts        # KTX2Loader (WebGPU) + GLTFLoader + Data3DTexture 统一缓存加载器
    │   └── input.ts                 # 键鼠输入映射与 PointerLock 管理（已修复 R 键冲突）
    ├── schemas/                     # Zod Schemas (Level, Prefab, TerrainRecipe, Environment, Vegetation, Gameplay, TodoContracts)
    ├── data/                        # 从现有 assets/**/*.ron 转录的强类型默认数据配置
    ├── workers/
    │   └── terrain.worker.ts        # 7 阶段程序化地形生成 + 树木/稀疏植被确定性生态分布计算
    ├── rendering/
    │   ├── render-pipeline.ts       # WebGPURenderer + MRT RenderPipeline 组装 (SSGI/GTAO/SSR/Cloud/TRAA/Bloom/AgX)
    │   ├── quality.ts               # Low / Balanced / High 多轴画质解析器
    │   ├── atmosphere/              # Bruneton 大气与空气透视、TimeOfDay、地平线遮挡、月盘、动态 PMREM IBL
    │   ├── clouds/                  # 3D 噪声纹理构建、体积云 TSL 步进与时域重投影、太阳正交云影 Compute
    │   ├── terrain/                 # CDLOD 四叉树选级、16 缝合索引池、Geomorphing + Hex-Tiling KTX2 数组 + 1.52x 草毯 TSL
    │   ├── foliage/                 # WebGPU Compute 草地散点/剔除、675v 叶鞘弯曲草簇 TSL、4-LOD 树 + 64 视角八面体 Impostor TSL
    │   └── water/                   # [TODO] WaterSystem & Transmissive / Stockham FFT Compute 预留接口
    ├── physics/
    │   └── physics-world.ts         # Rapier3D 高度场、近场树干碰撞池、场景碰撞体、角色控制器与射线/球体扫描
    ├── gameplay/
    │   ├── player/                  # LocomotionFSM、可变跳跃、方向闪避、Knight 骨骼动画重定向与武器挂点
    │   ├── weapons/                 # WeaponController 接口与 1-7 号武器多态实现 (连段/旋风斩/蓄力突刺/弓/弩/法杖)
    │   ├── camera/                  # Orbit <-> OTS 越肩平滑混合 + 防穿墙弹簧臂 + 受击震动冲量
    │   ├── enemies/                 # 敌人 AI 状态机 (Alert/Chase/Attack/Leash) 与 KayKit 骷髅视觉绑定
    │   └── encounter/               # 触发区域、目标信标状态机与关卡重置协调器
    ├── ui/
    │   ├── hud.ts                   # 玩家生命/体力/武器槽/装填/蓄力/准星/目标提示 HUD
    │   └── debug-gizmos.ts          # F2 战斗判定/弹道线、F4 性能面板、F7 物理网格线框
    ├── audio/
    │   └── audio-bus.ts             # [TODO] WebAudio / Three.js PositionalAudio 空间音效接口桩
    └── editor/                      # 按 F3 动态 import() 加载
        ├── editor-shell.tsx         # 顶栏 + 左层级树 + 右 6-Tab Schema Inspector + 底诊断台
        ├── viewport-controls.ts     # Editor 自由相机、拾取放置与 TransformControls (W/E/R/X)
        └── live-debug-bridge.ts     # 开发态快照、性能探针与截图导出桥接
```

预计总代码规模：**约 12,000 ~ 16,000 行高内聚 TypeScript**（每个单文件严格控制在 `< 500 LOC`，测试独立为同目录 `*.test.ts`），相比原 41.2 万行 Rust 缩减约 **96%**。

---

## 6. 保留为结构化 `TODO` 的未完能力边界

以下原仓库中尚未闭环、仅处于离线原型或设计草案阶段的能力，在 `./web/src/` 中**仅建立清晰的类型接口、配置槽位与 `TODO` 注释**，不在首期搬运半成品逻辑：

1. **`TODO(water-platform)` 物理水体渲染与交互查询（对应原 `water_capability.rs` / Phase 3B & Phase 5）**
   - 原实现未挂载进运行时，Phase 2.5 原生验收为 `Human Reject`，且 `water_fft_prototype.wgsl` 为 `rgba8unorm` 非复数假桩。
   - **预留契约**：定义 `WaterSurfaceQuery`（给定世界 XZ 与时间返回水位、法线、流速、水深）与 `WaterRenderPassSlot`（位于不透明云层合成之后、普通透明物体之前），后续用 TSL 背景深度 Beer-Lambert 折射吸收 + Valve 双相位河流 FlowMap + `rgba16float` Stockham 频谱 IFFT Compute 海洋一步到位实现。
2. **`TODO(multi-region-hydrology)` 多 Region 大世界驻留流送、全局水文拓扑与浮动原点（对应原 `game-region` / `game-hydrology` / Phase 4）**
   - 原实现仅用于离线 Worker 审查构建（`map-genesis.ron` 仅为 `25m×25m` 夹具），无运行时多区流送。
   - **预留契约**：世界坐标抽象保留 `RegionId` 命名空间，首期默认以单 Region（`1600×1600 m`）运行，不搬运 6,800 行 `i128` 多边形裁剪离线代码。
3. **`TODO(nl-map-compiler)` 自然语言 `MapIntent` 编译器与叙事/路径求解器（对应原 Phase 6A / 6B 草案）**
   - **预留契约**：在 `src/schemas/map-intent.todo.ts` 中保留 `MapIntent` 结构草案与 `compileMapIntentToRecipe()` 异步扩展入口。
4. **`TODO(combat-wave-and-audio)` 玩法扩展与空间音频**
   - 第 8 预留武器槽 `OneHandRanged`（单手弩 `crossbow_1handed.gltf` / 魔杖 `wand.gltf`）；
   - 弓箭进入瞄准时的 `Ranged_Bow_Draw` 拉弓过渡态（旧版已加载进图但从未触发）；
   - 多敌人波次计数通关机制（替代旧版任意击杀 1 只即判定通关）；
   - WebAudio 3D 空间音效（脚步、挥砍、命中、弓弦、风声环境音，旧版为 0%）。
5. **`TODO(mcp-stdio-adapter)` 外部 MCP Stdio 命令行桥接器**
   - 首期内置 Vite+ 开发服 `/__debug/*` 与 `/__authoring/*` HTTP/WS 接口供脚本与 Playwright 调用；独立 MCP Stdio 包装进程保留为可选 TODO 工具脚本。

---

## 7. 分阶段落地里程碑与验收标准

迁移按 **6 个可独立运行、逐级叠加验证的里程碑（M1–M6）** 推进：

| 里程碑                                    | 交付内容                                                                                                                                                                                                                                                               | 验收门禁                                                                                                                              |
| :---------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------ |
| **M1 · Vite+ 脚手架与 WebGPU 底座**       | 初始化 `./web/`，配置 `vite-plus` 单文件管线、`../assets` 与 `../models` 零拷贝映射、`WebGPURenderer` + MRT `RenderPipeline`、`KTX2Loader/GLTFLoader`、Koota ECS 与泛型 `DocumentStore`                                                                                | `vp check`、`vp test`、`vp build` 全绿；浏览器成功以 WebGPU 后端渲染基础 PBR 测试场景并正确解码 UASTC `.ktx2`                         |
| **M2 · 3A 地形、大气天空与动态光影**      | 落地 `terrain.worker.ts` 7 阶段配方、CDLOD Geomorphing + 16 缝合索引池、Stochastic Hex-Tiling KTX2 数组材质、Bruneton 大气与空气透视、昼夜时间轴、地平线太阳遮挡、月盘、动态 PMREM IBL、4 级 `CSMShadowNode` + 接触阴影                                                | `1600×1600 m` 山谷无裂缝、移动跨 LOD 无跳变、远景谷地无摩尔条纹；切换日间/黄金时刻/夜间光影与空气透视物理一致                         |
| **M3 · 3D 体积云、云影与 GPU 草木海**     | 落地 `Data3DTexture` 体积云 + Compute 太阳云影；落地 WebGPU Compute 草地散点与剔除、675v 22 叶折脊叶鞘弯曲草簇、`1.52x` 远景草毯、`evergreen_broadleaf_v1` 4-LOD + 64 视角八面体 Impostor 森林与稀疏灌木；接入 `SSGI / GTAO / SSR / TRAA / Bloom / AgX` 及三档画质切换 | 零 `.vegpage` 依赖下实现近景单叶连续弯曲压草与逆光透射、远景草毯无缝衔接、林下具备真实间接光遮挡与云影流动；QHD `Balanced` 档稳定流畅 |
| **M4 · Rapier3D 物理、7 武器战斗与 HUD**  | 落地地形/近场树干/场景建筑碰撞、角色控制器、防穿墙 Orbit↔OTS 瞄准相机、`Knight.glb` 骨骼重定向、1–7 全部武器技能与投射物真实碰撞、敌人 AI（接入 KayKit 骷髅模型）、触发器+信标通关重置闭环（修复 `R` 键冲突）、正式玩家 HUD + `F2/F4/F7` Gizmo                         | 全部 7 种武器普攻/特殊技/瞄准/装填/闪避打断手感对齐原版；箭矢与法球可被地形和岩石阻挡；完成完整遭遇战 -> 胜利/阵亡 -> 重置循环        |
| **M5 · 轻量 Studio Editor 与 Live Debug** | 按 `F3` 动态加载编辑器外壳、文档层级树、Zod 自动生成 6-Tab Inspector（Source Draft / Session Override）、`TransformControls` (`W/E/R/X`)、拾取放置、Undo/Redo、`F5` Edit↔Play 无污染切换、JSON 保存与 `/__debug/*` 快照/截图端点                                       | 修改光照/云/地形材质/玩法参数实时生效且支持撤销重做与落盘；Play 退出后精确还原编辑前世界状态                                          |
| **M6 · 性能压测校准与 `TODO` 封板**       | 校准 Low / Balanced / High 帧时间与显存占用，补齐核心纯逻辑单元测试与 WebGPU 画面回归快照，整理 Water / Multi-Region / NL-MapCompiler / Audio 等 `TODO` 接口契约                                                                                                       | 全量 `vp check` + `vp test` + `vp build` 通过，生产构建包体积与显存预算达标                                                           |

---

## 8. 已确认架构与产品决策（Locked Decisions）

以下关键选型与边界已确认锁定，作为后续 M1–M6 实施基准：

1. **子目录命名**：确认使用 `./web/`（与既有 Rust/Moon 工程物理隔离，通过 Vite+ 零拷贝共享 `../assets` 与 `../models`）。
2. **编辑器技术栈与自动化范围**：确认使用 **React + TypeScript**（配合 `@vitejs/plugin-react`、`koota/react`、`zustand` 与 Zod Schema 自动生成 6-Tab Studio Inspector，按 `F3` 动态 `import()` 懒加载以保持纯游戏态零开销）+ **Vite+ Dev HTTP/WS 实时快照/探针/截图与原子落盘接口**（外部独立 MCP Stdio 包装脚本保留为可选 `TODO`）。
3. **敌人与遗迹模型升级**：确认直接接入仓库 `models/` 中现成的 **`KayKit_Skeletons_1.1_FREE`** 骨骼动画骷髅兵与 **`KayKit_Prototype_Bits` / `KayKit_Medieval_Hexagon_Pack`** 中世纪遗迹模型（替代旧版绿色占位球体敌人与纯色几何柱，同时保留基础几何体 Prefab 兼容）。
4. **大气与体积云路线**：确认采用 **`@takram/three-atmosphere/webgpu`**（Bruneton 预计算大气散射 + 真实空气透视 + 体积光束）+ **自研 TSL `Data3DTexture` 体积云与 Compute 太阳正交云影**（100% 复用现有云噪声资产与天气配置）。
