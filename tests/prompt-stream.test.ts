import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ChatRequest, LlmProvider } from '../src/lib/llm/types.js';
import {
  PlanRequestError,
  streamPrompts,
  type PromptStreamEvent,
} from '../src/lib/workflow/plan.js';
import {
  contentsFor,
  homeBrief,
  homeContext,
  homeSelling,
  strategyFor,
} from './helpers.js';

function textOf(request: ChatRequest): string {
  const first = request.messages[0]?.content;
  if (typeof first === 'string') return first;
  if (Array.isArray(first)) {
    return first.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
  }
  return '';
}

/**
 * 提示词流式生成的部分失败契约：
 * 某个图位连续失败时，整条流必须以 error 结束，而不是把已完成的几个图位当成完整结果返回；
 * 已完成图位的 partial 事件要照常先回传，前端才有机会做「已生成 12/15」的常驻提示。
 */
test('单个图位连续失败时抛出 PROMPT_FAILED，已完成的图位仍先回传', async () => {
  const { catalog, template, plan } = await homeContext();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  const contents = contentsFor(plan);
  const allKeys = [...plan.main.order, ...plan.detail.order].map((unit) => unit.key);
  const failKey = allKeys[allKeys.length - 1]!;

  const attempts: string[] = [];
  const provider: LlmProvider = {
    id: 'proxy',
    async chat(request) {
      const text = textOf(request);
      if (!text.includes('请为每个图位写画面内容')) throw new Error('未预期的请求');
      attempts.push(text.includes(failKey) ? failKey : 'ok');
      if (text.includes(failKey)) throw new Error('模拟网关 500：该图位内容生成失败');
      return { text: '', json: { units: contents.filter((unit) => text.includes(unit.unitKey)) } };
    },
  };

  const events: PromptStreamEvent[] = [];
  await assert.rejects(
    () =>
      streamPrompts(
        catalog,
        { brief: homeBrief(), templateId: template.meta.id, selectedSellingPoints: selling, strategy },
        { llmProvider: provider },
        (event) => events.push(event),
      ),
    (error: unknown) => error instanceof PlanRequestError && error.code === 'PROMPT_FAILED',
  );

  assert.ok(events.some((event) => event.type === 'init'), '应当先发出 init 事件');
  const delivered = new Set(
    events
      .filter((event): event is Extract<PromptStreamEvent, { type: 'partial' }> => event.type === 'partial')
      .flatMap((event) => event.compiled.prompts.map((prompt) => prompt.unitKey)),
  );
  assert.ok(delivered.size > 0, '失败前已完成的图位应当已经回传');
  assert.ok(!delivered.has(failKey), '失败图位不应出现在已回传的提示词里');
  assert.ok(attempts.includes(failKey), '失败图位应当被请求过');
  assert.ok(attempts.filter((key) => key === 'ok').length > 0, '其它图位应当成功');
});

test('全部图位都成功时回传的结果覆盖所有参与图位', async () => {
  const { catalog, template, plan } = await homeContext();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  const contents = contentsFor(plan);
  const allKeys = [...plan.main.order, ...plan.detail.order].map((unit) => unit.key);

  const provider: LlmProvider = {
    id: 'proxy',
    async chat(request) {
      const text = textOf(request);
      if (!text.includes('请为每个图位写画面内容')) throw new Error('未预期的请求');
      return { text: '', json: { units: contents.filter((unit) => text.includes(unit.unitKey)) } };
    },
  };

  const events: PromptStreamEvent[] = [];
  const result = await streamPrompts(
    catalog,
    { brief: homeBrief(), templateId: template.meta.id, selectedSellingPoints: selling, strategy },
    { llmProvider: provider },
    (event) => events.push(event),
  );

  assert.deepEqual(
    result.compiled.prompts.map((prompt) => prompt.unitKey).sort(),
    [...allKeys].sort(),
  );
  assert.equal(result.contents.length, allKeys.length);
});
