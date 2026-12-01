import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildJobBill } from '../src/lib/billing/bill.js';
import { getImagePrice, getTextPrice, imageProviderMultiplier, normalizeUsdCnyRate } from '../src/lib/billing/pricing.js';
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
  assert.equal(getImagePrice('gpt-image-2')?.usdPerCall, 0.038);
  assert.equal(getImagePrice('gemini-3-pro-image-preview')?.usdPerCall, 0.18);
  assert.equal(imageProviderMultiplier('task'), 1);
  assert.equal(imageProviderMultiplier('proxy'), 2);
  assert.equal(imageProviderMultiplier('mock'), 0);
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
