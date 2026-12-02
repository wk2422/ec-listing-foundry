/**
 * SQLite 连接。
 *
 * - 现代系统（Electron 45 / Node 22.13+）使用内置的 `node:sqlite`。
 * - Windows 7/8 32 位使用 Electron 22（内置 Node 16），没有 `node:sqlite`，
 *   自动回退到 node-sqlite3-wasm（SQLite 的 WebAssembly 构建，带文件系统访问）。
 * - 两者都不可用时抛错，由启动流程记录并进入只读兼容提示，绝不静默建空库。
 *
 * 边界（方案 §6.4）：所有 SQL 只允许出现在 src/lib/db/ 内，业务层只调用 repository。
 * 单实例锁由 Electron 主进程保证，这里不做多进程协调。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { createLegacyDatabase, legacyDatabaseAvailable, type SqliteConnection } from './sqlite-legacy.js';

export type { SqliteConnection, SqliteStatement } from './sqlite-legacy.js';

export type SqliteBackend = 'node:sqlite' | 'node-sqlite3-wasm';

interface NodeSqliteModule {
  DatabaseSync: new (file: string, options?: { readOnly?: boolean }) => SqliteConnection;
}

let database: SqliteConnection | null = null;
let databaseFile: string | null = null;
let databaseBackend: SqliteBackend | null = null;

declare const require: (id: string) => unknown;

function loadNodeSqlite(): NodeSqliteModule | null {
  // Node 22.3+ 提供 process.getBuiltinModule，能在不引入 import.meta / require 的情况下探测内建模块。
  const getBuiltin = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  if (typeof getBuiltin === 'function') {
    try {
      const loaded = getBuiltin('node:sqlite') as NodeSqliteModule | undefined;
      return loaded?.DatabaseSync ? loaded : null;
    } catch {
      return null;
    }
  }
  if (typeof require !== 'function') return null;
  try {
    const loaded = require('node:sqlite') as NodeSqliteModule;
    return loaded?.DatabaseSync ? loaded : null;
  } catch {
    return null;
  }
}

/** 打开一个独立连接（备份 / 完整性校验用），不改变全局连接。 */
export function openDatabaseFile(file: string, options: { readOnly?: boolean } = {}): SqliteConnection {
  const resolved = path.resolve(file);
  const nodeSqlite = loadNodeSqlite();
  if (nodeSqlite) {
    return new nodeSqlite.DatabaseSync(resolved, options.readOnly ? { readOnly: true } : {});
  }
  return createLegacyDatabase(resolved, options);
}

export function currentBackend(): SqliteBackend | null {
  return databaseBackend;
}

/** 当前运行时是否具备任一 SQLite 后端。 */
export function sqliteRuntimeAvailable(): boolean {
  return Boolean(loadNodeSqlite()) || legacyDatabaseAvailable();
}

function applyPragmas(db: SqliteConnection): void {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');
}

/**
 * node-sqlite3-wasm 用 `<db>.lock` 目录模拟 SQLite 文件锁。
 * 进程被强杀时目录会残留，下次启动会报 “database is locked” 且无法恢复。
 * 这里用独立的 `<db>.owner` 记录持有者 PID：PID 已退出就清理残留锁，否则拒绝启动。
 */
function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function acquireLegacyOwner(file: string): void {
  const lockPath = `${file}.lock`;
  const ownerPath = `${file}.owner`;
  if (existsSync(lockPath)) {
    let alive = false;
    try {
      const owner = JSON.parse(readFileSync(ownerPath, 'utf8')) as { pid?: number };
      alive = isProcessAlive(Number(owner.pid));
    } catch {
      // 没有 owner 记录：按锁目录年龄兜底，避免误删正在写入的锁
      try {
        alive = Date.now() - statSync(lockPath).mtimeMs < 10_000;
      } catch {
        alive = false;
      }
    }
    if (alive) {
      throw new Error(`数据库正被另一个进程使用：${file}。请关闭其他套图工坊进程后重试。`);
    }
    rmSync(lockPath, { recursive: true, force: true });
    console.warn(`[db] 已清理上次异常退出留下的数据库锁：${lockPath}`);
  }
  try {
    writeFileSync(ownerPath, JSON.stringify({ pid: process.pid, startedAt: Date.now() }), 'utf8');
  } catch {
    // owner 记录失败不阻塞启动，只影响下次的残留锁判断
  }
}

function releaseLegacyOwner(file: string): void {
  try {
    rmSync(`${file}.owner`, { force: true });
  } catch {
    // 忽略
  }
}

/** 打开（或复用）数据库连接；同一路径重复调用返回同一实例。 */
export function openDatabase(file: string): SqliteConnection {
  const resolved = path.resolve(file);
  if (database) {
    if (databaseFile === resolved) return database;
    closeDatabase();
  }
  mkdirSync(path.dirname(resolved), { recursive: true });
  const nodeSqlite = loadNodeSqlite();
  let instance: SqliteConnection;
  if (nodeSqlite) {
    instance = new nodeSqlite.DatabaseSync(resolved);
    databaseBackend = 'node:sqlite';
  } else {
    acquireLegacyOwner(resolved);
    try {
      instance = createLegacyDatabase(resolved);
    } catch (error) {
      releaseLegacyOwner(resolved);
      throw error;
    }
    databaseBackend = 'node-sqlite3-wasm';
  }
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

export function getDb(): SqliteConnection {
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
  const file = databaseFile;
  const backend = databaseBackend;
  database = null;
  databaseFile = null;
  databaseBackend = null;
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
  if (backend === 'node-sqlite3-wasm' && file) releaseLegacyOwner(file);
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
