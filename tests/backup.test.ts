import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { createBackup, verifyBackup } from '../src/lib/backup/export.js';
import { closeDatabase, getDb, openDatabase } from '../src/lib/db/driver.js';
import { countAppConfigs } from '../src/lib/db/backup.js';
import { migrate } from '../src/lib/db/migrate.js';
import { configureRuntime, getRuntimePaths, resetRuntimePaths } from '../src/lib/runtime/paths.js';

const dirs: string[] = [];

function tempDir(prefix = 'lf-backup-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function setupDataRoot(): string {
  const dir = tempDir();
  configureRuntime({ dataRoot: dir, assetsRoot: path.resolve('data') });
  openDatabase(path.join(dir, 'db', 'listingfoundry.db'));
  migrate(getDb(), path.resolve('data', 'db', 'migrations'), path.join(dir, 'backups'));
  getDb()
    .prepare('INSERT INTO app_configs (key, valueEncrypted, updatedAt) VALUES (?, ?, ?)')
    .run('model-config', 'v1:secret', new Date().toISOString());

  mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  writeFileSync(path.join(dir, 'uploads', 'a.png'), 'png');
  mkdirSync(path.join(dir, 'jobs'), { recursive: true });
  writeFileSync(path.join(dir, 'jobs', 'job-1.json'), '{"id":"job-1"}');
  mkdirSync(path.join(dir, 'billing'), { recursive: true });
  writeFileSync(path.join(dir, 'billing', 'usage.json'), '[]');
  mkdirSync(path.join(dir, 'config'), { recursive: true });
  writeFileSync(path.join(dir, 'config', 'models.enc'), 'v1:secret');
  mkdirSync(path.join(dir, 'logs'), { recursive: true });
  writeFileSync(path.join(dir, 'logs', 'server.log'), 'log');
  return dir;
}

afterEach(() => {
  closeDatabase();
  resetRuntimePaths();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('导出备份只含 db/jobs/billing，app_configs 已清空', async () => {
  setupDataRoot();
  const targetParent = tempDir('lf-backup-out-');
  const { dir, meta } = await createBackup({
    paths: getRuntimePaths(),
    targetParent,
    appVersion: '0.1.0',
    platform: 'linux-x64',
    now: new Date('2026-12-01T12:00:00Z'),
  });

  assert.ok(dir.startsWith(path.join(targetParent, 'ListingFoundry-backup-')));
  assert.deepEqual(readdirSync(dir).sort(), ['backup-meta.json', 'billing', 'db', 'jobs']);
  assert.equal(meta.formatVersion, 2);
  assert.equal(meta.configStripped, true);
  assert.equal(meta.uploadsIncluded, false);
  assert.deepEqual(meta.included, ['db', 'jobs', 'billing']);
  assert.deepEqual(meta.excluded, ['uploads', 'config', 'logs', 'profile', 'backups']);
  assert.equal(meta.schemaVersion, '0001_init_sqlite.sql');
  assert.equal(meta.platform, 'linux-x64');
  assert.equal(meta.dbBytes, statSync(path.join(dir, 'db', 'listingfoundry.db')).size);
  assert.match(meta.dbSha256, /^[a-f0-9]{64}$/);

  const dbCopy = path.join(dir, 'db', 'listingfoundry.db');
  assert.equal(countAppConfigs(dbCopy), 0);
  assert.equal(readFileSync(path.join(dir, 'jobs', 'job-1.json'), 'utf8'), '{"id":"job-1"}');

  const onDisk = JSON.parse(readFileSync(path.join(dir, 'backup-meta.json'), 'utf8')) as { dbSha256: string };
  assert.equal(onDisk.dbSha256, meta.dbSha256);
});

test('verifyBackup 校验 sha256 / integrity / schema 版本', async () => {
  setupDataRoot();
  const { dir } = await createBackup({
    paths: getRuntimePaths(),
    targetParent: tempDir('lf-backup-out-'),
    appVersion: '0.1.0',
  });

  const ok = await verifyBackup(dir, '0001_init_sqlite.sql');
  assert.equal(ok.ok, true, ok.issues.join('；'));
  assert.equal(ok.meta?.configStripped, true);

  // 未来版本备份不允许降级打开
  const future = await verifyBackup(dir, '0000_init.sql');
  assert.equal(future.ok, false);
  assert.ok(future.issues.some((issue) => issue.includes('请先升级应用')));

  // 篡改数据库后 sha 校验失败
  const dbFile = path.join(dir, 'db', 'listingfoundry.db');
  const bytes = readFileSync(dbFile);
  bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
  writeFileSync(dbFile, bytes);
  const tampered = await verifyBackup(dir, '0001_init_sqlite.sql');
  assert.equal(tampered.ok, false);
});

test('缺少 manifest 的备份拒绝校验', async () => {
  const dir = tempDir('lf-backup-broken-');
  const result = await verifyBackup(dir, '0001_init_sqlite.sql');
  assert.equal(result.ok, false);
  assert.equal(result.meta, null);
});
