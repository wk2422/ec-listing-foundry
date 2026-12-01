import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compile } from '../src/lib/compile/compile.js';
import { PROMPT_VERSION } from '../src/lib/compile/prompt.js';
import { buildSnapshot } from '../src/lib/compile/snapshot.js';
import {
  contentsFor,
  homeBrief,
  homeContext,
  homeSelling,
  strategyFor,
} from './helpers.js';

test('快照保存输入、模型、策略、画面内容、最终提示词和校验结果', async () => {
  const { pack, platform, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling);
  const contents = contentsFor(plan);
  const compiled = await compile({
    plan,
    pack,
    platform,
    request: brief,
    selling: selling.map((point) => point.text),
    strategy,
    contents,
  });

  const snapshot = buildSnapshot({
    brief,
    templateId: 'tpl_universal_v1',
    selectedSellingPoints: selling,
    strategy,
    contents,
    compiled,
    gate: { ok: true, hard: [], soft: [] },
    planIssues: [],
    provider: { id: 'proxy', model: 'gpt-4o-mini' },
    now: new Date('2026-12-01T08:00:00.000Z'),
  });

  assert.equal(snapshot.version, PROMPT_VERSION);
  assert.equal(snapshot.createdAt, '2026-12-01T08:00:00.000Z');
  assert.equal(snapshot.mode, 'ai');
  assert.deepEqual(snapshot.provider, { id: 'proxy', model: 'gpt-4o-mini' });
  assert.deepEqual(snapshot.temperatures, { strategy: 0.55, prompts: 0.6, copy: 0.7, marketing: 0.7 });
  assert.equal(snapshot.input.product.description, brief.description);
  assert.equal(snapshot.input.product.stylePreference, brief.stylePreference);
  assert.deepEqual(snapshot.input.product.images, brief.images);
  assert.deepEqual(snapshot.input.selectedSellingPoints, selling);
  assert.equal(snapshot.input.templateId, 'tpl_universal_v1');
  assert.equal(snapshot.validation.passed, true);
  assert.equal(snapshot.degradation, null);

  assert.equal(snapshot.prompts.length, compiled.prompts.length);
  assert.equal(snapshot.prompts[0]!.content?.unitKey, compiled.prompts[0]!.unitKey);
  assert.equal(snapshot.prompts[0]!.prompt, compiled.prompts[0]!.prompt);
  assert.equal(snapshot.prompts[0]!.negativePrompt, compiled.prompts[0]!.negativePrompt);
  assert.equal(snapshot.prompts[0]!.promptHash, compiled.prompts[0]!.promptHash);
});

test('规则草稿快照标记 AI 未参与，并保留中性策略来源', async () => {
  const { pack, platform, plan } = await homeContext();
  const brief = homeBrief();
  const selling = homeSelling();
  const strategy = strategyFor(plan, selling, 'rule');
  const contents = contentsFor(plan);
  const compiled = await compile({
    plan,
    pack,
    platform,
    request: brief,
    selling: selling.map((point) => point.text),
    strategy,
    contents,
  });

  const snapshot = buildSnapshot({
    brief,
    templateId: 'tpl_universal_v1',
    selectedSellingPoints: selling,
    strategy,
    contents,
    compiled,
    gate: { ok: true, hard: [], soft: [] },
    planIssues: [],
    provider: null,
    now: new Date('2026-12-01T08:00:00.000Z'),
  });

  assert.equal(snapshot.mode, 'rule');
  assert.equal(snapshot.provider, null);
  assert.deepEqual(snapshot.degradation, {
    used: true,
    reason: '用户手动生成规则草稿，AI 未参与',
  });
  assert.equal(snapshot.prompts.every((prompt) => prompt.source === 'rule'), true);
});
