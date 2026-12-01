import type { ResolvedDetailScreen, ResolvedMainSlot } from '../plan/resolve.js';
import type { CompiledCopy } from './types.js';

export interface CopyContext {
  productName: string;
  selling: string[]; // 已选卖点，按顺序
  priceText: string;
  priceMode: 'none' | 'provided';
}

type Unit = ResolvedMainSlot | ResolvedDetailScreen;

function clip(value: string, max: number): string {
  if (max <= 0 || !value) return '';
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('');
}

/** 按图位/详情屏的文案预算，从事实与选中卖点确定性地生成文案层。 */
export function buildCopy(unit: Unit, kind: 'main' | 'detail', ctx: CopyContext): CompiledCopy {
  const budget = unit.copyBudget;
  const selling = ctx.selling;
  const first = selling[0] ?? '';
  const second = selling[1] ?? '';

  let headline = '';
  let subhead = '';
  let bullets: string[] = [];
  let cta = '';
  let price: string | undefined;

  if (kind === 'main') {
    switch (unit.role) {
      case 'packshot':
        break; // 白底图无任何文案
      case 'angle45':
        break; // 默认无文案
      case 'detail':
        headline = clip(second || first, budget.headlineMax);
        break;
      case 'selling_point':
        headline = clip(first, budget.headlineMax);
        subhead = clip(second, budget.subheadMax);
        bullets = [clip(first, budget.bulletMax)].filter(Boolean);
        break;
      case 'scene':
        headline = clip(first, budget.headlineMax);
        subhead = clip(second, budget.subheadMax);
        bullets = selling.slice(0, budget.bulletCount).map((item) => clip(item, budget.bulletMax)).filter(Boolean);
        if (ctx.priceMode === 'provided' && ctx.priceText.trim()) price = ctx.priceText.trim();
        break;
      default:
        headline = clip(first, budget.headlineMax);
    }
  } else {
    switch (unit.role) {
      case 'hero':
        headline = clip(ctx.productName, budget.headlineMax);
        subhead = clip(first, budget.subheadMax);
        bullets = selling.slice(0, budget.bulletCount).map((item) => clip(item, budget.bulletMax)).filter(Boolean);
        break;
      case 'benefits':
        headline = clip('核心卖点', budget.headlineMax);
        bullets = selling.slice(0, budget.bulletCount).map((item) => clip(item, budget.bulletMax)).filter(Boolean);
        break;
      case 'guidance':
      case 'delivery':
        headline = clip(unit.name, budget.headlineMax);
        subhead = clip(first, budget.subheadMax);
        if (ctx.priceMode === 'provided' && ctx.priceText.trim()) price = ctx.priceText.trim();
        break;
      default:
        headline = clip(unit.name, budget.headlineMax);
        subhead = clip(first, budget.subheadMax);
    }
  }

  return {
    unitKey: unit.key,
    kind,
    role: unit.role,
    name: unit.name,
    headline,
    subhead,
    bullets,
    cta,
    ...(price ? { price } : {}),
  };
}
