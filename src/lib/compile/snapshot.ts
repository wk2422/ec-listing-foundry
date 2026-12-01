import { COPY_TEMPERATURE } from '../llm/copy.js';
import { MARKETING_TEMPERATURE } from '../llm/marketing.js';
import { PROMPT_CONTENT_TEMPERATURE, STRATEGY_TEMPERATURE } from '../llm/strategy.js';
import type {
  GateResult,
  ProductBrief,
  PromptContent,
  SelectedSellingPoint,
  VisualStrategy,
} from '../workflow/schemas.js';
import { PROMPT_VERSION } from './prompt.js';
import type { CompileResult, CompileSnapshot } from './types.js';

export interface SnapshotInput {
  brief: ProductBrief;
  templateId: string;
  subCategory?: string;
  selectedSellingPoints: SelectedSellingPoint[];
  strategy: VisualStrategy;
  contents: PromptContent[];
  compiled: CompileResult;
  gate: GateResult;
  planIssues: string[];
  provider?: { id: string; model?: string | null } | null;
  now?: Date;
}

/** 纯函数：把一次生成的输入、模型信息和最终结果整理成可审计快照。 */
export function buildSnapshot(input: SnapshotInput): CompileSnapshot {
  const contentByKey = new Map(input.contents.map((content) => [content.unitKey, content]));
  return {
    version: PROMPT_VERSION,
    createdAt: (input.now ?? new Date()).toISOString(),
    mode: input.strategy.source,
    provider: input.provider ? { id: input.provider.id, model: input.provider.model ?? null } : null,
    temperatures: {
      strategy: STRATEGY_TEMPERATURE,
      prompts: PROMPT_CONTENT_TEMPERATURE,
      copy: COPY_TEMPERATURE,
      marketing: MARKETING_TEMPERATURE,
    },
    input: {
      product: input.brief,
      templateId: input.templateId,
      ...(input.subCategory ? { subCategory: input.subCategory } : {}),
      selectedSellingPoints: input.selectedSellingPoints,
    },
    strategy: input.strategy,
    contents: input.contents,
    prompts: input.compiled.prompts.map((prompt) => ({
      ...prompt,
      content: contentByKey.get(prompt.unitKey) ?? null,
    })),
    validation: {
      passed: input.gate.ok && input.planIssues.length === 0,
      gate: input.gate,
      planIssues: input.planIssues,
    },
    degradation:
      input.strategy.source === 'rule'
        ? { used: true, reason: '用户手动生成规则草稿，AI 未参与' }
        : null,
  };
}
