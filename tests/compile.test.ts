import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compile } from '../src/lib/compile/compile.js';
import { createRuleDraft } from '../src/lib/workflow/plan.js';
import { ExportRequestSchema } from '../src/lib/workflow/schemas.js';
import { homeBrief, homeContext, homeSelling, fakeLlmProvider } from './helpers.js';

async function buildResult(priceMode: 'none' | 'provided', selected = homeSelling()) {
  const { catalog, template } = await homeContext();
  return createRuleDraft(catalog, {
    brief: homeBrief({
      priceMode,
      priceText: priceMode === 'provided' ? '¥129' : '',
    }),
    templateId: template.meta.id,
    selectedSellingPoints: selected,
  });
}

test('规则草稿为每个主图位与详情屏生成提示词与文案层', async () => {
  const result = await buildResult('none');
  const expected = result.plan.main.screenCount + result.plan.detail.screenCount;
  assert.equal(result.compiled.prompts.length, expected);
  assert.equal(result.compiled.copies.length, expected);
  assert.equal(result.contents.length, expected);

  const packshot = result.compiled.copies.find((copy) => copy.role === 'packshot');
  assert.ok(packshot);
  assert.equal(packshot!.headline, '');
  assert.equal(packshot!.subhead, '');
  assert.deepEqual(packshot!.bullets, []);

  for (const prompt of result.compiled.prompts) {
    assert.equal(prompt.source, 'rule');
    assert.ok(prompt.prompt.includes('无任何文字') || prompt.prompt.includes('不生成任何文字'));
    assert.ok(prompt.negativePrompt.includes('文字'));
    assert.match(prompt.promptHash, /^[a-f0-9]{64}$/);
  }
});

test('规则草稿可以只生成参与提示词生成的图位', async () => {
  const { catalog, template, plan } = await homeContext();
  const keys = [plan.main.order[0]!.key];
  const result = await createRuleDraft(catalog, {
    brief: homeBrief(),
    templateId: template.meta.id,
    selectedSellingPoints: homeSelling(),
    unitKeys: keys,
  });
  assert.equal(result.compiled.prompts.length, 1);
  assert.equal(result.compiled.prompts[0]!.unitKey, keys[0]);
  assert.equal(result.compiled.copies.length, 1);
  assert.equal(result.contents.length, 1);
});

test('平台要求白底时，白底图提示词强制追加纯白背景', async () => {
  const result = await buildResult('none');
  const packshot = result.compiled.prompts.find((prompt) => prompt.role === 'packshot');
  const scene = result.compiled.prompts.find((prompt) => prompt.role === 'scene');
  assert.ok(packshot);
  assert.ok(scene);
  assert.match(packshot!.prompt, /\[背景\] 纯白背景，无任何道具、文字、logo、水印。/);
  assert.doesNotMatch(scene!.prompt, /\[背景\] 纯白背景/);
});

test('价格只在明确提供时进入允许的文案位', async () => {
  const without = await buildResult('none');
  for (const copy of without.compiled.copies) {
    assert.equal(copy.price, undefined);
  }

  const withPrice = await buildResult('provided');
  const priced = withPrice.compiled.copies.filter((copy) => copy.price !== undefined);
  assert.ok(priced.length > 0);
  assert.ok(priced.every((copy) => copy.price === '¥129'));
});

test('默认只出底图，提示词不写入画面文字', async () => {
  const result = await buildResult('provided');
  assert.ok(result.compiled.prompts.length > 0);
  for (const prompt of result.compiled.prompts) {
    assert.equal(prompt.textMode, 'overlay');
    assert.doesNotMatch(prompt.prompt, /\[画面文字\]/);
    assert.ok(prompt.prompt.includes('无任何文字') || prompt.prompt.includes('不生成任何文字'));
  }
});

test('文案参与生图时，提示词写入中文文案与价格，白底图仍保持无字', async () => {
  const { catalog, template } = await homeContext();
  const result = await createRuleDraft(catalog, {
    brief: homeBrief({ priceMode: 'provided', priceText: '¥129' }),
    templateId: template.meta.id,
    selectedSellingPoints: homeSelling(),
    textMode: 'baked',
  });
  assert.ok(result.compiled.prompts.length > 0);
  assert.ok(result.compiled.prompts.every((prompt) => prompt.textMode === 'baked'));

  const withText = result.compiled.prompts.filter((prompt) => prompt.role !== 'packshot');
  assert.ok(withText.length > 0);
  for (const prompt of withText) {
    assert.match(prompt.prompt, /\[画面文字\]/);
    assert.doesNotMatch(prompt.prompt, /无任何文字/);
    assert.ok(!prompt.negativePrompt.split(', ').includes('文字'));
  }
  assert.ok(withText.some((prompt) => prompt.prompt.includes('价格：¥129')));

  const packshot = result.compiled.prompts.find((prompt) => prompt.role === 'packshot');
  assert.ok(packshot);
  assert.doesNotMatch(packshot!.prompt, /\[画面文字\]/);
  assert.match(packshot!.prompt, /无任何文字/);
});

test('导出请求可携带营销文案', () => {
  const parsed = ExportRequestSchema.safeParse({
    productName: '测试商品',
    files: [{ unitKey: 'm1', name: '白底图', kind: 'main', image: 'data:image/png;base64,AAA' }],
    marketing: {
      title: '测试标题',
      shortDescription: '短描述',
      bullets: ['卖点一'],
      detailIntro: '详情引导',
      keywords: ['关键词'],
      tone: '自然',
    },
  });
  assert.equal(parsed.success, true);
});

test('营销文案包满足平台字数与数量约束', async () => {
  const result = await buildResult('provided');
  const marketing = result.compiled.marketing;
  assert.ok(Array.from(marketing.title).length <= 30);
  assert.ok(marketing.bullets.length <= 5);
  assert.ok(marketing.keywords.length > 0);
  assert.equal(marketing.promo, '¥129');
  assert.ok(marketing.tone.length > 0);
});

test('LLM 文案层写入编译结果，失败时回退确定性文案', async () => {
  const { pack, platform } = await homeContext();
  const base = await buildResult('none');
  const brief = homeBrief({ priceMode: 'none', priceText: '' });
  const selling = homeSelling().map((point) => point.text);

  const creative = await compile(
    {
      plan: base.plan,
      pack,
      platform,
      request: brief,
      selling,
      strategy: base.strategy,
      contents: base.contents,
    },
    { llmProvider: fakeLlmProvider() },
  );
  assert.ok(creative.copies.length > 0);
  assert.ok(creative.marketing.title.length > 0);

  const fallback = await compile(
    {
      plan: base.plan,
      pack,
      platform,
      request: brief,
      selling,
      strategy: base.strategy,
      contents: base.contents,
    },
    { llmProvider: fakeLlmProvider({ fail: true }) },
  );
  assert.ok(fallback.copies.length > 0);
  assert.ok(fallback.marketing.title.length > 0);
});


