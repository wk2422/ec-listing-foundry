import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { readBackupArchive } from '../src/lib/backup/archive.js';
import { createBackup, verifyBackup } from '../src/lib/backup/export.js';
import { saveModelConfig } from '../src/lib/config/model-config.js';
import { saveNetworkConfig } from '../src/lib/config/network-config.js';
import { resetSecureStore } from '../src/lib/config/secure-store.js';
import { countAppConfigs } from '../src/lib/db/backup.js';
import { closeDatabase, getDb, openDatabase } from '../src/lib/db/driver.js';
import { migrate } from '../src/lib/db/migrate.js';
import { configureRuntime, getRuntimePaths, resetRuntimePaths } from '../src/lib/runtime/paths.js';

const dirs: string[] = [];

function tempDir(prefix = 'lf-backup-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function setupDataRoot(): Promise<string> {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  const dir = tempDir();
  configureRuntime({ dataRoot: dir, assetsRoot: path.resolve('data') });
  openDatabase(path.join(dir, 'db', 'listingfoundry.db'));
  migrate(getDb(), path.resolve('data', 'db', 'migrations'), path.join(dir, 'backups'));
  await saveModelConfig({
    text: { provider: 'deepseek', baseUrl: '', model: '', apiKey: 'sk-backup-secret', reasoningEffort: 'high' },
    image: { provider: 'sensenova', baseUrl: '', model: '', apiKey: 'img-backup-secret', resolution: '' },
  }, {});
  await saveNetworkConfig({
    enabled: true,
    mode: 'manual',
    host: '127.0.0.1',
    port: 7890,
    username: 'proxy-user',
    password: 'proxy-password',
  }, {});

  mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  writeFileSync(path.join(dir, 'uploads', 'a.png'), 'png');
  mkdirSync(path.join(dir, 'jobs'), { recursive: true });
  writeFileSync(path.join(dir, 'jobs', 'job-1.json'), '{"id":"job-1"}');
  mkdirSync(path.join(dir, 'billing'), { recursive: true });
  writeFileSync(path.join(dir, 'billing', 'usage.json'), '[]');
  mkdirSync(path.join(dir, 'metrics'), { recursive: true });
  writeFileSync(path.join(dir, 'metrics', 'timing.json'), '{"strategy":1}');
  return dir;
}

afterEach(() => {
  closeDatabase();
  delete process.env.ECOM_CONFIG_SECRET;
  resetSecureStore();
  resetRuntimePaths();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('导出整库备份为加密签名文件，包含上传图与模型/网络配置', async () => {
  await setupDataRoot();
  const target = path.join(tempDir('lf-backup-out-'), 'backup.lfbak');
  const { file, meta } = await createBackup({
    paths: getRuntimePaths(),
    targetFile: target,
    appVersion: '0.1.0',
    platform: 'linux-x64',
    now: new Date('2026-12-01T12:00:00Z'),
  });

  assert.equal(file, target);
  assert.ok(existsSync(file));
  assert.equal(statSync(file).size, meta.bytes);
  assert.equal(meta.formatVersion, 2);
  assert.equal(meta.configIncluded, true);
  assert.equal(meta.uploadsIncluded, true);
  assert.deepEqual(meta.included, ['db', 'jobs', 'billing', 'uploads', 'config', 'metrics']);
  assert.deepEqual(meta.excluded, ['logs', 'backups', 'profile']);
  assert.ok(meta.fileCount >= 6);
  assert.match(meta.sha256, /^[a-f0-9]{64}$/);

  const raw = readFileSync(file);
  assert.equal(raw.includes(Buffer.from('sk-backup-secret')), false);
  assert.equal(raw.includes(Buffer.from('img-backup-secret')), false);
  assert.equal(raw.includes(Buffer.from('proxy-password')), false);

  const archive = await readBackupArchive(file);
  const paths = archive.files.map((entry) => entry.path).sort();
  assert.ok(paths.includes('db/listingfoundry.db'));
  assert.ok(paths.includes('uploads/a.png'));
  assert.ok(paths.includes('metrics/timing.json'));
  assert.ok(paths.includes('config/portable-config.json'));

  const configEntry = archive.files.find((entry) => entry.path === 'config/portable-config.json')!;
  const portable = JSON.parse(configEntry.data.toString('utf8')) as {
    model: { text: { apiKey: string }; image: { apiKey: string } };
    network: { password: string };
  };
  assert.equal(portable.model.text.apiKey, 'sk-backup-secret');
  assert.equal(portable.model.image.apiKey, 'img-backup-secret');
  assert.equal(portable.network.password, 'proxy-password');

  const dbEntry = archive.files.find((entry) => entry.path === 'db/listingfoundry.db')!;
  const dbFile = path.join(tempDir('lf-backup-db-'), 'listingfoundry.db');
  writeFileSync(dbFile, dbEntry.data);
  assert.equal(countAppConfigs(dbFile), 0);

  const verified = await verifyBackup(file, '0001_init_sqlite.sql');
  assert.equal(verified.ok, true, verified.issues.join('；'));
  assert.equal(verified.meta?.configIncluded, true);
  assert.equal(verified.meta?.uploadsIncluded, true);
});

test('篡改备份文件会验签失败，不会进入解密导入', async () => {
  await setupDataRoot();
  const target = path.join(tempDir('lf-backup-out-'), 'backup.lfbak');
  await createBackup({
    paths: getRuntimePaths(),
    targetFile: target,
    appVersion: '0.1.0',
  });

  const bytes = readFileSync(target);
  bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
  writeFileSync(target, bytes);

  const result = await verifyBackup(target, '0001_init_sqlite.sql');
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => /签名校验失败|解密失败|校验失败/.test(issue)));
});

test('非本应用文件或缺少 manifest 的文件被拒绝', async () => {
  const target = path.join(tempDir('lf-backup-broken-'), 'bad.lfbak');
  writeFileSync(target, Buffer.alloc(64, 7));
  const result = await verifyBackup(target, '0001_init_sqlite.sql');
  assert.equal(result.ok, false);
  assert.equal(result.meta, null);
  assert.ok(result.issues.some((issue) => issue.includes('不是由套图工坊导出')));
});
