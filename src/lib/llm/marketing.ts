import { z } from 'zod';

import type { CategoryPack } from '../data/schemas.js';
import { safeParseObject } from './json.js';
import type { LlmProvider } from './types.js';

export const MARKETING_TEMPERATURE = 0.7;

export interface LlmMarketingCreative {
  title: string;
  shortDescription: string;
  bullets: string[];
  detailIntro: string;
}

export interface MarketingCreativeContext {
  productName: string;
  description: string;
  selling: string[];
  priceText: string;
  promoText: string;
  priceMode: 'none' | 'provided';
  pack: Pick<CategoryPack, 'aliases' | 'decisionPath' | 'copyTone'>;
}

const LlmMarketingSchema = z.object({
  title: z.string().min(1),
  shortDescription: z.string().min(1),
  bullets: z.array(z.string()).max(6).default([]),
  detailIntro: z.string().default(''),
});

// 与 buildMarketing 保持一致的长度上限
const LIMITS = { title: 30, short: 120, intro: 300, bullet: 20, bullets: 5 } as const;

function clip(value: string, max: number): string {
  if (max <= 0 || !value) return '';
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('');
}

/** 用真实 LLM 生成营销文案包的创意字段（标题/短描述/短卖点/详情开场白）。 */
export async function generateMarketingCreative(
  provider: LlmProvider,
  ctx: MarketingCreativeContext,
): Promise<LlmMarketingCreative> {
  const tone = ctx.pack.copyTone.tone;
  const sellingLines = ctx.selling.map((item, index) => `${index + 1}. ${item}`).join('\n');
  const priceLine =
    ctx.priceMode === 'provided' && ctx.priceText.trim()
      ? `价格：${ctx.priceText.trim()}${ctx.promoText.trim() ? `（原价 ${ctx.promoText.trim()}）` : ''}`
      : '价格：无';

  const system = '你是电商营销文案专家。根据商品名、卖点与语气，生成用于商品发布/详情填写的营销文案包。只输出 JSON。';
  const user = `商品名称：${ctx.productName}
语气风格：${tone}

商品描述：
${ctx.description || '（无）'}

已选卖点：
${sellingLines || '（无）'}

${priceLine}

请生成营销文案包，规则：
- title：商品标题，≤${LIMITS.title} 字，品名 + 核心卖点，不堆砌关键词。
- shortDescription：一句话短描述，≤${LIMITS.short} 字，讲清「是什么 + 为何值得买」。
- bullets：${LIMITS.bullets} 条短卖点，每条 ≤${LIMITS.bullet} 字，具体有画面感。
- detailIntro：详情开场白，≤${LIMITS.intro} 字，自然口语化，贴合「${tone}」语气。

输出 JSON：
{"title":"...","shortDescription":"...","bullets":["...","..."],"detailIntro":"..."}`;

  const result = await provider.chat({
    system,
    messages: [{ role: 'user', content: user }],
    temperature: MARKETING_TEMPERATURE,
    maxTokens: 4096,
    json: true,
  });

  const raw = result.json ?? safeParseObject(result.text);
  const parsed = LlmMarketingSchema.parse(raw);

  return {
    title: clip(parsed.title, LIMITS.title),
    shortDescription: clip(parsed.shortDescription, LIMITS.short),
    bullets: parsed.bullets.slice(0, LIMITS.bullets).map((item) => clip(item, LIMITS.bullet)).filter(Boolean),
    detailIntro: clip(parsed.detailIntro, LIMITS.intro),
  };
}
