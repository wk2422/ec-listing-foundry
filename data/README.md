# 电商套图生成工具 · 数据层（v1.0.0）

这份目录把产品文档里的“品类配方”变成了**可加载、可校验、可展开、可落库**的数据，不再依赖一段长提示词。

当前包含：

- 11 个品类策略包
- 1 个通用模板（5 核心主图位 + 8 可选位 + 16 个详情角色）
- 6 个平台规则
- 3 份由数据展开出的示例计划
- 3 个 JSON Schema
- 1 份带 sha256 的清单
- TypeScript 侧 Zod 契约、加载器、EffectivePlan 解析器；SQLite baseline 迁移在 `db/migrations/`

---

## 1. 目录

```
data/
├── category-packs/          # 11 个品类包，一个品类一个文件
│   ├── industrial.json
│   ├── food.json
│   ├── cuisine.json
│   ├── home.json
│   ├── apparel.json
│   ├── beauty.json
│   ├── digital.json
│   ├── maternal.json
│   ├── pet.json
│   ├── jewelry.json
│   └── sports.json
├── db/
│   └── migrations/         # SQLite baseline（运行时由 src/lib/db/migrate.ts 执行）
├── templates/
│   └── tpl_universal_v1.json
├── platform-rules/
│   ├── taobao.json
│   ├── jd.json
│   ├── pdd.json
│   ├── douyin.json
│   ├── alibaba.json
│   └── amazon.json
├── schemas/
│   ├── category-pack.schema.json
│   ├── template.schema.json
│   └── platform-rule.schema.json
├── examples/                # 由 resolve_plan.py 生成，不是手写
├── manifest.json            # 版本、文件、sha256、统计
└── README.md
```

对应数据库结构在 [`prisma/schema.prisma`](../prisma/schema.prisma)，落库脚本在 [`prisma/seed.ts`](../prisma/seed.ts)。

TypeScript 侧代码：

- [`src/lib/data/schemas.ts`](../src/lib/data/schemas.ts)：Zod 契约，字段语义与 `data/schemas/*.json` 对齐；
- [`src/lib/data/catalog.ts`](../src/lib/data/catalog.ts)：读 manifest、校验 sha256、parse 全部配置；
- [`src/lib/plan/resolve.ts`](../src/lib/plan/resolve.ts)：模板 + 品类包 + 平台 → EffectivePlan，支持 `subOverrides`；
- `prisma/seed.ts`（开发期）：幂等 upsert 11 包 / 1 模板 / 6 平台规则。

---

## 2. 加载顺序

生成一套图时，按下面的顺序合并，后面的层不能破坏前面的硬规则：

```
1. manifest.json                 找到具体版本与文件
2. TemplateVersion.configJson    阶段提示词 / 图位 / 角色 / 默认配方
3. CategoryPack.configJson       事实字段 / 卖点维度 / 候选策略 / 品类配方
4. PlatformRule.configJson       数量 / 比例 / 白底位 / 文案上限 / 禁词
5. 用户本次设置                   风格 / 增删可选位 / 选中的卖点
6. 解析为 EffectivePlan          主图顺序 + 详情屏序列 + 每屏候选
```

优先级（高 → 低）：

```
用户显式设置 > 平台硬规则 > 模板配置 > 品类包 > 全局默认
```

通用模板的 `meta.categoryKey` 是 `"generic"`，表示它只负责“结构与提示词”；品类差异由 `CategoryPack` 注入。这样不需要维护 10 份 90% 重复的模板，也不会出现“模板里写死了某个品类”的问题。

---

## 3. 十一个品类包

| 包 | 品类 | 深度 | 卖点维度 | 默认详情配方 | 屏数 |
| --- | --- | --- | ---: | --- | --- |
| `industrial` | 工业品 | deep | 6 | 首屏 / 规格 / 卖点 / 参数 / 结构 / 场景 / 选购 / 对比 / 服务 / 交付 | 8–10 |
| `food` | 食品饮料 | deep | 6 | 首屏 / 规格 / 卖点 / 成分 / 工艺 / 场景 / 选购 / 信任 / 交付 / 包装 | 8–11 |
| `cuisine` | 美食/餐饮 | deep | 6 | 首屏 / 规格 / 卖点 / 食材 / 做法 / 场景 / 复热 / 配送 / 包装 / 信任 | 8–11 |
| `home` | 家居生活 | deep | 6 | 首屏 / 规格 / 卖点 / 参数 / 工艺 / 场景 / 选购 / 包装 / 交付 / 保养 | 8–11 |
| `apparel` | 服饰鞋包 | deep | 6 | 首屏 / 规格 / 卖点 / 面料 / 工艺 / 场景 / 选购 / 搭配 / 保养 / 交付 | 8–11 |
| `beauty` | 美妆个护 | standard | 6 | 首屏 / 规格 / 卖点 / 成分 / 质地用法 / 场景 / 选购 / 信任 / 交付 / FAQ | 8–12 |
| `digital` | 3C 数码/小家电 | standard | 6 | 首屏 / 规格 / 卖点 / 参数 / 结构 / 场景 / 选购 / 对比 / 交付 / FAQ | 8–12 |
| `maternal` | 母婴玩具 | standard | 6 | 首屏 / 规格 / 卖点 / 参数成分 / 工艺 / 场景 / 选购 / 信任 / 交付 / FAQ | 8–12 |
| `pet` | 宠物用品 | standard | 6 | 首屏 / 规格 / 卖点 / 成分 / 工艺 / 场景 / 选购 / 包装 / 交付 / FAQ | 8–12 |
| `jewelry` | 珠宝首饰/腕表 | standard | 6 | 首屏 / 规格 / 卖点 / 材质参数 / 工艺 / 场景 / 选购 / 信任 / 保养 / 交付 | 8–11 |
| `sports` | 运动户外 | standard | 6 | 首屏 / 规格 / 卖点 / 参数 / 结构 / 场景 / 选购 / 对比 / 配件 / 交付 | 8–12 |

每个包都包含：

- `decisionPath`：4 步购买决策路径 + 权重 + 判断信号；
- `sellingDimensions`：卖点维度、优先级、证据提示；
- `mainSlotPolicy`：5 个核心位、可选位、默认顺序与平台提示；
- `detailRecipe`：核心/条件/可选角色、默认顺序、屏数、合并规则；
- `compliance`：绝对化禁词、无证据禁用词、免责声明、平台备注；
- `copyTone`：语气、可用/不可用表达、标题/短卖点风格；
- `fewShots`：至少 1 个“输入 → 期望决策路径 → 期望角色”的样例；
- `subOverrides`（可选）：当前 `home.cleaning` 家清、`food.fresh` 生鲜/冷冻有子类覆盖。

**已删除**：`factSchema`、`mainSlotLibrary`、`detailModuleLibrary`、`visualNorms`。品类包不再提供事实字段、固定候选策略或固定视觉结论；这些内容由运行时 AI 结合商品描述、图片、平台和卖点生成。

### 深度分层

- **5 个深包**：工业、食品、美食、家居、服饰。购买决策路径和详情配方更细。
- **6 个标准包**：美妆、3C、母婴、宠物、珠宝、运动。结构完整，配方覆盖 10–11 屏。
- 视觉策略与逐图内容由 AI 生成；数据层只负责品类常识、合规红线和图位结构，不再用候选数量衡量成熟度。

---

## 4. 模板

`tpl_universal_v1.json` 包含：

- **5 个核心主图位**：白底 / 45° 展示 / 细节特写 / 卖点 / 适用场景；
- **8 个可选主图位**：第二卖点 / 功能说明 / 尺寸容量 / 包装开箱 / 对比 / 使用步骤 / 模特上身 / 参数结构；
- **16 个详情角色**：7 核心 + 3 条件 + 6 扩展；
- **5 个阶段提示词**：信息补全、卖点候选、主图策略、详情策略、单图位提示词编译；
- **默认详情配方**：7 核心 + 信任/交付/包装，8–12 屏；
- **视觉系统**：背景、色板、光、字体、一致性规则、禁止项；
- **12 条硬约束**：核心位/核心角色不可删、白底无字、服务/信任需证据、价格/认证不得编造等。

每个阶段都带 `outputSchema` 与 `postRules`，不是自由文本提示词。

---

## 5. 平台规则

| 平台 | 主图 | 白底位 | 首图文字 | 详情 | 备注 |
| --- | --- | --- | --- | --- | --- |
| 淘宝/天猫 | 5 张，1:1，≥800 | 第 5 张 | 允许 | 750 宽长图 | 白底固定第 5 张 |
| 京东 | 5 张，1:1，≥800 | 第 1 张 | 允许 | 750 宽长图 | 首图干净、参数前置 |
| 拼多多 | 5 张，1:1，≥750 | 第 1 张 | 允许 | 750 宽长图 | 利益点前置 |
| 抖音小店 | 5 张，1:1/3:4，≥800 | 第 5 张（非强制） | 允许 | 3:4 长图 | 场景/内容感 |
| 1688 | 5 张，1:1，≥750 | 第 1 张（非强制） | 允许 | 750 宽长图 | B2B，参数/交期 |
| Amazon | 7–9 张，1:1，≥2000 | 第 1 张 | 禁止 | 1000，A+ 首期不做 | 首图纯白、产品 85% |

平台只改“放第几张、能不能带字、几张”，**不改角色语义**。解析脚本会把 `packshot` 放到 `whiteBgIndex` 指定位置，但绝不删除 5 个核心位。

---

## 6. 详情配方怎么展开

Python 与 TypeScript 两套解析器使用同一套展开规则：

1. 7 个核心角色必选；
2. 条件角色：`defaultOn: true` 或“有证据 + `evidenceRequired`”才进入；
3. `defaultOrder` 中出现的可选角色保留；
4. 不足 `minScreens` 从 `optional` 补；超过 `maxScreens` 从尾部删除非核心角色；
5. 最终强制落在 8–12 屏，且 7 个核心角色齐全。

两个模式：

- **no-evidence（默认）**：服务/信任跳过，交付保留。工业默认 9 屏，服饰 10 屏，食品 9 屏。
- **with-evidence**：条件角色有真实证据、且出现在该品类 `defaultOrder` 中时进入；不会因为“有证据”就无限加屏。

示例：

```bash
python3 scripts/resolve_plan.py --pack industrial --platform taobao
python3 scripts/resolve_plan.py --pack home --platform amazon --evidence
python3 scripts/resolve_plan.py --check-all
```

`--check-all` 已跑通 **11 包 × 6 平台 × 2 证据模式 = 132 种组合**，全部满足核心位/核心角色/屏数/白底位约束。

---

## 7. 校验

```bash
# JSON Schema + 语义校验 + 重新生成 manifest
python3 scripts/validate_data.py --write-manifest

# 展开并检查所有组合
python3 scripts/resolve_plan.py --check-all

# TypeScript 侧：Zod 加载 + 类型检查 + 120 组合测试
pnpm typecheck
pnpm test

# Prisma 模型校验（仅开发期；需要 DATABASE_URL=file:./dev.db）
pnpm db:validate

# 生成 SQLite baseline（模型变更时）
DATABASE_URL="file:./dev.db" pnpm db:diff > data/db/migrations/000N_xxx.sql
```

`validate_data.py` 不只看 JSON 语法，还检查：

- 5 个核心主图位齐全，品类配方的 7 个核心角色齐全；
- `defaultOrder` 不重复、覆盖核心、屏数在 8–12；
- 条件/可选角色都有候选库；
- 候选 id 唯一、必填字段非空、风险不为空；
- 决策路径权重合计为 1；
- 平台 `whiteBgIndex` 在范围内，`preferredSlotOrder` 含 5 个核心位；
- 模板 16 个角色、5 个必选图位、结构完整；不得出现 `stages` / `visualSystem` / `detailRecipe`。

---

## 8. Prisma Schema

`prisma/schema.prisma` 共 **21 个 model / 10 个 enum**，覆盖：

- `Product` / `ProductImage` / `Asset`
- `SellingPoint`
- `CategoryPack` / `PlatformRule` / `Template` / `TemplateVersion`
- `Suite` / `Plan` / `PromptDoc` / `CopyDoc` / `MarketingCopy`
- `GenerationJob` / `GenerationItem` / `JobEvent`
- `ExportPackage` / `CostLedger` / `Feedback`
- `User`

关键设计：

- 配置全部版本化：`CategoryPack @@unique([key, version])`、`PlatformRule @@unique([key, version])`、`TemplateVersion @@unique([templateId, version])`；
- 生成任务只引用具体版本，不引用“最新”；
- `Plan.strategyJson` 保存结构计划与 AI 视觉策略，`Suite.styleJson` 保存全局视觉，`Suite.snapshotJson` 保存输入摘要、模型、温度、策略、画面内容、最终提示词与校验结果，详情能还原“为什么是这 10 屏”；
- `PromptDoc` 与 `CopyDoc` 分开，支持只改文案或只重生图；
- `GenerationItem` 记录 `promptHash`、`model`、`seed`、`cost`，可复现；
- `CategoryPack.configJson` / `TemplateVersion.configJson` 直接存本目录 JSON，不用拆成几十张表；
- 删除优先 `deletedAt` 或归档，避免历史引用断裂。

> `electron` 分支的运行时数据库是 SQLite：baseline 在 `data/db/migrations/0001_init_sqlite.sql`，由 `src/lib/db/migrate.ts` 在启动时执行；`prisma/schema.prisma` 只用于建模与 `migrate diff`。桌面版不再使用 `prisma migrate deploy` / seed。

---

## 9. 已知差异与约定

1. **`apparel` 的“搭配”用 `accessories` 角色承载**。文档的角色库没有单独的 `outfit`，为避免再扩一个角色，`accessories` 在服饰包中显示为“配件/搭配”，3C/宠物/运动仍显示“配件/套装”。
2. **1688 的 5 图上限与 5 核心位冲突**。平台表里的“参数/结构”不作为第 6 个默认位，而是把 `angle45` 作为“结构/参数”视觉位；`parameters` 只在该平台允许更多图时才作为可选位。5 个核心位始终不删。
3. **食品的 `parameters` 角色显示为“成分”**，服饰显示为“面料”，工业/3C 显示为“参数”，珠宝显示为“材质参数”。角色语义固定，展示名由品类配方决定。
4. **交付默认启用，服务/信任默认关闭**。服务/信任没有真实证据时，展开会跳过并记录冲突；不会生成假证书/假服务。
5. **通用模板不绑定品类**。`meta.categoryKey = "generic"`，由 `CategoryPack` 注入差异；如果后续要做“某品类专属模板”，复制 `tpl_universal_v1` 改 `categoryKey` 即可，版本仍独立。
6. **旧示例计划已移除**。旧版 `data/examples/*.json` 含事实/固定候选结构，已不再与当前契约兼容；需要示例时用界面「载入示例」或 `resolve_plan.py` 重新生成。

---

## 10. 与单机版的关系

- 本目录是**只读资源**：安装包内位于 `resources/data`，桌面版通过 `assetsRoot` 读取；
- 可写数据（DB/上传图/任务/账单/配置/日志/备份）在用户数据目录，不在本目录；
- 安装包只带 `manifest.json`、`category-packs/`、`templates/`、`platform-rules/`、`schemas/`、`db/migrations/`、`README.md`；
- 修改数据文件后运行 `python3 scripts/validate_data.py --write-manifest`，否则加载器会因 sha256 不一致拒绝启动。
