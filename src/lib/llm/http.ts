import type { FetchLike } from '../ai/http.js';
import type { ProxyConfig } from '../ai/types.js';
import { createProxyFetch } from '../ai/tunnel.js';
import type { ChatContentPart, ChatRequest, ChatResult, LlmProvider, LlmProviderId } from './types.js';

export interface OpenAICompatibleChatConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 是否发送 response_format=json_object；不支持该参数的模型由配置关闭。 */
  jsonMode?: boolean;
  /** OpenAI 兼容的 reasoning_effort；结构化文案任务可设为 none 降低延迟。 */
  reasoningEffort?: string;
  fetchImpl?: typeof fetch;
  proxy?: ProxyConfig;
  /** 计费口径；方舟按接入方式声明，其它提供方默认标准价。 */
  billingPlan?: 'standard' | 'coding' | 'agent';
  /** 按量模型的计价时段探测（如 DeepSeek 高峰/空闲）；不声明则不写 usage。 */
  ratePeriod?: () => 'peak' | 'offpeak';
}

function defaultFetch(): FetchLike {
  return globalThis.fetch as unknown as FetchLike;
}

/** 只取最终回答正文；reasoning_content 是思考过程，不能直接展示给用户。 */
function extractContentText(message?: {
  content?: unknown;
}): string {
  const content = message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (
        typeof part === 'string'
          ? part
          : part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
            ? (part as { text: string }).text
            : ''
      ))
      .join('')
      .trim();
  }
  return '';
}

/** JSON 任务可从思考过程末尾提取候选 JSON；普通文本不这样做。 */
function extractJsonCandidate(text: string): string {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start !== -1 && end > start ? text.slice(start, end + 1).trim() : '';
}

/**
 * OpenAI 兼容的聊天补全客户端：方舟、OpenAI、第三方中转站共用 `/chat/completions` 协议。
 */
export function createOpenAICompatibleChatProvider(
  id: LlmProviderId,
  config: OpenAICompatibleChatConfig,
): LlmProvider {
  if (!config.apiKey) {
    throw new Error(`${id} 缺少 API Key`);
  }
  const fetchImpl: FetchLike = config.fetchImpl ?? (config.proxy ? createProxyFetch(config.proxy) : defaultFetch());
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  return {
    id,
    model: config.model,
    ...(config.billingPlan ? { billingPlan: config.billingPlan } : {}),
    async chat(request: ChatRequest): Promise<ChatResult> {
      const baseMessages: Array<{ role: string; content: string | ChatContentPart[] }> = [];
      if (request.system) baseMessages.push({ role: 'system', content: request.system });
      baseMessages.push(...request.messages);

      const send = async (
        useJsonMode: boolean,
        extra: Array<{ role: string; content: string }> = [],
      ) => {
        const messages = extra.length ? [...baseMessages, ...extra] : baseMessages;
        const body: Record<string, unknown> = { model: config.model, messages };
        if (request.temperature !== undefined) body.temperature = request.temperature;
        if (request.maxTokens) body.max_tokens = request.maxTokens;
        if (request.json && useJsonMode) body.response_format = { type: 'json_object' };
        if (config.reasoningEffort) body.reasoning_effort = config.reasoningEffort;

        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${config.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: request.signal,
        });

        if (!response.ok) {
          const text = await response.text().catch(() => '');
          throw new Error(`${id} 调用失败（${response.status}）：${text.slice(0, 300)}`);
        }

        const payload = (await response.json()) as {
          choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            total_tokens?: number;
            prompt_tokens_details?: { cached_tokens?: number; prompt_cache_hit_tokens?: number };
            completion_tokens_details?: { reasoning_tokens?: number };
          };
        };
        const message = payload.choices?.[0]?.message;
        const contentText = extractContentText(message);
        const reasoningText = typeof message?.reasoning_content === 'string' ? message.reasoning_content : '';
        const text = contentText || (request.json ? extractJsonCandidate(reasoningText) : '');

        let json: unknown;
        if (request.json && text) {
          try {
            let parsed: unknown = JSON.parse(text);
            // 少数供应商会把 JSON 再包一层字符串。
            if (typeof parsed === 'string') parsed = JSON.parse(parsed);
            json = parsed;
          } catch {
            // 非 JSON 时按纯文本处理
          }
        }
        return { text, json, usage: payload.usage };
      };

      const jsonModeEnabled = Boolean(request.json && config.jsonMode !== false);
      let result;
      try {
        result = await send(jsonModeEnabled);
      } catch (error) {
        // 某些模型不支持 response_format，去掉该参数再试一次，避免直接失败。
        if (jsonModeEnabled && /response_format|json_object|invalid.*json|400/i.test(String(error))) {
          result = await send(false, [{ role: 'user', content: '请只输出最终 JSON 对象，不要解释或 Markdown。' }]);
        } else {
          throw error;
        }
      }
      if (request.json && !result.text) {
        // 兼容只把内容放进 reasoning_content 的模型：追加一次“只输出 JSON”的请求。
        result = await send(false, [
          { role: 'user', content: '上次没有返回正文。请直接输出最终 JSON 对象，不要解释或 Markdown，也不要只输出思考过程。' },
        ]);
      }
      const { text, json, usage } = result;

      return {
        text,
        ...(json !== undefined ? { json } : {}),
        ...(usage
          ? {
              usage: {
                promptTokens: usage.prompt_tokens,
                completionTokens: usage.completion_tokens,
                totalTokens: usage.total_tokens,
                ...(usage.prompt_tokens_details?.cached_tokens !== undefined
                  ? { cachedPromptTokens: usage.prompt_tokens_details.cached_tokens }
                  : usage.prompt_tokens_details?.prompt_cache_hit_tokens !== undefined
                    ? { cachedPromptTokens: usage.prompt_tokens_details.prompt_cache_hit_tokens }
                    : {}),
                ...(usage.completion_tokens_details?.reasoning_tokens !== undefined
                  ? { reasoningTokens: usage.completion_tokens_details.reasoning_tokens }
                  : {}),
                ...(config.ratePeriod ? { ratePeriod: config.ratePeriod() } : {}),
              },
            }
          : {}),
      };
    },
  };
}
