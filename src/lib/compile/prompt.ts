import type { PlatformRule } from '../data/schemas.js';
import type { ResolvedDetailScreen, ResolvedMainSlot } from '../plan/resolve.js';
import type { PromptContent, VisualStrategy, VisualStrategyUnit } from '../workflow/schemas.js';
import type { CompiledCopy, GlobalVisual, TextMode } from './types.js';

export interface PromptContext {
  visual: GlobalVisual;
  strategy: VisualStrategy;
  strategyUnit: VisualStrategyUnit;
  content: PromptContent;
}

type Unit = ResolvedMainSlot | ResolvedDetailScreen;

/** overlay = 只出底图，文字由渲染层合成；baked = 文案直接写进生图提示词。 */
export type PromptTextMode = TextMode;

export interface PromptBuildOptions {
  textMode?: PromptTextMode;
  copy?: CompiledCopy;
}

/** 提示词格式版本：改动固定段落、固定句或负向词底线时递增。 */
export const PROMPT_VERSION = 'ai-flow-v2';

const BASE_NEGATIVE = ['文字', '水印', '变形', '错误结构', '多余手指', '低清晰度', '错误品牌'];

/** 文案参与生图时，这些“别出现文字”的约束会和画面文字冲突，需要过滤掉。 */
const TEXT_FORBIDDEN_PATTERN = /文字|文案|排版/;

function isTextForbidden(item: string): boolean {
  return TEXT_FORBIDDEN_PATTERN.test(item);
}

/** 去掉数据里自带的句末标点，避免拼装后出现“。。/。；”。 */
function sentence(value: string): string {
  return value.trim().replace(/[。；;，,、\s]+$/u, '');
}

const PALETTE_ROLE_LABEL = {
  primary: '主色',
  secondary: '辅色',
  accent: '点缀色',
  neutral: '中性色',
} as const;

/** 把色板展开成模型可读的“角色 + 色名 + 色值”。 */
function paletteText(visual: GlobalVisual): string {
  const parts: string[] = [];
  const backgroundHex = visual.backgroundHex.toUpperCase();
  const backgroundName = visual.palette.find((item) => item.hex.toUpperCase() === backgroundHex)?.name;
  parts.push(backgroundName ? `背景 ${visual.backgroundHex}（${backgroundName}）` : `背景 ${visual.backgroundHex}`);

  for (const role of ['primary', 'secondary', 'accent', 'neutral'] as const) {
    // 背景色已经单独写在最前面，色板里同色值不再重复展开。
    const items = visual.palette.filter(
      (item) => item.role === role && item.hex.toUpperCase() !== backgroundHex,
    );
    if (!items.length) continue;
    parts.push(`${PALETTE_ROLE_LABEL[role]} ${items.map((item) => `${item.name} ${item.hex}`).join('、')}`);
  }

  return `${parts.join('；')}。`;
}

function elementText(content: PromptContent): string {
  const parts = [content.subject, content.scene, content.props]
    .map((item) => sentence(item))
    .filter(Boolean);
  return parts.join('；');
}

function materialsLine(visual: GlobalVisual, content: PromptContent): string {
  const items = [...visual.materials, sentence(content.materialEmphasis)].filter(Boolean);
  const unique = [...new Set(items)];
  return unique.length ? `[材质] ${unique.join('、')}。` : '';
}

function avoidLine(visual: GlobalVisual, content: PromptContent, allowText = false): string {
  const items = [...visual.avoid, ...content.extraAvoid]
    .map((item) => item.trim())
    .filter(Boolean)
    .filter((item) => !(allowText && isTextForbidden(item)));
  const unique = [...new Set(items)];
  return unique.length ? `[避免] 不要出现：${unique.join('、')}。` : '';
}

/** 图内文字：只使用已做合规改写的文案层，不额外编造。 */
export function copyTextBlock(copy?: CompiledCopy): string {
  if (!copy) return '';
  const lines: string[] = [];
  const headline = copy.headline.trim();
  const subhead = copy.subhead.trim();
  const bullets = copy.bullets.map((item) => item.trim()).filter(Boolean);
  const price = copy.price?.trim();
  const cta = copy.cta.trim();
  if (headline) lines.push(`标题：${headline}`);
  if (subhead) lines.push(`副标题：${subhead}`);
  if (bullets.length) lines.push(`卖点文案：${bullets.join('；')}`);
  if (price) lines.push(`价格：${price}`);
  if (cta) lines.push(`行动号召：${cta}`);
  return lines.join('\n');
}

/** 只有确实有文案时，才把“不要出现文字”从避免项里去掉。 */
export function hasCopyText(copy?: CompiledCopy): boolean {
  return Boolean(copyTextBlock(copy));
}

function bakedTextLines(text: string, unitLabel: string): string[] {
  return [
    `[画面文字] ${unitLabel}必须原样排版以下中文文案，字迹清晰，不得缺字、错字、简写或替换成英文：\n${text}`,
    '[文字排版] 中文简体；标题与正文层级分明，字号可读，文字与商品主体不重叠，四周留出安全边距。',
    '[合规] 只呈现以上文案，不得新增功效、认证、价格、绝对化表述或任何额外文字。',
  ];
}

function mainPrompt(unit: ResolvedMainSlot, ctx: PromptContext, options: PromptBuildOptions = {}): string {
  const { visual, strategy, content } = ctx;
  const text = options.textMode === 'baked' ? copyTextBlock(options.copy) : '';
  return [
    `[主图-${unit.order}] ${unit.name}。`,
    `[氛围风格] ${sentence(strategy.theme)}；${strategy.mood.join('、')}。`,
    '[画质] 商业摄影，材质质感真实，边缘清晰，画面干净。',
    `[元素] ${elementText(content)}；产品外观与输入图绝对一致，主体占比 60%–80%。`,
    materialsLine(visual, content),
    `[光影] ${sentence(content.light || visual.light)}。`,
    `[配色] ${paletteText(visual)}`,
    `[视角构图] ${sentence(content.angle)}。`,
    avoidLine(visual, content, Boolean(text)),
    ...(text ? bakedTextLines(text, `主图 ${unit.order}`) : ['[文字版式] 无任何文字、水印、标签。']),
  ]
    .filter(Boolean)
    .join('\n');
}

function detailPrompt(unit: ResolvedDetailScreen, ctx: PromptContext, options: PromptBuildOptions = {}): string {
  const { visual, strategy, content } = ctx;
  const text = options.textMode === 'baked' ? copyTextBlock(options.copy) : '';
  return [
    `[第${unit.order}屏] ${unit.name}。`,
    `[氛围/风格] ${sentence(strategy.theme)}；${strategy.mood.join('、')}。`,
    `[元素布局] ${elementText(content)}。`,
    materialsLine(visual, content),
    `[光影质感] ${sentence(content.light || visual.light)}；${sentence(visual.texture)}。`,
    `[配色色系] ${paletteText(visual)}`,
    `[视角构图] ${sentence(content.angle)}；比例 ${unit.ratio}。`,
    avoidLine(visual, content, Boolean(text)),
    ...(text
      ? bakedTextLines(text, `第 ${unit.order} 屏`)
      : ['[文字版式] 预留文字安全区，不生成任何文字。']),
  ]
    .filter(Boolean)
    .join('\n');
}

/** 生成单张图的生图提示词；默认 overlay 模式只出底图，baked 模式把文案写进画面。 */
export function buildPrompt(
  unit: Unit,
  kind: 'main' | 'detail',
  ctx: PromptContext,
  options: PromptBuildOptions = {},
): string {
  return kind === 'main'
    ? mainPrompt(unit as ResolvedMainSlot, ctx, options)
    : detailPrompt(unit as ResolvedDetailScreen, ctx, options);
}

export interface NegativePromptContext {
  visual?: GlobalVisual;
  content?: PromptContent;
}

/** 负向词 = 通用禁忌 + 全局避免清单 + 当前图位额外避免项。 */
export function negativePrompt(
  context: NegativePromptContext = {},
  options: { allowText?: boolean } = {},
): string {
  const allowText = options.allowText ?? false;
  const items = [
    ...BASE_NEGATIVE,
    ...(context.visual?.avoid ?? []),
    ...(context.content?.extraAvoid ?? []),
  ]
    .map((item) => item.trim())
    .filter((item) => item && item !== '无')
    .filter((item) => !(allowText && isTextForbidden(item)));

  return [...new Set(items)].join(', ');
}

/** 平台白底位等硬规则在提示词里显式再写一遍，避免模型自由发挥。 */
export function platformPromptSuffix(platform: PlatformRule, unit: Unit): string {
  if ('role' in unit && unit.role === 'packshot' && platform.mainImages.whiteBgRequired) {
    return '\n[背景] 纯白背景，无任何道具、文字、logo、水印。';
  }
  return '';
}
