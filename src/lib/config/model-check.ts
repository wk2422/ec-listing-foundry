import type { ImageProvider } from '../ai/types.js';
import type { LlmProvider } from '../llm/types.js';

import { resolveRuntimeImageProvider, resolveRuntimeLlmProvider } from './model-config.js';

const TEXT_TIMEOUT_MS = 60_000;
const IMAGE_TIMEOUT_MS = 180_000;
const TEXT_PROMPT = '只回复两个字母 OK，不要解释。';
const IMAGE_PROMPT = '纯白背景上的白色陶瓷咖啡杯，柔和棚拍光，产品摄影，主体居中';

export interface ModelCheckResult {
  ok: boolean;
  provider: string;
  model: string;
  latencyMs: number;
  message: string;
  usage?: unknown;
  bytes?: number;
  mime?: string;
  meta?: Record<string, unknown>;
}

export interface ModelCheckReport {
  checkedAt: string;
  text: ModelCheckResult;
  image: ModelCheckResult;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return (text || '未知错误').slice(0, 500);
}

/** 用最小对话验证文本模型；思考型模型留足输出 token，避免正文被推理耗尽。 */
export async function checkTextLlm(provider: LlmProvider | null): Promise<ModelCheckResult> {
  if (!provider) {
    return { ok: false, provider: 'none', model: '', latencyMs: 0, message: '未配置文本模型。' };
  }
  const started = Date.now();
  try {
    const result = await provider.chat({
      system: '你是连通性测试助手。',
      messages: [{ role: 'user', content: TEXT_PROMPT }],
      maxTokens: 256,
      temperature: 0,
      signal: AbortSignal.timeout(TEXT_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - started;
    const text = result.text.trim();
    if (!text) {
      return {
        ok: false,
        provider: provider.id,
        model: provider.model ?? '',
        latencyMs,
        message: '模型已响应，但正文为空；请提高输出 token 上限或关闭思考模式。',
        ...(result.usage ? { usage: result.usage } : {}),
      };
    }
    return {
      ok: true,
      provider: provider.id,
      model: provider.model ?? '',
      latencyMs,
      message: `返回：${text.slice(0, 40)}`,
      ...(result.usage ? { usage: result.usage } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      provider: provider.id,
      model: provider.model ?? '',
      latencyMs: Date.now() - started,
      message: errorText(error),
    };
  }
}

/** 生成一张 1:1 小图验证生图模型；只保留内存结果，不落盘。 */
export async function checkImageLlm(provider: ImageProvider | null): Promise<ModelCheckResult> {
  if (!provider) {
    return { ok: false, provider: 'none', model: '', latencyMs: 0, message: '未配置生图模型。' };
  }
  const started = Date.now();
  try {
    const result = await provider.generate({
      prompt: IMAGE_PROMPT,
      ratio: '1:1',
      signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
    });
    return {
      ok: result.image.length > 0,
      provider: provider.id,
      model: provider.model ?? '',
      latencyMs: Date.now() - started,
      message: result.image.length > 0 ? '生成成功' : '模型返回空图片。',
      bytes: result.image.length,
      mime: result.mime,
      meta: result.meta,
    };
  } catch (error) {
    return {
      ok: false,
      provider: provider.id,
      model: provider.model ?? '',
      latencyMs: Date.now() - started,
      message: errorText(error),
    };
  }
}

export async function checkConfiguredTextModel(): Promise<ModelCheckResult> {
  try {
    return await checkTextLlm(await resolveRuntimeLlmProvider());
  } catch (error) {
    return { ok: false, provider: 'none', model: '', latencyMs: 0, message: errorText(error) };
  }
}

export async function checkConfiguredImageModel(): Promise<ModelCheckResult> {
  try {
    return await checkImageLlm(await resolveRuntimeImageProvider());
  } catch (error) {
    return { ok: false, provider: 'none', model: '', latencyMs: 0, message: errorText(error) };
  }
}

/** 并行测试当前配置的文本与生图模型；任何一侧失败不影响另一侧结果。 */
export async function testConfiguredModels(): Promise<ModelCheckReport> {
  const [text, image] = await Promise.all([
    checkConfiguredTextModel(),
    checkConfiguredImageModel(),
  ]);
  return { checkedAt: new Date().toISOString(), text, image };
}
