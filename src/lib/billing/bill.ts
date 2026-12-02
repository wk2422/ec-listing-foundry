import type { JobRecord, JobRecordItem } from '../job/store.js';
import {
  ARK_AFP_CNY,
  DEFAULT_USD_TO_CNY,
  formatImageAfpPrice,
  formatImagePrice,
  formatTextAfpPrice,
  formatTextPrice,
  getImageAfpPrice,
  getImagePrice,
  getTextAfpPrice,
  getTextPrice,
  imageProviderMultiplier,
  normalizeBillingPlan,
  tierForPixels,
  type BillingPlan,
  type ImagePrice,
} from './pricing.js';
import type { TextUsageEntry } from './usage.js';

export interface BillingTextEntry {
  provider: string;
  model: string;
  /** 接入方式：标准 API / Coding Plan / Agent Plan。 */
  plan: BillingPlan;
  promptTokens: number;
  completionTokens: number;
  /** Agent Plan / Coding Plan 折叠后的 AFP 消耗。 */
  afp?: number;
  costCny: number;
  /** 金额为折算参考值（Coding Plan 套餐内调用）。 */
  estimated?: boolean;
  priced: boolean;
  unitPrice: string;
  note?: string;
}

export interface BillingImageEntry {
  provider: string;
  model: string;
  plan: BillingPlan;
  count: number;
  missingUsage: number;
  /** 输出尺寸缺失，无法按像素档位计价。 */
  missingPixels?: number;
  mode: 'call' | 'token' | 'unit' | 'afp';
  unitPrice: string;
  multiplier: number;
  afp?: number;
  costCny: number;
  estimated?: boolean;
  priced: boolean;
  note?: string;
}

export interface BillingJob {
  id: string;
  productName: string;
  status: JobRecord['status'];
  createdAt: number;
  updatedAt?: number;
  provider: string;
  model?: string;
  billingId?: string;
  text: {
    totalCny: number;
    tokens: number;
    hasUsage: boolean;
    entries: BillingTextEntry[];
  };
  images: {
    totalCny: number;
    count: number;
    entries: BillingImageEntry[];
  };
  totalCny: number;
}

export interface BillingSummary {
  totalCny: number;
  textCny: number;
  imageCny: number;
  /** 其中来自 Coding Plan 折算参考的金额。 */
  estimatedCny: number;
  jobCount: number;
  imageCount: number;
  textTokens: number;
}

export interface BillingRateInfo {
  rate: number;
  date: string;
  fetchedAt: number;
  source: string;
}

export interface BillingResponse {
  jobs: BillingJob[];
  summary: BillingSummary;
  currency: 'CNY';
  exchangeRate: number;
  exchangeRateDate: string;
  exchangeRateUpdatedAt: number;
  exchangeRateSource: string;
  generatedAt: number;
  notes: string[];
}

interface ImageUsageShape {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: {
    text_tokens?: number;
    image_tokens?: number;
    cached_tokens?: number;
  };
  output_tokens_details?: {
    text_tokens?: number;
    image_tokens?: number;
  };
}

function roundCost(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

function roundAfp(value: number): number {
  return Math.round(value * 1e4) / 1e4;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asNumber(value: unknown): number {
  const num = typeof value === 'string' ? Number(value) : value;
  return typeof num === 'number' && Number.isFinite(num) ? num : 0;
}

/** 从 meta.size（如 2048x2048）或 meta.pixels 读输出图像素数。 */
function readPixels(meta: Record<string, unknown>): number {
  const direct = asNumber(meta.pixels);
  if (direct > 0) return direct;
  const size = typeof meta.size === 'string' ? meta.size.trim() : '';
  const match = /^(\d+)x(\d+)$/i.exec(size);
  if (!match) return 0;
  return Number(match[1]) * Number(match[2]);
}

/** 参考图张数：适配器写入 referenceCount，旧记录回退到 inputImages。 */
function readInputImages(meta: Record<string, unknown>): number {
  const count = asNumber(meta.referenceCount) || asNumber(meta.inputImages);
  return Math.max(0, Math.round(count));
}

function joinNotes(...parts: Array<string | undefined>): string | undefined {
  const text = parts.filter((part): part is string => Boolean(part)).join('；');
  return text || undefined;
}

function textEntryCost(entry: TextUsageEntry, rate: number): {
  costCny: number;
  priced: boolean;
  unitPrice: string;
  note?: string;
  plan: BillingPlan;
  afp?: number;
  estimated?: boolean;
} {
  const plan = normalizeBillingPlan(entry.plan);
  const promptTokens = Math.max(0, entry.promptTokens);
  const completionTokens = Math.max(0, entry.completionTokens);

  // 套餐（Agent / Coding Plan）：按 AFP 系数折算，AFP 单价取套餐 0.002 元。
  if (plan === 'agent' || plan === 'coding') {
    const afp = getTextAfpPrice(entry.model);
    if (!afp) return { costCny: 0, priced: false, unitPrice: '未知模型', plan };
    const afpAmount = (promptTokens * afp.input + completionTokens * afp.output) / 10_000;
    return {
      costCny: roundCost(afpAmount * ARK_AFP_CNY),
      priced: true,
      unitPrice: formatTextAfpPrice(afp),
      afp: roundAfp(afpAmount),
      note: joinNotes(
        plan === 'coding'
          ? 'Coding Plan 套餐内额度（订阅已付费），按 AFP 系数折算参考'
          : 'Agent Plan 套餐内 AFP 抵扣',
        afp.note,
      ),
      estimated: plan === 'coding',
      plan,
    };
  }

  const price = getTextPrice(entry.model);
  if (!price) return { costCny: 0, priced: false, unitPrice: '未知模型', plan };
  const convert = price.currency === 'USD' ? rate : 1;
  const offPeak = entry.ratePeriod === 'offpeak' ? price.offPeak : undefined;
  const inputPerM = offPeak?.inputPerM ?? price.inputPerM;
  const outputPerM = offPeak?.outputPerM ?? price.outputPerM;
  const cachedInputPerM = offPeak?.cachedInputPerM ?? price.cachedInputPerM ?? inputPerM;
  const cached = Math.min(promptTokens, Math.max(0, entry.cachedPromptTokens ?? 0));
  const uncached = promptTokens - cached;
  const costCny = (uncached * inputPerM + cached * cachedInputPerM + completionTokens * outputPerM) * convert / 1_000_000;
  return {
    costCny: roundCost(costCny),
    priced: true,
    unitPrice: formatTextPrice(price, rate),
    ...(price.note ? { note: price.note } : {}),
    plan,
  };
}

function tokenImageCost(usage: ImageUsageShape | undefined, price: ImagePrice, rate: number): number {
  if (!usage) return 0;
  const inputDetails = usage.input_tokens_details ?? {};
  const outputDetails = usage.output_tokens_details ?? {};
  const inputText = Math.max(0, inputDetails.text_tokens ?? usage.input_tokens ?? 0);
  const inputImage = Math.max(0, inputDetails.image_tokens ?? 0);
  const cached = Math.min(inputText, Math.max(0, inputDetails.cached_tokens ?? 0));
  const outputImage = Math.max(0, outputDetails.image_tokens ?? usage.output_tokens ?? 0);
  const outputText = Math.max(0, outputDetails.text_tokens ?? 0);
  const inputUncached = Math.max(0, inputText - cached);
  const costUsd =
    (inputUncached * (price.inputPerM ?? 0) +
      cached * (price.cachedInputPerM ?? price.inputPerM ?? 0) +
      inputImage * (price.imageInputPerM ?? price.inputPerM ?? 0) +
      (outputImage + outputText) * (price.outputPerM ?? 0)) /
    1_000_000;
  return roundCost(costUsd * rate);
}

/** 按张计价的输入图费用：Seedream 5.0 pro 首张免费。 */
function unitInputCost(count: number, perImage: number | undefined, firstFree: boolean | undefined): number {
  const billable = firstFree ? Math.max(0, count - 1) : count;
  return billable * (perImage ?? 0);
}

function imageEntryFor(
  item: JobRecordItem,
  record: JobRecord,
  rate: number,
): { key: string; entry: BillingImageEntry } {
  const meta = asRecord(item.meta);
  const provider = record.provider || (typeof meta.provider === 'string' ? meta.provider : 'unknown');
  const rawModel = typeof meta.model === 'string' ? meta.model : record.model ?? 'unknown';
  const plan = normalizeBillingPlan(meta.billingPlan);
  const pixels = readPixels(meta);
  const inputImages = readInputImages(meta);
  const key = `${provider}|${rawModel}|${plan}`;
  const entry: BillingImageEntry = {
    provider,
    model: rawModel,
    plan,
    count: 1,
    missingUsage: 0,
    mode: 'call',
    unitPrice: '未知模型',
    multiplier: 1,
    costCny: 0,
    priced: false,
  };

  // 套餐（Agent / Coding Plan）：Seedream 按 AFP/张抵扣。
  if (plan === 'agent' || plan === 'coding') {
    const afp = getImageAfpPrice(rawModel);
    if (!afp) return { key, entry: { ...entry, model: '未知模型' } };
    const tier = tierForPixels(afp.outputTiers, pixels);
    if (!tier) {
      entry.mode = 'afp';
      entry.unitPrice = formatImageAfpPrice(afp);
      entry.missingPixels = 1;
      return { key, entry };
    }
    const billableInputs = afp.inputFirstFree ? Math.max(0, inputImages - 1) : inputImages;
    const afpAmount = billableInputs * (afp.inputAfp ?? 0) + tier.afp;
    return {
      key,
      entry: {
        ...entry,
        mode: 'afp',
        afp: roundAfp(afpAmount),
        unitPrice: formatImageAfpPrice(afp),
        costCny: roundCost(afpAmount * ARK_AFP_CNY),
        priced: true,
        estimated: plan === 'coding',
        note: joinNotes(
          plan === 'coding'
            ? 'Coding Plan 套餐内额度（订阅已付费），按 AFP 系数折算参考'
            : 'Agent Plan 套餐内 AFP 抵扣',
          afp.note,
        ),
      },
    };
  }

  const price = getImagePrice(rawModel);
  if (!price) return { key, entry: { ...entry, model: '未知模型' } };
  // 人民币官方价不乘渠道倍数；美元价目表才按渠道保守加价。
  const multiplier = price.currency === 'CNY' ? 1 : imageProviderMultiplier(provider);
  entry.multiplier = multiplier;
  entry.mode = price.mode;
  entry.unitPrice = formatImagePrice(price, rate);
  entry.note = price.note;
  entry.priced = true;

  if (price.mode === 'unit') {
    const tier = tierForPixels(price.cnyOutputTiers, pixels);
    if (!tier) {
      entry.priced = false;
      entry.missingPixels = 1;
      return { key, entry };
    }
    const cost =
      unitInputCost(inputImages, price.cnyInputPerImage, price.cnyInputFirstFree) + tier.cny;
    entry.costCny = roundCost(cost);
    return { key, entry };
  }

  if (price.mode === 'call') {
    entry.costCny = roundCost((price.usdPerCall ?? 0) * multiplier * rate);
    return { key, entry };
  }

  const usage = asRecord(meta.usage) as ImageUsageShape;
  if (!meta.usage || !Object.keys(usage).length) {
    entry.missingUsage = 1;
    entry.priced = false;
    return { key, entry };
  }
  entry.costCny = roundCost(tokenImageCost(usage, price, rate) * multiplier);
  return { key, entry };
}

export function buildJobBill(
  record: JobRecord,
  textUsage: TextUsageEntry[],
  rate = DEFAULT_USD_TO_CNY,
): BillingJob {
  const textEntries = new Map<string, BillingTextEntry>();
  let textCny = 0;
  let textTokens = 0;
  let textHasUsage = false;

  for (const usage of textUsage) {
    const plan = normalizeBillingPlan(usage.plan);
    const key = `${usage.provider}|${usage.model}|${plan}`;
    const priced = textEntryCost(usage, rate);
    const current = textEntries.get(key) ?? {
      provider: usage.provider,
      model: priced.priced ? usage.model : '未知模型',
      plan,
      promptTokens: 0,
      completionTokens: 0,
      costCny: 0,
      priced: priced.priced,
      unitPrice: priced.unitPrice,
      ...(priced.estimated ? { estimated: true } : {}),
      ...(priced.note ? { note: priced.note } : {}),
    };
    current.promptTokens += Math.max(0, usage.promptTokens);
    current.completionTokens += Math.max(0, usage.completionTokens);
    current.costCny = roundCost(current.costCny + priced.costCny);
    current.priced = current.priced && priced.priced;
    if (priced.afp !== undefined) current.afp = roundAfp((current.afp ?? 0) + priced.afp);
    textEntries.set(key, current);
    textCny = roundCost(textCny + priced.costCny);
    textTokens += Math.max(0, usage.promptTokens) + Math.max(0, usage.completionTokens);
    if (usage.promptTokens > 0 || usage.completionTokens > 0) textHasUsage = true;
  }

  const imageEntries = new Map<string, BillingImageEntry>();
  let imageCny = 0;
  let imageCount = 0;
  for (const item of record.items) {
    const result = imageEntryFor(item, record, rate);
    imageCount += 1;
    const current = imageEntries.get(result.key);
    if (!current) {
      imageEntries.set(result.key, result.entry);
    } else {
      current.count += 1;
      current.missingUsage += result.entry.missingUsage;
      current.missingPixels = (current.missingPixels ?? 0) + (result.entry.missingPixels ?? 0);
      current.costCny = roundCost(current.costCny + result.entry.costCny);
      current.priced = current.priced && result.entry.priced;
      if (result.entry.afp !== undefined) current.afp = roundAfp((current.afp ?? 0) + result.entry.afp);
    }
    imageCny = roundCost(imageCny + result.entry.costCny);
  }

  return {
    id: record.id,
    productName: record.productName,
    status: record.status,
    createdAt: record.createdAt,
    ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
    provider: record.provider,
    ...(record.model ? { model: record.model } : {}),
    ...(record.billingId ? { billingId: record.billingId } : {}),
    text: {
      totalCny: textCny,
      tokens: textTokens,
      hasUsage: textHasUsage,
      entries: [...textEntries.values()],
    },
    images: {
      totalCny: imageCny,
      count: imageCount,
      entries: [...imageEntries.values()],
    },
    totalCny: roundCost(textCny + imageCny),
  };
}

function estimatedTotal(job: BillingJob): number {
  return roundCost(
    job.text.entries.filter((entry) => entry.estimated).reduce((sum, entry) => sum + entry.costCny, 0)
    + job.images.entries.filter((entry) => entry.estimated).reduce((sum, entry) => sum + entry.costCny, 0),
  );
}

export function buildBillingResponse(
  records: JobRecord[],
  textUsageByRecord: TextUsageEntry[][],
  rateInfo: BillingRateInfo = {
    rate: DEFAULT_USD_TO_CNY,
    date: '',
    fetchedAt: Date.now(),
    source: 'default',
  },
): BillingResponse {
  const rate = rateInfo.rate > 0 ? rateInfo.rate : DEFAULT_USD_TO_CNY;
  const jobs = records.map((record, index) => buildJobBill(record, textUsageByRecord[index] ?? [], rate));
  const summary = jobs.reduce<BillingSummary>(
    (acc, job) => ({
      totalCny: roundCost(acc.totalCny + job.totalCny),
      textCny: roundCost(acc.textCny + job.text.totalCny),
      imageCny: roundCost(acc.imageCny + job.images.totalCny),
      estimatedCny: roundCost(acc.estimatedCny + estimatedTotal(job)),
      jobCount: acc.jobCount + 1,
      imageCount: acc.imageCount + job.images.count,
      textTokens: acc.textTokens + job.text.tokens,
    }),
    { totalCny: 0, textCny: 0, imageCny: 0, estimatedCny: 0, jobCount: 0, imageCount: 0, textTokens: 0 },
  );

  return {
    jobs,
    summary,
    currency: 'CNY',
    exchangeRate: rate,
    exchangeRateDate: rateInfo.date,
    exchangeRateUpdatedAt: rateInfo.fetchedAt,
    exchangeRateSource: rateInfo.source,
    generatedAt: Date.now(),
    notes: [
      '火山方舟标准 API 按官方「在线推理（常规）」token 单价与 Seedream 按张单价（按输出像素分档）计费；美元价目按当日汇率折算成人民币。',
      'Agent Plan 套餐内按 AFP 抵扣：文本 AFP =（输入 token × 输入系数 + 输出 token × 输出系数）/ 10,000；图片按张数 × AFP 系数。AFP 单价按套餐 0.002 元折算（Small~Max 四档一致）。',
      'Coding Plan 为订阅套餐，套餐内调用不产生后付费；表中金额按同一套 AFP 系数折算，仅供参考，实际以订阅额度为准。',
      '第三方中转站已知价目按原价计费，未知渠道按同一价目 ×2 保守计费；请以渠道账单为准。',
      'SenseNova 6.8 / 6.7 Flash Lite 公测期间不收费，按 0 元统计。',
      '未收录的模型不计费，显示「未知模型」；缺少输出尺寸或 token 用量的图片记录标为未计价。',
      '图片费用按当前任务提交的生图数量统计；重新生成以最新一次生图记录为准。',
    ],
  };
}
