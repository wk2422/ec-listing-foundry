import { createArkImageProvider } from './ark.js';
import { createDisabledImageProvider } from './disabled.js';
import { createOpenAIImageProvider } from './openai.js';
import { createProxyImageProvider } from './proxy.js';
import { createSensenovaImageProvider } from './sensenova.js';
import { createTaskImageProvider } from './task.js';
import type { ImageEnv, ImageProvider, ImageProviderId } from './types.js';

export function createProviderById(id: ImageProviderId, env: ImageEnv): ImageProvider {
  switch (id) {
    case 'none':
      return createDisabledImageProvider();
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
    default:
      throw new Error(`未知生图提供方：${String(id)}`);
  }
}

/**
 * 按环境变量解析生图提供方：
 * 显式指定 > 方舟 > 商汤 > OpenAI > 第三方中转站 > 任务式中转站。
 * 显式 none 返回可提示的占位提供方；没有任何可用配置时明确报错，不提供模拟兜底。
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
  throw new Error('未配置任何生图密钥（方舟 / 商汤 / OpenAI / 中转站 / 任务式中转站）');
}
