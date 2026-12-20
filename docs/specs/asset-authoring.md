# 资产与内容创作

## 文档 Ownership

- **维护：**内容与 Editor 负责人维护创作者入口、可执行操作和链接。
- **不维护：**不在此复述 Source/Draft/Preview/Accepted 状态机、Worker/Authority 生命周期或运行时派生细节。
- **更新条件：**Editor 入口、可编辑领域、保存范围、Authoring API 或内容路径改变时更新。

本页只说明创作者从哪里进入、能做什么、应到哪里查详细规则。内容来源、运行时派生和资格边界以链接目标为准。

## Editor 入口

在 Editor 的 Edit mode 使用菜单、Hierarchy、Inspector 和右侧领域面板完成日常创作。Play mode 用于观察和调试，不应用作来源内容的编辑入口。

| 创作对象           | 常用操作                                                                                                                                                 | 入口与参考                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| World 与 Map       | 查看active World inventory；create、duplicate、display-rename、delete、switch Map；编辑typed semantic intent，Preview、accept、save、reload及undo/redo。 | [Editor 架构](./architecture/09-editor-architecture.md)、`assets/worlds/*.ron`、`assets/maps/*.ron`     |
| Level              | 选择默认或当前 Level、放置/选择/移动实例、添加局部灯光、保存当前 Level。`LevelAssetLoader` 加载 canonical `assets/levels/default.level.ron`。            | [内容管线](./architecture/08-content-pipeline.md)、`assets/levels/*.level.ron`                          |
| Prefab             | 从已注册 Prefab 添加实例、编辑定义或变体、保存当前 Prefab。                                                                                              | [Editor 架构](./architecture/09-editor-architecture.md)、`assets/prefabs/index.ron`                     |
| 环境与表现         | 在对应领域面板编辑 Environment、Time、Sky、Cloud、Terrain Material 和 Vegetation profile，并先观察预览。                                                 | `assets/tuning/catalog.ron`、`assets/environment/profiles.ron`                                          |
| Gameplay           | 调整已注册的 locomotion、camera、combat、enemy 或 weapon profile 字段。                                                                                  | `assets/gameplay/profiles.ron`                                                                          |
| World Bake 与 Tree | 选择已提升的 family/world bake 作为输入；需要新派生产物时走已审查的离线流程。                                                                            | [Moon catalog](../architect/workflow.md)、`assets/environment/vegetation/`、`assets/environment/trees/` |
| UI Theme           | 查看 theme 来源和诊断；当前没有 theme draft writer。                                                                                                     | `assets/ui/theme.ron`                                                                                   |

## 日常操作

1. 先选择内容领域与目标，在 Hierarchy 或 Inspector 确认当前对象。
2. 在 Edit mode 进行 typed 修改；使用面板提供的预览、诊断和保存操作确认结果。Map必须先接受matching semantic Preview才能保存。
3. 保存只面向当前目标；Map inventory变更是独立的bounded World transaction。没有 Project Save、Save All、任意路径写入或通用 ECS 序列化入口。
4. 对 vegetation、tree family 和 world bake，只消费已提升的输入；不要把运行时实体、handles 或流送结果复制回来源文件。
5. 需要自动化时，先通过 [Agent Debug 与 Authoring](./agent-debug.md) 发现 Editor 目标和 schema，再执行最小脚本。

## 使用边界

- 资产 watcher 只负责开发期重载，不是保存、发布或清理工具。
- 离线生成、人工审批、提升与清理不是普通 Editor 保存操作。
- 运行时 camera、实体、GPU 资源和诊断数据是派生结果，不是可持久化内容。
- 修改内容文件通常不需要重新编译 Rust；DTO、工具链、feature、注册能力或读取语义变化时，按 [工作流](../architect/workflow.md) 处理。
- 已注册World/Map内的普通edit/save/CRUD不重新编译Rust、不重启Editor或Worker，也不重做schema enrollment；它同样不会apply runtime Map、生成Terrain/Water/Vegetation、修改Vegetation profile/World Bake或写global enrollment records。

详细操作、Authoring CLI/MCP、会话风险和截图规则统一见 [Agent Debug 与 Authoring](./agent-debug.md)。
