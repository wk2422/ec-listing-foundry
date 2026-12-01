import { parseProxyUrl } from '../ai/tunnel.js';
import { createOpenAICompatibleChatProvider } from './http.js';
import type { LlmEnv, LlmProvider } from './types.js';

/** 火山方舟文本模型适配器（Doubao，OpenAI 兼容端点）。 */
export function createArkLlmProvider(env: LlmEnv): LlmProvider {
  return createOpenAICompatibleChatProvider('ark', {
    baseUrl: env.LLM_ARK_BASE_URL ?? env.ARK_BASE_URL ?? 'https://ark.cn-beijing.volces.com/api/v3',
    apiKey: env.LLM_ARK_API_KEY ?? env.ARK_API_KEY ?? '',
    model: env.LLM_ARK_CHAT_MODEL ?? env.ARK_CHAT_MODEL ?? 'doubao-pro-32k',
    jsonMode: env.LLM_JSON_MODE !== 'off',
    ...(env.LLM_REASONING_EFFORT ? { reasoningEffort: env.LLM_REASONING_EFFORT } : {}),
    ...(env.ECOM_LLM_PROXY ? { proxy: parseProxyUrl(env.ECOM_LLM_PROXY) } : {}),
  });
}
