import { createHash } from 'node:crypto';

import { PrismaClient, type Prisma } from '@prisma/client';

import { buildSnapshot } from '../compile/snapshot.js';
import { PROMPT_VERSION } from '../compile/prompt.js';
import type { CompileResult, MarketingCopyDoc } from '../compile/types.js';
import type { Catalog } from '../data/catalog.js';
import type { ResolvedPlan } from '../plan/resolve.js';
import type {
  GateResult,
  ProductBrief,
  PromptContent,
  SelectedSellingPoint,
  VisualStrategy,
} from '../workflow/schemas.js';

export const prisma = new PrismaClient();

function packStatus(value: string): 'DRAFT' | 'ACTIVE' | 'ARCHIVED' {
  if (value === 'archived') return 'ARCHIVED';
  if (value === 'draft') return 'DRAFT';
  return 'ACTIVE';
}

/** 保存商品，返回 productId。 */
export async function persistProduct(input: {
  name: string;
  categoryKey: string;
  platformKey: string;
  priceText?: string;
  promoText?: string;
  rawInput?: unknown;
}): Promise<string> {
  const product = await prisma.product.create({
    data: {
      name: input.name,
      categoryKey: input.categoryKey,
      platformKey: input.platformKey,
      priceText: input.priceText,
      promoText: input.promoText,
      rawInput: (input.rawInput as Prisma.InputJsonValue) ?? undefined,
      status: 'READY',
    },
  });
  return product.id;
}

export interface SellingPointInput {
  text: string;
  dimension: string;
  evidenceIds: string[];
  confidence?: number;
  risk?: string | null;
  selected?: boolean;
  sort?: number;
}

/** 保存卖点候选（含选择与排序）。 */
export async function persistSellingPoints(productId: string, selling: SellingPointInput[]): Promise<void> {
  await prisma.sellingPoint.createMany({
    data: selling.map((point, index) => ({
      productId,
      text: point.text,
      dimension: point.dimension,
      evidenceIds: point.evidenceIds,
      source: 'ai',
      confidence: point.confidence,
      risk: point.risk,
      selected: point.selected ?? false,
      sort: point.sort ?? index,
    })),
  });
}

async function upsertCategoryPack(catalog: Catalog, key: string): Promise<string> {
  const loaded = catalog.categoryPacks.get(key);
  if (!loaded) throw new Error(`未知品类包：${key}`);
  const { entry, pack } = loaded;
  const row = await prisma.categoryPack.upsert({
    where: { key_version: { key, version: entry.version } },
    update: { configJson: pack as Prisma.InputJsonValue, name: entry.name, status: packStatus(entry.status) },
    create: {
      key,
      name: entry.name,
      version: entry.version,
      configJson: pack as Prisma.InputJsonValue,
      status: packStatus(entry.status),
      maturity: entry.maturity,
    },
  });
  return row.id;
}

async function upsertPlatformRule(catalog: Catalog, key: string): Promise<string> {
  const loaded = catalog.platformRules.get(key);
  if (!loaded) throw new Error(`未知平台规则：${key}`);
  const { entry, rule } = loaded;
  const row = await prisma.platformRule.upsert({
    where: { key_version: { key, version: entry.version } },
    update: { configJson: rule as Prisma.InputJsonValue, name: entry.name },
    create: {
      key,
      name: entry.name,
      version: entry.version,
      configJson: rule as Prisma.InputJsonValue,
      status: 'ACTIVE',
    },
  });
  return row.id;
}

async function upsertTemplate(catalog: Catalog, templateId: string): Promise<string> {
  const loaded = catalog.templates.get(templateId);
  if (!loaded) throw new Error(`未知模板：${templateId}`);
  const { entry, template } = loaded;

  // 模板 id 跨环境稳定；每次生成只复用版本，不能新建模板，否则会不断产生重复行。
  await prisma.template.upsert({
    where: { id: templateId },
    update: {
      name: entry.name,
      categoryKey: entry.categoryKey,
      platformKeys: [],
      status: 'ACTIVE',
    },
    create: {
      id: templateId,
      name: entry.name,
      categoryKey: entry.categoryKey,
      platformKeys: [],
      status: 'ACTIVE',
    },
  });

  const version = await prisma.templateVersion.upsert({
    where: { templateId_version: { templateId, version: entry.version } },
    update: { configJson: template as Prisma.InputJsonValue },
    create: {
      templateId,
      version: entry.version,
      configJson: template as Prisma.InputJsonValue,
    },
  });

  await prisma.template.update({
    where: { id: templateId },
    data: { currentVersionId: version.id },
  });
  return version.id;
}

export interface SuiteResult {
  suiteId: string;
  promptDocIdByUnitKey: Map<string, string>;
}

/** 保存套图：Suite + 主图/详情 Plan + 表达层（PromptDoc / CopyDoc / MarketingCopy）。 */
export async function persistSuite(input: {
  catalog: Catalog;
  productId: string;
  request: {
    name: string;
    categoryKey: string;
    platformKey: string;
    templateId: string;
    subCategory?: string;
  };
  plan: ResolvedPlan;
  strategy: VisualStrategy;
  compiled: CompileResult;
  brief: ProductBrief;
  selectedSellingPoints: SelectedSellingPoint[];
  contents: PromptContent[];
  gate: GateResult;
  issues: string[];
  provider?: { id: string; model?: string | null } | null;
}): Promise<SuiteResult> {
  const categoryPackId = await upsertCategoryPack(input.catalog, input.request.categoryKey);
  const platformRuleId = await upsertPlatformRule(input.catalog, input.request.platformKey);
  const templateVersionId = await upsertTemplate(input.catalog, input.request.templateId);

  const snapshot = buildSnapshot({
    brief: input.brief,
    templateId: input.request.templateId,
    ...(input.request.subCategory ? { subCategory: input.request.subCategory } : {}),
    selectedSellingPoints: input.selectedSellingPoints,
    strategy: input.strategy,
    contents: input.contents,
    compiled: input.compiled,
    gate: input.gate,
    planIssues: input.issues,
    provider: input.provider ?? null,
  });
  const contentByKey = new Map(input.contents.map((content) => [content.unitKey, content]));

  const suite = await prisma.suite.create({
    data: {
      productId: input.productId,
      templateVersionId,
      categoryPackId,
      platformRuleId,
      name: input.request.name,
      styleJson: input.compiled.globalVisual as unknown as Prisma.InputJsonValue,
      snapshotJson: snapshot as unknown as Prisma.InputJsonValue,
      status: 'READY',
    },
  });

  await prisma.plan.createMany({
    data: [
      {
        suiteId: suite.id,
        kind: 'MAIN',
        strategyJson: {
          strategy: input.strategy,
          plan: input.plan.main,
        } as unknown as Prisma.InputJsonValue,
      },
      {
        suiteId: suite.id,
        kind: 'DETAIL',
        strategyJson: {
          strategy: input.strategy,
          plan: input.plan.detail,
        } as unknown as Prisma.InputJsonValue,
      },
    ],
  });

  const promptDocIdByUnitKey = new Map<string, string>();
  for (const prompt of input.compiled.prompts) {
    const doc = await prisma.promptDoc.create({
      data: {
        suiteId: suite.id,
        unitKey: prompt.unitKey,
        role: prompt.role,
        tier: 'core',
        kind: prompt.kind === 'main' ? 'MAIN' : 'DETAIL',
        prompt: prompt.prompt,
        negativePrompt: prompt.negativePrompt,
        paramsJson: {
          source: prompt.source,
          sellingPoint: prompt.sellingPoint,
          focus: prompt.focus,
          proof: prompt.proof,
          content: contentByKey.get(prompt.unitKey) ?? null,
          snapshotVersion: snapshot.version,
          mode: snapshot.mode,
          provider: snapshot.provider,
          validation: { passed: snapshot.validation.passed },
        } as unknown as Prisma.InputJsonValue,
        promptHash: prompt.promptHash,
        templateVersionId,
        compilerVersion: PROMPT_VERSION,
      },
    });
    promptDocIdByUnitKey.set(prompt.unitKey, doc.id);
  }

  for (const copy of input.compiled.copies) {
    await prisma.copyDoc.create({
      data: {
        suiteId: suite.id,
        unitKey: copy.unitKey,
        role: copy.role,
        headline: copy.headline,
        subhead: copy.subhead,
        bulletsJson: copy.bullets as Prisma.InputJsonValue,
        cta: copy.cta,
        priceText: copy.price,
      },
    });
  }

  const marketing = input.compiled.marketing;
  await prisma.marketingCopy.create({
    data: {
      suiteId: suite.id,
      title: marketing.title,
      shortDescription: marketing.shortDescription,
      bulletsJson: marketing.bullets as Prisma.InputJsonValue,
      detailIntro: marketing.detailIntro,
      keywordsJson: marketing.keywords as Prisma.InputJsonValue,
      promo: marketing.promo,
      tone: marketing.tone,
      complianceJson: marketing.compliance as Prisma.InputJsonValue,
    },
  });

  return { suiteId: suite.id, promptDocIdByUnitKey };
}

/** 结果页重新生成营销文案后回写落库套图；没有对应记录时静默跳过。 */
export async function updateMarketingCopy(suiteId: string, marketing: MarketingCopyDoc): Promise<void> {
  await prisma.marketingCopy.updateMany({
    where: { suiteId },
    data: {
      title: marketing.title,
      shortDescription: marketing.shortDescription,
      bulletsJson: marketing.bullets as Prisma.InputJsonValue,
      detailIntro: marketing.detailIntro,
      keywordsJson: marketing.keywords as Prisma.InputJsonValue,
      promo: marketing.promo,
      tone: marketing.tone,
      complianceJson: marketing.compliance as unknown as Prisma.InputJsonValue,
    },
  });
}

/** 用户在提示词预览里手改后，用最终文本重算哈希并回写，避免哈希与内容不一致。 */
export async function updatePromptDocs(
  suiteId: string,
  prompts: Array<{ unitKey: string; ratio: string; prompt: string; negativePrompt: string }>,
): Promise<void> {
  for (const prompt of prompts) {
    const promptHash = createHash('sha256')
      .update([prompt.unitKey, prompt.ratio, prompt.prompt, prompt.negativePrompt].join('\n'))
      .digest('hex');
    await prisma.promptDoc.updateMany({
      where: { suiteId, unitKey: prompt.unitKey },
      data: {
        prompt: prompt.prompt,
        negativePrompt: prompt.negativePrompt,
        promptHash,
        compilerVersion: PROMPT_VERSION,
      },
    });
  }
}

export interface GenerationItemResult {
  unitKey: string;
  role: string;
  status: 'SUCCEEDED' | 'FAILED';
  image?: string;
  error?: string;
}

/** 保存生成任务与成图（Asset + GenerationItem，按 unitKey 关联 PromptDoc）。 */
export async function persistGenerationJob(input: {
  suiteId: string;
  jobId: string;
  provider: string;
  model?: string | null;
  status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED';
  total: number;
  done: number;
  failed: number;
  items: GenerationItemResult[];
}): Promise<void> {
  const jobStatus = input.status === 'SUCCEEDED' ? 'SUCCEEDED' : input.status === 'PARTIAL' ? 'PARTIAL' : 'FAILED';

  await prisma.generationJob.create({
    data: {
      id: input.jobId,
      suiteId: input.suiteId,
      status: jobStatus,
      total: input.total,
      done: input.done,
      failed: input.failed,
      provider: input.provider,
      startedAt: new Date(),
      finishedAt: new Date(),
    },
  });

  for (const item of input.items) {
    let assetId: string | undefined;
    if (item.image) {
      const asset = await prisma.asset.create({
        data: {
          kind: 'GENERATED',
          storageKey: item.image,
          mime: 'image/png',
        },
      });
      assetId = asset.id;
    }
    const promptDoc = await prisma.promptDoc.findFirst({
      where: { suiteId: input.suiteId, unitKey: item.unitKey },
      select: { id: true, promptHash: true },
    });
    await prisma.generationItem.create({
      data: {
        jobId: input.jobId,
        suiteId: input.suiteId,
        unitKey: item.unitKey,
        role: item.role,
        tier: 'core',
        status: item.status,
        promptDocId: promptDoc?.id,
        promptHash: promptDoc?.promptHash,
        model: input.model ?? input.provider,
        assetId,
        errorMessage: item.error,
      },
    });
  }
}
