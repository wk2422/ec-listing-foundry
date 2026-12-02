import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { getRuntimePaths } from '../runtime/paths.js';

import type { BillingPlan } from './pricing.js';
import type { ChatUsage, LlmProvider } from '../llm/types.js';

export interface TextUsageEntry {
  provider: string;
  model: string;
  /** 计费口径：标准 API / Coding Plan / Agent Plan；旧记录没有时按标准价统计。 */
  plan?: BillingPlan;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens?: number;
  reasoningTokens?: number;
  ratePeriod?: 'peak' | 'offpeak';
  at: number;
}

interface BillingContext {
  billingId?: string;
}

/** 账单目录随数据目录变化，必须调用时解析。 */
function billingDir(): string {
  return getRuntimePaths().billingDir;
}
const context = new AsyncLocalStorage<BillingContext>();
const writeLocks = new Map<string, Promise<void>>();

export function sanitizeBillingId(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string') return undefined;
  const id = raw.trim();
  return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : undefined;
}

/** 在请求生命周期内绑定 billingId；LLM 用量会写入对应账单。 */
export function runWithBillingId<T>(billingId: string | undefined, fn: () => T): T {
  return context.run({ billingId: sanitizeBillingId(billingId) }, fn);
}

export function getBillingId(): string | undefined {
  return context.getStore()?.billingId;
}

function ledgerPath(billingId: string): string {
  return path.join(billingDir(), `${billingId}.json`);
}

export async function readTextUsage(billingId: string | undefined): Promise<TextUsageEntry[]> {
  const id = sanitizeBillingId(billingId);
  if (!id) return [];
  try {
    const parsed = JSON.parse(await readFile(ledgerPath(id), 'utf8')) as { entries?: unknown };
    if (!Array.isArray(parsed.entries)) return [];
    return parsed.entries.filter((entry): entry is TextUsageEntry => {
      if (!entry || typeof entry !== 'object') return false;
      const item = entry as Partial<TextUsageEntry>;
      return typeof item.provider === 'string' && typeof item.model === 'string';
    });
  } catch {
    return [];
  }
}

async function appendTextUsage(billingId: string, entry: TextUsageEntry): Promise<void> {
  const entries = await readTextUsage(billingId);
  entries.push(entry);
  await mkdir(billingDir(), { recursive: true });
  await writeFile(
    ledgerPath(billingId),
    JSON.stringify({ billingId, entries }, null, 2),
    'utf8',
  );
}

/** 记录一次文本模型调用；没有 billingId 时静默跳过。 */
export async function recordTextUsage(
  provider: string,
  model: string,
  usage?: ChatUsage,
  plan?: BillingPlan,
): Promise<void> {
  const billingId = getBillingId();
  if (!billingId) return;
  const entry: TextUsageEntry = {
    provider,
    model: model || 'unknown',
    ...(plan ? { plan } : {}),
    promptTokens: usage?.promptTokens ?? 0,
    completionTokens: usage?.completionTokens ?? 0,
    totalTokens: usage?.totalTokens ?? 0,
    ...(usage?.cachedPromptTokens !== undefined ? { cachedPromptTokens: usage.cachedPromptTokens } : {}),
    ...(usage?.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
    ...(usage?.ratePeriod ? { ratePeriod: usage.ratePeriod } : {}),
    at: Date.now(),
  };
  const previous = writeLocks.get(billingId) ?? Promise.resolve();
  const next = previous.then(
    () => appendTextUsage(billingId, entry),
    () => appendTextUsage(billingId, entry),
  );
  writeLocks.set(billingId, next);
  await next;
}

/** 包一层 LLM Provider：保留原能力，同时在每次调用后记录 token 用量。 */
export function withTextUsageMeter(provider: LlmProvider): LlmProvider {
  return {
    id: provider.id,
    model: provider.model,
    ...(provider.billingPlan ? { billingPlan: provider.billingPlan } : {}),
    async chat(request) {
      const result = await provider.chat(request);
      try {
        await recordTextUsage(
          provider.id,
          provider.model ?? 'unknown',
          result.usage,
          provider.billingPlan,
        );
      } catch {
        // 计费写入失败不能影响正常生成
      }
      return result;
    },
  };
}
