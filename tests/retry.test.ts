import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isRateLimitError, withRateLimitRetry } from '../src/lib/llm/retry.js';

test('限流错误重试三次，第三次成功即返回', async () => {
  let calls = 0;
  const result = await withRateLimitRetry(
    async () => {
      calls += 1;
      if (calls < 3) throw new Error('sensenova 调用失败（429）：inference exceeds tpm/rpm limit');
      return 'ok';
    },
    '生成卖点候选',
    { delays: [0, 0] },
  );

  assert.equal(result, 'ok');
  assert.equal(calls, 3);
});

test('连续三次限流后报错，并告知已重试次数和原因', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      withRateLimitRetry(
        async () => {
          calls += 1;
          throw new Error('sensenova 调用失败（429）：inference exceeds tpm/rpm limit');
        },
        '生成卖点候选',
        { delays: [0, 0] },
      ),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes('已重试 3 次') &&
      error.message.includes('RPM/TPM') &&
      error.message.includes('429'),
  );
  assert.equal(calls, 3);
});

test('非限流错误不重试，直接抛出原错误', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      withRateLimitRetry(
        async () => {
          calls += 1;
          throw new Error('API Key 无效');
        },
        '生成卖点候选',
        { delays: [0, 0] },
      ),
    /API Key 无效/,
  );
  assert.equal(calls, 1);
  assert.equal(isRateLimitError(new Error('rpm limit')), true);
  assert.equal(isRateLimitError(new Error('network error')), false);
});
