import type { CompileResult, CompiledPrompt } from '../compile/types.js';

export interface JobScopeEnv {
  ECOM_ENV?: string;
  NODE_ENV?: string;
  ECOM_DEV_MAX_MAIN?: string;
  ECOM_DEV_MAX_DETAIL?: string;
}

export interface GenerationScope {
  enabled: boolean;
  maxMain: number;
  maxDetail: number;
  prompts: CompiledPrompt[];
  skipped: CompiledPrompt[];
}

export interface GenerationLimits {
  maxMain?: number;
  maxDetail?: number;
}

function isProduction(env: JobScopeEnv): boolean {
  return env.ECOM_ENV === 'production' || env.NODE_ENV === 'production';
}

function cap(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function positiveLimit(value: number | undefined): number | null {
  return Number.isFinite(value) && value !== undefined && value > 0 ? Math.min(100, Math.floor(value)) : null;
}

/**
 * 开发阶段限制生图范围：主图/详情各取前 N 张，避免调试提示词时全量消耗模型额度。
 * 生产环境（ECOM_ENV=production 或 NODE_ENV=production）始终生成全部图位。
 */
export function selectGenerationScope(
  compiled: CompileResult,
  env: JobScopeEnv = process.env,
  limits: GenerationLimits = {},
  selectedUnitKeys?: string[],
): GenerationScope {
  const enabled = !isProduction(env);
  const maxMain = positiveLimit(limits.maxMain) ?? cap(env.ECOM_DEV_MAX_MAIN, 3);
  const maxDetail = positiveLimit(limits.maxDetail) ?? cap(env.ECOM_DEV_MAX_DETAIL, 3);
  const selected = selectedUnitKeys ? new Set(selectedUnitKeys) : null;

  let main = 0;
  let detail = 0;
  const prompts: CompiledPrompt[] = [];
  const skipped: CompiledPrompt[] = [];
  for (const prompt of compiled.prompts) {
    if (selected && !selected.has(prompt.unitKey)) {
      skipped.push(prompt);
      continue;
    }
    if (!enabled) {
      prompts.push(prompt);
      continue;
    }
    const used = prompt.kind === 'main' ? main : detail;
    const limit = prompt.kind === 'main' ? maxMain : maxDetail;
    if (used < limit) {
      prompts.push(prompt);
      if (prompt.kind === 'main') main += 1;
      else detail += 1;
    } else {
      skipped.push(prompt);
    }
  }
  return { enabled, maxMain, maxDetail, prompts, skipped };
}
