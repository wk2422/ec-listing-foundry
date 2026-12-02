import type { ImageProvider } from './types.js';

export const IMAGE_MODEL_UNCONFIGURED =
  '未配置生图模型。请先在「系统设置 → 模型与密钥」中配置或导入生图模型后再使用。';

/**
 * 「不使用图片模型」的占位实现：让解析永远返回一个 ImageProvider，
 * 业务层在真正生图时收到明确、可展示的错误，而不是在解析阶段崩溃。
 */
export function createDisabledImageProvider(message = IMAGE_MODEL_UNCONFIGURED): ImageProvider {
  return {
    id: 'none',
    async checkConnectivity() {
      return { ok: false, message };
    },
    async generate() {
      throw new Error(message);
    },
  };
}
