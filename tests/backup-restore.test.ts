import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { createBackup } from '../src/lib/backup/export.js';
import {
  RestoreError,
  clearRestoreMarker,
  readRestoreMarker,
  restoreBackup,
} from '../src/lib/backup/restore.js';
import { countAppConfigs } from '../src/lib/db/backup.js';
import { closeDatabase, getDb, openDatabase } from '../src/lib/db/driver.js';
import { migrate } from '../src/lib/db/migrate.js';
import { configureRuntime, getRuntimePaths, resetRuntimePaths } from '../src/lib/runtime/paths.js';

const dirs: string[] = [];
const ASSETS = path.resolve('data');

function tempDir(prefix = 'lf-restore-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function setupDataRoot(): string {
  const dir = tempDir();
  configureRuntime({ dataRoot: dir, assetsRoot: ASSETS });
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
  return dir;
}

async function makeBackup(dataRoot: string): Promise<{ dataRoot: string; backupDir: string }> {
  const parent = tempDir('lf-restore-out-');
  const result = await createBackup({
    paths: getRuntimePaths(),
    targetParent: parent,
    appVersion: '0.1.0',
    platform: 'linux-x64',
    now: new Date('2026-12-01T12:00:00Z'),
  });
  return { dataRoot, backupDir: result.dir };
}

afterEach(() => {
  closeDatabase();
  resetRuntimePaths();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('恢复备份替换 DB、保留旧目录改名、写首启标记', async () => {
  const dataRoot = setupDataRoot();
  const paths = getRuntimePaths();
  const { backupDir } = await makeBackup(dataRoot);

  // 备份之后用户继续使用：新增任务、改配置
  writeFileSync(path.join(dataRoot, 'jobs', 'job-2.json'), '{"id":"job-2"}');
  writeFileSync(path.join(dataRoot, 'config', 'network.enc'), 'v1:new');
  closeDatabase();

  const result = await restoreBackup({
    backupDir,
    paths,
    now: new Date('2026-12-02T00:00:00Z'),
  });

  assert.ok(result.preRestoreDb && existsSync(result.preRestoreDb));
  assert.ok(statSync(result.preRestoreDb).size > 0);
  assert.ok(existsSync(result.markerFile));
  // 恢复前的当前库快照仍保留配置
  assert.equal(countAppConfigs(result.preRestoreDb), 1);

  const marker = await readRestoreMarker(dataRoot);
  assert.equal(marker?.version, 1);
  assert.equal(marker?.configStripped, true);
  assert.equal(marker?.uploadsIncluded, false);
  assert.equal(marker?.schemaVersion, '0001_init_sqlite.sql');
  assert.match(marker?.notes ?? '', /重新配置/);

  // jobs 回到备份时内容；恢复前的 job-2 在改名保留的旧目录里
  assert.deepEqual(readdirSync(path.join(dataRoot, 'jobs')), ['job-1.json']);
  const asideJobs = readdirSync(dataRoot).find((name) => name.startsWith('jobs.pre-restore-'));
  assert.ok(asideJobs && existsSync(path.join(dataRoot, asideJobs, 'job-2.json')));

  // config 不随备份恢复：新目录为空，旧目录保留
  assert.deepEqual(readdirSync(path.join(dataRoot, 'config')), []);
  const asideConfig = readdirSync(dataRoot).find((name) => name.startsWith('config.pre-restore-'));
  assert.ok(asideConfig && existsSync(path.join(dataRoot, asideConfig, 'network.enc')));

  // 备份库 app_configs 已清空
  assert.equal(countAppConfigs(paths.dbFile), 0);
  // uploads 不参与恢复，仍保留
  assert.deepEqual(readdirSync(path.join(dataRoot, 'uploads')), ['a.png']);

  await clearRestoreMarker(dataRoot);
  assert.equal(await readRestoreMarker(dataRoot), null);
});

test('备份校验失败时不做任何修改', async () => {
  const dataRoot = setupDataRoot();
  const { backupDir } = await makeBackup(dataRoot);
  closeDatabase();

  const backupDb = path.join(backupDir, 'db', 'listingfoundry.db');
  writeFileSync(backupDb, Buffer.concat([readFileSync(backupDb), Buffer.from('tamper')]));

  await assert.rejects(
    () => restoreBackup({ backupDir, paths: getRuntimePaths() }),
    (error: unknown) => error instanceof RestoreError && error.issues.some((issue) => issue.includes('sha256')),
  );
  assert.ok(existsSync(path.join(dataRoot, 'jobs', 'job-1.json')));
  assert.ok(existsSync(path.join(dataRoot, 'config', 'models.enc')));
  assert.ok(!existsSync(path.join(dataRoot, '.restore-pending.json')));
  assert.ok(!readdirSync(dataRoot).some((name) => name.includes('pre-restore')));
});

test('备份 schemaVersion 高于当前应用时拒绝恢复', async () => {
  const dataRoot = setupDataRoot();
  const { backupDir } = await makeBackup(dataRoot);
  closeDatabase();

  const metaFile = path.join(backupDir, 'backup-meta.json');
  const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as { schemaVersion: string };
  meta.schemaVersion = '9999_future.sql';
  writeFileSync(metaFile, JSON.stringify(meta, null, 2));

  await assert.rejects(
    () => restoreBackup({ backupDir, paths: getRuntimePaths() }),
    (error: unknown) => error instanceof RestoreError && error.issues.some((issue) => issue.includes('高于当前应用')),
  );
  assert.ok(existsSync(path.join(dataRoot, 'jobs', 'job-1.json')));
  assert.ok(!existsSync(path.join(dataRoot, '.restore-pending.json')));
});
