import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, test } from 'node:test';

import { openDatabase, closeDatabase, getDb, isDbAvailable, type SqliteConnection } from '../src/lib/db/driver.js';
import { appliedMigrations, migrate } from '../src/lib/db/migrate.js';

const MIGRATIONS = path.resolve('data', 'db', 'migrations');
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'lf-migrate-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  closeDatabase();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function freshDb(): string {
  const dir = tempDir();
  const file = path.join(dir, 'test.db');
  openDatabase(file);
  return file;
}

function tableNames(db: SqliteConnection): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
}

test('空库执行 baseline 建出 21 张表并记录迁移', () => {
  freshDb();
  const db = getDb();
  const pending = migrate(db, MIGRATIONS);
  assert.deepEqual(pending, ['0001_init_sqlite.sql']);
  // 21 张业务表 + 迁移记录表
  assert.equal(tableNames(db).filter((name) => name !== '_app_migrations').length, 21);
  assert.ok(tableNames(db).includes('app_configs'));
  assert.ok(tableNames(db).includes('generation_items'));
  assert.deepEqual(appliedMigrations(db), ['0001_init_sqlite.sql']);
  assert.equal(isDbAvailable(), true);
});

test('重复执行迁移幂等，不重复记录', () => {
  freshDb();
  const db = getDb();
  migrate(db, MIGRATIONS);
  const again = migrate(db, MIGRATIONS);
  assert.deepEqual(again, []);
  assert.deepEqual(appliedMigrations(db), ['0001_init_sqlite.sql']);
});

test('坏 SQL 回滚且不留下部分表/迁移记录', () => {
  freshDb();
  const db = getDb();
  const dir = tempDir();
  writeFileSync(path.join(dir, '0001_bad.sql'), 'CREATE TABLE will_rollback (id TEXT);\nTHIS IS NOT SQL;\n');
  assert.throws(() => migrate(db, dir), /数据库迁移失败：0001_bad.sql/);
  assert.equal(tableNames(db).includes('will_rollback'), false);
  const records = db.prepare('SELECT id FROM _app_migrations').all();
  assert.equal(records.length, 0);
});

test('迁移前生成 VACUUM INTO 备份，并保留旧结构', () => {
  freshDb();
  const db = getDb();
  const backups = tempDir();
  migrate(db, MIGRATIONS, backups);

  const dir = tempDir();
  writeFileSync(path.join(dir, '0002_add_note.sql'), 'CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT);\n');
  const pending = migrate(db, dir, backups);
  assert.deepEqual(pending, ['0002_add_note.sql']);
  assert.ok(tableNames(db).includes('notes'));

  const files = readdirSync(backups).filter((file) => file.startsWith('db-') && file.endsWith('.db'));
  assert.equal(files.length, 1);
  const snapshot = new DatabaseSync(path.join(backups, files[0]!));
  try {
    const names = snapshot
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name));
    assert.ok(names.includes('app_configs'));
    assert.equal(names.includes('notes'), false);
  } finally {
    snapshot.close();
  }
});

test('空库缺少迁移目录时明确报错，不静默建空库', () => {
  freshDb();
  const db = getDb();
  const empty = tempDir();
  assert.throws(() => migrate(db, path.join(empty, 'missing')), /数据库迁移目录为空或不存在/);
});

test('已建表的库缺少迁移目录时允许继续启动（避免升级包缺文件锁死）', () => {
  freshDb();
  const db = getDb();
  migrate(db, MIGRATIONS);
  const empty = tempDir();
  assert.deepEqual(migrate(db, path.join(empty, 'missing')), []);
});

test('外键约束在连接上启用', () => {
  freshDb();
  const db = getDb();
  migrate(db, MIGRATIONS);
  const row = db.prepare('PRAGMA foreign_keys').get();
  assert.equal(Number(Object.values(row ?? {})[0]), 1);
  assert.throws(() => {
    db.prepare(
      `INSERT INTO selling_points (id, productId, text, dimension, evidenceIds, source, selected, sort, createdAt)
       VALUES ('sp1', 'missing-product', 'x', 'y', '[]', 'ai', 0, 0, '2026-01-01T00:00:00.000Z')`,
    ).run();
  }, /FOREIGN KEY constraint failed/);
});
