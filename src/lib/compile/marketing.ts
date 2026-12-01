import type { CategoryPack } from '../data/schemas.js';
import type { MarketingCopyDoc } from './types.js';

export interface MarketingContext {
  productName: string;
  description: string;
  selling: string[];
  priceText: string;
  promoText: string;
  priceMode: 'none' | 'provided';
  pack: CategoryPack;
}

function clip(value: string, max: number): string {
  if (max <= 0 || !value) return '';
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('');
}

function dedupe(items: string[]): string[] {
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

/** 生成用于商品发布/详情填写的营销文案包，与图内文字层分离。 */
export function buildMarketing(ctx: MarketingContext): MarketingCopyDoc {
  const pack = ctx.pack;
  const selling = ctx.selling;

  const title = clip(
    [ctx.productName, selling[0], selling[1]].filter(Boolean).join(' '),
    30,
  );

  const decisionQuestions = pack.decisionPath.map((step) => step.question).join('；');
  const description = clip(ctx.description, 80);
  const shortDescription = clip(
    `${ctx.productName}：${description || decisionQuestions}。${selling.slice(0, 3).join('、')}`,
    120,
  );

  const detailIntro = clip(
    `${description ? `${description}。` : `${decisionQuestions}。`}${selling.join('、')}。${pack.copyTone.tone}。`,
    300,
  );

  const keywords = dedupe([
    ...pack.aliases,
    ...pack.sellingDimensions.map((dimension) => dimension.name),
    ...selling.flatMap((item) => item.split(/[、，,。；;]/)).filter((item) => item.length >= 2),
  ]).slice(0, 12);

  return {
    title,
    shortDescription,
    bullets: selling.slice(0, 5),
    detailIntro,
    keywords,
    ...(ctx.priceMode === 'provided' && ctx.priceText.trim()
      ? { promo: ctx.promoText.trim() ? `${ctx.priceText.trim()}（原价 ${ctx.promoText.trim()}）` : ctx.priceText.trim() }
      : {}),
    tone: pack.copyTone.tone,
    compliance: { flags: [], rewritten: [] },
  };
}
