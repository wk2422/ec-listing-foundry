import { checkImageEndpointConnectivity, parseSizePixels, type FetchLike } from './http.js';
import { createProxyFetch, parseProxyUrl } from './tunnel.js';
import type {
  ImageEnv,
  ImageGenerateRequest,
  ImageGenerateResult,
  ImageProvider,
  ImageRatio,
  ProxyConfig,
} from './types.js';

export interface SenseNovaImageConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetchImpl?: FetchLike;
  proxy?: ProxyConfig;
}

/** U1.5 要求宽高为 32 的倍数（512–4096）、宽高比不超过 3:1；常规档按比例取精确 32 倍数。 */
export function sensenovaSize(ratio: ImageRatio): string {
  switch (ratio) {
    case '3:4':
      return '768x1024';
    case '2:3':
      return '1024x1536';
    case '9:16':
      return '864x1536';
    default:
      return '1024x1024';
  }
}

/** 官方 2K 推荐分辨率；仅「高清图片」开关开启时使用。 */
export function sensenovaHdSize(ratio: ImageRatio): string {
  switch (ratio) {
    case '3:4':
      return '1536x2048';
    case '2:3':
      return '1664x2496';
    case '9:16':
      return '1536x2720';
    default:
      return '2048x2048';
  }
}

function defaultFetch(): FetchLike {
  return globalThis.fetch as unknown as FetchLike;
}

/**
 * 商汤日日新 SenseNova U1.5 适配器。
 * 官方把文生图与参考图编辑拆成两个端点：
 * - /images/generations 仅接受文本，传 image 会被静默忽略；
 * - /images/edits 必须传 images: [{ image_url }]，第一张为主编辑图。
 * 固定 watermark=false、prompt_extend=false、response_format=b64_json，
 * 避免水印、供应商改写提示词，以及 24 小时有效期图片链接带来的失效风险。
 */
export function createSenseNovaImageClient(config: SenseNovaImageConfig): ImageProvider {
  if (!config.apiKey) throw new Error('sensenova 缺少 API Key');
  const fetchImpl: FetchLike = config.fetchImpl ?? (config.proxy ? createProxyFetch(config.proxy) : defaultFetch());
  const baseUrl = config.baseUrl.replace(/\/+$/, '');

  return {
    id: 'sensenova',
    model: config.model,
    supportsReferenceImages: true,
    checkConnectivity: () => checkImageEndpointConnectivity('sensenova', baseUrl, config.apiKey, fetchImpl),
    async generate(request: ImageGenerateRequest): Promise<ImageGenerateResult> {
      const referenceImages = (request.referenceImages ?? [])
        .filter((url) => typeof url === 'string' && (url.startsWith('data:image/') || /^https?:\/\//.test(url)))
        .slice(0, 3);
      const hasReferences = referenceImages.length > 0;
      const endpoint = `${baseUrl}/images/${hasReferences ? 'edits' : 'generations'}`;
      const size = hasReferences
        ? 'auto'
        : request.hdImages
          ? sensenovaHdSize(request.ratio)
          : sensenovaSize(request.ratio);

      const body: Record<string, unknown> = {
        model: config.model,
        prompt: request.prompt,
        size,
        n: 1,
        watermark: false,
        prompt_extend: false,
        response_format: 'b64_json',
      };
      if (hasReferences) {
        body.images = referenceImages.map((image_url) => ({ image_url }));
      } else if (request.negativePrompt) {
        body.negative_prompt = request.negativePrompt;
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
        throw new Error(`sensenova 生图失败（${response.status}）：${text.slice(0, 300)}`);
      }

      const payload = (await response.json()) as {
        data?: Array<{ b64_json?: string; url?: string }>;
        usage?: unknown;
      };
      const item = payload.data?.[0];
      if (!item?.b64_json && !item?.url) {
        throw new Error('sensenova 返回结果缺少图片数据');
      }

      const meta: Record<string, unknown> = {
        provider: 'sensenova',
        model: config.model,
        size,
        pixels: parseSizePixels(size),
        mode: hasReferences ? 'image-to-image' : 'text-to-image',
        ...(hasReferences ? { referenceCount: referenceImages.length } : {}),
        ...(payload.usage !== undefined ? { usage: payload.usage } : {}),
      };

      if (item.b64_json) {
        return { image: Buffer.from(item.b64_json, 'base64'), mime: 'image/png', meta };
      }
      // url 是签名链接（24 小时有效），必须立刻下载转存。
      const imageResponse = await fetchImpl(item.url!, { signal: request.signal });
      if (!imageResponse.ok) {
        throw new Error(`sensenova 图片下载失败（${imageResponse.status}）`);
      }
      const mime = imageResponse.headers.get('content-type') ?? 'image/png';
      return {
        image: Buffer.from(await imageResponse.arrayBuffer()),
        mime,
        meta: { ...meta, url: item.url },
      };
    },
  };
}

/** 从环境变量构造 SenseNova 生图适配器。 */
export function createSensenovaImageProvider(env: ImageEnv): ImageProvider {
  return createSenseNovaImageClient({
    baseUrl: env.IMAGE_SENSENOVA_BASE_URL ?? env.SENSENOVA_BASE_URL ?? 'https://token.sensenova.cn/v1',
    apiKey: env.IMAGE_SENSENOVA_API_KEY ?? env.SENSENOVA_API_KEY ?? '',
    model: env.IMAGE_SENSENOVA_IMAGE_MODEL ?? env.SENSENOVA_IMAGE_MODEL ?? 'sensenova-u1.5-lite',
    ...(env.ECOM_IMAGE_PROXY ? { proxy: parseProxyUrl(env.ECOM_IMAGE_PROXY) } : {}),
  });
}
