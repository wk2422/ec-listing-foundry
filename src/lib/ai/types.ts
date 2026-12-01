import type { GlobalVisual } from '../compile/types.js';

export type ImageRatio = '1:1' | '3:4' | '2:3' | '9:16';
export type ImageQuality = 'low' | 'medium' | 'high';
export type ImageProviderId = 'ark' | 'sensenova' | 'openai' | 'proxy' | 'task' | 'mock';

export interface ImageGenerateRequest {
  prompt: string;
  negativePrompt?: string;
  ratio: ImageRatio;
  quality?: ImageQuality;
  seed?: number;
  signal?: AbortSignal;
  /** 产品锁定参考图（data URL 或 URL），最多 3 张；不支持参考图的供应商会忽略。 */
  referenceImages?: string[];
  /** 图位上下文，供 Mock 占位与参考图路由使用；真实生图忽略。 */
  unit?: { role: string; name: string };
  visual?: GlobalVisual;
  productName?: string;
}

export interface ImageGenerateResult {
  image: Buffer;
  mime: string;
  meta: Record<string, unknown>;
}

export interface ImageProvider {
  readonly id: ImageProviderId;
  /** 实际使用的生图模型名，用于生成记录；Mock 也可以填。 */
  readonly model?: string;
  /** 可选能力：模拟每张图的调度延迟，供 Mock 展示进度；业务层按能力使用，不判断 id。 */
  readonly simulatedDelayMs?: number;
  generate(request: ImageGenerateRequest): Promise<ImageGenerateResult>;
}

/** HTTP(S) 代理配置，用于需要代理才能访问的中转站/模型端点。 */
export interface ProxyConfig {
  host: string;
  port: number;
  auth?: { username: string; password: string };
}

/** 模型适配层读取的环境变量（生产环境不注入 Mock）。 */
export interface ImageEnv {
  ECOM_ENV?: string;
  NODE_ENV?: string;
  ECOM_IMAGE_PROVIDER?: string;
  /** 通用生图代理，形如 http://user:pass@host:port，作用于所有生图 HTTP 请求。 */
  ECOM_IMAGE_PROXY?: string;
  /** 生图专用变量（与文本/识图 LLM_* 完全隔离）；旧变量 ARK_/OPENAI_/... 作为回退保留。 */
  IMAGE_ARK_BASE_URL?: string;
  IMAGE_ARK_API_KEY?: string;
  IMAGE_ARK_MODEL?: string;
  /** Seedream 尺寸：1K / 1.5K / 2K / 4K 或宽x高；留空按图位比例映射。 */
  IMAGE_ARK_SIZE?: string;
  IMAGE_SENSENOVA_BASE_URL?: string;
  IMAGE_SENSENOVA_API_KEY?: string;
  IMAGE_SENSENOVA_IMAGE_MODEL?: string;
  IMAGE_OPENAI_BASE_URL?: string;
  IMAGE_OPENAI_API_KEY?: string;
  IMAGE_OPENAI_MODEL?: string;
  IMAGE_PROXY_BASE_URL?: string;
  IMAGE_PROXY_API_KEY?: string;
  IMAGE_PROXY_MODEL?: string;
  IMAGE_TASK_BASE_URL?: string;
  IMAGE_TASK_API_KEY?: string;
  IMAGE_TASK_MODEL?: string;
  IMAGE_TASK_RESOLUTION?: string;
  IMAGE_TASK_POLL_INTERVAL_MS?: string;
  IMAGE_TASK_TIMEOUT_MS?: string;
  ARK_API_KEY?: string;
  ARK_MODEL?: string;
  ARK_BASE_URL?: string;
  SENSENOVA_API_KEY?: string;
  SENSENOVA_IMAGE_MODEL?: string;
  SENSENOVA_BASE_URL?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  OPENAI_BASE_URL?: string;
  PROXY_BASE_URL?: string;
  PROXY_API_KEY?: string;
  PROXY_MODEL?: string;
  /** 第三方中转站（POST /tasks + 轮询 status_url） */
  TASK_BASE_URL?: string;
  TASK_API_KEY?: string;
  TASK_MODEL?: string;
  TASK_RESOLUTION?: string;
  TASK_POLL_INTERVAL_MS?: string;
  TASK_TIMEOUT_MS?: string;
}
