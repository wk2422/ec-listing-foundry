import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { CompileResult } from '../src/lib/compile/types.js';
import { planJobResume, type JobRecord } from '../src/lib/job/store.js';

const compiled = { prompts: [] } as unknown as CompileResult;

function record(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 'job-1',
    productName: '陶瓷滤杯',
    provider: 'openai',
    status: 'running',
    createdAt: 1,
    compiled,
    items: [],
    ...overrides,
  };
}

test('正在运行且无参考图的任务可以续跑', () => {
  assert.deepEqual(planJobResume(record()), { resume: true });
});

test('使用过参考图的任务重启后标记为无法续跑，并给出原因', () => {
  const decision = planJobResume(record({ referenceCount: 3 }));
  assert.equal(decision.resume, false);
  assert.match(decision.reason ?? '', /输入图/);
  assert.match(decision.reason ?? '', /重新上传/);
});

test('已完成、失败、输入缺失或无编译产物的任务不续跑', () => {
  for (const status of ['succeeded', 'partial', 'failed', 'blocked'] as const) {
    assert.deepEqual(planJobResume(record({ status })), { resume: false });
  }
  assert.deepEqual(planJobResume(record({ compiled: undefined })), { resume: false });
});
