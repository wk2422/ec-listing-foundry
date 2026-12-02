import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { loadCatalog, requireCategoryPack, requirePlatformRule, requireTemplate } from '../src/lib/data/catalog.js';
import { buildSeedPayload } from '../src/lib/data/seed-payload.js';
import { CORE_MODULES, CORE_SLOTS } from '../src/lib/data/schemas.js';
import { resolvePlan, validatePlan } from '../src/lib/plan/resolve.js';
import { APP_VERSION } from '../src/lib/version.js';
import { summarizeCatalog } from '../src/lib/workflow/catalog-summary.js';

const EXPECTED_PACKS = [
  'apparel',
  'beauty',
  'cuisine',
  'digital',
  'food',
  'home',
  'industrial',
  'jewelry',
  'maternal',
  'pet',
  'sports',
];

test('loadCatalog：11 包 / 1 模板 / 6 平台，manifest 与 sha256 一致', async () => {
  const catalog = await loadCatalog();
  assert.deepEqual([...catalog.categoryPacks.keys()].sort(), EXPECTED_PACKS);
  assert.deepEqual([...catalog.templates.keys()], ['tpl_universal_v1']);
  assert.deepEqual(
    [...catalog.platformRules.keys()].sort(),
    ['alibaba', 'amazon', 'douyin', 'jd', 'pdd', 'taobao'],
  );
});

test('目录摘要：系统版本与 package.json 一致，平台规则字段完整', async () => {
  const catalog = await loadCatalog();
  const summary = summarizeCatalog(catalog);
  const pkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as { version: string };
  assert.equal(APP_VERSION, pkg.version);
  assert.equal(summary.appVersion, pkg.version);
  assert.equal(summary.template.version, '1.0.0');
  assert.equal(summary.platforms.length, 6);

  const taobao = summary.platforms.find((item) => item.key === 'taobao');
  assert.ok(taobao);
  assert.equal(taobao.status, 'active');
  assert.equal(taobao.mainImages.whiteBgIndex, 1);
  assert.deepEqual(taobao.mainImages.productFill, [0.7, 0.8]);
  assert.equal(taobao.mainImages.preferredSlotOrder?.length, 5);
  assert.ok(taobao.mainImages.allowedOptionalSlots?.includes('package'));
  assert.equal(taobao.detail.longImage, true);
  assert.match(taobao.notes.join(' '), /白底图固定第 5 张/);
});

test('数据层不再包含事实、固定候选库和品类视觉规范', async () => {
  const catalog = await loadCatalog();
  for (const { pack } of catalog.categoryPacks.values()) {
    assert.equal('factSchema' in pack, false);
    assert.equal('visualNorms' in pack, false);
    assert.equal('mainSlotLibrary' in pack, false);
    assert.equal('detailModuleLibrary' in pack, false);
    for (const sub of pack.subOverrides ?? []) {
      assert.equal('factSchema' in sub, false);
      assert.equal('visualNorms' in sub, false);
    }
  }
  const template = requireTemplate(catalog, 'tpl_universal_v1').template;
  assert.equal('stages' in template, false);
  assert.equal('visualSystem' in template, false);
  assert.equal('detailRecipe' in template, false);
});

test('resolvePlan：11 包 × 6 平台全部满足主图/详情约束', async () => {
  const catalog = await loadCatalog();
  const template = requireTemplate(catalog, 'tpl_universal_v1').template;

  let combinations = 0;
  for (const packKey of EXPECTED_PACKS) {
    const pack = requireCategoryPack(catalog, packKey).pack;
    for (const platformKey of catalog.platformRules.keys()) {
      const platform = requirePlatformRule(catalog, platformKey).rule;
      const plan = resolvePlan(pack, template, platform);
      const issues = validatePlan(plan);
      assert.deepEqual(issues, [], `${packKey}/${platformKey}`);
      assert.ok(plan.main.screenCount >= 5);
      assert.ok(plan.main.screenCount <= platform.mainImages.maxCount);
      assert.ok(plan.detail.screenCount >= 8 && plan.detail.screenCount <= 12);
      for (const role of CORE_SLOTS) {
        assert.ok(plan.main.order.some((slot) => slot.role === role), `${packKey}/${platformKey}: 缺 ${role}`);
      }
      for (const role of CORE_MODULES) {
        assert.ok(plan.detail.order.some((screen) => screen.role === role), `${packKey}/${platformKey}: 缺 ${role}`);
      }
      combinations += 1;
    }
  }
  assert.equal(combinations, 66);
});

test('subOverrides：家清与生鲜子类会替换卖点维度，不再替换事实字段', async () => {
  const catalog = await loadCatalog();
  const template = requireTemplate(catalog, 'tpl_universal_v1').template;
  const taobao = requirePlatformRule(catalog, 'taobao').rule;

  const home = requireCategoryPack(catalog, 'home').pack;
  const homePlan = resolvePlan(home, template, taobao, { subCategory: 'home.cleaning' });
  assert.equal(homePlan.meta.categoryPack.subCategory, 'home.cleaning');
  const cleaning = home.subOverrides?.find((item) => item.subCategory === 'home.cleaning');
  assert.ok(cleaning?.sellingDimensions?.some((dimension) => dimension.key === 'cleaning_power'));

  const food = requireCategoryPack(catalog, 'food').pack;
  const foodPlan = resolvePlan(food, template, taobao, { subCategory: 'food.fresh' });
  assert.equal(foodPlan.meta.categoryPack.subCategory, 'food.fresh');
  assert.ok(foodPlan.detail.screenCount >= 8 && foodPlan.detail.screenCount <= 12);
});

test('buildSeedPayload：稳定 id、记录数正确、可 JSON 序列化', async () => {
  const catalog = await loadCatalog();
  const now = new Date('2026-11-29T00:00:00.000Z');
  const payload = buildSeedPayload(catalog, now);

  assert.equal(payload.categories.length, 11);
  assert.equal(payload.templates.length, 1);
  assert.equal(payload.platformRules.length, 6);
  assert.equal(payload.templates[0]?.id, 'tpl_universal_v1');
  assert.equal(payload.categories[0]?.id, 'cp_apparel_1_0_0');
  assert.equal(payload.platformRules[0]?.id, 'pr_alibaba_2026_11');
  assert.doesNotThrow(() => JSON.stringify(payload));

  const again = buildSeedPayload(catalog, now);
  assert.deepEqual(
    payload.categories.map((item) => item.id),
    again.categories.map((item) => item.id),
  );
});
