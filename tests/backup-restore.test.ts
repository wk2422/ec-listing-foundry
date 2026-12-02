import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
import {
  getPublicModelConfig,
  getRuntimeModelEnv,
  resetModelConfig,
  resetModelConfigCache,
  saveModelConfig,
} from '../src/lib/config/model-config.js';
import { saveNetworkConfig } from '../src/lib/config/network-config.js';
import { resetSecureStore } from '../src/lib/config/secure-store.js';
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

async function setupDataRoot(): Promise<string> {
  // secure-store 只接受至少 32 字节的 .secret；这里模拟 Electron 的 32 字节随机密钥。
  process.env.ECOM_CONFIG_SECRET = 'test-secret-0123456789abcdef0123456789';
  const dir = tempDir();
  configureRuntime({ dataRoot: dir, assetsRoot: ASSETS });
  openDatabase(path.join(dir, 'db', 'listingfoundry.db'));
  migrate(getDb(), path.resolve('data', 'db', 'migrations'), path.join(dir, 'backups'));
  await saveModelConfig({
    text: { provider: 'deepseek', baseUrl: '', model: '', apiKey: 'sk-restore-secret', reasoningEffort: 'high' },
    image: { provider: 'sensenova', baseUrl: '', model: '', apiKey: 'img-restore-secret', resolution: '' },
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
  mkdirSync(path.join(dir, 'config'), { recursive: true });
  writeFileSync(path.join(dir, 'config', 'old.txt'), 'old-config');
  return dir;
}

async function makeBackup(): Promise<{ backupFile: string }> {
  const parent = tempDir('lf-restore-out-');
  const result = await createBackup({
    paths: getRuntimePaths(),
    targetFile: path.join(parent, 'backup.lfbak'),
    appVersion: '0.1.0',
    platform: 'linux-x64',
    now: new Date('2026-12-01T12:00:00Z'),
  });
  return { backupFile: result.file };
}

afterEach(() => {
  closeDatabase();
  delete process.env.ECOM_CONFIG_SECRET;
  resetSecureStore();
  resetModelConfigCache();
  resetRuntimePaths();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('整库恢复替换数据库、任务、上传图与配置，并保留恢复前快照', async () => {
  const dataRoot = await setupDataRoot();
  const paths = getRuntimePaths();
  const { backupFile } = await makeBackup();

  // 备份之后继续使用：新增任务/上传图，并清空模型配置
  writeFileSync(path.join(dataRoot, 'jobs', 'job-2.json'), '{"id":"job-2"}');
  writeFileSync(path.join(dataRoot, 'uploads', 'b.png'), 'png2');
  await resetModelConfig({});
  await saveNetworkConfig({ enabled: false, mode: 'direct' }, {});
  closeDatabase();

  const result = await restoreBackup({
    backupFile,
    paths,
    now: new Date('2026-12-02T00:00:00Z'),
  });

  assert.ok(result.preRestoreDb && existsSync(result.preRestoreDb));
  assert.ok(statSync(result.preRestoreDb).size > 0);
  assert.ok(existsSync(result.markerFile));
  // 恢复前的当前库快照仍保留配置
  assert.ok(countAppConfigs(result.preRestoreDb) >= 1);

  const marker = await readRestoreMarker(dataRoot);
  assert.equal(marker?.version, 2);
  assert.equal(marker?.configIncluded, true);
  assert.equal(marker?.uploadsIncluded, true);
  assert.equal(marker?.schemaVersion, '0001_init_sqlite.sql');
  assert.match(marker?.notes ?? '', /模型/);

  // jobs 回到备份时内容；恢复前的 job-2 在改名保留的旧目录里
  assert.deepEqual(readdirSync(path.join(dataRoot, 'jobs')), ['job-1.json']);
  const asideJobs = readdirSync(dataRoot).find((name) => name.startsWith('jobs.pre-restore-'));
  assert.ok(asideJobs && existsSync(path.join(dataRoot, asideJobs, 'job-2.json')));

  // uploads 同样整体恢复
  assert.deepEqual(readdirSync(path.join(dataRoot, 'uploads')), ['a.png']);
  const asideUploads = readdirSync(dataRoot).find((name) => name.startsWith('uploads.pre-restore-'));
  assert.ok(asideUploads && existsSync(path.join(dataRoot, asideUploads, 'b.png')));

  // 配置从备份重建：模型/网络.enc 存在
  assert.ok(existsSync(path.join(dataRoot, 'config', 'models.enc')));
  assert.ok(existsSync(path.join(dataRoot, 'config', 'network.enc')));
  assert.ok(existsSync(path.join(dataRoot, 'config', '.secret')));
  const asideConfig = readdirSync(dataRoot).find((name) => name.startsWith('config.pre-restore-'));
  assert.ok(asideConfig);

  // 备份库 app_configs 已清空，配置由本地加密快照承接
  assert.equal(countAppConfigs(paths.dbFile), 0);

  // 模拟重启：Electron 重新生成/读取 secret.bin 前，必须能用恢复时落下的 .secret 解密。
  delete process.env.ECOM_CONFIG_SECRET;
  resetModelConfigCache();
  resetSecureStore();
  const config = await getPublicModelConfig({});
  assert.equal(config.text.hasKey, true);
  assert.equal(config.image.hasKey, true);
  const env = await getRuntimeModelEnv({});
  assert.equal(env.LLM_DEEPSEEK_API_KEY, 'sk-restore-secret');
  assert.equal(env.IMAGE_SENSENOVA_API_KEY, 'img-restore-secret');
  assert.match(env.ECOM_LLM_PROXY ?? '', /127\.0\.0\.1:7890/);

  await clearRestoreMarker(dataRoot);
  assert.equal(await readRestoreMarker(dataRoot), null);
});

test('备份签名被篡改时拒绝恢复，且不修改当前数据', async () => {
  const dataRoot = await setupDataRoot();
  const { backupFile } = await makeBackup();
  closeDatabase();

  const bytes = readFileSync(backupFile);
  bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
  writeFileSync(backupFile, bytes);

  await assert.rejects(
    () => restoreBackup({ backupFile, paths: getRuntimePaths() }),
    (error: unknown) => error instanceof RestoreError && error.issues.some((issue) => /签名校验失败/.test(issue)),
  );
  assert.ok(existsSync(path.join(dataRoot, 'jobs', 'job-1.json')));
  assert.ok(existsSync(path.join(dataRoot, 'uploads', 'a.png')));
  assert.ok(!existsSync(path.join(dataRoot, '.restore-pending.json')));
  assert.ok(!readdirSync(dataRoot).some((name) => name.includes('pre-restore')));
});

test('备份 schemaVersion 高于当前应用时拒绝恢复', async () => {
  await setupDataRoot();
  const { backupFile } = await makeBackup();
  closeDatabase();

  // 通过当前版本参数模拟“未来版本备份”
  await assert.rejects(
    () => restoreBackup({ backupFile, paths: getRuntimePaths(), currentSchemaVersion: '0000_init.sql' }),
    (error: unknown) => error instanceof RestoreError && error.issues.some((issue) => issue.includes('高于当前应用')),
  );
});
