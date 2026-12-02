import assert from 'node:assert/strict';
import { test } from 'node:test';

import { normalizeStrategyRequest, promptStrategyIssues, PromptRequestSchema } from '../src/lib/workflow/schemas.js';

function baseStrategy() {
  return {
    source: 'ai',
    rationale: '商品是陶瓷滤杯，适合干净明亮的桌面场景，突出手冲的仪式感。',
    theme: '晨间手冲',
    mood: ['清爽', '温暖'],
    background: { hex: '#F5F1EA', description: '浅米色木纹桌面，哑光质感' },
    palette: [
      { name: '米白', hex: '#F5F1EA', role: 'neutral' },
      { name: '陶土橙', hex: '#C1693C', role: 'primary' },
      { name: '深褐', hex: '#4A342A', role: 'accent' },
    ],
    light: '左上方柔和自然光，色温偏暖，阴影柔和',
    materials: ['陶瓷', '原木'],
    texture: '细腻釉面与木纹对比',
    composition: ['主体居中偏右', '留白给文案安全区'],
    avoid: ['杂乱背景', '过曝高光'],
    consistencyRules: ['所有图共享同一套背景与色板'],
    units: [
      {
        unitKey: 'main-01',
        role: 'packshot',
        name: '白底主图',
        sellingPoint: '陶瓷滤杯不吸味',
        focus: '纯白底展示完整器型与釉面细节',
        proof: '正面平视，边缘清晰',
        rationale: '平台首图需要干净无干扰',
      },
    ],
  };
}

function request(strategy: unknown) {
  return {
    brief: {
      name: '陶瓷手冲滤杯',
      categoryKey: 'home',
      platformKey: 'taobao',
      description: '手工陶瓷滤杯',
      imageCount: 1,
      images: [{ id: 'img-1', name: 'front.jpg', role: 'front' }],
    },
    templateId: 'standard',
    selectedSellingPoints: [
      { text: '陶瓷滤杯不吸味', dimensionKey: 'material', evidenceIds: [] },
    ],
    strategy,
  };
}

test('提示词请求会裁剪视觉策略里的超长文本和多余字段，不再返回“请求不合法”', () => {
  const strategy = baseStrategy() as any;
  strategy.theme = '长'.repeat(120);
  strategy.units[0].focus = '细'.repeat(200);
  strategy.mood = ['一', '二', '三', '四', '五', '六', '七', '八'];
  strategy.debug = { internal: true };
  strategy.units[0].internalNote = 'should be stripped';

  const parsed = PromptRequestSchema.safeParse(request(strategy));
  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  const unit = parsed.data.strategy.units[0];
  assert.ok(unit);
  assert.equal([...parsed.data.strategy.theme].length, 60);
  assert.equal([...unit.focus].length, 80);
  assert.equal(parsed.data.strategy.mood.length, 6);
  assert.equal('debug' in parsed.data.strategy, false);
  assert.equal('internalNote' in unit, false);
});

test('提示词请求仍会拒绝缺失必填字段的策略，并给出字段路径', () => {
  const strategy = baseStrategy() as any;
  delete strategy.theme;
  const parsed = PromptRequestSchema.safeParse(request(strategy));
  assert.equal(parsed.success, false);
  if (parsed.success) return;
  assert.ok(parsed.error.issues.some((issue) => issue.path.join('.').includes('theme')));
});

test('normalizeStrategyRequest 不修改原始对象，只输出契约字段', () => {
  const strategy = baseStrategy();
  const before = structuredClone(strategy);
  const normalized = normalizeStrategyRequest(strategy) as Record<string, unknown>;
  assert.deepEqual(strategy, before);
  assert.deepEqual(Object.keys(normalized).sort(), [
    'avoid',
    'background',
    'composition',
    'consistencyRules',
    'light',
    'materials',
    'mood',
    'palette',
    'rationale',
    'source',
    'texture',
    'theme',
    'units',
  ]);
});

test('策略里的换行碎片会被并成一条，不再触发“请求不合法”', () => {
  const strategy = baseStrategy() as any;
  // 模型把两条约束写成一个带换行的字符串时，旧逻辑拆出 1 字碎片，直接 400。
  strategy.composition = ['白\n留', '主体居中'];
  strategy.consistencyRules = ['同一背景\n同一光线', '色板统一'];

  const parsed = PromptRequestSchema.safeParse(request(strategy));
  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  assert.ok(parsed.data.strategy.composition.length >= 1);
  assert.ok(parsed.data.strategy.composition.every((item) => item.length >= 2));
  assert.ok(parsed.data.strategy.consistencyRules.every((item) => item.length >= 2));
});

test('按 UTF-16 裁剪，emoji 不会超出服务端上限', () => {
  const strategy = baseStrategy() as any;
  strategy.theme = '🎨'.repeat(50); // 50 个码点 / 100 个 UTF-16 单元
  strategy.units[0].focus = '✨'.repeat(60); // 60 个码点 / 120 个 UTF-16 单元

  const parsed = PromptRequestSchema.safeParse(request(strategy));
  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  assert.ok(parsed.data.strategy.theme.length <= 60);
  const unit = parsed.data.strategy.units[0];
  assert.ok(unit);
  assert.ok(unit.focus.length <= 80);
});

test('承诺给前端的检查能指出缺少的图位', () => {
  const strategy = normalizeStrategyRequest(baseStrategy()) as any;
  const issues = promptStrategyIssues(strategy, [
    { unitKey: 'main-01', role: 'packshot', name: '白底主图' },
    { unitKey: 'detail-01', role: 'detail', name: '细节特写' },
  ]);
  assert.ok(issues.some((issue) => issue.includes('细节特写')));
  assert.ok(issues.some((issue) => issue.includes('重新生成')));
});

test('完整的视觉策略不会产生任何提示', () => {
  const strategy = normalizeStrategyRequest(baseStrategy()) as any;
  const issues = promptStrategyIssues(strategy, [
    { unitKey: 'main-01', role: 'packshot', name: '白底主图' },
  ]);
  assert.deepEqual(issues, []);
});
