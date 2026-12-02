import { parseProxyUrl } from '../ai/tunnel.js';
import { createOpenAICompatibleChatProvider } from './http.js';
import type { LlmEnv, LlmProvider } from './types.js';

/**
 * 官方计价时段：北京时间周一至周五（法定节假日除外）9:00-12:00、14:00-18:00 为高峰价，
 * 其余时段为空闲价（高峰价的一半）。代码不内置节假日日历，节假日按空闲时段处理；
 * 可用 LLM_DEEPSEEK_RATE_PERIOD=peak/offpeak 显式覆盖。
 */
export function deepSeekRatePeriod(now: Date = new Date()): 'peak' | 'offpeak' {
  const beijing = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const day = beijing.getUTCDay();
  if (day === 0 || day === 6) return 'offpeak';
  const hour = beijing.getUTCHours();
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18) ? 'peak' : 'offpeak';
}

/**
 * DeepSeek 官方 API（OpenAI 兼容 Chat Completions）。
 * 当前模型名：deepseek-flash / deepseek-v4-pro；reasoning_effort 支持 none/low/high/max（medium 等价 high）。
 */
export function createDeepSeekLlmProvider(env: LlmEnv): LlmProvider {
  const override = env.LLM_DEEPSEEK_RATE_PERIOD;
  const ratePeriod = override === 'peak' || override === 'offpeak'
    ? () => override
    : deepSeekRatePeriod;
  return createOpenAICompatibleChatProvider('deepseek', {
    baseUrl: env.LLM_DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
    apiKey: env.LLM_DEEPSEEK_API_KEY ?? '',
    model: env.LLM_DEEPSEEK_CHAT_MODEL ?? 'deepseek-flash',
    jsonMode: env.LLM_JSON_MODE !== 'off',
    ...(env.LLM_REASONING_EFFORT ? { reasoningEffort: env.LLM_REASONING_EFFORT } : {}),
    ratePeriod,
    ...(env.ECOM_LLM_PROXY ? { proxy: parseProxyUrl(env.ECOM_LLM_PROXY) } : {}),
  });
}
