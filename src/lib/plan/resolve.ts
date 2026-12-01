/**
 * 模板 + 品类知识 + 平台规则 → 结构计划。
 *
 * 新流程只决定“有哪些图位、顺序、比例、文案预算”，不再从候选库里选策略。
 * 每张图讲什么、怎么拍，由后续 AI 视觉策略生成。
 */
import {
  CORE_MODULES,
  CORE_SLOTS,
  type CategoryPack,
  type CopyBudget,
  type ModuleRole,
  type PlatformRule,
  type SlotRole,
  type SubOverride,
  type Template,
} from '../data/schemas.js';
import type { Catalog } from '../data/catalog.js';
import { requireCategoryPack, requirePlatformRule, requireTemplate } from '../data/catalog.js';

const CORE_SLOT_SET: ReadonlySet<string> = new Set(CORE_SLOTS);
const CORE_MODULE_SET: ReadonlySet<string> = new Set(CORE_MODULES);

export interface ResolveOptions {
  subCategory?: string;
}

export interface ResolvedMainSlot {
  order: number;
  key: string;
  role: SlotRole;
  name: string;
  required: boolean;
  ratio: string;
  copyBudget: CopyBudget;
}

export interface ResolvedDetailScreen {
  order: number;
  key: string;
  role: ModuleRole;
  tier: 'core' | 'conditional' | 'optional';
  name: string;
  ratio: string;
  copyBudget: CopyBudget;
}

export interface ResolvedPlan {
  meta: {
    resolvedAt: string;
    template: { id: string; version: string };
    categoryPack: {
      key: string;
      version: string;
      maturity: CategoryPack['maturity'];
      subCategory: string | null;
    };
    platform: { key: string; version: string };
  };
  main: {
    order: ResolvedMainSlot[];
    screenCount: number;
    maxCount: number;
    whiteBgIndex: number | undefined;
    optionalUsed: SlotRole[];
    droppedCore: SlotRole[];
    decisionPath: string[];
  };
  detail: {
    order: ResolvedDetailScreen[];
    screenCount: number;
    range: [number, number];
    recipe: CategoryPack['detailRecipe'];
  };
}

export class PlanResolveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanResolveError';
  }
}

function applySubOverride(pack: CategoryPack, subCategory: string | undefined): CategoryPack {
  if (!subCategory) return pack;
  const override = pack.subOverrides?.find((item) => item.subCategory === subCategory);
  if (!override) {
    throw new PlanResolveError(
      `品类包 ${pack.key} 没有子类 ${subCategory}；可用：${
        pack.subOverrides?.map((item) => item.subCategory).join(', ') || '无'
      }`,
    );
  }
  return mergeOverride(pack, override);
}

function mergeOverride(pack: CategoryPack, override: SubOverride): CategoryPack {
  return {
    ...pack,
    sellingDimensions: override.sellingDimensions ?? pack.sellingDimensions,
    detailRecipe: override.detailRecipe ?? pack.detailRecipe,
    compliance: override.compliance ?? pack.compliance,
  };
}

/** 展开详情配方：核心角色必选；条件角色只保留默认启用的；可选角色按默认顺序保留。 */
export function expandRecipe(recipe: CategoryPack['detailRecipe']): ModuleRole[] {
  const core = new Set<string>(recipe.core);
  const conditional = new Map(recipe.conditional.map((rule) => [rule.role, rule]));
  const optional = new Set<string>(recipe.optional);
  const out: ModuleRole[] = [];

  for (const role of recipe.defaultOrder) {
    if (core.has(role)) {
      out.push(role);
      continue;
    }
    const rule = conditional.get(role);
    if (rule) {
      if (rule.defaultOn) out.push(role);
      continue;
    }
    if (optional.has(role)) out.push(role);
  }

  if (out.length < recipe.minScreens) {
    for (const role of recipe.optional) {
      if (!out.includes(role)) out.push(role);
      if (out.length >= recipe.minScreens) break;
    }
  }

  while (out.length > recipe.maxScreens) {
    let removed = false;
    for (let i = out.length - 1; i >= 0; i -= 1) {
      if (!core.has(out[i]!)) {
        out.splice(i, 1);
        removed = true;
        break;
      }
    }
    if (!removed) break;
  }

  return out;
}

function resolveMain(pack: CategoryPack, platform: PlatformRule): {
  order: SlotRole[];
  maxCount: number;
  whiteBgIndex: number | undefined;
  optionalUsed: SlotRole[];
  droppedCore: SlotRole[];
} {
  const policy = pack.mainSlotPolicy;
  const hint = platform.mainImages.preferredSlotOrder ?? policy.defaultOrder;
  const allowedOptional = new Set<SlotRole>(platform.mainImages.allowedOptionalSlots ?? []);
  const packOptional = new Set<SlotRole>(policy.optional);
  const optional = new Set([...allowedOptional].filter((role) => packOptional.has(role)));

  const order: SlotRole[] = [];
  const add = (role: SlotRole) => {
    if (!order.includes(role)) order.push(role);
  };

  for (const role of hint) {
    if (CORE_SLOT_SET.has(role) || optional.has(role)) add(role);
  }
  for (const role of policy.defaultOrder) {
    if (CORE_SLOT_SET.has(role)) add(role);
  }
  for (const role of policy.optional) {
    if (order.length >= platform.mainImages.maxCount) break;
    if (optional.has(role)) add(role);
  }

  // 平台白底位是硬规则：把 packshot 放到指定位置，但绝不删除。
  const whiteBgIndex = platform.mainImages.whiteBgIndex;
  if (whiteBgIndex && order.includes('packshot')) {
    const without: SlotRole[] = order.filter((role) => role !== 'packshot');
    without.splice(Math.max(0, Math.min(whiteBgIndex - 1, without.length)), 0, 'packshot');
    order.splice(0, order.length, ...without);
  }

  if (order.length > platform.mainImages.maxCount) {
    const trimmed = order.filter((role) => CORE_SLOT_SET.has(role));
    for (const role of order) {
      if (trimmed.length >= platform.mainImages.maxCount) break;
      if (!trimmed.includes(role)) trimmed.push(role);
    }
    order.splice(0, order.length, ...trimmed.slice(0, platform.mainImages.maxCount));
  }

  return {
    order,
    maxCount: platform.mainImages.maxCount,
    whiteBgIndex,
    optionalUsed: order.filter((role) => !CORE_SLOT_SET.has(role)),
    droppedCore: CORE_SLOTS.filter((role) => !order.includes(role)),
  };
}

function resolveDetail(pack: CategoryPack): ModuleRole[] {
  let screens = expandRecipe(pack.detailRecipe);
  for (const role of CORE_MODULES) {
    if (!screens.includes(role)) screens.push(role);
  }
  if (screens.length < 8) {
    for (const role of pack.detailRecipe.optional) {
      if (!screens.includes(role)) screens.push(role);
      if (screens.length >= 8) break;
    }
  }
  if (screens.length > 12) {
    const core = screens.filter((role) => CORE_MODULE_SET.has(role));
    const rest = screens.filter((role) => !CORE_MODULE_SET.has(role)).slice(0, 12 - core.length);
    screens = [...core, ...rest];
  }
  return screens;
}

export function resolvePlan(
  packInput: CategoryPack,
  template: Template,
  platform: PlatformRule,
  options: ResolveOptions = {},
): ResolvedPlan {
  const pack = applySubOverride(packInput, options.subCategory);
  const main = resolveMain(pack, platform);
  const screens = resolveDetail(pack);

  const slotByRole = new Map(template.slots.map((slot) => [slot.role, slot]));
  const moduleByRole = new Map(template.modules.map((module) => [module.role, module]));

  const mainPlan: ResolvedMainSlot[] = [];
  for (const [index, role] of main.order.entries()) {
    const slot = slotByRole.get(role);
    if (!slot) throw new PlanResolveError(`模板 ${template.meta.id} 缺少主图位 ${role}`);
    mainPlan.push({
      order: index + 1,
      key: slot.key,
      role,
      name: slot.name,
      required: slot.required,
      ratio: slot.defaultRatio,
      copyBudget: slot.copyBudget,
    });
  }

  const detailPlan: ResolvedDetailScreen[] = [];
  for (const [index, role] of screens.entries()) {
    const module = moduleByRole.get(role);
    if (!module) throw new PlanResolveError(`模板 ${template.meta.id} 缺少详情角色 ${role}`);
    detailPlan.push({
      order: index + 1,
      key: module.key,
      role,
      tier: module.tier,
      name: module.name,
      ratio: module.defaultRatio,
      copyBudget: module.copyBudget,
    });
  }

  return {
    meta: {
      resolvedAt: new Date().toISOString(),
      template: { id: template.meta.id, version: template.meta.version },
      categoryPack: {
        key: pack.key,
        version: pack.version,
        maturity: pack.maturity,
        subCategory: options.subCategory ?? null,
      },
      platform: { key: platform.key, version: platform.version },
    },
    main: {
      order: mainPlan,
      screenCount: mainPlan.length,
      maxCount: main.maxCount,
      whiteBgIndex: main.whiteBgIndex,
      optionalUsed: main.optionalUsed,
      droppedCore: main.droppedCore,
      decisionPath: pack.decisionPath.map((step) => step.key),
    },
    detail: {
      order: detailPlan,
      screenCount: detailPlan.length,
      range: [pack.detailRecipe.minScreens, pack.detailRecipe.maxScreens],
      recipe: pack.detailRecipe,
    },
  };
}

export interface ResolveFromCatalogOptions extends ResolveOptions {
  packKey: string;
  platformKey: string;
  templateId: string;
}

export function resolveFromCatalog(catalog: Catalog, options: ResolveFromCatalogOptions): ResolvedPlan {
  const pack = requireCategoryPack(catalog, options.packKey).pack;
  const template = requireTemplate(catalog, options.templateId).template;
  const platform = requirePlatformRule(catalog, options.platformKey).rule;
  return resolvePlan(pack, template, platform, options);
}

export function validatePlan(plan: ResolvedPlan): string[] {
  const issues: string[] = [];
  const mainRoles = plan.main.order.map((slot) => slot.role);
  const detailRoles = plan.detail.order.map((screen) => screen.role);

  const missingSlots = CORE_SLOTS.filter((role) => !mainRoles.includes(role));
  if (missingSlots.length) issues.push(`主图缺少核心位：${missingSlots.join(', ')}`);
  if (mainRoles.length < 5) issues.push(`主图只有 ${mainRoles.length} 个图位`);

  if (plan.main.whiteBgIndex) {
    const actual = mainRoles.indexOf('packshot') + 1;
    if (actual !== plan.main.whiteBgIndex) {
      issues.push(`whiteBgIndex=${plan.main.whiteBgIndex}，但 packshot 实际在第 ${actual} 位`);
    }
  }

  const missingModules = CORE_MODULES.filter((role) => !detailRoles.includes(role));
  if (missingModules.length) issues.push(`详情缺少核心角色：${missingModules.join(', ')}`);
  if (detailRoles.length < 8 || detailRoles.length > 12) {
    issues.push(`详情屏数 ${detailRoles.length} 不在 8–12`);
  }
  if (detailRoles.length < plan.detail.range[0] || detailRoles.length > plan.detail.range[1]) {
    issues.push(`详情屏数 ${detailRoles.length} 不在品类范围 ${plan.detail.range.join('–')}`);
  }

  return issues;
}
