import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ChatRequest, LlmProvider } from '../src/lib/llm/types.js';
import { checkReadiness } from '../src/lib/workflow/gate.js';
import {
  createMarketing,
  createPrompts,
  createRuleDraft,
  createStrategy,
  PlanRequestError,
  streamPrompts,
} from '../src/lib/workflow/plan.js';
import {
  contentsFor,
  fakeLlmProvider,
  homeBrief,
  homeContext,
  homeSelling,
  strategyFor,
} from './helpers.js';

test('checkReadiness 只看基本输入与卖点，不再有事实门槛', async () => {
  const { template } = await homeContext();
  const ready = checkReadiness({
    name: '商品',
    categoryKey: 'home',
    platformKey: 'taobao',
    templateId: template.meta.id,
    imageCount: 1,
    priceMode: 'none',
    priceText: '',
    selectedSellingPoints: [{ text: '哑光釉手感温润', evidenceIds: ['img_1'] }],
  });
  assert.equal(ready.ok, true);
  assert.equal(ready.hard.length, 0);
  assert.ok(ready.soft.some((issue) => issue.code === 'NO_PRICE'));
  assert.ok(ready.soft.some((issue) => issue.code === 'FEW_IMAGES'));

  const blocked = checkReadiness({
    name: '',
    categoryKey: '',
    platformKey: '',
    templateId: '',
    imageCount: 0,
    priceMode: 'provided',
    priceText: '',
    selectedSellingPoints: [],
  });
  assert.equal(blocked.ok, false);
  for (const code of ['NAME_REQUIRED', 'CATEGORY_REQUIRED', 'IMAGE_REQUIRED', 'SELLING_REQUIRED', 'PRICE_EMPTY']) {
    assert.ok(blocked.hard.some((issue) => issue.code === code), code);
  }
});

test('createStrategy 用 AI 生成整套视觉策略，图位与计划一一对应', async () => {
  const { catalog, template, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);

  const result = await createStrategy(
    catalog,
    { brief, templateId: template.meta.id, selectedSellingPoints: selling },
    { llmProvider: fakeLlmProvider({ strategy }) },
  );

  assert.equal(result.gate.ok, true);
  assert.equal(result.strategy.source, 'ai');
  assert.equal(result.strategy.units.length, plan.main.screenCount + plan.detail.screenCount);
  assert.deepEqual(
    result.strategy.units.map((unit) => unit.unitKey).sort(),
    [...plan.main.order, ...plan.detail.order].map((unit) => unit.key).sort(),
  );
});

test('并行策略生成先发 init/global，再分批发 units', async () => {
  const { catalog, template, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  const provider: LlmProvider = {
    id: 'sensenova',
    async chat(request: ChatRequest) {
      const content = String(request.messages[0]?.content ?? '');
      if (content.includes('请只输出全局视觉策略')) {
        return { text: '', json: strategy };
      }
      const keys = [...content.matchAll(/^\d+\.\s+([^\s（]+)（/gm)].map((match) => match[1]!);
      return { text: '', json: { units: strategy.units.filter((unit) => keys.includes(unit.unitKey)) } };
    },
  };
  const events: Array<{ type: string }> = [];

  const result = await createStrategy(
    catalog,
    { brief, templateId: template.meta.id, selectedSellingPoints: selling },
    { llmProvider: provider, parallel: true, onEvent: (event) => events.push(event) },
  );

  assert.equal(events[0]?.type, 'init');
  assert.ok(events.some((event) => event.type === 'global'));
  assert.ok(events.some((event) => event.type === 'units'));
  assert.equal(result.strategy.units.length, plan.main.screenCount + plan.detail.screenCount);
});

test('策略模型返回空响应时给出明确错误而不是全字段 Required', async () => {
  const { catalog, template } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  let calls = 0;
  const provider: LlmProvider = {
    id: 'sensenova',
    async chat() {
      calls += 1;
      return { text: '' };
    },
  };

  await assert.rejects(
    () =>
      createStrategy(
        catalog,
        { brief, templateId: template.meta.id, selectedSellingPoints: selling },
        { llmProvider: provider, retryDelaysMs: [0, 0] },
      ),
    (error: unknown) => {
      assert.ok(error instanceof PlanRequestError);
      assert.equal(error.code, 'STRATEGY_FAILED');
      assert.match(error.message, /已自动重试 3 轮/);
      assert.match(error.message, /有效 JSON/);
      return true;
    },
  );
  assert.ok(calls >= 3);
});

test('createPrompts 只编译参与提示词生成的图位，单张重写保留其它图位', async () => {
  const { catalog, template, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  const targets = plan.main.order.slice(0, 2).map((unit) => unit.key);
  const contents = contentsFor(plan).filter((content) => targets.includes(content.unitKey));

  const result = await createPrompts(
    catalog,
    { brief, templateId: template.meta.id, selectedSellingPoints: selling, strategy, unitKeys: targets },
    { llmProvider: fakeLlmProvider({ contents }) },
  );
  assert.deepEqual(
    result.compiled.prompts.map((prompt) => prompt.unitKey).sort(),
    [...targets].sort(),
  );
  assert.equal(result.contents.length, targets.length);
  assert.equal(result.compiled.copies.length, targets.length);

  const rewritten = await createPrompts(
    catalog,
    {
      brief,
      templateId: template.meta.id,
      selectedSellingPoints: selling,
      strategy,
      unitKeys: [targets[0]!],
      existingContents: contents,
    },
    { llmProvider: fakeLlmProvider({ contents: contents.filter((content) => content.unitKey === targets[0]) }) },
  );
  assert.deepEqual(
    rewritten.compiled.prompts.map((prompt) => prompt.unitKey).sort(),
    [...targets].sort(),
  );
  assert.equal(rewritten.contents.length, targets.length);
});

test('streamPrompts 按图位分块回传 partial，最终结果完整', async () => {
  const { catalog, template, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  const allContents = contentsFor(plan);
  const provider: LlmProvider = {
    id: 'sensenova',
    async chat(request: ChatRequest) {
      const content = String(request.messages[0]?.content ?? '');
      const keys = [...content.matchAll(/^- ([^\s（]+)（/gm)].map((match) => match[1]!);
      return { text: '', json: { units: allContents.filter((item) => keys.includes(item.unitKey)) } };
    },
  };
  const events: Array<{ type: string }> = [];

  const result = await streamPrompts(
    catalog,
    { brief, templateId: template.meta.id, selectedSellingPoints: selling, strategy },
    { llmProvider: provider },
    (event) => events.push(event),
  );

  assert.equal(events[0]?.type, 'init');
  assert.ok(events.filter((event) => event.type === 'partial').length > 1);
  assert.equal(result.contents.length, plan.main.screenCount + plan.detail.screenCount);
  assert.equal(result.compiled.prompts.length, result.contents.length);
});

test('策略格式失败时带错误重试一次，第二次成功即返回', async () => {
  const { catalog, template, plan } = await homeContext();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  let calls = 0;
  const messages: string[] = [];

  const provider: LlmProvider = {
    id: 'proxy',
    model: 'test-model',
    async chat(request: ChatRequest) {
      calls += 1;
      messages.push(String(request.messages.at(-1)?.content ?? ''));
      return { text: '', json: calls === 1 ? {} : strategy };
    },
  };

  const result = await createStrategy(
    catalog,
    { brief: homeBrief(), templateId: template.meta.id, selectedSellingPoints: selling },
    { llmProvider: provider },
  );

  assert.equal(calls, 2);
  assert.match(messages[1]!, /上次输出未通过校验/);
  assert.equal(result.strategy.units.length, plan.main.screenCount + plan.detail.screenCount);
});

test('背景色允许独立于色板，不因未重复列出而阻断策略', async () => {
  const { catalog, template, plan } = await homeContext();
  const selling = homeSelling();
  const strategy = {
    ...strategyFor(plan, selling),
    background: { hex: '#FFFFFF', description: '纯白墙面，干净无杂物' },
  };

  const result = await createStrategy(
    catalog,
    { brief: homeBrief(), templateId: template.meta.id, selectedSellingPoints: selling },
    { llmProvider: fakeLlmProvider({ strategy }) },
  );

  assert.equal(result.strategy.background.hex, '#FFFFFF');
  assert.equal(
    result.strategy.palette.some((item) => item.hex.toUpperCase() === '#FFFFFF'),
    false,
  );
});

test('模型多写氛围/避免项时自动截断，不因数量超限整轮失败', async () => {
  const { catalog, template, plan } = await homeContext();
  const selling = homeSelling();
  const strategy = {
    ...strategyFor(plan, selling),
    mood: ['温暖', '自然', '克制', '安静', '柔和', '干净', '留白', '松弛'],
    avoid: ['超长避免项'.repeat(20), ...Array.from({ length: 19 }, (_, index) => `避免项${index + 2}`)],
  };

  const result = await createStrategy(
    catalog,
    { brief: homeBrief(), templateId: template.meta.id, selectedSellingPoints: selling },
    { llmProvider: fakeLlmProvider({ strategy }) },
  );

  assert.equal(result.strategy.mood.length, 6);
  assert.equal(result.strategy.avoid.length, 16);
  assert.equal(result.strategy.avoid[0]!.length, 30);
  assert.equal(result.strategy.avoid[15], '避免项16');
});

test('avoid 里的“认证/检测/文字”是负向约束，不算编造或违规', async () => {
  const { catalog, template, plan } = await homeContext();
  const selling = homeSelling();
  const strategy = {
    ...strategyFor(plan, selling),
    avoid: ['冷白光', '认证', '检测报告', '文字'],
  };

  const result = await createStrategy(
    catalog,
    { brief: homeBrief(), templateId: template.meta.id, selectedSellingPoints: selling },
    { llmProvider: fakeLlmProvider({ strategy }) },
  );

  assert.deepEqual(result.strategy.avoid, ['冷白光', '认证', '检测报告', '文字']);
});

test('单图额外避免项超过 8 条时自动截断', async () => {
  const { catalog, template, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  const contents = contentsFor(plan);
  contents[0]!.extraAvoid = Array.from({ length: 12 }, (_, index) => `额外避免${index + 1}`);

  const result = await createPrompts(
    catalog,
    { brief, templateId: template.meta.id, selectedSellingPoints: selling, strategy },
    { llmProvider: fakeLlmProvider({ strategy, contents }) },
  );

  assert.equal(result.contents[0]!.extraAvoid.length, 8);
  assert.equal(result.contents[0]!.extraAvoid[7], '额外避免8');
});

test('extraAvoid 里的“文字/水印”只进负向词，不阻断画面内容', async () => {
  const { catalog, template, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  const contents = contentsFor(plan);
  contents[0]!.extraAvoid = ['文字', '水印', 'logo'];

  const result = await createPrompts(
    catalog,
    { brief, templateId: template.meta.id, selectedSellingPoints: selling, strategy },
    { llmProvider: fakeLlmProvider({ strategy, contents }) },
  );

  assert.ok(result.compiled.prompts[0]!.negativePrompt.includes('文字'));
  assert.ok(result.compiled.prompts[0]!.negativePrompt.includes('水印'));
  assert.ok(result.compiled.prompts[0]!.prompt.includes('无任何文字'));
});

test('createPrompts 按确认策略生成画面内容并编译固定格式提示词', async () => {
  const { catalog, template, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  const contents = contentsFor(plan);

  const result = await createPrompts(
    catalog,
    { brief, templateId: template.meta.id, selectedSellingPoints: selling, strategy },
    { llmProvider: fakeLlmProvider({ strategy, contents }) },
  );

  const expected = plan.main.screenCount + plan.detail.screenCount;
  assert.equal(result.compiled.prompts.length, expected);
  assert.equal(result.contents.length, expected);
  for (const prompt of result.compiled.prompts) {
    assert.equal(prompt.source, 'ai');
    assert.ok(
      prompt.kind === 'main' ? prompt.prompt.includes('[画质]') : prompt.prompt.includes('[光影质感]'),
    );
    assert.ok(prompt.prompt.includes('无任何文字') || prompt.prompt.includes('不生成任何文字'));
    assert.ok(prompt.negativePrompt.includes('文字'));
  }
});

test('AI 失败时明确抛错，不静默回退固定候选', async () => {
  const { catalog, template, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);

  await assert.rejects(
    () =>
      createPrompts(
        catalog,
        { brief, templateId: template.meta.id, selectedSellingPoints: selling, strategy },
        { llmProvider: fakeLlmProvider({ fail: true }) },
      ),
    (error: unknown) => error instanceof PlanRequestError && error.code === 'PROMPT_FAILED',
  );
});

test('规则草稿不调用 AI，仍能生成完整提示词并明确标记来源', async () => {
  const { catalog, template } = await homeContext();
  const result = await createRuleDraft(catalog, {
    brief: homeBrief(),
    templateId: template.meta.id,
    selectedSellingPoints: homeSelling(),
  });

  assert.equal(result.strategy.source, 'rule');
  assert.ok(result.compiled.prompts.length > 0);
  assert.ok(result.compiled.prompts.every((prompt) => prompt.source === 'rule'));
  assert.ok(
    result.compiled.prompts.every(
      (prompt) => prompt.prompt.includes('无任何文字') || prompt.prompt.includes('不生成任何文字'),
    ),
  );
});

test('createStrategy 拒绝未知品类', async () => {
  const { catalog, template } = await homeContext();
  await assert.rejects(
    () =>
      createStrategy(
        catalog,
        {
          brief: homeBrief({ categoryKey: 'unknown' }),
          templateId: template.meta.id,
          selectedSellingPoints: homeSelling(),
        },
        { llmProvider: fakeLlmProvider() },
      ),
    PlanRequestError,
  );
});

test('createMarketing 只重写文案包，优先使用策略卖点并做合规改写', async () => {
  const { catalog } = await homeContext();
  let userPrompt = '';
  const provider: LlmProvider = {
    id: 'proxy',
    async chat(request) {
      const first = request.messages[0]?.content;
      userPrompt = typeof first === 'string' ? first : '';
      return {
        text: '',
        json: {
          title: '最好的滤杯',
          shortDescription: '测试短描述',
          bullets: ['测试卖点'],
          detailIntro: '测试开场',
        },
      };
    },
  };

  const marketing = await createMarketing(
    catalog,
    { brief: homeBrief(), selectedSellingPoints: homeSelling(), selling: ['策略优先卖点'] },
    { llmProvider: provider },
  );

  assert.equal(marketing.title, '好的滤杯');
  assert.ok(marketing.compliance.flags.some((flag) => flag.includes('最')));
  assert.match(userPrompt, /策略优先卖点/);
});

test('createMarketing 无模型时明确报错，模型失败时停止而不是静默兜底', async () => {
  const { catalog } = await homeContext();
  const input = { brief: homeBrief(), selectedSellingPoints: homeSelling() };

  await assert.rejects(
    () => createMarketing(catalog, input, { llmProvider: null }),
    (error: unknown) => error instanceof PlanRequestError && error.code === 'AI_UNAVAILABLE',
  );
  await assert.rejects(
    () => createMarketing(catalog, input, { llmProvider: fakeLlmProvider({ fail: true }) }),
    (error: unknown) => error instanceof PlanRequestError && error.code === 'MARKETING_FAILED',
  );
});
