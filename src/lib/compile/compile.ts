import { createHash } from 'node:crypto';

import type { CategoryPack, PlatformRule } from '../data/schemas.js';
import { generateCopyCreative, type CopyUnit } from '../llm/copy.js';
import { generateMarketingCreative } from '../llm/marketing.js';
import type { LlmProvider } from '../llm/types.js';
import type { ResolvedPlan } from '../plan/resolve.js';
import type { ProductBrief, PromptContent, VisualStrategy } from '../workflow/schemas.js';
import { moderateTexts } from './compliance.js';
import { buildCopy } from './copy.js';
import { buildMarketing } from './marketing.js';
import { applyMarketingCreative, cleanMarketingFields } from './marketing-doc.js';
import {
  buildPrompt,
  hasCopyText,
  negativePrompt,
  platformPromptSuffix,
  type PromptTextMode,
} from './prompt.js';
import type { CompileResult, CompiledCopy, CompiledPrompt } from './types.js';
import { visualFromStrategy } from './visual.js';

export interface CompileInput {
  plan: ResolvedPlan;
  pack: CategoryPack;
  platform: PlatformRule;
  request: ProductBrief;
  /** 用户选中的卖点，按优先级排序。 */
  selling: string[];
  strategy: VisualStrategy;
  contents: PromptContent[];
  /** 只编译参与本轮提示词生成的图位；为空时编译全部图位。 */
  unitKeys?: string[];
  /** overlay = 只出摄影底图（默认）；baked = 文案直接进入生图提示词。 */
  textMode?: PromptTextMode;
}

export interface CompileOptions {
  llmProvider?: LlmProvider | null;
}

export class CompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompileError';
  }
}

function hashPrompt(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\n')).digest('hex');
}

/** 把结构计划 + AI 视觉策略 + AI 画面内容编译成最终提示词、文案层与营销文案包。 */
export async function compile(input: CompileInput, options: CompileOptions = {}): Promise<CompileResult> {
  const { plan, pack, platform, request, strategy, contents } = input;
  const visual = visualFromStrategy(strategy);
  const selectedSelling = [...new Set(strategy.units.map((unit) => unit.sellingPoint).filter(Boolean))];
  const sellingForCopy = selectedSelling.length ? selectedSelling : input.selling;
  const copyCtx = {
    productName: request.name,
    selling: sellingForCopy,
    priceText: request.priceText,
    priceMode: request.priceMode,
  };

  if (!strategy.units.length) throw new CompileError('视觉策略没有图位计划');
  if (!contents.length) throw new CompileError('提示词内容为空');

  const strategyByKey = new Map(strategy.units.map((unit) => [unit.unitKey, unit]));
  const contentByKey = new Map(contents.map((content) => [content.unitKey, content]));
  const allowedKeys = input.unitKeys?.length ? new Set(input.unitKeys) : null;
  const textMode = input.textMode ?? 'overlay';

  const pairs: Array<{
    unit: ResolvedPlan['main']['order'][number] | ResolvedPlan['detail']['order'][number];
    kind: 'main' | 'detail';
    strategyUnit: VisualStrategy['units'][number];
    content: PromptContent;
  }> = [];
  const copies: CompiledCopy[] = [];

  const addUnit = (
    unit: ResolvedPlan['main']['order'][number] | ResolvedPlan['detail']['order'][number],
    kind: 'main' | 'detail',
  ): void => {
    if (allowedKeys && !allowedKeys.has(unit.key)) return;
    const strategyUnit = strategyByKey.get(unit.key);
    const content = contentByKey.get(unit.key);
    if (!strategyUnit) throw new CompileError(`视觉策略缺少图位：${unit.key}`);
    if (!content) throw new CompileError(`提示词内容缺少图位：${unit.key}`);
    pairs.push({ unit, kind, strategyUnit, content });
    copies.push(buildCopy(unit, kind, copyCtx));
  };

  for (const slot of plan.main.order) addUnit(slot, 'main');
  for (const screen of plan.detail.order) addUnit(screen, 'detail');
  if (!pairs.length) throw new CompileError('没有可编译的图位');

  const units: CopyUnit[] = [
    ...plan.main.order.map((slot) => ({ ...slot, kind: 'main' as const })),
    ...plan.detail.order.map((screen) => ({ ...screen, kind: 'detail' as const })),
  ].filter((unit) => !allowedKeys || allowedKeys.has(unit.key)).map((unit) => ({
    unitKey: unit.key,
    kind: unit.kind,
    role: unit.role,
    name: unit.name,
    headlineMax: unit.copyBudget.headlineMax,
    subheadMax: unit.copyBudget.subheadMax,
    bulletCount: unit.copyBudget.bulletCount,
    bulletMax: unit.copyBudget.bulletMax,
  }));

  const fallback: Record<string, { headline: string; subhead: string; bullets: string[] }> = {};
  for (const copy of copies) {
    fallback[copy.unitKey] = { headline: copy.headline, subhead: copy.subhead, bullets: copy.bullets };
  }
  const provider = options.llmProvider;
  const copyBase = {
    productName: request.name,
    tone: pack.copyTone.tone,
    selling: sellingForCopy,
    description: request.description,
    priceText: request.priceText,
    priceMode: request.priceMode,
    fallback,
  } as const;
  const copyCreativePromise = provider
    ? Promise.all([
        generateCopyCreative(provider, {
          ...copyBase,
          units: units.filter((unit) => unit.kind === 'main'),
        }).catch(() => [] as Awaited<ReturnType<typeof generateCopyCreative>>),
        generateCopyCreative(provider, {
          ...copyBase,
          units: units.filter((unit) => unit.kind === 'detail'),
        }).catch(() => [] as Awaited<ReturnType<typeof generateCopyCreative>>),
      ]).then(([mainCreative, detailCreative]) => [...mainCreative, ...detailCreative])
    : Promise.resolve([] as Awaited<ReturnType<typeof generateCopyCreative>>);
  const marketingCreativePromise = provider
    ? generateMarketingCreative(provider, {
        productName: request.name,
        description: request.description,
        selling: sellingForCopy,
        priceText: request.priceText,
        promoText: request.promoText,
        priceMode: request.priceMode,
        pack,
      }).catch(() => null)
    : Promise.resolve(null);
  const [creative, marketingCreative] = await Promise.all([copyCreativePromise, marketingCreativePromise]);

  if (creative.length) {
    const creativeByKey = new Map(creative.map((item) => [item.unitKey, item]));
    for (const copy of copies) {
      const item = creativeByKey.get(copy.unitKey);
      if (!item) continue;
      copy.headline = item.headline;
      copy.subhead = item.subhead;
      copy.bullets = item.bullets;
    }
  }

  // 合规：对文案层与营销文案逐字段做禁用词改写，并汇总记录
  const bannedWords = platform.copy.bannedWords;
  const bannedClaims = pack.compliance.bannedClaims;
  const flags: string[] = [];
  const clean = (text: string): string => {
    const result = moderateTexts([text], bannedWords, bannedClaims);
    flags.push(...result.flags);
    return result.cleaned[0] ?? '';
  };

  for (const copy of copies) {
    copy.headline = clean(copy.headline);
    copy.subhead = clean(copy.subhead);
    copy.bullets = copy.bullets.map(clean);
    copy.cta = clean(copy.cta);
    if (copy.price !== undefined) copy.price = clean(copy.price);
  }

  // 文案定稿后再编译提示词：baked 模式需要把文案写进画面。
  const copyByKey = new Map(copies.map((copy) => [copy.unitKey, copy]));
  const providedPrice = request.priceMode === 'provided' ? request.priceText.trim() : '';
  const prompts: CompiledPrompt[] = pairs.map(({ unit, kind, strategyUnit, content }) => {
    const baseCopy = copyByKey.get(unit.key);
    // 文案入图时把价格和兜底文案补进画面文字；文案层本身不改，避免影响 overlay 合成。
    // 白底图保持无字抠图，不加任何价格或文案。
    const needsBakedText = textMode === 'baked' && unit.role !== 'packshot';
    const promptCopy =
      baseCopy && needsBakedText
        ? {
            ...baseCopy,
            ...(hasCopyText(baseCopy)
              ? {}
              : { headline: strategyUnit.sellingPoint, subhead: strategyUnit.focus }),
            ...(!baseCopy.price && providedPrice ? { price: providedPrice } : {}),
          }
        : baseCopy;
    const allowText = needsBakedText && hasCopyText(promptCopy);
    const prompt = buildPrompt(
      unit,
      kind,
      { visual, strategy, strategyUnit, content },
      { textMode, ...(promptCopy ? { copy: promptCopy } : {}) },
    ) + platformPromptSuffix(platform, unit);
    const negative = negativePrompt({ visual, content }, { allowText });
    return {
      unitKey: unit.key,
      kind,
      role: unit.role,
      name: unit.name,
      ratio: unit.ratio,
      prompt,
      negativePrompt: negative,
      textMode,
      promptHash: hashPrompt(unit.key, unit.ratio, prompt, negative),
      source: strategy.source,
      sellingPoint: strategyUnit.sellingPoint,
      focus: strategyUnit.focus,
      proof: strategyUnit.proof,
    };
  });

  const marketing = buildMarketing({
    productName: request.name,
    description: request.description,
    selling: sellingForCopy,
    priceText: request.priceText,
    promoText: request.promoText,
    priceMode: request.priceMode,
    pack,
  });
  if (marketingCreative) applyMarketingCreative(marketing, marketingCreative);

  const marketingFlags = cleanMarketingFields(marketing, pack, platform);
  const allFlags = [...new Set([...flags, ...marketingFlags])];
  marketing.compliance = {
    flags: allFlags,
    rewritten: allFlags,
  };

  return { globalVisual: visual, prompts, copies, marketing };
}
