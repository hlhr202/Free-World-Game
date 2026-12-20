# 自然语言驱动的 MapIntent、多 Region Terrain 与 Water Platform

> 最终 architecture discussion 综合稿。
>
> 本文是一份可独立评审的 architecture draft。它不是 implementation
> contract、已跟踪的 Architect proposal、schema cutover 授权、dependency
> 决策，也不授权修改 runtime code。
>
> 更新日期：2026-11-17

## 1. 执行摘要

当前项目已经具备未来由 AI 创作世界所需的正确底层基础：强类型且 closed-world
的 Terrain Recipe、确定性的 pure generation、canonical Terrain Snapshot、
Candidate/Preview/LKG lifecycle、Bevy public rendering seams、immutable promoted
artifacts，以及以 source document 而非 ECS state 作为 authoring truth 的 Editor。

这些基础是必要条件，但还不足以实现目标产品。未来目标不是“一个 Level、一张 Terrain，
再加一套独立编辑的水面材质”，而是一套自然语言驱动、以故事为导向的 World authoring
platform，其中：

- 一个 World/Map 可以包含多个空间 Region，以及多个可叠加或独立 resident 的
  Level Layer；
- `WorldIndex`拥有Map inventory/default/shared references；每个`MapIntent`是该Map的
  world-scale landform、hydrology、landmark、traversal、narrative composition、ecology
  及其相互关系的唯一上游可编辑semantic source；
- 每个 Map 只有一个全局 `HydrologyGraph`，统一拥有跨 Region 的河流、湖泊、湿地、
  瀑布和 ocean connectivity；
- 一个确定性、closed-world 的 `MapCompiler` 把 accepted intent 转换为 coherent
  `WorldPlan`、Region Terrain build request、Water recipe 以及依赖的 artifact request；
- Terrain、Water、Vegetation、道路、navigation、gameplay constraint 和 story
  diagnostics 作为一个 dependency-aware Candidate bundle 联合构建；
- Editor 可以通过自然语言、typed controls 和 gizmo 创建、调整普通 Map 内容，且不需要
  重新编译或重启 Editor；
- AI 输出始终是结构化、有界、可验证、可 Preview、可 diff 且携带 provenance 的数据；
  shipping runtime 永不调用 LLM，也不解释 prompt；
- artist 可以约束或 pin 生成特征，下一次 AI regeneration 不会覆盖已确认的人工修改；
- runtime Water 同时提供 physically based optics、art-directable profiles、按水体类型
  区分的 simulation、确定性的 gameplay query 和有界 local interaction；
- production rendering 继续建立在 Bevy `=0.19.0` 的 public `MaterialExtension`、
  `Transmissive3d`、`RenderApp` 与 `Core3d` seams 上，除非后续经过批准的 technology
  decision 修改这条 baseline。

因此，最终选择的架构是：**Natural-Language World Compiler + Terrain/Water domain
executors**。它不是一个 standalone Water plugin，也不是 runtime procedural sandbox。

当前单 Level、单 Terrain 的产品仍是该架构的有效兼容特例：

```text
1 World × 1 Map × 1 Region × 1 Level Layer
```

迁移到更大模型时，不需要放弃现有 `game-terrain`、Unified CDLOD、content pipeline、
authoring、Worker、LKG 或 artifact 原则。

## 已落地的前置契约

项目自有持久化与运行协议统一使用 canonical V1，`schema_epoch = 2` 用作 cohort、session 和 Authority 的版本校验。破坏性语义变更在停止会话后原子替换整套 V1 契约，并在同一阶段退役旧入口。支撑当前判断的是已登记的 Current／唯一 LKG、operational inventory 与 verifier。 [内容管线](../../docs/architecture/08-content-pipeline.md)

World/Map source enrollment、typed documents、semantic Preview、CAS 和 native Editor 创作验收已完成。Phase 2 交付 Region/Hydrology planning、CPU query 和 immutable Map Build review store，production 发布仍由 Phase 3A 的独立契约负责。 [Editor 架构](../../docs/architecture/09-editor-architecture.md) · [Phase 3A 入场审计](../tracks/20260911_map_production_runtime/entry-audit.md)

前置审计随项目文档精简移出工作树，可在 Git 快照 `076f9abed` 中查阅。以 `git show 076f9abed:<path>` 读取下列记录。

| 主题                        | Git 历史路径                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------- |
| Terrain Recipe 与 Snapshot  | `architect/archive/20260724_terrain_recipe_snapshot_foundation/spec.md`                             |
| Canonical V1 consolidation  | `architect/tracks/20260823_canonical_v1_v2_retirement/acceptance-audit.md`                          |
| World/Map source foundation | `architect/archive/20260823_map_intent_world_identity_foundation/acceptance-audit.md`               |
| Region/Hydrology            | `architect/tracks/20260830_hydrology_region_build_contract/acceptance-audit.md`                     |
| Water rendering spike       | `architect/tracks/20260823_water_rendering_capability_spike/performance-verdict.md`                 |
| Water native Human Reject   | `architect/tracks/20260905_water_native_capability_closure/human-disposition.md`                    |
| Water diagnostic recovery   | `architect/tracks/20260908_water_qualification_render_recovery/phase7-visual-review-and-handoff.md` |

## 2. 当前 baseline 与目标差距

### 2.1 已交付 baseline

当前 canonical architecture 已锁定以下 production facts：

- Bevy 固定为 `=0.19.0`；渲染使用 default wgpu、built-in PBR、
  `StandardMaterial` 和 public `MaterialExtension`。项目排除 direct wgpu
  abstraction、PBR fork 和 generic renderer framework。
- 当前每个 `LevelAsset` 最多包含一个 `WorldTerrainSourceV1`，由它选择一个 Recipe
  V1、Terrain Material profile、Vegetation profile 和 sole Unified CDLOD renderer。
- Terrain Recipe V1 是 closed seven-stage semantic source。一个 canonical
  `TerrainSnapshot` 拥有 accepted full-map height、surface signals、semantic weights、
  gameplay/exclusion masks、feature anchors、diagnostics、manifest 和 hashes。
- `game-terrain` 保持 pure algorithm crate；`game-world` 拥有 Candidate orchestration、
  accepted/LKG installation、collision、rendering 及 ECS/GPU derivation。
- Editor 拥有 detached source Draft、Candidate Preview、history、revision-safe
  persistence 和 explicit acceptance。generated/runtime state 永远不能替代 writable
  source。
- 在已注册 capability 内修改 content、RON 和 assets 不触发 Rust compilation。
  Worker implementation 通过 self-tested Worker generation 滚动更新；persisted
  semantics 的改变必须执行 atomic schema cutover。
- Vegetation 已证明目标 immutable offline 模式可行：accepted source 与精确 Terrain、
  family fingerprints 共同生成 promoted、runtime-read-only World Bake，并受
  Current/LKG 保护。
- current active Vegetation profile唯一拥有family identity、density、blade dimensions、
  LOD metric、quality bias与estimated cost；accepted World Bake唯一拥有placement/root
  identity，qualified dense carrier fingerprint只提供compatibility lock。

Canonical references（规范参考）：

- [`architect/tech-stack.md`](../tech-stack.md)
- [`architect/product.md`](../product.md)
- [`docs/architecture/01-overview.md`](../../docs/architecture/01-overview.md)
- [`docs/architecture/04-crate-layout.md`](../../docs/architecture/04-crate-layout.md)
- [`docs/architecture/07-runtime-flow.md`](../../docs/architecture/07-runtime-flow.md)
- [`docs/architecture/08-content-pipeline.md`](../../docs/architecture/08-content-pipeline.md)
- [`docs/architecture/09-editor-architecture.md`](../../docs/architecture/09-editor-architecture.md)

### 2.2 相对未来目标的差距

当前实现有意不提供以下能力：

- 一个 Level 中存在多于一个 Terrain domain 或 accepted Terrain Snapshot；
- default runtime对 World/Map source、Map Candidate或Region/Hydrology plan的消费；
- 把多个同时打开或 resident 的 Level document 组成一个 World；
- multi-Region runtime residency、streaming 或 floating origin；
- 全局 StoryGraph或production/runtime Hydrology authority；
- named river/lake的production Water render、bake和runtime apply；
- natural-language Scene/Map Compiler；
- 包含Water/Vegetation/navigation/gameplay的production cross-domain MapCandidateBundle；当前
  `MapBuildCandidateV1`只覆盖non-production Region/Hydrology/Terrain review contract；
- production Water renderer、Water bake、underwater path、ocean spectrum 或 Water
  gameplay query authority。

早期 Terrain foundation 已明确预留后续
`natural-language constraints + story -> SceneIntent -> closed planning ->
candidate TerrainRecipe` initiative。本文为该 initiative 选择更完整的 World 与 Water
架构。

### 2.3 兼容性声明

本文不重新解释当前 V1 bytes。现有 `WorldTerrainSourceV1`、Recipe V1、
`TerrainSnapshot`、content pipeline 和 Unified CDLOD 继续保持 canonical。已经实施的
current version policy要求future replacement把latest semantics原地定义为唯一V1，并在
replacement通过后物理退役被替代surface；不维护并行successor reader或migration path。

未来模型把当前 World 视为一个 Region，并将当前 accepted Recipe/Snapshot 适配到该
Region。在current model保持authority期间，不会引入并行的production Terrain或Water authority。

## 3. 目标

1. 允许人类用自然语言描述具有故事性的 Map，并得到受约束、可检查、可复现的
   Candidate，而不是 arbitrary code 或 opaque generated runtime state。
2. 支持多个 Map、每个 Map 多个 Terrain Region，以及多个 Level Layer，不再假设唯一
   Level 或唯一 global Terrain Snapshot。
3. 每个空间位置保留一个 authoritative surface，每个命名 Water body 保留一个
   semantic owner，同时允许存在多个 runtime/artifact shard。
4. 让河流、湖泊、海洋、湿地、瀑布、Terrain、道路、Vegetation、navigation、
   gameplay 和 story composition 消费 coherent shared semantics。
5. 在自然语言 regeneration、manual gizmo editing、Region partition、bake、runtime
   residency 和 LKG 之间保持完全稳定的 identity。
6. 普通 Terrain/Water 创建和调优不重新编译或重启 Editor。
7. 提供快速 local Preview、有界 canonical Region Candidate、后台 production bake、
   changed-set invalidation 和 cache reuse。
8. LLM 不进入 runtime，也不拥有 algorithm、renderer、filesystem、process 或
   Authority。
9. 在选定镜头和 vertical slice 范围内达到接近 RDR2 的视觉方向：物理一致的 light
   transport、强 artist directability、可信尺度、天气响应、岸线融合和稳定运动。
10. 保留 Bevy public rendering seams、sole world-camera authority、Atmosphere/IBL/Sun
    ownership 和显式 fixed quality/performance gates。
11. 为游泳、buoyancy、AI、traversal、currents 及未来 Water interaction 提供确定性的
    gameplay query，不让 GPU readback 成为 source of truth。
12. 遇到 invalid story、uphill river、broken seam、required crossing 不可达、stale
    Candidate、capability 缺失或 artifact mismatch 时 fail closed。

## 4. 非目标

- 在 shipping Game 中运行 LLM。
- 允许 LLM 生成或执行 Rust、WGSL、BSN、shell command、arbitrary expression、
  arbitrary path、plugin 或 unregistered operator。
- 把 prompt/chat transcript 作为 runtime source authority。
- 构建 general visual programming language、general DAG editor、generic renderer 或
  generic world database。
- 在第一个 Water capability track 中直接实现 infinite Terrain、World streaming 或
  floating origin。
- 允许同一表面存在两个 Terrain writer，或让 Water/Terrain 拥有彼此独立的 carve
  authority。
- 让 full-resolution GPU FFT state 成为 gameplay authority。
- 在第一个版本中于普通 Play 期间重建完整 Terrain topology。
- 求解整个 World 的 arbitrary fluid dynamics。
- 承诺通过一个 plugin、shader 或 vertical-slice track 达成完整 RDR2 production
  parity。
- 在没有后续 approved technology decision 的情况下，把 `bevy_water`、`bevy_fft`、
  renderer fork 或 custom RenderGraph 作为 production dependency。
- 用无界 generic mutation 替换既有 Editor tabs、source transaction、Worker trust
  boundary 或 Current/LKG protection。

## 5. 已确认的产品决策

讨论过程中已明确接受以下决策：

1. 未来层级为 `World/Map -> Region -> Level Layer`。
2. Region 是空间 build、artifact、cache 和 runtime residency 单元。
3. Level 是 gameplay/content layer，不再拥有整个 World Terrain 或 HydrologyGraph。
4. 多个 Region 与多个 Level Layer 可以同时 resident。
5. 一个 `HydrologyGraph` 属于一个 Map。河流可以跨 Region；连续水体不会隐式跨越不同
   Map。
6. source identity 使用 `MapId + RegionId + RegionLocalCoordinate`，未来实现
   floating origin 时不需要改变 authoring semantics。
7. `WorldIndexV1` 是World内Map inventory、default Map与shared catalog reference的
   source authority；每个独立文件中的`MapIntentV1`是该Map story/landform/traversal/
   protected-zone semantics的source authority。compiled Terrain/Water plan和artifact
   不可独立编辑。
8. manual authoring 与 AI authoring 修改同一份 typed Map Draft。
9. generated feature 支持 `PlannerOwned`、`AuthorConstrained` 和 `AuthorPinned`。
10. Agent 可以自动创建、验证和迭代 Candidate；默认情况下，persistent source
    acceptance 与 production promotion 需要 explicit human confirmation。
11. base Terrain与hydrology topology在Play期间保持static。首个production river/lake slice
    使用固定water level与baked depth/flow的static gameplay query baseline；visual flow/normal
    可以动态，但不得改变gameplay authority。tide、动态water level/current、weather coupling
    与local interaction属于后续有界能力，须先明确共享state owner和render/query parity。
12. runtime 暴露统一且确定性的 Water surface/depth/flow query contract；具体 gameplay
    feature 可由后续 track 分期启用。
13. Phase 1 story semantics优先支持landmark、journey、sightline reveal、pass、protected
    zone与approved non-hydrology relations；crossing solve与hydrology relations由后续
    Global Hydrology proposal加入。
14. 对各自已经enroll的capability，修改content、创建新的Map/Region/Level/Water body、
    调整参数以及执行Preview、undo/redo、Save和rebuild都不编译Editor；尚未enroll的future
    domain不因本决策自动成为available operation。
15. 发布 World 使用 immutable authoritative artifacts，不要求各 runtime platform 自行
    重新生成 canonical World。
16. 外部 DCC、GIS、heightmap 和 spline 未来可以通过 typed import adapter 接入，但不
    成为第二 source authority。

## 6. 术语与 semantic hierarchy（语义层级）

| Term                    | 含义                                                         | 拥有                                                                    | 不拥有                                       |
| ----------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------- | -------------------------------------------- |
| World                   | 产品层面的 Map 集合与 shared catalogs                        | Map index、shared content refs                                          | Terrain samples、runtime residency           |
| Map                     | 一个连续的 authored world space 与 story/hydrology domain    | `MapIntent`、Region index、StoryGraph、HydrologyGraph                   | GPU resources、runtime entities              |
| Region                  | Map 内有界的空间 build 与 residency 单元                     | Region bounds、boundary contract、artifact shard identity               | global river identity、Level story authority |
| Level Layer             | 叠加在 Map Region 上的 additive gameplay/content composition | Prefab、light、encounter、objective、mission-local override             | global Terrain 或 hydrology                  |
| MapIntent               | accepted editable semantic source                            | story goal、hard constraint、stable feature identity、author constraint | generated mesh、texture、ECS、GPU state      |
| WorldPlan               | 确定性且 normalized 的 compiler output                       | Region plan、resolved feature relations、build dependency graph         | independent authoring truth                  |
| HydrologyGraph          | Map-wide directed water topology                             | water body、source、reach、confluence、lake、outlet、ocean connectivity | local render tessellation                    |
| HydrologyPlanShard      | global graph 在 Region 内的 compiled view                    | local channel/lake/ocean constraint 与 exact boundary portal            | global body identity                         |
| RegionTerrainSnapshot   | 一个 Region 的 quality-independent canonical Terrain output  | height、signal、semantic、mask、anchor、manifest                        | authoring source、render LOD policy          |
| WaterArtifactShard      | immutable Region-local Water bake                            | mesh、flow、depth、shore SDF、material map、query data                  | global intent、dynamic visual state          |
| WorldGenerationManifest | 一组 accepted coherent immutable outputs                     | exact Map revision、Region generation、seam hash、artifact closure      | editable design intent                       |
| Runtime Residency       | 当前已加载的 Region/Level/artifact set                       | bounded derived state                                                   | source 或 accepted generation selection      |

## 7. Authority 与 data flow（数据流）

### 7.1 Phase 1 source flow 与 future source-to-runtime flow

Map foundation Phase 1只建立source semantic acceptance，不建立runtime publication：

```text
ActiveWorldDocument + ActiveMapDocument
  -> detached typed Draft + named history transaction
  -> CPU-only Map semantic Preview
  -> validation + normalization + semantic hash + direct changed-set
  -> bounded semantic/spatial source diff
  -> explicit source acceptance
  -> revision-guarded CAS save
```

该acceptance不生成MapCompiler output、Terrain/Water Candidate、artifact、World manifest、
Map runtime apply或Map generation Current/LKG。以下是后续successor完成后的完整平台flow：

```text
Natural language + typed hard constraints + current Map Draft
  -> model 输出 bounded MapIntentPatch
  -> schema/preflight validation
  -> detached Map Draft + named history transaction
  -> deterministic MapCompiler
     -> normalized WorldPlan
     -> StoryGraph
     -> HydrologyGraph
     -> Region dependency/build plan
     -> compiled domain recipes
  -> MapCandidateBundle
     -> Region Terrain candidates
     -> Water artifact candidates
     -> Vegetation/road/navigation/gameplay candidates
     -> story and spatial diagnostics
  -> Preview + semantic/spatial/artifact diff
  -> explicit acceptance
  -> immutable artifacts + WorldGenerationManifest
  -> Current/LKG publication
  -> runtime residency and rendering
```

### 7.2 Single-authority rules

1. `MapIntent` 是 world-scale relationship 的 editable authority。
2. shared catalogs 继续分别作为 reusable Terrain Material、Water Style、Vegetation、
   Environment 和 Gameplay profile 的 editable authority。
3. compiled recipe 是 immutable、versioned compiler output，绑定到唯一精确的
   MapIntent/compiler generation。它可以被 review，但不能在 MapIntent 旁边独立编辑。
4. Region Terrain Snapshot 是对应 Region generation 唯一 accepted height/surface
   authority。
5. 每个空间点和 surface layer 必须确定性解析到唯一 Region Terrain owner。重叠必须由
   explicit transition/overlay semantic 表达，不能产生竞争的 grounding/collider writer。
6. 每条命名河流、湖泊、湿地、瀑布链或 ocean 只有一个 `WaterBodyId`；Region shard 只是
   该 body 的 projection。
7. GPU image、mesh、FFT field、ripple grid、reflection camera、particle、page 和 ECS
   entity 都是 derived runtime state。
8. quality 和 platform packing 不得改变 semantic MapIntent 或 canonical Region
   Terrain/Water identity。
9. current active Vegetation profile唯一拥有family identity、density、blade size/height、
   LOD metric、quality bias与estimated cost；accepted World Bake唯一拥有canonical
   placement/root identity。qualified dense carrier fingerprint只是兼容锁。
10. Map foundation中的shared profile reference只引用registered identity；`no-vegetation`
    只是future compiler constraint，不写profile、runtime exclusion、World Bake placement，
    也不触发bake或promotion。未来Ecology/Map bundle若要改变这些owner，必须由独立proposal
    执行coherent canonical V1 replacement。

### 7.3 当前 Recipe 的迁移

在current model保持authority期间，Terrain Recipe V1继续作为现有Map的精确authority。未来
MapCompiler 不得把 hydrology 偷渡进 closed V1 `GameplayCarve`，也不得静默改变现有
algorithm meaning。

当前canonical V1 Region Terrain build contract显式消费`HydrologyPlanShard`，并包含
registered hydrology-conform stage：

```text
BaseLandform
-> DomainWarp
-> DirectionalMountainMask
-> MaskedRidges
-> DeterministicErosion
-> HydrologyConform
-> GameplayCarve
-> SurfaceClassification
```

该Region Terrain schema与in-place Map/Region/Hydrology replacement已经在fixed epoch 2完成。
按Canonical V1 policy，`schema_epoch`固定为`2`；future persisted/source/artifact
semantic replacement必须停止相关session，以single revision发布完整V1 closure，并在同一
phase退役旧surface。不能安装compatibility field、fallback reader、dual write或长期
migration tool。

## 8. MapIntent 契约

### 8.1 Current canonical subset 与 future full-platform envelope

Current canonical `MapIntentV1`包含Map identity、root seed、fixed coordinates/bounds、Region
frame roster、irregular MultiPolygon partition，以及closed `HydrologyIntentV1` water body、node、
reach、relation、corridor、ownership/pin和solve budget。它仍不包含EcologyIntent、Water Style、
production Water artifact或runtime residency contract。

下面的envelope是future full-platform expansion；其中Region/Hydrology部分已经canonical，其他
字段仍须由后续proposal在fixed epoch 2下原子替换V1 closure，而不是创建Map V2：

```text
MapIntentV1
  schema_version
  map_id
  root_seed
  coordinate_contract
  region_partition_policy
  world_bounds
  budgets
  landmarks[]
  narrative_regions[]
  journeys[]
  reveals[]
  traversal_constraints[]
  protected_zones[]
  landform_intents[]
  hydrology_intents[]
  ecology_intents[]
  shared_profile_refs
```

所有 collection 都必须 bounded、以 stable ID 为 key、deny unknown fields、versioned，
并在 hashing 前 normalized。不存在 arbitrary expression 或 dynamic operator name。

### 8.2 Story semantics

future full-platform story semantics目标包含：

- `LandmarkIntent`：settlement、ruin、mountain、waterfall、lake、bridge、crossing、
  camp、overlook、objective area 或其他 registered role；
- `NarrativeRegionIntent`：safe、threatening、sacred、resource-rich、secluded、
  exposed、transitional 或其他 closed role；
- `JourneyIntent`：有序 landmark/region relation、preferred travel mode、difficulty
  envelope、pacing 和 reveal constraints；
- `RevealIntent`：subject、viewer corridor、minimum visibility、occlusion 和 approach
  direction；
- `TraversalIntent`：road/pass/ford/bridge/shore corridor、slope、clearance、water
  depth 和 reachability limits；
- `ProtectedZoneIntent`：no carve、no water、no vegetation、no structure 或其他明确
  constraint；
- `source_of`、`passes_near`、`flows_into`、`visible_from`、`separates`、
  `connects`、`crossed_by`、`inside` 等 typed relations。

Phase 1只纳入settlement、ruin、mountain、camp、overlook、objective area、bridge、pass等
approved non-hydrology roles，以及`passes_near`、`visible_from`、`separates`、`connects`、
`inside`等approved non-hydrology relations。lake、waterfall、ford/shore/water-depth、
`source_of`、`flows_into`与`crossed_by`在Hydrology successor前不进入persisted schema。

Quest scripting 继续由 Level 拥有。MapIntent 描述 Level 可以通过 stable semantic ID
引用的空间与 narrative conditions。

### 8.3 HydrologyIntent

`HydrologyIntentV1` 描述目标和约束，而不是 render geometry：

- stable Water body/reach identity；
- body type：river、tributary、lake、wetland、waterfall chain、coastline、ocean 或
  registered future type；
- required source、confluence、basin、outlet、ocean-boundary、crossing 与 waterfall
  relations；
- required/preferred corridor 以及 avoidance/protected region；
- water-level、discharge、gradient、width、depth、flow-speed、navigability、
  seasonality 和 turbidity envelope；
- story role、landmark binding、journey crossing 和 reveal condition；
- Water Style profile reference；
- edit ownership 与 explicit constraint anchors；
- deterministic seed 和 bounded planning budget。

compiler 负责派生 centerline、shore curve、channel cross-section、lake polygon、ocean
coverage、flow field、depth field 和 Region shard。

### 8.4 AI/manual round trip

每个 generated feature 或 segment 具有唯一 ownership mode：

| Mode                | compiler 自由度                                                            | 典型用途                                |
| ------------------- | -------------------------------------------------------------------------- | --------------------------------------- |
| `PlannerOwned`      | 可在 accepted intent 与 budget 内重新规划                                  | 未签署的次级 tributary 或 natural ridge |
| `AuthorConstrained` | 必须满足 explicit anchor、corridor、envelope 和 exclusion                  | 村庄附近主河、mountain pass、lake shore |
| `AuthorPinned`      | exact accepted control geometry/semantic relation 保持固定，直到明确 unpin | hero shoreline、古桥河段、已签署 vista  |

Inspector 或 gizmo edit 永不修改 derived mesh/texture bytes。它们在自然语言操作使用的同一
detached Map Draft 中，创建或更新 typed anchor、corridor、envelope、pin 和 profile
reference。

generated spline 只有通过 explicit `Promote To Constraint` 或 `Pin Segment` operation
才能成为人工 durable control。之后 regeneration 保留已提升的 semantic control，只重建
unpinned surroundings。

## 9. 确定性 MapCompiler 与自然语言入口

MapCompiler是model-independent的确定性编译链，不以LLM adapter存在为前提。Phase 2的
Region/Hydrology/Terrain Map Build是当前起点；Phase 3扩展production domain outputs，Phase 6A
负责story/traversal satisfaction与bounded repair。自然语言adapter只产生同一typed patch，
可在Phase 2能力上先行验证，不依赖Phase 5或完整Phase 6A；不支持的请求必须显式报告。

### 9.1 Trust boundary

model 是不可信的 semantic proposal producer。它只能针对精确 current source revision
和已声明 registry/capability identity 返回 strict、bounded `MapIntentPatch` DTO。

它不能：

- 写 source file、asset、artifact、manifest、Current/LKG pointer 或 ECS；
- 选择 filesystem path 或 external process；
- 输出 code、shader text、BSN、arbitrary expression 或 unknown operator；
- 安装 dependency、plugin、toolchain 或 capability；
- 绕过 schema、semantic、gameplay、budget、Preview、diff 或 acceptance；
- 在默认 policy 下 accept 或 promote production content。

如果产品选择保留 prompt/response，可以把它作为 bounded authoring provenance；它不是
runtime input，且只有 normalized accepted MapIntent patch 能影响 canonical hash。

### 9.2 Full-platform compilation flow

以下是完整目标flow，不表示这些步骤必须等到一个最终compiler track才实现。model DTO处理属于
可选入口；typed/manual input从相同validation/normalization边界进入。每个successor只增加自己
注册的deterministic operators、dependencies和validation，不复制独立的domain planner。

```text
1. Parse model DTO
2. Validate registry, schema, source revision and bounds
3. Resolve aliases to stable semantic IDs
4. Normalize units, coordinates, relations and seeds
5. Solve hard spatial/gameplay constraints
6. Plan macro landform and Region partition
7. Solve global hydrology
8. Plan journeys, crossings, landmarks, reveals and ecology dependencies
9. Produce deterministic Region/domain build requests
10. Build changed candidates and diagnostics
11. Compare story satisfaction, geometry, artifacts and budgets
12. Publish immutable Preview completion to the Editor main thread
```

LLM 不执行 Terrain 或 Water algorithm。registered pure Rust algorithms 和 offline
bakers 执行 compiler 的 normalized plan。

### 9.3 Story conflict policy

Gameplay 和 physical constraints 是 hard blockers。当 narrative request 无法在不违反
reachability、protected area、slope、water flow、boundary、memory 或 performance
limit 的条件下实现时，系统报告为 unsatisfied，不得静默删改。

稳定 diagnostics 示例：

```text
map.story.reveal.occluded
map.journey.required_crossing_unreachable
map.landmark.protected_zone_conflict
hydrology.reach.uphill_segment
hydrology.lake.missing_outlet
hydrology.portal.seam_mismatch
hydrology.discharge.width_envelope_conflict
terrain.hydrology.carve_budget_exceeded
water.body.style_profile_missing
world.candidate.generation_incoherent
```

compiler 不得为通过 validation 而静默丢弃 requested story beat，或移动 pinned feature。
在对应solver尚未交付时，schema-valid或source-accepted不等于story-satisfied；unsupported
constraint必须明确显示为未验证，并阻止声称满足该constraint的production qualification。

## 10. World、Region、Level 与坐标体系

### 10.1 Region ownership

一个 Map 包含 stable `RegionIndex`。每个 Region 拥有：

- stable `RegionId`；
- bounds 和 coordinate transform；
- neighboring Region identities 和 boundary topology；
- build 与 residency budgets；
- exact source/compiler dependencies；
- Terrain Snapshot identity；
- Water/Vegetation/navigation artifact shard identities；
- boundary/halo 和 seam contracts；
- 通过 World manifest 表达的 Current/LKG generation state。

Phase 2首个canonical实现使用bounded irregular MultiPolygon，支持multiple components与
holes，并要求exact integer geometry、完整Map coverage和每点唯一surface owner。regular
grid与quadtree属于后续可另行提案的partition representation；任何representation都不得改变
WaterBody、landmark、journey或story identity。

### 10.2 One surface owner, many Regions

允许存在多个 Terrain Region，但不允许同一位置出现多个 Terrain authority。

Region index 必须把每个 Map-space point 确定性解析到唯一 Terrain surface owner。
explicit cave、interior、bridge 或 layered geometry 属于 Prefab/Level content，或后续
registered surface-layer semantics；它们不能意外建立第二套 ground-height authority。

当前 Unified CDLOD 可以从一个 full-map provider 演进为多个 resident Region provider，
同时保留一个 world-camera selection、一个 unified LOD coordinator、shared quality
policy、shared budgets，以及每个位置唯一可见 Terrain surface。每个 Region 不得独立争夺
camera、transition、memory 或 primitive budget。

### 10.3 Coordinate contract

persistent authoring identity在Map foundation Phase 1已选择：

```text
MapCoordinateV1
  map_id
  region_id
  local_position_mm: [i64; 3]
```

Map bounds与Region-local bounds使用bounded `i64` millimeter fixed-point；Region frame
只允许axis-aligned translation。surface ownership、neighbor、portal、seam与halo已经由
canonical Region/Hydrology pure contracts定义；rotation、scale和GIS projection仍不属于
source。runtime根据active world origin派生Bevy `f32 Transform`；该projection不进入durable
hash，也不得反向写回source。未来
floating-origin system可以改变projection，而无需重写MapIntent、Water body、story
anchor、Region artifact或Level reference。

当前 `TerrainDomainV1 { origin_xz_m: Vec2, extent_m, resolution, Clamp }` 不会被
静默复用为永久 multi-Region source coordinate 或 seam contract。

### 10.4 Level Layer

Level Layer 引用一个 Map 及 stable semantic object/Region。它可以拥有：

- Prefab instance 和 local light；
- gameplay spawn、encounter、objective、trigger 和 mission content；
- Level-local story binding 和 explicit bounded override；
- interior 或 portal content；
- policy 允许的 accepted Environment/Gameplay profile selection。

它不拥有：

- Map-wide Terrain 或 HydrologyGraph；
- duplicate Water body source；
- Region Terrain Snapshot 或 production Water bake；
- global settlement/road/river identity；
- runtime residency decision。

多个 Level Layer 可以 additively loaded 到同一组 resident Region 上。stable identity 和
explicit layer precedence 必须防止两个 Layer 静默拥有同一个 gameplay source object。

## 11. 全局 Hydrology 与跨 Region continuity

### 11.1 Graph model

每个 Map 只有一个 `HydrologyGraph`，它是 directed semantic graph：

```text
HydrologyNode
  Source
  Confluence
  LakeBasin
  Wetland
  Waterfall
  Outlet
  OceanBoundary
  CrossingConstraint

HydrologyEdge
  RiverReach
  Overflow
  Canal
  UndergroundConnection
```

Hydrology/Region track已将上述全部node与edge实现为closed topology vocabulary；该结果只覆盖
typed source、planning、Candidate与CPU query contract，不表示production Water、runtime
residency或gameplay authority已实现。

一条河跨越三个 Region 时，仍保持一个 `WaterBodyId`，并拥有多个 stable reach 和
artifact-shard identities。

### 11.2 耦合但无环的 compilation

Terrain 与 Water 不得独立修改彼此。MapCompiler 拥有 bounded coupled planning
sequence：

```text
MapIntent constraints
  -> preliminary macro landform plan
  -> global watershed/reach/basin/outlet solve
  -> immutable candidate HydrologyPlan
  -> Region Terrain build with HydrologyConform
  -> bounded erosion, gameplay carve and classification
  -> water-level/flow/depth/shore derivation
  -> cross-Region and story validation
  -> final coherent candidate
```

如果 final Terrain 使 required downhill flow、basin capacity、crossing 或 outlet
constraint 失效，Candidate 必须被拒绝，或在 publication 前由 bounded compiler loop
重新规划。runtime Water 永不 carve accepted Terrain；post-hoc erosion flow 也不能自行
发明 story river authority。

### 11.3 HydrologyPortal

每个跨 Region boundary 的 reach 都生成 exact `HydrologyPortalV1`，至少包含：

- Map、Region pair、body、reach 和 portal identities；
- boundary coordinate 与 orientation；
- water-surface 和 riverbed elevation；
- discharge、flow direction 和 speed envelope；
- width、depth 和 cross-section envelope；
- material/turbidity continuity class；
- canonical seam samples 和 hash；
- upstream/downstream generation dependencies；
- required Terrain/Water/Vegetation halo。

两侧 Region Candidate 必须派生完全相同的 portal values。mismatch 会拒绝整个 World
Candidate。local edge clamp 不是合法的 river seam policy。

### 11.4 Lake 与 ocean

跨 Region boundary 的 lake 只有一个 water level、basin、body identity、outlet policy
和 query authority。每个 Region 只存储 local shore、depth、mesh 和 residency shard。

ocean 是一个 Map-wide body，拥有 local geometry/simulation/render pages。sea level、
tide phase 和 deep-water spectrum 是 shared effective state；local shore depth、
current、foam、interaction 和 caustics 继续由 Region 派生。

### 11.5 Dependency invalidation

修改 upstream reach 时，只 invalidates 受影响的 reach graph、downstream water-level/
discharge dependencies、相交 Region halos，以及对应 Terrain/Water/Vegetation/
navigation/story outputs。无关 mountain range 或独立 basin 不重建。

sea level、Map coordinate scale、Region partition 或 root hydrology policy 等 global
change 可以有意 invalidate 大量 Region。Editor 必须在 Candidate construction 前展示
该 impact。

## 12. Candidate、Artifact 与 LKG 模型

当前 source enrollment 和 Tree／Vegetation 各自维护 Current／唯一 LKG。Phase 3A 的 Map
production selection 已通过隔离生命周期验证，默认关卡的 genesis publication 仍待验收。
普通 Map save 或 inventory CRUD 只修改相应 source。以下多 Region manifest 是后续平台设计。
[内容管线](../../docs/architecture/08-content-pipeline.md)

### 12.1 MapCandidateBundle

一次 Map source transaction 生成一个 `MapCandidateBundle`：

```text
MapCandidateBundle
  source MapIntent revision/hash
  compiler generation and registry identity
  WorldPlan hash
  StoryGraph and HydrologyGraph hashes
  changed semantic IDs
  affected Regions and coherent switch groups
  Region Terrain candidates
  Water artifact candidates
  dependent Vegetation/navigation/Level diagnostics
  validation and budget results
  Preview manifest
```

Terrain、Water、Vegetation、道路和 story consequence 是该 bundle 内的 derived
domains，而不是可能 partial success 的多个独立 source transaction。

### 12.2 WorldGenerationManifest

Region artifact 是 immutable 且可复用的。atomic publication 选择 coherent manifest，
而不是改写所有 artifact bytes：

```text
WorldGenerationManifest
  map_id
  accepted MapIntent revision/hash
  compiler/toolchain/registry identity
  WorldPlan/StoryGraph/HydrologyGraph hashes
  RegionId -> RegionGenerationManifest
  WaterBodyId -> shard closure
  cross-Region portal and seam hashes
  shared profile/artifact dependencies
  qualification and approval identity
```

Current 与且仅一个 LKG 继续受到保护。failed、stale、mismatched 或 partially built
Region 永不替换 accepted manifest。

Phase 3A 的最小 publication/runtime 契约覆盖单 Map、单 Region、单 Level，已在隔离环境验证
startup、artifact reader、atomic switch 与 rollback。Phase 3B 将 Water 及其 Terrain／Vegetation／query
依赖加入同一闭包。Phase 4 沿用该 Authority 扩展 resident 数量。 [Phase 3A 规格](../tracks/20260911_map_production_runtime/spec.md)

### 12.3 Coherent switch group

当 independent Region 的 dependency 和 seam hash 仍有效时，可以复用旧 accepted
generation。由 changed Terrain seam、HydrologyPortal、shared lake level 或其他 hard
dependency 连接的 Region 组成一个 coherent switch group，不能暴露混合且不兼容的
generation。

### 12.4 Offline outputs

production Water bake 可以输出：

- geometry-only GLB 或其他 approved geometry artifact；
- KTX2 flow、depth、shore-distance/SDF、foam/material 及 optional caustic maps；
- deterministic coarse gameplay query data；
- portal/seam record 和 halo metadata；
- body/reach/shard manifest 与 exact source/tool hashes。

Terrain 与 Vegetation 继续保持各自 canonical artifact contract。generated output 永不
成为 editable RON field，也不生成 per-page/per-entity source row。

## 13. Editor 与 Agent authoring 体验

### 13.1 普通编辑不重新编译 Editor

Map foundation完成后，以下Phase 1 registered data operations不得编译或重启Editor：

- create、duplicate、display-rename、delete和switch Map；
- 编辑approved landmark、narrative region、journey、reveal、non-hydrology traversal、
  protected zone、landform、Region identity/frame和shared reference；
- add/delete/move approved anchor、corridor、relation以及pin/unpin；
- typed patch、semantic Preview、accept、undo/redo、Save和reload。

Hydrology/Region track已把以下操作加入当前registered no-recompile data surface：

- 编辑irregular Region MultiPolygon、river/lake/wetland/waterfall/ocean topology、corridor、
  relation、ownership与pin；
- Map Build、Cancel、Persist、Reopen与Diff non-production Candidate。

以下仍是future registered capabilities的目标；只有对应schema/capability另行enroll后，才能
成为no-recompile data operation：

- 创建或删除Level Layer以及production Water artifact；
- 修改Water presentation、Terrain或Environment operator/profile参数；
- Production Bake、qualification、promotion或runtime apply request；
- 使用现有 compiler/operator registry 重新生成受影响 Region。

以下属于 capability 或 semantic change，必须遵循已经实施的fixed-epoch、stopped-session、
single-revision canonical V1 replacement规则：

- 新增 MapIntent node/relation/operator/body kind；
- 修改 schema、DTO、capability registry、artifact meaning 或 Authority；
- 修改 compiler/solver 的 Rust implementation；
- 修改 WGSL 或 material binding；
- 引入新的 external tool 或 production artifact format。

### 13.2 三种 build 含义

Editor UI 应使用明确术语，不能把所有操作都称为“compile”：

1. **Native Build**：Rust/Editor/Worker implementation build；普通 content edit 不触发。
2. **Map Build**：确定性的 semantic planning 和 Candidate generation；支持 incremental
   与 background execution。
3. **Production Bake**：full-resolution immutable artifact 与 qualification；异步执行，
   不阻塞后续 Draft 编辑。

### 13.3 Preview tiers

| Tier                           | 用途                                                 | 典型工作                                                                  | Authority                                                        |
| ------------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Phase 1 Map Semantic Preview   | source semantic feedback                             | parse、validate、normalize、hash、direct changed-set、bounded source diff | human-gated source acceptance，不是runtime/artifact authority    |
| Future Session Preview         | immediate look development                           | Water optical/style/wind/quality override                                 | 仅 process-local                                                 |
| Future Interactive Map Preview | 快速 spatial feedback                                | changed anchor、corridor、local Water/Terrain proxy                       | 永不作为 accepted production                                     |
| Current Map Build Candidate    | 完整、确定性的 affected-Region non-production result | Region Terrain Snapshot、Hydrology query、portal/seam、完整 validation    | 可以进入immutable review store；不是Production/runtime authority |
| Future Production Bake         | immutable release artifact                           | KTX2/GLB/pages/qualification                                              | 由 Authority-gated promotion 发布                                |

Interactive Preview 必须使用相同 registered semantic operators，只能采用 explicit
reduced-resolution/budget policy。它不能成为具有不同视觉语义的 fallback generator，也
不能被提升为 canonical output。

暂定 interaction targets：

- profile/session look change：在下一次 resolved frame 可见；
- typed patch schema/preflight：接近 immediate；
- affected local spatial Preview：当前开发机目标 `<= 2s`，支持 cancellation 和 stale
  result rejection；
- representative canonical single-Region build：在 Region size/budget 允许时，延续
  当前 Terrain `<= 3s` 的方向；
- production bake：异步、可报告 progress，且不阻塞继续编辑 Draft。

这些数字只是 proposal input，不是 accepted performance baseline。

### 13.4 Incremental changed-set

```text
MapIntentPatch
  -> changed stable semantic IDs
  -> dependency graph walk
  -> affected hydrology reaches/basins
  -> affected Regions + halos
  -> affected Terrain/Water/Vegetation/navigation/story outputs
  -> cache hits/misses and estimated cost
```

Editor 在 expensive execution 前展示 impact。local ford edit 不得重建整个 ocean；
global sea-level edit 必须如实报告其巨大 affected closure。

### 13.5 Document 与 UI placement

Map foundation Phase 1增加一个`ActiveWorldDocument`和一个`ActiveMapDocument`，并保留
独立的existing `ActiveLevelDocument`。每个Map使用MapId-derived独立文件；World document
拥有bounded inventory CRUD transaction。多个open/resident Level Layer、Level-to-Map
binding与layer precedence属于后续proposal。source identity和selection不依赖Entity或
collection index，也不把source World与runtime Level authority合并。

现有六个 tab 足以承载新功能：

- **Object**：selected landmark、anchor、crossing、reach、lake、Region 或 Level object
  及其 semantic relations；
- **Material**：Terrain Material 与 Water Style 的 physical/art parameters；
- **World**：Map、Region partition、hydrology、traversal、story relations、shared
  profile references、build/accept/bake actions；
- **Look Dev**：Environment、time、weather 和 shared appearance context；
- **Session**：quality、wind/weather/tide evaluation、freeze、solo、A/B 和 capture
  controls；
- **Diagnostics**：intent satisfaction、dependency impact、Candidate/LKG、Region
  seams、Water body、LOD、capability、performance 和 artifact state。

Phase 1的World tab必须用明确section、label、provenance与owner badge区分
`WorldIndexV1 Source`和`Runtime World/Level`；semantic Preview/accepted source不得显示为
runtime applied。Phase 1 document-first hierarchy为：

```text
WorldIndexV1 Source
  Maps
    <active Map>
      Story & Landmarks
      Regions
      Traversal
      Protected Zones

Runtime World/Level
  <existing Level facts>
```

以下是future full-platform conceptual hierarchy，不是Phase 1 delivered UI：

```text
World
  Maps
    <Map>
      Story & Landmarks
      Hydrology
        Rivers
        Lakes & Wetlands
        Ocean & Coastline
      Regions
        <Region>
          Terrain
          Water Shards
          Build Status
      Level Layers
        <Level>
      Generated Runtime
        Terrain aggregate
        Water aggregate
        Vegetation aggregate
```

generated page、tile、mesh primitive、particle、reflection camera、ripple cell 和
artifact file 继续只提供 aggregate diagnostics，不生成 editable rows。

### 13.6 Worker boundary

当前Worker保留specialized CPU-only Map semantic Preview descriptor。它执行
parse、validate、normalize、semantic hash、direct changed-set和bounded diff，显式声明
`production_reader = None`、no Authority operation、no Candidate/Bake output；World只有
transport-neutral content kind，没有Worker descriptor或handler。

独立registered `map-build` capability已经执行deterministic Region/Hydrology/Terrain Candidate
build和review-store handoff，但不得扩大或重新解释semantic Preview descriptor。future
MapCompiler/model adapter仍须另行proposal。Worker接收immutable typed input并返回immutable
completion；它不拥有Bevy `World`、Editor document、GPU resource、Current/LKG pointer、source
file或最终apply action。

Editor main thread 在安装 Preview 或开放 acceptance 前，必须验证 correlation、source
revision、Worker generation、registry、dependency hash、diagnostics 和 artifact
manifest。

production Water/World baking 与 promotion 使用 explicit pipeline/Authority workflow。
production Game/Editor closure 不依赖 offline baker 或 external process。

## 14. Water authoring 与物理模型

### 14.1 分离 hydrology 与 presentation

Hydrology 定义水在哪里、connectivity、level、depth/flow envelope、crossing 和 story/
gameplay meaning。`WaterStyleProfile` 定义 reusable optical、wave、foam、caustic 和
effect presentation。

Water Style 永远不能移动河流或改变 lake outlet；hydrology edit 也不能静默发明 color
或 wave preset。

### 14.2 Physical controls

完整平台建议使用以下physically meaningful inputs；它们不是全部归Water Style所有：

- IOR：固定为或严格限制在 water 的 `1.333` 附近，除非未来明确引入非水材质；
- wavelength-dependent absorption/attenuation；
- scattering、turbidity 和 suspended-particle class；
- depth 与 bottom influence；
- wind speed、direction、fetch、gravity 和 current；
- body scale、slope、discharge 和 flow speed；
- tide/water-level 与 weather coupling；
- foam generation/decay 和 wet-shore duration。

level、discharge、depth与flow envelope继续由Hydrology拥有；optical/effect参数由Water Style
拥有；wind/weather输入消费既有Environment authority。任何跨域effective state必须按14.4统一
解析，不能通过style或session override绕过hydrology/query约束。

### 14.3 Bounded art controls

artist 获得有界 override，而不是以“蓝色 + alpha”为主要模型：

- tint bias 和 saturation envelope；
- roughness 和 specular lobe shaping；
- macro wave、chop 和 micro-normal gain；
- foam width、intensity、persistence 和 breakup；
- refraction、reflection 和 caustic gain；
- shore wetness/darkening response；
- spray/debris/particle density；
- body-specific preset 和 Level/session look override。

所有 control 都应展示 unit、range、provenance、source/session layer、quality impact，
以及它需要 Map Build、Region Candidate、Production Bake，还是只需 runtime resolution。

### 14.4 Runtime Water State 边界

Phase 3B首版以accepted Hydrology和baked query data定义固定的level、depth与flow；允许动态
visual advection，但不引入gameplay-affecting tide、weather water-level变化或shallow-water
coupling。用于grounding、crossing和underwater判定的surface保持同一baseline；visual deviation
须在已验收的parity tolerance内，不允许quality tier改变query truth。

后续dynamic capability由`game-world`的world-level Water coordinator唯一解析body-wide
effective state，消费accepted Hydrology、registered dynamic policy及既有Environment输入。
所有resident shards、CPU queries和render extraction必须消费同一state identity与simulation
time；Water Style不拥有第二套水位或流速，session look override不能影响shipping gameplay。

启用前必须声明baked shore/depth/query数据的有效变化范围、跨Region同步与load/reload规则。
超出范围的request必须显式拒绝，或经Map Build/Bake产生并批准新的closure；不得静默限幅、
继续使用失效shore数据或runtime carve Terrain。具体dynamic policy与持久化契约由独立proposal
决定，不由本draft新增source字段。

## 15. 按 Water body 类型划分 geometry 与 simulation

### 15.1 River

- Global semantics：directed reach、source、confluence、outlet、discharge、story
  relations、crossing 和 navigation class。
- Geometry：compiler-derived spline/ribbon，结合 authored width/depth cross-section
  envelope 与 exact Region portal seam。
- Bake：flow map、channel depth、shore SDF、material/foam mask 和 coarse query field。
- Surface：dual-phase advected normal/detail、flow-aligned roughness/foam、debris
  advection 和 bounded displacement。
- Interaction：只在 actor、boat、obstacle 或 hero shot 附近启用 local shallow-water/
  ripple domain。

Valve dual-phase flow-map technique 是降低周期性 pulsing、同时通过低分辨率 artist/
compiler field advect detail 的主要参考。

### 15.2 Lake

- Global semantics：basin、water level、inflow、outlet/overflow、shore story role 和
  navigability。
- Geometry：compiler-derived polygon/shoreline 与多个 Region shard，共享唯一 body
  level。
- Surface：low-amplitude Gerstner 或 low-band spectrum，加 local ripple。
- Effects：depth/shore absorption、wet bank、只在 wind/obstacle 合理处产生 foam，hero
  lake 可选择 planar reflection。

### 15.3 Ocean 与 coastline

- Global semantics：Map ocean body、coastline relation、sea level、tide 和
  navigability。
- Geometry：与 Map Region 协调的 bounded resident ring/patch set 和单一 horizon
  policy；初版不依赖 global clipmap 或 floating origin。
- High simulation：参考 Tessendorf/JONSWAP practice 的三到四个 spectral scale band，
  bounded chop 与 Jacobian/breaking indicator。
- Low/Medium fallback：deterministic Gerstner bands 和 scrolling normals。
- Near shore：depth/flow/foam transition、local shallow-water interaction、spray 和
  wake。
- Far ocean：IBL、sun glint、low-frequency displacement 和 horizon proxy，不执行昂贵
  local interaction。

### 15.4 Waterfall、rapid、wake 与 discontinuity

continuous height/flow field 拥有主体 Water body。particle、ribbon、decal、spray
volume 和 local simulation 只处理 discontinuity：

- waterfall 和 plunging water；
- breaking wave 与 shoreline impact；
- actor/boat splash 和 wake；
- obstacle displacement foam；
- mist 和 spray。

particle 不得成为 authoritative river 或 ocean representation。

### 15.5 Gameplay query

所有 gameplay 使用一个确定性 contract：

```text
WaterSurfaceQueryV1(map_coordinate, evaluation_time)
  -> MapId
  -> WaterBodyId
  -> HydrologyReachId (optional)
  -> surface_height
  -> surface_normal
  -> horizontal_velocity
  -> depth
  -> body/flow/navigation tags
  -> accepted world/region generation
```

CPU evaluation 使用 baked fields 加 deterministic low-frequency river/lake/ocean
functions。fine GPU FFT、micro-normal、foam 和 local particle 保持 visual，除非另一个
approved gameplay feature 注册了 bounded coupling。

这是future full-platform接口示意。Phase 3B先交付static query baseline；启用动态query前必须
将14.4的effective-state identity与simulation time纳入query context和结果provenance，不能
仅凭`evaluation_time`假定weather/session/body state一致。Phase 2 Candidate CPU query仍不
属于shipping authority。

这避免 full GPU readback authority，并支持 swimming、buoyancy、AI、crossing cost、
current force、underwater state、deterministic tests 以及未来 replay/networking。

## 16. Bevy 渲染架构

### 16.1 Ecosystem 结论

没有任何已评估的 official/community package 能提供完整目标：

- Bevy 官方 SSR Water example 证明了 public
  `ExtendedMaterial<StandardMaterial, Extension>` surface 和 layered moving
  normals，但不是 production Hydrology/Water Platform。
- `bevy_water` 当前面向 Bevy 0.18，并明确缺少 depth、mask、underwater volume 和
  interaction。它只能作为 algorithm/example reference，不能作为 compatible
  dependency。
- `bevy_fft` 当前提供有价值的 Bevy 0.19 GPU FFT/ocean/shallow-water building
  blocks，但仍是 component 而非完整 renderer；其 custom render graph 接线与当前
  project guardrail 冲突。

production 方向：只使用 project public Bevy seams 实现所需 algorithms；不引入
generic Water 或 renderer framework。

### 16.2 Surface material 与 pass

初始 production candidate：

```text
ExtendedMaterial<StandardMaterial, WaterSurfaceExtension>
```

建议的 Bevy 0.19 behavior：

- base `opaque_render_method = Forward`；
- base `alpha_mode = Opaque`；
- base `specular_transmission > 0`，使 Bevy 将 material 放入 `Transmissive3d`，
  位于 opaque 之后、ordinary transparent 之前；
- camera `ScreenSpaceTransmission.steps = 1` 起步；
- extension `enable_prepass() = false`，让 prepass 保留背景 Terrain/scene depth，
  而不是写入 Water surface depth；
- extension `enable_shadows() = false`，使 displaced Water 不进入 shadow caster
  path；Water 仍在 surface shader 中接收 shared Sun/PBR/IBL lighting；
- 初版使用一个 bounded transmission sample 加 scene depth 驱动 refraction 和
  depth-dependent absorption。

即使 High opaque-world SSR 选择 Deferred，Water 仍应使用 Forward。Bevy deferred
`MaterialExtension` 可以在 lighting 前修改 PBR input，但不适合 final scene-color/
depth optical composition；built-in SSR 也仅是 screen-space，只能反射屏幕内内容。

### 16.3 Optical composition

Water shader 组合：

1. geometric normal 与 multi-scale normal；
2. physically based Fresnel/specular response；
3. Atmosphere/environment IBL；
4. optional bounded planar geometry reflection；
5. 从 opaque transmission texture 采样的 screen-space refraction；
6. background depth 减 Water-surface depth；
7. Beer-Lambert absorption 与 bounded scattering/turbidity；
8. bottom/shore influence 与 wet bank；
9. flow/shore/displacement foam；
10. Sun 和 local light response；
11. optional caustic/effect terms。

Water optical transparency 不是 ordinary alpha blending。opaque alpha 加 dedicated
transmissive phase，可以避免大型 Water body 进入普通 transparent sorting。

### 16.4 Reflection hierarchy

Reflection 在所有 resident body 之间做 global resolution：

1. 每个 quality tier 都有 Atmosphere/environment IBL。
2. High 可以把一个 bounded planar reflection 分配给 dominant visible hero lake/river
   plane。
3. 现有 Bevy SSR 继续作为 eligible opaque-world reflection 的 High
   characterization path；它不是 Water 唯一 reflection source。
4. ocean 和 non-hero body 使用 IBL、sun glint 与 bounded approximation。

planar reflection camera 是 derived runtime state，拥有 explicit `Reflection` role。
它不能成为 selected main World camera，不参与 gameplay/editor camera ownership，排除
Water 以防 recursion，并消费一个 global resolution/update budget，而不是每个 Level/
body 各建一个 camera。

初版 planar reflection 只渲染 bounded geometry。sky/cloud reflection 来自 shared
Atmosphere/IBL state，不执行第二次完整 cloud raymarch。这能保留当前 unique
world-camera/cloud ownership，并避免体积云成本翻倍。

### 16.5 Core3d integration

现有 cloud implementation 已使用 public `RenderApp/Core3d` systems，插入 opaque 与
transparent 之间。Water 必须明确排序所需 transmission preparation、optional planar
target、compute wave update、surface draw、underwater composition 与 diagnostic
markers，使其与既有 cloud 和 Bevy transmission 工作一致。

Water spike已用source-level contracts固定这一public-seam候选顺序，但native runner在首个
capture前失败，因此未证明WGSL compilation、Transmissive3d placement、Cloud/Water pixels或
pass execution。后续production proposal必须以fresh native evidence完成该证明；仍不得创建
generic custom RenderGraph或direct wgpu abstraction。

### 16.6 Bevy 0.19.0 prepass 风险

Bevy 0.19.0 在 custom prepass shader 读取 material bindings 时存在已知 regression；
问题来自 depth-only prepass optimization，并在 0.19.0 之后修复。初版禁用 Water
prepass，既符合需要背景 depth 的 optical model，也规避 pinned version 的该路径。

未来 engine upgrade、Water motion-vector solution、shadow participation 或 custom
prepass 都是独立 characterization decision。Water TAA ghosting 与 motion-vector
quality 必须保留为 explicit visual risks，不能隐瞒。

### 16.7 Compute simulation

High ocean FFT 与 local shallow-water/ripple compute 应复用 project public RenderApp
scheduling pattern 和 bounded extracted resources。CPU/main world 拥有 accepted
configuration 与 stable body/page identity；GPU buffer/texture 保持 derived。

缺失 compute/storage/texture capability 时，只 safe-disables 对应 simulation/effect，
并报告 typed fallback；不得创建第二套 Water、Terrain、lighting 或 camera authority。

## 17. Quality resolution 与全局 budgets

### 17.1 独立 resolved axes

一个 `WaterQualityResolution` 消费 global runtime quality、Reflection quality、body
importance、distance/coverage、platform capability 和 fixed budgets，然后分别解析：

- geometry/LOD；
- optics/refraction；
- simulation；
- reflection；
- foam/caustics/particles/underwater effects；
- interaction/query update cadence。

source profile 不编码 runtime hardware fallback。第一个版本没有 automatic adaptive
scaler。

### 17.2 建议 tiers

| Tier            | Geometry/simulation                                                            | Optics                                     | Reflection/effects                                                                               |
| --------------- | ------------------------------------------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Low             | baked/static body geometry、Gerstner/dual normals、coarse flow                 | IBL 加 bounded depth tint/absorption       | 无 planar、无 local shallow-water、bounded shore foam                                            |
| Medium/Balanced | displaced river/lake/ocean surface、depth refraction、local hero ripple budget | Beer-Lambert depth、shore/bottom influence | IBL；planar 在独立测量前关闭；bounded foam/caustics                                              |
| High            | spectral ocean、更高 surface LOD、wake/local interaction                       | 更高 optical/normal/foam quality           | 一个 global hero planar budget、现有 opaque-world SSR characterization、underwater/spray effects |

RDR2 本身将 Water、Reflection、Refraction 和 wave-related quality 分开，因此应采用
resolved multi-axis policy，而不是一个 overloaded Water enum。

### 17.3 当前 performance constraint

Water spike 的历史 QHD Apple Metal 记录显示，Balanced SSR active increment 为 `3.245 ms`，超过当时固定的 `3.000 ms` 门槛。后续 Water native qualification 以 Human Reject 结束，当前仍无可采用的 Water 性能预算。Dense Grass 已有独立 GPU 回归基线。 [Phase 3A 入场审计](../tracks/20260911_map_production_runtime/entry-audit.md)

- Medium Water 不得假设 SSR 或 planar reflection 可承受；
- 不得把其他 engine/presentation 的 Water budget 直接作为本项目 acceptance；
- capability spike 和每个 production phase 都必须执行 fixed water-off/on QHD Metal
  comparison，记录完整 GPU windows、cadence health、CPU、可获取时的 RSS/VRAM 及 pass
  markers；
- Far Cry 5 presentation 约两毫秒级的历史总成本只可作为 architecture evidence，不能
  作为可迁移 hardware budget；
- failure 保留较低 resolved feature 或 LKG，并报告 exact fixed policy；measurement
  期间不得静默 adaptive quality。

## 18. Validation 与 diagnostics（诊断）

### 18.1 Source 与 semantic validation

- supported schema 和 registry identity；
- stable unique Map/Region/Level/feature/body/reach IDs；
- finite values、units、ranges 和 coordinate domains；
- bounded collection、graph depth、solve time 和 memory；
- valid references 和 relation types；
- 不允许 arbitrary path/code/expression/operator；
- Map/Region coverage 与每个 point 唯一 surface owner；
- profile/catalog availability；
- edit ownership/pin consistency。

### 18.2 Story 与 gameplay validation

- required journey 和 spawn/objective reachability；
- required crossing 存在，且 depth/slope 合法；
- protected-zone preservation；
- landmark spacing 与 relation satisfaction；
- requested reveal visibility 和 approach corridor；
- 不静默丢失 narrative goal；
- hard constraint 优先时输出 explicit unsatisfied-intent diagnostics。

### 18.3 Hydrology validation

- 除 registered basin/overflow cycle 外，surface reach flow 必须 directed acyclic；
- 不允许超过 tolerance 的 uphill reach；
- source、confluence、basin、outlet 和 ocean connectivity；
- 每个 lake 只有一个 level，并拥有 valid basin capacity/outlet policy；
- width/depth/discharge/velocity envelope consistency；
- Terrain channel/basin agreement；
- exact portal 和 halo seam equality；
- shore/depth/flow field continuity；
- 不允许 duplicate WaterBody owner 或 orphan shard。

### 18.4 Candidate 与 artifact validation

- exact MapIntent/compiler/plan/profile/tool fingerprints；
- canonical Region Terrain finite/bounded values；
- playable visual/collision/query parity；
- Water query 与 rendered low-frequency surface parity；
- complete artifact closure 和 manifest hashes；
- 必要时执行 KTX2/GLB/format/budget/actual-load qualification；
- stale/cancelled/foreign completion rejection；
- coherent switch-group 与 Current/LKG integrity；
- changed seam 处不得混用 Terrain/Water/Vegetation generation。

### 18.5 Runtime/render diagnostics

diagnostics 只暴露 bounded aggregate，不生成 unbounded per-sample/per-particle/per-page
rows：

- accepted Map/World generation 和 Region residency；
- body/reach/shard counts 与 visible importance selection；
- LOD/simulation/reflection/effect resolution 和 provenance；
- planar reflection owner、resolution、update cadence 和 recursion exclusion；
- transmission/depth/IBL/SSR/capability readiness 与 fallback；
- FFT/ripple/interaction pages 和 bounded work queues；
- 可获取的 CPU/GPU/pass/cadence/memory facts；
- query generation 和 stale/mismatch status；
- Candidate/LKG/bake/fingerprint 和 seam diagnostics。

Agent Debug Live V1 当前具有固定 domain/operation surface。Water 初始通过 internal
diagnostics、Editor aggregate status 以及 performance/E2E markers 暴露。first-class
live Water domain 必须成为 separately versioned API decision，不能静默扩展 V1。

## 19. Repository ownership 与 dependency direction（依赖方向）

以下记录当前Map foundation加Hydrology/Region implementation ownership与future target
ownership；明确标记future的项不表示当前已实现。选定方案扩展现有pillars，不引入generic
World framework。

### 19.1 Foundation 与 content

#### `game-content-schema`

- 当前拥有World/Map/Region/Level Layer与semantic branded identities、fixed-point coordinates、
  irregular MultiPolygon、Hydrology intent/plan identity和transport-neutral DTO；Level Layer仍只有
  identity primitive。
- future successor可以在证明边界后增加World-generation/artifact identities和hashes。
- 已完成的canonical V1 policy固定`schema_epoch = 2`与current `schema_major = 1`。
- 保持独立于 Bevy、Editor、renderer、LLM provider、filesystem 和 transport
  implementation。

#### `game-content-core`

- 当前拥有pure WorldIndex/MapIntent validation、normalization、canonical hashing、typed patch、
  changed-set/source diff、Map Build orchestration、incremental invalidation和Candidate review/store。
- future successor可以增加natural-language compiler dependency planning，但不得重新解释semantic
  Preview为Candidate或runtime apply。
- 不调用 model、不构建 GPU data，也不 apply Editor/World change。

#### `game-content`

- 当前拥有`WorldIndexV1`与Region/Hydrology `MapIntentV1`的typed RON representation、registered
  roots、strict reference和Editor-only loading。
- Level Layer source、Water Style与Ecology source属于future successor。
- 永不序列化 generated Terrain/Water mesh、texture、page、handle、Entity 或 runtime
  residency。

### 19.2 Pure logic

#### `game-region`

- 该pure crate拥有bounded irregular MultiPolygon normalization、
  exact coverage、唯一surface owner、neighbor、boundary、generic seam/halo与Region dependency
  primitives。
- 不依赖 Bevy/ECS、Editor、renderer、AssetServer、model provider、filesystem、Worker
  implementation或runtime camera。

#### `game-hydrology`

- 该pure crate拥有Water body/node/reach identity、normalized
  `HydrologyGraph`/`HydrologyPlan`、Region shard、hydrology portal、dependency propagation和
  deterministic Candidate CPU query。
- 它依赖`game-region`提供的generic topology，但不得复制Region ownership或形成crate cycle；
  不依赖Bevy/ECS、Editor、renderer、AssetServer、filesystem或model provider。

global Region/Hydrology graph边界由上述两个available focused crates独立拥有，而不是generic
`game-map` framework。

#### existing `game-terrain`

- 继续拥有 pure Terrain Recipe/Snapshot/CDLOD，并拥有default-off Region Terrain build与
  `HydrologyConform` algorithms。
- 只通过 versioned pure build request 消费 normalized hydrology shard；永不调用
  MapCompiler、LLM、Editor 或 Water renderer。

#### proposed `game-water`

- 提供 pure Water body/reach/query/LOD/simulation-policy contracts。
- 拥有 deterministic CPU low-frequency evaluation、body classification、gameplay
  query math 和 pure validation。
- 不依赖 Bevy/ECS、Editor、AssetServer 或 baker。

### 19.3 Build-time

#### `game-worker` 中的 Map semantic Preview与Map Build capabilities

- specialized descriptor只执行parse、validate、normalize、hash、direct changed-set和bounded
  diff，`production_reader = None`，无Authority operation、World handler、Candidate或Bake output。
- immutable completion绑定exact source/working revision、semantic hash、generation、registry与
  correlation，并只由Editor main thread安装。
- 独立`map-build` descriptor执行deterministic Region/Hydrology/Terrain Candidate build、
  cancellation与registered store handoff；它没有Production reader、Authority或runtime apply。

#### future `game-worker` natural-language MapCompiler capability

- 消费 exact MapIntent 和 registered catalogs/constraints。
- 执行 model-independent deterministic planning 和 changed Candidate build。
- 如果后续采用 model invocation，它必须是 bounded Editor/build-time adapter，只向同一
  compiler 生成 DTO；不能进入 pure logic。
- 通过 existing Worker APIs 发布 immutable completion。

#### `game-map-baker`

- 负责 Phase 3A 的离线 Terrain payload、兼容 World Bake 与 immutable Map production manifest。Terrain 算法仍由 `game-terrain` 持有，World Bake 由 `game-vegetation-baker` 生成。

#### proposed `game-water-baker`

- 作为 offline deterministic Water artifact Candidate producer。
- 消费 exact accepted/candidate Map plan、Region Terrain Snapshot、Water Style/profile
  identity 和 toolchain。
- 永不进入 production Game/Editor closure。

#### existing `game-worker-authority`

- 负责 Map production qualification、receipt-bound publication、Current／唯一 LKG 与 rollback。Water 交付时沿用该发布 owner。

### 19.4 Runtime 与 rendering

#### `game-world`

- 发行默认关卡仍从 Level 读取 Terrain。Phase 3A 的 Map-bound runtime 已能解析 selection、验证 artifact 闭包，并在同一 generation 安装 Terrain／collision／grounding／Vegetation。默认启用等待 Phase 8。
- 后续扩展由 `game-world` 继续负责多 Region／Level residency、generation apply、Terrain／Water／Vegetation coherence、ECS、physics 和 render adaptation。
- future successor拥有一个world-level Water runtime coordinator，而不是每个Level一个，并
  以read-only方式消费promoted artifacts；该coordinator也是future body-wide dynamic effective
  state的唯一resolver，供所有shards、query和render extraction共同消费。

#### optional proposed `game-water-render`

- 只有在 baker/Preview/runtime 都确实需要一个 stable shared boundary 时，才拥有 public
  Bevy Water mesh attributes、material/shader/texture-loader contract。
- 不得成为 renderer framework，也不依赖 Editor/baker。

#### `game-editor`

- current implementation拥有`ActiveWorldDocument`、`ActiveMapDocument`和独立
  `ActiveMapCandidateReviewStateV1`，保留`ActiveLevelDocument`，并拥有typed MapIntent
  authoring adapters、history、semantic Preview/diff、Candidate Build/Cancel/Persist/Reopen/Diff
  presentation和explicit source acceptance。
- Authoring V1继续恰好八个public transport operations；World/Map能力通过closed typed
  targets/events扩展，不增加第二listener、discovery transport或generic property mutation。
  当前40个typed events与8个transport operations是两个不同cardinality；catalog冻结exact
  event count、stable ordering与target-event pairing。
- Phase 3A 已实现 Map binding、production provenance 和显式 runtime refresh，实际默认关卡的 native Editor 交互仍待验收。自然语言请求与多域 compiler impact 由后续阶段交付。
- 永不从 worker thread apply Worker completion，也不把 raw ECS/Reflect state 变成
  source。

### 19.5 Dependency principles

```text
foundation schema
  -> pure content/map/terrain/water logic
  -> CPU-only Worker and offline bakers

typed accepted content/artifacts
  -> game-world runtime adapters
  -> public Bevy renderer/physics

game-editor
  -> existing runtime + explicit authoring/Worker adapters

production game/editor
  -X-> offline baker / LLM provider / arbitrary process / external tool
```

## 20. 分阶段交付策略

工作应拆分为多个独立tracked proposals。Phase 0-2保留历史编号和实际交付；后续先证明最小
source-to-runtime闭环，再扩展resident规模、story能力与视觉质量。下列future阶段是建议的
proposal边界，不是已批准implementation contract，也不因本文更新自动启动。

production主线为`Phase 2 -> 2.5 -> 3A -> 3B -> 4`；Phase 5按具体feature依赖独立分期。
Phase 6A/6B保留compiler方向编号，但不是必须排在Phase 5之后的串行末站：确定性domain
编译随各阶段增量交付，story solver和自然语言入口分别按自身依赖推进。

### Phase 0 至 Phase 2.5

| 阶段                                                 | 已验证结果与仍适用的限制                                                                                                                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 0 · Water Rendering Capability Spike           | 验证了 source-neutral Bevy 接入和自动化契约。原 native matrix 停在首个 readiness gate。                                                                                                      |
| 前置 · Canonical V1 Contract Consolidation           | 固定 epoch 2，并完成 V1-only replacement 和旧 operational surface 退役。                                                                                                                     |
| Phase 1 · MapIntent And World Identity Foundation    | 交付 typed World／Map source、毫米坐标、inventory、CAS 与 semantic Preview，native 创作流程获验收。                                                                                          |
| Phase 2 · Global Hydrology And Region Build Contract | 交付 bounded irregular MultiPolygon 分区、全局水文规划、HydrologyConform、CPU query 及不可变 review store。验收含单 Region `≤3 s` 和三 Region coherent build `≤10 s` 的代表性 CPU workload。 |
| Phase 2.5 · Water Native Capability Closure          | 完成固定 native packet，以 Human Reject 结束。Water 专属 GPU attribution、planar 消费和 Ocean cadence 仍缺合格证据，未建立 Water 预算。                                                      |
| Phase 2.5 后续 · Water Qualification Render Recovery | 已完成诊断交接，结论为 `CONTRACT_READY_GPU_DELTA_PENDING`。应用帧边界仍缺 target submission lifecycle，production Water 仍需新的合格 native 证据与人工判定。                                 |

### Phase 3A：Minimal Map Production And Runtime Foundation（in progress）

以 `1 Map × 1 Region × 1 Level` 交付首个 Terrain 与 Vegetation production generation。Phase 1–7 已完成契约、离线生产、发布生命周期、runtime／Editor 接入和隔离演练。默认关卡仍由 Level 拥有 Terrain。 [实施计划](../tracks/20260911_map_production_runtime/plan.md)

剩余出口为 Phase 8 完成 exact candidate qualification、人工验收、default cutover 与最终 lifecycle 验证，以及 Phase 9 完成验收审计和交接。Phase 3B 在同一 manifest、Authority 和 runtime root 上加入 Water。 [Phase 3A 规格](../tracks/20260911_map_production_runtime/spec.md)

### Phase 3B：River And Lake Production Vertical Slice（proposed）

入口要求 Phase 3A production/runtime 验收完成，以及覆盖拟交付 River/Lake 能力的新 Water native disposition。

- 增量扩展现有deterministic Map Build，交付spline/cross-section/lake-basin几何与
  flow/depth/shore/material bake；不等待自然语言adapter或完整story compiler；
- 将Water artifact schema/writer、fixed-level CPU query、render/query parity与必要的
  Terrain/Vegetation exclusions、rebake和coherent promotion/LKG纳入同一closure；
- 交付minimum qualified optics、visual flow和shore treatment，以及typed Editor controls、
  impact diff、Preview、source acceptance、Bake与promotion；
- 使用一个Region内一条river流入一个lake的可玩fixture，证明人工编辑后从source到Game
  restart加载同一generation，collision/query与render一致，失败保留旧generation；
- 固定water level与baked depth/flow；不要求dynamic tide、shallow-water、buoyancy、swimming、
  boat/wake、caustics、hero planar或完整story/navigation求解，未支持项不能标成PASS。

出口：首个完整river/lake authoring-to-runtime闭环。高级optics与interaction可在此后单独
提案，不阻塞baseline；当前Hydrology crossing/protected constraints仍须验证，不能以尚未
交付完整story solver为由绕过已有hard blockers。

### Phase 4：Multi-Level And Runtime Region Residency（proposed）

- 扩展Phase 3A已建立的Map/runtime root和Level binding，不首次建立publication authority；
- multiple open/resident Level Layers；
- multiple resident Region Terrain/Water providers，在 unified LOD/camera/quality/
  budget coordination 下运行；
- 将已有atomic generation transition扩展到cross-Region coherent switch groups，并验证
  irregular Region render/collider ownership、portal/query continuity和跨边界traversal；
- 对新增Level Layer precedence与residency semantics另行执行必要的canonical replacement；
  保持Phase 3A的1×1 default内容可直接表达，不引入adapter。

本 Phase 不自动授权 large-world streaming 或 floating origin；它们必须利用已建立的
Region/coordinate semantics，分别形成经过测量的 proposal。

### Phase 5：Ocean、Underwater And Interaction High（proposed feature tracks）

这是独立feature proposals的集合，不是一个all-or-nothing gate，也不是自然语言入口的前置。
各proposal声明对Phase 3B或Phase 4的具体依赖；跨Region ocean pages依赖Phase 4，单Region
optical/interaction能力不因编号被迫等待全部multi-Level工作。

- multi-band spectral High ocean 与 Low/Medium fallback；
- coastline 和 ocean Region pages；
- wake、foam、breaking indicator、spray 和 selected local simulation；
- underwater optical/effect path；
- global reflection 和 interaction budget resolution；
- native visual/performance qualification。

任何改变gameplay surface/depth/flow的dynamic feature必须先交付14.4的effective-state
authority、bake validity envelope和query/render一致性，再启用tide/weather/local coupling。

### Phase 6A：Deterministic Story And Traversal Compilation（proposed）

以Phase 2 Map Build为基础，可先做pure planning；需要production geometry/query验证的出口
消费Phase 3B或相应domain artifact，不依赖LLM或Phase 5：

- 明确负责landmark/journey/reveal/traversal的spatial satisfaction、reachability diagnostics、
  dependency planning与bounded repair，不把这些职责推给model adapter；
- 先以typed/manual fixtures证明preserved pins、protected zones、required crossings与
  unsatisfied-intent diagnostics，再开放对应natural-language能力；
- 逐项声明支持的travel mode、geometry/query inputs、hard constraints和solver budgets；
  unsupported和unsatisfied不得混为已验证成功；
- road生成、production navigation、Ecology与更广泛gameplay synthesis分别需要明确的domain
  producer、artifact、qualification和proposal owner；此阶段不通过泛称“coherent bundle”
  默认为它们交付。需要这些能力的story fixture在依赖交付前保持unsupported/blocker。

出口：选定story/traversal子集无需prompt/provider即可确定性编译和验证；后续domain扩展沿同一
依赖链增量接入，不在各renderer/baker中形成第二planner。

### Phase 6B：Bounded Natural-Language Authoring Adapter（proposed parallel track）

- model/provider adapter 与 pure compiler 分离；
- strict structured output 和 prompt-injection tests；
- 对Phase 2已支持的typed patches先做prompt-to-Draft、semantic/Candidate diff、pin preservation
  与human approval验证；不要求Phase 3-5完成，不新增未注册solver或production authority；
- adapter只能提出bounded patch/retry，physical/story repair由确定性compiler拥有；复杂
  story/traversal请求依赖Phase 6A及其明确domain capabilities，不能由LLM声称已满足；
- prompt-to-MapIntent fixtures 和 human sign-off；
- 不存在 runtime LLM 或 arbitrary code/path surface。

出口：证明自然语言到现有typed authoring的产品价值、可控性和失败体验。随着compiler能力增加
扩展fixtures；accepted source始终能脱离prompt/provider rebuild，不将High Water视觉质量作为
authoring adapter验收前置。

## 21. Acceptance strategy（验收策略）

本章完整平台fixtures按交付阶段分配，不要求每个successor重做尚未实现的全部矩阵。

| 阶段                               | 必须证明的出口                                                                                                   | 不得推断为已完成                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Phase 2（completed）               | tracked 20条criteria、deterministic Candidate、CPU query、store和authoring                                       | production/runtime Water或Map publication                                    |
| Phase 2.5（completed with Reject） | 完整fixed native packet、truthful failed gates、Human Reject与remediation contract；native prerequisite仍blocked | production Water、healthy measurements、ocean/underwater或任何feature budget |
| Phase 3A                           | 单Map/Region/Level的production writer/reader、restart、switch/rollback与dependency isolation                     | Water render或multi-Region residency                                         |
| Phase 3B                           | 单Region river-to-lake完整编辑/发布/重启闭环，Terrain/Water/query/Vegetation coherence                           | dynamic gameplay Water、完整story/navigation或High effects                   |
| Phase 4                            | 多Region river/lake render/query/collider continuity、additive Levels与coherent switch                           | streaming、floating origin或production ocean                                 |
| Phase 5各feature                   | 各自native visual/performance gate；dynamic feature还须state/bake-validity/query parity                          | 其他未启用feature                                                            |
| Phase 6A                           | typed story/traversal fixtures、bounded solve、pins与unsatisfied diagnostics                                     | 未注册road/navigation/Ecology generation                                     |
| Phase 6B                           | 已支持patch的prompt-to-Draft、diff、approval、provider-independent rebuild                                       | schema-valid等于完整story-satisfied                                          |

### 21.0 已完成的 Map foundation 验收

Phase 1 的 19 项验收覆盖 Map 专属 World／Object／Diagnostics、Hierarchy、切换、source/runtime provenance 和 native Preview／accept／save／reload。当前 Phase 3A 另行验证 production binding、published/runtime provenance 和刷新。验收记录见前置契约的 Git 历史索引与 [Phase 3A 验收矩阵](../tracks/20260911_map_production_runtime/acceptance-matrix.md)。

### 21.1 Future natural-language 与 editing fixtures

Phase 6B首批fixtures只覆盖Phase 2已注册能力，要求source/Candidate provenance与unsupported
request反馈清晰。以下是需要Phase 6A及对应production domains的完整平台fixture，不是早期
adapter的最低门槛；依赖尚未交付时不能把source acceptance记录成完整空间目标PASS。

representative prompt必须编译为stable、inspectable semantics。例如：

> 一条河从北部山地发源，绕过废弃村庄，在古桥处变得危险，在村庄南侧留下可供骑马
> 通过的浅滩，最后流入东南湖泊。把村庄附近河段移到东侧时，必须保留北部峡谷、南部
> 湖泊、古桥，以及西岸可以布置营地的空间。

Acceptance 验证：

- local regeneration 后 river/body/reach/landmark IDs 保持稳定；
- explicit anchor、protected region、crossing 和 story relation 正确；
- 只重建 affected Region/dependency closure；
- manual pin 在后续 Agent request 后仍然保留；
- invalid geometry 返回 structured unsatisfied intent；
- Preview/diff 展示 Terrain、Water、Vegetation、road 和 Level consequences；
- accepted source 在没有 prompt text 或 provider availability 时仍可 rebuild。

### 21.2 Multi-Region 与 multi-Level fixtures

Phase 4必须覆盖下列river/lake、Level和generation场景；ocean/effective tide项属于Phase 5
对应feature。Phase 2已有pure portal/query证据不能替代runtime render/collider/residency验收。

- 一条 river 跨越至少三个 Region，并保持 exact portal/query/render continuity；
- 一个 lake 跨 Region boundary，只有一个 water level/body identity；
- 一个 ocean 在同一 body/effective tide 下暴露多个 resident shard；
- 两个 additive Level Layer 引用同一 Map/Regions，不 duplicate Terrain/Water source；
- Region load/unload 不改变 stable point 的 semantic identity 或 gameplay query；
- incompatible new/old seam generation 不能同时 resident；
- 当前1×1 default Level必须由同一canonical V1 contract直接表达，不安装compatibility adapter。

### 21.3 Visual matrix

完整平台目标矩阵如下，各proposal在实施前冻结其适用cells、fixed quality与预算，未实现cell
标为not supported而非PASS。Phase 2.5仍执行spike规定的完整fixed recipe，不以本节分期缩减。

```text
river / lake / ocean
× noon / sunset / night / rain / storm
× near / medium / horizon / grazing angle / underwater
× Low / Medium / High
```

Phase 3B最低覆盖river/lake的near/medium/grazing angle、noon/sunset/night和其启用的Low/Medium
配置，检查shore、depth、flow、IBL、temporal stability与query parity。rain/storm耦合、ocean
horizon、underwater、High simulation、planar与local interaction由启用这些能力的Phase 5
proposal验收；若前一阶段提前启用某feature，该阶段必须同时承担其完整相关gate。

出现以下问题时 review 必须拒绝：

- Region/body seam；
- shore gap 或 depth halo；
- 明显周期性 normal/flow pulsing；
- foam swimming 或与 shore 分离的 foam；
- reflection 消失且没有稳定 IBL fallback；
- reflection recursion 或错误 camera ownership；
- Water color 与 depth/turbidity 无关；
- TAA ghost trail、unstable specular aliasing 或 horizon discontinuity；
- Water/Terrain/collider/query disagreement；
- style change 改变 source hydrology。

### 21.4 Automated invariants

- schema、bounds、stable IDs、references 和 closed registry；
- MapIntent normalization 与 hash stability；
- planning 的 determinism，不受 traversal/scheduling 影响；
- changed-set 和 cache-key locality；
- story/gameplay conflict 与 unsatisfied-intent codes；
- hydrology flow、basin、outlet、discharge 和 portal seams；
- Terrain/Water/Vegetation generation coherence；
- CPU analytic/query fixtures 与 shader low-frequency parity tolerance；
- stale/cancelled/foreign Candidate 和 LKG behavior；
- immutable artifact 与 World manifest closure；
- camera selection、Reflection role、non-recursion 和 capability fallback；
- 初始 Bevy 0.19 path 中 Water 不进入 prepass/shadow；
- production runtime closure 不包含 LLM/provider/baker/Editor dependency；
- 不存在 arbitrary path/code/process/schema escape。

### 21.5 Performance 与 resources

每个阶段在实现前冻结所启用feature的fixed workload和预算，以下是按feature分配的检查集合，
不是首个river/lake slice必须实现全部高级效果的要求。未取得健康native evidence不能建立或
放宽production budget；CPU Map Build通过不代表runtime frame budget通过。

- fixed final binary、QHD viewport、camera traces、Environment 和 quality；
- water-off/on CPU、GPU、cadence、RSS/VRAM 和 pass-marker comparison；
- steady 与 rapid camera traversal，覆盖 Region/Water LOD transition；
- ocean horizon、hero lake planar 和 river interaction cases；
- Editor patch/preflight、local Preview、cancellation 和 stale-result latency；
- Region canonical build time、peak memory 和 artifact size；
- changed-set 证明 local edit 不构建 unrelated Regions；
- GPU window 或 capability facts 不可用时 fail closed。

任何 external engine 的 millisecond result 都不能成为本项目 acceptance budget。

## 22. Risks 与 mitigations（风险与缓解措施）

### 22.1 MapIntent 变成 unbounded language

Mitigation：typed、versioned、closed semantic nodes/relations；explicit budgets；无
expression 或 unknown operator；只执行 pure registered algorithms。

### 22.2 AI 与 manual edit 相互覆盖

Mitigation：一个 detached Map Draft、stable IDs、named history、explicit edit
ownership、constraint/pin、Preview/diff，且不直接编辑 derived geometry。

### 22.3 出现两个 authoring authorities

Mitigation：MapIntent 拥有 World relationships；shared profile 拥有 reusable
appearance；compiled recipe/artifact 是 immutable output，不可独立编辑。

### 22.4 Terrain 与 Water 形成 circular build dependency

Mitigation：MapCompiler 拥有 bounded planning sequence，并输出供两个 domain build
消费的 immutable HydrologyPlan；runtime domain 永不修改彼此 accepted source。

### 22.5 Region seam 可见或 physical state 不一致

Mitigation：exact portal、canonical seam sample/hash、halo、coherent switch group、
one lake/body level，以及 cross-Region render/query/collider acceptance。

### 22.6 Incremental edit invalidate 整个 World

Mitigation：stable dependency graph、Region/reach/node cache keys、changed-set impact
Preview、immutable artifact reuse 和 explicit global-change reporting。

### 22.7 LLM hallucination 或 prompt injection

Mitigation：把 model 视为 untrusted DTO producer；不授予 code/path/process/Authority；
strict preflight、hard gameplay/physical validation、human acceptance，且 accepted
source 可脱离 provider rebuild。

### 22.8 RDR2 视觉目标超过产品范围

Mitigation：把 RDR2 视为 physical/art-direction 与 selected-shot target；通过 measured
phases 交付 Water body 类型和 feature；保持诚实的 vertical-slice scope 与 explicit
limitations。

### 22.9 Reflection 或 simulation 超过当前 GPU budget

Mitigation：IBL baseline、一个 global hero planar allocation、High-only spectral/
interaction features、fixed quality resolution、off/on qualification，且 Medium 不假设
SSR 可用。

### 22.10 Bevy 0.19 renderer limitations

Mitigation：初始 Forward Transmissive3d/no-prepass/no-shadow path；schema 冻结前先做
Phase 2.5 native capability closure，不能以已关闭的source-level spike替代；只使用public
seams；typed safe-disable；engine upgrade独立决策。

### 22.11 Runtime source 与 artifact generation divergence

Mitigation：immutable manifest、exact fingerprint、coherent switch group、Current/LKG
protection、stale completion rejection 和 runtime read-only consumption。

### 22.12 Multi-Level ownership ambiguity

Mitigation：Level Layer 引用 Map semantics；使用 explicit layer/object IDs 和
precedence；不允许 Level-owned Terrain/Hydrology；每个空间 surface 与 gameplay source
identity 只有一个 owner。

## 23. 被拒绝的 architecture alternatives（架构选项）

### Independent Terrain 与 Water authoring

拒绝。它无法保证 riverbed/surface/Vegetation/story coherence，并会产生 circular 或
competing authorities。

### 在 Terrain erosion 后派生所有 river

拒绝把它作为 story-authoring authority。erosion flow 是有用的 physical signal 和
validation input，但无法保证命名 route、bridge、ford、reveal、settlement 或 narrative
constraint。

### 让 Water 在 runtime carve accepted Terrain

拒绝。它会建立第二 Terrain writer，使 collision/bake 失效，并破坏 deterministic/LKG
behavior。

### 把 generated spline 和 mesh 作为 editable source

拒绝。AI regeneration 会覆盖 manual edit，或形成两个 truth。artist 应编辑 intent
constraint，并可 explicit pin generated control。

### 继续让 Level 作为 World root

拒绝用于未来目标。river、lake、Region、multiple Level 和 shared story identity 无法由
一个 unique active Level coherent ownership。

### 每次 edit 都 full-world atomic byte rebuild

拒绝。immutable Region artifact、dependency invalidation 和 atomic manifest pointer
可以在不做无效 rebuild 的情况下保持 coherence。

### Runtime natural language 或 generated code

拒绝，原因包括 safety、determinism、performance、platform closure、reproducible
build 和 source ownership。

### 把 community Water plugin 作为 platform

拒绝。已评估 package 无法覆盖完整目标或当前 architecture guardrails。可以借鉴其
algorithm，但 production 需要 focused in-house implementation。

### Generic custom RenderGraph/PBR fork

在当前technology baseline下拒绝。public Bevy Material/RenderApp/Core3d seams足以承载
source-level capability candidate并保留project ownership，但Water native behavior与
performance仍未证明。

## 24. Primary research references（主要调研参考）

### Bevy official

- [Bevy 0.19 SSR Water example](https://github.com/bevyengine/bevy/blob/v0.19.0/examples/3d/ssr.rs)
- [Bevy 0.19 `ScreenSpaceReflections`](https://docs.rs/bevy/0.19.0/bevy/pbr/struct.ScreenSpaceReflections.html)
- [Bevy 0.19 `MaterialExtension`](https://docs.rs/bevy/0.19.0/bevy/pbr/trait.MaterialExtension.html)
- [Bevy 0.19 `StandardMaterial`](https://docs.rs/bevy/0.19.0/bevy/pbr/struct.StandardMaterial.html)
- [Bevy screen-space transmission example](https://bevy.org/examples-webgpu/3d-rendering/transmission/)
- [Bevy mirror/second-camera example](https://bevy.org/examples-webgpu/3d-rendering/mirror/)
- [Bevy parallax-corrected cubemap example](https://bevy.org/examples/3d-rendering/pccm/)
- [Bevy 0.19.0 custom prepass binding regression #24690](https://github.com/bevyengine/bevy/issues/24690)
- [Bevy prepass fix PR #24843](https://github.com/bevyengine/bevy/pull/24843)

### Community implementation references

- [`bevy_water`](https://github.com/Neopallium/bevy_water)
- [`bevy_fft`](https://github.com/mate-h/bevy_fft)
- [`bevy_fft` roadmap](https://github.com/mate-h/bevy_fft/blob/main/ROADMAP.md)

### Industry 与 research

- [GDC Vault: Far Cry 5 Water Rendering](https://www.gdcvault.com/play/1025033/Advanced-Graphics-Techniques-Tutorial-Water)
- [GPUOpen GDC 2018 presentations and original Far Cry 5 deck](https://gpuopen.com/events/gdc-2018-presentations/)
- [Valve Water Flow, SIGGRAPH 2010 course](https://advances.realtimerendering.com/s2010/)
- [Crest: An Ocean System for a Large Open World, SIGGRAPH 2019](https://www.advances.realtimerendering.com/s2019/index.htm)
- [Rockstar RDR2 Atmosphere, SIGGRAPH 2019](https://www.advances.realtimerendering.com/s2019/index.htm)
- [Jerry Tessendorf ocean reports](https://jtessen.people.clemson.edu/reports/index.html)
- [Real-Time Simulation of Large Bodies of Water with Small Scale Details](https://diglib.eg.org/items/d0320015-4b07-416b-8f41-047485c9f7f3)
- [Rockstar RDR2 graphics performance tuning](https://support.rockstargames.com/articles/4dhIZ7x25mF7gO4NEhlUO9/graphics-performance-tuning-in-red-dead-redemption-2-on-pc)

## 25. 后续入口

- 当前工作项是 [Phase 3A 默认关卡切换](../tracks/20260911_map_production_runtime/plan.md#phase-8--final-qualification-authorized-cutover-and-default-world-acceptance)。后续阶段按各自的 production 入口条件启动。
- Phase 3B 需消费已验收的 Phase 3A publication/runtime 契约，以及覆盖 River/Lake 所需能力的新 Water native disposition。诊断阶段留下的 GPU submission lifecycle、Ocean baseline 和 framing 限制继续按所选 workload 处理。
- Phase 4 扩展现有 authority 支持多 Region／多 Level，Phase 5 按 Ocean、underwater、reflection 和 interaction 的独立预算逐项验收。
- Phase 6A 的 production story/traversal 验收依赖相应 geometry/query domains。Phase 6B 可独立提出基于 Phase 2 契约的有界自然语言创作。
