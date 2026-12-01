# Prisma Seed

把 `data/` 下的版本化配置写入 PostgreSQL。Seed 只写配置，不写商品、任务或演示用户。

## 写什么

| 表 | 数量 | 幂等键 | 内容 |
| --- | ---: | --- | --- |
| `templates` + `template_versions` | 1 + 1 | `Template.id` / `(templateId, version)` | 通用模板与图位、比例、文案预算、护栏 |
| `category_packs` | 10 | `(key, version)` | 10 个品类包完整 JSON |
| `platform_rules` | 6 | `(key, version)` | 淘宝/京东/拼多多/抖音/1688/Amazon |

`Template.id` 直接用模板的 `meta.id`（`tpl_universal_v1`），跨环境稳定；`CategoryPack` / `PlatformRule` 的 id 由 `key@version` 派生，例如 `cp_industrial_1_0_0`。

## 加载链路

```
data/manifest.json
  → 校验每个文件的 sha256
  → CategoryPackSchema / TemplateSchema / PlatformRuleSchema（Zod）
  → buildSeedPayload()
  → $transaction 内逐条 upsert
```

任何一步失败都不会写库。Zod 会拦下：缺核心图位、缺核心详情角色、决策权重不是 1、平台白底位越界、候选库为空、manifest 统计与文件不一致等。

## 用法

```bash
# 不连数据库，只校验并打印将写入的记录
pnpm db:seed:dry

# 全新数据库
cp .env.example .env
pnpm db:generate
pnpm db:validate
pnpm db:migrate
pnpm db:seed

# 已有旧库：新流程不保留旧数据，直接重建后重新 seed
pnpm exec prisma migrate reset --force --skip-seed
pnpm db:seed

# 再次执行 seed 是安全的：按幂等键更新，不产生重复行
pnpm db:seed
```

## 迁移

`prisma/migrations/20261201000000_ai_flow_baseline` 是新流程的基线迁移，包含：

- `suites.snapshotJson`：每次生成的输入摘要、模型、策略、画面内容、最终提示词和校验结果；
- 不再包含 `info_sheets` 事实表；
- 其余表与 `prisma/schema.prisma` 一致。

因为仓库之前没有迁移历史，这个基线迁移只适用于全新数据库，或按上面的 `migrate reset` 重建后的数据库。旧库直接 `migrate deploy` 会因表已存在而失败。

## 验证状态

- `pnpm db:seed:dry`：数据校验与 seed 记录构造通过；
- `prisma migrate diff`：基线迁移生成成功，已确认包含 `snapshotJson`、不包含 `info_sheets`；
- 临时 PostgreSQL 16：`migrate deploy` 成功，seed 写入 10 个品类包、6 个平台规则、1 个模板；`info_sheets` 不存在，`suites.snapshotJson` 存在；
- 规则草稿和真实 AI 两套套图均已落库，商品、卖点、套图、计划、提示词、营销文案和快照可读回；
- 连续生成多套图后，模板与模板版本仍各只有 1 条，落库复用同一版本；
- 单张生图成功，生成任务/生成项/资产/成图文件均落库，生成项记录模型与提示词哈希；
- 独立空库 `ecom_suite_prod` 已从零完成 `migrate deploy` + seed，可作为正式库演练记录；真实生产实例仍需提供 `DATABASE_URL` 后执行同一套命令。

## 注意

- Seed 不做 migration，只负责数据；生产环境使用 `pnpm db:migrate`，不要用 `db push`。
- `package.json#prisma` 目前仍用于 `prisma db seed` 的 seed 命令配置；Prisma 7 会要求迁移到 `prisma.config.ts`，接 M0 时一起处理。
- 修改 `data/` 后先 `python3 scripts/validate_data.py --write-manifest`，否则 seed 会因 sha256/统计不一致拒绝执行。
