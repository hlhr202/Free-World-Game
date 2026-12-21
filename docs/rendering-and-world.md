# 渲染管线、世界地形与运行时资产规格

本文档说明 `@free-world/engine` 中 WebGPU 渲染管线、大气与体积云、程序化地形、GPU 植被森林以及运行时美术资产的现行技术规格。

---

## 1. 单遍 MRT 混合渲染管线

主渲染入口位于 [render-pipeline.ts](../packages/engine/src/rendering/render-pipeline.ts) 与 [post-processing.ts](../packages/engine/src/rendering/post-processing.ts)，基于 Three.js `WebGPURenderer` 与 TSL `RenderPipeline` 组织帧渲染：

1. **主场景单遍多渲染目标（MRT）输出**：一次不透明/裁切几何绘制同时写出线性 HDR 颜色、视图空间法线与金属粗糙度、屏幕运动速度（Velocity）及深度缓冲。
2. **光影与大气合成**：
   - `high` 档启用半分辨率屏幕空间全局光照（SSGI）与全精度屏幕空间反射（SSR）；`balanced` 档启用 GTAO 环境光遮挡与粗糙度受限 SSR；`low` 档仅使用顶点根部解析遮挡。
   - 体积云节点在深度缓冲约束下完成光线步进与时域重投影，随后叠加 `@takram/three-atmosphere/webgpu` 的瑞利/米氏空气透视。
3. **抗锯齿与色调映射**：`balanced` / `high` 档经 TRAA 时域抗锯齿与物理阈值 Bloom 后，执行动态曝光与 AgX 色调映射（`low` 档使用 FXAA）。画质档位参数由 [quality.ts](../packages/engine/src/rendering/quality.ts) 统一解析。

---

## 2. 大气、昼夜时间轴与 3D 体积云

- **昼夜与地平线太阳遮挡**（[atmosphere-system.ts](../packages/engine/src/rendering/atmosphere/atmosphere-system.ts)、[time-of-day.ts](../packages/engine/src/rendering/atmosphere/time-of-day.ts)）：
  - 在夜晚（`0.0`）、晴日（`0.25`）与黄昏（`0.72`）关键锚点间平滑插值太阳高度角、色温与照度。
  - 沿太阳方位角在 `1600 × 1600 m` 地形高度场上按 `4 m` 步长步进计算山体遮挡，驱动 `1.0°` 太阳软边缘消光，并分帧烘焙动态天空 PMREM 环境贴图。
  - 主方向光使用 4 级联阴影（`CSMShadowNode`，`low` 档为 2 级），叠加太阳正交投影域下的体积云透射阴影图（[cloud-shadow-compute.ts](../packages/engine/src/rendering/clouds/cloud-shadow-compute.ts)）。
- **体积云与噪声纹理规格**（[cloud-textures.ts](../packages/engine/src/rendering/clouds/cloud-textures.ts)、[cloud-raymarch.ts](../packages/engine/src/rendering/clouds/cloud-raymarch.ts)）：
  - 启动时将 `assets/textures/clouds/` 下的 2D 切片图集一次性解包为原生 WebGPU `Data3DTexture`（硬件三线性 Repeat 过滤）：
    - `shape_noise_atlas_128_rgba8.png`：`16 × 8` 切片（每片含 1 像素周期边界填充，总尺寸 `2080 × 1040`），解包为 `128³` 主云形 3D 纹理。
    - `detail_noise_atlas_64_rgba8.png`：`8 × 8` 切片（总尺寸 `528 × 528`），解包为 `64³` 边缘侵蚀 3D 纹理。
    - `weather_base_512_rgba8.png`（`512²` 覆盖率/云型/高度变化）、`curl_noise_128_rg8.png`（`128²` 旋度湍流）、`blue_noise_128_r8.png`（`128²` 步进抖动）。
  - 上述确定性云噪声图集可由离线工具 [generate_cloud_noise.rs](../tools/asset-pipeline/generate_cloud_noise.rs) 零依赖重生成。

---

## 3. 7 阶段程序化地形与 CDLOD 材质

1. **WebWorker 地形与生态生成**（[terrain.worker.ts](../packages/engine/src/workers/terrain.worker.ts)、[terrain-ecosystem.ts](../packages/engine/src/workers/terrain-ecosystem.ts)）：
   - 按 `TerrainRecipe` 顺序执行基础地貌、域扭曲、山脊走向遮罩、多级山脊合成、32 步确定性热力/下切侵蚀、道路与场地平整雕刻、地表语义分类（`Grass / Dirt / Rock / Damp` 权重及湿度、暴露度信号）。
   - 同时产出 `1600 × 1600 m`（`513 × 513`）视觉地形图、`200 × 200 m`（`129 × 129`）核心玩法区高度场，以及全图树木与稀疏植被的确定性实例变换表，通过 `Transferable` 零拷贝移交主线程。
2. **无缝 CDLOD 与连续顶点过渡**（[cdlod-quadtree.ts](../packages/engine/src/rendering/terrain/cdlod-quadtree.ts)、[terrain-system.ts](../packages/engine/src/rendering/terrain/terrain-system.ts)）：
   - 使用共享 `32 × 32` 网格配合 16 套边界缝合索引缓冲消除跨级 T 型裂缝，并在顶点着色器中开启父子级高度连续插值（Geomorphing）。
3. **随机六边形去平铺材质与远景草毯**（[terrain-material.ts](../packages/engine/src/rendering/terrain/terrain-material.ts)、[meadow-canopy-bake.ts](../packages/engine/src/rendering/terrain/meadow-canopy-bake.ts)）：
   - 对 `assets/textures/terrain/` 下的 `terrain_albedo_array.ktx2` 与 `terrain_normal_roughness_array.ktx2`（`2048² × 3` 层：`Grass`、`DirtPath`、`Rock`，可由 [convert_terrain_ktx2.sh](../tools/asset-pipeline/convert_terrain_ktx2.sh) 打包）执行随机六边形方差保持混合，消除远景周期性摩尔纹。
   - 中远景按屏幕像素空间尺度平滑混入 `1.52x` 覆盖系数的草毯贴图，保持近景几何草海与远山草坡的色调与草浪法线一致。

---

## 4. GPU 草海、稀疏群落与 4-LOD 森林

- **实时草海**（[grass-compute.ts](../packages/engine/src/rendering/foliage/grass-compute.ts)、[meadow-tuft-geo.ts](../packages/engine/src/rendering/foliage/meadow-tuft-geo.ts)、[grass-material.ts](../packages/engine/src/rendering/foliage/grass-material.ts)）：
  - Compute Shader（Safari/WebKit 下自动回退至兼容实例化提交路径以规避驱动死锁）围绕相机环形网格实时采样地形高度、坡度、湿度与道路排除遮罩，完成视锥剔除与三档投影误差 LOD 分桶（近景 22 叶折脊草簇 `675 / 364 / 255` 顶点）。
  - 顶点阶段采用绕叶鞘连续 Rodrigues 旋转模型，同时响应连续风浪与最多 4 个角色接触球压草，结合双面次表面漫透射着色。
- **4-LOD 森林与稀疏植被**（[forest-system.ts](../packages/engine/src/rendering/foliage/forest-system.ts)、[sparse-foliage.ts](../packages/engine/src/rendering/foliage/sparse-foliage.ts)）：
  - 树木家族（`assets/environment/trees/families/evergreen_broadleaf_v1/`）包含 6 变体 × `Lod0/Lod1/Lod2` 网格与 `Lod3`（`8 × 8` 共 64 视角半球八面体 Impostor 图集），跨级切换采用 16 级抖动交叉淡入，并由自定义顶点属性 `_tree_wind` 驱动主干与枝叶双频摇曳。
  - 灌木、蕨类、种子草、野花与苔石家族（`assets/environment/vegetation/families/`）采用实例化近中景双档 LOD 与 `_ground_wind` 顶点风场。

---

## 5. 运行时美术资产格式约定

统一由 [asset-registry.ts](../packages/engine/src/core/asset-registry.ts) 加载并缓存：

- **`.glb / .gltf` 模型**：不启用私有网格压缩扩展（离线仅做顶点缓存重排），由 `GLTFLoader` 直接解析。
- **`.ktx2` 压缩纹理**：统一使用 `UASTC + Zstd` 超压缩且宽高为 4 的整数倍，由 WebGPU `KTX2Loader` 转码为硬件原生压缩格式；法线粗糙度贴图遵循线性空间 `RGB = OpenGL Y+ 切线空间法线，A = 线性粗糙度`。
