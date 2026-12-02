import { randomUUID } from 'node:crypto';

/** 数据库主键统一用随机 UUID；Schema 的 TEXT 不关心 cuid 格式。 */
export function newId(): string {
  return randomUUID();
}

/** 时间工具独立在 time.ts，这里保留 re-export 兼容既有 repository 导入。 */
export { nowIso } from './time.js';
