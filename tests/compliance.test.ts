import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findBannedTerms, mentionsTextToRender } from '../src/lib/compile/compliance.js';

test('禁用词校验跳过“第一张/第一步”这类序数用法', () => {
  const text = '第一张主图用正面平视，第一步先锁定产品外观，第一屏展示整体。';
  assert.deepEqual(findBannedTerms(text, ['第一']), []);
});

test('禁用词校验仍然拦截“行业第一/销量第一”', () => {
  assert.deepEqual(findBannedTerms('行业第一的陶瓷品牌，销量第一。', ['第一']), ['第一']);
});

test('“无任何文字、水印或logo”是负向约束，不算要求画面出字', () => {
  assert.equal(mentionsTextToRender('画面干净，无任何文字、水印或logo'), false);
  assert.equal(mentionsTextToRender('包装盒（无文字，浅色材质）'), false);
  assert.equal(mentionsTextToRender('无文字干扰，符合简洁原则'), false);
});

test('“促销标签/文字排版”仍然拦截，商品物理标签放行', () => {
  assert.equal(mentionsTextToRender('瓶身米白纸质标签清晰可见'), false);
  assert.equal(mentionsTextToRender('促销标签贴在右下角'), true);
  assert.equal(mentionsTextToRender('文字排版居中'), true);
  assert.equal(mentionsTextToRender('不加文字但要有促销标签'), true);
});

test('“最左/最右/最后”不当作绝对化用语，但“最好/最强”仍然拦截', () => {
  assert.deepEqual(findBannedTerms('主体放最左侧，右侧留白，最后收光。', ['最']), []);
  assert.deepEqual(findBannedTerms('这是最好用的滤杯，最强工艺。', ['最']), ['最']);
});
