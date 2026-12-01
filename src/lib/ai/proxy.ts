import { createOpenAICompatibleImageProvider } from './http.js';
import { gptImageSize } from './openai.js';
import { parseProxyUrl } from './tunnel.js';
import type { ImageProvider, ImageEnv } from './types.js';

/** 第三方中转站（OpenAI 兼容）生图适配器：自定义 baseUrl + model + 可选 HTTP 代理。 */
export function createProxyImageProvider(env: ImageEnv): ImageProvider {
  return createOpenAICompatibleImageProvider('proxy', {
    baseUrl: env.IMAGE_PROXY_BASE_URL ?? env.PROXY_BASE_URL ?? '',
    apiKey: env.IMAGE_PROXY_API_KEY ?? env.PROXY_API_KEY ?? '',
    model: env.IMAGE_PROXY_MODEL ?? env.PROXY_MODEL ?? 'gpt-image-1',
    sizeFor: gptImageSize,
    ...(env.ECOM_IMAGE_PROXY ? { proxy: parseProxyUrl(env.ECOM_IMAGE_PROXY) } : {}),
  });
}
