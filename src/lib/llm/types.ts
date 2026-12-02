export type LlmProviderId = 'deepseek' | 'ark' | 'sensenova' | 'openai' | 'proxy';
export type ChatRole = 'system' | 'user' | 'assistant';

/** 多模态内容片段（OpenAI 兼容）：文本或图片。 */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: ChatRole;
  content: string | ChatContentPart[];
}

export interface ChatRequest {
  system?: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  /** 期望返回 JSON（OpenAI 兼容走 response_format=json_object）。 */
  json?: boolean;
  signal?: AbortSignal;
}

/** 归一后的 token 用量；缓存命中与推理 token 仅部分提供方返回。 */
export interface ChatUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /** 命中上下文缓存的 prompt token（DeepSeek: prompt_tokens_details.cached_tokens）。 */
  cachedPromptTokens?: number;
  /** 思考过程 token（DeepSeek: completion_tokens_details.reasoning_tokens）。 */
  reasoningTokens?: number;
  /** 调用发生时的计价时段；按量计费模型由适配层声明。 */
  ratePeriod?: 'peak' | 'offpeak';
}

export interface ChatResult {
  text: string;
  json?: unknown;
  usage?: ChatUsage;
}

export interface LlmProvider {
  readonly id: LlmProviderId;
  /** 实际使用的文本模型名，用于存档与问题追溯；假模型可以不填。 */
  readonly model?: string;
  /** 计费口径：standard（按量后付费）/ coding / agent（订阅套餐）。由适配层按配置声明。 */
  readonly billingPlan?: 'standard' | 'coding' | 'agent';
  chat(request: ChatRequest): Promise<ChatResult>;
}

/** 文本模型适配层读取的环境变量。 */
export interface LlmEnv {
  ECOM_ENV?: string;
  NODE_ENV?: string;
  /** 显式指定 LLM 提供方：auto（默认）| deepseek | ark | sensenova | openai | proxy | none。 */
  ECOM_LLM_PROVIDER?: string;
  /** 通用 LLM HTTP 代理，作用于方舟/商汤/OpenAI/中转站的文本请求。 */
  ECOM_LLM_PROXY?: string;
  /** JSON 输出能力：默认 json_object；不支持该参数的模型设为 off，业务层仍会宽松解析 JSON。 */
  LLM_JSON_MODE?: string;
  /** 推理强度：none / low / medium / high。生成结构化文案时设为 none 可显著降低延迟。 */
  LLM_REASONING_EFFORT?: string;
  /** 文本/识图专用变量（与生图 IMAGE_* 完全隔离）；旧变量 ARK_/OPENAI_/... 作为回退保留。 */
  LLM_DEEPSEEK_BASE_URL?: string;
  LLM_DEEPSEEK_API_KEY?: string;
  LLM_DEEPSEEK_CHAT_MODEL?: string;
  /** DeepSeek 高峰/空闲计价覆盖：auto（按时区自动判断）| peak | offpeak。 */
  LLM_DEEPSEEK_RATE_PERIOD?: string;
  LLM_ARK_BASE_URL?: string;
  LLM_ARK_API_KEY?: string;
  LLM_ARK_CHAT_MODEL?: string;
  /** 方舟接入方式：standard / coding / agent，仅用于计费口径。 */
  LLM_ARK_PLAN?: string;
  LLM_SENSENOVA_BASE_URL?: string;
  LLM_SENSENOVA_API_KEY?: string;
  LLM_SENSENOVA_CHAT_MODEL?: string;
  LLM_OPENAI_BASE_URL?: string;
  LLM_OPENAI_API_KEY?: string;
  LLM_OPENAI_CHAT_MODEL?: string;
  LLM_PROXY_BASE_URL?: string;
  LLM_PROXY_API_KEY?: string;
  LLM_PROXY_CHAT_MODEL?: string;
  ARK_API_KEY?: string;
  ARK_CHAT_MODEL?: string;
  ARK_BASE_URL?: string;
  SENSENOVA_API_KEY?: string;
  SENSENOVA_CHAT_MODEL?: string;
  SENSENOVA_BASE_URL?: string;
  OPENAI_API_KEY?: string;
  OPENAI_CHAT_MODEL?: string;
  OPENAI_BASE_URL?: string;
  PROXY_BASE_URL?: string;
  PROXY_API_KEY?: string;
  PROXY_CHAT_MODEL?: string;
}
