/**
 * 账单定价表。
 *
 * 金额统一输出人民币。文本模型保留官方计价币种：人民币模型直接按人民币，
 * 美元模型按当日 USD→CNY 汇率折算；图片价目表为美元，同样折算成人民币。
 *
 * 火山方舟三种接入方式分开计价：
 * - 标准 API（standard）：按官方「在线推理（常规）」token 单价、Seedream 按张单价计费，人民币；
 * - Agent Plan（agent）：套餐内按 AFP 抵扣，AFP 单价 = 套餐月费 ÷ 月额度 = 0.002 元；
 * - Coding Plan（coding）：订阅套餐额度，没有公开的 AFP 明细，按同一套 AFP 系数折算参考值。
 *
 * 参考：
 * - https://docs.volcengine.com/docs/82379/1544106（模型价格）
 * - https://docs.volcengine.com/docs/ark/agent-plan-personal-afp-credits-billing-rules（AFP 抵扣规则）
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

/** 火山方舟接入方式；与配置层的 ArkPlan 对齐。 */
export type BillingPlan = 'standard' | 'coding' | 'agent';

export function normalizeBillingPlan(value: unknown): BillingPlan {
  return value === 'agent' || value === 'coding' ? value : 'standard';
}

/**
 * Agent Plan 套餐内 AFP 折算单价。
 * Small 40 元 / 20,000 AFP、Medium 200 / 100,000、Large 500 / 250,000、Max 1000 / 500,000，
 * 四档都是 0.002 元/AFP。
 */
export const ARK_AFP_CNY = 0.002;

export interface TextPrice {
  inputPerM: number;
  outputPerM: number;
  currency: 'USD' | 'CNY';
  /** 命中上下文缓存的输入单价；未声明时按普通输入价。 */
  cachedInputPerM?: number;
  /** 分时段计价：空闲时段的整套单价（DeepSeek 官方为空闲=高峰的一半）。 */
  offPeak?: { inputPerM: number; outputPerM: number; cachedInputPerM?: number };
  note?: string;
}

/** 火山方舟 Agent Plan 文本模型 AFP 抵扣系数（AFP/万 token）。 */
export interface TextAfpPrice {
  input: number;
  output: number;
  note?: string;
}

export interface ImagePrice {
  mode: 'call' | 'token' | 'unit';
  /** 计价币种；call/token 默认美元，unit（按张）为人民币。 */
  currency?: 'USD' | 'CNY';
  /** 按次计费：每次调用美元价。 */
  usdPerCall?: number;
  /** 按量计费：每 1M token 美元价。 */
  inputPerM?: number;
  outputPerM?: number;
  cachedInputPerM?: number;
  imageInputPerM?: number;
  /** 按张计费（人民币）：输入图单价；首张免费时只看第 2 张起。 */
  cnyInputPerImage?: number;
  cnyInputFirstFree?: boolean;
  /** 按张计费（人民币）：输出图按像素分档，取第一个满足 maxPixels 的档位。 */
  cnyOutputTiers?: Array<{ maxPixels: number; cny: number }>;
  note?: string;
}

/** 火山方舟图片模型 AFP 抵扣系数（AFP/张）。 */
export interface ImageAfpPrice {
  /** 输入图 AFP/张；首张免费时从第 2 张计。 */
  inputAfp?: number;
  inputFirstFree?: boolean;
  /** 输出图按像素分档。 */
  outputTiers: Array<{ maxPixels: number; afp: number }>;
  note?: string;
}

/** 2.61M / 4.63M / 8.30M 像素分档，与官方 Seedream 计价口径一致。 */
const PIXEL_TIERS = {
  M2_61: 2_610_000,
  M4_63: 4_630_000,
  M8_30: 8_300_000,
};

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
  // DeepSeek 官方人民币价：高峰/空闲按时段切换，缓存命中单独计价。
  'deepseek-flash': {
    inputPerM: 2,
    outputPerM: 8,
    cachedInputPerM: 0.04,
    currency: 'CNY',
    offPeak: { inputPerM: 1, outputPerM: 4, cachedInputPerM: 0.02 },
    note: '官方价：高峰输入 ¥2 / 缓存 ¥0.04 / 输出 ¥8 每 1M；空闲半价（节假日按空闲）',
  },
  'deepseek-v4-pro': {
    inputPerM: 9,
    outputPerM: 27,
    cachedInputPerM: 0.3,
    currency: 'CNY',
    offPeak: { inputPerM: 4.5, outputPerM: 13.5, cachedInputPerM: 0.15 },
    note: '官方价：高峰输入 ¥9 / 缓存 ¥0.3 / 输出 ¥27 每 1M；空闲半价（节假日按空闲）',
  },
  // 旧模型名已被官方新模型接管，仍按 Flash 价计费；保留旧记录可计价。
  'deepseek-v4-flash': {
    inputPerM: 2,
    outputPerM: 8,
    cachedInputPerM: 0.04,
    currency: 'CNY',
    offPeak: { inputPerM: 1, outputPerM: 4, cachedInputPerM: 0.02 },
    note: '旧模型名，由 DeepSeek-V4.1-Flash 提供服务并按 Flash 价计费',
  },
  'deepseek-v4.1-flash': {
    inputPerM: 2,
    outputPerM: 8,
    cachedInputPerM: 0.04,
    currency: 'CNY',
    offPeak: { inputPerM: 1, outputPerM: 4, cachedInputPerM: 0.02 },
    note: '旧模型名，按官方 Flash 价计费',
  },
  'deepseek-chat': {
    inputPerM: 2,
    outputPerM: 3,
    currency: 'CNY',
    note: '旧版模型历史价（当前官方价目表已下线）',
  },
  'deepseek-reasoner': {
    inputPerM: 2,
    outputPerM: 3,
    currency: 'CNY',
    note: '旧版模型历史价（当前官方价目表已下线）',
  },
  'gpt-4o-mini': { inputPerM: 0.15, outputPerM: 0.6, currency: 'USD' },
  'gpt-4o': { inputPerM: 2.5, outputPerM: 10, currency: 'USD' },
  'gpt-4.1-mini': { inputPerM: 0.4, outputPerM: 1.6, currency: 'USD' },
  'gpt-4.1': { inputPerM: 2, outputPerM: 8, currency: 'USD' },
  'doubao-pro-32k': {
    inputPerM: 0.8,
    outputPerM: 2,
    currency: 'CNY',
    note: '火山方舟旧版模型参考价',
  },
  // 火山方舟标准 API（在线推理常规）人民币价，见模型价格页。
  'doubao-seed-evolving': {
    inputPerM: 6,
    outputPerM: 30,
    currency: 'CNY',
    note: '火山方舟标准价',
  },
  'doubao-seed-2.1-pro': {
    inputPerM: 6,
    outputPerM: 30,
    currency: 'CNY',
    note: '火山方舟标准价',
  },
  'doubao-seed-2.1-lite': {
    inputPerM: 0.8,
    outputPerM: 2.7,
    currency: 'CNY',
    note: '火山方舟标准价',
  },
  'doubao-seed-2.1-turbo': {
    inputPerM: 3,
    outputPerM: 15,
    currency: 'CNY',
    note: '火山方舟标准价',
  },
  'doubao-seed-2.0-pro': {
    inputPerM: 3.2,
    outputPerM: 16,
    currency: 'CNY',
    note: '火山方舟标准价（输入 ≤32K 档）',
  },
  'doubao-seed-2.0-lite': {
    inputPerM: 0.6,
    outputPerM: 3.6,
    currency: 'CNY',
    note: '火山方舟标准价（输入 ≤32K 档）',
  },
  'doubao-seed-2.0-mini': {
    inputPerM: 0.2,
    outputPerM: 2,
    currency: 'CNY',
    note: '火山方舟标准价（输入 ≤32K 档）',
  },
};

/**
 * Agent Plan / Coding Plan 文本模型 AFP 抵扣系数（AFP/万 token）。
 * 官方系数：AFP = (输入 token × 输入系数 + 输出 token × 输出系数) / 10,000。
 * 表中为当前生效值（含限时折扣），括号内注明原系数。
 */
const TEXT_AFP_PRICES: Record<string, TextAfpPrice> = {
  'ark-code-latest': {
    input: 0.5,
    output: 0.5,
    note: 'Auto 模式活动系数 0.5（实际路由模型以控制台为准）',
  },
  'doubao-seed-2.0-mini': { input: 0.25, output: 0.25, note: '输入含音频时系数 2.5' },
  'doubao-seed-2.1-lite': { input: 0.5, output: 0.5, note: '输入含音频时系数 4.5' },
  'deepseek-v4-flash': { input: 0.5, output: 0.5 },
  'glm-5.3-flash': { input: 0.5, output: 0.5 },
  'deepseek-v4.1-flash-economy': { input: 1, output: 1, note: '限时折扣，原系数 2' },
  'deepseek-v4.1-flash': { input: 0.75, output: 0.75, note: '限时折扣，原系数 2.5' },
  'doubao-seed-evolving': { input: 2.5, output: 2.5 },
  'doubao-seed-2.1-pro': { input: 2.5, output: 2.5 },
  'glm-5.4': { input: 3.6, output: 3.6, note: '限时折扣，原系数 4.5' },
  'kimi-k3.1-pro': { input: 3.5, output: 3.5, note: '限时折扣，原系数 7' },
  'glm-5.3': { input: 4.5, output: 4.5 },
  'kimi-k2.8-preview': { input: 4.8, output: 4.8, note: '限时折扣，原系数 8' },
  'kimi-k3': { input: 10, output: 10, note: '即将下线' },
  'deepseek-v4-pro': { input: 5.5, output: 5.5 },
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
  // 商汤 SenseNova U1.5 Lite：公测期每 5 小时 1500 次免费请求，官方未公布单价，按 0 元统计。
  'sensenova-u1.5-lite': {
    mode: 'call',
    currency: 'CNY',
    usdPerCall: 0,
    note: '官方公测免费（每 5 小时 1500 次），暂无公开单价；按 ¥0 统计',
  },
  'sensenova-u1.6-lite': {
    mode: 'call',
    currency: 'CNY',
    usdPerCall: 0,
    note: '官方公测免费，暂无公开单价；按 ¥0 统计',
  },
  // 火山方舟 Seedream 标准 API：按张计费，人民币官方价。
  'doubao-seedream-5-5': {
    mode: 'unit',
    currency: 'CNY',
    cnyInputPerImage: 0.05,
    cnyOutputTiers: [
      { maxPixels: PIXEL_TIERS.M2_61, cny: 0.13 },
      { maxPixels: PIXEL_TIERS.M4_63, cny: 0.23 },
      { maxPixels: PIXEL_TIERS.M8_30, cny: 0.52 },
    ],
    note: '火山方舟标准价，按输出像素分档',
  },
  'doubao-seedream-5-0-pro': {
    mode: 'unit',
    currency: 'CNY',
    cnyInputPerImage: 0.02,
    cnyInputFirstFree: true,
    cnyOutputTiers: [
      { maxPixels: PIXEL_TIERS.M2_61, cny: 0.3 },
      { maxPixels: Number.POSITIVE_INFINITY, cny: 0.6 },
    ],
    note: '火山方舟标准价，单图生成场景',
  },
  'doubao-seedream-5-0-flash': {
    mode: 'unit',
    currency: 'CNY',
    cnyInputPerImage: 0,
    cnyOutputTiers: [{ maxPixels: Number.POSITIVE_INFINITY, cny: 0.12 }],
    note: '火山方舟标准价',
  },
  'doubao-seedream-4-0': {
    mode: 'unit',
    currency: 'CNY',
    cnyInputPerImage: 0,
    cnyOutputTiers: [{ maxPixels: Number.POSITIVE_INFINITY, cny: 0.2 }],
    note: '火山方舟标准价',
  },
};

/** Agent Plan / Coding Plan 图片模型 AFP 抵扣系数（AFP/张）。 */
const IMAGE_AFP_PRICES: Record<string, ImageAfpPrice> = {
  'doubao-seedream-5-0-pro': {
    inputAfp: 10,
    inputFirstFree: true,
    outputTiers: [
      { maxPixels: PIXEL_TIERS.M2_61, afp: 150 },
      { maxPixels: Number.POSITIVE_INFINITY, afp: 300 },
    ],
    note: '单图生成场景；图层拆分为 75 / 150 AFP',
  },
  'doubao-seedream-5-0-flash': {
    outputTiers: [{ maxPixels: Number.POSITIVE_INFINITY, afp: 60 }],
  },
  'doubao-seedream-5-5': {
    inputAfp: 25,
    outputTiers: [
      { maxPixels: PIXEL_TIERS.M2_61, afp: 65 },
      { maxPixels: PIXEL_TIERS.M4_63, afp: 115 },
    ],
  },
};

/**
 * 模型名归一化：把 `.`、`-`、`_`、空格等统一成空格。
 * 这样 `doubao-seedream-5-5-261028` 也能匹配到 `doubao-seedream-5-5` 的价目。
 */
function canonical(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function matchPrice<T>(table: Record<string, T>, model: string): T | null {
  const key = String(model ?? '').trim().toLowerCase();
  if (!key) return null;
  if (table[key]) return table[key];
  const target = canonical(key);
  if (!target) return null;
  const entries = Object.entries(table)
    .map(([name, value]) => ({ name: canonical(name), value }))
    .sort((a, b) => b.name.length - a.name.length);
  const hit = entries.find((entry) => entry.name && (` ${target} `).includes(` ${entry.name} `));
  return hit ? hit.value : null;
}

export function getTextPrice(model: string): TextPrice | null {
  return matchPrice(TEXT_PRICES, model);
}

export function getImagePrice(model: string): ImagePrice | null {
  return matchPrice(IMAGE_PRICES, model);
}

export function getTextAfpPrice(model: string): TextAfpPrice | null {
  return matchPrice(TEXT_AFP_PRICES, model);
}

export function getImageAfpPrice(model: string): ImageAfpPrice | null {
  return matchPrice(IMAGE_AFP_PRICES, model);
}

/** 65535.space 按价目表原价；其他渠道按同一价目表 ×2。人民币官方价不乘倍数。 */
export function imageProviderMultiplier(provider: string): number {
  return provider === 'task' ? 1 : 2;
}

/** 按像素取档；缺少像素信息时返回 null（无法判断档位）。 */
export function tierForPixels<T extends { maxPixels: number }>(
  tiers: T[] | undefined,
  pixels: number | undefined,
): T | null {
  if (!tiers?.length || !pixels || !Number.isFinite(pixels) || pixels <= 0) return null;
  return tiers.find((tier) => pixels <= tier.maxPixels) ?? tiers[tiers.length - 1] ?? null;
}

function formatCny(value: number): string {
  return `¥${Number(value.toFixed(2))}`;
}

function formatPixels(value: number): string {
  if (!Number.isFinite(value)) return '超大尺寸';
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(2))}M`;
  return `${Math.round(value / 1000)}K`;
}

export function formatTextPrice(price: TextPrice, rate = DEFAULT_USD_TO_CNY): string {
  const convert = price.currency === 'USD' ? rate : 1;
  const parts = [
    `输入 ${formatCny(price.inputPerM * convert)}/1M`,
    `输出 ${formatCny(price.outputPerM * convert)}/1M`,
  ];
  if (price.cachedInputPerM !== undefined) {
    parts.push(`缓存命中 ${formatCny(price.cachedInputPerM * convert)}/1M`);
  }
  if (price.offPeak) parts.push('空闲时段半价');
  return parts.join(' · ');
}

export function formatTextAfpPrice(price: TextAfpPrice): string {
  return `AFP 输入 ${price.input}/万 token · 输出 ${price.output}/万 token（¥${ARK_AFP_CNY}/AFP）`;
}

/** 档位上限文案：有限档写 ≤X 像素，开放档写「更大尺寸」。 */
function tierPrefix(maxPixels: number): string {
  return Number.isFinite(maxPixels) ? `≤${formatPixels(maxPixels)} 像素 ` : '更大尺寸 ';
}

export function formatImagePrice(price: ImagePrice, rate = DEFAULT_USD_TO_CNY): string {
  if (price.mode === 'unit') {
    const tiers = price.cnyOutputTiers ?? [];
    const outputs = tiers
      .map((tier) => `${tiers.length === 1 ? '' : tierPrefix(tier.maxPixels)}${formatCny(tier.cny)}`)
      .join(' · ');
    const input = price.cnyInputFirstFree
      ? `首张免费，第 2 张起 ${formatCny(price.cnyInputPerImage ?? 0)}/张`
      : price.cnyInputPerImage
        ? `输入 ${formatCny(price.cnyInputPerImage)}/张`
        : '';
    return [outputs ? `${outputs}/张` : '', input].filter(Boolean).join(' · ');
  }
  if (price.mode === 'call') return `¥${((price.usdPerCall ?? 0) * rate).toFixed(4)}/张`;
  return `输入 ${formatCny((price.inputPerM ?? 0) * rate)}/1M · 图片输入 ${formatCny((price.imageInputPerM ?? price.inputPerM ?? 0) * rate)}/1M · 输出 ${formatCny((price.outputPerM ?? 0) * rate)}/1M`;
}

export function formatImageAfpPrice(price: ImageAfpPrice): string {
  const single = price.outputTiers.length === 1;
  const outputs = price.outputTiers
    .map((tier) => {
      const prefix = single && !Number.isFinite(tier.maxPixels) ? '' : tierPrefix(tier.maxPixels);
      return `${prefix}${tier.afp} AFP/张`;
    })
    .join(' · ');
  const input = price.inputFirstFree
    ? `输入首张免费，第 2 张起 ${price.inputAfp ?? 0} AFP/张`
    : price.inputAfp
      ? `输入 ${price.inputAfp} AFP/张`
      : '';
  return [outputs, input].filter(Boolean).join(' · ');
}
