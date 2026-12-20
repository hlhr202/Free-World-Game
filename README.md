# Free World Game

基于 **Three.js WebGPU + TSL (Three.js Shading Language) + TypeScript + Vite+** 构建的第三人称 3A 级开放世界动作沙盒与实时 **Studio 编辑器**（React 19 + Tailwind CSS v4 + shadcn/ui Neutral Dark）。

---

## 快速启动

```bash
# 安装依赖
npm install

# 启动本地开发服务器 (http://localhost:5173/)
npx vp dev

# 代码格式化 + 静态检查 + 类型校验
npx vp fmt
npx vp check
npx tsc --noEmit

# 运行全量单元测试
npx vp test run

# 生产环境构建 (输出至 ./dist)
npx vp build

# 运行 Playwright WebGPU 端到端验收测试
npx playwright test
```

---

## 目录结构

```text
free-world-game/
├── index.html                  # 极简首屏启动界面 + WebGPU 画布入口
├── package.json                # 项目依赖与 Vite+ 脚本
├── vite.config.ts              # Vite+ 构建、Tailwind v4 与静态资产插件配置
├── playwright.config.ts        # Metal/Vulkan WebGPU 端到端验收配置
├── components.json             # shadcn/ui Neutral Dark 配置
├── README.md                   # 项目总览与开发指南
├── TODO.md                     # 待实现能力契约与后续演进清单
│
├── src/                        # 核心 TypeScript / React 源码 (单文件严格 < 500 行)
│   ├── main.ts                 # WebGPU 引擎引导、主循环与按需编辑器挂载
│   ├── components/ui/          # shadcn/ui Neutral Dark 组件与无 React 首屏 CVA 变体
│   ├── core/                   # AssetRegistry (流式 KTX2/GLB/3D 纹理)、DocumentStore、Koota ECS、输入与热同步
│   ├── data/                   # 默认关卡、地形配方、材质、植被、环境与战斗配置
│   ├── schemas/                # Zod v4 强类型契约 (含 map-intent / multi-region TODO 契约)
│   ├── workers/                # 7 阶段 CDLOD 地形侵蚀、语义材质权重与生态采样 WebWorker
│   ├── physics/                # Rapier3D 高度场、胶囊体控制器、射线/球体投射与树干碰撞池
│   ├── rendering/
│   │   ├── atmosphere/         # 物理预计算大气散射、昼夜锚点、日月星盘与地平线遮挡
│   │   ├── clouds/             # 128³+64³ 3D 体积云步进、时间重投影与云影计算着色器
│   │   ├── terrain/            # 单实例 Instanced CDLOD 地形、六边形去平铺 PBR 与 512² 地平线阴影烘焙
│   │   ├── foliage/            # 1×/2×/4× 嵌套零闪烁 GPU 草甸、四色野花群落、森林多级 LOD 与阴影代理
│   │   ├── water/              # 物理水体渲染与表面采样预留契约 (water-contract.todo.ts)
│   │   ├── post-processing.ts  # 半分辨率 SSGI / 金属电介质 SSR / TRAA / 金色辉光 Bloom
│   │   └── render-pipeline.ts  # MRT (Color + NormalRoughness + Velocity + Depth) 延迟与后处理管线
│   ├── gameplay/               # 第三人称越肩/环绕相机、7 类武器动作状态机、投射物、骷髅守卫 AI 与遭遇战
│   ├── ui/                     # 启动加载跟踪器、游戏内常驻 HUD 与性能/碰撞调试浮层
│   └── editor/                 # 按 F3 懒加载的 React Studio 编辑器 (层级树、Schema 检视器、Gizmo、MCP TODO)
│
├── assets/                     # 运行时与开发期美术资产
│   ├── textures/
│   │   ├── clouds/             # 体积云 3D/2D 噪声图集 (Shape 128³ / Detail 64³ / Weather / Curl / BlueNoise)
│   │   ├── grass/              # 草叶贴图参考源
│   │   └── terrain/            # 运行时 KTX2 纹理数组 + 开发期高分 JPG/单层 KTX2 源贴图 (便于重打包)
│   └── environment/
│       ├── runtime_candidates/ # 备选环境贴图源 (Polyhaven)
│       ├── trees/              # 运行时树木家族 (families/) + 开发期原始树资产包 (source-*)
│       └── vegetation/         # 运行时花草岩石家族 (families/) + 开发期扫描/生成源包 (source-candidates/)
│
├── models/                     # 全套 KayKit 角色、骨骼动画、武器、骷髅与中世纪建筑完整源模型包 (含未上场扩展资产)
├── tools/asset-pipeline/       # 地形 KTX2 数组打包、植被烘焙、glTF 校验与云噪声离线生成工具
├── vite-plugins/               # 开发期静态资产服务、生产构建白名单拷贝与 Live Debug HTTP 端点
├── tests/e2e/                  # Playwright WebGPU 运行时与编辑器懒加载验收测试
└── docs/                       # 设计文档、资产规范、操作键位与参考资料
```

---

## 文档导航

- **待办与预留架构契约**：[TODO.md](./TODO.md)
- **键鼠操作绑定表**：[docs/keymap.md](./docs/keymap.md)
- **能力演进路线图**：[docs/roadmap.md](./docs/roadmap.md)
- **美术资产与纹理规范**：
  - [资产与内容创作规范](./docs/specs/asset-authoring.md)
  - [体积云 3D 噪声图集格式](./docs/specs/cloud-noise-format.md)
  - [植被运行时契约](./docs/specs/vegetation-runtime-contract.md)
- **专题设计与算法参考**：
  - [草甸形态与渲染设计](./docs/design/grass-morphology-and-rendering.md)
  - [自然语言地图意图、地形与水体平台设计](./docs/design/natural-language-map-intent-terrain-water-platform.md)
  - [第三人称越肩瞄准与状态机参考](./docs/refs/third_person_ots_design_guide.md)
  - [Three.js WebGPU 架构迁移蓝图](./docs/migration/threejs-webgpu-migration-plan.md)
