import type { CompileResult } from '../compile/types.js';
import { renderPlaceholder } from './placeholder.js';

export interface MockImage {
  unitKey: string;
  kind: 'main' | 'detail';
  role: string;
  name: string;
  ratio: string;
  promptHash: string;
  svg: string;
}

/** Mock 生图：不调用模型，用全局视觉系统为每张底图生成占位 SVG。 */
export function generateMockImages(compiled: CompileResult, productName: string): MockImage[] {
  return compiled.prompts.map((prompt) => ({
    unitKey: prompt.unitKey,
    kind: prompt.kind,
    role: prompt.role,
    name: prompt.name,
    ratio: prompt.ratio,
    promptHash: prompt.promptHash,
    svg: renderPlaceholder({ prompt, visual: compiled.globalVisual, productName }),
  }));
}
