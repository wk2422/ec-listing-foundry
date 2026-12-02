import { z } from 'zod';

import { findBannedTerms, mentionsTextToRender } from '../compile/compliance.js';
import type { CategoryPack, PlatformRule, Template } from '../data/schemas.js';
import type { ResolvedPlan } from '../plan/resolve.js';
import {
  PromptContentSchema,
  VisualStrategySchema,
  VisualStrategyUnitSchema,
  type ProductBrief,
  type PromptContent,
  type SelectedSellingPoint,
  type VisualStrategy,
} from '../workflow/schemas.js';
import { safeParseObject } from './json.js';
import type { LlmProvider } from './types.js';

export const STRATEGY_TEMPERATURE = 0.55;
export const PROMPT_CONTENT_TEMPERATURE = 0.6;

export class LlmStrategyError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[] = []) {
    super(issues.length ? `${message}: ${issues.join('; ')}` : message);
    this.name = 'LlmStrategyError';
    this.issues = issues;
  }
}

export interface StrategyGenerationInput {
  brief: ProductBrief;
  selling: SelectedSellingPoint[];
  pack: CategoryPack;
  platform: PlatformRule;
  template: Template;
  plan: ResolvedPlan;
}

export interface PromptGenerationInput extends StrategyGenerationInput {
  strategy: VisualStrategy;
  unitKeys?: string[];
  existingContents?: PromptContent[];
}

interface UnitMeta {
  unitKey: string;
  kind: 'main' | 'detail';
  role: string;
  name: string;
  ratio: string;
}

function unitMetas(plan: ResolvedPlan): UnitMeta[] {
  return [
    ...plan.main.order.map((slot) => ({
      unitKey: slot.key,
      kind: 'main' as const,
      role: slot.role,
      name: slot.name,
      ratio: slot.ratio,
    })),
    ...plan.detail.order.map((screen) => ({
      unitKey: screen.key,
      kind: 'detail' as const,
      role: screen.role,
      name: screen.name,
      ratio: screen.ratio,
    })),
  ];
}

function formatZod(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const label = issue.path.join('.') || '<root>';
    if (issue.code === 'invalid_type' && issue.received === 'undefined') {
      return `${label}: 缺少字段`;
    }
    return `${label}: ${issue.message}`;
  });
}

function normalize(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
}

function allStrategyText(strategy: VisualStrategy): string {
  // 只校验会进入正面提示词的描述；rationale、avoid、consistencyRules 是解释或负向约束，
  // 里面出现“认证/检测/文字”等词不代表在宣称，不能当违规。
  return [
    strategy.theme,
    strategy.mood.join('、'),
    strategy.background.description,
    strategy.light,
    strategy.materials.join('、'),
    strategy.texture,
    strategy.composition.join('、'),
    ...strategy.units.flatMap((unit) => [unit.sellingPoint, unit.focus, unit.proof]),
  ].join('\n');
}

const PRICE_RE = /[¥￥]\s?\d|\d[\d,.]*\s?元|折扣|原价|到手价|促销价/;
const CERT_RE = /认证|检测报告|专利|备案|食品级|医用级|零甲醛|绝对安全/;

function validateStrategy(
  strategy: VisualStrategy,
  input: StrategyGenerationInput,
  metas: UnitMeta[],
): void {
  const issues: string[] = [];
  const expected = metas.map((meta) => meta.unitKey);
  const actual = strategy.units.map((unit) => unit.unitKey);
  const missing = expected.filter((key) => !actual.includes(key));
  const extra = actual.filter((key) => !expected.includes(key));
  const duplicated = actual.filter((key, index) => actual.indexOf(key) !== index);
  if (missing.length) issues.push(`缺少图位：${missing.join(', ')}`);
  if (extra.length) issues.push(`多出图位：${extra.join(', ')}`);
  if (duplicated.length) issues.push(`图位重复：${[...new Set(duplicated)].join(', ')}`);

  const selected = new Set(input.selling.map((point) => normalize(point.text)));
  const used = strategy.units.map((unit) => normalize(unit.sellingPoint));
  const unknown = strategy.units
    .filter((unit) => !selected.has(normalize(unit.sellingPoint)))
    .map((unit) => unit.sellingPoint);
  if (unknown.length) issues.push(`卖点不在用户选中范围内：${[...new Set(unknown)].join(' / ')}`);
  if (input.selling.length >= strategy.units.length && new Set(used).size !== used.length) {
    issues.push('卖点重复分配；图位数不超过卖点数时，每个图位必须讲不同卖点');
  }

  if (new Set(strategy.palette.map((item) => item.hex.toUpperCase())).size !== strategy.palette.length) {
    issues.push('色板存在重复色值');
  }
  if (!strategy.palette.some((item) => item.role === 'primary')) issues.push('色板缺少主色');
  if (!strategy.palette.some((item) => item.role === 'neutral')) issues.push('色板缺少中性色');

  const text = allStrategyText(strategy);
  const banned = [...input.pack.compliance.bannedClaims, ...input.platform.copy.bannedWords];
  const hitBanned = findBannedTerms(text, banned);
  if (hitBanned.length) issues.push(`命中禁用词：${hitBanned.join('、')}`);

  if (input.brief.priceMode === 'none' && PRICE_RE.test(text)) {
    issues.push('未提供价格，策略里不能出现价格或促销词');
  }
  if (CERT_RE.test(text) && !CERT_RE.test(input.brief.description)) {
    issues.push('策略里出现认证/检测类表述，但商品描述没有提供');
  }
  if (mentionsTextToRender(strategy.theme + strategy.rationale)) {
    issues.push('策略主题或理由里不要描述文字/水印/logo');
  }
  if (issues.length) throw new LlmStrategyError('视觉策略校验失败', issues);
}

function strategyContext(input: StrategyGenerationInput): string {
  const { brief, pack, platform, template } = input;
  const sellingLines = input.selling.map((point, index) => `${index + 1}. ${point.text}`).join('\n');
  const decisionLines = pack.decisionPath
    .map((step) => `${step.step}. ${step.question}（权重 ${step.weight}）`)
    .join('\n');
  const dimensionLines = pack.sellingDimensions
    .map((dimension) => `- ${dimension.name}：${dimension.question}`)
    .join('\n');
  return `商品名称：${brief.name}
品类：${pack.name}（${pack.key}）
平台：${platform.name}（${platform.key}）
价格：${brief.priceMode === 'provided' ? brief.priceText : '未提供（禁止出现价格、折扣、原价、到手价）'}
风格偏好：${brief.stylePreference || '（未指定，由你根据商品、品类和平台判断）'}

商品描述（AI 识图 + 用户改写，优先级最高）：
${brief.description || '（用户没有填写描述；只写图片和品类常识能支撑的内容）'}

用户选中的卖点（按优先级）：
${sellingLines}

品类购买决策路径：
${decisionLines}

品类常见卖点维度：
${dimensionLines}

平台硬规则：
- 主图数量 ${platform.mainImages.minCount}–${platform.mainImages.maxCount} 张，比例 ${platform.mainImages.ratio.join(' / ')}。
- ${platform.mainImages.whiteBgRequired ? `第 ${platform.mainImages.whiteBgIndex ?? 1} 张必须是纯白底。` : '平台不强制白底。'}
- 主图文字：${platform.mainImages.textAllowedOnMain ? '平台允许文字，但本次底图仍然不生成文字。' : '平台不允许主图文字。'}
- 禁用词：${platform.copy.bannedWords.join('、')}。

品类合规红线：
- 禁用宣称：${pack.compliance.bannedClaims.join('、')}。
- 没有依据不能写：${pack.compliance.forbiddenWithoutEvidence.join('、')}。

模板护栏：
${template.guards.map((guard) => `- ${guard}`).join('\n')}`;
}

function unitLines(metas: UnitMeta[]): string {
  return metas
    .map(
      (meta, index) =>
        `${index + 1}. ${meta.unitKey}（${meta.kind}/${meta.role} ${meta.name}，比例 ${meta.ratio}）`,
    )
    .join('\n');
}

function strategyPrompt(input: StrategyGenerationInput, metas: UnitMeta[]): string {
  return `${strategyContext(input)}

请输出一套完整视觉策略，规则：
- 只输出 JSON，不要输出解释或 Markdown。
- units 必须与下面图位一一对应，不能多、不能少、不能重复：
${unitLines(metas)}
- 每个图位只讲一个卖点；sellingPoint 必须原样来自“用户选中的卖点”。图位数不超过卖点数时，不能重复卖点。
- 视觉主题要具体，能从商品描述里找到依据；不要写“高级感、极致、完美”这类空话。
- 色板 3–6 个颜色，必须包含主色和中性色；背景色必须出现在色板里；色值用 #RRGGBB。
- 所有图位共享同一套背景、光源方向、色板和材质基调；单张图不能另起一套风格。
- 光线要写清方向、软硬、色温倾向；材质要写真实材质，不要凭空发明。
- avoid 写这套图不能出现的东西；consistencyRules 写所有图必须共享的规则。
- 白底图位（role=packshot）按“商品抠图”理解：只写抠图后的主体、构图和纯白背景，不写台面、道具、布光故事，也不要把白底图当成实拍场景。
- 不得编造认证、检测、参数、功效、产地、价格；商品描述没有的具体数值不要写。
- 底图不生成任何文字、水印、logo、标签、促销角标。

输出 JSON 结构：
{
  "rationale": "为什么这套视觉适合这个商品、平台和卖点",
  "theme": "一句话视觉主题",
  "mood": ["氛围词1", "氛围词2", "氛围词3"],
  "background": { "hex": "#RRGGBB", "description": "背景材质与颜色" },
  "palette": [
    { "name": "颜色名", "hex": "#RRGGBB", "role": "primary" },
    { "name": "颜色名", "hex": "#RRGGBB", "role": "neutral" }
  ],
  "light": "光线方向、软硬、色温、阴影",
  "materials": ["真实材质1", "真实材质2"],
  "texture": "纹理与质感要求",
  "composition": ["构图原则1", "构图原则2"],
  "avoid": ["不能出现的东西1", "不能出现的东西2"],
  "consistencyRules": ["所有图共享的规则1", "所有图共享的规则2"],
  "units": [
    {
      "unitKey": "图位 key",
      "role": "图位角色",
      "name": "图位名",
      "sellingPoint": "必须原样来自用户选中的卖点",
      "focus": "这张图具体讲什么",
      "proof": "用什么画面证明这个卖点",
      "rationale": "为什么这样拍"
    }
  ]
}`;
}

function retryMessage(issues: string[]): string {
  return `上次输出未通过校验：${issues.join('；')}。请修正后只输出完整 JSON，不要解释或 Markdown。`;
}

function isEmptyObject(value: unknown): boolean {
  return !value
    || typeof value !== 'object'
    || Array.isArray(value)
    || Object.keys(value as Record<string, unknown>).length === 0;
}

function looksLikeStrategy(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return ['rationale', 'theme', 'palette', 'units'].some((key) => key in obj);
}

function rawForRetry(text: string, raw: unknown): string {
  return text.trim() || JSON.stringify(raw ?? {});
}

/** 模型偶尔多写几条氛围/避免项，截断到 schema 上限，不因为“多写一条”整轮失败。 */
function normalizeStrategyRaw(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  const caps: Record<string, { items: number; chars?: number }> = {
    mood: { items: 6, chars: 20 },
    palette: { items: 6 },
    materials: { items: 6, chars: 20 },
    composition: { items: 6, chars: 80 },
    avoid: { items: 16, chars: 30 },
    consistencyRules: { items: 8, chars: 120 },
  };
  for (const [key, cap] of Object.entries(caps)) {
    if (!Array.isArray(obj[key])) continue;
    obj[key] = obj[key].slice(0, cap.items).map((item) => (
      typeof item === 'string' && cap.chars ? item.slice(0, cap.chars) : item
    ));
  }
  return obj;
}

function normalizePromptRaw(raw: unknown): unknown {
  const units = (raw as { units?: unknown })?.units;
  if (!Array.isArray(units)) return raw;
  return {
    ...(raw as Record<string, unknown>),
    units: units.map((unit) => {
      if (!unit || typeof unit !== 'object' || Array.isArray(unit)) return unit;
      const item = { ...(unit as Record<string, unknown>) };
      const limits: Record<string, number> = {
        subject: 120,
        scene: 100,
        props: 80,
        angle: 60,
        light: 120,
        materialEmphasis: 120,
        rationale: 160,
      };
      for (const [key, max] of Object.entries(limits)) {
        if (typeof item[key] === 'string') item[key] = (item[key] as string).slice(0, max);
      }
      if (Array.isArray(item.extraAvoid)) {
        item.extraAvoid = item.extraAvoid.slice(0, 8).map((value) => (
          typeof value === 'string' ? value.slice(0, 30) : value
        ));
      }
      return item;
    }),
  };
}

/** 用真实 LLM 生成整套视觉策略；格式/校验失败时带着错误重试一次，仍失败则抛出。 */
export async function generateVisualStrategy(
  provider: LlmProvider,
  input: StrategyGenerationInput,
): Promise<VisualStrategy> {
  const metas = unitMetas(input.plan);
  const baseMessages = [{ role: 'user' as const, content: strategyPrompt(input, metas) }];
  let lastError: LlmStrategyError | null = null;
  let priorRaw = '';

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await provider.chat({
      system:
        '你是电商视觉策略师。你要根据商品描述、卖点、品类知识和平台规则，给出一套可执行的整包视觉策略。只输出 JSON，不编造商品信息。',
      messages:
        attempt === 0
          ? baseMessages
          : priorRaw
            ? [
                ...baseMessages,
                { role: 'assistant' as const, content: priorRaw },
                { role: 'user' as const, content: retryMessage(lastError?.issues ?? []) },
              ]
            : [
                ...baseMessages,
                {
                  role: 'user' as const,
                  content: `${retryMessage(lastError?.issues ?? [])} 上次响应为空，请直接输出完整 JSON 对象。`,
                },
              ],
      temperature: STRATEGY_TEMPERATURE,
      maxTokens: 10000,
      json: true,
    });

    const raw = result.json ?? safeParseObject(result.text);
    if (isEmptyObject(raw) || !looksLikeStrategy(raw)) {
      lastError = new LlmStrategyError('视觉策略格式不合法', [
        isEmptyObject(raw)
          ? '模型没有返回 JSON 对象（响应可能为空、被截断，或该模型不支持 response_format）'
          : '模型返回的 JSON 不是视觉策略（缺少 rationale / theme / palette / units）',
      ]);
      priorRaw = result.text.trim();
      continue;
    }
    try {
      const parsed = VisualStrategySchema.parse(normalizeStrategyRaw(raw));
      validateStrategy(parsed, input, metas);
      return { ...parsed, source: 'ai' };
    } catch (error) {
      if (error instanceof z.ZodError) {
        lastError = new LlmStrategyError('视觉策略格式不合法', formatZod(error));
      } else if (error instanceof LlmStrategyError) {
        lastError = error;
      } else {
        throw error;
      }
      priorRaw = rawForRetry(result.text, raw);
    }
  }

  throw lastError ?? new LlmStrategyError('视觉策略生成失败');
}

const GlobalStrategySchema = VisualStrategySchema.omit({ units: true });

function globalStrategyPrompt(input: StrategyGenerationInput): string {
  return `${strategyContext(input)}

请只输出全局视觉策略，不要输出 units。规则：
- 只输出 JSON，不要输出解释或 Markdown。
- 视觉主题要具体，能从商品描述里找到依据；不要写“高级感、极致、完美”这类空话。
- 色板 3–6 个颜色，必须包含主色和中性色；背景色必须出现在色板里；色值用 #RRGGBB。
- 光线要写清方向、软硬、色温倾向；材质要写真实材质，不要凭空发明。
- avoid 写这套图不能出现的东西；consistencyRules 写所有图必须共享的规则。
- 不得编造认证、检测、参数、功效、产地、价格；商品描述没有的具体数值不要写。
- 底图不生成任何文字、水印、logo、标签、促销角标。

输出 JSON 结构：
{
  "rationale": "为什么这套视觉适合这个商品、平台和卖点",
  "theme": "一句话视觉主题",
  "mood": ["氛围词1", "氛围词2"],
  "background": { "hex": "#RRGGBB", "description": "背景材质与颜色" },
  "palette": [
    { "name": "颜色名", "hex": "#RRGGBB", "role": "primary" },
    { "name": "颜色名", "hex": "#RRGGBB", "role": "neutral" }
  ],
  "light": "光线方向、软硬、色温、阴影",
  "materials": ["真实材质1", "真实材质2"],
  "texture": "纹理与质感要求",
  "composition": ["构图原则1", "构图原则2"],
  "avoid": ["不能出现的东西1"],
  "consistencyRules": ["所有图共享的规则1"]
}`;
}

function unitStrategyPrompt(
  input: StrategyGenerationInput,
  global: Omit<VisualStrategy, 'units'>,
  metas: UnitMeta[],
): string {
  return `${strategyContext(input)}

已确认的全局视觉策略：
${JSON.stringify(global)}

需要写策略的图位：
${unitLines(metas)}

请为这些图位输出 units 数组，规则：
- 只输出 JSON，不要输出解释或 Markdown。
- units 必须与上面图位一一对应，不能多、不能少、不能重复。
- 每个图位只讲一个卖点；sellingPoint 必须原样来自“用户选中的卖点”。图位数不超过卖点数时，不能重复卖点。
- focus、proof、rationale 要具体，能对应到商品描述；不要写空话。
- 白底图位（role=packshot）按“商品抠图”理解：不写台面、道具、布光故事。

输出 JSON 结构：
{
  "units": [
    {
      "unitKey": "图位 key",
      "role": "图位角色",
      "name": "图位名",
      "sellingPoint": "必须原样来自用户选中的卖点",
      "focus": "这张图具体讲什么",
      "proof": "用什么画面证明这个卖点",
      "rationale": "为什么这样拍"
    }
  ]
}`;
}

export type StrategyPartialEvent =
  | { type: 'global'; strategy: Omit<VisualStrategy, 'units'> }
  | { type: 'units'; units: VisualStrategy['units'] };

/** 先出全局策略，再并发分批生成图位策略；失败时由上层回退到单次生成。 */
export async function generateVisualStrategyParallel(
  provider: LlmProvider,
  input: StrategyGenerationInput,
  onEvent?: (event: StrategyPartialEvent) => void,
): Promise<VisualStrategy> {
  const metas = unitMetas(input.plan);
  const globalResult = await provider.chat({
    system:
      '你是电商视觉策略师。你要根据商品描述、卖点、品类知识和平台规则，给出一套可执行的全局视觉策略。只输出 JSON，不编造商品信息。',
    messages: [{ role: 'user', content: globalStrategyPrompt(input) }],
    temperature: STRATEGY_TEMPERATURE,
    maxTokens: 6000,
    json: true,
  });
  const rawGlobal = globalResult.json ?? safeParseObject(globalResult.text);
  if (!rawGlobal || typeof rawGlobal !== 'object' || Array.isArray(rawGlobal)) {
    throw new LlmStrategyError('视觉策略格式不合法', ['全局策略没有返回 JSON 对象']);
  }
  const globalOnly = { ...(rawGlobal as Record<string, unknown>) };
  delete globalOnly.units;
  let global: Omit<VisualStrategy, 'units'>;
  try {
    global = GlobalStrategySchema.parse(normalizeStrategyRaw(globalOnly));
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new LlmStrategyError('全局策略格式不合法', formatZod(error));
    }
    throw error;
  }
  onEvent?.({ type: 'global', strategy: global });

  const chunkSize = 4;
  const chunks: UnitMeta[][] = [];
  for (let index = 0; index < metas.length; index += chunkSize) {
    chunks.push(metas.slice(index, index + chunkSize));
  }
  const selected = new Set(input.selling.map((point) => normalize(point.text)));
  const unitGroups = await Promise.all(
    chunks.map(async (chunk) => {
      let lastError: LlmStrategyError | null = null;
      let priorRaw = '';
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = await provider.chat({
          system:
            '你是电商视觉策略师。你要根据已确认的全局视觉策略，为指定图位写具体策略。只输出 JSON，不改变商品外观，不编造商品信息。',
          messages:
            attempt === 0
              ? [{ role: 'user' as const, content: unitStrategyPrompt(input, global, chunk) }]
              : [
                  { role: 'user' as const, content: unitStrategyPrompt(input, global, chunk) },
                  ...(priorRaw ? [{ role: 'assistant' as const, content: priorRaw }] : []),
                  { role: 'user' as const, content: retryMessage(lastError?.issues ?? []) },
                ],
          temperature: STRATEGY_TEMPERATURE,
          maxTokens: 6000,
          json: true,
        });
        const raw = result.json ?? safeParseObject(result.text);
        const rawUnits = (normalizeStrategyRaw(raw) as { units?: unknown })?.units;
        try {
          const units = z.array(VisualStrategyUnitSchema).parse(rawUnits);
          const expected = chunk.map((meta) => meta.unitKey);
          const actual = units.map((unit) => unit.unitKey);
          const issues: string[] = [];
          const missing = expected.filter((key) => !actual.includes(key));
          const extra = actual.filter((key) => !expected.includes(key));
          if (new Set(actual).size !== actual.length) issues.push('图位重复');
          if (missing.length) issues.push(`缺少图位：${missing.join(', ')}`);
          if (extra.length) issues.push(`多出图位：${extra.join(', ')}`);
          const unknown = units.filter((unit) => !selected.has(normalize(unit.sellingPoint)));
          if (unknown.length) issues.push(`卖点不在用户选中范围内：${unknown.map((unit) => unit.sellingPoint).join(' / ')}`);
          if (issues.length) throw new LlmStrategyError('图位策略校验失败', issues);
          onEvent?.({ type: 'units', units });
          return units;
        } catch (error) {
          if (error instanceof z.ZodError) {
            lastError = new LlmStrategyError('图位策略格式不合法', formatZod(error));
          } else if (error instanceof LlmStrategyError) {
            lastError = error;
          } else {
            throw error;
          }
          priorRaw = rawForRetry(result.text, raw);
        }
      }
      throw lastError ?? new LlmStrategyError('图位策略生成失败');
    }),
  );

  const units = unitGroups.flat();
  const full: VisualStrategy = { ...global, source: 'ai', units };
  validateStrategy(full, input, metas);
  return full;
}

function promptContentPrompt(input: PromptGenerationInput, metas: UnitMeta[]): string {
  const { brief, strategy } = input;
  const unitLines = metas
    .map((meta) => {
      const plan = strategy.units.find((unit) => unit.unitKey === meta.unitKey);
      return [
        `- ${meta.unitKey}（${meta.kind}/${meta.role} ${meta.name}，比例 ${meta.ratio}）`,
        `  卖点：${plan?.sellingPoint ?? '（未分配）'}`,
        `  重点：${plan?.focus ?? '（未分配）'}`,
        `  证明方式：${plan?.proof ?? '（未分配）'}`,
      ].join('\n');
    })
    .join('\n');
  const paletteLines = strategy.palette
    .map((item) => `${item.role}：${item.name} ${item.hex}`)
    .join('；');

  return `商品名称：${brief.name}
商品描述：
${brief.description || '（无）'}

全局视觉策略：
- 主题：${strategy.theme}
- 氛围：${strategy.mood.join('、')}
- 背景：${strategy.background.hex} ${strategy.background.description}
- 色板：${paletteLines}
- 光线：${strategy.light}
- 材质：${strategy.materials.join('、')}
- 纹理：${strategy.texture}
- 构图：${strategy.composition.join('；')}
- 避免：${strategy.avoid.join('、')}

需要写画面的图位：
${unitLines}

请为每个图位写画面内容，规则：
- 只输出 JSON，不要解释或 Markdown。
- units 必须与上面图位一一对应，不能多、不能少、不能重复。
- subject：主体是什么、在做什么、画面核心是什么；要具体，能从商品描述找到依据。
- scene：环境/台面/背景；props：道具；没有就空字符串。
- angle：视角和构图，必须与图位角色匹配；不要把所有图位写成同一个角度。
- light：光线方向和质感；默认沿用全局光线，只做必要补充。
- materialEmphasis：这张图要强调的真实材质/纹理；没有就空字符串。
- extraAvoid：这张图额外要避免的东西，最多 6 条；不能删除全局避免项。
- 白底图位（role=packshot）按商品抠图写：subject 写抠图主体与构图，scene 写“纯白背景”，props 留空，angle 写正面平视，light 写均匀柔光、避免硬阴影，不写台面、道具和实拍场景。
- 画面里不能出现文字、水印、logo、标签、促销角标。
- 不得编造商品描述里没有的认证、参数、功效、产地、价格。
- 不要在内容里写具体色值；颜色由全局策略统一控制。

输出 JSON 结构：
{
  "units": [
    {
      "unitKey": "图位 key",
      "subject": "主体描述",
      "scene": "场景描述",
      "props": "道具描述",
      "angle": "视角构图",
      "light": "光线",
      "materialEmphasis": "材质强调",
      "extraAvoid": ["额外避免项"],
      "rationale": "为什么这样拍"
    }
  ]
}`;
}

function allContentText(content: PromptContent): string {
  // rationale 和 extraAvoid 不进入正面提示词，不参与禁用词/认证/价格校验。
  return [
    content.subject,
    content.scene,
    content.props,
    content.angle,
    content.light,
    content.materialEmphasis,
  ].join('\n');
}

function validateContents(
  contents: PromptContent[],
  input: PromptGenerationInput,
  metas: UnitMeta[],
): void {
  const issues: string[] = [];
  const expected = metas.map((meta) => meta.unitKey);
  const actual = contents.map((content) => content.unitKey);
  const missing = expected.filter((key) => !actual.includes(key));
  const extra = actual.filter((key) => !expected.includes(key));
  const duplicated = actual.filter((key, index) => actual.indexOf(key) !== index);
  if (missing.length) issues.push(`缺少图位：${missing.join(', ')}`);
  if (extra.length) issues.push(`多出图位：${extra.join(', ')}`);
  if (duplicated.length) issues.push(`图位重复：${[...new Set(duplicated)].join(', ')}`);

  const palette = new Set(
    [input.strategy.background.hex, ...input.strategy.palette.map((item) => item.hex)].map((hex) =>
      hex.toUpperCase(),
    ),
  );
  const banned = [...input.pack.compliance.bannedClaims, ...input.platform.copy.bannedWords];
  for (const content of contents) {
    const text = allContentText(content);
    const hitBanned = findBannedTerms(text, banned);
    if (hitBanned.length) issues.push(`${content.unitKey} 命中禁用词：${hitBanned.join('、')}`);
    if (input.brief.priceMode === 'none' && PRICE_RE.test(text)) {
      issues.push(`${content.unitKey} 出现价格词，但用户没有提供价格`);
    }
    if (CERT_RE.test(text) && !CERT_RE.test(input.brief.description)) {
      issues.push(`${content.unitKey} 出现认证/检测类表述，但商品描述没有提供`);
    }
    if (mentionsTextToRender(text)) {
      issues.push(`${content.unitKey} 要求画面出现文字/水印/logo；底图不能出现这些`);
    }
    for (const match of text.matchAll(/#[0-9A-Fa-f]{6}/g)) {
      if (!palette.has(match[0].toUpperCase())) {
        issues.push(`${content.unitKey} 使用了全局色板以外的颜色 ${match[0]}`);
      }
    }
  }
  if (issues.length) throw new LlmStrategyError('提示词内容校验失败', issues);
}

/** 用真实 LLM 生成每张图的画面内容；失败时抛出，由上层决定停止或让用户手动生成规则草稿。 */
export async function generatePromptContents(
  provider: LlmProvider,
  input: PromptGenerationInput,
): Promise<PromptContent[]> {
  const allMetas = unitMetas(input.plan);
  const targetKeys = input.unitKeys?.length ? new Set(input.unitKeys) : null;
  const metas = targetKeys ? allMetas.filter((meta) => targetKeys.has(meta.unitKey)) : allMetas;
  if (!metas.length) throw new LlmStrategyError('没有需要生成的图位');

  const baseMessages = [{ role: 'user' as const, content: promptContentPrompt(input, metas) }];
  let lastError: LlmStrategyError | null = null;
  let priorRaw = '';

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await provider.chat({
      system:
        '你是商业摄影分镜师。你要根据已确认的全局视觉策略，为每个图位写具体画面内容。只输出 JSON，不改变商品外观，不编造商品信息。',
      messages:
        attempt === 0
          ? baseMessages
          : [
              ...baseMessages,
              { role: 'assistant' as const, content: priorRaw },
              { role: 'user' as const, content: retryMessage(lastError?.issues ?? []) },
            ],
      temperature: PROMPT_CONTENT_TEMPERATURE,
      maxTokens: 6000,
      json: true,
    });

    const raw = result.json ?? safeParseObject(result.text);
    const rawUnits = (normalizePromptRaw(raw) as { units?: unknown })?.units;
    try {
      const parsed = z.array(PromptContentSchema).parse(rawUnits);
      validateContents(parsed, input, metas);

      const merged = new Map<string, PromptContent>();
      for (const content of input.existingContents ?? []) merged.set(content.unitKey, content);
      for (const content of parsed) merged.set(content.unitKey, content);
      const existingKeys = new Set((input.existingContents ?? []).map((content) => content.unitKey));
      const mergedMetas = allMetas.filter(
        (meta) => (targetKeys?.has(meta.unitKey) ?? true) || existingKeys.has(meta.unitKey),
      );
      const resultContents = mergedMetas
        .map((meta) => merged.get(meta.unitKey))
        .filter((content): content is PromptContent => Boolean(content));
      validateContents(resultContents, input, mergedMetas);
      return resultContents;
    } catch (error) {
      if (error instanceof z.ZodError) {
        lastError = new LlmStrategyError('提示词内容格式不合法', formatZod(error));
      } else if (error instanceof LlmStrategyError) {
        lastError = error;
      } else {
        throw error;
      }
      priorRaw = rawForRetry(result.text, raw);
    }
  }

  throw lastError ?? new LlmStrategyError('提示词内容生成失败');
}

const RULE_PALETTE = [
  { name: '暖白', hex: '#F5F3EF', role: 'neutral' as const },
  { name: '深灰', hex: '#33312E', role: 'primary' as const },
  { name: '浅木', hex: '#C8B39A', role: 'secondary' as const },
];

/** 用户手动选择“规则草稿”时才调用；不使用任何已删除的品类视觉规范或固定候选库。 */
export function buildRuleStrategy(input: StrategyGenerationInput): VisualStrategy {
  const metas = unitMetas(input.plan);
  const fallbackSelling = input.selling[0]?.text ?? '清晰展示商品';
  return {
    source: 'rule',
    rationale: 'AI 未参与；这是按平台规则和安全底线生成的中性兜底方案，仅用于临时占位。',
    theme: '中性、干净、聚焦商品',
    mood: ['自然', '干净', '克制'],
    background: { hex: '#F5F3EF', description: '中性暖白背景，干净无杂物' },
    palette: RULE_PALETTE,
    light: '左上柔和自然光，右侧弱补光，低对比，避免硬闪光',
    materials: ['真实材质', '自然纹理'],
    texture: '保留真实材质纹理，不过度磨皮',
    composition: ['主体居中，四周留白', '相邻图位使用不同视角，避免同构'],
    avoid: ['冷白光', '样板间', '塑料假花', '高饱和滤镜', '文字'],
    consistencyRules: ['所有图共享同一背景和光源方向', '产品外观以输入图为准'],
    units: metas.map((meta) => ({
      unitKey: meta.unitKey,
      role: meta.role,
      name: meta.name,
      sellingPoint: fallbackSelling,
      focus: meta.role === 'packshot' ? '抠图主体完整、边缘干净，纯白背景居中摆放' : meta.name,
      proof:
        meta.role === 'packshot'
          ? '纯白背景、无道具、无场景阴影，主体完整露出'
          : '清晰展示商品主体、结构和真实使用状态',
      rationale:
        meta.role === 'packshot'
          ? '白底图按商品抠图处理，只保留可上架的干净主体。'
          : '规则草稿：优先保证商品可辨认，不使用固定候选库。',
    })),
  };
}

function ruleAngle(role: string): string {
  switch (role) {
    case 'detail':
      return '微距 45°，局部结构清晰';
    case 'angle45':
    case 'selling_point':
    case 'scene':
      return '45° 中景，主体完整';
    default:
      return '45° 中景';
  }
}

/** 用户手动选择“规则草稿”时才调用；只生成中性、安全、可辨认的画面。 */
export function buildRulePromptContents(input: PromptGenerationInput): PromptContent[] {
  return unitMetas(input.plan).map((meta) => {
    // 白底位按商品抠图处理：不写台面、道具和布光故事。
    if (meta.role === 'packshot') {
      return {
        unitKey: meta.unitKey,
        subject: `${input.brief.name}抠图主体，正面完整呈现，边缘干净`,
        scene: '纯白背景，无场景、无道具',
        props: '',
        angle: '正面平视，主体居中，四周留出安全边距',
        light: '均匀柔光，避免硬阴影，抠图边缘干净',
        materialEmphasis: '',
        extraAvoid: ['台面', '道具', '过重阴影'],
        rationale: '白底图按商品抠图处理，只保留可上架的干净主体。',
      };
    }
    return {
      unitKey: meta.unitKey,
      subject: `${input.brief.name}置于中性背景前，主体完整、结构清晰`,
      scene: '简洁室内环境，背景干净，保留呼吸感',
      props: '',
      angle: ruleAngle(meta.role),
      light: '左上柔和自然光，右侧弱补光，阴影柔和',
      materialEmphasis: '',
      extraAvoid: ['过度修图', '道具遮挡主体'],
      rationale: '规则草稿：不做额外发挥，优先保证商品可辨认。',
    };
  });
}
