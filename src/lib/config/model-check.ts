import type { ImageProvider } from '../ai/types.js';
import type { LlmProvider } from '../llm/types.js';

import {
  getPublicModelConfig,
  resolveRuntimeImageProvider,
  resolveRuntimeLlmProvider,
} from './model-config.js';

const TEXT_TIMEOUT_MS = 60_000;
const TEXT_PROMPT = '只回复两个字母 OK，不要解释。';

export type ModelCheckScope = 'all' | 'text' | 'image';

export interface ModelCheckResult {
  ok: boolean;
  /** 未请求或未配置时跳过，UI 不按失败展示。 */
  skipped?: boolean;
  provider: string;
  model: string;
  latencyMs: number;
  message: string;
  status?: number;
  usage?: unknown;
}

export interface ModelCheckReport {
  checkedAt: string;
  scope: ModelCheckScope;
  text: ModelCheckResult;
  image: ModelCheckResult;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return (text || '未知错误').slice(0, 500);
}

function skipped(message: string): ModelCheckResult {
  return { ok: false, skipped: true, provider: 'none', model: '', latencyMs: 0, message };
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

/** 只请求 /models 检查端点与 API Key，不实际生图。 */
export async function checkImageLlm(provider: ImageProvider | null): Promise<ModelCheckResult> {
  if (!provider) {
    return { ok: false, provider: 'none', model: '', latencyMs: 0, message: '未配置生图模型。' };
  }
  const started = Date.now();
  try {
    if (!provider.checkConnectivity) {
      return {
        ok: false,
        provider: provider.id,
        model: provider.model ?? '',
        latencyMs: Date.now() - started,
        message: '该生图提供方不支持轻量连接检查。',
      };
    }
    const result = await provider.checkConnectivity();
    return {
      ok: result.ok,
      provider: provider.id,
      model: provider.model ?? '',
      latencyMs: result.latencyMs ?? Date.now() - started,
      message: result.message,
      ...(result.status ? { status: result.status } : {}),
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

/**
 * 按配置与 scope 测试：
 * - 只请求已配置的模型；未配置/未请求的项标记 skipped；
 * - text 只测文本，image 只测生图，all 自动测试两侧已配置项。
 */
export async function testConfiguredModels(scope: ModelCheckScope = 'all'): Promise<ModelCheckReport> {
  const config = await getPublicModelConfig();
  const textConfigured = config.text.provider !== 'none' && config.text.hasKey;
  const imageConfigured = config.image.provider !== 'none' && config.image.hasKey;
  const runText = scope !== 'image' && textConfigured;
  const runImage = scope !== 'text' && imageConfigured;

  const textMessage = scope === 'image'
    ? '本轮只测试生图模型，已跳过文本模型。'
    : '未配置文本模型，已跳过。';
  const imageMessage = scope === 'text'
    ? '本轮只测试文本模型，已跳生图模型。'
    : '未配置生图模型，已跳过。';

  const [text, image] = await Promise.all([
    runText ? checkConfiguredTextModel() : Promise.resolve(skipped(textMessage)),
    runImage ? checkConfiguredImageModel() : Promise.resolve(skipped(imageMessage)),
  ]);
  return { checkedAt: new Date().toISOString(), scope, text, image };
}
