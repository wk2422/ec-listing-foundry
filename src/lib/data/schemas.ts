/**
 * data/ 下配置文件的 Zod 契约。
 *
 * 新流程只保留“品类知识 + 平台规则 + 图位模板”：
 * - 不再有事实字段清单（factSchema）；
 * - 不再有固定候选库（mainSlotLibrary / detailModuleLibrary）；
 * - 不再有品类固定视觉规范（visualNorms）。
 *
 * 视觉策略和提示词内容由运行时 AI 生成，这里只约束结构与边界。
 */
import { z } from 'zod';

export const SLOT_ROLES = [
  'packshot',
  'angle45',
  'detail',
  'selling_point',
  'scene',
  'second_selling_point',
  'function',
  'size',
  'package',
  'compare',
  'steps',
  'model',
  'parameters',
] as const;

export const MODULE_ROLES = [
  'hero',
  'specs',
  'benefits',
  'parameters',
  'structure',
  'scenarios',
  'guidance',
  'service',
  'trust',
  'delivery',
  'compare',
  'package',
  'faq',
  'brand',
  'care',
  'accessories',
] as const;

export const CORE_SLOTS = [
  'packshot',
  'angle45',
  'detail',
  'selling_point',
  'scene',
] as const;

export const CORE_MODULES = [
  'hero',
  'specs',
  'benefits',
  'scenarios',
  'structure',
  'parameters',
  'guidance',
  'package',
] as const;

export type SlotRole = (typeof SLOT_ROLES)[number];
export type ModuleRole = (typeof MODULE_ROLES)[number];
export type CoreSlot = (typeof CORE_SLOTS)[number];
export type CoreModule = (typeof CORE_MODULES)[number];

export const SlotRoleSchema = z.enum(SLOT_ROLES);
export const ModuleRoleSchema = z.enum(MODULE_ROLES);

const uniqueArray = <T extends z.ZodTypeAny>(schema: T) =>
  schema.refine((items: unknown[]) => new Set(items).size === items.length, {
    message: '数组元素必须唯一',
  });

const isoDateLike = z.string().min(10);

export const DecisionStepSchema = z
  .object({
    step: z.number().int().min(1),
    key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    question: z.string().min(4),
    weight: z.number().gt(0).max(1),
    signals: z.array(z.string()).optional(),
  })
  .strict();

export type DecisionStep = z.infer<typeof DecisionStepSchema>;

export const DimensionDefSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    name: z.string().min(1),
    question: z.string().min(4),
    priority: z.number().int().min(1).max(9),
    evidenceHints: z.array(z.string()).min(1),
    description: z.string().optional(),
  })
  .strict();

export type DimensionDef = z.infer<typeof DimensionDefSchema>;

export const ConditionalRuleSchema = z
  .object({
    role: ModuleRoleSchema,
    enableWhen: z.string().min(4),
    defaultOn: z.boolean().optional(),
    evidenceRequired: z.boolean().optional(),
    fallbackRole: ModuleRoleSchema.optional(),
  })
  .strict();

export type ConditionalRule = z.infer<typeof ConditionalRuleSchema>;

export const DetailRecipeSchema = z
  .object({
    core: uniqueArray(z.array(ModuleRoleSchema).length(CORE_MODULES.length)),
    conditional: z.array(ConditionalRuleSchema),
    optional: uniqueArray(z.array(ModuleRoleSchema)),
    defaultOrder: uniqueArray(z.array(ModuleRoleSchema).min(8).max(12)),
    minScreens: z.number().int().min(8).max(8),
    maxScreens: z.number().int().min(8).max(12),
    mergeRules: z.array(z.string()).optional(),
  })
  .strict()
  .superRefine((recipe, ctx) => {
    if (recipe.maxScreens < recipe.minScreens) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'maxScreens 不能小于 minScreens',
        path: ['maxScreens'],
      });
    }
    if (new Set(recipe.core).size !== CORE_MODULES.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `detailRecipe.core 必须包含 ${CORE_MODULES.length} 个不重复角色`,
        path: ['core'],
      });
    }
    const core = new Set<string>(recipe.core);
    for (const role of recipe.conditional.map((item) => item.role)) {
      if (core.has(role)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `条件角色 ${role} 不能同时是核心角色`,
          path: ['conditional'],
        });
      }
    }
    for (const role of recipe.optional) {
      if (core.has(role)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `可选角色 ${role} 不能同时是核心角色`,
          path: ['optional'],
        });
      }
    }
    for (const role of recipe.defaultOrder) {
      if (core.has(role)) continue;
      const isConditional = recipe.conditional.some((item) => item.role === role);
      const isOptional = recipe.optional.includes(role);
      if (!isConditional && !isOptional) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `defaultOrder 角色 ${role} 未在 core/conditional/optional 中声明`,
          path: ['defaultOrder'],
        });
      }
    }
    if (recipe.defaultOrder.length < recipe.minScreens || recipe.defaultOrder.length > recipe.maxScreens) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `defaultOrder 长度 ${recipe.defaultOrder.length} 不在 ${recipe.minScreens}–${recipe.maxScreens}`,
        path: ['defaultOrder'],
      });
    }
  });

export type DetailRecipe = z.infer<typeof DetailRecipeSchema>;

export const MainSlotPolicySchema = z
  .object({
    core: uniqueArray(z.array(SlotRoleSchema).length(5)),
    optional: uniqueArray(z.array(SlotRoleSchema)),
    defaultOrder: uniqueArray(z.array(SlotRoleSchema).min(5).max(10)),
    platformHints: z.record(z.string(), z.array(SlotRoleSchema)).optional(),
    maxCorePlusOptional: z.number().int().min(5).max(10).optional(),
  })
  .strict()
  .superRefine((policy, ctx) => {
    if (new Set(policy.core).size !== CORE_SLOTS.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'mainSlotPolicy.core 必须包含 5 个不重复图位',
        path: ['core'],
      });
    }
    for (const role of CORE_SLOTS) {
      if (!policy.core.includes(role)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `mainSlotPolicy.core 缺少 ${role}`,
          path: ['core'],
        });
      }
      if (!policy.defaultOrder.includes(role)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `mainSlotPolicy.defaultOrder 缺少核心位 ${role}`,
          path: ['defaultOrder'],
        });
      }
    }
  });

export type MainSlotPolicy = z.infer<typeof MainSlotPolicySchema>;

export const ComplianceSchema = z
  .object({
    bannedClaims: z.array(z.string()).min(1),
    forbiddenWithoutEvidence: z.array(z.string()).min(1),
    requiredDisclaimers: z.array(z.string()).min(1),
    platformNotes: z.array(z.string()).min(1),
    aiLabelRequired: z.boolean(),
  })
  .strict();

export type Compliance = z.infer<typeof ComplianceSchema>;

export const CopyToneSchema = z
  .object({
    tone: z.string().min(1),
    voice: z.array(z.string()).min(1),
    do: z.array(z.string()).min(1),
    dont: z.array(z.string()).min(1),
    headlineStyle: z.string().min(1),
    bulletStyle: z.string().min(1),
  })
  .strict();

export type CopyTone = z.infer<typeof CopyToneSchema>;

export const FewShotSchema = z
  .object({
    id: z.string().min(1),
    product: z.string().min(1),
    inputSummary: z.string().min(1),
    expectedDecisionPath: z.array(z.string()).min(1),
    expectedDetailRoles: z.array(ModuleRoleSchema).min(8),
    notes: z.string().min(1),
  })
  .strict();

export type FewShot = z.infer<typeof FewShotSchema>;

export const SubOverrideSchema = z
  .object({
    subCategory: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
    name: z.string().min(1).optional(),
    aliases: z.array(z.string()).optional(),
    sellingDimensions: z.array(DimensionDefSchema).min(1).optional(),
    detailRecipe: DetailRecipeSchema.optional(),
    compliance: ComplianceSchema.optional(),
  })
  .strict();

export type SubOverride = z.infer<typeof SubOverrideSchema>;

export const CategoryPackSchema = z
  .object({
    $schema: z.string().optional(),
    key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    name: z.string().min(1),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    status: z.enum(['draft', 'active', 'archived']),
    maturity: z.enum(['deep', 'standard']),
    parentKey: z.string().nullable().optional(),
    description: z.string().optional(),
    aliases: uniqueArray(z.array(z.string().min(1)).min(3)),
    decisionPath: z.array(DecisionStepSchema).min(3),
    sellingDimensions: z.array(DimensionDefSchema).min(5),
    subOverrides: z.array(SubOverrideSchema).optional(),
    mainSlotPolicy: MainSlotPolicySchema,
    detailRecipe: DetailRecipeSchema,
    compliance: ComplianceSchema,
    copyTone: CopyToneSchema,
    fewShots: z.array(FewShotSchema).optional(),
  })
  .strict()
  .superRefine((pack, ctx) => {
    const decisionWeights = pack.decisionPath.reduce((sum, step) => sum + step.weight, 0);
    if (Math.abs(decisionWeights - 1) > 0.001) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `decisionPath 权重之和应为 1，当前 ${decisionWeights}`,
        path: ['decisionPath'],
      });
    }
    for (const sub of pack.subOverrides ?? []) {
      if (!sub.subCategory.startsWith(`${pack.key}.`)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `subCategory ${sub.subCategory} 必须以 ${pack.key}. 开头`,
          path: ['subOverrides'],
        });
      }
      const hasContent = sub.sellingDimensions || sub.detailRecipe || sub.compliance;
      if (!hasContent) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `子类 ${sub.subCategory} 没有任何覆盖内容`,
          path: ['subOverrides'],
        });
      }
    }
  });

export type CategoryPack = z.infer<typeof CategoryPackSchema>;

const CopyBudgetSchema = z
  .object({
    headlineMax: z.number().int().min(0),
    subheadMax: z.number().int().min(0),
    bulletCount: z.number().int().min(0),
    bulletMax: z.number().int().min(0),
    labelMax: z.number().int().min(0).optional(),
    ctaMax: z.number().int().min(0).optional(),
  })
  .strict();

export type CopyBudget = z.infer<typeof CopyBudgetSchema>;

const TemplateMetaSchema = z
  .object({
    id: z.string().regex(/^tpl_[a-z0-9_]+$/),
    name: z.string().min(1),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    categoryKey: z.string().regex(/^[a-z][a-z0-9_]*$/),
    platformKeys: z.array(z.string()),
    locale: z.string(),
    status: z.enum(['draft', 'active', 'archived']),
    description: z.string().optional(),
  })
  .strict();

const SlotDefSchema = z
  .object({
    key: z.string().regex(/^main\.[a-z0-9_]+$/),
    role: SlotRoleSchema,
    name: z.string().min(1),
    required: z.boolean(),
    order: z.number().int().min(1),
    defaultRatio: z.enum(['1:1', '3:4', '2:3', '9:16']),
    copyBudget: CopyBudgetSchema,
    notes: z.string().optional(),
  })
  .strict();

export type SlotDef = z.infer<typeof SlotDefSchema>;

const ModuleDefSchema = z
  .object({
    key: z.string().regex(/^detail\.[a-z0-9_]+$/),
    role: ModuleRoleSchema,
    tier: z.enum(['core', 'conditional', 'optional']),
    name: z.string().min(1),
    defaultRatio: z.enum(['1:1', '3:4', '2:3', '9:16']),
    copyBudget: CopyBudgetSchema,
  })
  .strict();

export type ModuleDef = z.infer<typeof ModuleDefSchema>;

export const TemplateSchema = z
  .object({
    $schema: z.string().optional(),
    meta: TemplateMetaSchema,
    slots: z.array(SlotDefSchema).min(5),
    modules: z.array(ModuleDefSchema).min(16),
    guards: z.array(z.string().min(4)).min(3),
  })
  .strict()
  .superRefine((template, ctx) => {
    const slots = new Set<string>();
    for (const slot of template.slots) {
      if (slots.has(slot.role)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `模板图位角色重复：${slot.role}`,
          path: ['slots'],
        });
      }
      slots.add(slot.role);
    }
    for (const role of CORE_SLOTS) {
      if (!slots.has(role)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `模板缺少核心主图位 ${role}`,
          path: ['slots'],
        });
      }
    }
    const modules = new Set<string>();
    for (const module of template.modules) {
      if (modules.has(module.role)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `模板详情角色重复：${module.role}`,
          path: ['modules'],
        });
      }
      modules.add(module.role);
    }
    for (const role of CORE_MODULES) {
      if (!modules.has(role)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `模板缺少核心详情角色 ${role}`,
          path: ['modules'],
        });
      }
    }
  });

export type Template = z.infer<typeof TemplateSchema>;

export const PlatformRuleSchema = z
  .object({
    $schema: z.string().optional(),
    key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    name: z.string().min(1),
    version: z.string().regex(/^\d{4}-\d{2}$/),
    status: z.enum(['draft', 'active', 'archived']),
    mainImages: z
      .object({
        minCount: z.number().int().min(1).max(12),
        maxCount: z.number().int().min(1).max(12),
        ratio: z.array(z.string().regex(/^\d+:\d+$/)).min(1),
        minSize: z.number().int().min(500),
        whiteBgIndex: z.number().int().min(1).max(12).optional(),
        whiteBgRequired: z.boolean(),
        productFill: z.tuple([z.number().gt(0).max(1), z.number().gt(0).max(1)]).optional(),
        textAllowedOnMain: z.boolean(),
        textAllowedOnFirst: z.boolean(),
        preferredSlotOrder: z.array(SlotRoleSchema).min(5).optional(),
        allowedOptionalSlots: z.array(SlotRoleSchema).optional(),
      })
      .strict()
      .superRefine((main, ctx) => {
        if (main.maxCount < main.minCount) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'maxCount 不能小于 minCount',
            path: ['maxCount'],
          });
        }
        if (main.whiteBgIndex && main.whiteBgIndex > main.maxCount) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'whiteBgIndex 不能超过 maxCount',
            path: ['whiteBgIndex'],
          });
        }
      }),
    detail: z
      .object({
        width: z.number().int().min(600),
        ratio: z.array(z.string().regex(/^\d+:\d+$/)).min(1),
        maxModules: z.number().int().min(8).max(20),
        longImage: z.boolean(),
      })
      .strict(),
    copy: z
      .object({
        headlineMax: z.number().int().min(4),
        subheadMax: z.number().int().min(4),
        bulletMax: z.number().int().min(4),
        bannedWords: z.array(z.string()).min(1),
      })
      .strict(),
    notes: z.array(z.string()).min(1),
  })
  .strict();

export type PlatformRule = z.infer<typeof PlatformRuleSchema>;

export const ManifestCategorySchema = z
  .object({
    key: z.string().min(1),
    name: z.string().min(1),
    version: z.string().min(1),
    status: z.enum(['draft', 'active', 'archived']),
    maturity: z.enum(['deep', 'standard']),
    file: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    defaultDetailOrder: z.array(ModuleRoleSchema),
    screenRange: z.tuple([z.number().int(), z.number().int()]),
  })
  .strict();

export const ManifestTemplateSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    version: z.string().min(1),
    categoryKey: z.string().min(1),
    file: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const ManifestPlatformSchema = z
  .object({
    key: z.string().min(1),
    name: z.string().min(1),
    version: z.string().min(1),
    file: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const ManifestSchema = z
  .object({
    version: z.string().min(1),
    generatedAt: isoDateLike,
    categoryPacks: z.array(ManifestCategorySchema).min(1),
    templates: z.array(ManifestTemplateSchema).min(1),
    platformRules: z.array(ManifestPlatformSchema).min(1),
  })
  .strict();

export type Manifest = z.infer<typeof ManifestSchema>;
export type ManifestCategory = z.infer<typeof ManifestCategorySchema>;
export type ManifestTemplate = z.infer<typeof ManifestTemplateSchema>;
export type ManifestPlatform = z.infer<typeof ManifestPlatformSchema>;
