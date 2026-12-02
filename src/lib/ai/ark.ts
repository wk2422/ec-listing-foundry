import { createOpenAICompatibleImageProvider } from './http.js';
import { parseProxyUrl } from './tunnel.js';
import type { ImageProvider, ImageRatio, ImageEnv } from './types.js';

/**
 * Seedream 5.x 要求单图面积至少 921600 像素。
 * 采用官方 1K 档位映射：3:4 864x1152、2:3 832x1248、9:16 800x1424，均高于下限。
 */
export function seedreamSize(ratio: ImageRatio): string {
  switch (ratio) {
    case '3:4': return '864x1152';
    case '2:3': return '832x1248';
    case '9:16': return '800x1424';
    default: return '1024x1024';
  }
}

/** 高清输出最长边上限：4K。 */
const MAX_HD_SIDE = 4096;

/**
 * 按宽高各 ×2 放大像素尺寸，并把最长边限制在 maxSide 以内。
 * 非法尺寸返回 undefined，由调用方回退到常规尺寸。
 */
export function doubleImageSize(size: string, maxSide = MAX_HD_SIDE): string | undefined {
  const match = /^(\d+)x(\d+)$/i.exec(size.trim());
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!width || !height) return undefined;
  const scale = Math.min(2, maxSide / Math.max(width, height));
  return `${Math.round(width * scale)}x${Math.round(height * scale)}`;
}

/**
 * 图位确认页开启「高清图片」时，取「自动」档位的推荐尺寸宽高各 ×2，最长边封顶 4K。
 * 返回 undefined 时由适配器回退到常规尺寸/设置页档位。
 */
export function hdSeedreamSize(ratio: ImageRatio): string | undefined {
  return doubleImageSize(seedreamSize(ratio));
}

/** 方舟接入方式：显式配置优先，其次按 Base URL 路径推断。仅用于账单计费口径。 */
function arkPlanOf(env: ImageEnv, baseUrl: string): 'standard' | 'coding' | 'agent' {
  const explicit = env.IMAGE_ARK_PLAN;
  if (explicit === 'standard' || explicit === 'coding' || explicit === 'agent') return explicit;
  if (baseUrl.includes('/api/coding/v3')) return 'coding';
  if (baseUrl.includes('/api/plan/v3')) return 'agent';
  return 'standard';
}

/** 火山方舟 Seedream 生图适配器（OpenAI 兼容端点）。 */
export function createArkImageProvider(env: ImageEnv): ImageProvider {
  const baseUrl = env.IMAGE_ARK_BASE_URL ?? env.ARK_BASE_URL ?? 'https://ark.cn-beijing.volces.com/api/v3';
  return createOpenAICompatibleImageProvider('ark', {
    baseUrl,
    apiKey: env.IMAGE_ARK_API_KEY ?? env.ARK_API_KEY ?? '',
    model: env.IMAGE_ARK_MODEL ?? env.ARK_MODEL ?? 'doubao-seedream-5-5-261028',
    sizeFor: (ratio) => env.IMAGE_ARK_SIZE ?? seedreamSize(ratio),
    // 固定档位（IMAGE_ARK_SIZE）优先；只有「自动」档位才启用高清 ×2 映射。
    hdSizeFor: env.IMAGE_ARK_SIZE ? undefined : hdSeedreamSize,
    supportsReferenceImages: true,
    billingPlan: arkPlanOf(env, baseUrl),
    ...(env.ECOM_IMAGE_PROXY ? { proxy: parseProxyUrl(env.ECOM_IMAGE_PROXY) } : {}),
  });
}
