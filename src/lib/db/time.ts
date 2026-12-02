/** ISO 时间字符串；SQLite 没有 updatedAt 默认值，写入时显式提供。 */
export function nowIso(): string {
  return new Date().toISOString();
}
