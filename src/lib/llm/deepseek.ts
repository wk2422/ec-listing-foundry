import { parseProxyUrl } from '../ai/tunnel.js';
import { createOpenAICompatibleChatProvider } from './http.js';
import type { LlmEnv, LlmProvider } from './types.js';

/**
 * DeepSeek 官方 API（OpenAI 兼容）。
 * 官方没有 reasoning_effort 参数：推理开关由模型决定（deepseek-chat 不推理，deepseek-reasoner 推理）。
 */
export function createDeepSeekLlmProvider(env: LlmEnv): LlmProvider {
  return createOpenAICompatibleChatProvider('deepseek', {
    baseUrl: env.LLM_DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com/v1',
    apiKey: env.LLM_DEEPSEEK_API_KEY ?? '',
    model: env.LLM_DEEPSEEK_CHAT_MODEL ?? 'deepseek-chat',
    jsonMode: env.LLM_JSON_MODE !== 'off',
    ...(env.ECOM_LLM_PROXY ? { proxy: parseProxyUrl(env.ECOM_LLM_PROXY) } : {}),
  });
}
