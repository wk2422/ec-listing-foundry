import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MIN_FREE_BYTES,
  checkFreeSpace,
  estimateGenerationBytes,
  formatBytes,
} from '../src/lib/storage/space.js';

test('生成空间估算：至少 512MB，图位越多要求越高', () => {
  assert.equal(estimateGenerationBytes(0), MIN_FREE_BYTES);
  assert.equal(estimateGenerationBytes(1), MIN_FREE_BYTES);
  assert.ok(estimateGenerationBytes(200) > MIN_FREE_BYTES);
  assert.ok(estimateGenerationBytes(200) > estimateGenerationBytes(100));
  assert.equal(estimateGenerationBytes(200, true), estimateGenerationBytes(400, false));
});

test('checkFreeSpace：空间足够放行，不足给出明确提示', async () => {
  const small = await checkFreeSpace('/data', 512 * 1024 * 1024, async () => ({
    bavail: 100,
    bsize: 1024 * 1024,
  }));
  assert.equal(small.ok, false);
  assert.equal(small.freeBytes, 100 * 1024 * 1024);
  assert.match(small.message, /空间不足/);
  assert.match(small.message, /100 MB/);

  const enough = await checkFreeSpace('/data', 512 * 1024 * 1024, async () => ({
    bavail: 2,
    bsize: 1024 * 1024 * 1024,
  }));
  assert.equal(enough.ok, true);
  assert.equal(enough.freeBytes, 2 * 1024 * 1024 * 1024);
});

test('checkFreeSpace：statfs 不可用时跳过预检，不阻塞主流程', async () => {
  const result = await checkFreeSpace('/data', MIN_FREE_BYTES, async () => {
    throw new Error('ENOSYS');
  });
  assert.equal(result.ok, true);
  assert.match(result.message, /跳过预检/);
});

test('formatBytes 可读输出', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512 * 1024 * 1024), '512 MB');
  assert.equal(formatBytes(1.5 * 1024 * 1024 * 1024), '1.5 GB');
});
