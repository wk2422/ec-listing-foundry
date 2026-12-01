import type { VisualStrategy } from '../workflow/schemas.js';
import type { GlobalVisual } from './types.js';

/** 把 AI 生成的视觉策略映射成整套图共用的全局视觉对象。 */
export function visualFromStrategy(strategy: VisualStrategy): GlobalVisual {
  return {
    backgroundHex: strategy.background.hex,
    background: strategy.background.description,
    palette: strategy.palette.map((item) => ({ name: item.name, hex: item.hex, role: item.role })),
    light: strategy.light,
    mood: [...strategy.mood],
    composition: [...strategy.composition],
    materials: [...strategy.materials],
    texture: strategy.texture,
    typography: {
      title: '思源宋体',
      body: '思源黑体',
      titleWeight: 600,
    },
    avoid: [...strategy.avoid],
  };
}
