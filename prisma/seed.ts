/**
 * 将 data/ 下的品类包、模板、平台规则幂等写入 PostgreSQL。
 *
 * 用法：
 *   pnpm db:seed:dry   # 只校验 manifest + Zod + 构造记录，不连数据库
 *   pnpm db:seed       # 需要 DATABASE_URL
 *
 * 幂等键：
 *   CategoryPack   (key, version)
 *   Template       id = tpl_*（来自模板 meta.id）
 *   TemplateVersion(templateId, version)
 *   PlatformRule   (key, version)
 */
import 'dotenv/config';

import type {
  PackStatus as PackStatusType,
  Prisma,
  RuleStatus as RuleStatusType,
  TemplateStatus as TemplateStatusType,
} from '@prisma/client';

import { loadCatalog, DEFAULT_DATA_DIR } from '../src/lib/data/catalog.js';
import { buildSeedPayload, describeSeedPayload, type SeedPayload } from '../src/lib/data/seed-payload.js';

function printHelp(): void {
  console.log(`用法：
  tsx prisma/seed.ts            写入数据库（需要 DATABASE_URL）
  tsx prisma/seed.ts --dry-run  只校验数据并打印将写入的记录
  tsx prisma/seed.ts --help     显示帮助`);
}

async function seedDatabase(payload: SeedPayload): Promise<void> {
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient();

  try {
    await prisma.$transaction(
      async (tx) => {
        // 模板：先 upsert 主记录，再 upsert 版本，最后把 currentVersionId 指向该版本。
        for (const item of payload.templates) {
          await tx.template.upsert({
            where: { id: item.id },
            create: {
              id: item.id,
              name: item.name,
              categoryKey: item.categoryKey,
              platformKeys: item.platformKeys,
              status: item.status as TemplateStatusType,
            },
            update: {
              name: item.name,
              categoryKey: item.categoryKey,
              platformKeys: item.platformKeys,
              status: item.status as TemplateStatusType,
            },
          });

          const version = await tx.templateVersion.upsert({
            where: {
              templateId_version: {
                templateId: item.id,
                version: item.currentVersion.version,
              },
            },
            create: {
              id: item.currentVersion.id,
              templateId: item.id,
              version: item.currentVersion.version,
              configJson: item.currentVersion.configJson as Prisma.InputJsonValue,
              changelog: item.currentVersion.changelog,
            },
            update: {
              configJson: item.currentVersion.configJson as Prisma.InputJsonValue,
              changelog: item.currentVersion.changelog,
            },
          });

          await tx.template.update({
            where: { id: item.id },
            data: { currentVersionId: version.id },
          });
        }

        for (const item of payload.categories) {
          await tx.categoryPack.upsert({
            where: { key_version: { key: item.key, version: item.version } },
            create: {
              id: item.id,
              key: item.key,
              name: item.name,
              parentKey: item.parentKey,
              configJson: item.configJson as Prisma.InputJsonValue,
              version: item.version,
              status: item.status as PackStatusType,
              maturity: item.maturity,
              publishedAt: item.publishedAt,
            },
            update: {
              name: item.name,
              parentKey: item.parentKey,
              configJson: item.configJson as Prisma.InputJsonValue,
              status: item.status as PackStatusType,
              maturity: item.maturity,
              publishedAt: item.publishedAt,
            },
          });
        }

        for (const item of payload.platformRules) {
          await tx.platformRule.upsert({
            where: { key_version: { key: item.key, version: item.version } },
            create: {
              id: item.id,
              key: item.key,
              name: item.name,
              configJson: item.configJson as Prisma.InputJsonValue,
              version: item.version,
              status: item.status as RuleStatusType,
              publishedAt: item.publishedAt,
            },
            update: {
              name: item.name,
              configJson: item.configJson as Prisma.InputJsonValue,
              status: item.status as RuleStatusType,
              publishedAt: item.publishedAt,
            },
          });
        }
      },
      { maxWait: 10_000, timeout: 60_000 },
    );
  } finally {
    await prisma.$disconnect();
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--help')) {
    printHelp();
    return;
  }

  const dryRun = process.argv.includes('--dry-run');
  const catalog = await loadCatalog(process.env.ECOM_DATA_DIR ?? DEFAULT_DATA_DIR);
  const payload = buildSeedPayload(catalog);

  console.log(`data root: ${catalog.root}`);
  for (const line of describeSeedPayload(payload)) console.log(`  ${line}`);

  if (dryRun) {
    console.log('\n[dry-run] 数据校验通过，未连接数据库。');
    for (const item of payload.categories) {
      console.log(`  pack   ${item.id}  ${item.key}@${item.version}  ${item.status}`);
    }
    for (const item of payload.templates) {
      console.log(`  tpl    ${item.id}  ${item.currentVersion.version}  ${item.status}`);
    }
    for (const item of payload.platformRules) {
      console.log(`  rule   ${item.id}  ${item.key}@${item.version}  ${item.status}`);
    }
    return;
  }

  if (!process.env.DATABASE_URL) {
    throw new Error('缺少 DATABASE_URL；可先运行 pnpm db:seed:dry 校验数据。');
  }

  await seedDatabase(payload);
  console.log('\nOK: seed 完成（幂等 upsert）。');
}

main().catch((error: unknown) => {
  console.error('\nseed 失败：');
  console.error(error instanceof Error ? error.message : error);
  if (error instanceof Error && error.stack && process.env.DEBUG) {
    console.error(error.stack);
  }
  process.exitCode = 1;
});
