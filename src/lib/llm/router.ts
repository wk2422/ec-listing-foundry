import { createArkLlmProvider } from './ark.js';
import { createDeepSeekLlmProvider } from './deepseek.js';
import { createOpenAILlmProvider } from './openai.js';
import { createProxyLlmProvider } from './proxy.js';
import { createSensenovaLlmProvider } from './sensenova.js';
import type { LlmEnv, LlmProvider } from './types.js';

/**
 * 按环境变量解析文本模型提供方：
 * 显式指定 > DeepSeek > 方舟 > 商汤 > OpenAI > 第三方中转站；均未配置时返回 null（调用方走确定性实现）。
 */
export function resolveLlmProvider(env: LlmEnv = process.env): LlmProvider | null {
  const explicit = env.ECOM_LLM_PROVIDER;
  if (explicit) {
    switch (explicit) {
      case 'deepseek':
        return createDeepSeekLlmProvider(env);
      case 'ark':
        return createArkLlmProvider(env);
      case 'sensenova':
        return createSensenovaLlmProvider(env);
      case 'openai':
        return createOpenAILlmProvider(env);
      case 'proxy':
        return createProxyLlmProvider(env);
      case 'none':
        return null;
      case 'auto':
        break;
      default:
        throw new Error(`未知 LLM 提供方：${explicit}`);
    }
  }
  if (env.LLM_DEEPSEEK_API_KEY) return createDeepSeekLlmProvider(env);
  if (env.LLM_ARK_API_KEY || env.ARK_API_KEY) return createArkLlmProvider(env);
  if (env.LLM_SENSENOVA_API_KEY || env.SENSENOVA_API_KEY) return createSensenovaLlmProvider(env);
  if (env.LLM_OPENAI_API_KEY || env.OPENAI_API_KEY) return createOpenAILlmProvider(env);
  if (env.LLM_PROXY_BASE_URL || env.PROXY_BASE_URL) {
    if (env.LLM_PROXY_API_KEY || env.PROXY_API_KEY) return createProxyLlmProvider(env);
  }
  return null;
}
