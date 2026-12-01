/**
 * 账单定价表。
 *
 * 金额统一输出人民币。文本模型保留官方计价币种：人民币模型直接按人民币，
 * 美元模型按当日 USD→CNY 汇率折算；图片价目表为美元，同样折算成人民币。
 */

/** 初始汇率。6.6638 按“第三位不足 4 则第二位 +0.01”的规则保留两位后为 6.67。 */
export const DEFAULT_USD_TO_CNY = 6.67;

/**
 * 汇率统一保留两位小数：
 * - 第三位小数不足 4 时，第二位小数加 0.01；
 * - 其余情况按四舍五入。
 * 例：6.6638 → 6.67；6.664 → 6.66；6.665 → 6.67；6.66 → 6.66。
 */
export function normalizeUsdCnyRate(value: number): number {
  const safe = Number.isFinite(value) && value > 0 ? value : DEFAULT_USD_TO_CNY;
  const rounded = Math.round((safe + Number.EPSILON) * 100) / 100;
  const third = Math.floor(safe * 1000 + 1e-9) % 10;
  const hasMoreDecimals = Math.abs(safe - rounded) > 1e-9;
  return third < 4 && hasMoreDecimals
    ? Math.round((rounded + 0.01) * 100) / 100
    : rounded;
}

export interface TextPrice {
  inputPerM: number;
  outputPerM: number;
  currency: 'USD' | 'CNY';
  note?: string;
}

export interface ImagePrice {
  mode: 'call' | 'token';
  /** 按次计费：每次调用美元价。 */
  usdPerCall?: number;
  /** 按量计费：每 1M token 美元价。 */
  inputPerM?: number;
  outputPerM?: number;
  cachedInputPerM?: number;
  imageInputPerM?: number;
  note?: string;
}

const TEXT_PRICES: Record<string, TextPrice> = {
  'sensenova-6.8-flash-lite': {
    inputPerM: 0,
    outputPerM: 0,
    currency: 'CNY',
    note: '公测期间不收费，按 0 元统计',
  },
  'sensenova-6.7-flash-lite': {
    inputPerM: 0,
    outputPerM: 0,
    currency: 'CNY',
    note: '公测期间不收费，按 0 元统计',
  },
  'sensenova-6.8-flash': {
    inputPerM: 0.28986,
    outputPerM: 1.16,
    currency: 'USD',
    note: '第三方公开参考价',
  },
  'deepseek-chat': {
    inputPerM: 2,
    outputPerM: 3,
    currency: 'CNY',
    note: '官方人民币价',
  },
  'deepseek-reasoner': {
    inputPerM: 2,
    outputPerM: 3,
    currency: 'CNY',
    note: '官方人民币价',
  },
  'deepseek-v4.1-flash': {
    inputPerM: 0.3,
    outputPerM: 1.2,
    currency: 'USD',
    note: '官方美元价',
  },
  'gpt-4o-mini': { inputPerM: 0.15, outputPerM: 0.6, currency: 'USD' },
  'gpt-4o': { inputPerM: 2.5, outputPerM: 10, currency: 'USD' },
  'gpt-4.1-mini': { inputPerM: 0.4, outputPerM: 1.6, currency: 'USD' },
  'gpt-4.1': { inputPerM: 2, outputPerM: 8, currency: 'USD' },
  'doubao-pro-32k': {
    inputPerM: 0.8,
    outputPerM: 2,
    currency: 'CNY',
    note: '火山方舟公开参考价',
  },
};

const IMAGE_PRICES: Record<string, ImagePrice> = {
  'gemini-nano-banana-2.1': { mode: 'call', usdPerCall: 0.15 },
  'gemini-2.5-flash-image': { mode: 'call', usdPerCall: 0.15 },
  'gpt-image-2': { mode: 'call', usdPerCall: 0.038 },
  'gpt-image-2-eco': { mode: 'call', usdPerCall: 0.15 },
  'gpt-image-2.5-flare-native': {
    mode: 'token',
    inputPerM: 15,
    outputPerM: 90,
    cachedInputPerM: 6,
    imageInputPerM: 24,
  },
  'gpt-image-2.5-sunburst-native': {
    mode: 'token',
    inputPerM: 15,
    outputPerM: 90,
    cachedInputPerM: 6,
    imageInputPerM: 24,
  },
  'gpt-image-2.6-flare-native': {
    mode: 'token',
    inputPerM: 15,
    outputPerM: 90,
    cachedInputPerM: 6,
    imageInputPerM: 24,
  },
  'gpt-image-2.6-sunburst-native': {
    mode: 'token',
    inputPerM: 15,
    outputPerM: 90,
    cachedInputPerM: 6,
    imageInputPerM: 24,
  },
  'gpt-image-2.1-sunburst-native': {
    mode: 'token',
    inputPerM: 15,
    outputPerM: 90,
    cachedInputPerM: 6,
    imageInputPerM: 24,
  },
  'gpt-image-2-native': {
    mode: 'token',
    inputPerM: 15,
    outputPerM: 90,
    cachedInputPerM: 6,
    imageInputPerM: 24,
  },
  'gemini-3-pro-image': { mode: 'call', usdPerCall: 0.18 },
  'gemini-3.1-flash-image': { mode: 'call', usdPerCall: 0.15 },
};

function normalizeModel(value: string): string {
  return String(value ?? '').trim().toLowerCase();
}

function matchPrice<T>(table: Record<string, T>, model: string): T | null {
  const key = normalizeModel(model);
  if (!key) return null;
  if (table[key]) return table[key];
  const keys = Object.keys(table).sort((a, b) => b.length - a.length);
  const hit = keys.find((candidate) => key.includes(candidate));
  return hit ? table[hit] ?? null : null;
}

export function getTextPrice(model: string): TextPrice | null {
  return matchPrice(TEXT_PRICES, model);
}

export function getImagePrice(model: string): ImagePrice | null {
  return matchPrice(IMAGE_PRICES, model);
}

/** 65535.space 按价目表原价；其他渠道按同一价目表 ×2；Mock 不计费。 */
export function imageProviderMultiplier(provider: string): number {
  if (provider === 'mock') return 0;
  return provider === 'task' ? 1 : 2;
}

function formatCny(value: number): string {
  return `¥${Number(value.toFixed(2))}`;
}

export function formatTextPrice(price: TextPrice, rate = DEFAULT_USD_TO_CNY): string {
  const convert = price.currency === 'USD' ? rate : 1;
  return `输入 ${formatCny(price.inputPerM * convert)}/1M · 输出 ${formatCny(price.outputPerM * convert)}/1M`;
}

export function formatImagePrice(price: ImagePrice, rate = DEFAULT_USD_TO_CNY): string {
  if (price.mode === 'call') return `¥${((price.usdPerCall ?? 0) * rate).toFixed(4)}/张`;
  return `输入 ${formatCny((price.inputPerM ?? 0) * rate)}/1M · 图片输入 ${formatCny((price.imageInputPerM ?? price.inputPerM ?? 0) * rate)}/1M · 输出 ${formatCny((price.outputPerM ?? 0) * rate)}/1M`;
}
