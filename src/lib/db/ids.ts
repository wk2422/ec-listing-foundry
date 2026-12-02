import { randomUUID } from 'node:crypto';

/** 数据库主键统一用随机 UUID；Schema 的 TEXT 不关心 cuid 格式。 */
export function newId(): string {
  return randomUUID();
}

/** ISO 时间字符串；SQLite 没有 updatedAt 默认值，写入时显式提供。 */
export function nowIso(): string {
  return new Date().toISOString();
}
