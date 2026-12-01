import type { JobRecord, JobRecordItem } from '../job/store.js';
import {
  DEFAULT_USD_TO_CNY,
  formatImagePrice,
  formatTextPrice,
  getImagePrice,
  getTextPrice,
  imageProviderMultiplier,
  type ImagePrice,
} from './pricing.js';
import type { TextUsageEntry } from './usage.js';

export interface BillingTextEntry {
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  costCny: number;
  priced: boolean;
  unitPrice: string;
  note?: string;
}

export interface BillingImageEntry {
  provider: string;
  model: string;
  count: number;
  missingUsage: number;
  mode: ImagePrice['mode'];
  unitPrice: string;
  multiplier: number;
  costCny: number;
  priced: boolean;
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

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function textEntryCost(entry: TextUsageEntry, rate: number): {
  costCny: number;
  priced: boolean;
  unitPrice: string;
  note?: string;
} {
  const price = getTextPrice(entry.model);
  if (!price) {
    return { costCny: 0, priced: false, unitPrice: '未知模型' };
  }
  const convert = price.currency === 'USD' ? rate : 1;
  const costCny =
    ((Math.max(0, entry.promptTokens) * price.inputPerM) +
      (Math.max(0, entry.completionTokens) * price.outputPerM)) *
    convert /
    1_000_000;
  return {
    costCny: roundCost(costCny),
    priced: true,
    unitPrice: formatTextPrice(price, rate),
    ...(price.note ? { note: price.note } : {}),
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

function imageEntryFor(
  item: JobRecordItem,
  record: JobRecord,
  rate: number,
): { key: string; entry: BillingImageEntry } {
  const meta = asRecord(item.meta);
  const provider = record.provider || (typeof meta.provider === 'string' ? meta.provider : 'unknown');
  const rawModel = typeof meta.model === 'string' ? meta.model : record.model ?? 'unknown';
  const price = getImagePrice(rawModel);
  const multiplier = imageProviderMultiplier(provider);
  const key = `${provider}|${rawModel}`;
  const entry: BillingImageEntry = {
    provider,
    model: price ? rawModel : '未知模型',
    count: 1,
    missingUsage: 0,
    mode: price?.mode ?? 'call',
    unitPrice: price ? formatImagePrice(price, rate) : '未知模型',
    multiplier,
    costCny: 0,
    priced: Boolean(price),
  };
  if (!price) return { key, entry };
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
    const key = `${usage.provider}|${usage.model}`;
    const priced = textEntryCost(usage, rate);
    const current = textEntries.get(key) ?? {
      provider: usage.provider,
      model: priced.priced ? usage.model : '未知模型',
      promptTokens: 0,
      completionTokens: 0,
      costCny: 0,
      priced: priced.priced,
      unitPrice: priced.unitPrice,
      ...(priced.note ? { note: priced.note } : {}),
    };
    current.promptTokens += Math.max(0, usage.promptTokens);
    current.completionTokens += Math.max(0, usage.completionTokens);
    current.costCny = roundCost(current.costCny + priced.costCny);
    current.priced = current.priced && priced.priced;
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
      current.costCny = roundCost(current.costCny + result.entry.costCny);
      current.priced = current.priced && result.entry.priced;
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
      jobCount: acc.jobCount + 1,
      imageCount: acc.imageCount + job.images.count,
      textTokens: acc.textTokens + job.text.tokens,
    }),
    { totalCny: 0, textCny: 0, imageCny: 0, jobCount: 0, imageCount: 0, textTokens: 0 },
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
      '文本模型按官方公开计费标准统计；SenseNova 6.8 Flash Lite 处在公测期间不收费，费用按照 0 元统计。',
      '第三方中转站已知价格表的按照原价计费；未知渠道暂且按照保守价格计费。',
      '使用第三方中转站渠道请以渠道计费为准。',
      '未收录的模型费用不计入账单，显示“未知模型”。',
      '图片费用按当前任务提交的生图数量统计；重新生成会以最新一次生图记录为准。',
    ],
  };
}
