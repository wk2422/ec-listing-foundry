import type { LlmProvider } from './types.js';

export interface DescribeImage {
  id: string;
  name: string;
  role: string;
  dataUrl: string;
}

export interface DescribeProductInput {
  productName: string;
  categoryName: string;
  platformName: string;
  images: DescribeImage[];
}

export class LlmDescribeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmDescribeError';
  }
}

const MIN_DESCRIPTION_CHARS = 20;
const TARGET_DESCRIPTION_CHARS = '120–220';
const REASONING_HINTS = /字数统计|用户需要|用户要求|指令说|需要写[“"「]|第一句[:：]|第二句[:：]|可以写[“"「]|直接输出描述/;

function stripFence(text: string): string {
  return text
    .replace(/^```[a-zA-Z]*\s*/u, '')
    .replace(/\s*```$/u, '')
    .trim();
}

/** coding plan 等推理模型有时把思考过程写进正文；不能把分析过程当商品描述。 */
function looksLikeReasoning(text: string): boolean {
  return REASONING_HINTS.test(text);
}

function describePrompt(input: DescribeProductInput): string {
  return `商品名称：${input.productName}
品类：${input.categoryName}
目标平台：${input.platformName}

请为这些商品图写一段商品描述，满足：
- ${TARGET_DESCRIPTION_CHARS} 个汉字，分 2–4 句，不要分点。
- 按顺序写：这是什么、整体形态、颜色、看得见的材质和表面、结构/部件、可能的使用场景、包装或配件。
- 只写图中明确看得见的内容；看不清或图中没有的，写“不确定”或直接不写。
- 不要写价格、认证、检测、销量、功效、绝对化用语。
- 不要写“高级感、极致、完美”这类空话。
- 如果多张图信息冲突，以正面/主体图为准，并写一句“以实物为准”。

直接输出这段描述，不要输出标题、解释或 JSON。`;
}

/**
 * 用多模态模型为商品图写一段可编辑的商品描述。
 * 只写看得见的内容；看不清的地方明确写“不确定”，不编造参数、认证、价格或功效。
 * 首次过短时带上次结果定向重试一次，避免“模型只回一句话”直接失败。
 */
export async function describeProduct(
  provider: LlmProvider,
  input: DescribeProductInput,
): Promise<string> {
  const images = input.images.slice(0, 3);
  if (!images.length) throw new LlmDescribeError('至少需要一张商品图');

  const system =
    '你是电商商品视觉描述助手。你的任务是把商品图写成一段自然、具体、可编辑的商品描述，供后续卖点和视觉策略使用。只写图中看得见的内容，不编造参数、认证、价格、功效或品牌宣称。只输出最终描述，不要展示思考过程、不要复述要求、不要做字数统计或逐句分析。';
  const user = describePrompt(input);
  const content = [
    { type: 'text' as const, text: user },
    ...images.map((image) => ({ type: 'image_url' as const, image_url: { url: image.dataUrl } })),
  ];

  let lastShort = '';
  let lastWasReasoning = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const retry = attempt > 0
      ? lastWasReasoning
        ? '上次输出的是分析过程，不是最终商品描述。不要复述要求、不要解释、不要字数统计；只输出一段最终商品描述，分 2–4 句。'
        : lastShort
          ? `上次只返回了 ${[...lastShort].length} 个字，太短。请重新观察图片，扩写到 ${TARGET_DESCRIPTION_CHARS} 个汉字，分 2–4 句，直接输出描述。`
          : ''
      : '';
    const result = await provider.chat({
      system,
      messages: [
        {
          role: 'user',
          content: retry
            ? [...content, { type: 'text' as const, text: retry }]
            : content,
        },
      ],
      temperature: attempt > 0 ? 0.3 : 0.2,
      maxTokens: 1200,
    });

    const description = stripFence(result.text);
    if (looksLikeReasoning(description)) {
      lastWasReasoning = true;
      lastShort = '';
      continue;
    }
    if ([...description].length >= MIN_DESCRIPTION_CHARS) return description;
    lastWasReasoning = false;
    lastShort = description;
  }

  if (lastWasReasoning) {
    throw new LlmDescribeError(
      '模型返回的是分析过程而不是最终商品描述，已重试 1 次；请重试、换用非推理文本模型，或手动填写描述',
    );
  }
  throw new LlmDescribeError(
    `模型返回的商品描述过短（少于 ${MIN_DESCRIPTION_CHARS} 字），已重试 1 次；请重试或手动填写描述`,
  );
}
