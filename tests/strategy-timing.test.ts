import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import {
  DEFAULT_STRATEGY_ESTIMATE_SEC,
  getStrategyEstimate,
  recordStrategyTiming,
  strategyEstimateMargin,
} from '../src/lib/metrics/strategy-timing.js';
import { configureRuntime, resetRuntimePaths } from '../src/lib/runtime/paths.js';

const dirs: string[] = [];

function freshRuntime(): void {
  const dir = mkdtempSync(path.join(tmpdir(), 'lf-timing-'));
  dirs.push(dir);
  configureRuntime({ dataRoot: dir });
}

afterEach(() => {
  resetRuntimePaths();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('余量随样本量递减，稳定在 15%~30% 之间', () => {
  assert.equal(strategyEstimateMargin(0), 0.3);
  assert.equal(strategyEstimateMargin(1), 0.3);
  assert.equal(strategyEstimateMargin(3), 0.25);
  assert.equal(strategyEstimateMargin(6), 0.2);
  assert.equal(strategyEstimateMargin(20), 0.15);
});

test('同平台同模型：平均值 + 25% 余量作为倒计时秒数', async () => {
  freshRuntime();
  await recordStrategyTiming({ platformKey: 'taobao', provider: 'ark', model: 'doubao-a', durationMs: 10_000 });
  await recordStrategyTiming({ platformKey: 'taobao', provider: 'ark', model: 'doubao-a', durationMs: 20_000 });
  const estimate = await getStrategyEstimate({ platformKey: 'taobao', provider: 'ark', model: 'doubao-a' });
  assert.equal(estimate.source, 'platform-model');
  assert.equal(estimate.samples, 2);
  assert.equal(estimate.averageMs, 15_000);
  assert.equal(estimate.margin, 0.25);
  assert.equal(estimate.seconds, 19);
});

test('该模型还没有样本时回退到同平台平均值', async () => {
  freshRuntime();
  await recordStrategyTiming({ platformKey: 'jd', provider: 'ark', model: 'doubao-a', durationMs: 20_000 });
  const estimate = await getStrategyEstimate({ platformKey: 'jd', provider: 'ark', model: 'doubao-b' });
  assert.equal(estimate.source, 'platform');
  assert.equal(estimate.seconds, 26);
});

test('平台也没有样本时回退到同模型跨平台平均值', async () => {
  freshRuntime();
  await recordStrategyTiming({ platformKey: 'taobao', provider: 'ark', model: 'doubao-a', durationMs: 20_000 });
  const estimate = await getStrategyEstimate({ platformKey: 'pdd', provider: 'ark', model: 'doubao-a' });
  assert.equal(estimate.source, 'model');
  assert.equal(estimate.seconds, 26);
});

test('完全没有样本时使用 90 秒冷启动兜底', async () => {
  freshRuntime();
  const estimate = await getStrategyEstimate({ platformKey: 'taobao', provider: 'ark', model: 'doubao-a' });
  assert.equal(estimate.source, 'default');
  assert.equal(estimate.samples, 0);
  assert.equal(estimate.seconds, DEFAULT_STRATEGY_ESTIMATE_SEC);
});

test('失败或异常耗时不会污染平均值', async () => {
  freshRuntime();
  // 过短（多为缓存命中）与过长（多为挂机）的样本都丢弃
  await recordStrategyTiming({ platformKey: 'taobao', provider: 'ark', model: 'doubao-a', durationMs: 200 });
  await recordStrategyTiming({ platformKey: 'taobao', provider: 'ark', model: 'doubao-a', durationMs: 60 * 60_000 });
  const estimate = await getStrategyEstimate({ platformKey: 'taobao', provider: 'ark', model: 'doubao-a' });
  assert.equal(estimate.source, 'default');
  assert.equal(estimate.samples, 0);
});
