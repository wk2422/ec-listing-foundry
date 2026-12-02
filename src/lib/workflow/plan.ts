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
  generateVisualStrategyParallel,
  LlmStrategyError,
  type StrategyPartialEvent,
} from '../llm/strategy.js';
import { withRateLimitRetry } from '../llm/retry.js';
import type { LlmProvider } from '../llm/types.js';
import {
  resolveFromCatalog,
  validatePlan,
  type ResolvedPlan,
} from '../plan/resolve.js';
import { checkReadiness } from './gate.js';
import {
  describePromptIssues,
  MarketingRequestSchema,
  promptStrategyIssues,
  PromptRequestSchema,
  RuleDraftRequestSchema,
  StrategyRequestSchema,
  type GateResult,
  type MarketingRequest,
  type ProductBrief,
  type PromptContent,
  type PromptRequest,
  type PromptStrategyUnitMeta,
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

export type StrategyStreamEvent =
  | { type: 'init'; plan: ResolvedPlan; gate: GateResult; issues: string[] }
  | { type: 'retry'; attempt: number; maxAttempts: number; message: string }
  | StrategyPartialEvent;

export interface CreatePlanOptions {
  llmProvider?: LlmProvider | null;
  /** 桌面/CLI 的交互请求使用并发生成；测试默认走单次生成。 */
  parallel?: boolean;
  /** 流式接口使用：plan 确定后立刻回调 init，全局/图位完成时回调部分结果。 */
  onEvent?: (event: StrategyStreamEvent) => void;
  /** 整轮重试的等待时间；测试可传 0 避免拖慢用例。 */
  retryDelaysMs?: number[];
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

/** 请求里要生成提示词的图位；为空表示全部图位。 */
function planUnitMetas(plan: ResolvedPlan, unitKeys?: string[]): PromptStrategyUnitMeta[] {
  const all = [...plan.main.order, ...plan.detail.order].map((unit) => ({
    unitKey: unit.key,
    role: unit.role,
    name: unit.name,
  }));
  if (!unitKeys?.length) return all;
  const wanted = new Set(unitKeys);
  return all.filter((unit) => wanted.has(unit.unitKey));
}

/**
 * 提示词生成前检查「可编辑」的视觉策略是否覆盖了本轮要生成的图位。
 * 不覆盖时给出中文提示，而不是等到编译阶段报“提示词请求数据不完整”。
 */
function assertStrategyCoversRequest(strategy: unknown, plan: ResolvedPlan, unitKeys?: string[]): void {
  const issues = promptStrategyIssues(strategy, planUnitMetas(plan, unitKeys));
  if (issues.length) {
    throw new PlanRequestError(
      '视觉策略不完整，请返回视觉风格页确认或重新生成',
      'INCOMPLETE_STRATEGY',
      issues,
    );
  }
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
      '未配置文本模型，无法生成视觉策略。请先在设置里配置模型后重试。',
      'AI_UNAVAILABLE',
    );
  }
  options.onEvent?.({ type: 'init', plan, gate, issues: validatePlan(plan) });

  const strategyInput = {
    brief: request.brief,
    selling: request.selectedSellingPoints,
    pack,
    platform,
    template,
    plan,
  };
  const maxAttempts = 3;
  let strategy: VisualStrategy | null = null;
  let lastError: unknown;
  let attemptsMade = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attemptsMade = attempt;
    try {
      if (options.parallel) {
        try {
          strategy = await generateVisualStrategyParallel(provider, strategyInput, options.onEvent);
        } catch (error) {
          // 并发生成格式异常时回退到原来的单次生成，避免功能不可用。
          if (!(error instanceof LlmStrategyError)) throw error;
          strategy = await generateVisualStrategy(provider, strategyInput);
        }
      } else {
        strategy = await generateVisualStrategy(provider, strategyInput);
      }
      break;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      // 鉴权/Key 错误重试没有意义，直接给出配置提示。
      if (/401|403|api key|authentication|鉴权|未配置文本模型/i.test(message)) break;
      if (attempt >= maxAttempts) break;
      options.onEvent?.({
        type: 'retry',
        attempt: attempt + 1,
        maxAttempts,
        message: message.slice(0, 160),
      });
      const delays = options.retryDelaysMs ?? [2_000, 5_000];
      const rateLimited = /429|rate.?limit|too many requests|限流/i.test(message);
      const delay = rateLimited ? (attempt === 1 ? 5_000 : 12_000) : delays[attempt - 1] ?? 3_000;
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }

  if (!strategy) {
    const detail = lastError instanceof Error ? lastError.message : String(lastError ?? '未知错误');
    const issues = lastError instanceof LlmStrategyError ? lastError.issues : [];
    const authFailed = /401|403|api key|authentication|鉴权|未配置文本模型/i.test(detail);
    const message = authFailed
      ? `视觉策略生成失败：${detail}。请检查「模型与密钥」中的接入方式、Base URL 和 Key，然后手动点击重新生成。`
      : attemptsMade >= maxAttempts
        ? `视觉策略生成失败：已自动重试 ${maxAttempts} 轮，仍没有得到有效 JSON。可能是模型超时、限流、响应被截断或该模型不支持 JSON 输出。请稍后手动点击「重新生成」，或在系统设置更换文本模型。`
        : `视觉策略生成失败：${detail}。请稍后手动点击重新生成。`;
    throw new PlanRequestError(message, 'STRATEGY_FAILED', [...new Set([detail, ...issues])].slice(0, 6));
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
      '提示词请求数据不完整',
      'INVALID_PROMPT_REQUEST',
      describePromptIssues(parsed.error.issues),
    );
  }
  const request = parsed.data;
  const { pack, platform, template } = requireContext(catalog, request);
  const plan = planFor(catalog, request);
  const gate = gateFor(request);
  assertReady(gate);
  assertStrategyCoversRequest(request.strategy, plan, request.unitKeys);

  const provider = options.llmProvider;
  if (!provider) {
    throw new PlanRequestError(
      '未配置文本模型，无法生成提示词。请先在设置里配置模型后重试。',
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

export type PromptStreamEvent =
  | { type: 'init'; plan: ResolvedPlan; gate: GateResult; issues: string[] }
  | { type: 'partial'; compiled: CompileResult; contents: PromptContent[] };

/** 提示词流式生成：按图位分块并发请求，每完成一块就编译并回传该块提示词。 */
export async function streamPrompts(
  catalog: Catalog,
  input: unknown,
  options: CreatePlanOptions,
  onEvent: (event: PromptStreamEvent) => void,
): Promise<CompiledResult> {
  const parsed = PromptRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw new PlanRequestError(
      '提示词请求数据不完整',
      'INVALID_PROMPT_REQUEST',
      describePromptIssues(parsed.error.issues),
    );
  }
  const request = parsed.data;
  const { pack, platform, template } = requireContext(catalog, request);
  const plan = planFor(catalog, request);
  const gate = gateFor(request);
  assertReady(gate);
  assertStrategyCoversRequest(request.strategy, plan, request.unitKeys);
  const provider = options.llmProvider;
  if (!provider) {
    throw new PlanRequestError(
      '未配置文本模型，无法生成提示词。请先在设置里配置模型后重试。',
      'AI_UNAVAILABLE',
    );
  }

  const allKeys = [...plan.main.order, ...plan.detail.order].map((unit) => unit.key);
  const targetKeys = (request.unitKeys?.length ? request.unitKeys : allKeys)
    .filter((key) => allKeys.includes(key));
  if (!targetKeys.length) {
    throw new PlanRequestError('没有需要生成提示词的图位', 'INVALID_PROMPT_REQUEST');
  }
  onEvent({ type: 'init', plan, gate, issues: validatePlan(plan) });

  const accumulated = new Map<string, PromptContent>();
  const emitPartial = async (): Promise<void> => {
    const contents = targetKeys
      .map((key) => accumulated.get(key))
      .filter((content): content is PromptContent => Boolean(content));
    if (!contents.length) return;
    const compiled = await compile(
      {
        plan,
        pack,
        platform,
        request: request.brief,
        selling: sellingTexts(request),
        strategy: request.strategy,
        contents,
        unitKeys: contents.map((content) => content.unitKey),
        textMode: request.textMode,
      },
      { llmProvider: null },
    );
    onEvent({ type: 'partial', compiled, contents });
  };

  try {
    const pending = [...targetKeys];
    const workers = Array.from({ length: Math.min(3, pending.length) }, async () => {
      for (;;) {
        const unitKey = pending.shift();
        if (!unitKey) break;
        const contents = await withRateLimitRetry(
          () =>
            generatePromptContents(provider, {
              brief: request.brief,
              selling: request.selectedSellingPoints,
              pack,
              platform,
              template,
              plan,
              strategy: request.strategy,
              unitKeys: [unitKey],
              ...(request.existingContents ? { existingContents: request.existingContents } : {}),
            }),
          '生成提示词',
          { attempts: 2, delays: [3_000] },
        );
        for (const content of contents) accumulated.set(content.unitKey, content);
        await emitPartial();
      }
    });
    await Promise.all(workers);
  } catch (error) {
    if (error instanceof LlmStrategyError) {
      throw new PlanRequestError('提示词生成失败', 'PROMPT_FAILED', error.issues);
    }
    throw new PlanRequestError(
      `提示词生成失败：${error instanceof Error ? error.message : '未知错误'}`,
      'PROMPT_FAILED',
    );
  }

  const contents = targetKeys
    .map((key) => accumulated.get(key))
    .filter((content): content is PromptContent => Boolean(content));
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
