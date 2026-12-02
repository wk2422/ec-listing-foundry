import { createProxyFetch } from './tunnel.js';
import type {
  ImageConnectivityResult,
  ImageGenerateRequest,
  ImageGenerateResult,
  ImageProvider,
  ImageProviderId,
  ImageRatio,
  ProxyConfig,
} from './types.js';

export interface OpenAICompatibleImageConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  sizeFor: (ratio: ImageRatio) => string;
  /** 可选的高清尺寸映射；返回 undefined 表示该比例保持常规尺寸。 */
  hdSizeFor?: (ratio: ImageRatio) => string | undefined;
  fetchImpl?: typeof fetch;
  /** 可选 HTTP 代理，用于需要代理才能访问的端点。 */
  proxy?: ProxyConfig;
  /** 是否支持产品锁定参考图（如方舟 Seedream；gpt-image 不支持）。 */
  supportsReferenceImages?: boolean;
  /** 账单计费口径（方舟接入方式）；写到 meta 供账单按 AFP 或标准价结算。 */
  billingPlan?: 'standard' | 'coding' | 'agent';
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
 * 轻量连通性检查：只请求 /models，不触发任何生图任务。
 * 优先用配置的 baseUrl，404/405 时回退到 origin/models（部分中转站把模型列表放在根路径）。
 */
export async function checkImageEndpointConnectivity(
  id: ImageProviderId,
  baseUrl: string,
  apiKey: string,
  fetchImpl: FetchLike,
  signal?: AbortSignal,
): Promise<ImageConnectivityResult> {
  const started = Date.now();
  const base = baseUrl.replace(/\/+$/, '');
  const candidates = [`${base}/models`];
  try {
    const originModels = `${new URL(base).origin}/models`;
    if (!candidates.includes(originModels)) candidates.push(originModels);
  } catch {
    // 非法 URL 交给请求阶段报错
  }

  let lastStatus = 0;
  let lastMessage = '';
  for (const url of candidates) {
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { authorization: `Bearer ${apiKey}` },
        signal: signal ?? AbortSignal.timeout(15_000),
      });
      const latencyMs = Date.now() - started;
      if (response.ok) {
        return { ok: true, status: response.status, latencyMs, message: '端点连接成功，API Key 可用' };
      }
      const text = await response.text().catch(() => '');
      lastStatus = response.status;
      lastMessage = text.slice(0, 200);
      if (response.status === 404 || response.status === 405) continue;
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          status: response.status,
          latencyMs,
          message: id === 'ark'
            ? '端点可达，但该接入方式不接受 /models 校验（401/403）；请用实际生图确认 Key'
            : 'API Key 无效或无权限（401/403）',
        };
      }
      return {
        ok: false,
        status: response.status,
        latencyMs,
        message: `连接检查失败（${response.status}）：${lastMessage}`,
      };
    } catch (error) {
      lastStatus = 0;
      lastMessage = error instanceof Error ? error.message : String(error);
    }
  }
  return {
    ok: false,
    ...(lastStatus ? { status: lastStatus } : {}),
    latencyMs: Date.now() - started,
    message: lastStatus
      ? `端点可达，但提供方不支持 /models 校验（${lastStatus}）；请用实际生图确认 Key`
      : `连接失败：${lastMessage}`,
  };
}

/** 生成记录里的元信息：账单需要实际尺寸与参考图张数才能按像素档位或 AFP 计费。 */
function imageMeta(
  id: ImageProviderId,
  config: OpenAICompatibleImageConfig,
  size: string,
  request: ImageGenerateRequest,
): Record<string, unknown> {
  const referenceCount = request.referenceImages?.length ?? 0;
  return {
    provider: id,
    model: config.model,
    size,
    pixels: parseSizePixels(size),
    ...(referenceCount ? { referenceCount } : {}),
    ...(config.billingPlan ? { billingPlan: config.billingPlan } : {}),
  };
}

/** 把 2048x2048 解析成像素数；非法尺寸返回 0，账单会标为未计价。 */
export function parseSizePixels(size: string): number {
  const match = /^(\d+)x(\d+)$/i.exec(String(size ?? '').trim());
  if (!match) return 0;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? width * height : 0;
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
    supportsReferenceImages: Boolean(config.supportsReferenceImages),
    checkConnectivity: () => checkImageEndpointConnectivity(id, config.baseUrl, config.apiKey, fetchImpl),
    async generate(request: ImageGenerateRequest): Promise<ImageGenerateResult> {
      const size = request.hdImages
        ? config.hdSizeFor?.(request.ratio) ?? config.sizeFor(request.ratio)
        : config.sizeFor(request.ratio);
      const body: Record<string, unknown> = {
        model: config.model,
        prompt: request.prompt,
        size,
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
          meta: imageMeta(id, config, size, request),
        };
      }
      if (item.url) {
        const imageResponse = await fetchImpl(item.url);
        const mime = imageResponse.headers.get('content-type') ?? 'image/png';
        return {
          image: Buffer.from(await imageResponse.arrayBuffer()),
          mime,
          meta: { ...imageMeta(id, config, size, request), url: item.url },
        };
      }
      throw new Error(`${id} 返回结果缺少图片数据`);
    },
  };
}
