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

function stripFence(text: string): string {
  return text
    .replace(/^```[a-zA-Z]*\s*/u, '')
    .replace(/\s*```$/u, '')
    .trim();
}

/**
 * 用多模态模型为商品图写一段可编辑的商品描述。
 * 只写看得见的内容；看不清的地方明确写“不确定”，不编造参数、认证、价格或功效。
 */
export async function describeProduct(
  provider: LlmProvider,
  input: DescribeProductInput,
): Promise<string> {
  const images = input.images.slice(0, 3);
  if (!images.length) throw new LlmDescribeError('至少需要一张商品图');

  const system =
    '你是电商商品视觉描述助手。你的任务是把商品图写成一段自然、具体、可编辑的商品描述，供后续卖点和视觉策略使用。只写图中看得见的内容，不编造参数、认证、价格、功效或品牌宣称。';
  const user = `商品名称：${input.productName}
品类：${input.categoryName}
目标平台：${input.platformName}

请为这些商品图写一段商品描述，满足：
- 120–220 个汉字，分 2–4 句，不要分点。
- 按顺序写：这是什么、整体形态、颜色、看得见的材质和表面、结构/部件、可能的使用场景、包装或配件。
- 只写图中明确看得见的内容；看不清或图中没有的，写“不确定”或直接不写。
- 不要写价格、认证、检测、销量、功效、绝对化用语。
- 不要写“高级感、极致、完美”这类空话。
- 如果多张图信息冲突，以正面/主体图为准，并写一句“以实物为准”。

直接输出这段描述，不要输出标题、解释或 JSON。`;

  const result = await provider.chat({
    system,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: user },
          ...images.map((image) => ({ type: 'image_url' as const, image_url: { url: image.dataUrl } })),
        ],
      },
    ],
    temperature: 0.2,
    maxTokens: 1200,
  });

  const description = stripFence(result.text);
  if (description.length < 20) {
    throw new LlmDescribeError('模型返回的商品描述过短，请重试');
  }
  return description;
}
