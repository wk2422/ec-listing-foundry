/**
 * 新工作流契约：
 *
 * 商品输入（图文描述） → AI 卖点 → AI 视觉策略 → AI 每张图的画面内容 → 固定格式提示词。
 *
 * 这里不再有事实表、事实缺口、事实推断或事实证据编号。
 */
import { z } from 'zod';

export const ImageRoleSchema = z.enum(['front', 'angle45', 'detail', 'scene', 'gallery']);
export type ImageRole = z.infer<typeof ImageRoleSchema>;

export const ImageRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  role: ImageRoleSchema,
});
export type ImageRef = z.infer<typeof ImageRefSchema>;

/** 商品输入：用户填写的基础信息 + AI 识图生成、用户可改写的商品描述。 */
export const ProductBriefSchema = z.object({
  name: z.string().min(1),
  categoryKey: z.string().min(1),
  platformKey: z.string().min(1),
  priceMode: z.enum(['none', 'provided']).default('none'),
  priceText: z.string().default(''),
  promoText: z.string().default(''),
  description: z.string().default(''),
  stylePreference: z.string().default(''),
  imageCount: z.number().int().nonnegative().default(0),
  images: z.array(ImageRefSchema).default([]),
});
export type ProductBrief = z.infer<typeof ProductBriefSchema>;

export const DescribeRequestSchema = z.object({
  product: z.object({
    name: z.string().min(1),
    // AI 识图只强制商品名 + 图片；品类/平台未选时用中性描述，不阻断识图。
    categoryKey: z.string().default(''),
    platformKey: z.string().default(''),
  }),
  images: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        role: ImageRoleSchema,
        dataUrl: z.string().min(1),
      }),
    )
    .min(1)
    .max(8),
});
export type DescribeRequest = z.infer<typeof DescribeRequestSchema>;

export const SellingCandidateSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  dimensionKey: z.string().min(1),
  dimensionName: z.string().min(1),
  /** 只引用商品图编号；没有图片依据时为空。 */
  evidenceIds: z.array(z.string()),
  confidence: z.number().min(0).max(1),
  risk: z.enum(['none', 'no_evidence']),
  source: z.enum(['rule', 'ai', 'user']).default('ai'),
  selected: z.boolean().default(false),
  sort: z.number().int().nonnegative(),
});
export type SellingCandidate = z.infer<typeof SellingCandidateSchema>;

export const SellingRequestSchema = z.object({
  brief: ProductBriefSchema,
  /** 重新生成批次号，用于让模型换角度。 */
  variation: z.number().int().min(0).max(100).default(0),
  /** 上一批卖点，重新生成时避免重复。 */
  excludeTexts: z.array(z.string().min(1)).max(20).default([]),
});
export type SellingRequest = z.infer<typeof SellingRequestSchema>;

export const SelectedSellingPointSchema = z.object({
  text: z.string().min(1),
  dimensionKey: z.string().min(1),
  evidenceIds: z.array(z.string()).default([]),
});
export type SelectedSellingPoint = z.infer<typeof SelectedSellingPointSchema>;

const HexSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, '颜色必须是 #RRGGBB');

export const VisualStrategyUnitSchema = z
  .object({
    unitKey: z.string().min(1),
    role: z.string().min(1),
    name: z.string().min(1),
    sellingPoint: z.string().min(1),
    focus: z.string().min(2).max(80),
    proof: z.string().min(2).max(120),
    rationale: z.string().min(2).max(160),
  })
  .strict();
export type VisualStrategyUnit = z.infer<typeof VisualStrategyUnitSchema>;

export const VisualStrategySchema = z
  .object({
    source: z.enum(['ai', 'rule']).default('ai'),
    rationale: z.string().min(4).max(400),
    theme: z.string().min(2).max(60),
    mood: z.array(z.string().min(1)).min(2).max(6),
    background: z.object({
      hex: HexSchema,
      description: z.string().min(2).max(120),
    }),
    palette: z
      .array(
        z.object({
          name: z.string().min(1).max(20),
          hex: HexSchema,
          role: z.enum(['primary', 'secondary', 'accent', 'neutral']),
        }),
      )
      .min(3)
      .max(6),
    light: z.string().min(4).max(160),
    materials: z.array(z.string().min(1).max(20)).min(1).max(6),
    texture: z.string().min(2).max(160),
    composition: z.array(z.string().min(2).max(80)).min(1).max(6),
    avoid: z.array(z.string().min(1).max(30)).min(1).max(16),
    consistencyRules: z.array(z.string().min(2).max(120)).min(1).max(8),
    units: z.array(VisualStrategyUnitSchema).min(1),
  })
  .strict();
export type VisualStrategy = z.infer<typeof VisualStrategySchema>;

export const PromptContentSchema = z
  .object({
    unitKey: z.string().min(1),
    subject: z.string().min(4).max(120),
    scene: z.string().max(100).default(''),
    props: z.string().max(80).default(''),
    angle: z.string().min(2).max(60),
    light: z.string().min(2).max(120),
    materialEmphasis: z.string().max(120).default(''),
    extraAvoid: z.array(z.string().min(1).max(30)).max(8).default([]),
    rationale: z.string().min(2).max(160),
  })
  .strict();
export type PromptContent = z.infer<typeof PromptContentSchema>;

export const StrategyRequestSchema = z.object({
  brief: ProductBriefSchema,
  templateId: z.string().min(1),
  subCategory: z.string().optional(),
  selectedSellingPoints: z.array(SelectedSellingPointSchema).min(1).max(6),
});
export type StrategyRequest = z.infer<typeof StrategyRequestSchema>;

export const PromptRequestSchema = z.object({
  brief: ProductBriefSchema,
  templateId: z.string().min(1),
  subCategory: z.string().optional(),
  selectedSellingPoints: z.array(SelectedSellingPointSchema).min(1).max(6),
  strategy: VisualStrategySchema,
  /** 只重写这些图位；为空时重写全部。 */
  unitKeys: z.array(z.string().min(1)).max(50).optional(),
  /** 单张重写时，保留其它图位已生成的内容。 */
  existingContents: z.array(PromptContentSchema).max(50).optional(),
  /** overlay = 只出摄影底图；baked = 文案写进生图提示词。 */
  textMode: z.enum(['overlay', 'baked']).default('overlay'),
});
export type PromptRequest = z.infer<typeof PromptRequestSchema>;

export const RuleDraftRequestSchema = z.object({
  brief: ProductBriefSchema,
  templateId: z.string().min(1),
  subCategory: z.string().optional(),
  selectedSellingPoints: z.array(SelectedSellingPointSchema).min(1).max(6),
  /** 只生成这些图位的规则草稿；为空时生成全部图位。 */
  unitKeys: z.array(z.string().min(1)).max(50).optional(),
  /** overlay = 只出摄影底图；baked = 文案写进生图提示词。 */
  textMode: z.enum(['overlay', 'baked']).default('overlay'),
});
export type RuleDraftRequest = z.infer<typeof RuleDraftRequestSchema>;

/** 结果页「重新生成营销文案」：只重跑文案包，不影响已生成的策略与提示词。 */
export const MarketingRequestSchema = z.object({
  brief: ProductBriefSchema,
  selectedSellingPoints: z.array(SelectedSellingPointSchema).min(1).max(6),
  subCategory: z.string().optional(),
  /** 优先使用视觉策略里各图位选中的卖点，保持与首次编译一致。 */
  selling: z.array(z.string().min(1)).max(20).optional(),
  /** 有落库套图时同步回写营销文案，保证历史记录一致。 */
  suiteId: z.string().min(1).optional(),
});
export type MarketingRequest = z.infer<typeof MarketingRequestSchema>;

export const GateIssueSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
});
export type GateIssue = z.infer<typeof GateIssueSchema>;

export const GateResultSchema = z.object({
  ok: z.boolean(),
  hard: z.array(GateIssueSchema),
  soft: z.array(GateIssueSchema),
});
export type GateResult = z.infer<typeof GateResultSchema>;

export const ImageUploadSchema = z.object({
  name: z.string().min(1),
  dataUrl: z.string().min(1),
});
export type ImageUpload = z.infer<typeof ImageUploadSchema>;

export const GenerateRequestSchema = z.object({
  productName: z.string().min(1),
  suiteId: z.string().optional(),
  referenceImages: z.array(z.string()).optional(),
  /** 开发期本次生成范围；生产环境会忽略。 */
  limits: z
    .object({
      maxMain: z.number().int().positive().max(100).optional(),
      maxDetail: z.number().int().positive().max(100).optional(),
    })
    .optional(),
  /** 用户勾选参与生成的图位；不传则按开发数量/生产全量。 */
  selectedUnitKeys: z.array(z.string().min(1)).max(100).optional(),
  /** 图位确认页「是否输出高清图片」；仅适配支持高清尺寸映射的生图提供方。 */
  hdImages: z.boolean().optional().default(false),
  compiled: z
    .object({
      globalVisual: z.object({
        backgroundHex: z.string().min(1),
        palette: z.array(z.object({ name: z.string(), hex: z.string(), role: z.string() })),
      }),
      prompts: z.array(
        z.object({
          unitKey: z.string().min(1),
          kind: z.enum(['main', 'detail']),
          role: z.string(),
          name: z.string(),
          ratio: z.string(),
          promptHash: z.string(),
          prompt: z.string(),
          negativePrompt: z.string(),
          textMode: z.enum(['overlay', 'baked']).default('overlay'),
        }),
      ),
    })
    .passthrough(),
});
export type GenerateRequest = z.infer<typeof GenerateRequestSchema>;

export const ExportMarketingSchema = z.object({
  title: z.string().default(''),
  shortDescription: z.string().default(''),
  bullets: z.array(z.string()).default([]),
  detailIntro: z.string().default(''),
  keywords: z.array(z.string()).default([]),
  promo: z.string().optional(),
  tone: z.string().default(''),
  compliance: z
    .object({
      flags: z.array(z.string()).default([]),
      rewritten: z.array(z.string()).default([]),
    })
    .optional(),
});
export type ExportMarketing = z.infer<typeof ExportMarketingSchema>;

export const ExportRequestSchema = z.object({
  productName: z.string().min(1),
  files: z
    .array(
      z.object({
        unitKey: z.string().min(1),
        name: z.string().min(1),
        kind: z.enum(['main', 'detail']),
        image: z.string().min(1),
        prompt: z.string().optional(),
      }),
    )
    .min(1)
    .max(60),
  /** 整套导出时一并打包营销文案。 */
  marketing: ExportMarketingSchema.optional(),
});
export type ExportRequest = z.infer<typeof ExportRequestSchema>;

const ComposeHexSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, '颜色必须是 #RRGGBB');
const ComposeFontSchema = z.enum(['sans', 'serif', 'kai', 'rounded', 'mono', 'display']);

/** 合成层坐标统一用 0–1 相对画布的比例，保证不同比例复用同一套排版。 */
export const ComposeTextBlockSchema = z.object({
  type: z.literal('text'),
  id: z.string().min(1).max(60),
  x: z.number().min(-0.5).max(1.5).default(0.06),
  y: z.number().min(-0.5).max(1.5).default(0.1),
  width: z.number().min(0.02).max(1.5).default(0.6),
  text: z.string().max(400).default(''),
  fontFamily: ComposeFontSchema.default('sans'),
  fontSize: z.number().min(8).max(200).default(28),
  fontWeight: z.number().int().min(300).max(900).default(500),
  color: ComposeHexSchema.default('#374151'),
  align: z.enum(['left', 'center', 'right']).default('left'),
  lineHeight: z.number().min(1).max(3).default(1.35),
});
export type ComposeTextBlock = z.infer<typeof ComposeTextBlockSchema>;

export const ComposeRectBlockSchema = z.object({
  type: z.literal('rect'),
  id: z.string().min(1).max(60),
  x: z.number().min(-0.5).max(1.5).default(0),
  y: z.number().min(-0.5).max(1.5).default(0.7),
  width: z.number().min(0.02).max(1.5).default(1),
  height: z.number().min(0.02).max(1.5).default(0.3),
  fill: ComposeHexSchema.default('#ffffff'),
  opacity: z.number().min(0).max(1).default(0.86),
  radius: z.number().min(0).max(120).default(0),
});
export type ComposeRectBlock = z.infer<typeof ComposeRectBlockSchema>;

export const ComposeTableBlockSchema = z.object({
  type: z.literal('table'),
  id: z.string().min(1).max(60),
  x: z.number().min(-0.5).max(1.5).default(0.08),
  y: z.number().min(-0.5).max(1.5).default(0.2),
  width: z.number().min(0.05).max(1.5).default(0.6),
  rows: z.array(z.array(z.string().max(40)).max(6)).min(1).max(12),
  header: z.boolean().default(true),
  fontSize: z.number().min(8).max(120).default(20),
  color: ComposeHexSchema.default('#111827'),
  borderColor: ComposeHexSchema.default('#d1d5db'),
  fill: ComposeHexSchema.default('#ffffff'),
  opacity: z.number().min(0).max(1).default(0.9),
});
export type ComposeTableBlock = z.infer<typeof ComposeTableBlockSchema>;

export const ComposeBlockSchema = z.discriminatedUnion('type', [
  ComposeTextBlockSchema,
  ComposeRectBlockSchema,
  ComposeTableBlockSchema,
]);
export type ComposeBlock = z.infer<typeof ComposeBlockSchema>;

export const ComposeLayoutSchema = z.object({
  ratio: z.string().min(1).max(10).default('1:1'),
  blocks: z.array(ComposeBlockSchema).max(40).default([]),
});
export type ComposeLayout = z.infer<typeof ComposeLayoutSchema>;

export const ComposeRequestSchema = z.object({
  image: z.string().min(1),
  copy: z.object({
    unitKey: z.string().min(1),
    kind: z.enum(['main', 'detail']),
    role: z.string(),
    name: z.string(),
    headline: z.string(),
    subhead: z.string(),
    bullets: z.array(z.string()),
    cta: z.string().default(''),
    price: z.string().optional(),
  }),
  globalVisual: z.object({
    backgroundHex: z.string(),
    background: z.string(),
    palette: z.array(z.object({ name: z.string(), hex: z.string(), role: z.string() })),
    light: z.string(),
    mood: z.array(z.string()),
    composition: z.array(z.string()),
    materials: z.array(z.string()),
    texture: z.string(),
    typography: z.object({ title: z.string(), body: z.string(), titleWeight: z.number() }),
    avoid: z.array(z.string()),
  }),
  /** 画布比例；不传时退回 1:1。 */
  ratio: z.string().min(1).max(10).optional(),
  /** 可编辑的文案层排版；不传时使用旧的固定底部文案带。 */
  layout: ComposeLayoutSchema.optional(),
});
export type ComposeRequest = z.infer<typeof ComposeRequestSchema>;
