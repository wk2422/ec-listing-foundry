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
}

function defaultFetch(): FetchLike {
  return globalThis.fetch as unknown as FetchLike;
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
    async chat(request: ChatRequest): Promise<ChatResult> {
      const messages: Array<{ role: string; content: string | ChatContentPart[] }> = [];
      if (request.system) messages.push({ role: 'system', content: request.system });
      messages.push(...request.messages);

      const body: Record<string, unknown> = { model: config.model, messages };
      if (request.temperature !== undefined) body.temperature = request.temperature;
      if (request.maxTokens) body.max_tokens = request.maxTokens;
      if (request.json && config.jsonMode !== false) body.response_format = { type: 'json_object' };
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
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      const text = payload.choices?.[0]?.message?.content ?? '';
      const usage = payload.usage;

      let json: unknown;
      if (request.json && text) {
        try {
          json = JSON.parse(text);
        } catch {
          // 非 JSON 时按纯文本处理
        }
      }

      return {
        text,
        ...(json !== undefined ? { json } : {}),
        ...(usage
          ? {
              usage: {
                promptTokens: usage.prompt_tokens,
                completionTokens: usage.completion_tokens,
                totalTokens: usage.total_tokens,
              },
            }
          : {}),
      };
    },
  };
}
