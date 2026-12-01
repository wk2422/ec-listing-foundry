import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { CompileResult } from '../src/lib/compile/types.js';
import { selectGenerationScope } from '../src/lib/job/scope.js';

function compiled(kind: 'main' | 'detail', count: number): CompileResult {
  return {
    prompts: Array.from({ length: count }, (_, index) => ({
      unitKey: `${kind}_${index + 1}`,
      kind,
      role: 'packshot',
      name: `图 ${index + 1}`,
      ratio: '1:1',
      prompt: '测试',
      negativePrompt: '文字',
      textMode: 'overlay' as const,
      promptHash: `h${index}`,
    })),
    globalVisual: {},
    copies: [],
    marketing: {},
  } as unknown as CompileResult;
}

test('开发期按主图/详情各取前 N 张，其余标记为跳过', () => {
  const result = selectGenerationScope(compiled('main', 5), {});
  assert.equal(result.prompts.length, 3);
  assert.equal(result.skipped.length, 2);
});

test('主图与详情分别计数，互不影响', () => {
  const all = compiled('main', 5);
  all.prompts.push(...compiled('detail', 6).prompts);
  const result = selectGenerationScope(all, { ECOM_DEV_MAX_MAIN: '2', ECOM_DEV_MAX_DETAIL: '3' });
  assert.deepEqual(
    result.prompts.map((prompt) => prompt.unitKey),
    ['main_1', 'main_2', 'detail_1', 'detail_2', 'detail_3'],
  );
  assert.equal(result.skipped.length, 6);
});

test('按勾选图位生成，开发环境仍受数量上限约束', () => {
  const all = compiled('main', 5);
  all.prompts.push(...compiled('detail', 3).prompts);
  const dev = selectGenerationScope(all, {}, {}, ['main_4', 'main_5', 'detail_2']);
  assert.deepEqual(
    dev.prompts.map((prompt) => prompt.unitKey),
    ['main_4', 'main_5', 'detail_2'],
  );
  assert.equal(dev.skipped.length, 5);

  const production = selectGenerationScope(
    all,
    { NODE_ENV: 'production' },
    {},
    ['main_2'],
  );
  assert.deepEqual(production.prompts.map((prompt) => prompt.unitKey), ['main_2']);
  assert.equal(production.skipped.length, 7);
});

test('请求级数量覆盖环境变量，生产环境仍不限制', () => {
  const all = compiled('main', 5);
  all.prompts.push(...compiled('detail', 4).prompts);
  const result = selectGenerationScope(all, { ECOM_DEV_MAX_MAIN: '5', ECOM_DEV_MAX_DETAIL: '5' }, { maxMain: 2, maxDetail: 1 });
  assert.deepEqual(
    result.prompts.map((prompt) => prompt.unitKey),
    ['main_1', 'main_2', 'detail_1'],
  );
  assert.equal(result.skipped.length, 6);

  const production = selectGenerationScope(all, { NODE_ENV: 'production' }, { maxMain: 1, maxDetail: 1 });
  assert.equal(production.prompts.length, 9);
});

test('生产环境不限制生成范围', () => {
  const all = compiled('main', 5);
  const result = selectGenerationScope(all, { NODE_ENV: 'production' });
  assert.equal(result.enabled, false);
  assert.equal(result.prompts.length, 5);
  assert.equal(result.skipped.length, 0);
});
