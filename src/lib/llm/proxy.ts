import { parseProxyUrl } from '../ai/tunnel.js';
import { createOpenAICompatibleChatProvider } from './http.js';
import type { LlmEnv, LlmProvider } from './types.js';

/** 第三方中转站（OpenAI 兼容）文本模型适配器。 */
export function createProxyLlmProvider(env: LlmEnv): LlmProvider {
  return createOpenAICompatibleChatProvider('proxy', {
    baseUrl: env.LLM_PROXY_BASE_URL ?? env.PROXY_BASE_URL ?? '',
    apiKey: env.LLM_PROXY_API_KEY ?? env.PROXY_API_KEY ?? '',
    model: env.LLM_PROXY_CHAT_MODEL ?? env.PROXY_CHAT_MODEL ?? 'gpt-4o-mini',
    jsonMode: env.LLM_JSON_MODE !== 'off',
    ...(env.LLM_REASONING_EFFORT ? { reasoningEffort: env.LLM_REASONING_EFFORT } : {}),
    ...(env.ECOM_LLM_PROXY ? { proxy: parseProxyUrl(env.ECOM_LLM_PROXY) } : {}),
  });
}
