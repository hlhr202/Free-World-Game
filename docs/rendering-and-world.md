# 渲染管线、世界地形与运行时资产规格

本文档说明 `@free-world/engine` 中 WebGPU 渲染管线、大气与体积云、程序化地形、GPU 植被森林以及运行时美术资产的现行技术规格。

---

## 1. 单遍 MRT 混合渲染管线

主渲染入口位于 [render-pipeline.ts](../packages/engine/src/rendering/render-pipeline.ts) 与 [post-processing.ts](../packages/engine/src/rendering/post-processing.ts)，基于 Three.js `WebGPURenderer` 与 TSL `RenderPipeline` 组织帧渲染：

1. **主场景单遍多渲染目标（MRT）输出与异步管线预热**：一次不透明/裁切几何绘制同时写出线性 HDR 颜色、视图空间法线与金属粗糙度、屏幕运动速度（Velocity）及深度缓冲；首屏就绪与画质档位切换后由 `prewarmScenePipelinesAsync` 在主场景 MRT 上下文下异步预编译初始隐藏或零实例数的网格着色器，避免运行期首次进入涉水海岸或刷怪区域时触发同步管线编译卡顿。
2. **光影与大气合成**：
   - `high` 档启用半分辨率屏幕空间全局光照（SSGI，3 切片 × 12 步）与半分辨率金属反射器门控 SSR（[metallic-ssr-node.ts](../packages/engine/src/rendering/metallic-ssr-node.ts)，按视锥内可反射金属网格动态跳过或收缩为屏幕裁剪矩形）；`balanced` 档启用半分辨率 GTAO 环境光遮挡（2 切片 × 8 步）与粗糙度/金属度门控 SSR；两者均关闭无历史缓冲的逐帧切片旋转，仅在前景像素分支上对半分辨率 GI/AO 施加 5 点十字联合深度与法线双边降噪（天空背景像素早退、中心像素复用深度与法线），消除稀疏枝叶与阴影草叶的高频明暗闪烁；`low` 档仅使用顶点根部解析遮挡。
   - 体积云节点在地球曲率地平线下方早退、两阶段保守邻域前景深度遮挡跳过、空域三倍粗步进精确两步回退及远距高频侵蚀细节渐隐约束下完成光线步进，在平稳视角且光照未变动时将光线步进目标收缩为半宽 × 半高四分面积稀疏网格（4 帧棋盘相位无 SIMD 线程分叉，高速转向、切镜头、昼夜时间轴切换或天气过渡自动回退全密度并降低历史权重以实时响应色彩渐变）并经双缓冲零拷贝时域重投影重建全分辨率云层；光照按带符号太阳高度角、高空地平下俯角、当前曝光逆标定与三阶 Beer-Lambert 多重散射连续渐变，黄昏与日落呈现炽金云缘、焰橘朱红云腹与深紫靛暗核的火烧云层次，太阳落入地平线后迅速褪为蓝调冷靛云并由月光提供冷银轮廓；随后叠加 `@takram/three-atmosphere/webgpu` 的瑞利/米氏空气透视（按月亮地平线可见度动态启停月光散射通道），并经 `waterCompositeHook` 完成物理水体合成与合并深度/速度输出（视锥内无可见水块与外海裙边时直接跳过海浪与涟漪 Compute 并零拷贝透传上游纹理节点；水体光学与三级波浪见 [water/rendering-and-waves.md](./water/rendering-and-waves.md)）。
3. **时域重投影稳定、双金字塔 Bloom、夜间空气透视、动态天体镜头光晕与抗锯齿色调映射**：`balanced` / `high` 档经无视锥亚像素抖动的双缓冲颜色乒乓零拷贝时域速度重投影节点（[stabilized-traa-node.ts](../packages/engine/src/rendering/stabilized-traa-node.ts)，在感知压缩 YCoCg 空间执行邻域方差裁剪与深度遮挡剔除，并对背景天空与云层像素按无限远方向矢量重投影消除转视角拖影与边缘脉动）与 8 遍离屏加内联 4-tap 硬件双线性帐篷顶层融合的展开式 Jimenez 13-tap 降采样 / 9-tap 帐篷升采样双金字塔物理阈值 Bloom（[physical-bloom-node.ts](../packages/engine/src/rendering/physical-bloom-node.ts)，支持 `rg11b10ufloat-renderable` 时采用 32-bit `RG11B10UFloat` 缓冲减半显存带宽）后，于色调映射前内联叠加零额外 Render Pass 的夜间远景钴蓝空气透视与阳光/月光动态多彩镜头光晕（[celestial-lens-flare.ts](../packages/engine/src/rendering/celestial-lens-flare.ts)，按主场景深度 5 点圆盘可见度与体积云透射率实时遮挡，随相机转向驱动柔和星芒、朦胧彩虹晕与离轴柔边多镀膜色散光斑），最后执行动态曝光、冷暖分离与 S 曲线对比度调色、AgX 色调映射及屏幕空间 FXAA 边缘抗锯齿（`low` 档直接执行双金字塔 Bloom、天体镜头光晕、色调映射与 FXAA）。画质档位参数由 [quality.ts](../packages/engine/src/rendering/quality.ts) 统一解析。
4. **逐子流程 WebGPU 硬件时间戳监控与设备丢失保护**（[render-stage-profiler.ts](../packages/engine/src/rendering/render-stage-profiler.ts)、[render-pipeline.ts](../packages/engine/src/rendering/render-pipeline.ts)）：`WebGPURenderPipeline` 默认挂载继承自 `InspectorBase` 的 `RenderStageProfiler`；各渲染与 Compute 子系统通过 `tagRenderStageResource` / `registerRenderStageOwner` 声明所属阶段（覆盖大气散射 LUT、地形远影、云影图、水面 IFFT 频谱与 PDE 涟漪、草海/森林/野花 GPU 剔除、4 级联 PCSS 方向光阴影、动态天空 IBL、主场景 MRT、SSGI/GTAO、SSR、3D 体积云、物理水体合成、TRAA、Bloom 及最终色调映射输出），主循环通过 `measureCpuStage` 计量地形 LOD、玩法物理、世界系统更新与渲染编码四段 CPU 耗时。采样器每 15 帧对单帧开启硬件 `timestamp-query` 异步回读（其余 14 帧关闭 `trackTimestamp` 以避免 TBDR 瓦片通道时间戳屏障开销），聚合各阶段 EMA 平滑耗时、60 帧滚动峰值、Pass 次数与未归类 Pass 计数（`unclassifiedPassCount`，正常运行时恒为 `0`）。当系统发生外部 GPU 硬件重置或 WebGPU 设备断开（`onDeviceLost`）时，管线立即中止后续主循环渲染与时间戳查询提交，并挂载不遮挡工作台保存操作的恢复提示条（[runtime-sync.ts](../packages/engine/src/core/runtime-sync.ts)），保护内存中未保存的编辑草稿。

---

## 2. 大气、昼夜时间轴与 3D 体积云

- **昼夜、双天体月光与地平线太阳遮挡**（[atmosphere-system.ts](../packages/engine/src/rendering/atmosphere/atmosphere-system.ts)、[time-of-day.ts](../packages/engine/src/rendering/atmosphere/time-of-day.ts)）：
  - 按北半球 24 小时节律在深夜（`0.0` / `00:00`）、日出（`0.25` / `06:00`，太阳位于东方地平线上 `1.2°`）、正午（`0.5` / `12:00`，太阳位于南方 `56°`）与黄昏（`0.74` / `17:45` 及 `18:30` 西落日）等 10 个关键帧间循环平滑插值太阳与月亮高度角、方位角、色温、照度与月相，并向水体与场景同步双天体光照状态；主月亮圆盘（[moon-disk.ts](../packages/engine/src/rendering/atmosphere/moon-disk.ts)）以 `1.35°` 视半径渲染玄武岩月海、多尺度撞击坑浮雕、第谷辐射纹与临边明暗。
  - 全景饱和度随[昼夜关键帧](../packages/shared/src/data/environment.ts)插值。太阳高度角从 8.5° 升至 20° 时，背景天空按天顶仰角平滑压低红绿灰雾并加深纯蓝通道，使上午、正午与下午均呈清透湛蓝天色；背景天空阶段叠加高动态炽白太阳核心、多层过曝日冕（在 [post-processing.ts](../packages/engine/src/rendering/post-processing.ts) 中仅对高亮度太阳核心放开天空 Bloom 抑制，普通云层与天空不泛白）、夜间月晕与黄昏低空暖金天际散射（太阳落入地平线以下后抑制暗红残余并衔接蓝调夜空），零额外离屏 Pass，并在体积云合成前自然受云层与地形遮挡。
  - **夜间银河与星空系统**（[milky-way-sky.ts](../packages/engine/src/rendering/atmosphere/milky-way-sky.ts)）：首次进入黄昏/夜间时通过单次 WebGPU Compute Pass（`compute.night-sky-bake`）将 `2048 × 1024` 半精度 HDR 银河贴图（透亮钴蓝/电光青星团辉光、冰白高密星团核心、柔和暗尘细丝及四层密集微尘星粉）烘焙至 `StorageTexture`，之后零额外 Compute 开销；天球绕北天极按完整 `2π` 恒星日周期连续自转，跨 `23:59 → 00:00` 无跳变；背景天空阶段仅在太阳落至地平线以下时启用，叠加四层强亮度起伏闪烁的锐利针点星辰（银河主带内高密聚集）、大气消光、山脊钴青微暖暮色氛围光、月光局域洗白与偶发流星，并同步将夜间体积云环境光与半球氛围光收敛至冷月蓝调以衬托银河。
  - **太阳与月光体积光（丁达尔效应）**（[volumetric-god-rays.ts](../packages/engine/src/rendering/volumetric-god-rays.ts)）：在 Bloom 与调色之间接入按画质分档（`low / balanced / high` 分别采用 `0.28× / 0.35× / 0.42×` 离屏分辨率与 `12 / 18 / 24` 步）的双通道屏幕空间体积光（`render.volumetric-god-rays`），主通道以交错梯度噪声抖动沿朝向太阳或月亮屏幕投影方向采样主场景深度遮挡与体积云透射率，次通道经 9-tap 深度感知双边柔化去噪后，在全分辨率合成阶段结合真实三维视向与双瓣 Henyey-Greenstein 前向散射相函数、对比度塑形与线性深度空气柱权重叠加暖金日光或冷银蓝月光光柱；当活跃天体光位于视锥外侧超过阈值时完全跳过离屏 Pass，零额外开销。
  - **空气尘埃微粒系统**（[dust-vortex-system.ts](../packages/engine/src/rendering/atmosphere/dust-vortex-system.ts)）：单次实例化绘制 240 / 380 / 520 枚（按 `low` / `balanced` / `high` 分档）微粒，在顶点阶段由解析三维无散度卷曲噪声（3D Curl Noise）、布朗微扰与按质量分化的浮力/微弱重力驱动，并在片元阶段采样实时云影与地形远影叠加光束遮罩、Henyey-Greenstein 米氏前向散射、景深失焦柔边散景（能量守恒）、低频晶体微闪（Twinkling）与基于线性深度差的软粒子消隐，经 FXAA 后预乘 Alpha 离屏叠加（`render.dust-vortex`）。
  - 沿当前活跃主天体光（日间为太阳、夜间为月亮）方位角在 `2560 × 2560 m` 地形高度场上按 `4 m` 步长步进计算山体自阴影，驱动 `1.0°` 太阳/月光软边缘消光，并分帧烘焙动态天空 PMREM 环境贴图。
  - 主方向光使用 4 级联阴影（`CSMShadowNode`，`low` 档为 2 级；近景级联 0/1 每帧刷新，远景级联 2/3 世界空间纹素锁定分帧刷新；太阳落入地平线以下且月亮可见时无缝切换为月光主阴影投射，同时辅光转为来自银心方向的冷青星光轮廓补光，仅在日月均落入地平线以下时停跑全部阴影 Pass），叠加活跃主天体光正交投影域下的体积云透射阴影图（[cloud-shadow-compute.ts](../packages/engine/src/rendering/clouds/cloud-shadow-compute.ts)）。
- **体积云与程序化噪声纹理规格**（[cloud-textures.ts](../packages/engine/src/rendering/clouds/cloud-textures.ts)、[cloud-raymarch.ts](../packages/engine/src/rendering/clouds/cloud-raymarch.ts)、[cloud-noise-generator.ts](../packages/engine/src/workers/cloud-noise-generator.ts)、[cloud-noise.worker.ts](../packages/engine/src/workers/cloud-noise.worker.ts)）：
  - 启动时在独立 WebWorker 中按 `EnvironmentCatalog.cloudNoise` 确定性参数与周期折叠格点表直接生成原生 WebGPU `Data3DTexture` 与 `DataTexture`（硬件三线性 `RepeatWrapping` 过滤，通过 `Transferable` 零拷贝回传主线程，零静态云图网络下载）：
    - `128³` 主云形 3D 纹理：采用 C² 五次插值周期梯度 Perlin FBM 与三级分形倒置 Worley 球冠重映射合成积云主体及多频内部层次。
    - `64³` 边缘侵蚀 3D 纹理：采用多频三维分形倒置 Worley 与高频梯度湍流雕琢云缘丝缕细节。
    - `512²` 宏观天气分布图（云量覆盖率、云型过渡、云顶高度起伏）、`128²` 无散度流函数旋度场（气流卷曲扰动）、`128²` 双尺度环形高斯排序蓝噪声图（光线步进起始相位抖动）。
  - 在 Studio 工作台修改云形种子、连续与团簇混合、积云饱满度、云缘侵蚀精细度、天穹云团分布密度或涡旋气流强度时，按 `160 ms` 防抖在后台 Worker 重算并原地刷新 GPU 纹理数据、云影透射图与时域历史缓冲。

---

## 3. 7 阶段程序化地形与 CDLOD 材质

1. **WebWorker 地形与生态生成**（[terrain.worker.ts](../packages/engine/src/workers/terrain.worker.ts)、[terrain-noise.ts](../packages/engine/src/workers/terrain-noise.ts)、[terrain-erosion.ts](../packages/engine/src/workers/terrain-erosion.ts)、[terrain-ecosystem.ts](../packages/engine/src/workers/terrain-ecosystem.ts)）：
   - 按 `TerrainRecipe` 顺序执行基础地貌、域扭曲、山脊走向遮罩、多级山脊合成、32 步确定性热力/下切侵蚀（跳过深于 `seaLevelM - 4.0 m` 的外海海底网格点以控制耗时）、水文与海岸雕刻（[water/hydrology-and-terrain.md](./water/hydrology-and-terrain.md)）、三维逐节点道路与场地平整雕刻、地表语义分类（`Grass / Dirt / Rock / Damp` 及 `CoastalSand / RiverPebble / SiltMud` 权重与湿度、暴露度信号）。
   - `TerrainConstraint` 采用逐节点三维结构 `nodes: Array<{ xzM, elevationM, halfWidthM }>`（`>= 2` 节点按向心 Catmull-Rom $\alpha = 0.5$ 连续插值平面位置、高程与路面半宽），配合 `blendM`、`cutSlopeRatio`、`fillSlopeRatio`、`roundingM` 参数；`GameplayCarve` 先以滑动窗口低通滤波地形高程决定单调平滑的挖填边坡包络宽度，压制切坡区高频岩脊尖刺，并在受约束窄带内执行 3 轮保路肩热力圆角松弛。
   - 同时产出 `2560 × 2560 m`（`769 × 769`，基础步长 `3.333 m`，桌面端典型单次构建耗时 `<= 550 ms`）视觉地形图、`200 × 200 m`（`129 × 129`）核心玩法区高度场，以及全图树木与稀疏植被的确定性实例变换表，通过 `Transferable` 零拷贝移交主线程。
2. **无缝 CDLOD、近景双三次超细分与片元连续法线**（[cdlod-quadtree.ts](../packages/engine/src/rendering/terrain/cdlod-quadtree.ts)、[terrain-system.ts](../packages/engine/src/rendering/terrain/terrain-system.ts)、[terrain-hex-sampling.ts](../packages/engine/src/rendering/terrain/terrain-hex-sampling.ts)）：
   - 根级四叉树对齐 `3 × 3` 个 `256 × 256` 格整数块，使用共享 `32 × 32` 网格、16 套边界缝合索引缓冲与连续顶点过渡（Geomorphing）消除跨级裂缝，同时兼容透视与 WebGPU `[0, 1]` 深度正交俯视投影的屏幕像素误差度量；实例池默认预分配 `1024` 块并在高空全图俯视超出容量时按 2 倍幂次自动扩容，杜绝高空俯视丢块，包围球半径随地形域尺寸动态派生。
   - 在相机近场（`< 90 m`）将最大细分深度扩展至 `depth = 5`（顶点间距约 `0.833 m`，新增活跃块数 `<= 24`），顶点着色器对 `depth >= 4` 块启用 `4 × 4` Catmull-Rom 双三次曲面高度重构；近中景片元（`mesoVis > 0.01`）直接求取双三次解析几何法线，并在高挖方陡切坡带混入风化岩层与坡积碎石细节法线，消除陡坡三角面折棱与马赫带。
3. **随机六边形去平铺材质、双阵列并行流式加载与远景草毯**（[terrain-material.ts](../packages/engine/src/rendering/terrain/terrain-material.ts)、[ktx2-progressive-stream.ts](../packages/engine/src/core/ktx2-progressive-stream.ts)、[meadow-canopy-bake.ts](../packages/engine/src/rendering/terrain/meadow-canopy-bake.ts)）：
   - `assets/textures/terrain/` 下主地形阵列（`terrain_albedo_array.ktx2` / `terrain_normal_roughness_array.ktx2`，`2048² × 3`：`Grass`、`DirtPath`、`Rock`）与 CC0 1.0 真实扫描沉积阵列（`terrain_sediment_albedo_array.ktx2` / `terrain_sediment_normal_roughness_array.ktx2`，`1024² × 3`：`CoastalSand`、`RiverPebble`、`SiltMud`，授权与来源登记于 [sources.md](../assets/textures/terrain/sources.md)，由 [convert_terrain_ktx2.sh](../tools/asset-pipeline/convert_terrain_ktx2.sh) 打包）统一执行随机六边形方差保持混合与跨水线湿润着色（详见 [water/hydrology-and-terrain.md](./water/hydrology-and-terrain.md)）。
   - 首屏加载时并行流式读取主地形（`512²` 预览前缀约 `1 MB`）与沉积阵列（`256²` 预览前缀 `<= 350 KB`）低分辨率 Mip 前缀即放行进入场景，后台静默完成全分辨率热替换并回收预览显存。
   - 中远景按屏幕像素空间尺度平滑混入 `1.52x` 覆盖系数的草毯贴图，保持近景几何草海与远山草坡的色调与草浪法线一致。

---

## 4. GPU 草海、稀疏群落与 4-LOD 森林

- **实时草海**（[grass-compute.ts](../packages/engine/src/rendering/foliage/grass-compute.ts)、[meadow-tuft-geo.ts](../packages/engine/src/rendering/foliage/meadow-tuft-geo.ts)、[grass-material.ts](../packages/engine/src/rendering/foliage/grass-material.ts)）：
  - Compute Shader（Safari/WebKit 下自动回退至兼容实例化提交路径以规避驱动死锁）围绕相机环形网格实时采样地形高度、水面高程、坡度、湿度与道路排除遮罩，完成水下零植被剔除（[water/hydrology-and-terrain.md](./water/hydrology-and-terrain.md)）、视锥剔除与三档投影误差 LOD 分桶（近景 22 叶折脊草簇 `675 / 364 / 255` 顶点）。
  - 顶点阶段采用绕叶鞘连续 Rodrigues 旋转模型，同时响应连续风浪与最多 4 个角色接触球压草，结合双面次表面漫透射着色。
- **4-LOD 森林、稀疏植被与高茎草甸野花**（[forest-system.ts](../packages/engine/src/rendering/foliage/forest-system.ts)、[sparse-foliage.ts](../packages/engine/src/rendering/foliage/sparse-foliage.ts)、[wildflower-system.ts](../packages/engine/src/rendering/foliage/wildflower-system.ts)、[sparse-foliage-material.ts](../packages/engine/src/rendering/foliage/sparse-foliage-material.ts)）：
  - 树木家族（`assets/environment/trees/families/evergreen_broadleaf_v1/`）默认密度为 `90.0 / ha`（候选晶格间距 `10.54 m`，总驻留上限 `6144` 棵），包含 6 变体 × `Lod0/Lod1/Lod2` 网格与 `Lod3`（`8 × 8` 共 64 视角半球八面体 Impostor 图集），跨级切换采用 16 级抖动交叉淡入，并由自定义顶点属性 `_tree_wind` 驱动主干与枝叶双频摇曳。
  - [地形生态生成](../packages/engine/src/workers/terrain-ecosystem.ts)先布置乔木和岩石，再从树根和石脚向外长出蕨丛。每丛沿一段不规则的弧尝试放置 6～12 株，优先选择湿润背阴处，边缘混入阔叶地被。灌木与抽穗草按 30 米和 9 米两种尺度的噪声选取最多 3400 个群落中心，每个中心沿岸线或等高线展开 2～4 丛，每丛尝试放置 4～8 株。每株独立检查地形、[岸距](./water/hydrology-and-terrain.md)和玩法净空。
  - 岩石总数上限为 1024 块。浅水最多 128 块，树旁最多 190 块，海拔 5 米至林线以下、坡度至少 18° 的岩坡优先安排 560 块，剩余名额用于高山及其他裸岩地带。96 米林线只限制树木和稀疏植物。[岩石形状](../packages/engine/src/workers/rock-shapes.ts)包含六个扫描原型、岩板、斜脊石、高块石及三种水岸圆石。近中景网格和旋转盒碰撞体使用相同的中心与长宽高。
  - [浅水区](./water/hydrology-and-terrain.md)以一块较大的圆石为中心，沿岸线两侧尝试放置 2～5 块较小的伴石。圆石用三向投射的深灰岩纹，在顶点阶段采样草海共享的水位纹理。靠近水面的石材更暗、更光滑，苔斑仅分布在水面上方 1.5～47 厘米之间。
  - [岩石材质](../packages/engine/src/rendering/foliage/sparse-foliage-material.ts)共用一张青苔细节图，RG 为法线的水平和垂直分量，B 为明暗，A 为从扫描高度图提取的斑块。陆地岩石按表面朝向分配苔斑，朝上和朝向世界正 Z 的石面较多。投影接近平行于石面时，苔斑淡出。原石法线和粗糙度分别取自同一张图的 RGB 和 A 通道。
  - 草海持有地形采样纹理，野花在初次加载和地形重建时绑定同一组纹理。植被分布图的 RGBA 分别记录群落覆盖、草甸覆盖、树冠影响和玩法遮罩。群落覆盖按物种与株宽累积，控制林下土色、草高、草密度与野花生成概率。密丛下方的土色随湿度和地表纹理变化，避开水下、岩面与玩法遮罩区。
  - [林下植物烘焙工具](../tools/asset-pipeline/bake_understory.py)从[扫描素材](../assets/environment/vegetation/source-candidates/external/polyhaven/)裁取叶片和穗头，用固定种子生成四类植物各六种株形。运行 `python3 tools/asset-pipeline/bake_understory.py` 需要 Pillow 和 `toktx`。输出按内容指纹分目录保存，`source-registration.json` 记录出处与许可；重新烘焙后同步[植被目录](../packages/shared/src/data/vegetation.ts)和[生产资源清单](../vite-plugins/assets-debug-plugin.ts)。
  - 稀疏植物在 96 米内按投影半径选择近中景网格并剔除小植株。每种株形按连续 `4 × 4` 个 64 米网格中的最大株数预留实例矩阵，网格只保存落点索引，剔除后计算可见实例的变换。枝叶用 `_ground_wind` 中的相对高度与植株相位计算弯曲。蕨类内圈叶片直立，外围沿抛物线向外拱垂，叶尖偏黄绿。调试快照的 `sparse.foliageInstanceCount` 为全图稀疏植物数，`visiblePlantCount` 为剔除后提交的稀疏植物数，`wildflowerCandidateCount` 为野花候选数，均不含苔石。
  - 草甸野花家族（`meadow_flower_accent_v1`，由仓库自有离线脚本 [bake_generated_meadow_flowers.py](../tools/asset-pipeline/bake_generated_meadow_flowers.py) 确定性程序化生成）提供 6 个 `0.48 ~ 0.72 m` 原生高茎三维变体（`Near <= 420` 面、`Mid <= 140` 面、`512²` UASTC+Zstd 器官图集，UV `v < 0.55` 茎叶与 `v >= 0.55` 花冠分离）；由 `VegetationProfile.wildflowers`（默认 `density = 0.5`、`colonyFloor = 0.025`）控制聚落留白节奏，近景全高模等比缩放（`0.85 ~ 1.18x`），采用 `0.42` 近景 Alpha 裁切阈值与随茎高 $h^2$ 弯曲的悬臂梁柔性风摆。
- **植被高光抗闪烁、亚像素法线收敛与 Mip 稳定性**（[foliage-specular-aa.ts](../packages/engine/src/rendering/foliage/foliage-specular-aa.ts)）：
  - 乔木、Impostor、草海、稀疏植被与野花统一采用基于屏幕空间法线导数方差（`dFdx`/`dFdy`）的 Toksvig/Kaplanyan 粗糙度滤波，随法线方差与视距自动展宽 PBR 粗糙度与自定义高光/逆光边缘瓣；草叶、树叶卡片与野花随 UV 屏幕导数足迹增大平滑向宏观冠层法线收敛并抬升根部遮挡下限，配合导数稳定化 Alpha 覆盖率、各向异性 KTX2 过滤与屏幕空间 IGN 跨级淡入，消除风场摆动及阴影状态下的亚像素法线翻转噪点。

---

## 5. 运行时美术资产格式约定

统一由 [asset-registry.ts](../packages/engine/src/core/asset-registry.ts) 加载并缓存：

- **`.glb / .gltf` 模型**：不启用私有网格压缩扩展（离线仅做顶点缓存重排），由 `GLTFLoader` 直接解析。
- **`.ktx2` 压缩纹理**：统一使用 `UASTC + Zstd` 超压缩且宽高为 4 的整数倍，由 WebGPU `KTX2Loader` 转码为硬件原生压缩格式；法线粗糙度贴图遵循线性空间 `RGB = OpenGL Y+ 切线空间法线，A = 线性粗糙度`。
