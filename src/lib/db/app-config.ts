/** app_configs 读写（模型配置 / 网络代理等加密配置）。 */
import { getDb, isDbAvailable } from './driver.js';
import { nowIso } from './ids.js';

export interface AppConfigRow {
  key: string;
  valueEncrypted: string;
  updatedAt: string;
}

export function readAppConfigSync(key: string): AppConfigRow | null {
  if (!isDbAvailable()) return null;
  try {
    const row = getDb()
      .prepare('SELECT key, valueEncrypted, updatedAt FROM app_configs WHERE key = ?')
      .get(key);
    if (!row) return null;
    return {
      key: String(row.key),
      valueEncrypted: String(row.valueEncrypted),
      updatedAt: String(row.updatedAt),
    };
  } catch {
    return null;
  }
}

export function writeAppConfigSync(key: string, valueEncrypted: string): void {
  getDb()
    .prepare(
      `INSERT INTO app_configs (key, valueEncrypted, updatedAt) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET valueEncrypted = excluded.valueEncrypted, updatedAt = excluded.updatedAt`,
    )
    .run(key, valueEncrypted, nowIso());
}

export function deleteAppConfigSync(key: string): void {
  if (!isDbAvailable()) return;
  getDb().prepare('DELETE FROM app_configs WHERE key = ?').run(key);
}

export async function readAppConfig(key: string): Promise<AppConfigRow | null> {
  return readAppConfigSync(key);
}

export async function writeAppConfig(key: string, valueEncrypted: string): Promise<void> {
  writeAppConfigSync(key, valueEncrypted);
}

export async function deleteAppConfig(key: string): Promise<void> {
  deleteAppConfigSync(key);
}

/** 清空全部配置（备份导出前使用，避免密钥材料进入备份）。 */
export function clearAppConfigsSync(): number {
  if (!isDbAvailable()) return 0;
  const result = getDb().prepare('DELETE FROM app_configs').run();
  return Number(result.changes ?? 0);
}
