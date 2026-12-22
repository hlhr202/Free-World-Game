# Free World Game

基于 **Three.js WebGPU + TSL (Three.js Shading Language) + Rapier3D + TypeScript + Vite+** 构建的第三人称开放世界动作沙盒与中文 **Studio 编辑器**（React 19 + Tailwind CSS v4 + BaseCN Neutral Dark）。

---

## 常用命令

```bash
pnpm install

pnpm dev

pnpm check

pnpm test

pnpm build

npx playwright test
```

- 纯游戏首屏入口：`http://localhost:5173/`（对应 [index.html](./index.html)，首屏不加载 React 与编辑器代码，按 `F3` 动态挂载 Studio）。
- 独立编辑器入口：`http://localhost:5173/studio.html`（对应 [studio.html](./studio.html)，直接进入全屏停靠式 Studio 工作台）。

---

## 仓库目录结构

```text
free-world-game/
├── AGENTS.md                   # 项目工程宪章（仅限人类授权修改，CLAUDE.md 软链接至此）
├── README.md                   # 项目入口、目录拓扑与文档导航索引
├── index.html                  # 纯游戏 WebGPU 画布入口
├── studio.html                 # 独立 Studio 编辑器工作台入口
├── package.json                # 根工作区脚本与开发工具链依赖
├── pnpm-workspace.yaml         # Monorepo 子包工作区声明
├── tsconfig.json               # 全仓统一严格 TypeScript 编译配置
├── vite.config.ts              # Vite+ 构建、Oxlint 类型感知规则与格式化配置
├── playwright.config.ts        # Playwright WebGPU 端到端测试配置
├── wrangler.jsonc              # Cloudflare Workers 静态产物部署配置
├── types/
│   └── upstream.d.ts           # 全仓唯一的第三方上游缺失类型增补声明文件
│
├── packages/
│   ├── shared/                 # @free-world/shared：Zod 配置契约、默认数据、字段中文元数据、DocumentStore
│   ├── engine/                 # @free-world/engine：WebGPU 渲染管线、地形 Worker、Rapier3D 物理、动作战斗、HUD、EngineHost
│   ├── ui/                     # @free-world/ui：BaseCN / shadcn 通用组件与编辑器数值拖拽/向量/欧拉角输入控件
│   └── studio/                 # @free-world/studio：中文停靠式工作台、3D 视口控制器、层级树、属性检查器、资源拖拽面板
│
├── assets/                     # 运行时纹理（体积云噪声图集、地表 KTX2 数组）与树木/植被家族资产
├── models/                     # KayKit 角色、骨骼动画、武器、骷髅与中世纪建筑 glTF/GLB 模型库
├── vite-plugins/               # 开发期静态资源映射、模型目录扫描、JSON 原子保存与 /__debug/* 实时调试端点
├── tools/                      # Oxlint 自定义 AST 插件、仓库卫生门禁脚本与离线资产烘焙工具
├── tests/e2e/                  # WebGPU 运行时与 Studio 工作台端到端验收用例
└── docs/                       # 按单一领域划分的架构规格、操作键位与未来规划文档
```

---

## 文档导航

- **工程宪章与开发规矩**：[AGENTS.md](./AGENTS.md)
- **渲染管线、世界地形与运行时资产规格**：[docs/rendering-and-world.md](./docs/rendering-and-world.md)
- **植被形态、群落覆盖与性能优化计划**：[docs/foliage/vegetation-plan.md](./docs/foliage/vegetation-plan.md)
- **水文拓扑、地形雕刻与多材质生态过渡规格**：[docs/water/hydrology-and-terrain.md](./docs/water/hydrology-and-terrain.md)
- **物理水体渲染管线与三级波浪模拟规格**：[docs/water/rendering-and-waves.md](./docs/water/rendering-and-waves.md)
- **物理碰撞、角色状态机与武器战斗规格**：[docs/gameplay-and-physics.md](./docs/gameplay-and-physics.md)
- **涉水物理、双模式深水交互与 Studio 水系工作台规格**：[docs/water/gameplay-and-studio.md](./docs/water/gameplay-and-studio.md)
- **Studio 编辑器、状态存储与实时调试接口**：[docs/studio-and-debug.md](./docs/studio-and-debug.md)
- **键鼠与触屏操作绑定表**：[docs/keymap.md](./docs/keymap.md)
- **未来演进规划**：[docs/roadmap.md](./docs/roadmap.md)
