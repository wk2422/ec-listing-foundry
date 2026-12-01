import type {
  GateResult,
  ProductBrief,
  PromptContent,
  SelectedSellingPoint,
  VisualStrategy,
} from '../workflow/schemas.js';

/** 表达层编译产物：全局视觉 / 提示词 / 文案层 / 营销文案包。 */
export interface GlobalVisual {
  backgroundHex: string;
  background: string;
  palette: Array<{ name: string; hex: string; role: string }>;
  light: string;
  mood: string[];
  composition: string[];
  materials: string[];
  texture: string;
  typography: { title: string; body: string; titleWeight: number };
  avoid: string[];
}

/** overlay = 只出底图，文字由渲染层合成；baked = 文案直接写进生图提示词。 */
export type TextMode = 'overlay' | 'baked';

export interface CompiledPrompt {
  unitKey: string;
  kind: 'main' | 'detail';
  role: string;
  name: string;
  ratio: string;
  prompt: string;
  negativePrompt: string;
  textMode: TextMode;
  promptHash: string;
  /** ai = AI 生成；rule = 用户手动生成的规则草稿。 */
  source: 'ai' | 'rule';
  /** 该图位对应的卖点与画面策略，便于前端解释。 */
  sellingPoint?: string;
  focus?: string;
  proof?: string;
}

export interface CompiledCopy {
  unitKey: string;
  kind: 'main' | 'detail';
  role: string;
  name: string;
  headline: string;
  subhead: string;
  bullets: string[];
  cta: string;
  price?: string;
}

/** 每次生成保存一份可追溯快照：输入、策略、画面内容、最终提示词、模型与校验结果。 */
export interface CompileSnapshot {
  version: string;
  createdAt: string;
  mode: 'ai' | 'rule';
  provider: { id: string; model: string | null } | null;
  temperatures: {
    strategy: number;
    prompts: number;
    copy: number;
    marketing: number;
  };
  input: {
    product: ProductBrief;
    templateId: string;
    subCategory?: string;
    selectedSellingPoints: SelectedSellingPoint[];
  };
  strategy: VisualStrategy;
  contents: PromptContent[];
  prompts: Array<CompiledPrompt & { content: PromptContent | null }>;
  validation: {
    passed: boolean;
    gate: GateResult;
    planIssues: string[];
  };
  degradation: { used: boolean; reason: string } | null;
}

export interface MarketingCopyDoc {
  title: string;
  shortDescription: string;
  bullets: string[];
  detailIntro: string;
  keywords: string[];
  promo?: string;
  tone: string;
  compliance: {
    flags: string[];
    rewritten: string[];
  };
}

export interface CompileResult {
  globalVisual: GlobalVisual;
  prompts: CompiledPrompt[];
  copies: CompiledCopy[];
  marketing: MarketingCopyDoc;
}
