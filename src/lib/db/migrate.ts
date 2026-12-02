/**
 * 运行时数据库迁移执行器（不依赖 Prisma 引擎）。
 *
 * 迁移文件随安装包放在 assetsRoot/db/migrations，按文件名排序执行，
 * 每个文件记录到 _app_migrations。迁移前对已有库做 VACUUM INTO 备份，
 * 失败回滚并保留备份，绝不建空库覆盖旧库。
 */
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { SqliteConnection } from './driver.js';

const BACKUP_KEEP = 5;

export function listMigrations(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((file) => file.endsWith('.sql'))
      .sort();
  } catch {
    return [];
  }
}

function quoteSqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function pruneBackups(backupsDir: string): void {
  let files: string[];
  try {
    files = readdirSync(backupsDir)
      .filter((file) => file.startsWith('db-') && file.endsWith('.db'))
      .sort()
      .reverse();
  } catch {
    return;
  }
  for (const file of files.slice(BACKUP_KEEP)) {
    try {
      unlinkSync(path.join(backupsDir, file));
    } catch {
      // 备份清理失败不影响迁移
    }
  }
}

/** 迁移前备份：VACUUM INTO 生成一致性快照，保留最近 5 份。 */
export function backupBeforeMigrate(db: SqliteConnection, backupsDir: string): string | null {
  mkdirSync(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(backupsDir, `db-${stamp}.db`);
  try {
    db.exec(`VACUUM INTO ${quoteSqlString(target)}`);
  } catch {
    return null;
  }
  pruneBackups(backupsDir);
  return target;
}

function tableCount(db: SqliteConnection): number {
  try {
    const row = db
      .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .get();
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

function quickCheck(db: SqliteConnection): void {
  try {
    const row = db.prepare('PRAGMA quick_check').get();
    const value = row ? Object.values(row)[0] : undefined;
    if (typeof value === 'string' && value !== 'ok') {
      throw new Error(`数据库自检失败：${value}`);
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('数据库自检失败')) throw error;
    // 空库或尚无表时 quick_check 也可能返回结果，忽略无法判断的情况
  }
}

/**
 * 执行待应用迁移；dir 不存在且库为空时报错（安装包损坏），不静默建空库。
 */
export function migrate(db: SqliteConnection, dir: string, backupsDir?: string): string[] {
  const files = listMigrations(dir);
  const hasTables = tableCount(db) > 0;
  if (!files.length) {
    if (!hasTables) throw new Error(`数据库迁移目录为空或不存在：${dir}`);
    return [];
  }

  db.exec(`CREATE TABLE IF NOT EXISTS _app_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`);
  const applied = new Set(
    db.prepare('SELECT id FROM _app_migrations').all().map((row) => String(row.id)),
  );
  const pending = files.filter((file) => !applied.has(file));
  if (!pending.length) return [];

  // 已有业务表时才需要迁移前备份；首次建库没有可备份内容。
  if (hasTables && backupsDir) {
    quickCheck(db);
    backupBeforeMigrate(db, backupsDir);
  }

  for (const file of pending) {
    const filePath = path.join(dir, file);
    if (!statSync(filePath).isFile()) continue;
    const sql = readFileSync(filePath, 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO _app_migrations (id, applied_at) VALUES (?, ?)').run(
        file,
        new Date().toISOString(),
      );
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // 保留原始错误
      }
      throw new Error(`数据库迁移失败：${file}：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return pending;
}

/** 已应用迁移列表，用于备份 manifest / 启动自检。 */
export function appliedMigrations(db: SqliteConnection): string[] {
  try {
    return db
      .prepare('SELECT id FROM _app_migrations ORDER BY id')
      .all()
      .map((row) => String(row.id));
  } catch {
    return [];
  }
}
