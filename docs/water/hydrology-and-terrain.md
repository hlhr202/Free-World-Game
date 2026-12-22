# 水文拓扑、地形雕刻与多材质生态过渡规格

本文档说明开放世界水文数据契约、`TerrainWorker` 非破坏性水体地形雕刻、7 类地表与水岸沉积多材质混合以及水下零植被生态剔除的现行架构规格。水体光学渲染与波浪模拟见 [rendering-and-waves.md](./rendering-and-waves.md)，涉水物理与 Studio 可视化编辑交互见 [gameplay-and-studio.md](./gameplay-and-studio.md)。

---

## 1. 世界水文空间拓扑与纯数据驱动原则

全图所有水系（包括环岛海洋及默认示范湖河）一律作为纯配置数据声明在 [terrain.ts](../../packages/shared/src/schemas/terrain.ts) 的 `TerrainRecipe` 与 `TerrainMaterial` 中，严禁在 Worker 或着色器中硬编码任何特定水体坐标；任何水体均可在 Studio 工作台中实时增删、拖拽改形、显隐开关、修改材质水质并持久化至 `authored/*.json`。

### 1.1 四层同心水文空间（基于 `2560 × 2560 m` 地形域）

```mermaid
flowchart LR
    A["中央山岳与内陆水系\n(|X|,|Z| < ~620 m)\n源头溪 -> 高山湖(含沙洲岛)\n-> 草原浅滩渡口河"] --> B["山前缓坡平原与可调海岸带\n(~620 m -> 闭合海岸线 ~880..1040 m)\n滨海缓坡衰减 + 2.5°~5.5° 沙滩\n西南入海口冲积扇三角洲"]
    B --> C["水下大陆架与物理空气墙\n(空气墙默认 ±1248 m，上限 ±1272 m)\n距域边界 90 m 内锁底 < seaLevelM - 30 m"]
    C --> D["无尽远海天际裙边\n(±1268 m 微重叠 -> ±24,000 m)\n6 圈环形海面无缝衔接域内水面"]
```

### 1.2 默认 `showcase/cdlod` 示范水系配置

默认配方 [terrain.ts](../../packages/shared/src/data/terrain.ts) 在保持中央遗迹竞技场（`(0, 0)`，`Y ≈ 0.0 m`）与 `showcase_entry_road`（5 节点三维道路，`[-320,-180]` 至 `[320,180]`）干燥的前提下，内置完整水文示范数据（用户可在 Studio 中任意调整或清空重建）：

1. **环岛无尽海洋（`ocean`）**：默认启用，`seaLevelM = -28.0 m`，`airWallHalfExtentM = 1248.0 m`，`coastalLowlandWidthM = 260.0 m`，`coastalBeachWidthM = 20.0 m`，`coastlineMicroPerturbM = 18.0 m`。内置 20 点向心 Catmull-Rom 闭合海岸线轮廓（半径约 `880 ~ 1040 m`，含西南河口三角洲宽湾、东南弧形长滩与北侧岬角），并在距 `±1280 m` 域边界 `90 m` 内平滑锁底至 `seaLevelM - 30 m` 以下。
2. **北坡冰川源头溪（`glacier_headwater_creek`）**：起点位于北侧山谷（`[-198, 345]`），`bankBlendM = 20.0 m`、`bankSlopeRatio = 3.4`、`alluvialFanScale = 0.65`，末端在 `[-169, 190]` 汇入高山湖北部入湖峡湾。
3. **高山盆地镜湖（`alpine_basin_lake`）与非对称沙洲（`lake_ruin_islet`）**：位于西北冰斗洼地（16 点蜿蜒有机轮廓，`x ∈ [-222, -94], z ∈ [72, 202]`，`AutoBasinFit` 按自然地形溢流门槛定水位，最大水深 `5.4 m`），含北侧入湖峡湾、西侧崖湾、东侧缓坡沙滩湾与南侧出水漏斗；湖内偏西设有一座 11 点非对称细长岩砾沙洲。
4. **草原涉水渡口河（`meadow_ford_outlet_river`）**：自高山湖南部漏斗出口（`[-145, 84]`）顺谷流出，经玩家出生点西南鹅卵石浅滩渡口（`[-42, -36]`，半宽 `9.5 m`、主槽水深 `0.66 m`），再沿西南山前平原展宽延伸至 `[-900, -900]` 汇入西南海湾，以 `bankBlendM = 28.0 m`、`bankSlopeRatio = 3.4` 形成宽缓可涉水河漫滩，并在入海口堆积 `alluvialFanScale = 1.0` 的凸形冲积扇与分汊心滩沙洲。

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
   - `airWallHalfExtentM: number`（远海空气墙半宽，范围 `160 ~ 1272 m`，默认 `1248.0`）
   - `coastlinePointsXzM: [number, number][]`（闭合海岸线控制点，最少 `4` 点，按向心 Catmull-Rom $\alpha = 0.5$ 首尾闭合采样）
   - `coastlineMicroPerturbM: number`（双频 OpenSimplex2 自然岸线微凹凸幅度，范围 `0 ~ 45 m`，默认 `18.0`）
   - `coastalLowlandWidthM: number`（山脚向海岸线过渡的滨海缓坡平原带宽，范围 `40 ~ 600 m`，默认 `260.0`）
   - `coastalBeachWidthM: number`（几何海岸沙滩与浅水踏浪带宽，范围 `0 ~ 120 m`，默认 `20.0`）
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
     - `bankBlendM: number`（两岸边坡过渡带宽度，`0.5 ~ 80 m`，默认 `24.0 m`）
     - `bankSlopeRatio: number`（河岸缓坡坡比，范围 `1.2 ~ 8.0`，默认 `3.4`）
     - `alluvialFanScale: number`（入海/入湖冲积扇规模倍率，范围 `0 ~ 2.5`，默认 `1.0`，`0` 为关闭）
     - `flowSpeedScale: number`（流速总体倍率，默认 `1.0`）
     - `opticalPreset: WaterOpticalPresetId`、`opticalOverride: WaterOpticalOverride | null`
   - **`kind: 'Island'`（水中沙洲/礁石岛）**：
     - `pointsXzM: [number, number][]`（最少 `3` 点，闭合样条）
     - `crestAboveWaterM: number`（高于所在水体水面的隆起高度，默认 `1.5 m`）
     - `shoreFalloffM: number`（沙洲入水缓坡宽度，默认 `10.0 m`）

---

## 3. `TerrainWorker` 水文雕刻与统一水文场生成

水文计算模块 [terrain-hydrology.ts](../../packages/engine/src/workers/terrain-hydrology.ts)、[terrain-hydrology-solvers.ts](../../packages/engine/src/workers/terrain-hydrology-solvers.ts)、冲积扇模块 [terrain-hydrology-fan.ts](../../packages/engine/src/workers/terrain-hydrology-fan.ts) 与几何辅助模块 [terrain-hydrology-geometry.ts](../../packages/engine/src/workers/terrain-hydrology-geometry.ts) 接入 [terrain-noise.ts](../../packages/engine/src/workers/terrain-noise.ts) 的 `DeterministicErosion`（第 4 阶段）之后、`GameplayCarve` / `SurfaceClassification` 与 [terrain-ecosystem.ts](../../packages/engine/src/workers/terrain-ecosystem.ts) 生态撒点之前。

### 3.1 闭合海岸线有向距离场、纯向下水文雕刻、缓坡河漫滩与入海冲积扇

1. **三段式闭合海岸线地形塑形（[terrain-noise.ts](../../packages/engine/src/workers/terrain-noise.ts)）**：
   基于扫描线多边形栅格化掩码、`computeExactEuclideanDistanceGrid` 线性时间精确欧氏距离变换与窄带亚格精修，在 $O(N)$ 时间内生成叠加双频微扰的闭合海岸线有向距离场 $d_{\text{coast}}(x,z)$（陆内 `< 0`，海外 `> 0`）：
   - **山前缓坡平原**：陆内离岸权重 $W_{\text{inland}} = \text{smootherstep}(0, W_{\text{lowland}}, -d_{\text{coast}})$ 将山脊与盆缘振幅乘以 $W_{\text{inland}}^{1.35}$（锚点显式位于距岸 `< 90 m` 的山脉链保留局部海蚀崖），使山脚自然铺开开阔草甸缓坡；
   - **几何沙滩与浅水踏浪带**：在 $|d_{\text{coast}}| \le \max(24\text{ m}, 2.2 \cdot \text{coastalBeachWidthM})$ 跨岸带内收束至 `2.5° ~ 5.5°` 涉水滩面与 `seaLevelM - 1.8 m` 浅水沙架；
   - **外海大陆架与边界安全锁底**：外侧平滑沉降至 `seaLevelM - 38 m` 以下，并在距 `±1280 m` 域边界 `90 m` 内强制锁底至 `seaLevelM - 30 m` 以下。
2. **纯向下水文雕刻、自然溢流门槛与双段式缓坡河漫滩**：
   全图水文雕刻除 `Island` 沙洲与 `AlluvialFan` 入海冲积扇允许局部向上淤积外，湖泊与河流主槽一律执行**纯向下雕刻（`Math.min(curH, targetBedY)`）**：
   - **湖盆向下雕刻与自然溢流门槛蓄水**：计算采样点到叠加多频 OpenSimplex2 微缩进闭合湖岸的有向距离 $d(x,z)$，由 `prepareContainedLake` 扫描天然最低溢流门槛约束蓄水位，湖内按 `shelfProfile` 向下雕刻并保留 `25%` 原始微起伏。
   - **河道顺坡下切与双段式复合河岸**：沿河流中心线弧长按 `2.0 m` 步长递推单调下降水面：
     $$H_{\text{water}}(s_k) = \min\!\Big(H_{\text{water}}(s_{k-1}) - S_{\min} \cdot \Delta s,\; \min(h_{\text{center}}, h_{\text{left}}, h_{\text{right}}) - h_{\text{incision}} + \Delta y(s_k)\Big)$$
     岸外过渡宽度 $W_{\text{bank}} = \max(\text{bankBlendM}, \Delta H \cdot \text{bankSlopeRatio})$ 分为近岸河漫滩浅台（归一化岸距 `0..0.35`，斜率压低至 `12% ~ 18%`）与后段余弦-三次平滑爬坡（`0.35..1.0`），将深切河谷岸坡最大局部倾角控制在 `26°` 以内；入湖与出湖口分别按高斯射流羽流与收敛势流场衔接。
3. **入海 / 入湖口冲积扇（Alluvial Fan / River Delta）**：
   当 `alluvialFanScale > 0` 且河流末端汇入启用态 `Ocean` 或 `Lake` 时，由 [terrain-hydrology-fan.ts](../../packages/engine/src/workers/terrain-hydrology-fan.ts) 将扇顶水位精确锚定至上游河道实解水面（杜绝拦河干坝断流），沿下游张开 `±52°` 弧形扇面与水下前积斜坡（Foreset），自扇顶主河槽连续不断流地分汊为多股非对称渐宽水道与细长梭形心滩沙洲，并按流速与水深自动完成空间沉积物分选（扇顶与分汊主槽 `RiverPebble` → 扇中浅滩与梭形心滩 `CoastalSand` → 扇缘前积斜坡 `SiltMud`）。
4. **泉眼顺谷最速下降自动寻路（供 Studio 单点建河调用）**：
   给定山坡任意起点 $(x_0, z_0)$，在侵蚀后高度场与 [terrain-erosion.ts](../../packages/engine/src/workers/terrain-erosion.ts) 产出的汇流累积场 `flow` 上，结合动量平滑沿最速下降方向追踪山谷谷底线，遇到已有湖泊、海平面或局部封闭洼地时停止，经 Ramer-Douglas-Peucker 简化拟合为 5~8 个节点的 `River` 配置。

### 3.2 统一水文场 `waterField513` 与岸外高程外推（消除网格锯齿岸线）

`TerrainWorker` 按当前 `domain.resolution`（默认 `769 × 769`）输出两份 `Transferable` 零拷贝水文缓冲：

1. **`waterField513: Float32Array`（`N × N × 4`）**：
   - `ch0`: `flowVx`（水平 X 向流速 `m/s`）
   - `ch1`: `flowVz`（水平 Z 向流速 `m/s`）
   - `ch2`: `dilatedWaterSurfaceY`（水面绝对世界高程）
   - `ch3`: `shoreSignedDistM`（离岸有向水平距离：水内 `< 0`，旱地 `> 0`）
2. **`waterPreset513: Uint8Array`（`N × N × 4`）**：编码四个光学水质预设的空间混合权重（或自定义覆盖插值），使溪流汇入湖泊、浑河汇入大海时水色连续渐变。

> [!IMPORTANT]
> 为在 `3.333 m` 基础网格步长下获得亚厘米级平滑岸线，Worker 对 `dilatedWaterSurfaceY` 与流速矢量向岸外高出水面旱地执行 **8 轮邻域平滑扩张外推**（仅向 `terrainY >= avgWaterY` 的上坡岸带外推，严禁跨过堤岸向低洼旱地泄漏伪水深）。GPU 与 CPU 在任意坐标 $(x,z)$ 双线性插值 `dilatedWaterSurfaceY` 后减去高精度地形高度 $H_{\text{terrain}}(x,z)$ 即可得到连续无折线锯齿的精确水深 $D = H_{\text{water}} - H_{\text{terrain}}$。

---

## 4. 七类地表与水岸沉积多材质体系（已有 + 扩展）

同时保留现有 3 层扫描级 KTX2 阵列并扩展 3 层专用水文沉积 PBR 阵列，配合丰水草甸变体与跨水线孔隙度湿润模型，消除岸边「刀割接缝」。

### 4.1 材质分层与空间分类规则

| 纹理阵列                                                                         | 层索引 / 语义             | 材质名称             | 分类驱动信号与空间分布                                                                    |
| :------------------------------------------------------------------------------- | :------------------------ | :------------------- | :---------------------------------------------------------------------------------------- |
| **已有扫描 KTX2 阵列**<br>（`2048² × 3` UASTC+Zstd，渐进流式加载不变）           | Layer `0` (`Grass`)       | **高山草甸**         | 内陆缓坡干燥植被基底                                                                      |
| 同上                                                                             | Layer `0` 变体 (`Damp`)   | **河岸丰水草甸**     | 离岸 `3.5 ~ 18 m` 地下水位毛细补给区（`moisture` 指数增益）                               |
| 同上                                                                             | Layer `1` (`DirtPath`)    | **压实泥土/道路**    | 道路约束区、平整场地与内陆裸土                                                            |
| 同上                                                                             | Layer `2` (`Rock`)        | **花岗基岩/海蚀崖**  | 高山脊线、坡度 `>= 24°` 的陡峭海岸与急流下切峡谷基岩                                      |
| **扩展水文沉积 PBR 阵列**<br>（`1024² × 3` 全 11 级 Mip，CC0 1.0 真实扫描 KTX2） | Layer `0` (`CoastalSand`) | **海岸与湖滩细沙**   | 海洋海岸、缓坡湖滩与冲积扇心滩（坡度 `< 16°`、低流速），含真实波痕细沙法线与微粗糙度      |
| 同上                                                                             | Layer `1` (`RiverPebble`) | **溪流分选鹅卵石**   | 河床主槽、浅滩涉水渡口与冲积扇扇顶分汊槽（流速 `> 0.35 m/s`），含多粒径圆润卵石与石缝砂粒 |
| 同上                                                                             | Layer `2` (`SiltMud`)     | **深湖底与静水淤泥** | 静水湖盆深处（水深 `> 1.6 m` 且流速 `< 0.25 m/s`）与冲积扇前积斜坡，低明度有机质细密底泥  |

### 4.2 真实扫描沉积贴图阵列、稀疏采样门控与物理湿润层

1. **CC0 1.0 真实扫描 KTX2 并行流式加载与物理尺度校准**：
   沉积材质阵列采用来自 [sources.md](../../assets/textures/terrain/sources.md) 登记的 CC0 1.0 真实扫描贴图，经 [convert_terrain_ktx2.sh](../../tools/asset-pipeline/convert_terrain_ktx2.sh) 离线压制为 `1024² × 3`（全 11 级 Mip、`UASTC + Zstd`）的 `terrain_sediment_albedo_array.ktx2` 与 `terrain_sediment_normal_roughness_array.ktx2`，由 [terrain-system.ts](../../packages/engine/src/rendering/terrain/terrain-system.ts) 与主地形纹理并行渐进流式加载；沉积层 `triplanarHex` 采用 `physicalSedimentScalePerM = 0.46`（约 `2.17 m` 每铺），确保清澈浅滩折射下砂砾卵石细腻真实。
2. **亚米级岸线沉积混合、逐像素水位采样与内陆零开销门控**：
   `TerrainWorker` 输出 `sediment513: Uint8Array`（`RGBA8 = [Sand, Pebble, Silt, TotalSedimentBlend]`）。[terrain-material.ts](../../packages/engine/src/rendering/terrain/terrain-material.ts) 在片元阶段逐像素采样经世界空间 FBM 域扭曲的 `sediment513` 与过滤 `-10000` 哨兵值的有效水面高程（同时将 `macro513` 与 `normals513` 经顶点 `varying` 传递，使高画质片元采样器数保持在 `<= 16` 的 Apple Metal 上限内），并叠加 3 倍频 C² 世界空间微起伏 FBM 羽化沉积边界与跨水线湿润渐变，消除网格块状锯齿；仅在 `sedBlend > 0.03` 时进入沉积分支调用 [terrain-hex-sampling.ts](../../packages/engine/src/rendering/terrain/terrain-hex-sampling.ts) 的 `triplanarHex` 六边形去平铺采样（内陆山体零额外纹理采样），并按 `perceptualCreviceHeight` 高度调制混合，使圆润鹅卵石凸出于细沙之上、基岩裂隙自然积沙。`TerrainMaterialSchema.macroSurface` 与 `shoreWetness` 同步暴露全部 7 类材质与水岸湿润参数供 Studio 实时调整。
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
   [稀疏植物群落](../rendering-and-world.md)的中心与伴生植株均要求 `terrainY - dilatedWaterSurfaceY >= 0.08 m`。按根部所在点的有符号岸距，蕨类至少退到陆侧 5 米，灌木至少 3.5 米。河湖浅水带只放圆石，主石和伴石分别检查：石心距岸小于 3.2 米，相对水面低于 0.46 米，包围盒顶部至少露出水面 0.18 米。陆地岩石的中心距岸至少为 3.2 米加上水平包围盒的半对角线长。离岸 `3.5 ~ 18 m` 注入毛细湿度增益 $\Delta m = 0.32 \exp(-d_{\text{shore}} / 10)$。
3. **实时 GPU 几何草海亚像素硬剔除（[grass-compute.ts](../../packages/engine/src/rendering/foliage/grass-compute.ts) & [foliage-direct-instancing.ts](../../packages/engine/src/rendering/foliage/foliage-direct-instancing.ts)）**：
   将草海高度采样纹理 `hTex` 从单通道 `R32Float` 升级为双通道 `RG32Float`（`R = terrainY, G = dilatedWaterSurfaceY`）。Compute 线程对每根间距 `0.31 m` 的候选草簇现场计算 `aboveWaterM = wy - waterY`：
   - `aboveWaterM < 0.08 m` 时存活概率直接归零（**水下 0 草叶**）；
   - `0.08 m <= aboveWaterM <= 0.65 m` 时将垂直缩放 `sY` 乘以 `mix(0.35, 1.0, smoothstep(0.08, 0.65, aboveWaterM))`，使岸边草丛自然矮化收边。
4. **远景草毯贴图遮蔽（[terrain-material.ts](../../packages/engine/src/rendering/terrain/terrain-material.ts)）**：
   将 `34 m` 外混入的远景草毯权重 `meadowW` 同步乘以 `smoothstep(0.08, 0.65, wPos.y - dilatedWaterSurfaceY)`，消除远景浅滩与河床的草绿染色。
