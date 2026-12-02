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

/**
 * 按 UTF-16 长度裁剪。
 *
 * `[...text].slice(0, max)` 按码点裁剪，遇到 emoji / 生僻字（代理对）时会比 zod 的
 * `.length` 更“宽”，裁剪后仍然超过上限，于是整个提示词请求被 400 拒绝。这里按码点
 * 逐个累加，保证结果既不超过 zod 上限，也不会留下半个代理对。
 */
function clipText(value: unknown, max: number): string {
  const text = String(value ?? '').trim();
  if (text.length <= max) return text;
  let out = '';
  for (const char of text) {
    if (out.length + char.length > max) break;
    out += char;
  }
  return out;
}

/**
 * 列表字段（氛围词 / 材质 / 构图 / 负面清单 / 统一约束）。
 *
 * 视觉风格页允许用户按顿号、逗号或换行拆条；拆完之后可能出现比 schema 下限更短的
 * 碎片（典型是模型把两条约束写成一个带换行的字符串）。碎片直接提交会让服务端以
 * “提示词请求不合法”拒绝整个请求，这里把它并回上一条，保持内容不丢失。
 */
function clipStringList(
  value: unknown,
  options: { maxItems: number; maxChars: number; minChars?: number },
): string[] | unknown {
  if (!Array.isArray(value)) return value;
  const minChars = options.minChars ?? 1;
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = clipText(item, options.maxChars);
    if (!text) continue;
    if (text.length < minChars && result.length) {
      result[result.length - 1] = clipText(`${result[result.length - 1]}，${text}`, options.maxChars);
      continue;
    }
    result.push(text);
    if (result.length >= options.maxItems) break;
  }
  return result;
}

/**
 * 提示词请求里的策略来自「可编辑」的视觉风格表单；这里只做格式修复：
 * 去空白、按 zod 的 UTF-16 长度裁剪、丢掉空条目、把过短碎片并回上一条。
 * 内容缺失不会在这里补造，交给 `promptStrategyIssues` 给出中文提示。
 */
export function normalizeStrategyRequest(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const source = input as Record<string, unknown>;
  const background = source.background && typeof source.background === 'object' && !Array.isArray(source.background)
    ? (source.background as Record<string, unknown>)
    : source.background;
  const palette = Array.isArray(source.palette)
    ? source.palette.slice(0, 6).map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        const color = item as Record<string, unknown>;
        return {
          name: clipText(color.name, 20) || '颜色',
          hex: typeof color.hex === 'string' ? color.hex.trim() : color.hex,
          role: color.role,
        };
      })
    : source.palette;
  const units = Array.isArray(source.units)
    ? source.units
        .slice(0, 100)
        .map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
          const unit = item as Record<string, unknown>;
          const unitKey = typeof unit.unitKey === 'string' ? unit.unitKey.trim() : '';
          if (!unitKey) return null;
          return {
            unitKey,
            role: typeof unit.role === 'string' ? unit.role.trim() : '',
            name: typeof unit.name === 'string' ? unit.name.trim() : '',
            // sellingPoint 服务端没有长度上限，不能裁剪，否则会和用户选中的卖点对不上。
            sellingPoint: String(unit.sellingPoint ?? '').trim(),
            focus: clipText(unit.focus, 80),
            proof: clipText(unit.proof, 120),
            rationale: clipText(unit.rationale, 160),
          };
        })
        .filter((unit): unit is NonNullable<typeof unit> => unit !== null)
    : source.units;
  return {
    source: source.source === 'rule' ? 'rule' : 'ai',
    rationale: clipText(source.rationale, 400),
    theme: clipText(source.theme, 60),
    mood: clipStringList(source.mood, { maxItems: 6, maxChars: 20 }),
    background: background && typeof background === 'object' && !Array.isArray(background)
      ? {
          hex: (background as Record<string, unknown>).hex,
          description: clipText((background as Record<string, unknown>).description, 120),
        }
      : background,
    palette,
    light: clipText(source.light, 160),
    materials: clipStringList(source.materials, { maxItems: 6, maxChars: 20 }),
    texture: clipText(source.texture, 160),
    composition: clipStringList(source.composition, { maxItems: 6, maxChars: 80, minChars: 2 }),
    avoid: clipStringList(source.avoid, { maxItems: 16, maxChars: 30 }),
    consistencyRules: clipStringList(source.consistencyRules, { maxItems: 8, maxChars: 120, minChars: 2 }),
    units,
  };
}

export interface PromptStrategyUnitMeta {
  unitKey: string;
  role: string;
  name: string;
}

/**
 * 提示词请求提交前的最后一道中文检查。
 *
 * 视觉策略是「可编辑」的，用户或模型都可能留下空字段；与其让服务端回一句
 * “提示词请求不合法”，不如在这里指出具体是哪一项、哪个图位，前端直接提示用户。
 */
export function promptStrategyIssues(input: unknown, expectedUnits: PromptStrategyUnitMeta[]): string[] {
  const strategy = normalizeStrategyRequest(input) as Record<string, unknown>;
  if (!strategy || typeof strategy !== 'object') return ['视觉策略为空，请先重新生成视觉策略'];
  const issues: string[] = [];
  const len = (value: unknown): number => String(value ?? '').trim().length;
  const field = (value: unknown): string => String(value ?? '').trim();
  const hex = /^#[0-9A-Fa-f]{6}$/;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

  if (len(strategy.theme) < 2) issues.push('视觉主题至少 2 个字');
  if (len(strategy.rationale) < 4) issues.push('“为什么这样定”至少 4 个字');
  if (list(strategy.mood).length < 2) issues.push('氛围词至少 2 个');
  const background = strategy.background && typeof strategy.background === 'object'
    ? (strategy.background as Record<string, unknown>)
    : null;
  if (!background || !hex.test(field(background.hex))) {
    issues.push('背景色必须是 #RRGGBB');
  } else if (len(background.description) < 2) {
    issues.push('背景材质至少 2 个字');
  }
  const palette = list(strategy.palette).filter(
    (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object',
  );
  if (palette.length < 3) {
    issues.push('主题配色至少 3 个颜色');
  } else {
    const badColor = palette.find((item) => !hex.test(field(item.hex)) || !field(item.role));
    if (badColor) issues.push('主题配色里存在不合法的颜色值或颜色角色');
    if (!palette.some((item) => item.role === 'primary')) issues.push('主题配色必须包含主色');
    if (!palette.some((item) => item.role === 'neutral')) issues.push('主题配色必须包含中性色');
  }
  if (len(strategy.light) < 4) issues.push('光线说明至少 4 个字');
  if (!list(strategy.materials).length) issues.push('材质至少 1 条');
  if (len(strategy.texture) < 2) issues.push('纹理/质感至少 2 个字');
  if (!list(strategy.composition).length) issues.push('构图原则至少 1 条');
  if (!list(strategy.avoid).length) issues.push('负面清单至少 1 条');
  if (!list(strategy.consistencyRules).length) issues.push('全图统一约束至少 1 条');

  const unitMap = new Map(
    list(strategy.units)
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item) => [field(item.unitKey), item]),
  );
  if (!unitMap.size) issues.push('图位策略为空，请重新生成视觉策略');
  for (const meta of expectedUnits) {
    const unit = unitMap.get(meta.unitKey);
    if (!unit) {
      issues.push(`视觉策略缺少图位「${meta.name || meta.unitKey}」，请返回视觉风格页重新生成`);
      continue;
    }
    if (!field(unit.role) || !field(unit.name)) {
      issues.push(`图位「${meta.name || meta.unitKey}」缺少角色或名称，请返回视觉风格页重新生成`);
    }
    if (len(unit.sellingPoint) < 1) issues.push(`图位「${meta.name || meta.unitKey}」没有选择卖点`);
    if (len(unit.focus) < 2) issues.push(`图位「${meta.name || meta.unitKey}」的具体讲什么至少 2 个字`);
    if (len(unit.proof) < 2) issues.push(`图位「${meta.name || meta.unitKey}」的证明方式至少 2 个字`);
    if (len(unit.rationale) < 2) issues.push(`图位「${meta.name || meta.unitKey}」的为什么这样拍至少 2 个字`);
  }
  return issues;
}

const PROMPT_FIELD_LABELS: Record<string, string> = {
  brief: '商品信息',
  'brief.name': '商品名称',
  'brief.categoryKey': '商品品类',
  'brief.platformKey': '平台',
  'brief.images': '商品图',
  'brief.imageCount': '商品图数量',
  templateId: '模板版本',
  selectedSellingPoints: '已选卖点',
  'selectedSellingPoints.text': '卖点文案',
  'selectedSellingPoints.dimensionKey': '卖点维度',
  'selectedSellingPoints.evidenceIds': '卖点参考图',
  strategy: '视觉策略',
  'strategy.theme': '视觉主题',
  'strategy.rationale': '视觉策略说明',
  'strategy.mood': '氛围词',
  'strategy.background': '背景',
  'strategy.palette': '主题配色',
  'strategy.light': '光线',
  'strategy.materials': '材质',
  'strategy.texture': '纹理/质感',
  'strategy.composition': '构图原则',
  'strategy.avoid': '负面清单',
  'strategy.consistencyRules': '全图统一约束',
  'strategy.units': '图位策略',
  unitKeys: '参与生成的图位',
  existingContents: '已有提示词',
  textMode: '文案模式',
};

/** zod 的英文报错翻成中文；匹配不到时保留原文，便于排查。 */
function humanizeIssueMessage(message: string): string {
  const rules: Array<[RegExp, (match: RegExpMatchArray) => string]> = [
    [/^Required$/, () => '不能为空'],
    [/^String must contain at least (\d+) character\(s\)$/, (match) => `至少 ${match[1]} 个字`],
    [/^String must contain at most (\d+) character\(s\)$/, (match) => `最多 ${match[1]} 个字`],
    [/^Array must contain at least (\d+) element\(s\)$/, (match) => `至少 ${match[1]} 项`],
    [/^Array must contain at most (\d+) element\(s\)$/, (match) => `最多 ${match[1]} 项`],
    [/^Number must be greater than or equal to (\d+)$/, (match) => `不能小于 ${match[1]}`],
    [/^Invalid enum value/i, () => '选项不合法'],
    [/^Expected .*received/i, () => '格式不正确'],
    [/^Invalid input/i, () => '内容不合法'],
  ];
  for (const [pattern, build] of rules) {
    const match = message.match(pattern);
    if (match) return build(match);
  }
  return message;
}

/** 把 zod 的英文字段路径翻成用户能看懂的提示词请求错误。 */
export function describePromptIssues(
  issues: Array<{ path: PropertyKey[]; message: string }>,
): string[] {
  return issues.map((issue) => {
    const path = issue.path.map((part) => String(part)).join('.');
    const base = path.replace(/\.\d+/g, '');
    const label = PROMPT_FIELD_LABELS[path] ?? PROMPT_FIELD_LABELS[base] ?? path ?? '请求';
    return `${label}：${humanizeIssueMessage(issue.message)}`;
  });
}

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
  // 前端会先做一次字段裁剪；这里再兜底一次，避免用户在视觉风格页改出超长文本后
  // 整个请求被 400 拒绝（提示词请求不合法）。AI 生成侧仍然走严格的 VisualStrategySchema。
  strategy: z.preprocess(normalizeStrategyRequest, VisualStrategySchema),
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
