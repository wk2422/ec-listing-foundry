import { createOpenAICompatibleImageProvider } from './http.js';
import { parseProxyUrl } from './tunnel.js';
import type { ImageProvider, ImageRatio, ImageEnv } from './types.js';

/** SenseNova U1.5 要求宽高为 32 的倍数（512–4096）；按比例取精确 32 倍数尺寸。 */
export function sensenovaSize(ratio: ImageRatio): string {
  switch (ratio) {
    case '3:4':
      return '768x1024';
    case '2:3':
      return '1024x1536';
    case '9:16':
      return '864x1536';
    default:
      return '1024x1024';
  }
}

/** 商汤日日新 SenseNova 文生图适配器（OpenAI 兼容 /images/generations 端点）。 */
export function createSensenovaImageProvider(env: ImageEnv): ImageProvider {
  return createOpenAICompatibleImageProvider('sensenova', {
    baseUrl: env.IMAGE_SENSENOVA_BASE_URL ?? env.SENSENOVA_BASE_URL ?? 'https://token.sensenova.cn/v1',
    apiKey: env.IMAGE_SENSENOVA_API_KEY ?? env.SENSENOVA_API_KEY ?? '',
    model: env.IMAGE_SENSENOVA_IMAGE_MODEL ?? env.SENSENOVA_IMAGE_MODEL ?? 'sensenova-u1.5-lite',
    sizeFor: sensenovaSize,
    ...(env.ECOM_IMAGE_PROXY ? { proxy: parseProxyUrl(env.ECOM_IMAGE_PROXY) } : {}),
  });
}
