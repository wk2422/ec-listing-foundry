import type { CategoryPack, PlatformRule } from '../data/schemas.js';
import { generateMarketingCreative, type LlmMarketingCreative } from '../llm/marketing.js';
import type { LlmProvider } from '../llm/types.js';
import type { ProductBrief } from '../workflow/schemas.js';
import { moderateTexts } from './compliance.js';
import { buildMarketing } from './marketing.js';
import type { MarketingCopyDoc } from './types.js';

export interface MarketingDocInput {
  pack: CategoryPack;
  platform: PlatformRule;
  request: ProductBrief;
  selling: string[];
}

export interface MarketingDocOptions {
  llmProvider?: LlmProvider | null;
}

/** 把 AI 创意字段写入确定性营销文案包；空数组/空字符串不覆盖兜底字段。 */
export function applyMarketingCreative(
  marketing: MarketingCopyDoc,
  creative: LlmMarketingCreative,
): void {
  marketing.title = creative.title;
  marketing.shortDescription = creative.shortDescription;
  marketing.detailIntro = creative.detailIntro;
  const bullets = creative.bullets.filter(Boolean);
  if (bullets.length > 0) marketing.bullets = bullets;
}

/** 逐字段做平台/品类禁用词改写，返回命中的改写说明（调用方决定如何汇总）。 */
export function cleanMarketingFields(
  marketing: MarketingCopyDoc,
  pack: CategoryPack,
  platform: PlatformRule,
): string[] {
  const bannedWords = platform.copy.bannedWords;
  const bannedClaims = pack.compliance.bannedClaims;
  const flags: string[] = [];
  const clean = (text: string): string => {
    const result = moderateTexts([text], bannedWords, bannedClaims);
    flags.push(...result.flags);
    return result.cleaned[0] ?? '';
  };

  marketing.title = clean(marketing.title);
  marketing.shortDescription = clean(marketing.shortDescription);
  marketing.detailIntro = clean(marketing.detailIntro);
  marketing.bullets = marketing.bullets.map(clean).filter(Boolean);
  if (marketing.promo !== undefined) marketing.promo = clean(marketing.promo);
  return [...new Set(flags)];
}

/**
 * 只重新生成营销文案包，不重跑视觉策略、逐图内容或提示词。
 * 显式操作必须让模型失败可见：调用方负责把异常转换成重试提示。
 */
export async function generateMarketingDoc(
  input: MarketingDocInput,
  options: MarketingDocOptions = {},
): Promise<MarketingCopyDoc> {
  const provider = options.llmProvider;
  if (!provider) throw new Error('未配置文本模型，无法生成营销文案');

  const { pack, platform, request, selling } = input;
  const marketing = buildMarketing({
    productName: request.name,
    description: request.description,
    selling,
    priceText: request.priceText,
    promoText: request.promoText,
    priceMode: request.priceMode,
    pack,
  });

  const creative = await generateMarketingCreative(provider, {
    productName: request.name,
    description: request.description,
    selling,
    priceText: request.priceText,
    promoText: request.promoText,
    priceMode: request.priceMode,
    pack,
  });
  applyMarketingCreative(marketing, creative);

  const flags = cleanMarketingFields(marketing, pack, platform);
  marketing.compliance = { flags, rewritten: flags };
  return marketing;
}
