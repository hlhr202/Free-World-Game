# 水文拓扑、地形雕刻与多材质生态过渡规格

本文档说明开放世界水文数据契约、`TerrainWorker` 非破坏性水体地形雕刻、7 类地表与水岸沉积多材质混合以及水下零植被生态剔除的现行架构规格。水体光学渲染与波浪模拟见 [rendering-and-waves.md](./rendering-and-waves.md)，涉水物理与 Studio 可视化编辑交互见 [gameplay-and-studio.md](./gameplay-and-studio.md)。

---

## 1. 世界水文空间拓扑与纯数据驱动原则

全图所有水系（包括环岛海洋及默认示范湖河）一律作为纯配置数据声明在 [terrain.ts](../../packages/shared/src/schemas/terrain.ts) 的 `TerrainRecipe` 与 `TerrainMaterial` 中，严禁在 Worker 或着色器中硬编码任何特定水体坐标；任何水体均可在 Studio 工作台中实时增删、拖拽改形、显隐开关、修改材质水质并持久化至 `authored/*.json`。

### 1.1 四层同心水文空间（基于 `1600 × 1600 m` 地形域）

```mermaid
flowchart LR
    A["内陆盆地与高山水系\n(|X|,|Z| < ~710 m)\n源头溪 -> 高山湖(含沙洲岛)\n-> 草原浅滩渡口河 -> 山口入海"] --> B["360° 自然海岛海岸与浅海带\n(海湾、沙滩、海蚀崖与河口湾)\n多方位角谐波与域扭曲自然下折\n外围沉降至水下大陆架"]
    B --> C["远海物理空气墙\n(X,Z = ±784 m)\n位于高度场内侧 16 m\n阻挡角色/敌人/投射物越出高度场"]
    C --> D["无尽远海天际裙边\n(±788 m 微重叠 -> ±24,000 m)\n6 圈环形海面无缝衔接域内水面"]
```

### 1.2 默认 `showcase/cdlod` 示范水系配置

默认配方 [terrain.ts](../../packages/shared/src/data/terrain.ts) 在保持中央遗迹竞技场（`(0, 0)`，`Y ≈ 0.0 m`）与 `showcase_entry_road`（`[-320,-180] → [320,180]`，`Y ≈ 0.0 m`）干燥的前提下，内置完整水文示范数据（用户可在 Studio 中任意调整或清空重建）：

1. **环岛无尽海洋（`ocean`）**：默认启用，`seaLevelM = -28.0 m`，`airWallHalfExtentM = 784.0 m`。海岛外缘采用多方位角谐波与域扭曲海岛海岸线塑形，自然分化出西南河口湾、东南/东北缓坡沙滩海湾与陡峭海蚀崖，并保证 `max(|x|, |z|) >= 735 m` 全周平滑沉降至 `seaLevelM - 24 m` 以下的水下大陆架。
2. **北坡冰川源头溪（`glacier_headwater_creek`）**：起点位于北侧山谷（`[-198, 345]`），顺山谷急流乱石而下，末端在 `[-169, 190]` 汇入高山湖北部入湖峡湾。
3. **高山盆地镜湖（`alpine_basin_lake`）与非对称沙洲（`lake_ruin_islet`）**：位于西北冰斗洼地（16 点蜿蜒有机轮廓，`x ∈ [-222, -94], z ∈ [72, 202]`，`AutoBasinFit` 按自然地形溢流门槛定水位，最大水深 `5.4 m`），含北侧入湖峡湾、西侧崖湾、东侧缓坡沙滩湾与南侧出水漏斗；湖内偏西设有一座 11 点非对称细长岩砾沙洲（北端较高岩头向南缓坡延伸为低矮砾石沙嘴）。
4. **草原涉水渡口河（`meadow_ford_outlet_river`）**：自高山湖南部漏斗出口（`[-145, 84]`）顺谷流出，绕经玩家出生点西南约 `42 m` 处展宽为鹅卵石浅滩渡口（`[-42, -36]`，半宽 `9.5 m`、主槽水深约 `0.66 m`），随后沿西南谷口自然展宽汇入西南河口湾（`[-525, -525]`，河口水位锁定至 `-28.0 m` 海平面）。

---

## 2. `TerrainRecipe` 水文配置契约

所有水体轮廓统一采用 **向心 Catmull-Rom 样条（$\alpha = 0.5$）** 参数化，只需少量控制点即可围出平滑连续无尖角的自然岸线与流向切线。

### 2.1 水质预设与局部光学覆盖 Schema

- **`WaterOpticalPresetId`**：`'AlpineClear' | 'MountainStream' | 'SiltyRiver' | 'DeepOcean'`
- **`WaterOpticalOverrideSchema`（可选局部光学微调，供 Studio 逐水体精细调色）**：
  - `extinctionRgbPerM: [number, number, number]`（红/绿/蓝波长消光系数 $\text{m}^{-1}$）
  - `scatterAlbedoLinear: [number, number, number]`（水体悬浮微粒线性散射反照率）
  - `foamIntensityScale: number`（泡沫强度倍率，`0..3`）
  - `causticsIntensityScale: number`（水底焦散强度倍率，`0..3`）

### 2.2 海洋与内陆水体算子 Schema

1. **`OceanConfigSchema`（`TerrainRecipe.ocean`）**：
   - `enabled: boolean`（关闭时退化为纯内陆地图，不渲染远海裙边与海岸沙滩）
   - `seaLevelM: number`（海平面世界高程，范围 `-120 ~ +120 m`，默认 `-28.0`）
   - `airWallHalfExtentM: number`（远海空气墙半宽，范围 `160 ~ 792 m`，默认 `784.0`）
   - `coastalBeachWidthM: number`（低坡海岸沙滩带宽，默认 `16.0 m`）
   - `waveAmplitudeScale: number`（外海波浪振幅倍率，默认 `1.0`）
   - `opticalPreset: WaterOpticalPresetId`（默认 `'DeepOcean'`）
   - `opticalOverride: WaterOpticalOverride | null`（默认 `null`）
2. **`WaterBodySchema`（`TerrainRecipe.waterBodies`，区分联合 `kind`）**：
   - **通用字段**：`id: string`、`name: string`、`enabled: boolean`（支持在 Studio 中临时隐藏/停用单个水体而不丢失控制点）。
   - **`kind: 'Lake'`（闭合湖泊）**：
     - `pointsXzM: [number, number][]`（最少 `3` 个控制点，首尾自动 $C^1$ 闭合）
     - `elevationMode: 'AutoBasinFit' | 'Manual'`（`'AutoBasinFit'` 沿闭合样条采样原始地形 `25%` 低分位高程自动定水位；`'Manual'` 使用显式 `surfaceElevationM`）
     - `surfaceElevationM: number`
     - `maxDepthM: number`（默认 `5.2 m`）
     - `shelfWidthM: number`（浅滩岸架宽度，默认 `12.0 m`）
     - `shelfProfile: 'SandyBeach' | 'AlpineTarn' | 'TerracedFord'`（缓坡沙滩 / 陡岸冰斗湖 / 阶梯浅滩三种剖面）
     - `embankmentSlopeRatio: number`（下坡侧天然筑坝安息角坡比，默认 `1.9`）
     - `opticalPreset: WaterOpticalPresetId`、`opticalOverride: WaterOpticalOverride | null`
   - **`kind: 'River'`（有向开样条河流）**：
     - `nodes: Array<{ xzM: [number, number]; halfWidthM: number; depthM: number; elevationOffsetM: number }>`（最少 `2` 点，索引 `0` 为上游源头，末尾为下游河口；支持逐点独立控制河宽与主槽水深）
     - `minHydraulicSlope: number`（最小顺流水力坡降，默认 `0.0025`）
     - `incisionDepthM: number`（水面低于原地形的基础下切量，默认 `0.85 m`）
     - `bankBlendM: number`（两岸边坡过渡带宽度，默认 `8.0 m`）
     - `flowSpeedScale: number`（流速总体倍率，默认 `1.0`）
     - `opticalPreset: WaterOpticalPresetId`、`opticalOverride: WaterOpticalOverride | null`
   - **`kind: 'Island'`（水中沙洲/礁石岛）**：
     - `pointsXzM: [number, number][]`（最少 `3` 点，闭合样条）
     - `crestAboveWaterM: number`（高于所在水体水面的隆起高度，默认 `1.5 m`）
     - `shoreFalloffM: number`（沙洲入水缓坡宽度，默认 `10.0 m`）

---

## 3. `TerrainWorker` 水文雕刻与统一水文场生成

水文计算模块 [terrain-hydrology.ts](../../packages/engine/src/workers/terrain-hydrology.ts)、[terrain-hydrology-solvers.ts](../../packages/engine/src/workers/terrain-hydrology-solvers.ts) 与几何辅助模块 [terrain-hydrology-geometry.ts](../../packages/engine/src/workers/terrain-hydrology-geometry.ts) 接入 [terrain-noise.ts](../../packages/engine/src/workers/terrain-noise.ts) 的 `DeterministicErosion`（第 4 阶段）之后、`GameplayCarve` / `SurfaceClassification` 与 [terrain-ecosystem.ts](../../packages/engine/src/workers/terrain-ecosystem.ts) 生态撒点之前。

### 3.1 纯向下水文雕刻、自然溢流门槛与河湖衔接机制

全图水文雕刻严格遵循自然侵蚀法则：除 `Island` 沙洲沉积体允许在湖海床面上局部隆起外，湖泊与河流一律执行**纯向下雕刻（`Math.min(curH, targetBedY)`）**，严禁人工抬高湖外堤坝、河床高架槽或两岸土堤。

1. **湖盆向下雕刻与自然溢流门槛蓄水**：
   计算采样点到叠加多频 OpenSimplex2 岸线微缩进的闭合 Catmull-Rom 湖岸有向距离 $d(x,z)$（湖内 $d < 0$，湖外 $d > 0$）：
   - 先沿湖岸轮廓外缘扫描真实地形最低自然溢流门槛（`prepareContainedLake`），将有效蓄水位严格约束在天然盆地围岩之下，确保无人工筑坝亦绝不出现悬空水墙或坝后泄漏；
   - 湖内（$d < 0$）：按 `shelfProfile` 剖面函数仅向下雕刻原高度至 `surfaceElevationM - maxDepthM`，同时保留 `25%` 衰减后的原始高频起伏，防止湖床呈死板平面。
2. **河道单调顺坡下切、入湖射流与出湖汇流**：
   沿河流中心线弧长 $s \in [0, L]$ 按 `2.0 m` 步长离散采样主槽与两岸原始地形高程，前向递推保证水面严格低于周边自然地形并顺流单调下降：
   $$H_{\text{water}}(s_k) = \min\!\Big(H_{\text{water}}(s_{k-1}) - S_{\min} \cdot \Delta s,\; \min(h_{\text{center}}, h_{\text{left}}, h_{\text{right}}) - h_{\text{incision}} + \Delta y(s_k)\Big)$$
   - **入湖 / 入海汇流（Inlet）**：若末端节点落入启用态 `Lake` 或 `Ocean`，河口按展宽喇叭口衔接接收水体，末端水面沿切向回水曲线（$dH/ds \to 0$）平滑锁定至目标水位，并在接收水体内按高斯湍流射流羽流衰减流速、平滑过渡光学水质预设与冲积扇沉积；
   - **湖泊出水口（Outlet）**：若河流起点位于启用态 `Lake` 内部，河源段展宽形成出水喉部，在湖内上游 `3.5 × 河宽` 扇形区合成收敛势流场，将湖面流速自 `0 m/s` 连续加速至河口流速，并顺滑下切湖床接入主槽。
3. **泉眼顺谷最速下降自动寻路（供 Studio 单点建河调用）**：
   给定山坡任意起点 $(x_0, z_0)$，在侵蚀后高度场与 [terrain-erosion.ts](../../packages/engine/src/workers/terrain-erosion.ts) 产出的汇流累积场 `flow` 上，结合动量平滑沿最速下降方向追踪山谷谷底线，遇到已有湖泊、海平面或局部封闭洼地时停止，经 Ramer-Douglas-Peucker 简化拟合为 5~8 个节点的 `River` 配置。

### 3.2 统一水文场 `waterField513` 与岸外高程外推（消除网格锯齿岸线）

`TerrainWorker` 新增两份 `Transferable` 零拷贝输出缓冲：

1. **`waterField513: Float32Array`（`513 × 513 × 4`）**：
   - `ch0`: `flowVx`（水平 X 向流速 `m/s`）
   - `ch1`: `flowVz`（水平 Z 向流速 `m/s`）
   - `ch2`: `dilatedWaterSurfaceY`（水面绝对世界高程）
   - `ch3`: `shoreSignedDistM`（离岸有向水平距离：水内 `< 0`，旱地 `> 0`）
2. **`waterPreset513: Uint8Array`（`513 × 513 × 4`）**：编码四个光学水质预设的空间混合权重（或自定义覆盖插值），使溪流汇入湖泊、浑河汇入大海时水色连续渐变。

> [!IMPORTANT]
> 为在 `3.125 m` 网格步长下获得亚厘米级平滑岸线，Worker 对 `dilatedWaterSurfaceY` 与流速矢量向岸外高出水面旱地执行 **8 轮邻域平滑扩张外推**（仅向 `terrainY >= avgWaterY` 的上坡岸带外推，严禁跨过堤岸向低洼旱地泄漏伪水深）。由于水面高程本身是低频平滑场（湖海为常数、河道沿弧长平缓变化），GPU 与 CPU 在任意坐标 $(x,z)$ 双线性插值 `dilatedWaterSurfaceY` 后减去高精度地形高度 $H_{\text{terrain}}(x,z)$ 即可得到连续无折线锯齿的精确水深 $D = H_{\text{water}} - H_{\text{terrain}}$。

---

## 4. 七类地表与水岸沉积多材质体系（已有 + 扩展）

同时保留现有 3 层扫描级 KTX2 阵列并扩展 3 层专用水文沉积 PBR 阵列，配合丰水草甸变体与跨水线孔隙度湿润模型，消除岸边「刀割接缝」。

### 4.1 材质分层与空间分类规则

| 纹理阵列                                                               | 层索引 / 语义             | 材质名称             | 分类驱动信号与空间分布                                                                    |
| :--------------------------------------------------------------------- | :------------------------ | :------------------- | :---------------------------------------------------------------------------------------- |
| **已有扫描 KTX2 阵列**<br>（`2048² × 3` UASTC+Zstd，渐进流式加载不变） | Layer `0` (`Grass`)       | **高山草甸**         | 内陆缓坡干燥植被基底                                                                      |
| 同上                                                                   | Layer `0` 变体 (`Damp`)   | **河岸丰水草甸**     | 离岸 `3.5 ~ 18 m` 地下水位毛细补给区（`moisture` 指数增益）                               |
| 同上                                                                   | Layer `1` (`DirtPath`)    | **压实泥土/道路**    | 道路约束区、平整场地与内陆裸土                                                            |
| 同上                                                                   | Layer `2` (`Rock`)        | **花岗基岩/海蚀崖**  | 高山脊线、坡度 `>= 24°` 的陡峭海岸与急流下切峡谷基岩                                      |
| **扩展水文沉积 PBR 阵列**<br>（`512² × 3` 全 10 级 Mip 链）            | Layer `0` (`CoastalSand`) | **海岸与湖滩细沙**   | 海洋海岸与缓坡湖滩（坡度 `< 16°`、低流速），含非对称波浪沙脊法线与石英砂微粗糙度          |
| 同上                                                                   | Layer `1` (`RiverPebble`) | **溪流分选鹅卵石**   | 河床主槽、浅滩涉水渡口与河漫滩砾石洲（流速 `> 0.35 m/s`），含多粒径圆润卵石法线与石缝遮挡 |
| 同上                                                                   | Layer `2` (`SiltMud`)     | **深湖底与静水淤泥** | 静水湖盆深处（水深 `> 1.6 m` 且流速 `< 0.25 m/s`）与河湾回流区，低明度橄榄褐淤泥          |

### 4.2 确定性沉积贴图生成、稀疏采样门控与物理湿润层

1. **零网络阻塞烘焙与离线脚本兼容**：
   运行时沿用 [meadow-canopy-bake.ts](../../packages/engine/src/rendering/terrain/meadow-canopy-bake.ts) 的方式，在 [sediment-pbr-bake.ts](../../packages/engine/src/rendering/terrain/sediment-pbr-bake.ts) 中按确定性种子生成 `512² × 3` 全套预滤波 Mip 链 `DataArrayTexture`（`SRGBColorSpace` 反照率 + 线性 `RGB = NormalGL Y+, A = Roughness`）；同时 [convert_terrain_ktx2.sh](../../tools/asset-pipeline/convert_terrain_ktx2.sh) 支持可选外部 CC0 贴图离线压制 KTX2。
2. **亚米级岸线沉积混合、逐像素水位采样与内陆零开销门控**：
   `TerrainWorker` 输出 `sediment513: Uint8Array`（`RGBA8 = [Sand, Pebble, Silt, TotalSedimentBlend]`）。[terrain-material.ts](../../packages/engine/src/rendering/terrain/terrain-material.ts) 在片元阶段逐像素采样经世界空间 FBM 域扭曲的 `sediment513` 与过滤 `-10000` 哨兵值的有效水面高程（同时将 `macro513` 与 `normals513` 经顶点 `varying` 传递，使高画质片元采样器数保持在 `<= 16` 的 Apple Metal 上限内），并叠加 3 倍频 C² 世界空间微起伏 FBM 羽化沉积边界与跨水线湿润渐变，消除 `3.125 m` 网格块状锯齿；仅在 `sedBlend > 0.03` 时进入沉积分支调用 [terrain-hex-sampling.ts](../../packages/engine/src/rendering/terrain/terrain-hex-sampling.ts) 的 `triplanarHex` 六边形去平铺采样（内陆山体零额外纹理采样），并按 `perceptualCreviceHeight` 高度调制混合，使圆润鹅卵石凸出于细沙之上、基岩裂隙自然积沙。`TerrainMaterialSchema.macroSurface` 与 `shoreWetness` 同步暴露全部 7 类材质与水岸湿润参数供 Studio 实时调整。
3. **跨水线孔隙度湿润暗化与水膜高光（Porosity Wetness）**：
   沿水线与拍岸浪爬高带（$H_{\text{terrain}} - H_{\text{water}} \in [-0.08\text{ m},\; h_{\text{wetBand}} + \eta_{\text{swash}}]$）计算连续湿润权重 $w_{\text{wet}} \in [0, 1]$：
   - 按材质孔隙率物理压暗漫反射反照率（沙/土/淤泥乘 `0.42`，鹅卵石乘 `0.55`，致密花岗岩乘 `0.66`）；
   - 将基础粗糙度压平至 `0.16 ~ 0.25`，并将 `clearcoatNode` 推升至 `0.78`（`clearcoatRoughness = 0.10`），在阳光与屏幕空间反射下呈现潮湿沙滩与出水礁石的水膜镜面反光。

---

## 5. 水下零植被与岸带生态过渡四重硬约束

为彻底杜绝水底长草、河心长树及远景浅滩泛绿，同时在以下四个环节施加同源水位约束：

1. **乔木层与近场碰撞池（[terrain-ecosystem.ts](../../packages/engine/src/workers/terrain-ecosystem.ts) & [physics-world.ts](../../packages/engine/src/physics/physics-world.ts)）**：
   强制要求 `terrainY - dilatedWaterSurfaceY >= 0.25 m` 且 `shoreSignedDistM >= 2.0 m`，确保水中与拍岸浪冲刷带内零乔木实例、零树干圆柱碰撞器。
2. **稀疏植被与河道礁石分流（[terrain-ecosystem.ts](../../packages/engine/src/workers/terrain-ecosystem.ts)）**：
   灌木、蕨类、种子草、野花（物种 `0..3`）强制 `terrainY - dilatedWaterSurfaceY >= 0.08 m` 硬剔除；结构苔石（`rock_moss_set_01_v1`，物种 `4`）放宽至 `-1.2 m <= terrainY - dilatedWaterSurfaceY <= 0.4 m` 且 `flowSpeed >= 0.75 m/s`，在急流溪谷中自然点缀出水礁石。离岸 `3.5 ~ 18 m` 注入毛细湿度增益 $\Delta m = 0.32 \exp(-d_{\text{shore}} / 10)$，提升溪畔蕨类与灌木密度。
3. **实时 GPU 几何草海亚像素硬剔除（[grass-compute.ts](../../packages/engine/src/rendering/foliage/grass-compute.ts) & [foliage-direct-instancing.ts](../../packages/engine/src/rendering/foliage/foliage-direct-instancing.ts)）**：
   将草海高度采样纹理 `hTex` 从单通道 `R32Float` 升级为双通道 `RG32Float`（`R = terrainY, G = dilatedWaterSurfaceY`）。Compute 线程对每根间距 `0.31 m` 的候选草簇现场计算 `aboveWaterM = wy - waterY`：
   - `aboveWaterM < 0.08 m` 时存活概率直接归零（**水下 0 草叶**）；
   - `0.08 m <= aboveWaterM <= 0.65 m` 时将垂直缩放 `sY` 乘以 `mix(0.35, 1.0, smoothstep(0.08, 0.65, aboveWaterM))`，使岸边草丛自然矮化收边。
4. **远景草毯贴图遮蔽（[terrain-material.ts](../../packages/engine/src/rendering/terrain/terrain-material.ts)）**：
   将 `34 m` 外混入的远景草毯权重 `meadowW` 同步乘以 `smoothstep(0.08, 0.65, wPos.y - dilatedWaterSurfaceY)`，消除远景浅滩与河床的草绿染色。
