import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { getRuntimePaths } from '../runtime/paths.js';

import { DEFAULT_USD_TO_CNY, normalizeUsdCnyRate } from './pricing.js';

export interface ExchangeRateSnapshot {
  base: 'USD';
  quote: 'CNY';
  rate: number;
  /** 汇率缓存所属的上海自然日，格式 YYYY-MM-DD。 */
  date: string;
  fetchedAt: number;
  source: string;
  remoteUpdatedAt?: string;
}

function rateFile(): string {
  return path.join(getRuntimePaths().billingDir, 'usd-cny-rate.json');
}
const RATE_URL = 'https://open.er-api.com/v6/latest/USD';
const FETCH_TIMEOUT_MS = 6000;
const RETRY_COOLDOWN_MS = 30 * 60 * 1000;

let cache: ExchangeRateSnapshot | null = null;
let loaded = false;
let nextRetryAt = 0;
let refreshing: Promise<void> | null = null;

function shanghaiDate(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function fallbackSnapshot(date: string): ExchangeRateSnapshot {
  return {
    base: 'USD',
    quote: 'CNY',
    rate: normalizeUsdCnyRate(DEFAULT_USD_TO_CNY),
    date,
    fetchedAt: Date.now(),
    source: 'default',
  };
}

async function readCache(): Promise<ExchangeRateSnapshot | null> {
  try {
    const parsed = JSON.parse(await readFile(rateFile(), 'utf8')) as Partial<ExchangeRateSnapshot>;
    const rate = Number(parsed.rate);
    if (parsed.base !== 'USD' || parsed.quote !== 'CNY' || !Number.isFinite(rate) || rate <= 0) return null;
    if (typeof parsed.date !== 'string' || !parsed.date) return null;
    return {
      base: 'USD',
      quote: 'CNY',
      rate: normalizeUsdCnyRate(rate),
      date: parsed.date,
      fetchedAt: Number(parsed.fetchedAt) || Date.now(),
      source: typeof parsed.source === 'string' ? parsed.source : 'cache',
      ...(typeof parsed.remoteUpdatedAt === 'string' ? { remoteUpdatedAt: parsed.remoteUpdatedAt } : {}),
    };
  } catch {
    return null;
  }
}

async function saveCache(snapshot: ExchangeRateSnapshot): Promise<void> {
  try {
    const file = rateFile();
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(snapshot, null, 2), 'utf8');
  } catch {
    // 汇率缓存写入失败不影响账单计算
  }
}

async function fetchRate(): Promise<ExchangeRateSnapshot | null> {
  try {
    const response = await fetch(RATE_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      result?: string;
      rates?: { CNY?: number };
      time_last_update_utc?: string;
    };
    const rate = Number(payload.rates?.CNY);
    if (payload.result !== 'success' || !Number.isFinite(rate) || rate <= 0) return null;
    const now = new Date();
    return {
      base: 'USD',
      quote: 'CNY',
      rate: normalizeUsdCnyRate(rate),
      date: shanghaiDate(now),
      fetchedAt: now.getTime(),
      source: 'open.er-api.com',
      ...(payload.time_last_update_utc ? { remoteUpdatedAt: payload.time_last_update_utc } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * 获取当天 USD→CNY 汇率：
 * - 支持 USD_CNY_RATE 环境变量手动锁定；
 * - 首次运行使用 6.6638（按规则保留两位为 6.67），并按上海自然日缓存；
 * - 跨日后自动拉取一次公开汇率，失败则沿用上次缓存。
 */
export async function getUsdCnyRate(): Promise<ExchangeRateSnapshot> {
  const today = shanghaiDate();
  const envRate = Number(process.env.USD_CNY_RATE);
  if (Number.isFinite(envRate) && envRate > 0) {
    return {
      base: 'USD',
      quote: 'CNY',
      rate: normalizeUsdCnyRate(envRate),
      date: today,
      fetchedAt: Date.now(),
      source: 'env',
    };
  }

  if (!loaded) {
    loaded = true;
    cache = await readCache();
    if (cache) {
      await saveCache(cache);
    } else {
      cache = fallbackSnapshot(today);
      await saveCache(cache);
    }
  }

  if (cache?.date === today && cache.source !== 'default') return cache;
  if (Date.now() >= nextRetryAt) {
    // 无网络/汇率站慢时不能阻塞首屏：先返回缓存或默认值，后台刷新。
    refreshInBackground();
  }
  return cache ?? fallbackSnapshot(today);
}

function refreshInBackground(): void {
  if (refreshing) return;
  refreshing = (async () => {
    const fetched = await fetchRate();
    if (fetched) {
      cache = fetched;
      await saveCache(fetched);
      return;
    }
    nextRetryAt = Date.now() + RETRY_COOLDOWN_MS;
  })()
    .catch(() => undefined)
    .finally(() => {
      refreshing = null;
    });
}
