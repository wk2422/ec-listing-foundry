import { randomUUID } from 'node:crypto';
import { checkImageEndpointConnectivity, type FetchLike } from './http.js';
import { createProxyFetch, parseProxyUrl } from './tunnel.js';
import type {
  ImageEnv,
  ImageGenerateRequest,
  ImageGenerateResult,
  ImageProvider,
  ProxyConfig,
} from './types.js';

export interface TaskImageConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetchImpl?: FetchLike;
  proxy?: ProxyConfig;
  resolution?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
}

interface TaskCreated {
  id?: string;
  status_url?: string;
}

interface TaskStatus {
  status?: string;
  result_urls?: string[];
  error_code?: string;
  error_message?: string;
  usage?: unknown;
}

function defaultFetch(): FetchLike {
  return globalThis.fetch as unknown as FetchLike;
}

/** 任务式中转站默认走 /v1；用户只填域名时补齐，已有路径（如 /api）保持不变。 */
function normalizeTaskBaseUrl(value: string): string {
  const trimmed = value.replace(/\/+$/, '');
  try {
    const url = new URL(trimmed);
    if (url.pathname === '/' || url.pathname === '') return `${url.origin}/v1`;
  } catch {
    // 非法 URL 交给后续请求报错
  }
  return trimmed;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readJson(response: Awaited<ReturnType<FetchLike>>, label: string): Promise<Record<string, unknown>> {
  const raw = await response.text().catch(() => '');
  if (!response.ok) throw new Error(`${label}（${response.status}）：${raw.slice(0, 300)}`);
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error(`${label} 返回非 JSON：${raw.slice(0, 200)}`);
  }
}

/**
 * 第三方中转站生图适配器：POST /v1/tasks 创建任务 → 轮询 status_url → 下载 result_urls。
 * 与 OpenAI 兼容的 /images/generations 协议不同，这里使用中转站自身的异步任务协议。
 */
export function createTaskImageClient(config: TaskImageConfig): ImageProvider {
  if (!config.baseUrl) throw new Error('task 缺少 baseUrl');
  if (!config.apiKey) throw new Error('task 缺少 API Key');

  const fetchImpl: FetchLike = config.fetchImpl ?? (config.proxy ? createProxyFetch(config.proxy) : defaultFetch());
  const baseUrl = normalizeTaskBaseUrl(config.baseUrl);
  const origin = new URL(baseUrl).origin;
  const tasksUrl = `${baseUrl}/tasks`;
  const pollIntervalMs = config.pollIntervalMs ?? 1500;
  const timeoutMs = config.timeoutMs ?? 300_000;
  const authHeaders = { authorization: `Bearer ${config.apiKey}` };

  return {
    id: 'task',
    model: config.model,
    supportsReferenceImages: true,
    checkConnectivity: () => checkImageEndpointConnectivity('task', baseUrl, config.apiKey, fetchImpl),
    async generate(request: ImageGenerateRequest): Promise<ImageGenerateResult> {
      const imageUrls = (request.referenceImages ?? [])
        .filter((url) => typeof url === 'string' && (url.startsWith('data:image/') || /^https?:\/\//.test(url)))
        .slice(0, 3);
      const input: Record<string, unknown> = {
        prompt: request.prompt,
        size: request.ratio,
        quality: 'auto',
        n: 1,
        output_format: 'png',
        background: 'auto',
        resolution: config.resolution ?? '2k',
        response_format: 'url',
      };
      // 用户上传了商品图时走图生图；没有参考图时才走文生图。
      if (imageUrls.length) input.image_urls = imageUrls;
      const body = { kind: 'image', model: config.model, input };

      const createResponse = await fetchImpl(tasksUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...authHeaders,
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify(body),
        signal: request.signal,
      });
      const created = await readJson(createResponse, 'task 创建失败') as TaskCreated;
      const taskId = created.id;
      if (!taskId) throw new Error('task 返回缺少任务 id');

      const statusPath = created.status_url || `/v1/tasks/${taskId}`;
      const statusUrl = new URL(statusPath, origin).toString();
      const deadline = Date.now() + timeoutMs;

      while (true) {
        if (request.signal?.aborted) throw new Error('生图任务已取消');
        if (Date.now() > deadline) throw new Error(`task 生图超时（${taskId}）`);

        const statusResponse = await fetchImpl(statusUrl, {
          headers: authHeaders,
          signal: request.signal,
        });
        const task = await readJson(statusResponse, `task 状态查询失败（${taskId}）`) as TaskStatus;
        const status = (task.status ?? '').toLowerCase();

        if (status === 'done' || status === 'succeeded' || status === 'success') {
          const urls = (task.result_urls ?? []).filter((url): url is string => typeof url === 'string' && url.length > 0);
          if (!urls.length) throw new Error(`task 已完成但未返回结果图片（${taskId}）`);

          const imageResponse = await fetchImpl(urls[0]!, { signal: request.signal });
          if (!imageResponse.ok) throw new Error(`task 图片下载失败（${imageResponse.status}）`);
          const mime = imageResponse.headers.get('content-type') ?? 'image/png';
          return {
            image: Buffer.from(await imageResponse.arrayBuffer()),
            mime,
            meta: {
              provider: 'task',
              model: config.model,
              taskId,
              url: urls[0],
              mode: imageUrls.length ? 'image-to-image' : 'text-to-image',
              referenceCount: imageUrls.length,
              ...(task.usage !== undefined ? { usage: task.usage } : {}),
            },
          };
        }

        if (status === 'failed' || status === 'error' || status === 'cancelled' || status === 'canceled') {
          const code = task.error_code ?? '';
          const message = task.error_message ?? '';
          throw new Error(`task 生图失败（${taskId}）${code ? ` ${code}` : ''}：${message || status}`);
        }

        await sleep(pollIntervalMs);
      }
    },
  };
}

/** 从环境变量构造第三方中转站生图适配器。 */
export function createTaskImageProvider(env: ImageEnv): ImageProvider {
  return createTaskImageClient({
    baseUrl: env.IMAGE_TASK_BASE_URL ?? env.TASK_BASE_URL ?? 'https://task.65536.space/v1',
    apiKey: env.IMAGE_TASK_API_KEY ?? env.TASK_API_KEY ?? '',
    model: env.IMAGE_TASK_MODEL ?? env.TASK_MODEL ?? 'gpt-image-2',
    ...((env.IMAGE_TASK_RESOLUTION ?? env.TASK_RESOLUTION)
      ? { resolution: env.IMAGE_TASK_RESOLUTION ?? env.TASK_RESOLUTION }
      : {}),
    ...((env.IMAGE_TASK_POLL_INTERVAL_MS ?? env.TASK_POLL_INTERVAL_MS)
      ? { pollIntervalMs: Number(env.IMAGE_TASK_POLL_INTERVAL_MS ?? env.TASK_POLL_INTERVAL_MS) }
      : {}),
    ...((env.IMAGE_TASK_TIMEOUT_MS ?? env.TASK_TIMEOUT_MS)
      ? { timeoutMs: Number(env.IMAGE_TASK_TIMEOUT_MS ?? env.TASK_TIMEOUT_MS) }
      : {}),
    ...(env.ECOM_IMAGE_PROXY ? { proxy: parseProxyUrl(env.ECOM_IMAGE_PROXY) } : {}),
  });
}
