/**
 * SQLite 文件级工具：备份 / 完整性校验 / 配置清空。
 * 所有 node:sqlite 调用收口在 src/lib/db/ 内。
 */
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// node:sqlite 支持 readOnly，但 @types/node 22.10 尚未声明该选项。
const READ_ONLY: { readOnly: boolean } = { readOnly: true };

function quoteSqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** VACUUM INTO 生成一致性快照；源库可以正被应用打开（WAL 下读一致性）。 */
export function vacuumInto(sourceFile: string, targetFile: string): void {
  const db = new DatabaseSync(sourceFile, READ_ONLY);
  try {
    db.exec(`VACUUM INTO ${quoteSqlString(targetFile)}`);
  } finally {
    db.close();
  }
}

export interface IntegrityResult {
  ok: boolean;
  detail: string;
}

export function checkDatabaseIntegrity(file: string): IntegrityResult {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, READ_ONLY);
    const row = db.prepare('PRAGMA integrity_check').get();
    const detail = row ? String(Object.values(row)[0]) : 'unknown';
    return { ok: detail === 'ok', detail };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  } finally {
    db?.close();
  }
}

/** 清空指定副本库的 app_configs（备份中不保留密钥材料）。 */
export function clearAppConfigsInFile(file: string): number {
  const db = new DatabaseSync(file);
  try {
    const result = db.prepare('DELETE FROM app_configs').run();
    return Number(result.changes ?? 0);
  } finally {
    db.close();
  }
}

/**
 * 读取指定库文件最后一条已应用迁移；用于恢复时在不打开全局连接的情况下判断版本。
 * 文件不存在或无法读取时返回 null。
 */
export function schemaVersionOfFile(file: string): string | null {
  if (!existsSync(file)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, READ_ONLY);
    const row = db.prepare('SELECT id FROM _app_migrations ORDER BY id DESC LIMIT 1').get();
    return row ? String(row.id) : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** 备份副本内检查 app_configs 是否为空。 */
export function countAppConfigs(file: string): number {
  const db = new DatabaseSync(file, READ_ONLY);
  try {
    const row = db.prepare('SELECT count(*) AS n FROM app_configs').get();
    return Number(row?.n ?? 0);
  } finally {
    db.close();
  }
}
