import { loadCatalog } from '../src/lib/data/catalog.js';
import type { LlmProvider } from '../src/lib/llm/types.js';
import { resolvePlan } from '../src/lib/plan/resolve.js';
import type {
  PromptContent,
  ProductBrief,
  SelectedSellingPoint,
  VisualStrategy,
} from '../src/lib/workflow/schemas.js';

export async function homeContext() {
  const catalog = await loadCatalog();
  const pack = catalog.categoryPacks.get('home')!.pack;
  const platform = catalog.platformRules.get('taobao')!.rule;
  const template = catalog.templates.get('tpl_universal_v1')!.template;
  const plan = resolvePlan(pack, template, platform);
  return { catalog, pack, platform, template, plan };
}

export function homeBrief(overrides: Partial<ProductBrief> = {}): ProductBrief {
  return {
    name: '拾山茶事 · 陶瓷手冲滤杯',
    categoryKey: 'home',
    platformKey: 'taobao',
    priceMode: 'provided',
    priceText: '¥129',
    promoText: '',
    description:
      '一只米白哑光釉的陶瓷手冲滤杯，锥形杯体，内壁有导流棱，杯口平整，底部有圈足；适合放在浅木台面上做手冲咖啡，包装不确定。',
    stylePreference: '自然、温暖、留白',
    imageCount: 1,
    images: [{ id: 'img_1', name: 'front.png', role: 'front' }],
    ...overrides,
  };
}

export function homeSelling(): SelectedSellingPoint[] {
  return [
    { text: '哑光釉手感温润，日常握持舒服', dimensionKey: 'material_texture', evidenceIds: ['img_1'] },
    { text: '锥形导流结构，出水更稳定', dimensionKey: 'design', evidenceIds: ['img_1'] },
    { text: '米白配色克制，放在浅木桌面不突兀', dimensionKey: 'scene_fit', evidenceIds: [] },
  ];
}

export function strategyFor(
  plan: Awaited<ReturnType<typeof homeContext>>['plan'],
  selling: SelectedSellingPoint[],
  source: 'ai' | 'rule' = 'ai',
): VisualStrategy {
  const units = [...plan.main.order, ...plan.detail.order].map((unit, index) => ({
    unitKey: unit.key,
    role: unit.role,
    name: unit.name,
    sellingPoint: selling[index % selling.length]!.text,
    focus: unit.name,
    proof: '用清晰的主体和真实使用状态证明',
    rationale: '测试用策略：与商品描述和卖点保持一致',
  }));
  return {
    source,
    rationale: '测试用视觉策略，所有图共享同一套背景、光线和色板。',
    theme: '晨光下的手冲仪式',
    mood: ['温暖', '自然', '克制'],
    background: { hex: '#F5F3EF', description: '暖白墙面与浅木台面' },
    palette: [
      { name: '暖白', hex: '#F5F3EF', role: 'neutral' },
      { name: '陶土', hex: '#B5714F', role: 'primary' },
      { name: '橄榄', hex: '#6F7A58', role: 'secondary' },
    ],
    light: '左上自然窗光，右侧弱补光，侧光强调釉面',
    materials: ['哑光釉', '原木', '亚麻'],
    texture: '保留釉面与木纹的真实纹理',
    composition: ['45° 中景，主体偏左', '右侧留白，避免相邻图位同构'],
    avoid: ['冷白光', '样板间', '塑料假花'],
    consistencyRules: ['同一背景、同一光源方向、同一色板'],
    units,
  };
}

export function contentsFor(
  plan: Awaited<ReturnType<typeof homeContext>>['plan'],
): PromptContent[] {
  return [...plan.main.order, ...plan.detail.order].map((unit) => ({
    unitKey: unit.key,
    subject: `${unit.name}中的商品主体完整清晰，结构可辨`,
    scene: '浅木台面与暖白墙面，环境干净',
    props: unit.role === 'scene' ? '一只白色咖啡杯' : '',
    angle: unit.role === 'packshot' ? '正面平视' : '45° 中景',
    light: '左上自然窗光，右侧弱补光',
    materialEmphasis: unit.role === 'detail' ? '釉面颗粒与口沿' : '',
    extraAvoid: ['道具遮挡主体'],
    rationale: '测试用画面内容，服从全局策略',
  }));
}

export interface FakeLlmOptions {
  strategy?: VisualStrategy;
  contents?: PromptContent[];
  selling?: unknown;
  description?: string;
  marketing?: unknown;
  fail?: boolean;
}

/** 测试用假模型：按提示词内容判断当前阶段，返回对应的结构化结果。 */
export function fakeLlmProvider(options: FakeLlmOptions = {}): LlmProvider {
  return {
    id: 'proxy',
    async chat(request) {
      if (options.fail) throw new Error('LLM 不可用');
      const first = request.messages[0]?.content;
      const user = typeof first === 'string' ? first : '';
      if (Array.isArray(first) && first.some((part) => part.type === 'image_url')) {
        return { text: options.description ?? '一只米白哑光釉的陶瓷滤杯，锥形杯体，带导流棱。' };
      }
      if (user.includes('请输出一套完整视觉策略')) {
        return { text: '', json: options.strategy ?? {} };
      }
      if (user.includes('请为每个图位写画面内容')) {
        return { text: '', json: { units: options.contents ?? [] } };
      }
      if (user.includes('营销文案包')) {
        return {
          text: '',
          json: options.marketing ?? {
            title: '测试标题',
            shortDescription: '测试短描述',
            bullets: ['测试卖点'],
            detailIntro: '测试开场',
          },
        };
      }
      if (user.includes('每个卖点维度都必须生成')) {
        return {
          text: '',
          json: {
            points: options.selling ?? [
              {
                dimensionKey: 'design',
                text: '哑光釉面配锥形杯体，日常使用耐看也顺手',
                imageIndexes: [1],
                confidence: 0.86,
              },
            ],
          },
        };
      }
      return { text: '', json: { units: [] } };
    },
  };
}
