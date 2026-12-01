import { parseProxyUrl } from '../ai/tunnel.js';
import { createOpenAICompatibleChatProvider } from './http.js';
import type { LlmEnv, LlmProvider } from './types.js';

/** 商汤日日新 SenseNova 开放平台文本模型（OpenAI 兼容端点）。 */
export function createSensenovaLlmProvider(env: LlmEnv): LlmProvider {
  return createOpenAICompatibleChatProvider('sensenova', {
    baseUrl: env.LLM_SENSENOVA_BASE_URL ?? env.SENSENOVA_BASE_URL ?? 'https://token.sensenova.cn/v1',
    apiKey: env.LLM_SENSENOVA_API_KEY ?? env.SENSENOVA_API_KEY ?? '',
    model: env.LLM_SENSENOVA_CHAT_MODEL ?? env.SENSENOVA_CHAT_MODEL ?? 'sensenova-6.8-flash-lite',
    jsonMode: env.LLM_JSON_MODE !== 'off',
    ...(env.LLM_REASONING_EFFORT ? { reasoningEffort: env.LLM_REASONING_EFFORT } : {}),
    ...(env.ECOM_LLM_PROXY ? { proxy: parseProxyUrl(env.ECOM_LLM_PROXY) } : {}),
  });
}
