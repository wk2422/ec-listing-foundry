import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { createMockImageProvider } from '../src/lib/ai/mock.js';

const ROOT = process.cwd();

async function read(relative: string): Promise<string> {
  return readFile(path.join(ROOT, relative), 'utf8');
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function relative(file: string): string {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

test('业务层不得按 provider.id 判断供应商', async () => {
  const files = [
    'server/index.ts',
    'server/app.ts',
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
    'server/app.ts',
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

test('运行时路径收口：业务层不得把 process.cwd() 固化成路径', async () => {
  const files = [
    ...walk(path.join(ROOT, 'src', 'lib')).filter((file) => {
      const name = relative(file);
      return !name.startsWith('src/lib/runtime/') && !name.startsWith('src/lib/db/');
    }),
    ...walk(path.join(ROOT, 'server')).filter((file) => relative(file) !== 'server/index.ts'),
  ];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    assert.equal(/process\.cwd\(/.test(source), false, `${relative(file)} 应改用 runtime/paths`);
  }
});

test('SQLite 只允许出现在 src/lib/db/ 内', async () => {
  const files = [
    ...walk(path.join(ROOT, 'src', 'lib')),
    ...walk(path.join(ROOT, 'server')),
    ...walk(path.join(ROOT, 'electron')),
  ];
  for (const file of files) {
    const name = relative(file);
    const source = readFileSync(file, 'utf8');
    if (name.startsWith('src/lib/db/')) continue;
    assert.equal(/from ['"]node:sqlite['"]/.test(source), false, `${name} 不应直接使用 node:sqlite`);
  }
});

test('运行时不得依赖 @prisma/client（仅开发期建模）', async () => {
  const files = [...walk(path.join(ROOT, 'src', 'lib')), ...walk(path.join(ROOT, 'server'))];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    assert.equal(/from ['"]@prisma\/client['"]/.test(source), false, `${relative(file)} 不应 import @prisma/client`);
  }
});

test('业务层不得读取 PROXY_* 等网络代理环境变量', async () => {
  const files = [
    'server/app.ts',
    'web/app.js',
    'src/lib/compile/compile.ts',
    'src/lib/workflow/plan.ts',
    'src/lib/job/queue.ts',
    'src/lib/job/scope.ts',
  ];
  for (const file of files) {
    const source = await read(file);
    assert.equal(/process\.env\.(?:PROXY_|TASK_)/.test(source), false, `${file} 不应直接读取代理/任务环境变量`);
  }
});

test('Mock 延迟通过能力字段提供', () => {
  assert.equal(createMockImageProvider().simulatedDelayMs, 120);
});
