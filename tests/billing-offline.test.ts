import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { getUsdCnyRate } from '../src/lib/billing/rate.js';
import { configureRuntime, resetRuntimePaths } from '../src/lib/runtime/paths.js';

const dirs: string[] = [];
const originalFetch = globalThis.fetch;

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'lf-rate-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.USD_CNY_RATE;
  resetRuntimePaths();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('无缓存时首屏立即返回默认汇率，不等待远程请求', async () => {
  configureRuntime({ dataRoot: tempDir() });
  let resolved = false;
  globalThis.fetch = (() =>
    new Promise((resolve) => {
      setTimeout(() => {
        resolved = true;
        resolve({
          ok: true,
          json: async () => ({
            result: 'success',
            rates: { CNY: 7.1234 },
            time_last_update_utc: '2026-12-01 00:00:00 UTC',
          }),
        });
      }, 150);
    })) as unknown as typeof fetch;

  const started = Date.now();
  const snapshot = await getUsdCnyRate();
  const elapsed = Date.now() - started;
  assert.equal(snapshot.source, 'default');
  assert.ok(snapshot.rate > 0);
  assert.ok(elapsed < 500, `首屏不应等待远程汇率（实际 ${elapsed}ms）`);
  assert.equal(resolved, false);

  // 后台刷新完成后，下一次读取使用远程汇率
  await new Promise((resolve) => setTimeout(resolve, 300));
  const refreshed = await getUsdCnyRate();
  assert.equal(refreshed.source, 'open.er-api.com');
  assert.equal(refreshed.rate, 7.13);
});

test('USD_CNY_RATE 手动锁定优先于远程', async () => {
  configureRuntime({ dataRoot: tempDir() });
  process.env.USD_CNY_RATE = '6.66';
  globalThis.fetch = (() => {
    throw new Error('不应发起远程请求');
  }) as unknown as typeof fetch;
  const snapshot = await getUsdCnyRate();
  assert.equal(snapshot.source, 'env');
  assert.equal(snapshot.rate, 6.66);
});
