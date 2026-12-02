/**
 * 视觉策略生成耗时统计。
 *
 * 目的：把「视觉策略」页的倒计时从写死的 90 秒改成按真实成功响应时间估算。
 * 统计口径按「平台 + 文本模型」分组：同一个平台下换模型，耗时差异很大，
 * 不能混在一起平均；样本不足时依次回退到「同平台任意模型」→「同模型任意平台」，
 * 最后才用冷启动默认值（只在完全没有样本时出现）。
 *
 * 只记录成功响应：失败、超时、规则草稿都不计入，避免把异常耗时拉进平均值。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { getRuntimePaths } from '../runtime/paths.js';

/** 完全没有样本时的冷启动默认值，仅作为兜底，不参与统计。 */
export const DEFAULT_STRATEGY_ESTIMATE_SEC = 90;

/** 单个分组的样本上限：达到后按「平均值 × 上限」压缩，让估计跟随近期表现。 */
const MAX_SAMPLES_PER_BUCKET = 50;

/** 耗时明显不真实的样本直接丢弃（过短可能是缓存，过长多半是用户挂机）。 */
const MIN_SAMPLE_MS = 1_000;
const MAX_SAMPLE_MS = 15 * 60_000;

const TIMING_FILE = 'strategy-timing.json';

export interface StrategyTimingKey {
  platformKey: string;
  provider: string;
  model: string;
}

interface TimingBucket extends StrategyTimingKey {
  count: number;
  totalMs: number;
  updatedAt: number;
}

interface TimingFile {
  version: 1;
  buckets: TimingBucket[];
}

export interface StrategyEstimate {
  /** 倒计时总秒数，已含 15%~30% 余量。 */
  seconds: number;
  /** 命中分组的平均值；完全无样本时为 0。 */
  averageMs: number;
  samples: number;
  /** 本次使用的余量比例。 */
  margin: number;
  /** platform-model = 精确命中；platform / model = 回退；default = 冷启动。 */
  source: 'platform-model' | 'platform' | 'model' | 'default';
  platformKey: string;
  provider: string;
  model: string;
}

function timingDir(): string {
  return getRuntimePaths().metricsDir;
}

function timingPath(): string {
  return path.join(timingDir(), TIMING_FILE);
}

function clean(value: unknown): string {
  return String(value ?? '').trim();
}

function keyOf(value: StrategyTimingKey): string {
  return `${clean(value.platformKey)}\u0000${clean(value.provider)}\u0000${clean(value.model)}`;
}

/**
 * 余量随样本量递减：样本越少越保守，最终稳定在 15%。
 * 1 条 → 30%，2~4 条 → 25%，5~9 条 → 20%，10 条以上 → 15%。
 */
export function strategyEstimateMargin(samples: number): number {
  if (samples >= 10) return 0.15;
  if (samples >= 5) return 0.2;
  if (samples >= 2) return 0.25;
  return 0.3;
}

async function readBuckets(): Promise<TimingBucket[]> {
  try {
    const parsed = JSON.parse(await readFile(timingPath(), 'utf8')) as Partial<TimingFile>;
    if (!Array.isArray(parsed.buckets)) return [];
    return parsed.buckets.filter((bucket): bucket is TimingBucket =>
      Boolean(bucket)
      && typeof bucket.platformKey === 'string'
      && typeof bucket.provider === 'string'
      && typeof bucket.model === 'string'
      && Number.isFinite(bucket.count)
      && Number.isFinite(bucket.totalMs),
    );
  } catch {
    return [];
  }
}

async function writeBuckets(buckets: TimingBucket[]): Promise<void> {
  await mkdir(timingDir(), { recursive: true });
  const payload: TimingFile = { version: 1, buckets };
  await writeFile(timingPath(), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

let writeLock: Promise<void> = Promise.resolve();

/** 记录一次成功的视觉策略生成耗时；写盘失败不影响主流程。 */
export async function recordStrategyTiming(
  key: StrategyTimingKey & { durationMs: number },
): Promise<void> {
  const durationMs = Math.round(Number(key.durationMs));
  if (!Number.isFinite(durationMs) || durationMs < MIN_SAMPLE_MS || durationMs > MAX_SAMPLE_MS) return;
  const entry: StrategyTimingKey = {
    platformKey: clean(key.platformKey) || 'unknown',
    provider: clean(key.provider) || 'unknown',
    model: clean(key.model) || 'unknown',
  };
  const task = writeLock.then(async () => {
    const buckets = await readBuckets();
    const id = keyOf(entry);
    const current = buckets.find((bucket) => keyOf(bucket) === id);
    if (current) {
      // 达到上限后按平均值压缩，保留「近期表现」但不让文件无限增长。
      if (current.count >= MAX_SAMPLES_PER_BUCKET) {
        const average = current.totalMs / current.count;
        current.count = MAX_SAMPLES_PER_BUCKET;
        current.totalMs = average * MAX_SAMPLES_PER_BUCKET;
      }
      current.count += 1;
      current.totalMs += durationMs;
      current.updatedAt = Date.now();
    } else {
      buckets.push({ ...entry, count: 1, totalMs: durationMs, updatedAt: Date.now() });
    }
    await writeBuckets(buckets);
  }).catch(() => {
    // 统计写入失败不能影响视觉策略生成
  });
  writeLock = task;
  await task;
}

function bucketStats(buckets: TimingBucket[]): { averageMs: number; samples: number } {
  const count = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  if (!count) return { averageMs: 0, samples: 0 };
  const totalMs = buckets.reduce((sum, bucket) => sum + bucket.totalMs, 0);
  return { averageMs: totalMs / count, samples: count };
}

/** 按「平台 + 模型」取平均成功耗时，并叠加 15%~30% 余量作为倒计时秒数。 */
export async function getStrategyEstimate(key: StrategyTimingKey): Promise<StrategyEstimate> {
  const platformKey = clean(key.platformKey);
  const provider = clean(key.provider);
  const model = clean(key.model);
  const buckets = await readBuckets();

  const exact = buckets.filter(
    (bucket) => bucket.platformKey === platformKey && bucket.provider === provider && bucket.model === model,
  );
  let source: StrategyEstimate['source'] = 'platform-model';
  let picked = exact;
  if (!picked.length && platformKey) {
    picked = buckets.filter((bucket) => bucket.platformKey === platformKey);
    source = 'platform';
  }
  if (!picked.length && model) {
    picked = buckets.filter((bucket) => bucket.provider === provider && bucket.model === model);
    source = 'model';
  }

  const stats = bucketStats(picked);
  if (!stats.samples) {
    return {
      seconds: DEFAULT_STRATEGY_ESTIMATE_SEC,
      averageMs: 0,
      samples: 0,
      margin: strategyEstimateMargin(0),
      source: 'default',
      platformKey,
      provider,
      model,
    };
  }

  const margin = strategyEstimateMargin(stats.samples);
  const seconds = Math.min(900, Math.max(10, Math.round((stats.averageMs / 1000) * (1 + margin))));
  return {
    seconds,
    averageMs: Math.round(stats.averageMs),
    samples: stats.samples,
    margin,
    source,
    platformKey,
    provider,
    model,
  };
}

/** 仅测试使用：清空统计文件。 */
export async function resetStrategyTiming(): Promise<void> {
  writeLock = Promise.resolve();
  await writeBuckets([]);
}
