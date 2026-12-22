# 涉水物理、双模式深水交互与 Studio 水系工作台规格

本文档说明远海边界空气墙、CPU/GPU 同源水文采样、角色四阶段涉水与双模式深水机制、敌人与武器水交互以及 Studio 全功能可视化水系编辑工作台的现行架构规格。水文雕刻与多材质岸带过渡见 [hydrology-and-terrain.md](./hydrology-and-terrain.md)，水体着色与三级波浪模拟见 [rendering-and-waves.md](./rendering-and-waves.md)。

---

## 1. 远海边界空气墙与同源水文查询

1. **Rapier3D 远海边界空气墙（`WorldBoundaryAirWall`）**：
   - 在 [physics-world.ts](../../packages/engine/src/physics/physics-world.ts) 构建地形高度场碰撞体时，同步依据 `TerrainRecipe.ocean.airWallHalfExtentM`（默认 `1248.0 m`，上限按 `domainHalfExtentM - 8.0 m` 动态钳制至 `1272.0 m`）生成东、南、西、北 4 面静态长方体刚体碰撞墙（垂直范围 `Y ∈ [-150, +400] m`，厚度 `8.0 m`，归属 `COLLISION_GROUPS.STATIC_ENV`）；
   - 玩家从海滩游入近海外缘后被无形空气墙平滑阻挡，敌人与飞行投射物同样受其约束，确保任何实体不会越出高度场有效边界。
2. **CPU/GPU 同源水文采样服务（`WaterQueryService`）**：
   - [water-query.ts](../../packages/engine/src/gameplay/water/water-query.ts) 直接持有 `TerrainWorker` 传回的 `waterField513` 与 `heights513` 内存视图，并在开阔海域/湖面叠加与 GPU 一致的低频主涌浪解析项；
   - 提供零堆内存分配查询 `sampleWaterAt(x, z, elapsedSec)`，返回 `{ hasWater, surfaceY, bedY, waterDepthM, flowVx, flowVz, shoreSignedDistM }`，确保角色涉水深度、浮力平衡面与渲染水面严格一致。

---

## 2. 四阶段角色涉水与双模式深水状态机

扩展 [locomotion-fsm.ts](../../packages/engine/src/gameplay/player/locomotion-fsm.ts) 与 [gameplay.ts](../../packages/shared/src/schemas/gameplay.ts) 中的 `LocomotionConfigSchema`，新增 `'Swimming'` 运动状态与 `water` 参数配置块，同时完整支持 **浮力耐力游泳（`StaminaSwim`）** 与 **纯浅滩涉水回岸（`FordOnlyReturn`）** 两种深水玩法机制。

### 2.1 涉水淹没分级与双阈值防抖状态流转

设角色脚底世界高程为 $y_{\text{feet}}$，当前水面高程为 $H_{\text{water}}$，淹没水深为 $d_{\text{sub}} = H_{\text{water}} - y_{\text{feet}}$（角色胶囊总高 `1.8 m`）：

- **安全浅岸锚点追踪（`lastSafeShoreAnchor`）**：当角色接地且 $d_{\text{sub}} \le 0.65\text{ m}$、脚下地形坡度 $\le 38^\circ$ 时，[player-controller.ts](../../packages/engine/src/gameplay/player/player-controller.ts) 持续刷新最近安全岸点坐标与朝向。

| 阶段                  | 淹没深度 $d_{\text{sub}}$ | 物理移动与耐力规则                                                                                                                                                                                                                                                | 骨骼动作、武器约束与水交互表现                                                                        |
| :-------------------- | :------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------- |
| **1. 脚踝踏水**       | $0.02 \sim 0.35\text{ m}$ | 移速 `96%`；跳跃、翻滚与全套 7 类武器连段/瞄准全部可用                                                                                                                                                                                                            | 落脚帧与翻滚触发浅水飞溅粒子，并向近场 2D 涟漪 Compute 写入环形脉冲                                   |
| **2. 齐膝至齐腰涉水** | $0.35 \sim 1.22\text{ m}$ | **流体平方阻力**：移速随淹没比例平滑降至 `wadeMinSpeedScale`（默认 `58%`），起跳初速度降至 `75%`，翻滚耐力消耗 `+30%`；**河道顺流推力**：向 `physics.moveCharacter` 注入漂移位移 $\mathbf{v}_{\text{flow}} \cdot k_{\text{drift}} \cdot t_{\text{wade}} \Delta t$ | 全套近战与远程战斗保持可用；`Walking_A` 播放速率随涉水阻力同步放慢，角色移动持续拉出 V 字水面尾迹涟漪 |
| **3. 胸口迟滞缓冲带** | $1.22 \sim 1.38\text{ m}$ | 移速降至 `45%`，禁用地面翻滚与弓弩越肩瞄准；进入深水阈值 `1.38 m`、退回浅水阈值 `1.22 m`（`0.16 m` 迟滞窗口防止波浪起伏引起频繁收拔刀抖动）                                                                                                                       | 保持直立涉水移动，近战仍可挥砍                                                                        |
| **4. 深水区**         | $> 1.38\text{ m}$         | 按当前 `GameplayProfile.locomotion.water.deepWaterRule` 执行 **`StaminaSwim`** 或 **`FordOnlyReturn`**                                                                                                                                                            | 见下方 2.2 双模式深水规格                                                                             |

### 2.2 双模式深水机制规格

1. **模式 A — `StaminaSwim`（默认开启：阿基米德浮力踩水横渡 + 力竭冲回浅岸）**：
   - **自动收刀与拔刀恢复**：踏入 `> 1.38 m` 深水时中断当前武器动作，[kaykit-rig.ts](../../packages/engine/src/gameplay/player/kaykit-rig.ts) 将手持武器临时挂接至背部收刀挂点；游回 `<= 1.22 m` 浅滩时自动恢复原槽位持握姿态。
   - **阿基米德弹簧-阻尼浮力求解**：脱离地面吸附（关闭 Rapier `snapToGround`），按浸没体积比计算垂直加速度 $a_y = g\left(1 - \frac{V_{\text{sub}}(d_{\text{sub}})}{V_{\text{eq}}}\right) - c_d v_y$，将角色颈肩平稳托浮在动态波浪表面（平衡淹没深度 `1.32 m`），水平方向叠加顺流漂移。
   - **基于 `KayKit` 现有骨骼剪辑的泳姿合成**：
     - **原地踩水（`Treading`）**：无移动输入时播放 `0.52x` 速率 `Jump_Idle` 并叠加正弦浮沉微摇，**零耐力消耗**（暂停耐力自然回复，允许玩家停在湖心观察四周）；
     - **水面划水游动（`SwimMove / SwimSprint`）**：有方向输入时复用 `Crawling` 动作配合角色根节点仰角补偿（俯身倾角 `28°`）与头部抬头注视，拉出肩部泡沫与 V 字尾迹；常规游速 `3.8 m/s`（耗耐力 `8.0 /s`），按住 `ShiftLeft` 冲刺游速 `5.8 m/s`（耗耐力 `22.0 /s`）。
   - **力竭冲回浅岸救援（`ReturnToSafeShore`）**：深水中耐力耗尽归零时，播放 `0.65 s` 呛水挣扎大水花（`Hit_A`），随后平滑复原至 `lastSafeShoreAnchor`，扣除 `exhaustionHpPenalty`（默认 `15%` 最大生命值，保底留 `1 HP`）、恢复 `40%` 耐力并弹出 HUD 提示 `力竭被冲回岸边`。
2. **模式 B — `FordOnlyReturn`（纯浅滩涉水关卡模式，可在 Studio 随时切换）**：
   - 保留 `0.02 ~ 1.38 m` 全部涉水阻力、顺流推力与水花战斗体验；一旦角色踏入 `> 1.38 m` 深水，不进入自由游泳，立即触发 `0.45 s` 落水水花并直接调用 **`ReturnToSafeShore`** 送回 `lastSafeShoreAnchor`。

---

## 3. 敌人、武器弹道、水花粒子与相机防切面

- **骷髅守卫涉水与浅岸截停（[enemy-system.ts](../../packages/engine/src/gameplay/enemies/enemy-system.ts)）**：敌人同样查询 `WaterQueryService` 承受涉水减速与顺流推力，并向 2D 涟漪场注入尾迹；AI 追击前向探测到水深 `>= 1.25 m` 时自动沿浅岸止步，玩家可利用急流浅滩减速风筝敌人。
- **投射物与近战刀剑水交互（[projectiles.ts](../../packages/engine/src/gameplay/weapons/projectiles.ts)）**：
  - 箭矢穿过水面时激起飞溅粒子，水下段速度每秒衰减 `85%` 并加速下坠；
  - 魔法球击中水面爆开水雾并向 2D 涟漪场注入高振幅扩散波环；
  - 近战挥砍有效帧内若武器尖端世界坐标掠过水面（$|y_{\text{tip}} - H_{\text{water}}| < 0.22\text{ m}$），沿挥砍弧线实时划出动态涟漪与飞沫。
- **实例化水花粒子池（[water-splash-system.ts](../../packages/engine/src/gameplay/water/water-splash-system.ts)）**：单张程序化柔和飞沫贴图配合上限 `256` 粒子的实例化 Billboard 网格，统一渲染踏水飞沫、翻滚水幕、游动肩部泡沫与入水浪柱。
- **水面防穿帮相机约束（[camera-rig.ts](../../packages/engine/src/gameplay/camera/camera-rig.ts)）**：弹簧臂防穿墙扫描同时将 `surfaceY + 0.28 m` 作为柔性机位下界，避免相机半截切过薄水面暴露几何断面。

---

## 4. Studio UI 全量水系交互式编辑工作台

水系中的**每一项几何形状、水位、河宽、水深、流速、水质、岸滩沉积材质与涉水规则**均暴露于 `@free-world/studio` 中文工作台，通过 [document-store.ts](../../packages/shared/src/store/document-store.ts) 支持多步撤销/重做（`Ctrl+Z / Ctrl+Y`）、`F5` 试玩期临时调参（`sessionOverride` 一键写入正式草稿）及 `Ctrl+S`（`/__authoring/save`）持久化保存。

### 4.1 视口水域创建工具与 3D 双速交互手柄

在 [terrain-env-inspector.tsx](../../packages/studio/src/inspector/terrain-env-inspector.tsx) 中挂载独立折叠面板 [terrain-water-panel.tsx](../../packages/studio/src/inspector/terrain-water-panel.tsx)（「水文与海洋湖河」），并配套 [water-body-inspector.tsx](../../packages/studio/src/inspector/water-body-inspector.tsx)、[water-handles.ts](../../packages/studio/src/viewport/water-handles.ts)、[water-preview-geometry.ts](../../packages/studio/src/viewport/water-preview-geometry.ts) 及 [spline-handles.ts](../../packages/studio/src/viewport/spline-handles.ts)、[spline-mutations.ts](../../packages/studio/src/viewport/spline-mutations.ts)：

1. **环岛海洋海岸线编辑与四类水域一键创建**：
   - **环岛海洋与闭合海岸线样条**：一键开关海洋（在海岛地图与纯内陆地图间随时切换）、点击「编辑地图海岸线节点」在 3D 视口海平面高度显示闭合 Catmull-Rom 海岸线预览带与控制点球形手柄（支持拖拽改形、节点列表增删改序、`Alt + 点击线段` 插入中点以及「重置默认海岸线」）、调节海平面高度、远海空气墙半径（`160 ~ 1272 m`）、滨海缓坡平原宽度、岸线自然微扰与海岸沙滩宽度。
   - **默认水系自由改造**：默认内置的高山湖、源头溪、渡口河、湖心沙洲全部显示在水体列表中，支持点击定位聚焦、单独开关显隐、复制、重命名、拖拽改道或一键删除从零新建。
   - **四种新建工具**：
     - `+ 新增湖泊`：在视口前方生成闭合 Catmull-Rom 湖泊，或进入点击围湖模式（点击 3 点以上自动闭合拟合当地洼地水位）；
     - `+ 手绘河流`：在 3D 地面连续左键点选锚点绘制有向河道，`Enter` 或右键结束绘制；
     - `+ 泉眼顺谷自动建河`：在山坡**左键单击一个泉眼起点**，自动沿侵蚀山谷谷底寻路生成直达湖泊或大海的平滑河流样条，生成后可任意拖动节点精修；
     - `+ 水中沙洲岛`：在湖心、宽河或近海一键放置闭合隆起沙洲。
2. **3D 视口「双速反馈」手柄（消除后台 Worker 重建延迟感）**：
   - **拖拽期 `0 ms` 60+ FPS 即时预览**：
     - 移动海岸线/湖泊/沙洲控制点、上下拉动湖泊**垂直水位手柄**、或左右拉拽河流节点两侧的**河宽侧翼小手柄**时，视口立即重绘贴合水位的半透明水面或海岸带预览网格；
     - 沿河道实时滚动显示**流向与流速箭头（`>>>`）**，按实时估算流速自动变色（青蓝 `< 0.8 m/s` 平缓、琥珀 `0.8 ~ 1.8 m/s` 涉水阻力区、亮白 `> 1.8 m/s` 急流）；
     - **磁性汇流吸附**：将河流终点拖入任意湖泊内部或闭合海岸线外侧时，手柄高亮吸附并浮动提示 `已汇入：<目标水体名>`，自动对齐河口水位。
   - **停顿 `180 ms` 或松手提交事务（`commitTransaction`）**：后台 `TerrainWorker` 异步完成海岸线重构、河床缓坡下切、入海冲积扇堆积、7 类材质重分类与水下草木剔除，无卡顿热替换 GPU 纹理与 Rapier 物理高度场。
3. **视口工具栏「涉水渡口热力图」诊断开关**：
   - 扩展 [studio-toolbar.tsx](../../packages/studio/src/workbench/studio-toolbar.tsx)，编辑模式下支持一键开启水深玩法语义着色：**翠绿**（`< 0.35 m` 全速浅水）、**琥珀黄**（`0.35 ~ 1.22 m` 涉水减速战斗带）、**深红**（`> 1.38 m` 深水游泳/回岸区），方便关卡设计师直观校准战术渡口宽度与水深。

### 4.2 Studio 检查器可调参数全表

| 检查器面板位置                                                                                                                     | 可交互调整的参数项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| :--------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **地形环境 → 水文与海洋湖河**                                                                                                      | 环岛海洋启用开关、闭合海岸线节点编辑与重置、海平面高度 `seaLevelM`、空气墙边界半径 `airWallHalfExtentM`（`160 ~ 1272 m`）、滨海缓坡平原宽度 `coastalLowlandWidthM`、岸线自然微扰 `coastlineMicroPerturbM`、海岸沙滩宽度 `coastalBeachWidthM`、外海波浪倍率 `waveAmplitudeScale`、海洋水质预设与光学覆盖；内陆水体（湖/河/岛）列表新增、顺谷自动建河、显隐开关、复制与删除                                                                                                                                                                                                                                   |
| **节点 → 水体与海岸线样条编辑器**<br>（扩展 [spline-inspector.tsx](../../packages/studio/src/inspector/spline-inspector.tsx)）     | **海岸线**：闭合岸线控制点增删改序（最少 4 点，`Alt + 点击线段` 插点）、滨海缓坡/微扰/沙滩滑块与重置默认轮廓<br>**湖泊**：名称、水位模式（自动贴合洼地 / 手动指定）、水面高度、最大水深、岸架宽度、岸架剖面（缓坡沙滩/陡岸冰斗湖/阶梯浅滩）、筑坝坡比、水质预设与自定义光学滑块、控制点增删改序<br>**河流**：名称、一键反转上下游流向、汇流状态提示、最小顺流坡降、基础下切深度、两岸边坡过渡宽度 `bankBlendM`、河岸缓坡坡比 `bankSlopeRatio`、入海冲积扇规模 `alluvialFanScale`、总体流速倍率、水质预设与自定义光学滑块、**逐节点独立调节坐标 / 河道半宽 `halfWidthM` / 主槽水深 `depthM` / 局部高程微调** |
| **地形环境 → 地表材质**<br>（扩展 [terrain-material-panel.tsx](../../packages/studio/src/inspector/terrain-material-panel.tsx)）   | 已有材质（草甸、泥土、岩石、丰水草甸）与扩展沉积材质（海岸细沙、溪流鹅卵石、深湖淤泥）共 7 通道的线性颜色、粗糙度、反射率、清漆强度，以及水岸毛细湿润带宽与孔隙暗化强度                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **战斗手感 → 角色移动与涉水**<br>（扩展 [combat-player-panels.tsx](../../packages/studio/src/inspector/combat-player-panels.tsx)） | 深水规则切换（`耐力游泳 + 力竭冲回岸边` / `仅浅滩涉水（入深水即冲回岸边）`）、涉水最低移速比例、河道水流推力强度、常规游泳速度、冲刺游泳倍率、游泳每秒耐力消耗、力竭回岸扣血比例                                                                                                                                                                                                                                                                                                                                                                                                                            |
