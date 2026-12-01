import { createProxyFetch } from './tunnel.js';
import type { ImageProvider, ImageProviderId, ImageRatio, ImageGenerateRequest, ImageGenerateResult, ProxyConfig } from './types.js';

export interface OpenAICompatibleImageConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  sizeFor: (ratio: ImageRatio) => string;
  fetchImpl?: typeof fetch;
  /** 可选 HTTP 代理，用于需要代理才能访问的端点。 */
  proxy?: ProxyConfig;
  /** 是否支持产品锁定参考图（如方舟 Seedream；gpt-image 不支持）。 */
  supportsReferenceImages?: boolean;
}

export type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
  headers: { get(name: string): string | null };
}>;

function defaultFetch(): FetchLike {
  return globalThis.fetch as unknown as FetchLike;
}

/**
 * OpenAI 兼容的图片生成客户端：方舟、OpenAI、第三方中转站共用同一套
 * `/images/generations` 协议，只有 baseUrl / model / size 映射不同。
 */
export function createOpenAICompatibleImageProvider(
  id: ImageProviderId,
  config: OpenAICompatibleImageConfig,
): ImageProvider {
  if (!config.apiKey) {
    throw new Error(`${id} 缺少 API Key`);
  }
  const fetchImpl: FetchLike = config.fetchImpl ?? (config.proxy ? createProxyFetch(config.proxy) : defaultFetch());
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/images/generations`;

  return {
    id,
    model: config.model,
    async generate(request: ImageGenerateRequest): Promise<ImageGenerateResult> {
      const body: Record<string, unknown> = {
        model: config.model,
        prompt: request.prompt,
        size: config.sizeFor(request.ratio),
        n: 1,
      };
      if (request.quality) body.quality = request.quality;
      if (request.referenceImages?.length && config.supportsReferenceImages) {
        body.image = request.referenceImages;
      }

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
        throw new Error(`${id} 生图失败（${response.status}）：${text.slice(0, 300)}`);
      }

      const payload = (await response.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
      const item = payload.data?.[0];
      if (!item) {
        throw new Error(`${id} 返回结果缺少图片数据`);
      }

      if (item.b64_json) {
        return {
          image: Buffer.from(item.b64_json, 'base64'),
          mime: 'image/png',
          meta: { provider: id, model: config.model },
        };
      }
      if (item.url) {
        const imageResponse = await fetchImpl(item.url);
        const mime = imageResponse.headers.get('content-type') ?? 'image/png';
        return {
          image: Buffer.from(await imageResponse.arrayBuffer()),
          mime,
          meta: { provider: id, model: config.model, url: item.url },
        };
      }
      throw new Error(`${id} 返回结果缺少图片数据`);
    },
  };
}
