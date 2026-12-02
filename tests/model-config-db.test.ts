import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import type { SaveModelConfigInput } from '../src/lib/config/model-config.js';
import {
  getPublicModelConfig,
  getRuntimeModelEnv,
  resetModelConfigCache,
  saveModelConfig,
} from '../src/lib/config/model-config.js';
import { saveNetworkConfig } from '../src/lib/config/network-config.js';
import { resetSecureStore } from '../src/lib/config/secure-store.js';
import { closeDatabase, getDb, openDatabase } from '../src/lib/db/driver.js';
import { migrate } from '../src/lib/db/migrate.js';
import { configureRuntime, resetRuntimePaths } from '../src/lib/runtime/paths.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'lf-model-'));
  dirs.push(dir);
  return dir;
}

function input(key: string): SaveModelConfigInput {
  return {
    text: { provider: 'deepseek' as const, baseUrl: '', model: '', apiKey: key, reasoningEffort: 'none' },
    image: { provider: 'openai' as const, baseUrl: '', model: '', apiKey: `img-${key}`, resolution: '' },
  };
}

function withDb(): string {
  const dir = tempDir();
  configureRuntime({ dataRoot: dir });
  openDatabase(path.join(dir, 'db', 'listingfoundry.db'));
  migrate(getDb(), path.resolve('data', 'db', 'migrations'), path.join(dir, 'backups'));
  return dir;
}

afterEach(() => {
  closeDatabase();
  delete process.env.ECOM_CONFIG_SECRET;
  resetSecureStore();
  resetModelConfigCache();
  resetRuntimePaths();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('数据库可用时模型配置写 app_configs，密钥以密文保存且不回显', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  withDb();
  const saved = await saveModelConfig(input('sk-live-secret'), {});
  assert.equal(saved.storage, 'database');
  assert.equal(saved.databaseAvailable, true);
  assert.equal(saved.text.hasKey, true);
  assert.equal(saved.text.keySource, 'saved');
  assert.equal(saved.text.keyHint.includes('cret'), true);
  assert.equal(saved.text.keyHint.includes('sk-live'), false);

  const row = getDb().prepare("SELECT valueEncrypted FROM app_configs WHERE key = 'model-config'").get();
  assert.ok(String(row?.valueEncrypted).startsWith('v1:'));
  assert.equal(String(row?.valueEncrypted).includes('sk-live-secret'), false);

  const reloaded = await getPublicModelConfig({});
  assert.equal(reloaded.storage, 'database');
  assert.equal(reloaded.text.provider, 'deepseek');
  assert.equal(reloaded.image.provider, 'openai');
  assert.equal(reloaded.ready, true);
});

test('数据库不可用时回退本地加密文件，同样不落明文密钥', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  const dir = tempDir();
  configureRuntime({ dataRoot: dir });
  resetModelConfigCache();

  const saved = await saveModelConfig(input('sk-local-secret'), {});
  assert.equal(saved.storage, 'local');
  assert.equal(saved.databaseAvailable, false);

  const file = path.join(dir, 'config', 'models.enc');
  assert.equal(existsSync(file), true);
  const raw = readFileSync(file, 'utf8');
  assert.ok(raw.startsWith('v1:'));
  assert.equal(raw.includes('sk-local-secret'), false);

  const reloaded = await getPublicModelConfig({});
  assert.equal(reloaded.storage, 'local');
  assert.equal(reloaded.text.hasKey, true);
});

test('数据库已有配置时优先于本地文件；数据库失败也不影响保存', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  const dir = withDb();
  await saveModelConfig(input('sk-db-first'), {});
  resetModelConfigCache();

  // 关闭数据库后，读取回退到本地文件/环境变量，不抛错
  closeDatabase();
  resetModelConfigCache();
  const offline = await getPublicModelConfig({});
  assert.equal(offline.storage, 'env');
  assert.equal(offline.text.hasKey, false);
  assert.equal(typeof offline.text.hasKey, 'boolean');

  // 本地路径可用时保存仍成功
  configureRuntime({ dataRoot: dir });
  const local = await saveModelConfig(input('sk-offline'), {});
  assert.equal(local.storage, 'local');
});

test('getRuntimeModelEnv 注入系统设置里的网络代理，直连时清除', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  withDb();

  await saveNetworkConfig(
    { mode: 'manual', host: 'proxy.invalid', port: 8080, username: 'u', password: 'p' },
    process.env,
  );
  const proxied = await getRuntimeModelEnv({});
  assert.equal(proxied.ECOM_LLM_PROXY, 'http://u:p@proxy.invalid:8080');
  assert.equal(proxied.ECOM_IMAGE_PROXY, proxied.ECOM_LLM_PROXY);

  await saveNetworkConfig({ mode: 'direct' }, process.env);
  const direct = await getRuntimeModelEnv({
    ECOM_LLM_PROXY: 'http://stale:1',
    ECOM_IMAGE_PROXY: 'http://stale:1',
  });
  assert.equal(direct.ECOM_LLM_PROXY, undefined);
  assert.equal(direct.ECOM_IMAGE_PROXY, undefined);
});

test('本地加密配置在数据库可用后可读，保存后迁移到数据库', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  const dir = tempDir();
  configureRuntime({ dataRoot: dir });
  resetModelConfigCache();

  const local = await saveModelConfig(input('sk-local-first'), {});
  assert.equal(local.storage, 'local');

  openDatabase(path.join(dir, 'db', 'listingfoundry.db'));
  migrate(getDb(), path.resolve('data', 'db', 'migrations'), path.join(dir, 'backups'));
  resetModelConfigCache();

  const readable = await getPublicModelConfig({});
  assert.equal(readable.storage, 'local');
  assert.equal(readable.databaseAvailable, true);
  assert.equal(readable.text.hasKey, true);

  const migrated = await saveModelConfig(input('sk-db-now'), {});
  assert.equal(migrated.storage, 'database');
  const row = getDb().prepare("SELECT valueEncrypted FROM app_configs WHERE key = 'model-config'").get();
  assert.ok(String(row?.valueEncrypted).startsWith('v1:'));
});
