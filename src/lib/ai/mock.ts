import type { CompiledPrompt, GlobalVisual } from '../compile/types.js';
import { renderPlaceholder } from '../render/placeholder.js';
import type { ImageGenerateResult, ImageProvider } from './types.js';

const FALLBACK_VISUAL: GlobalVisual = {
  backgroundHex: '#f4f5f7',
  background: '浅灰',
  palette: [
    { name: '强调', hex: '#ef4444', role: 'accent' },
    { name: '次色', hex: '#d1d5db', role: 'secondary' },
  ],
  light: '柔光',
  mood: ['干净'],
  composition: [],
  materials: [],
  texture: '平滑',
  typography: { title: 'sans-serif', body: 'sans-serif', titleWeight: 600 },
  avoid: [],
};

/** Mock 生图：不调用模型，用品类视觉生成占位 SVG。仅测试/开发环境启用。 */
export function createMockImageProvider(): ImageProvider {
  return {
    id: 'mock',
    model: 'mock',
    simulatedDelayMs: 120,
    async generate(request): Promise<ImageGenerateResult> {
      const prompt: CompiledPrompt = {
        unitKey: '',
        kind: 'main',
        role: request.unit?.role ?? 'packshot',
        name: request.unit?.name ?? '图位',
        ratio: request.ratio,
        prompt: request.prompt,
        negativePrompt: request.negativePrompt ?? '',
        textMode: 'overlay',
        promptHash: '',
        source: 'rule',
      };
      const svg = renderPlaceholder({
        prompt,
        visual: request.visual ?? FALLBACK_VISUAL,
        productName: request.productName ?? '',
        referenceImages: request.referenceImages,
      });
      return { image: Buffer.from(svg, 'utf8'), mime: 'image/svg+xml', meta: { provider: 'mock' } };
    },
  };
}
