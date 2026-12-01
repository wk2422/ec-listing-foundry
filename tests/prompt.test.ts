import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildPrompt, negativePrompt } from '../src/lib/compile/prompt.js';
import { visualFromStrategy } from '../src/lib/compile/visual.js';
import { contentsFor, homeContext, homeSelling, strategyFor } from './helpers.js';

async function draft() {
  const { plan } = await homeContext();
  return {
    plan,
    strategy: strategyFor(plan, homeSelling()),
    contents: contentsFor(plan),
  };
}

test('主图提示词保留固定格式，并展开 AI 策略的背景/色板/材质/避免项', async () => {
  const { plan, strategy, contents } = await draft();
  const unit = plan.main.order.find((item) => item.role === 'selling_point');
  if (!unit) throw new Error('缺少卖点图位');
  const strategyUnit = strategy.units.find((item) => item.unitKey === unit.key);
  const content = contents.find((item) => item.unitKey === unit.key);
  if (!strategyUnit || !content) throw new Error('缺少卖点图位策略');

  const prompt = buildPrompt(unit, 'main', {
    visual: visualFromStrategy(strategy),
    strategy,
    strategyUnit,
    content,
  });

  assert.match(prompt, /\[主图-\d+\] 卖点图。/);
  assert.match(prompt, /\[画质\] 商业摄影，材质质感真实/);
  assert.match(prompt, /\[元素\].+产品外观与输入图绝对一致，主体占比 60%–80%。/);
  assert.match(prompt, /\[配色\] 背景 #F5F3EF（暖白）；主色 陶土 #B5714F/);
  assert.match(prompt, /\[材质\] 哑光釉、原木、亚麻/);
  assert.match(prompt, /\[避免\] 不要出现：冷白光/);
  assert.match(prompt, /\[文字版式\] 无任何文字、水印、标签。/);
});

test('色板里与背景相同的色值不重复展开', async () => {
  const { plan, strategy, contents } = await draft();
  const unit = plan.main.order[0]!;
  const strategyUnit = strategy.units.find((item) => item.unitKey === unit.key);
  const content = contents.find((item) => item.unitKey === unit.key);
  if (!strategyUnit || !content) throw new Error('缺少图位策略');

  const withDuplicate = {
    ...strategy,
    palette: [
      { name: '暖白', hex: '#F5F3EF', role: 'primary' as const },
      { name: '陶土', hex: '#B5714F', role: 'primary' as const },
      { name: '深灰', hex: '#33312E', role: 'neutral' as const },
    ],
  };
  const prompt = buildPrompt(unit, 'main', {
    visual: visualFromStrategy(withDuplicate),
    strategy: withDuplicate,
    strategyUnit,
    content,
  });

  assert.equal((prompt.match(/#F5F3EF/g) ?? []).length, 1);
  assert.match(prompt, /主色 陶土 #B5714F/);
});

test('详情提示词保留比例和文字安全区', async () => {
  const { plan, strategy, contents } = await draft();
  const unit = plan.detail.order.find((item) => item.role === 'hero');
  if (!unit) throw new Error('缺少首屏');
  const strategyUnit = strategy.units.find((item) => item.unitKey === unit.key);
  const content = contents.find((item) => item.unitKey === unit.key);
  if (!strategyUnit || !content) throw new Error('缺少首屏策略');

  const prompt = buildPrompt(unit, 'detail', {
    visual: visualFromStrategy(strategy),
    strategy,
    strategyUnit,
    content,
  });

  assert.match(prompt, /\[第1屏\] 首屏。/);
  assert.match(prompt, /\[配色色系\] 背景 #F5F3EF/);
  assert.match(prompt, /比例 3:4/);
  assert.match(prompt, /预留文字安全区，不生成任何文字/);
});

test('负向词合并全局避免项与单图额外避免项', async () => {
  const { strategy, contents } = await draft();
  const content = contents[0]!;
  const negative = negativePrompt({ visual: visualFromStrategy(strategy), content });

  assert.ok(negative.includes('文字'));
  assert.ok(negative.includes('冷白光'));
  assert.ok(negative.includes('道具遮挡主体'));
  assert.equal(new Set(negative.split(', ')).size, negative.split(', ').length);
});

test('不传上下文时负向词仍保留通用禁忌', () => {
  const negative = negativePrompt();
  assert.ok(negative.includes('文字'));
  assert.ok(negative.includes('水印'));
});
