import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { ImageGenerateRequest, ImageProvider } from '../src/lib/ai/types.js';
import type { CompileResult } from '../src/lib/compile/types.js';
import { runGenerateJob } from '../src/lib/job/queue.js';
import { listJobRecords, loadJobRecord, newJobId, saveJobRecord } from '../src/lib/job/store.js';

const provider: ImageProvider = {
  id: 'openai',
  async generate() {
    return { image: Buffer.from('fake-png'), mime: 'image/png', meta: {} };
  },
};

function compiled(promptCount: number): CompileResult {
  return {
    prompts: Array.from({ length: promptCount }, (_, index) => ({
      unitKey: `main_${index + 1}`,
      kind: 'main' as const,
      role: 'packshot',
      name: `白底图 ${index + 1}`,
      ratio: '1:1',
      promptHash: `h${index}`,
      prompt: '测试提示词',
      negativePrompt: '文字',
      textMode: 'overlay' as const,
    })),
    globalVisual: {},
    copies: [],
    marketing: {},
  } as unknown as CompileResult;
}

test('runGenerateJob 生成后通过 saveImage 回调落盘为 URL', async () => {
  const saved: string[] = [];
  const result = await runGenerateJob({
    id: 'j1',
    productName: '测试商品',
    provider,
    compiled: compiled(2),
    concurrency: 1,
    saveImage: async (dataUrl) => {
      saved.push(dataUrl);
      return `https://example.com/${saved.length}.png`;
    },
  });

  assert.equal(result.status, 'succeeded');
  assert.equal(result.done, 2);
  assert.equal(result.items[0]!.image, 'https://example.com/1.png');
  assert.equal(result.items[1]!.image, 'https://example.com/2.png');
  assert.equal(saved.length, 2);
  assert.ok(saved[0]!.startsWith('data:image/png;base64,'));
});

test('runGenerateJob 把高清开关透传给每张图的生图提供方', async () => {
  const requests: ImageGenerateRequest[] = [];
  const capture: ImageProvider = {
    id: 'openai',
    async generate(request) {
      requests.push(request);
      return { image: Buffer.from('fake-png'), mime: 'image/png', meta: {} };
    },
  };

  await runGenerateJob({
    id: 'j-hd',
    productName: '高清测试',
    provider: capture,
    compiled: compiled(1),
    concurrency: 1,
    hdImages: true,
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.hdImages, true);
});

test('saveImage 回调抛错时回退保留 data URL', async () => {
  const result = await runGenerateJob({
    id: 'j2',
    productName: '测试商品',
    provider,
    compiled: compiled(1),
    concurrency: 1,
    saveImage: async () => {
      throw new Error('磁盘不可写');
    },
  });

  assert.equal(result.items[0]!.status, 'succeeded');
  assert.ok(result.items[0]!.image!.startsWith('data:image/png;base64,'));
});

test('单张失败后自动重试一次，第二次成功则任务成功', async () => {
  let calls = 0;
  const flaky: ImageProvider = {
    id: 'openai',
    async generate() {
      calls += 1;
      if (calls === 1) throw new Error('临时失败');
      return { image: Buffer.from('ok'), mime: 'image/png', meta: { retry: true } };
    },
  };

  const result = await runGenerateJob({
    id: 'j-retry',
    productName: '重试测试',
    provider: flaky,
    compiled: compiled(1),
    concurrency: 1,
    retryCount: 1,
  });

  assert.equal(calls, 2);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.items[0]!.status, 'succeeded');
  assert.deepEqual(result.items[0]!.meta, { retry: true });
});

test('单张重试后仍失败时标记失败，不影响其他图位', async () => {
  let calls = 0;
  const failing: ImageProvider = {
    id: 'openai',
    async generate() {
      calls += 1;
      throw new Error('持续失败');
    },
  };

  const result = await runGenerateJob({
    id: 'j-fail',
    productName: '失败测试',
    provider: failing,
    compiled: compiled(2),
    concurrency: 2,
    retryCount: 1,
  });

  assert.equal(result.status, 'failed');
  assert.equal(result.failed, 2);
  assert.equal(calls, 4);
  assert.equal(result.items.every((item) => item.status === 'failed'), true);
});

test('runGenerateJob 支持整套 15 张并发生成，全部成功', async () => {
  const result = await runGenerateJob({
    id: 'j15',
    productName: '整套测试商品',
    provider,
    compiled: compiled(15),
    concurrency: 4,
  });

  assert.equal(result.status, 'succeeded');
  assert.equal(result.total, 15);
  assert.equal(result.done, 15);
  assert.equal(result.failed, 0);
  assert.equal(result.items.length, 15);
  assert.equal(result.items.every((item) => item.status === 'succeeded'), true);
});

test('saveJobRecord 落盘并可 list/load，含路径穿越防护', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ecom-jobs-'));
  try {
    await saveJobRecord(
      { id: 'j1', productName: '陶瓷杯', provider: 'sensenova', status: 'succeeded', createdAt: 1000, items: [{ unitKey: 'm1', kind: 'main', role: 'packshot', name: '白底图', image: '/uploads/1.png' }] },
      dir,
    );
    await saveJobRecord(
      { id: 'j2', productName: '杯子2', provider: 'openai', status: 'failed', createdAt: 2000, items: [] },
      dir,
    );

    const list = await listJobRecords(dir);
    assert.equal(list.length, 2);
    assert.equal(list[0]!.id, 'j2');
    assert.equal(list[1]!.id, 'j1');

    const record = await loadJobRecord(dir, 'j1');
    assert.equal(record?.productName, '陶瓷杯');
    assert.equal(record?.items[0]!.image, '/uploads/1.png');

    assert.equal(await loadJobRecord(dir, 'missing'), undefined);
    assert.equal(await loadJobRecord(dir, '../evil'), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('任务编号为 8 位大写字母数字', () => {
  const ids = new Set(Array.from({ length: 20 }, () => newJobId()));
  assert.equal(ids.size, 20);
  for (const id of ids) assert.match(id, /^[A-Z0-9]{8}$/);
});

test('runGenerateJob 支持 completed 跳过已完成图位（中断续跑）', async () => {
  let generateCount = 0;
  const countingProvider: ImageProvider = {
    id: 'openai',
    async generate() {
      generateCount += 1;
      return { image: Buffer.from('fake'), mime: 'image/png', meta: {} };
    },
  };

  const result = await runGenerateJob({
    id: 'j3',
    productName: '测试商品',
    provider: countingProvider,
    compiled: compiled(3),
    concurrency: 1,
    completed: { main_1: 'https://example.com/done.png' },
  });

  assert.equal(result.status, 'succeeded');
  assert.equal(result.done, 3);
  assert.equal(generateCount, 2);
  assert.equal(result.items[0]!.status, 'succeeded');
  assert.equal(result.items[0]!.image, 'https://example.com/done.png');
  assert.equal(result.items[1]!.status, 'succeeded');
});
