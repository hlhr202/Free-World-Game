# 物理水体渲染管线与三级波浪模拟规格

本文档说明 WebGPU 水体渲染管线挂载时序、统一 CDLOD 水面与无尽远海网格、三级 Compute 波浪/流场/涟漪模拟以及 TSL 物理光学着色的现行架构规格。水文雕刻与多材质岸带过渡见 [hydrology-and-terrain.md](./hydrology-and-terrain.md)，涉水物理与 Studio 水系编辑工作台见 [gameplay-and-studio.md](./gameplay-and-studio.md)。

---

## 1. 渲染管线插入阶段与时序契约

在 [render-pipeline.ts](../../packages/engine/src/rendering/render-pipeline.ts) 的 `PipelinePostHooks` 中挂载 `waterCompositeHook`，接入 [post-processing.ts](../../packages/engine/src/rendering/post-processing.ts) 与 [cloud-system.ts](../../packages/engine/src/rendering/clouds/cloud-system.ts) 所在的帧合成链（同时在适配器支持时按需申请 `requiredLimits.maxSampledTexturesPerShaderStage`）：

```mermaid
flowchart LR
    P1["scenePass\n不透明场景单遍 MRT\n(颜色/法线/粗糙度/速度/深度)"] --> P2["giSsrHook\n半分辨率 SSGI / GTAO\n+ 不透明表面 SSR"]
    P2 --> P3["aerialPerspectiveNode\n瑞利与米氏空气透视"]
    P3 --> P4["cloudCompositeHook\n3D 体积云光线步进与合成"]
    P4 --> P5["waterCompositeHook\n三级波浪 Compute + 水体网格绘制\n输出合并深度与水面运动速度"]
    P5 --> P6["postAaBloomHook\n无抖动时域重投影稳定 + Bloom\n+ 色彩分级 + AgX 色调映射 + FXAA"]
```

1. **折射底图完整性**：水体在 `cloudCompositeHook` 之后绘制，折射直接采样已完成直接光、4 级联阴影、云影、SSGI 与空气透视的不透明水底 HDR 颜色缓冲 `preWaterColorTex` 及只读深度 `mrt.depthNode`。
2. **天空、体积云与山林混合反射**：由于天空（含蓝天增深、太阳/月光光晕、银河星空与月亮圆盘）及 3D 体积云已合成至 `preWaterColorTex`，水面屏幕空间反射步进命中近中景时反射沿岸山体、森林与角色，未命中实体且反射方向指向屏内无遮挡天空时直接采样 `preWaterColorTex` 倒映云团、晚霞火烧云与银河；指向屏外或被前景遮挡的反射光线则无缝回退至与主天空同源的大气散射、太阳/月光光晕、烘焙银河星野及月亮圆盘倒影。
3. **时域重投影深度与真实几何速度同步**：水体 Pass 对可见水面像素写出独立水面深度与波浪位移几何的真实相机重投影屏幕速度（不含纹理平流伪速度），合成阶段将合并后的深度与 `velocity` 传入 [stabilized-traa-node.ts](../../packages/engine/src/rendering/stabilized-traa-node.ts)，确保静止相机下折射河床与岸边倒影零拖影、移动相机下高光零重影。

---

## 2. 统一视点 CDLOD 水面网格与无尽远海裙边

[water-system.ts](../../packages/engine/src/rendering/water/water-system.ts) 与 [water-mesh.ts](../../packages/engine/src/rendering/water/water-mesh.ts) 采用单套连续网格架构，彻底避免为单条河流或单个湖泊拆分独立网格所导致的交汇处破面与排序冲突：

1. **域内空块剪枝 CDLOD 水面四叉树（`[-1280, +1280] m`）**：
   - 复用 [cdlod-quadtree.ts](../../packages/engine/src/rendering/terrain/cdlod-quadtree.ts) 的共享 `32 × 32` 网格、16 套边界缝合索引缓冲与顶点连续过渡（Geomorphing），根块按 `resolveWaterRootTilesPerAxis(quadsPerAxis)` 动态派生为整数幂次对齐分块（默认 `769 × 769` 为 `3 × 3` 个 `256 × 256` 格根块），实例池默认预分配 `2048` 块并支持超限自动扩容，对含岸线节点施加 `1.48x` 细分偏置；
   - 四叉树构建阶段根据 `waterField513` 与 `heights513` 预计算各节点包围盒内的最大有效水深 `maxWaterDepthM`；若 `maxWaterDepthM <= 0`（纯旱地区块），整棵子树直接剪枝跳过，不发射任何 GPU 实例；
   - 近景（`< 40 m`）细分至约 `0.25 m` 顶点间距以承载高频风浪、平滑岸线与角色涉水涟漪，河流汇入湖泊、河口汇入大海均在同一张连续网格内平滑插值水位与波幅。
2. **域外无尽远海天际裙边（`HorizonOceanSkirt`，`±1268 m → ±24,000 m`）**：
   - 当 `TerrainRecipe.ocean.enabled === true` 时，围绕 `[-1280, +1280] m` 外边界拼接 6 圈径向指数展宽的环形海面网格（每边 `128` 段），直达大气与体积云最大视距 `24 km`；
   - 最内圈向域内微幅延伸 `12 m` 并附带平滑垂向下凹（消除 3D 波浪位移在跨级边界处的 T 型针孔裂缝），同时片元着色器在距域边界 `75..5 m` 的域尺寸无关过渡带内将域内水位、波幅衰减、水质预设、流速与水下散射连续收敛至远海渐近状态，使海岸滩涂与入海冲积扇保留完整光学，并与 `HorizonOceanSkirt` 零接缝衔接。

---

## 3. 三级多尺度波浪、河道流场与近场动态涟漪

按空间尺度将水面动态解耦为三个正交频段，分别由专用 Compute Pass 或片元节点驱动：

| 频段层级                              | 模块路径与纹理格式                                                                                                                                                                                                         | 物理模型与边界条件                                                                                                                                                                                                                                                                                                                                                                                                                      | 画质档位策略（[quality.ts](../../packages/engine/src/rendering/quality.ts)）                                                        |
| :------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| **1. 开阔湖海频谱波浪与抗摩尔纹滤波** | [water-spectrum-compute.ts](../../packages/engine/src/rendering/water/water-spectrum-compute.ts)<br>[water-surface-nodes.ts](../../packages/engine/src/rendering/water/water-surface-nodes.ts)<br>`rgba16float` 双级联纹理 | **TMA 有限水深方向性风浪谱 + LEADR 奈奎斯特滤波**：直接绑定 `VegetationProfile.wind` 全局风向与风速；`73.0 m` 主涌浪与 `13.7 m` 碎风浪双级联 Radix-2 蝶形 IFFT 实时输出 3D Choppy 位移、解析法线与雅可比行列式 $J$；片元按各向异性像素足迹 `max(\|dFdx(xz)\|, \|dFdy(xz)\|)` 对碎浪（含 `38.2° / 0.618x` 黄金角去平铺）、主涌浪与 `23.5° / 0.37x` 宏观长涌逐级衰减，并将滤除的亚像素法线方差守恒注入有效 GGX 粗糙度，彻底消除远海摩尔纹 | `high`: `256 × 256` 双级联 IFFT<br>`balanced`: `128 × 128` 双级联 IFFT<br>`low`: 4 波奈奎斯特衰减解析 Gerstner（跳过 IFFT Compute） |
| **2. 溪流定向平流与静水微澜**         | [water-surface-nodes.ts](../../packages/engine/src/rendering/water/water-surface-nodes.ts)<br>片元平滑双线性采样 `waterField513.rg`                                                                                        | **物理流速双相位 FlowMap + 各向异性行进波纹**：高流速河道自动抑制各向同性开阔风浪，按真实流速与余弦交叉淡入双相位平流，叠加顺流压缩波纹、域扭曲非对称斜向尾迹、微幅河面顶点波动及顺流断续拉丝白水；静水湖面切换至连续奈奎斯特毛细微澜（零周期块状格点）                                                                                                                                                                                 | `high / balanced / low` 全档开启                                                                                                    |
| **3. 近场角色涉水涟漪**               | [water-ripple-compute.ts](../../packages/engine/src/rendering/water/water-ripple-compute.ts)<br>`256 × 256` `rg16float`（`R=当前波高, G=上帧波高`）                                                                        | **玩家中心滑动窗口二维浅水波动方程**：覆盖玩家周围 `32 × 32 m`（分辨率 `0.125 m/格`），玩家移动整数格时环形平移窗口；每帧注入最多 16 个接触冲量源（玩家双腿、翻滚、敌人涉水、刀剑掠水、箭矢/法球落水），求解 $h^{n+1} = \gamma(2h^n - h^{n-1} + c^2 \nabla^2 h^n)$；在旱地（$D \le 0$）令波速 $c = 0$，使涟漪碰到礁石与河岸自动产生真实反射波                                                                                           | `high / balanced`: `256 × 256` 实时波动 Compute<br>`low`: 解析环形衰减波纹                                                          |

- **近岸与窄河能量自动衰减**：开阔水面 IFFT 波浪位移与法线幅度统一乘以水深及离岸风区衰减因子：
  $$A_{\text{atten}}(D, d_{\text{shore}}) = \tanh(k_0 \cdot \max(0, D)) \cdot \text{smoothstep}(0,\; 18\text{ m},\; -d_{\text{shore}})$$
  外海巨浪涌入浅滩时振幅平滑压低，狭窄山间小溪自动退化为清澈微澜，由双相位 FlowMap 主导表面细节。

---

## 4. TSL 物理水体光学着色模型

水体材质 [water-material.ts](../../packages/engine/src/rendering/water/water-material.ts)、天体光学推导 [water-celestial-optics.ts](../../packages/engine/src/rendering/water/water-celestial-optics.ts) 与光学子图 [water-optical-nodes.ts](../../packages/engine/src/rendering/water/water-optical-nodes.ts) 基于 TSL 节点图构建，所有光学系数均支持通过 Studio 选择预设或逐水体覆盖调节：

### 4.1 四套内置物理水质预设参考值

| 预设 ID          | 中文名称     | 消光系数 $\boldsymbol{\sigma}_t = (\sigma_R, \sigma_G, \sigma_B)\ [\text{m}^{-1}]$ | 悬浮散射反照率 $\mathbf{C}_{\text{scatter}}$（线性） | 典型适用水体                                           |
| :--------------- | :----------- | :--------------------------------------------------------------------------------- | :--------------------------------------------------- | :----------------------------------------------------- |
| `AlpineClear`    | **高山清泉** | `[0.42, 0.085, 0.055]`                                                             | `[0.006, 0.036, 0.048]`                              | 雪山冰斗湖、清澈深潭（浅处透明见卵石，深处呈翡翠蓝绿） |
| `MountainStream` | **林间溪流** | `[0.36, 0.11, 0.095]`                                                              | `[0.011, 0.044, 0.04]`                               | 森林溪谷、草原浅滩渡口                                 |
| `SiltyRiver`     | **冲积浑河** | `[1.15, 0.82, 0.96]`                                                               | `[0.16, 0.135, 0.075]`                               | 下游冲积宽河、湍急泥沙河道                             |
| `DeepOcean`      | **深邃外海** | `[0.48, 0.12, 0.048]`                                                              | `[0.012, 0.052, 0.098]`                              | 360° 环岛海洋与近海海湾                                |

### 4.2 核心光学计算环节与太阳/月亮双天体统一照明

1. **物理天空漫射辐照度与近场 CSM 阴影联动（杜绝夜间与阴影自发亮）**：
   - `WaterSystem` 通过 `deriveWaterCelestialOptics` 实时同步 `AtmosphereSystem.getCelestialState()` 的太阳与月亮方向、色温、照度（含月相与月亮高度角衰减）以及 `celestial.iblIntensity` 与云层遮蔽因子；无月夜间天空漫射照度精确收敛至极微弱星光量级（`< 0.0004`），在高曝光夜间绝不产生青绿自发亮。
   - `evaluateWaterNearShadowVisibilityTSL` 利用折射采样到的已完成 `CSM` 阴影着色的水底辐亮度与未遮挡期望水底漫射亮度之比派生近场软阴影因子 `nearShadowVis`，同步调制水体内部体积散射、高光、逆光 SSS、焦散与泡沫直接照明，使山体背阴面与岸边树影下的湖水自然变暗。
2. **前景深度校验折射、平滑岸线弯月面与双天体 Beer-Lambert + Henyey-Greenstein 散射**：
   - 按水面扰动法线计算屏幕折射偏移 $\mathbf{uv}_{\text{refr}}$ 并按浅水深度 `smoothstep(0, 0.45 m, bedDepthM)` 平滑衰减；读取 `mrt.depthNode` 校验若偏移点深度浅于当前水面深度（如水中角色小腿或出水礁石），立即回退至未偏移屏幕 UV，杜绝前景重影；
   - 极浅水线采用连续多倍频微起伏弯月面透明度渐变（`0 ~ 0.22 m` 柔滑入水），水体体积散射结合 Beer-Lambert 消光与归一化 Henyey-Greenstein 前向散射相函数（$g = 0.76$），对太阳与月亮双天体统一积分：白天俯视清澈透射河床卵石、逆光波峰呈清透翡翠次表面散射；满月夜晚浅水区呈现微弱冷蓝月光透射，无月时自然熄灭。
3. **联动云影与地形远影的双天体水底双层焦散（Caustics）**：
   - 由水底深度重构水底世界坐标 $\mathbf{p}_b$，沿主天体（白天太阳 / 满月夜晚月亮）方向投影两层反向慢速漂移的程序化焦散图并取色散微偏，按水底折射辐射度成比例调制增亮；
   - 乘以 [cloud-system.ts](../../packages/engine/src/rendering/clouds/cloud-system.ts) 的 `sampleCloudShadow(p_b)`、`nearShadowVis` 与 [terrain-system.ts](../../packages/engine/src/rendering/terrain/terrain-system.ts) 的 `sampleFarShadow(p_b)`，并在极浅水线（$h_d < 0.05\text{ m}$）与深水消光区双向平滑淡出（`low` 档关闭焦散）。
4. **混合反射、抗闪烁双天体碎金/碎银高光与薄浪峰逆光透射（SSS）**：
   - 采用水体真实折射率 $\text{IOR} = 1.333$（正入射菲涅耳反射率 $F_0 = 0.02$）计算粗糙度修正 Schlick Fresnel，并将波浪预滤波方差与屏幕空间法线导数方差共同注入有效粗糙度；
   - 近中景采用低通衰减微观波纹后的宏观反射法线，在屏幕深度缓冲上执行层级光线步进（`high` 档 16 步、`balanced` 档 10 步，含命中厚度软衰减与 Karis 亮度压缩）；未命中近景几何时优先采样屏内无遮挡天空缓冲倒映体积云、晚霞火烧云与银河，屏幕外或被前景遮挡的光线平滑回退至与主天空同源的物理大气散射、太阳/月光光晕、烘焙银河星野与月亮圆盘反射；
   - 太阳与月亮直接镜面高光共享基于屏幕导数方差的 **Kaplanyan 法线方差粗糙度滤波**；波峰薄脊逆光透射（SSS）受波峰陡度、雅可比收缩、近水平掠射视角与 Beer-Lambert 波长吸收双重门控（避免高空俯视或低太阳角下产生大面积周期绿斑），满月夜晚呈现清冷碎银月光反射，新月或月亮落入地平线以下时完全熄灭。
5. **三源物理泡沫与远海大气透视**：
   - 泡沫掩码由浅岸周期拍岸卷浪（$h_d < 0.42\text{ m}$）、河道急流绕石白水与外海浪尖折叠白浪（$J < J_{\text{fold}}$）合成，照明统一对太阳与月亮积分并受 `nearShadowVis` 约束；
   - 着色末尾根据水面视距评估与 `@takram/three-atmosphere` 参数同步的大气透射率与瑞利/米氏内散射，使 `24 km` 远海天际线在不同昼夜锚点与雾度下均自然融入地平线。

---

## 5. 性能预算与实时调试指标扩展

- **单帧 GPU 水体总耗时预算**：`balanced` 档（`128²` IFFT + `256²` 涟漪 + 10 步局部反射）控制在 `<= 0.85 ms`；`high` 档（`256²` IFFT + `256²` 涟漪 + 16 步局部反射 + 双层焦散）控制在 `<= 1.45 ms`。
- **`/__debug/snapshot` 运行态快照**：[runtime-sync.ts](../../packages/engine/src/core/runtime-sync.ts) 与 [live-debug-bridge.ts](../../packages/engine/src/core/live-debug-bridge.ts) 的 `LiveDebugSnapshot.water` 实时上报：`oceanEnabled`、`seaLevelM`、`waterBodyCount`、`activeWaterPatches`、`playerSubmergedDepthM`、`playerWaterFlowSpeedMps`、`playerWaterMode`（`'Dry' | 'Splash' | 'Wade' | 'SwimTread' | 'SwimMove' | 'ShoreReturn'`）以及 `activeRippleImpulses`，供自动化测试与实时性能监控核验。
