import assert from 'node:assert/strict';
import { test } from 'node:test';

import { generateMockImages } from '../src/lib/render/mock.js';
import { renderOverlaySvg } from '../src/lib/render/overlay.js';
import { renderPlaceholder } from '../src/lib/render/placeholder.js';
import { createRuleDraft } from '../src/lib/workflow/plan.js';
import { homeBrief, homeContext, homeSelling } from './helpers.js';

async function buildResult() {
  const { catalog, template } = await homeContext();
  return createRuleDraft(catalog, {
    brief: homeBrief(),
    templateId: template.meta.id,
    selectedSellingPoints: homeSelling(),
  });
}

test('renderPlaceholder 生成比例正确的占位 SVG，白底位为纯白', async () => {
  const result = await buildResult();
  const prompt = result.compiled.prompts[0]!;
  const svg = renderPlaceholder({ prompt, visual: result.compiled.globalVisual, productName: '测试商品' });

  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.includes('width="800"'));
  assert.ok(svg.includes('测试商品'));

  const withRef = renderPlaceholder({
    prompt,
    visual: result.compiled.globalVisual,
    productName: '测试商品',
    referenceImages: ['data:image/png;base64,AAAA'],
  });
  assert.ok(withRef.includes('<image'));
  assert.ok(withRef.includes('clipPath'));

  const packshot = result.compiled.prompts.find((item) => item.role === 'packshot')!;
  const packshotSvg = renderPlaceholder({ prompt: packshot, visual: result.compiled.globalVisual, productName: '测试商品' });
  assert.ok(packshotSvg.includes('#ffffff'));
});

test('图文合成把文案层叠加到底图，无文案图位不产生文字', () => {
  const visual = {
    backgroundHex: '#f6f4f0', background: '暖白',
    palette: [{ name: '墨', hex: '#111827', role: 'primary' }],
    light: '柔光', mood: [], composition: [], materials: [], texture: '平滑',
    typography: { title: 'serif', body: 'sans-serif', titleWeight: 700 }, avoid: [],
  };
  const copy = {
    unitKey: 'main.scene', kind: 'main' as const, role: 'scene', name: '场景图',
    headline: '一杯好咖啡', subhead: '从好滤杯开始', bullets: ['出水均匀', '手感温润'], cta: '', price: '¥129',
  };
  const svg = renderOverlaySvg({ imageDataUrl: 'data:image/png;base64,AAAA', copy, visual });
  assert.ok(svg.includes('<image'));
  assert.ok(svg.includes('一杯好咖啡'));
  assert.ok(svg.includes('出水均匀'));
  assert.ok(svg.includes('¥129'));

  const packshot = renderOverlaySvg({
    imageDataUrl: 'data:image/png;base64,AAAA',
    copy: { ...copy, role: 'packshot', headline: '', subhead: '', bullets: [], price: undefined },
    visual,
  });
  assert.ok(!packshot.includes('一杯好咖啡'));
  assert.ok(!packshot.includes('<text'));
});

test('可编辑排版层按比例渲染文字、表格与遮罩', () => {
  const visual = {
    backgroundHex: '#f6f4f0', background: '暖白',
    palette: [{ name: '墨', hex: '#111827', role: 'primary' }],
    light: '柔光', mood: [], composition: [], materials: [], texture: '平滑',
    typography: { title: 'serif', body: 'sans-serif', titleWeight: 700 }, avoid: [],
  };
  const copy = {
    unitKey: 'detail.specs', kind: 'detail' as const, role: 'specs', name: '规格图',
    headline: '一杯好咖啡', subhead: '', bullets: [], cta: '',
  };
  const svg = renderOverlaySvg({
    imageDataUrl: 'data:image/png;base64,AAAA',
    copy,
    visual,
    ratio: '3:4',
    layout: {
      ratio: '3:4',
      blocks: [
        { type: 'rect', id: 'mask', x: 0, y: 0.7, width: 1, height: 0.3, fill: '#ffffff', opacity: 0.86, radius: 0 },
        {
          type: 'text', id: 'title', x: 0.06, y: 0.74, width: 0.8, text: '一杯好咖啡',
          fontFamily: 'serif', fontSize: 48, fontWeight: 700, color: '#111827', align: 'left', lineHeight: 1.3,
        },
        {
          type: 'table', id: 'specs', x: 0.1, y: 0.2, width: 0.6,
          rows: [['规格', '参数'], ['容量', '320ml']],
          header: true, fontSize: 18, color: '#111827', borderColor: '#d1d5db', fill: '#ffffff', opacity: 0.9,
        },
      ],
    },
  });

  assert.ok(svg.includes('width="1000" height="1333"'));
  assert.ok(svg.includes('一杯好咖啡'));
  assert.ok(svg.includes('容量'));
  assert.ok(svg.includes('<line'));
  assert.ok(svg.includes('opacity="0.86"'));

  const empty = renderOverlaySvg({
    imageDataUrl: 'data:image/png;base64,AAAA',
    copy,
    visual,
    layout: { ratio: '1:1', blocks: [] },
  });
  assert.ok(!empty.includes('<text'));
});

test('generateMockImages 为每个提示词生成一张占位图并保留 promptHash', async () => {
  const result = await buildResult();
  const items = generateMockImages(result.compiled, '陶瓷滤杯');

  assert.equal(items.length, result.compiled.prompts.length);
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    const prompt = result.compiled.prompts[index]!;
    assert.equal(item.unitKey, prompt.unitKey);
    assert.equal(item.promptHash, prompt.promptHash);
    assert.ok(item.svg.startsWith('<svg'));
  }
});
