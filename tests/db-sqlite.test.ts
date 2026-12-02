import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { closeDatabase, getDb, openDatabase } from '../src/lib/db/driver.js';
import { decodeList } from '../src/lib/db/json.js';
import { migrate } from '../src/lib/db/migrate.js';
import {
  persistGenerationJob,
  persistProduct,
  persistSellingPoints,
  persistSuite,
  updateMarketingCopy,
  updatePromptDocs,
} from '../src/lib/db/persist.js';
import { loadCatalog } from '../src/lib/data/catalog.js';
import { configureRuntime } from '../src/lib/runtime/paths.js';
import { createPrompts, createStrategy } from '../src/lib/workflow/plan.js';
import {
  contentsFor,
  fakeLlmProvider,
  homeBrief,
  homeContext,
  homeSelling,
  strategyFor,
} from './helpers.js';

const dirs: string[] = [];

function setup(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'lf-sqlite-'));
  dirs.push(dir);
  configureRuntime({ dataRoot: dir, assetsRoot: path.resolve('data') });
  openDatabase(path.join(dir, 'db', 'listingfoundry.db'));
  migrate(getDb(), path.resolve('data', 'db', 'migrations'), path.join(dir, 'backups'));
  return dir;
}

afterEach(() => {
  closeDatabase();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function count(table: string): number {
  const row = getDb().prepare(`SELECT count(*) AS n FROM ${table}`).get();
  return Number(row?.n ?? 0);
}

async function buildSuite(productId: string) {
  const { catalog, template, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  const strategyResult = await createStrategy(
    catalog,
    { brief, templateId: template.meta.id, selectedSellingPoints: selling },
    { llmProvider: fakeLlmProvider({ strategy }) },
  );
  const promptResult = await createPrompts(
    catalog,
    {
      brief,
      templateId: template.meta.id,
      strategy: strategyResult.strategy,
      plan: strategyResult.plan,
      selectedSellingPoints: selling,
      contents: contentsFor(plan),
      selectedUnitKeys: undefined,
    },
    { llmProvider: fakeLlmProvider({ strategy, contents: contentsFor(plan) }) },
  );
  const suite = await persistSuite({
    catalog,
    productId,
    request: {
      name: brief.name,
      categoryKey: brief.categoryKey,
      platformKey: brief.platformKey,
      templateId: template.meta.id,
    },
    plan: promptResult.plan,
    strategy: promptResult.strategy,
    compiled: promptResult.compiled,
    brief,
    selectedSellingPoints: selling,
    contents: promptResult.contents,
    gate: promptResult.gate,
    issues: promptResult.issues,
    provider: { id: 'proxy', model: 'test-model' },
  });
  return { suite, promptResult, brief, selling };
}

test('persistProduct / persistSellingPoints 往返，evidenceIds 存 JSON 文本', async () => {
  setup();
  const productId = await persistProduct({
    name: '测试商品',
    categoryKey: 'home',
    platformKey: 'taobao',
    priceText: '¥99',
    rawInput: { description: '描述', stylePreference: '自然' },
  });
  await persistSellingPoints(productId, [
    { text: '卖点一', dimension: 'material_texture', evidenceIds: ['img_1', 'img_2'], selected: true, sort: 0 },
    { text: '卖点二', dimension: 'design', evidenceIds: [] },
  ]);

  const product = getDb().prepare('SELECT * FROM products WHERE id = ?').get(productId);
  assert.equal(product?.name, '测试商品');
  assert.equal(product?.status, 'READY');
  assert.equal(JSON.parse(String(product?.rawInput)).stylePreference, '自然');

  const points = getDb()
    .prepare('SELECT * FROM selling_points WHERE productId = ? ORDER BY sort')
    .all(productId);
  assert.equal(points.length, 2);
  assert.deepEqual(decodeList(points[0]?.evidenceIds), ['img_1', 'img_2']);
  assert.equal(Number(points[0]?.selected), 1);
  assert.deepEqual(decodeList(points[1]?.evidenceIds), []);
});

test('persistSuite 保存套图、计划、提示词、文案与营销包', async () => {
  setup();
  const productId = await persistProduct({ name: '测试商品', categoryKey: 'home', platformKey: 'taobao' });
  const { suite, promptResult } = await buildSuite(productId);

  assert.ok(suite.suiteId);
  assert.equal(count('suites'), 1);
  assert.equal(count('plans'), 2);
  assert.equal(count('prompt_docs'), promptResult.compiled.prompts.length);
  assert.equal(count('marketing_copies'), 1);
  assert.equal(count('copy_docs'), promptResult.compiled.copies.length);
  assert.ok(suite.promptDocIdByUnitKey.size > 0);

  const firstPrompt = promptResult.compiled.prompts[0]!;
  const doc = getDb()
    .prepare('SELECT * FROM prompt_docs WHERE suiteId = ? AND unitKey = ?')
    .get(suite.suiteId, firstPrompt.unitKey);
  assert.equal(doc?.prompt, firstPrompt.prompt);
  assert.equal(doc?.promptHash, firstPrompt.promptHash);
  assert.equal(JSON.parse(String(doc?.paramsJson)).source, firstPrompt.source);

  // 品类包 / 平台规则按 key+version upsert，不产生重复行
  assert.equal(count('category_packs'), 1);
  assert.equal(count('platform_rules'), 1);
});

test('updateMarketingCopy 与 updatePromptDocs 回写已有记录', async () => {
  setup();
  const productId = await persistProduct({ name: '测试商品', categoryKey: 'home', platformKey: 'taobao' });
  const { suite, promptResult } = await buildSuite(productId);

  await updateMarketingCopy(suite.suiteId, {
    title: '新的标题',
    shortDescription: '新的短描述',
    bullets: ['卖点 A'],
    detailIntro: '',
    keywords: ['关键词'],
    promo: '',
    tone: '自然',
    compliance: { flags: [], rewritten: false } as never,
  });
  const marketing = getDb().prepare('SELECT * FROM marketing_copies WHERE suiteId = ?').get(suite.suiteId);
  assert.equal(marketing?.title, '新的标题');
  assert.deepEqual(JSON.parse(String(marketing?.bulletsJson)), ['卖点 A']);

  const target = promptResult.compiled.prompts[0]!;
  await updatePromptDocs(suite.suiteId, [
    { unitKey: target.unitKey, ratio: target.ratio, prompt: '手改后的提示词', negativePrompt: '负向' },
  ]);
  const doc = getDb()
    .prepare('SELECT prompt, promptHash FROM prompt_docs WHERE suiteId = ? AND unitKey = ?')
    .get(suite.suiteId, target.unitKey);
  assert.equal(doc?.prompt, '手改后的提示词');
  assert.notEqual(doc?.promptHash, target.promptHash);
});

test('persistGenerationJob 保存任务、成图与资产，并关联 PromptDoc', async () => {
  setup();
  const productId = await persistProduct({ name: '测试商品', categoryKey: 'home', platformKey: 'taobao' });
  const { suite, promptResult } = await buildSuite(productId);
  const prompts = promptResult.compiled.prompts.slice(0, 2);

  await persistGenerationJob({
    suiteId: suite.suiteId,
    jobId: 'job-1',
    provider: 'proxy',
    model: 'gpt-image-1',
    status: 'PARTIAL',
    total: 2,
    done: 1,
    failed: 1,
    items: [
      { unitKey: prompts[0]!.unitKey, role: prompts[0]!.role, status: 'SUCCEEDED', image: '/uploads/a.png' },
      { unitKey: prompts[1]!.unitKey, role: prompts[1]!.role, status: 'FAILED', error: '超时' },
    ],
  });

  assert.equal(count('generation_jobs'), 1);
  assert.equal(count('generation_items'), 2);
  assert.equal(count('assets'), 1);
  const job = getDb().prepare('SELECT * FROM generation_jobs WHERE id = ?').get('job-1');
  assert.equal(job?.status, 'PARTIAL');
  const items = getDb().prepare('SELECT * FROM generation_items WHERE jobId = ? ORDER BY unitKey').all('job-1');
  assert.equal(items.length, 2);
  assert.ok(items.every((item) => Number(item.attempts) === 0));
  assert.ok(items.some((item) => item.assetId && item.promptDocId && item.promptHash));
  assert.ok(items.some((item) => item.errorMessage === '超时'));
});

test('删除套图级联清理提示词，保留历史商品', async () => {
  setup();
  const productId = await persistProduct({ name: '测试商品', categoryKey: 'home', platformKey: 'taobao' });
  const { suite } = await buildSuite(productId);
  getDb().prepare('DELETE FROM suites WHERE id = ?').run(suite.suiteId);
  assert.equal(count('prompt_docs'), 0);
  assert.equal(count('plans'), 0);
  assert.equal(count('products'), 1);
});

test('persistSuite 中途失败整体回滚，不留半套数据', async () => {
  setup();
  const productId = await persistProduct({ name: '测试商品', categoryKey: 'home', platformKey: 'taobao' });
  const { catalog, template, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  await assert.rejects(
    persistSuite({
        catalog: { ...catalog, categoryPacks: new Map() },
        productId,
        request: { name: 'x', categoryKey: 'home', platformKey: 'taobao', templateId: template.meta.id },
        plan: plan,
        strategy,
        compiled: {
          globalVisual: {} as never,
          prompts: [],
          copies: [],
          marketing: {} as never,
        } as never,
        brief,
        selectedSellingPoints: selling,
        contents: [],
        gate: { ok: true, hard: [], soft: [] } as never,
        issues: [],
      }),
    /未知品类包/,
  );
  assert.equal(count('suites'), 0);
  assert.equal(count('plans'), 0);
});

test('坏 JSON 容错：decodeList 返回空数组而不抛错', () => {
  assert.deepEqual(decodeList('not-json'), []);
  assert.deepEqual(decodeList('{"a":1}'), []);
  assert.deepEqual(decodeList('["a",1,"b"]'), ['a', 'b']);
  assert.deepEqual(decodeList(null), []);
});

test('加载器与数据目录解耦：catalog 从 assetsRoot 读取', async () => {
  setup();
  const catalog = await loadCatalog();
  assert.equal(catalog.categoryPacks.size, 11);
  assert.ok(catalog.root.endsWith(path.join('ecom-suite', 'data')) || catalog.root.endsWith(`${path.sep}data`));
});
