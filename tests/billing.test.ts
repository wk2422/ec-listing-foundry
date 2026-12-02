import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildBillingResponse, buildJobBill } from '../src/lib/billing/bill.js';
import {
  ARK_AFP_CNY,
  getImageAfpPrice,
  getImagePrice,
  getTextAfpPrice,
  getTextPrice,
  imageProviderMultiplier,
  normalizeUsdCnyRate,
  tierForPixels,
} from '../src/lib/billing/pricing.js';
import type { JobRecord } from '../src/lib/job/store.js';

const baseRecord: JobRecord = {
  id: 'billing-test',
  productName: '账单测试',
  provider: 'task',
  model: 'gpt-image-2',
  billingId: 'bill_test',
  status: 'succeeded',
  createdAt: 1,
  items: [
    {
      unitKey: 'main.white',
      kind: 'main',
      role: 'packshot',
      name: '白底图',
      image: '/uploads/test.png',
      meta: { provider: 'task', model: 'gpt-image-2', usage: { input_tokens: 1000, output_tokens: 515 } },
    },
  ],
};

test('文本与图片定价表按模型匹配', () => {
  assert.equal(getTextPrice('sensenova-6.8-flash-lite')?.inputPerM, 0);
  assert.equal(getTextPrice('deepseek-flash')?.inputPerM, 2);
  assert.equal(getTextPrice('deepseek-flash')?.cachedInputPerM, 0.04);
  assert.equal(getTextPrice('deepseek-flash')?.offPeak?.outputPerM, 4);
  assert.equal(getImagePrice('sensenova-u1.5-lite')?.usdPerCall, 0);
  assert.equal(getImagePrice('sensenova-u1.6-lite')?.usdPerCall, 0);
  assert.equal(getImagePrice('gpt-image-2')?.usdPerCall, 0.038);
  assert.equal(getImagePrice('gemini-3-pro-image-preview')?.usdPerCall, 0.18);
  assert.equal(imageProviderMultiplier('task'), 1);
  assert.equal(imageProviderMultiplier('proxy'), 2);
  assert.equal(imageProviderMultiplier('openai'), 2);
});

test('任务账单汇总文本与按次图片费用', () => {
  const bill = buildJobBill(baseRecord, [
    {
      provider: 'deepseek',
      model: 'deepseek-chat',
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
      totalTokens: 2_000_000,
      at: 1,
    },
  ]);
  assert.equal(bill.text.totalCny, 5);
  assert.equal(bill.images.totalCny, 0.25346);
  assert.equal(bill.totalCny, 5.25346);
});

test('DeepSeek 按缓存命中 token 与高峰/空闲时段计价', () => {
  const usage = {
    provider: 'deepseek',
    model: 'deepseek-flash',
    promptTokens: 1_000_000,
    cachedPromptTokens: 500_000,
    completionTokens: 1_000_000,
    totalTokens: 2_000_000,
    at: 1,
  };
  const peak = buildJobBill(baseRecord, [{ ...usage, ratePeriod: 'peak' }]);
  // 50 万未命中 × ¥2 + 50 万命中 × ¥0.04 + 100 万输出 × ¥8
  assert.equal(peak.text.totalCny, 9.02);
  const offPeak = buildJobBill(baseRecord, [{ ...usage, ratePeriod: 'offpeak' }]);
  assert.equal(offPeak.text.totalCny, 4.51);
});

test('SenseNova 生图公测期按 ¥0 计价并标注来源', () => {
  const record: JobRecord = {
    ...baseRecord,
    provider: 'sensenova',
    model: 'sensenova-u1.5-lite',
    items: [
      {
        ...baseRecord.items[0]!,
        meta: {
          provider: 'sensenova',
          model: 'sensenova-u1.5-lite',
          size: '1024x1024',
          usage: { input_tokens: 1403, output_tokens: 4096, total_tokens: 5499, images_count: 1 },
        },
      },
    ],
  };
  const bill = buildJobBill(record, []);
  assert.equal(bill.images.entries[0]?.priced, true);
  assert.equal(bill.images.totalCny, 0);
  assert.match(bill.images.entries[0]?.note ?? '', /公测免费/);
});

test('非 65535.space 渠道按价目表保守价 ×2', () => {
  const bill = buildJobBill({ ...baseRecord, provider: 'proxy' }, []);
  assert.equal(bill.images.totalCny, 0.50692);
});

test('账单使用传入的当日汇率', () => {
  const bill = buildJobBill(baseRecord, [], 7.2);
  assert.equal(bill.images.totalCny, 0.2736);
});

test('汇率保留两位小数，第三位不足 4 时第二位 +0.01', () => {
  assert.equal(normalizeUsdCnyRate(6.6638), 6.67);
  assert.equal(normalizeUsdCnyRate(6.664), 6.66);
  assert.equal(normalizeUsdCnyRate(6.665), 6.67);
  assert.equal(normalizeUsdCnyRate(6.66), 6.66);
});

test('按量图片模型使用 usage 计算费用', () => {
  const record: JobRecord = {
    ...baseRecord,
    model: 'gpt-image-2-native',
    items: [
      {
        ...baseRecord.items[0]!,
        meta: {
          provider: 'task',
          model: 'gpt-image-2-native',
          usage: {
            input_tokens: 1_000_000,
            input_tokens_details: { text_tokens: 1_000_000, image_tokens: 0 },
            output_tokens: 1_000_000,
            output_tokens_details: { image_tokens: 1_000_000 },
          },
        },
      },
    ],
  };
  const bill = buildJobBill(record, []);
  assert.equal(bill.images.totalCny, 700.35);
});

test('未收录图片模型显示未知模型且不计费', () => {
  const record: JobRecord = {
    ...baseRecord,
    model: 'unknown-image-model',
    items: [
      {
        ...baseRecord.items[0]!,
        meta: { provider: 'task', model: 'unknown-image-model' },
      },
    ],
  };
  const bill = buildJobBill(record, []);
  assert.equal(bill.images.entries[0]?.model, '未知模型');
  assert.equal(bill.images.entries[0]?.priced, false);
  assert.equal(bill.images.entries[0]?.costCny, 0);
});

test('火山方舟标准 API 文本按官方人民币 token 单价计费', () => {
  assert.equal(getTextPrice('doubao-seed-2.1-pro')?.inputPerM, 6);
  assert.equal(getTextPrice('doubao-seed-2.1-pro')?.currency, 'CNY');
  const bill = buildJobBill(baseRecord, [
    {
      provider: 'ark',
      model: 'doubao-seed-2.1-pro',
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
      totalTokens: 2_000_000,
      at: 1,
    },
  ]);
  assert.equal(bill.text.totalCny, 36);
});

test('Seedream 标准价按输出像素分档，人民币价不乘渠道倍数', () => {
  const record: JobRecord = {
    ...baseRecord,
    provider: 'ark',
    model: 'doubao-seedream-5-5-261028',
    items: [
      {
        ...baseRecord.items[0]!,
        meta: {
          provider: 'ark',
          model: 'doubao-seedream-5-5-261028',
          size: '1024x1024',
          pixels: 1024 * 1024,
        },
      },
    ],
  };
  const bill = buildJobBill(record, []);
  const entry = bill.images.entries[0]!;
  assert.equal(entry.multiplier, 1);
  assert.equal(entry.costCny, 0.13);
  assert.equal(bill.images.totalCny, 0.13);
});

test('Agent Plan 图片按 AFP 系数折算：首张输入免费 + 像素档位', () => {
  const record: JobRecord = {
    ...baseRecord,
    provider: 'ark',
    model: 'doubao-seedream-5-0-pro',
    items: [
      {
        ...baseRecord.items[0]!,
        meta: {
          provider: 'ark',
          model: 'doubao-seedream-5-0-pro',
          size: '2048x2048',
          pixels: 2048 * 2048,
          referenceCount: 2,
          billingPlan: 'agent',
        },
      },
    ],
  };
  const bill = buildJobBill(record, []);
  const entry = bill.images.entries[0]!;
  // 输入 2 张：首张免费 → 10 AFP；输出 4.19M 像素 > 2.61M → 300 AFP
  assert.equal(entry.afp, 310);
  assert.equal(entry.plan, 'agent');
  assert.equal(entry.mode, 'afp');
  assert.equal(entry.costCny, Number((310 * ARK_AFP_CNY).toFixed(8)));
});

test('Agent Plan 文本按 AFP 系数计算并折算成人民币', () => {
  const bill = buildJobBill(baseRecord, [
    {
      provider: 'ark',
      model: 'doubao-seed-2.1-pro',
      plan: 'agent',
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
      totalTokens: 2_000_000,
      at: 1,
    },
  ]);
  const entry = bill.text.entries[0]!;
  assert.equal(entry.afp, 500);
  assert.equal(entry.costCny, 1);
  assert.equal(entry.estimated, undefined);
});

test('Coding Plan 金额标为参考，并计入 summary.estimatedCny', () => {
  const response = buildBillingResponse([baseRecord], [[
    {
      provider: 'ark',
      model: 'ark-code-latest',
      plan: 'coding',
      promptTokens: 1_000_000,
      completionTokens: 0,
      totalTokens: 1_000_000,
      at: 1,
    },
  ]]);
  const entry = response.jobs[0]!.text.entries[0]!;
  // Auto 模式系数 0.5：(1M × 0.5) / 10000 = 50 AFP
  assert.equal(entry.afp, 50);
  assert.equal(entry.estimated, true);
  assert.equal(entry.costCny, 0.1);
  assert.equal(response.summary.estimatedCny, 0.1);
});

test('缺少输出尺寸时按像素分档的图片记录标为未计价', () => {
  const record: JobRecord = {
    ...baseRecord,
    provider: 'ark',
    model: 'doubao-seedream-5-5-261028',
    items: [
      {
        ...baseRecord.items[0]!,
        meta: { provider: 'ark', model: 'doubao-seedream-5-5-261028' },
      },
    ],
  };
  const bill = buildJobBill(record, []);
  assert.equal(bill.images.entries[0]?.priced, false);
  assert.equal(bill.images.entries[0]?.missingPixels, 1);
  assert.equal(bill.images.totalCny, 0);
});

test('未收录的方舟模型在套餐下按未知模型处理', () => {
  assert.equal(getTextAfpPrice('unknown-ark-text'), null);
  assert.equal(getImageAfpPrice('unknown-ark-image'), null);
  assert.equal(tierForPixels([{ maxPixels: 100, afp: 1 }], 0), null);
  assert.equal(getImagePrice('doubao-seedream-5-5-261028')?.mode, 'unit');
});
