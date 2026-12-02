# Prisma（仅开发期建模）

`electron` 分支的运行时数据库是 **SQLite**，由 Electron 内置的 `node:sqlite` 直接打开，**不携带 Prisma 引擎、不需要 `@prisma/client`**。

`prisma/schema.prisma` 只保留两个用途：

1. `prisma validate`：校验数据模型；
2. `prisma migrate diff`：从空库生成 SQLite baseline SQL。

## 生成 baseline

```bash
# 仅在模型变更时执行；产物提交到 data/db/migrations/
DATABASE_URL="file:./dev.db" pnpm prisma migrate diff \
  --from-empty --to-schema-datamodel prisma/schema.prisma --script \
  > data/db/migrations/0002_xxx.sql
```

迁移文件由 `src/lib/db/migrate.ts` 在启动时执行，记录到 `_app_migrations`，迁移前用 `VACUUM INTO` 备份最近 5 份。

## SQLite 约束

- `String[]` 不支持：`evidenceIds` / `platformKeys` 改为 TEXT 存 JSON，由 `src/lib/db/json.ts` 编解码。
- `@db.Decimal(...)` 等原生类型不支持：已删除，保留 `Decimal`。
- enum / Json / BigInt 保留；enum 落库为 TEXT，由 TypeScript 联合类型约束。
- 不要使用 JSON 路径过滤查询。

## 已退役

- `prisma migrate deploy` / `db push` / seed：桌面版不再使用。
- `prisma/seed.ts` 与 PostgreSQL baseline 已删除；品类包在首次保存套图时按需 upsert。
- 修改 `data/` 后先执行 `python3 scripts/validate_data.py --write-manifest`。
