import { createOpenAICompatibleImageProvider } from './http.js';
import { parseProxyUrl } from './tunnel.js';
import type { ImageProvider, ImageRatio, ImageEnv } from './types.js';

export function seedreamSize(ratio: ImageRatio): string {
  switch (ratio) {
    case '3:4': return '768x1024';
    case '2:3': return '768x1024';
    case '9:16': return '720x1280';
    default: return '1024x1024';
  }
}

/** 火山方舟 Seedream 生图适配器（OpenAI 兼容端点）。 */
export function createArkImageProvider(env: ImageEnv): ImageProvider {
  return createOpenAICompatibleImageProvider('ark', {
    baseUrl: env.IMAGE_ARK_BASE_URL ?? env.ARK_BASE_URL ?? 'https://ark.cn-beijing.volces.com/api/v3',
    apiKey: env.IMAGE_ARK_API_KEY ?? env.ARK_API_KEY ?? '',
    model: env.IMAGE_ARK_MODEL ?? env.ARK_MODEL ?? 'doubao-seedream-5-5-261028',
    sizeFor: (ratio) => env.IMAGE_ARK_SIZE ?? seedreamSize(ratio),
    supportsReferenceImages: true,
    ...(env.ECOM_IMAGE_PROXY ? { proxy: parseProxyUrl(env.ECOM_IMAGE_PROXY) } : {}),
  });
}
