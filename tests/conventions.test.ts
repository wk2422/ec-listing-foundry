import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { createMockImageProvider } from '../src/lib/ai/mock.js';

const ROOT = process.cwd();

async function read(relative: string): Promise<string> {
  return readFile(path.join(ROOT, relative), 'utf8');
}

test('业务层不得按 provider.id 判断供应商', async () => {
  const files = [
    'server/index.ts',
    'web/app.js',
    'src/lib/compile/compile.ts',
    'src/lib/workflow/plan.ts',
    'src/lib/job/queue.ts',
    'src/lib/job/scope.ts',
    'src/lib/llm/copy.ts',
    'src/lib/llm/describe.ts',
    'src/lib/llm/marketing.ts',
    'src/lib/llm/selling.ts',
    'src/lib/llm/strategy.ts',
  ];
  const forbidden = /provider\.id\s*(?:===|!==)/;
  for (const file of files) {
    const source = await read(file);
    assert.equal(forbidden.test(source), false, `${file} 不应包含按 provider.id 的供应商分支`);
  }
});

test('业务层不得直接读取厂商环境变量', async () => {
  const files = [
    'server/index.ts',
    'web/app.js',
    'src/lib/compile/compile.ts',
    'src/lib/workflow/plan.ts',
    'src/lib/job/queue.ts',
    'src/lib/job/scope.ts',
  ];
  const forbidden = /process\.env\.(?:ARK_|OPENAI_|SENSENOVA_|PROXY_|TASK_|IMAGE_|LLM_)/;
  for (const file of files) {
    const source = await read(file);
    assert.equal(forbidden.test(source), false, `${file} 不应直接读取厂商或模型专用环境变量`);
  }
});

test('Mock 延迟通过能力字段提供', () => {
  assert.equal(createMockImageProvider().simulatedDelayMs, 120);
});
