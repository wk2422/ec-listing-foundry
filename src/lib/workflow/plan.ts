import { compile } from '../compile/compile.js';
import { generateMarketingDoc } from '../compile/marketing-doc.js';
import type { CompileResult, MarketingCopyDoc } from '../compile/types.js';
import type { Catalog } from '../data/catalog.js';
import type { CategoryPack } from '../data/schemas.js';
import {
  buildRulePromptContents,
  buildRuleStrategy,
  generatePromptContents,
  generateVisualStrategy,
  LlmStrategyError,
} from '../llm/strategy.js';
import type { LlmProvider } from '../llm/types.js';
import {
  resolveFromCatalog,
  validatePlan,
  type ResolvedPlan,
} from '../plan/resolve.js';
import { checkReadiness } from './gate.js';
import {
  MarketingRequestSchema,
  PromptRequestSchema,
  RuleDraftRequestSchema,
  StrategyRequestSchema,
  type GateResult,
  type MarketingRequest,
  type ProductBrief,
  type PromptContent,
  type PromptRequest,
  type RuleDraftRequest,
  type StrategyRequest,
  type VisualStrategy,
} from './schemas.js';

export class PlanRequestError extends Error {
  readonly code: string;
  readonly issues: string[];

  constructor(message: string, code = 'PLAN_REQUEST_FAILED', issues: string[] = []) {
    super(issues.length ? `${message}: ${issues.join('; ')}` : message);
    this.name = 'PlanRequestError';
    this.code = code;
    this.issues = issues;
  }
}

export interface StrategyResult {
  plan: ResolvedPlan;
  gate: GateResult;
  issues: string[];
  strategy: VisualStrategy;
}

export interface CompiledResult {
  plan: ResolvedPlan;
  gate: GateResult;
  issues: string[];
  strategy: VisualStrategy;
  contents: PromptContent[];
  compiled: CompileResult;
}

export interface CreatePlanOptions {
  llmProvider?: LlmProvider | null;
}

function effectivePack(pack: CategoryPack, subCategory?: string): CategoryPack {
  if (!subCategory) return pack;
  const override = pack.subOverrides?.find((item) => item.subCategory === subCategory);
  if (!override) return pack;
  return {
    ...pack,
    sellingDimensions: override.sellingDimensions ?? pack.sellingDimensions,
    detailRecipe: override.detailRecipe ?? pack.detailRecipe,
    compliance: override.compliance ?? pack.compliance,
  };
}

function requireContext(catalog: Catalog, request: { brief: ProductBrief; templateId: string; subCategory?: string }) {
  const packEntry = catalog.categoryPacks.get(request.brief.categoryKey);
  const platformEntry = catalog.platformRules.get(request.brief.platformKey);
  const templateEntry = catalog.templates.get(request.templateId);
  if (!packEntry || !platformEntry || !templateEntry) {
    throw new PlanRequestError('品类、平台或模板版本不存在', 'UNKNOWN_CONTEXT');
  }
  const pack = effectivePack(packEntry.pack, request.subCategory);
  return {
    pack,
    platform: platformEntry.rule,
    template: templateEntry.template,
  };
}

function planFor(catalog: Catalog, request: StrategyRequest | PromptRequest | RuleDraftRequest): ResolvedPlan {
  return resolveFromCatalog(catalog, {
    packKey: request.brief.categoryKey,
    platformKey: request.brief.platformKey,
    templateId: request.templateId,
    ...(request.subCategory ? { subCategory: request.subCategory } : {}),
  });
}

function gateFor(request: {
  brief: ProductBrief;
  templateId: string;
  selectedSellingPoints: Array<{ text: string; evidenceIds: string[] }>;
}): GateResult {
  return checkReadiness({
    name: request.brief.name,
    categoryKey: request.brief.categoryKey,
    platformKey: request.brief.platformKey,
    templateId: request.templateId,
    imageCount: request.brief.imageCount,
    priceMode: request.brief.priceMode,
    priceText: request.brief.priceText,
    selectedSellingPoints: request.selectedSellingPoints,
  });
}

function assertReady(gate: GateResult): void {
  if (!gate.ok) {
    throw new PlanRequestError('就绪检查未通过', 'GATE_BLOCKED', gate.hard.map((issue) => issue.message));
  }
}

function sellingTexts(request: { selectedSellingPoints: Array<{ text: string }> }): string[] {
  return request.selectedSellingPoints.map((point) => point.text);
}

/** 第 3 步：生成结构计划 + 整套视觉策略。 */
export async function createStrategy(
  catalog: Catalog,
  input: unknown,
  options: CreatePlanOptions = {},
): Promise<StrategyResult> {
  const parsed = StrategyRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw new PlanRequestError(
      '策略请求不合法',
      'INVALID_STRATEGY_REQUEST',
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }
  const request = parsed.data;
  const { pack, platform, template } = requireContext(catalog, request);
  const plan = planFor(catalog, request);
  const gate = gateFor(request);
  assertReady(gate);

  const provider = options.llmProvider;
  if (!provider) {
    throw new PlanRequestError(
      '未配置文本模型，无法生成视觉策略。请先在设置里配置模型，或手动生成规则草稿。',
      'AI_UNAVAILABLE',
    );
  }

  let strategy: VisualStrategy;
  try {
    strategy = await generateVisualStrategy(provider, {
      brief: request.brief,
      selling: request.selectedSellingPoints,
      pack,
      platform,
      template,
      plan,
    });
  } catch (error) {
    if (error instanceof LlmStrategyError) {
      throw new PlanRequestError('视觉策略生成失败', 'STRATEGY_FAILED', error.issues);
    }
    throw new PlanRequestError(
      `视觉策略生成失败：${error instanceof Error ? error.message : '未知错误'}`,
      'STRATEGY_FAILED',
    );
  }

  return { plan, gate, issues: validatePlan(plan), strategy };
}

/** 第 4 步：按已确认策略生成每张图的画面内容，并编译成固定格式提示词。 */
export async function createPrompts(
  catalog: Catalog,
  input: unknown,
  options: CreatePlanOptions = {},
): Promise<CompiledResult> {
  const parsed = PromptRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw new PlanRequestError(
      '提示词请求不合法',
      'INVALID_PROMPT_REQUEST',
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }
  const request = parsed.data;
  const { pack, platform, template } = requireContext(catalog, request);
  const plan = planFor(catalog, request);
  const gate = gateFor(request);
  assertReady(gate);

  const provider = options.llmProvider;
  if (!provider) {
    throw new PlanRequestError(
      '未配置文本模型，无法生成提示词。请先在设置里配置模型，或手动生成规则草稿。',
      'AI_UNAVAILABLE',
    );
  }

  let contents;
  try {
    contents = await generatePromptContents(provider, {
      brief: request.brief,
      selling: request.selectedSellingPoints,
      pack,
      platform,
      template,
      plan,
      strategy: request.strategy,
      ...(request.unitKeys ? { unitKeys: request.unitKeys } : {}),
      ...(request.existingContents ? { existingContents: request.existingContents } : {}),
    });
  } catch (error) {
    if (error instanceof LlmStrategyError) {
      throw new PlanRequestError('提示词生成失败', 'PROMPT_FAILED', error.issues);
    }
    throw new PlanRequestError(
      `提示词生成失败：${error instanceof Error ? error.message : '未知错误'}`,
      'PROMPT_FAILED',
    );
  }

  let compiled: CompileResult;
  try {
    compiled = await compile(
      {
        plan,
        pack,
        platform,
        request: request.brief,
        selling: sellingTexts(request),
        strategy: request.strategy,
        contents,
        // 单张重写会带回已有内容，此时按内容集合编译；首次生成则只编译参与本轮提示词生成的图位。
        unitKeys: contents.map((content) => content.unitKey),
        textMode: request.textMode,
      },
      { llmProvider: provider },
    );
  } catch (error) {
    throw new PlanRequestError(
      `提示词编译失败：${error instanceof Error ? error.message : '未知错误'}`,
      'COMPILE_FAILED',
    );
  }

  return { plan, gate, issues: validatePlan(plan), strategy: request.strategy, contents, compiled };
}

/** 用户手动点“生成规则草稿”时才调用；不使用任何 AI，也不使用已删除的品类视觉规范/候选库。 */
export async function createRuleDraft(catalog: Catalog, input: unknown): Promise<CompiledResult> {
  const parsed = RuleDraftRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw new PlanRequestError(
      '规则草稿请求不合法',
      'INVALID_RULE_DRAFT_REQUEST',
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }
  const request = parsed.data;
  const { pack, platform, template } = requireContext(catalog, request);
  const plan = planFor(catalog, request);
  const gate = gateFor(request);
  assertReady(gate);

  const strategy = buildRuleStrategy({
    brief: request.brief,
    selling: request.selectedSellingPoints,
    pack,
    platform,
    template,
    plan,
  });
  const contents = buildRulePromptContents({
    brief: request.brief,
    selling: request.selectedSellingPoints,
    pack,
    platform,
    template,
    plan,
    strategy,
  }).filter((content) => !request.unitKeys?.length || request.unitKeys.includes(content.unitKey));
  const compiled = await compile(
    {
      plan,
      pack,
      platform,
      request: request.brief,
      selling: sellingTexts(request),
      strategy,
      contents,
      ...(request.unitKeys?.length ? { unitKeys: request.unitKeys } : {}),
      textMode: request.textMode,
    },
    { llmProvider: null },
  );
  return { plan, gate, issues: validatePlan(plan), strategy, contents, compiled };
}

/** 结果页「重新生成营销文案」：只重写文案包，不触碰策略、提示词和已生成图片。 */
export async function createMarketing(
  catalog: Catalog,
  input: unknown,
  options: CreatePlanOptions = {},
): Promise<MarketingCopyDoc> {
  const parsed = MarketingRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw new PlanRequestError(
      '营销文案请求不合法',
      'INVALID_MARKETING_REQUEST',
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }
  const request: MarketingRequest = parsed.data;
  const packEntry = catalog.categoryPacks.get(request.brief.categoryKey);
  const platformEntry = catalog.platformRules.get(request.brief.platformKey);
  if (!packEntry || !platformEntry) {
    throw new PlanRequestError('品类或平台不存在', 'UNKNOWN_CONTEXT');
  }

  const provider = options.llmProvider;
  if (!provider) {
    throw new PlanRequestError(
      '未配置文本模型，无法重新生成营销文案。请先在设置里配置模型。',
      'AI_UNAVAILABLE',
    );
  }

  const selling = request.selling?.length
    ? [...new Set(request.selling)]
    : sellingTexts(request);
  try {
    return await generateMarketingDoc(
      {
        pack: effectivePack(packEntry.pack, request.subCategory),
        platform: platformEntry.rule,
        request: request.brief,
        selling,
      },
      { llmProvider: provider },
    );
  } catch (error) {
    throw new PlanRequestError(
      `营销文案生成失败：${error instanceof Error ? error.message : '未知错误'}`,
      'MARKETING_FAILED',
    );
  }
}
