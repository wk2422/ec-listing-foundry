import { parseProxyUrl } from '../ai/tunnel.js';
import { createOpenAICompatibleChatProvider } from './http.js';
import type { LlmEnv, LlmProvider } from './types.js';

/** 方舟接入方式：显式配置优先，其次按 Base URL 路径推断。仅用于计费口径。 */
function arkPlanOf(env: LlmEnv, baseUrl: string): 'standard' | 'coding' | 'agent' {
  const explicit = env.LLM_ARK_PLAN;
  if (explicit === 'standard' || explicit === 'coding' || explicit === 'agent') return explicit;
  if (baseUrl.includes('/api/coding/v3')) return 'coding';
  if (baseUrl.includes('/api/plan/v3')) return 'agent';
  return 'standard';
}

/** 火山方舟文本模型适配器（Doubao，OpenAI 兼容端点）。 */
export function createArkLlmProvider(env: LlmEnv): LlmProvider {
  const baseUrl = env.LLM_ARK_BASE_URL ?? env.ARK_BASE_URL ?? 'https://ark.cn-beijing.volces.com/api/v3';
  return createOpenAICompatibleChatProvider('ark', {
    baseUrl,
    apiKey: env.LLM_ARK_API_KEY ?? env.ARK_API_KEY ?? '',
    model: env.LLM_ARK_CHAT_MODEL ?? env.ARK_CHAT_MODEL ?? 'doubao-pro-32k',
    billingPlan: arkPlanOf(env, baseUrl),
    jsonMode: env.LLM_JSON_MODE !== 'off',
    ...(env.LLM_REASONING_EFFORT ? { reasoningEffort: env.LLM_REASONING_EFFORT } : {}),
    ...(env.ECOM_LLM_PROXY ? { proxy: parseProxyUrl(env.ECOM_LLM_PROXY) } : {}),
  });
}
