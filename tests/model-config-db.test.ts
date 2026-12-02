import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import type { SaveModelConfigInput } from '../src/lib/config/model-config.js';
import {
  getPublicModelConfig,
  getRuntimeModelEnv,
  resetModelConfig,
  resetModelConfigCache,
  saveModelConfig,
} from '../src/lib/config/model-config.js';
import { saveNetworkConfig } from '../src/lib/config/network-config.js';
import { configFilePath, encryptValue, resetSecureStore } from '../src/lib/config/secure-store.js';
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

test('火山引擎 Coding Plan 与 Agent Plan 写入专属 Base URL 和模型', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  withDb();

  const coding = await saveModelConfig(
    {
      text: {
        provider: 'ark',
        arkPlan: 'coding',
        baseUrl: '',
        model: '',
        apiKey: 'sk-coding',
        reasoningEffort: 'none',
      },
      image: { provider: 'openai', baseUrl: '', model: '', apiKey: 'img-key', resolution: '' },
    },
    {},
  );
  assert.equal(coding.text.arkPlan, 'coding');
  assert.equal(coding.text.baseUrl, 'https://ark.cn-beijing.volces.com/api/coding/v3');
  assert.equal(coding.text.model, 'ark-code-latest');
  const codingEnv = await getRuntimeModelEnv({});
  assert.equal(codingEnv.LLM_ARK_BASE_URL, 'https://ark.cn-beijing.volces.com/api/coding/v3');
  assert.equal(codingEnv.LLM_ARK_CHAT_MODEL, 'ark-code-latest');

  const agent = await saveModelConfig(
    {
      text: {
        provider: 'ark',
        arkPlan: 'agent',
        baseUrl: '',
        model: '',
        apiKey: 'sk-agent-text',
        reasoningEffort: 'none',
      },
      image: {
        provider: 'ark',
        arkPlan: 'agent',
        baseUrl: '',
        model: '',
        apiKey: 'sk-agent',
        resolution: '2K',
      },
    },
    {},
  );
  assert.equal(agent.text.arkPlan, 'agent');
  assert.equal(agent.text.baseUrl, 'https://ark.cn-beijing.volces.com/api/plan/v3');
  assert.equal(agent.text.model, 'ark-code-latest');
  const agentEnv = await getRuntimeModelEnv({});
  assert.equal(agentEnv.LLM_ARK_BASE_URL, 'https://ark.cn-beijing.volces.com/api/plan/v3');
  assert.equal(agentEnv.LLM_ARK_CHAT_MODEL, 'ark-code-latest');
  assert.equal(agentEnv.IMAGE_ARK_BASE_URL, 'https://ark.cn-beijing.volces.com/api/plan/v3');
  assert.equal(agentEnv.IMAGE_ARK_MODEL, 'doubao-seedream-5.0-pro');
  assert.equal(agentEnv.IMAGE_ARK_SIZE, '2K');
});

test('生图分辨率可切回「自动」，不再沿用旧固定档位', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  withDb();
  const base: SaveModelConfigInput = {
    text: { provider: 'deepseek', baseUrl: '', model: '', apiKey: 'sk-text', reasoningEffort: 'none' },
    image: {
      provider: 'ark',
      arkPlan: 'standard',
      baseUrl: '',
      model: '',
      apiKey: 'sk-image',
      resolution: '2K',
    },
  };
  const fixed = await saveModelConfig(base, {});
  assert.equal(fixed.image.resolution, '2K');
  assert.equal((await getRuntimeModelEnv({})).IMAGE_ARK_SIZE, '2K');

  const auto = await saveModelConfig(
    { ...base, image: { ...base.image, resolution: '' } },
    {},
  );
  assert.equal(auto.image.resolution, '');
  assert.equal((await getRuntimeModelEnv({})).IMAGE_ARK_SIZE, undefined);
});

test('切换文本提供方时复用该提供方已保存的 API Key', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  withDb();
  const image = { provider: 'openai' as const, baseUrl: '', model: '', apiKey: 'img-key', resolution: '' };

  await saveModelConfig({
    text: { provider: 'deepseek', baseUrl: '', model: '', apiKey: 'sk-deep', reasoningEffort: 'none' },
    image,
  }, {});
  await saveModelConfig({
    text: { provider: 'ark', arkPlan: 'standard', baseUrl: '', model: '', apiKey: 'sk-ark', reasoningEffort: 'none' },
    image,
  }, {});

  const backToDeepseek = await saveModelConfig({
    text: { provider: 'deepseek', baseUrl: '', model: '', apiKey: '', reasoningEffort: 'none' },
    image,
  }, {});
  assert.equal(backToDeepseek.text.hasKey, true);
  assert.equal(backToDeepseek.text.profiles.find((item) => item.provider === 'deepseek')?.hasKey, true);
  assert.equal(backToDeepseek.text.profiles.find((item) => item.provider === 'ark')?.hasKey, true);
  const deepseekEnv = await getRuntimeModelEnv({});
  assert.equal(deepseekEnv.LLM_DEEPSEEK_API_KEY, 'sk-deep');

  await saveModelConfig({
    text: { provider: 'ark', arkPlan: 'standard', baseUrl: '', model: '', apiKey: '', reasoningEffort: 'none' },
    image,
  }, {});
  const arkEnv = await getRuntimeModelEnv({});
  assert.equal(arkEnv.LLM_ARK_API_KEY, 'sk-ark');
});

test('旧配置的 image.provider=auto 自动迁移为具体提供方', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  const dir = tempDir();
  configureRuntime({ dataRoot: dir });
  mkdirSync(path.join(dir, 'config'), { recursive: true });
  writeFileSync(
    path.join(dir, 'config', 'models.enc'),
    await encryptValue(JSON.stringify({
      text: { provider: 'deepseek', baseUrl: '', model: '', reasoningEffort: 'none' },
      image: { provider: 'auto', baseUrl: '', model: '', resolution: '' },
      updatedAt: new Date().toISOString(),
    })),
  );
  resetModelConfigCache();

  const config = await getPublicModelConfig({});
  assert.equal(config.image.provider, 'ark');
  assert.equal(config.image.arkPlan, 'standard');
  assert.equal(config.image.baseUrl, 'https://ark.cn-beijing.volces.com/api/v3');
});

test('默认模型与适配器对齐：DeepSeek 当前模型、SenseNova 生图模型', async () => {
  configureRuntime({ dataRoot: tempDir() });
  const config = await getPublicModelConfig({
    ECOM_LLM_PROVIDER: 'deepseek',
    ECOM_IMAGE_PROVIDER: 'sensenova',
  });
  assert.equal(config.text.provider, 'deepseek');
  assert.equal(config.text.baseUrl, 'https://api.deepseek.com');
  assert.equal(config.text.model, 'deepseek-flash');
  assert.equal(config.image.provider, 'sensenova');
  assert.equal(config.image.model, 'sensenova-u1.5-lite');
});

test('DeepSeek 配置保留 reasoning_effort 并注入运行时', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  withDb();
  const saved = await saveModelConfig({
    text: { provider: 'deepseek', baseUrl: '', model: '', apiKey: 'sk-deep', reasoningEffort: 'max' },
    image: { provider: 'sensenova', baseUrl: '', model: '', apiKey: 'img-key', resolution: '' },
  }, {});
  assert.equal(saved.text.reasoningEffort, 'max');
  assert.equal(saved.image.model, 'sensenova-u1.5-lite');
  const runtime = await getRuntimeModelEnv({});
  assert.equal(runtime.LLM_DEEPSEEK_API_KEY, 'sk-deep');
  assert.equal(runtime.LLM_REASONING_EFFORT, 'max');
});

test('重置模型配置为「不使用文本/图片模型」并清空所有 Key', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  withDb();
  await saveModelConfig(input('sk-reset'), {});
  assert.equal((await getPublicModelConfig({})).text.hasKey, true);

  const after = await resetModelConfig({});
  assert.equal(after.text.provider, 'none');
  assert.equal(after.image.provider, 'none');
  assert.equal(after.text.hasKey, false);
  assert.equal(after.image.hasKey, false);
  assert.equal(after.ready, false);
  assert.equal(after.textReady, false);
  assert.equal(after.imageReady, false);
  const row = getDb().prepare("SELECT key FROM app_configs WHERE key = 'model-config'").get();
  assert.equal(row?.key, 'model-config');
  const runtime = await getRuntimeModelEnv({});
  assert.equal(runtime.ECOM_LLM_PROVIDER, 'none');
  assert.equal(runtime.ECOM_IMAGE_PROVIDER, 'none');
});

test('数据库不可用时重置也会写入显式「不使用」配置，避免回落到旧 Key', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  configureRuntime({ dataRoot: tempDir() });
  await saveModelConfig(input('sk-local-reset'), {});
  assert.equal(existsSync(configFilePath('models.enc')), true);

  const after = await resetModelConfig({});
  assert.equal(existsSync(configFilePath('models.enc')), true);
  assert.equal(after.text.provider, 'none');
  assert.equal(after.image.provider, 'none');
  assert.equal(after.text.hasKey, false);
  assert.equal(after.image.hasKey, false);
});

test('按 scope 只保存文本或生图，另一侧保持原配置', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  withDb();
  await saveModelConfig({
    text: { provider: 'deepseek', baseUrl: '', model: 'deepseek-flash', apiKey: 'sk-text-old', reasoningEffort: 'none' },
    image: { provider: 'sensenova', baseUrl: '', model: 'sensenova-u1.6-lite', apiKey: 'img-old', resolution: '' },
  }, {});

  const textOnly = await saveModelConfig({
    scope: 'text',
    text: { provider: 'deepseek', baseUrl: '', model: 'deepseek-v4-pro', apiKey: 'sk-text-new', reasoningEffort: 'high' },
    image: { provider: 'openai', baseUrl: '', model: '', apiKey: '', resolution: '' },
  }, {});
  assert.equal(textOnly.text.model, 'deepseek-v4-pro');
  assert.equal(textOnly.image.model, 'sensenova-u1.6-lite');

  let runtime = await getRuntimeModelEnv({});
  assert.equal(runtime.LLM_DEEPSEEK_CHAT_MODEL, 'deepseek-v4-pro');
  assert.equal(runtime.LLM_DEEPSEEK_API_KEY, 'sk-text-new');
  assert.equal(runtime.IMAGE_SENSENOVA_API_KEY, 'img-old');

  const imageOnly = await saveModelConfig({
    scope: 'image',
    text: { provider: 'openai', baseUrl: '', model: '', apiKey: '', reasoningEffort: 'none' },
    image: { provider: 'task', baseUrl: 'https://task.example', model: 'gpt-image-2', apiKey: 'img-new', resolution: '2k' },
  }, {});
  assert.equal(imageOnly.text.model, 'deepseek-v4-pro');
  assert.equal(imageOnly.image.provider, 'task');
  assert.equal(imageOnly.image.model, 'gpt-image-2');

  runtime = await getRuntimeModelEnv({});
  assert.equal(runtime.LLM_DEEPSEEK_API_KEY, 'sk-text-new');
  assert.equal(runtime.IMAGE_TASK_API_KEY, 'img-new');
  assert.equal(runtime.IMAGE_SENSENOVA_API_KEY, undefined);
});

test('生产环境没有保存配置时默认不启用文本与生图模型', async () => {
  configureRuntime({ dataRoot: tempDir() });
  const config = await getPublicModelConfig({ ECOM_ENV: 'production' });
  assert.equal(config.text.provider, 'none');
  assert.equal(config.image.provider, 'none');
  assert.equal(config.textReady, false);
  assert.equal(config.imageReady, false);
  assert.equal(config.ready, false);
  assert.equal(config.text.hasKey, false);
  assert.equal(config.image.hasKey, false);
});

test('显式保存「不使用图片模型」不会回落到默认生图提供方，也不保留旧 Key', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  withDb();
  await saveModelConfig(input('sk-image-old'), {});
  const saved = await saveModelConfig({
    text: { provider: 'deepseek', baseUrl: '', model: '', apiKey: 'sk-text', reasoningEffort: 'none' },
    image: { provider: 'none', baseUrl: '', model: '', apiKey: '', resolution: '' },
  }, {});
  assert.equal(saved.image.provider, 'none');
  assert.equal(saved.image.hasKey, false);
  assert.equal(saved.image.model, '');
  assert.equal(saved.image.resolution, '');

  const env = await getRuntimeModelEnv({});
  assert.equal(env.ECOM_IMAGE_PROVIDER, 'none');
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
