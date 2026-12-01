import { createArkImageProvider } from './ark.js';
import { createMockImageProvider } from './mock.js';
import { createOpenAIImageProvider } from './openai.js';
import { createProxyImageProvider } from './proxy.js';
import { createSensenovaImageProvider } from './sensenova.js';
import { createTaskImageProvider } from './task.js';
import type { ImageEnv, ImageProvider, ImageProviderId } from './types.js';

export function isProduction(env: ImageEnv): boolean {
  return env.ECOM_ENV === 'production' || env.NODE_ENV === 'production';
}

export function createProviderById(id: ImageProviderId, env: ImageEnv): ImageProvider {
  switch (id) {
    case 'ark':
      return createArkImageProvider(env);
    case 'sensenova':
      return createSensenovaImageProvider(env);
    case 'openai':
      return createOpenAIImageProvider(env);
    case 'proxy':
      return createProxyImageProvider(env);
    case 'task':
      return createTaskImageProvider(env);
    case 'mock':
      if (isProduction(env)) throw new Error('生产环境不允许使用 Mock 生图路由');
      return createMockImageProvider();
    default:
      throw new Error(`未知生图提供方：${String(id)}`);
  }
}

/**
 * 按环境变量解析生图提供方：
 * 显式指定 > 方舟 > 商汤 > OpenAI > 第三方中转站 > 第三方中转站 >（非生产时）Mock。
 * 生产环境（ECOM_ENV=production 或 NODE_ENV=production）不提供 Mock 兜底。
 */
export function resolveImageProvider(env: ImageEnv = process.env): ImageProvider {
  const explicit = env.ECOM_IMAGE_PROVIDER;
  if (explicit && explicit !== 'auto') {
    return createProviderById(explicit as ImageProviderId, env);
  }
  if (env.IMAGE_ARK_API_KEY || env.ARK_API_KEY) return createArkImageProvider(env);
  if (env.IMAGE_SENSENOVA_API_KEY || env.SENSENOVA_API_KEY) return createSensenovaImageProvider(env);
  if (env.IMAGE_OPENAI_API_KEY || env.OPENAI_API_KEY) return createOpenAIImageProvider(env);
  if (env.IMAGE_PROXY_BASE_URL || env.PROXY_BASE_URL) {
    if (env.IMAGE_PROXY_API_KEY || env.PROXY_API_KEY) return createProxyImageProvider(env);
  }
  if (env.IMAGE_TASK_BASE_URL || env.TASK_BASE_URL) {
    if (env.IMAGE_TASK_API_KEY || env.TASK_API_KEY) return createTaskImageProvider(env);
  }
  if (!isProduction(env)) return createMockImageProvider();
  throw new Error('生产环境未配置任何生图密钥（方舟 / 商汤 / OpenAI / 中转站）');
}
