/**
 * SQLite 文件级工具：备份 / 完整性校验 / 配置清空。
 * 所有 SQLite 调用收口在 src/lib/db/ 内，并通过 driver 兼容 node:sqlite 与
 * Windows 7/8 上的 node-sqlite3-wasm 后端。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

import { getDatabaseFile, getDb, isDbOpen, openDatabaseFile, type SqliteConnection } from './driver.js';

function quoteSqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * 如果目标文件就是当前打开的库，复用现有连接。
 * Windows 7/8 的 node-sqlite3-wasm 用 `<db>.lock` 目录做文件锁，第二个连接会被
 * SQLITE_BUSY 挡住；所以备份/读版本号必须走当前连接。
 */
function liveConnectionFor(file: string): SqliteConnection | null {
  if (!isDbOpen()) return null;
  const live = getDatabaseFile();
  if (!live) return null;
  return path.resolve(live) === path.resolve(file) ? getDb() : null;
}

/** VACUUM INTO 生成一致性快照；源库可以正被应用打开（WAL 下读一致性）。 */
export function vacuumInto(sourceFile: string, targetFile: string): void {
  const live = liveConnectionFor(sourceFile);
  if (live) {
    live.exec(`VACUUM INTO ${quoteSqlString(targetFile)}`);
    return;
  }
  const db = openDatabaseFile(sourceFile, { readOnly: true });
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
  let db: ReturnType<typeof openDatabaseFile> | null = null;
  try {
    db = openDatabaseFile(file, { readOnly: true });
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
  const db = openDatabaseFile(file);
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
  const live = liveConnectionFor(file);
  if (live) {
    try {
      const row = live.prepare('SELECT id FROM _app_migrations ORDER BY id DESC LIMIT 1').get();
      return row ? String(row.id) : null;
    } catch {
      return null;
    }
  }
  let db: ReturnType<typeof openDatabaseFile> | null = null;
  try {
    db = openDatabaseFile(file, { readOnly: true });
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
  const db = openDatabaseFile(file, { readOnly: true });
  try {
    const row = db.prepare('SELECT count(*) AS n FROM app_configs').get();
    return Number(row?.n ?? 0);
  } finally {
    db.close();
  }
}
