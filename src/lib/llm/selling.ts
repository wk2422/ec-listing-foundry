import { z } from 'zod';

import type { CategoryPack } from '../data/schemas.js';
import type { ProductBrief, SellingCandidate } from '../workflow/schemas.js';
import { safeParseObject } from './json.js';
import type { LlmProvider } from './types.js';

const LlmSellingPointSchema = z.object({
  dimensionKey: z.string().min(1),
  text: z.string().min(1),
  imageIndexes: z.array(z.number().int().min(1).max(8)).max(4).default([]),
  confidence: z.number().min(0).max(1).default(0.6),
});
const LlmSellingResponseSchema = z.object({
  points: z.array(LlmSellingPointSchema).min(1).max(12),
});

export interface SellingGenerationOptions {
  categoryName?: string;
  variation?: number;
  excludeTexts?: string[];
  dimensionKeys?: string[];
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, '').toLowerCase();
}

/** 模型偶尔只写名词短语，这里补成超过 10 个字的完整表达。 */
function ensureEnoughLength(text: string, dimensionName: string): string {
  const value = text.replace(/\s+/g, ' ').trim().replace(/[。；;]+$/, '');
  if ([...value].length >= 11) return value;
  let output = `${value}，${dimensionName}方向更贴近真实使用场景`;
  if ([...output].length < 11) output += '，适合日常使用';
  return output;
}

/**
 * 用真实 LLM 根据商品描述、商品图和品类卖点维度生成卖点候选。
 * 输出只引用商品描述和图片，不编造参数、认证、价格或功效。
 */
export async function generateSellingCandidates(
  provider: LlmProvider,
  pack: Pick<CategoryPack, 'sellingDimensions' | 'compliance'>,
  brief: ProductBrief,
  options: SellingGenerationOptions = {},
): Promise<SellingCandidate[]> {
  const ordered = [...pack.sellingDimensions].sort((a, b) => a.priority - b.priority).slice(0, 8);
  const focused = options.dimensionKeys?.length
    ? ordered.filter((dimension) => options.dimensionKeys?.includes(dimension.key))
    : ordered;
  const dimensions = focused.length ? focused : ordered;
  const variation = options.variation ?? 0;

  const dimensionLines = dimensions
    .map((dimension, index) => `${index + 1}. ${dimension.key}（${dimension.name}）：${dimension.question}`)
    .join('\n');
  const excludeLines = (options.excludeTexts ?? [])
    .map((text) => text.trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((text) => `- ${text}`)
    .join('\n');
  const imageLines = brief.images
    .map((image, index) => `${index + 1}. ${image.name}（${image.role}）`)
    .join('\n');
  const banned = pack.compliance.bannedClaims.join('、');

  const system =
    '你是电商卖点策划专家。根据商品描述、商品图和品类卖点维度，生成具体、可落地、对用户有用的卖点文案。只输出 JSON。';
  const user = `商品名称：${brief.name}
品类：${options.categoryName ?? brief.categoryKey}（${brief.categoryKey}）
平台：${brief.platformKey}
风格偏好：${brief.stylePreference || '（未指定）'}

商品描述（AI 识图 + 用户改写，优先级最高）：
${brief.description || '（用户没有填写描述，只能写图片和品类常识能支撑的方向）'}

商品图：
${imageLines || '（无）'}

可用的卖点维度：
${dimensionLines}

${excludeLines ? `上一批已出现的卖点（本次必须换角度，不要重复）：\n${excludeLines}\n` : ''}
要求：
- 上面的每一个卖点维度都必须生成 1 条，共 ${dimensions.length} 条，不能漏维度或合并维度。
- 每条 12–28 个汉字，最少必须超过 10 个字；写成完整的一句话，不要只写名词、标签或两三个字的形容词。
- 结合商品描述里的具体形态、材质、结构、使用场景，说明「对用户有什么用」，不要空话。
- imageIndexes 填这条卖点依据了第几张商品图；没有图片依据就填空数组。
- 不得编造数据、认证、价格、功效或品牌宣称；描述里没有的具体参数不要写。
- 禁止使用这些违规宣称：${banned || '（无）'}。
- text 用中文；dimensionKey 用维度 key。
- 这是第 ${variation + 1} 批生成，请换新的切入角度和表达，避免复用上一批句式。

输出 JSON：
{"points":[{"dimensionKey":"维度key","text":"卖点文案","imageIndexes":[1],"confidence":0.85}]}`;

  const result = await provider.chat({
    system,
    messages: [{ role: 'user', content: user }],
    temperature: Math.min(0.85, 0.45 + variation * 0.08),
    maxTokens: 4096,
    json: true,
  });

  const raw = result.json ?? safeParseObject(result.text);
  const parsed = LlmSellingResponseSchema.parse(raw);

  const candidates: SellingCandidate[] = [];
  const seen = new Set<string>();
  for (const point of parsed.points) {
    const dimension =
      dimensions.find((dim) => dim.key === point.dimensionKey) ??
      dimensions.find((dim) => dim.name === point.dimensionKey);
    if (!dimension) continue;

    const evidenceIds = [...new Set(
      point.imageIndexes
        .map((index) => brief.images[index - 1]?.id)
        .filter((id): id is string => Boolean(id)),
    )];
    const text = ensureEnoughLength(point.text, dimension.name);
    const key = normalizeText(text);
    if (seen.has(key)) continue;
    seen.add(key);

    candidates.push({
      id: `sp_ai_${candidates.length + 1}`,
      text,
      dimensionKey: dimension.key,
      dimensionName: dimension.name,
      evidenceIds,
      confidence: point.confidence,
      risk: evidenceIds.length > 0 ? 'none' : 'no_evidence',
      source: 'ai',
      selected: false,
      sort: candidates.length,
    });
  }

  if (candidates.length === 0) {
    throw new Error('LLM 未返回可用的卖点候选');
  }
  return candidates;
}
