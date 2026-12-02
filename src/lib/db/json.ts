/** JSON / 列表字段编解码：SQLite 用 TEXT 存 JSON，坏数据不抛错。 */
export function encodeJson(value: unknown): string | null {
  if (value === undefined) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

export function decodeJson<T>(raw: unknown): T | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function encodeList(values: readonly string[]): string {
  return JSON.stringify(values);
}

export function decodeList(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

/** SQLite 不接受 boolean 绑定，统一转 0/1。 */
export function bool(value: boolean): number {
  return value ? 1 : 0;
}

export function nullable<T>(value: T | undefined | null): T | null {
  return value ?? null;
}
