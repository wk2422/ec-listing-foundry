import { z } from 'zod';

import { safeParseObject } from './json.js';
import type { LlmProvider } from './types.js';

export const COPY_TEMPERATURE = 0.7;

export interface CopyUnit {
  unitKey: string;
  kind: 'main' | 'detail';
  role: string;
  name: string;
  headlineMax: number;
  subheadMax: number;
  bulletCount: number;
  bulletMax: number;
}

export interface CopyFallback {
  headline: string;
  subhead: string;
  bullets: string[];
}

export interface CopyCreativeContext {
  productName: string;
  tone: string;
  selling: string[];
  description: string;
  priceText: string;
  priceMode: 'none' | 'provided';
  units: CopyUnit[];
  fallback: Record<string, CopyFallback>;
}

export interface LlmCopyCreative {
  unitKey: string;
  headline: string;
  subhead: string;
  bullets: string[];
}

const LlmCopySchema = z.object({
  units: z.array(
    z.object({
      unitKey: z.string().min(1),
      headline: z.string().default(''),
      subhead: z.string().default(''),
      bullets: z.array(z.string()).default([]),
    }),
  ),
});

function clip(value: string, max: number): string {
  if (max <= 0 || !value) return '';
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('');
}

/** 价格只由确定性层注入，LLM 生成的文案里出现的价格样式一律剔除。 */
function stripPrice(value: string): string {
  return value
    .replace(/¥\s?\d[\d,.]*/g, '')
    .replace(/\d[\d,.]*\s?元/g, '')
    .trim();
}

function hasBudget(unit: CopyUnit): boolean {
  return unit.headlineMax > 0 || unit.subheadMax > 0 || unit.bulletCount > 0;
}

function fallbackFor(ctx: CopyCreativeContext, unit: CopyUnit): CopyFallback {
  return ctx.fallback[unit.unitKey] ?? { headline: '', subhead: '', bullets: [] };
}

/**
 * 用真实 LLM 生成图内文案层（headline/subhead/bullets），返回全部请求图位的结果。
 * 未返回的图位、超预算字段、价格样式均回退/裁剪到确定性文案，保证不引入新事实。
 */
export async function generateCopyCreative(
  provider: LlmProvider,
  ctx: CopyCreativeContext,
): Promise<LlmCopyCreative[]> {
  const targets = ctx.units.filter(hasBudget);
  if (targets.length === 0) return [];

  const unitLines = targets
    .map((unit) => {
      const base = fallbackFor(ctx, unit);
      return `- ${unit.unitKey}（${unit.kind}/${unit.role} ${unit.name}）：主标题≤${unit.headlineMax}字，副标题≤${unit.subheadMax}字，短卖点≤${unit.bulletCount}条且每条≤${unit.bulletMax}字。基准文案：${base.headline || '无'} / ${base.subhead || '无'} / ${base.bullets.join('、') || '无'}`;
    })
    .join('\n');

  const system =
    '你是电商图内文案编辑。只使用商品描述与卖点改写短文案，不新增参数、认证、价格、销量或功效承诺；白底图与无预算图位不输出文案。只输出 JSON。';
  const user = `商品名称：${ctx.productName}
语气风格：${ctx.tone}

商品描述：
${ctx.description || '（无）'}

已选卖点（按优先级）：
${ctx.selling.map((item, index) => `${index + 1}. ${item}`).join('\n') || '（无）'}

价格：${ctx.priceMode === 'provided' ? ctx.priceText : '无（禁止输出价格）'}

请为以下图位生成文案：
${unitLines}

输出 JSON：
{"units":[{"unitKey":"...","headline":"...","subhead":"...","bullets":["..."]}]}
要求：只输出上面的 unitKey；预算为 0 的字段填空字符串或空数组；短卖点条数不超过预算。`;

  const result = await provider.chat({
    system,
    messages: [{ role: 'user', content: user }],
    temperature: COPY_TEMPERATURE,
    maxTokens: 8192,
    json: true,
  });

  const parsed = LlmCopySchema.parse(result.json ?? safeParseObject(result.text));
  const byKey = new Map(parsed.units.map((item) => [item.unitKey, item]));

  return ctx.units.map((unit) => {
    const base = fallbackFor(ctx, unit);
    if (!hasBudget(unit)) return { unitKey: unit.unitKey, headline: '', subhead: '', bullets: [] };
    const item = byKey.get(unit.unitKey);
    if (!item) return { unitKey: unit.unitKey, ...base };
    return {
      unitKey: unit.unitKey,
      headline: clip(stripPrice(item.headline), unit.headlineMax),
      subhead: clip(stripPrice(item.subhead), unit.subheadMax),
      bullets: item.bullets
        .slice(0, unit.bulletCount)
        .map((bullet) => clip(stripPrice(bullet), unit.bulletMax))
        .filter(Boolean),
    };
  });
}
