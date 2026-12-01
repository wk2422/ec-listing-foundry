import { createOpenAICompatibleImageProvider } from './http.js';
import { parseProxyUrl } from './tunnel.js';
import type { ImageProvider, ImageRatio, ImageEnv } from './types.js';

export function gptImageSize(ratio: ImageRatio): string {
  // gpt-image 仅支持 1024x1024 / 1536x1024 / 1024x1536；竖版统一映射到 1024x1536。
  return ratio === '1:1' ? '1024x1024' : '1024x1536';
}

/** OpenAI gpt-image 生图适配器。 */
export function createOpenAIImageProvider(env: ImageEnv): ImageProvider {
  return createOpenAICompatibleImageProvider('openai', {
    baseUrl: env.IMAGE_OPENAI_BASE_URL ?? env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    apiKey: env.IMAGE_OPENAI_API_KEY ?? env.OPENAI_API_KEY ?? '',
    model: env.IMAGE_OPENAI_MODEL ?? env.OPENAI_MODEL ?? 'gpt-image-1',
    sizeFor: gptImageSize,
    ...(env.ECOM_IMAGE_PROXY ? { proxy: parseProxyUrl(env.ECOM_IMAGE_PROXY) } : {}),
  });
}
