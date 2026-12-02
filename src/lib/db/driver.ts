/**
 * SQLite 连接（node:sqlite，Electron 内置 / Node 22.13+）。
 *
 * 边界（方案 §6.4）：所有 SQL 只允许出现在 src/lib/db/ 内，业务层只调用 repository。
 * 单实例锁由 Electron 主进程保证，这里不做多进程协调。
 */
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let database: DatabaseSync | null = null;
let databaseFile: string | null = null;

function applyPragmas(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');
}

/** 打开（或复用）数据库连接；同一路径重复调用返回同一实例。 */
export function openDatabase(file: string): DatabaseSync {
  const resolved = path.resolve(file);
  if (database) {
    if (databaseFile === resolved) return database;
    closeDatabase();
  }
  mkdirSync(path.dirname(resolved), { recursive: true });
  const instance = new DatabaseSync(resolved);
  applyPragmas(instance);
  try {
    chmodSync(resolved, 0o600);
  } catch {
    // Windows 或无权限时忽略：继承用户 ACL 即可
  }
  database = instance;
  databaseFile = resolved;
  return instance;
}

export function getDb(): DatabaseSync {
  if (!database) throw new Error('数据库尚未打开');
  return database;
}

export function isDbOpen(): boolean {
  return database !== null;
}

/** 连接可用 = 已打开且能执行查询；用于模型/网络配置选择存储位置。 */
export function isDbAvailable(): boolean {
  if (!database) return false;
  try {
    database.prepare('SELECT 1 AS ok').get();
    return true;
  } catch {
    return false;
  }
}

export function getDatabaseFile(): string | null {
  return databaseFile;
}

/** 关闭连接前 checkpoint，避免 -wal 残留。 */
export function closeDatabase(): void {
  if (!database) return;
  const db = database;
  database = null;
  databaseFile = null;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    // 连接已损坏或只读时忽略
  }
  try {
    db.close();
  } catch {
    // 已关闭
  }
}

/** 事务包装：BEGIN IMMEDIATE 保证写锁先拿到，失败回滚。 */
export function transaction<T>(fn: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // 回滚失败时保留原始错误
    }
    throw error;
  }
}
