# 渲染管线、世界地形与运行时资产规格

本文档说明 `@free-world/engine` 中 WebGPU 渲染管线、大气与体积云、程序化地形、GPU 植被森林以及运行时美术资产的现行技术规格。

---

## 1. 单遍 MRT 混合渲染管线

主渲染入口位于 [render-pipeline.ts](../packages/engine/src/rendering/render-pipeline.ts) 与 [post-processing.ts](../packages/engine/src/rendering/post-processing.ts)，基于 Three.js `WebGPURenderer` 与 TSL `RenderPipeline` 组织帧渲染：

1. **主场景单遍多渲染目标（MRT）输出**：一次不透明/裁切几何绘制同时写出线性 HDR 颜色、视图空间法线与金属粗糙度、屏幕运动速度（Velocity）及深度缓冲。
2. **光影与大气合成**：
   - `high` 档启用半分辨率屏幕空间全局光照（SSGI，3 切片 × 12 步）与半分辨率屏幕空间反射（SSR）；`balanced` 档启用半分辨率 GTAO 环境光遮挡（2 切片 × 8 步）与粗糙度/金属度门控 SSR；两者均关闭无历史缓冲的逐帧切片旋转，并对半分辨率 GI/AO 施加 `3 × 3` 连续空间核联合深度与法线双边降噪，消除稀疏枝叶与阴影草叶的高频明暗闪烁；`low` 档仅使用顶点根部解析遮挡。
   - 体积云节点在深度缓冲约束下完成光线步进与时域重投影，随后叠加 `@takram/three-atmosphere/webgpu` 的瑞利/米氏空气透视，并经 `waterCompositeHook` 完成物理水体合成与合并深度/速度输出（水体光学与三级波浪见 [water/rendering-and-waves.md](./water/rendering-and-waves.md)）。
3. **时域重投影稳定与抗锯齿色调映射**：`balanced` / `high` 档经无视锥亚像素抖动的时域速度重投影稳定节点（[stabilized-traa-node.ts](../packages/engine/src/rendering/stabilized-traa-node.ts)，在感知压缩 YCoCg 空间执行邻域方差裁剪与深度遮挡剔除）与物理阈值 Bloom 后，执行动态曝光、AgX 色调映射及屏幕空间 FXAA 边缘抗锯齿（`low` 档直接执行 Bloom、色调映射与 FXAA）。画质档位参数由 [quality.ts](../packages/engine/src/rendering/quality.ts) 统一解析。

---

## 2. 大气、昼夜时间轴与 3D 体积云

- **昼夜与地平线太阳遮挡**（[atmosphere-system.ts](../packages/engine/src/rendering/atmosphere/atmosphere-system.ts)、[time-of-day.ts](../packages/engine/src/rendering/atmosphere/time-of-day.ts)）：
  - 在夜晚（`0.0`）、晴日（`0.25`）与黄昏（`0.72`）关键锚点间平滑插值太阳高度角、色温与照度。
  - 沿太阳方位角在 `1600 × 1600 m` 地形高度场上按 `4 m` 步长步进计算山体遮挡，驱动 `1.0°` 太阳软边缘消光，并分帧烘焙动态天空 PMREM 环境贴图。
  - 主方向光使用 4 级联阴影（`CSMShadowNode`，`low` 档为 2 级），叠加太阳正交投影域下的体积云透射阴影图（[cloud-shadow-compute.ts](../packages/engine/src/rendering/clouds/cloud-shadow-compute.ts)）。
- **体积云与程序化噪声纹理规格**（[cloud-textures.ts](../packages/engine/src/rendering/clouds/cloud-textures.ts)、[cloud-raymarch.ts](../packages/engine/src/rendering/clouds/cloud-raymarch.ts)、[cloud-noise-generator.ts](../packages/engine/src/workers/cloud-noise-generator.ts)、[cloud-noise.worker.ts](../packages/engine/src/workers/cloud-noise.worker.ts)）：
  - 启动时在独立 WebWorker 中按 `EnvironmentCatalog.cloudNoise` 确定性参数与周期折叠格点表直接生成原生 WebGPU `Data3DTexture` 与 `DataTexture`（硬件三线性 `RepeatWrapping` 过滤，通过 `Transferable` 零拷贝回传主线程，零静态云图网络下载）：
    - `128³` 主云形 3D 纹理：采用 C² 五次插值周期梯度 Perlin FBM 与三级分形倒置 Worley 球冠重映射合成积云主体及多频内部层次。
    - `64³` 边缘侵蚀 3D 纹理：采用多频三维分形倒置 Worley 与高频梯度湍流雕琢云缘丝缕细节。
    - `512²` 宏观天气分布图（云量覆盖率、云型过渡、云顶高度起伏）、`128²` 无散度流函数旋度场（气流卷曲扰动）、`128²` 双尺度环形高斯排序蓝噪声图（光线步进起始相位抖动）。
  - 在 Studio 工作台修改云形种子、连续与团簇混合、积云饱满度、云缘侵蚀精细度、天穹云团分布密度或涡旋气流强度时，按 `160 ms` 防抖在后台 Worker 重算并原地刷新 GPU 纹理数据、云影透射图与时域历史缓冲。

---

## 3. 7 阶段程序化地形与 CDLOD 材质

1. **WebWorker 地形与生态生成**（[terrain.worker.ts](../packages/engine/src/workers/terrain.worker.ts)、[terrain-ecosystem.ts](../packages/engine/src/workers/terrain-ecosystem.ts)）：
   - 按 `TerrainRecipe` 顺序执行基础地貌、域扭曲、山脊走向遮罩、多级山脊合成、32 步确定性热力/下切侵蚀、水文雕刻与沉积分类（[water/hydrology-and-terrain.md](./water/hydrology-and-terrain.md)）、道路与场地平整雕刻、地表语义分类（`Grass / Dirt / Rock / Damp` 及 `CoastalSand / RiverPebble / SiltMud` 权重与湿度、暴露度信号）。
   - 同时产出 `1600 × 1600 m`（`513 × 513`）视觉地形图、`200 × 200 m`（`129 × 129`）核心玩法区高度场，以及全图树木与稀疏植被的确定性实例变换表，通过 `Transferable` 零拷贝移交主线程。
2. **无缝 CDLOD 与连续顶点过渡**（[cdlod-quadtree.ts](../packages/engine/src/rendering/terrain/cdlod-quadtree.ts)、[terrain-system.ts](../packages/engine/src/rendering/terrain/terrain-system.ts)）：
   - 使用共享 `32 × 32` 网格配合 16 套边界缝合索引缓冲消除跨级 T 型裂缝，并在顶点着色器中开启父子级高度连续插值（Geomorphing）。
3. **随机六边形去平铺材质、单文件渐进流式加载与远景草毯**（[terrain-material.ts](../packages/engine/src/rendering/terrain/terrain-material.ts)、[ktx2-progressive-stream.ts](../packages/engine/src/core/ktx2-progressive-stream.ts)、[meadow-canopy-bake.ts](../packages/engine/src/rendering/terrain/meadow-canopy-bake.ts)）：
   - 对 `assets/textures/terrain/` 下的 `terrain_albedo_array.ktx2` 与 `terrain_normal_roughness_array.ktx2`（`2048² × 3` 层：`Grass`、`DirtPath`、`Rock`，可由 [convert_terrain_ktx2.sh](../tools/asset-pipeline/convert_terrain_ktx2.sh) 打包）及水岸沉积 PBR 阵列执行随机六边形方差保持混合与跨水线湿润着色（详见 [water/hydrology-and-terrain.md](./water/hydrology-and-terrain.md)），消除远景周期性摩尔纹。
   - 首屏加载时利用 KTX2 从小到大的 Mip 物理排列顺序，通过单次 `fetch` `ReadableStream` 在接收完前约 `1 MB`（`512² .. 1²` 共 10 级 Mip）字节前缀后立即无损重封装并转码出 `512² × 3` 预览纹理放行进入场景；同一连接在后台继续读完完整 `2048² × 3` 数据后无缝热替换 GPU 纹理绑定并回收预览显存。
   - 中远景按屏幕像素空间尺度平滑混入 `1.52x` 覆盖系数的草毯贴图，保持近景几何草海与远山草坡的色调与草浪法线一致。

---

## 4. GPU 草海、稀疏群落与 4-LOD 森林

- **实时草海**（[grass-compute.ts](../packages/engine/src/rendering/foliage/grass-compute.ts)、[meadow-tuft-geo.ts](../packages/engine/src/rendering/foliage/meadow-tuft-geo.ts)、[grass-material.ts](../packages/engine/src/rendering/foliage/grass-material.ts)）：
  - Compute Shader（Safari/WebKit 下自动回退至兼容实例化提交路径以规避驱动死锁）围绕相机环形网格实时采样地形高度、水面高程、坡度、湿度与道路排除遮罩，完成水下零植被剔除（[water/hydrology-and-terrain.md](./water/hydrology-and-terrain.md)）、视锥剔除与三档投影误差 LOD 分桶（近景 22 叶折脊草簇 `675 / 364 / 255` 顶点）。
  - 顶点阶段采用绕叶鞘连续 Rodrigues 旋转模型，同时响应连续风浪与最多 4 个角色接触球压草，结合双面次表面漫透射着色。
- **4-LOD 森林与稀疏植被**（[forest-system.ts](../packages/engine/src/rendering/foliage/forest-system.ts)、[sparse-foliage.ts](../packages/engine/src/rendering/foliage/sparse-foliage.ts)）：
  - 树木家族（`assets/environment/trees/families/evergreen_broadleaf_v1/`）包含 6 变体 × `Lod0/Lod1/Lod2` 网格与 `Lod3`（`8 × 8` 共 64 视角半球八面体 Impostor 图集），跨级切换采用 16 级抖动交叉淡入，并由自定义顶点属性 `_tree_wind` 驱动主干与枝叶双频摇曳。
  - 灌木、蕨类、种子草、野花与苔石家族（`assets/environment/vegetation/families/`）采用实例化近中景双档 LOD 与 `_ground_wind` 顶点风场。
- **植被高光抗闪烁、亚像素法线收敛与 Mip 稳定性**（[foliage-specular-aa.ts](../packages/engine/src/rendering/foliage/foliage-specular-aa.ts)）：
  - 乔木、Impostor、草海、稀疏植被与野花统一采用基于屏幕空间法线导数方差（`dFdx`/`dFdy`）的 Toksvig/Kaplanyan 粗糙度滤波，随法线方差与视距自动展宽 PBR 粗糙度与自定义高光/逆光边缘瓣；草叶、树叶卡片与野花随 UV 屏幕导数足迹增大平滑向宏观冠层法线收敛并抬升根部遮挡下限，配合导数稳定化 Alpha 覆盖率、各向异性 KTX2 过滤与屏幕空间 IGN 跨级淡入，消除风场摆动及阴影状态下的亚像素法线翻转噪点。

---

## 5. 运行时美术资产格式约定

统一由 [asset-registry.ts](../packages/engine/src/core/asset-registry.ts) 加载并缓存：

- **`.glb / .gltf` 模型**：不启用私有网格压缩扩展（离线仅做顶点缓存重排），由 `GLTFLoader` 直接解析。
- **`.ktx2` 压缩纹理**：统一使用 `UASTC + Zstd` 超压缩且宽高为 4 的整数倍，由 WebGPU `KTX2Loader` 转码为硬件原生压缩格式；法线粗糙度贴图遵循线性空间 `RGB = OpenGL Y+ 切线空间法线，A = 线性粗糙度`。
