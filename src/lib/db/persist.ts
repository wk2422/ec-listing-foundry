/**
 * 业务数据落库（SQLite repository）。
 *
 * 对外签名与 Prisma 版保持一致，server/index.ts 不需要感知存储实现。
 * 所有 SQL 只允许出现在 src/lib/db/ 内；本文件是持久化边界。
 * 写库失败由调用方 try/catch 记录，不阻断主流程（方案 §6.4/§6.7）。
 */
import { createHash } from 'node:crypto';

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

import { bool, encodeJson, encodeList, nullable } from './json.js';
import { getDb, transaction } from './driver.js';
import { PACK_STATUS, type PackStatus } from './enums.js';
import { newId, nowIso } from './ids.js';

function packStatus(value: string): PackStatus {
  if (value === 'archived') return PACK_STATUS.ARCHIVED;
  if (value === 'draft') return PACK_STATUS.DRAFT;
  return PACK_STATUS.ACTIVE;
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
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare(
      `INSERT INTO products
        (id, name, categoryKey, platformKey, language, priceText, promoText, rawInput, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, 'zh-CN', ?, ?, ?, 'READY', ?, ?)`,
    )
    .run(
      id,
      input.name,
      input.categoryKey,
      input.platformKey,
      nullable(input.priceText),
      nullable(input.promoText),
      encodeJson(input.rawInput),
      now,
      now,
    );
  return id;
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

/** 保存卖点候选（含选择与排序），同一事务写入。 */
export async function persistSellingPoints(productId: string, selling: SellingPointInput[]): Promise<void> {
  if (!selling.length) return;
  transaction(() => {
    const statement = getDb().prepare(
      `INSERT INTO selling_points
        (id, productId, text, dimension, evidenceIds, source, confidence, risk, selected, sort, createdAt)
       VALUES (?, ?, ?, ?, ?, 'ai', ?, ?, ?, ?, ?)`,
    );
    const now = nowIso();
    selling.forEach((point, index) => {
      statement.run(
        newId(),
        productId,
        point.text,
        point.dimension,
        encodeList(point.evidenceIds),
        nullable(point.confidence),
        nullable(point.risk),
        bool(point.selected ?? false),
        point.sort ?? index,
        now,
      );
    });
  });
}

function upsertCategoryPack(catalog: Catalog, key: string): string {
  const loaded = catalog.categoryPacks.get(key);
  if (!loaded) throw new Error(`未知品类包：${key}`);
  const { entry, pack } = loaded;
  const now = nowIso();
  const row = getDb()
    .prepare(
      `INSERT INTO category_packs
        (id, key, name, configJson, version, status, maturity, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(key, version) DO UPDATE SET
         name = excluded.name,
         configJson = excluded.configJson,
         status = excluded.status,
         maturity = excluded.maturity,
         updatedAt = excluded.updatedAt
       RETURNING id`,
    )
    .get(
      newId(),
      key,
      entry.name,
      encodeJson(pack),
      entry.version,
      packStatus(entry.status),
      nullable(entry.maturity),
      now,
      now,
    );
  return String(row?.id ?? '');
}

function upsertPlatformRule(catalog: Catalog, key: string): string {
  const loaded = catalog.platformRules.get(key);
  if (!loaded) throw new Error(`未知平台规则：${key}`);
  const { entry, rule } = loaded;
  const now = nowIso();
  const row = getDb()
    .prepare(
      `INSERT INTO platform_rules
        (id, key, name, configJson, version, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
       ON CONFLICT(key, version) DO UPDATE SET
         name = excluded.name,
         configJson = excluded.configJson,
         updatedAt = excluded.updatedAt
       RETURNING id`,
    )
    .get(newId(), key, entry.name, encodeJson(rule), entry.version, now, now);
  return String(row?.id ?? '');
}

function upsertTemplate(catalog: Catalog, templateId: string): string {
  const loaded = catalog.templates.get(templateId);
  if (!loaded) throw new Error(`未知模板：${templateId}`);
  const { entry, template } = loaded;
  const now = nowIso();

  // 模板 id 跨环境稳定；每次生成只复用版本，不能新建模板，否则会不断产生重复行。
  getDb()
    .prepare(
      `INSERT INTO templates
        (id, name, categoryKey, platformKeys, status, createdAt, updatedAt)
       VALUES (?, ?, ?, '[]', 'ACTIVE', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         categoryKey = excluded.categoryKey,
         platformKeys = '[]',
         status = 'ACTIVE',
         updatedAt = excluded.updatedAt`,
    )
    .run(templateId, entry.name, entry.categoryKey, now, now);

  const version = getDb()
    .prepare(
      `INSERT INTO template_versions (id, templateId, version, configJson, createdAt)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(templateId, version) DO UPDATE SET configJson = excluded.configJson
       RETURNING id`,
    )
    .get(newId(), templateId, entry.version, encodeJson(template), now);

  const versionId = String(version?.id ?? '');
  getDb()
    .prepare('UPDATE templates SET currentVersionId = ?, updatedAt = ? WHERE id = ?')
    .run(versionId, now, templateId);
  return versionId;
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
  const now = nowIso();
  const suiteId = newId();
  const promptDocIdByUnitKey = new Map<string, string>();

  transaction(() => {
    const categoryPackId = upsertCategoryPack(input.catalog, input.request.categoryKey);
    const platformRuleId = upsertPlatformRule(input.catalog, input.request.platformKey);
    const templateVersionId = upsertTemplate(input.catalog, input.request.templateId);

    getDb()
      .prepare(
        `INSERT INTO suites
          (id, productId, templateVersionId, categoryPackId, platformRuleId, name, styleJson, snapshotJson, status, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'READY', ?, ?)`,
      )
      .run(
        suiteId,
        input.productId,
        templateVersionId,
        categoryPackId,
        platformRuleId,
        input.request.name,
        encodeJson(input.compiled.globalVisual),
        encodeJson(snapshot),
        now,
        now,
      );

    const planStatement = getDb().prepare(
      `INSERT INTO plans (id, suiteId, kind, version, strategyJson, createdAt) VALUES (?, ?, ?, 1, ?, ?)`,
    );
    planStatement.run(
      newId(),
      suiteId,
      'MAIN',
      encodeJson({ strategy: input.strategy, plan: input.plan.main }),
      now,
    );
    planStatement.run(
      newId(),
      suiteId,
      'DETAIL',
      encodeJson({ strategy: input.strategy, plan: input.plan.detail }),
      now,
    );

    const promptStatement = getDb().prepare(
      `INSERT INTO prompt_docs
        (id, suiteId, unitKey, role, tier, kind, prompt, negativePrompt, paramsJson,
         templateVersionId, compilerVersion, promptHash, createdAt)
       VALUES (?, ?, ?, ?, 'core', ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const prompt of input.compiled.prompts) {
      const docId = newId();
      promptStatement.run(
        docId,
        suiteId,
        prompt.unitKey,
        prompt.role,
        prompt.kind === 'main' ? 'MAIN' : 'DETAIL',
        prompt.prompt,
        nullable(prompt.negativePrompt),
        encodeJson({
          source: prompt.source,
          sellingPoint: prompt.sellingPoint,
          focus: prompt.focus,
          proof: prompt.proof,
          content: contentByKey.get(prompt.unitKey) ?? null,
          snapshotVersion: snapshot.version,
          mode: snapshot.mode,
          provider: snapshot.provider,
          validation: { passed: snapshot.validation.passed },
        }),
        templateVersionId,
        PROMPT_VERSION,
        prompt.promptHash,
        now,
      );
      promptDocIdByUnitKey.set(prompt.unitKey, docId);
    }

    const copyStatement = getDb().prepare(
      `INSERT INTO copy_docs
        (id, suiteId, unitKey, role, version, headline, subhead, bulletsJson, cta, priceText, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const copy of input.compiled.copies) {
      copyStatement.run(
        newId(),
        suiteId,
        copy.unitKey,
        copy.role,
        nullable(copy.headline),
        nullable(copy.subhead),
        encodeJson(copy.bullets),
        nullable(copy.cta),
        nullable(copy.price),
        now,
        now,
      );
    }

    const marketing = input.compiled.marketing;
    getDb()
      .prepare(
        `INSERT INTO marketing_copies
          (id, suiteId, title, shortDescription, bulletsJson, detailIntro, keywordsJson,
           promo, tone, complianceJson, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId(),
        suiteId,
        marketing.title,
        nullable(marketing.shortDescription),
        encodeJson(marketing.bullets),
        nullable(marketing.detailIntro),
        encodeJson(marketing.keywords),
        nullable(marketing.promo),
        nullable(marketing.tone),
        encodeJson(marketing.compliance),
        now,
        now,
      );
  });

  return { suiteId, promptDocIdByUnitKey };
}

/** 结果页重新生成营销文案后回写落库套图；没有对应记录时静默跳过。 */
export async function updateMarketingCopy(suiteId: string, marketing: MarketingCopyDoc): Promise<void> {
  getDb()
    .prepare(
      `UPDATE marketing_copies SET
         title = ?, shortDescription = ?, bulletsJson = ?, detailIntro = ?, keywordsJson = ?,
         promo = ?, tone = ?, complianceJson = ?, updatedAt = ?
       WHERE suiteId = ?`,
    )
    .run(
      marketing.title,
      nullable(marketing.shortDescription),
      encodeJson(marketing.bullets),
      nullable(marketing.detailIntro),
      encodeJson(marketing.keywords),
      nullable(marketing.promo),
      nullable(marketing.tone),
      encodeJson(marketing.compliance),
      nowIso(),
      suiteId,
    );
}

/** 用户在提示词预览里手改后，用最终文本重算哈希并回写，避免哈希与内容不一致。 */
export async function updatePromptDocs(
  suiteId: string,
  prompts: Array<{ unitKey: string; ratio: string; prompt: string; negativePrompt: string }>,
): Promise<void> {
  const statement = getDb().prepare(
    `UPDATE prompt_docs SET prompt = ?, negativePrompt = ?, promptHash = ?, compilerVersion = ?
     WHERE suiteId = ? AND unitKey = ?`,
  );
  for (const prompt of prompts) {
    const promptHash = createHash('sha256')
      .update([prompt.unitKey, prompt.ratio, prompt.prompt, prompt.negativePrompt].join('\n'))
      .digest('hex');
    statement.run(prompt.prompt, prompt.negativePrompt, promptHash, PROMPT_VERSION, suiteId, prompt.unitKey);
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
  const now = nowIso();
  transaction(() => {
    getDb()
      .prepare(
        `INSERT INTO generation_jobs
          (id, suiteId, status, total, done, failed, provider, createdAt, startedAt, finishedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.jobId, input.suiteId, input.status, input.total, input.done, input.failed, input.provider, now, now, now);

    const assetStatement = getDb().prepare(
      `INSERT INTO assets (id, kind, storageKey, mime, createdAt) VALUES (?, 'GENERATED', ?, 'image/png', ?)
       ON CONFLICT(storageKey) DO UPDATE SET kind = excluded.kind
       RETURNING id`,
    );
    const promptDocStatement = getDb().prepare(
      'SELECT id, promptHash FROM prompt_docs WHERE suiteId = ? AND unitKey = ? LIMIT 1',
    );
    const itemStatement = getDb().prepare(
      `INSERT INTO generation_items
        (id, jobId, suiteId, unitKey, role, tier, status, model, promptDocId, promptHash, assetId, errorMessage, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, 'core', ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const item of input.items) {
      let assetId: string | null = null;
      if (item.image) {
        const asset = assetStatement.get(newId(), item.image, now);
        assetId = asset ? String(asset.id) : null;
      }
      const promptDoc = promptDocStatement.get(input.suiteId, item.unitKey);
      itemStatement.run(
        newId(),
        input.jobId,
        input.suiteId,
        item.unitKey,
        item.role,
        item.status,
        input.model ?? input.provider,
        promptDoc ? String(promptDoc.id) : null,
        promptDoc ? String(promptDoc.promptHash) : null,
        assetId,
        nullable(item.error),
        now,
        now,
      );
    }
  });
}
