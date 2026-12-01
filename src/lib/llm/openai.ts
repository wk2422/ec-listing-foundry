import { parseProxyUrl } from '../ai/tunnel.js';
import { createOpenAICompatibleChatProvider } from './http.js';
import type { LlmEnv, LlmProvider } from './types.js';

/** OpenAI 文本模型适配器。 */
export function createOpenAILlmProvider(env: LlmEnv): LlmProvider {
  return createOpenAICompatibleChatProvider('openai', {
    baseUrl: env.LLM_OPENAI_BASE_URL ?? env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    apiKey: env.LLM_OPENAI_API_KEY ?? env.OPENAI_API_KEY ?? '',
    model: env.LLM_OPENAI_CHAT_MODEL ?? env.OPENAI_CHAT_MODEL ?? 'gpt-4o-mini',
    jsonMode: env.LLM_JSON_MODE !== 'off',
    ...(env.LLM_REASONING_EFFORT ? { reasoningEffort: env.LLM_REASONING_EFFORT } : {}),
    ...(env.ECOM_LLM_PROXY ? { proxy: parseProxyUrl(env.ECOM_LLM_PROXY) } : {}),
  });
}
