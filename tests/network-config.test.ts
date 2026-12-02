import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import {
  getPublicNetworkConfig,
  saveNetworkConfig,
  testNetwork,
} from '../src/lib/config/network-config.js';
import { resetSecureStore } from '../src/lib/config/secure-store.js';
import { closeDatabase, getDb, openDatabase } from '../src/lib/db/driver.js';
import { migrate } from '../src/lib/db/migrate.js';
import { configureRuntime, resetRuntimePaths } from '../src/lib/runtime/paths.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'lf-network-'));
  dirs.push(dir);
  return dir;
}

function env(): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = {};
  return copy;
}

afterEach(() => {
  closeDatabase();
  delete process.env.ECOM_CONFIG_SECRET;
  delete process.env.ECOM_LLM_PROXY;
  delete process.env.ECOM_IMAGE_PROXY;
  resetSecureStore();
  resetRuntimePaths();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('无数据库时保存到本地 network.enc，明文密码不落盘', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  const dir = tempDir();
  configureRuntime({ dataRoot: dir });

  const runtime = env();
  const saved = await saveNetworkConfig(
    { mode: 'manual', host: '127.0.0.1', port: 7890, username: 'user', password: 'p@ss' },
    runtime,
  );
  assert.equal(saved.mode, 'manual');
  assert.equal(saved.source, 'local');
  assert.equal(saved.hasPassword, true);
  assert.equal((saved as unknown as Record<string, unknown>).password, undefined);
  assert.equal(runtime.ECOM_LLM_PROXY, 'http://user:p%40ss@127.0.0.1:7890');
  assert.equal(runtime.ECOM_IMAGE_PROXY, runtime.ECOM_LLM_PROXY);

  const raw = readFileSync(path.join(dir, 'config', 'network.enc'), 'utf8');
  assert.ok(raw.startsWith('v1:'));
  assert.equal(raw.includes('p@ss'), false);
  assert.equal(raw.includes('user'), false);
});

test('空密码保存保留原密码；切到直连删除代理环境变量', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  const dir = tempDir();
  configureRuntime({ dataRoot: dir });

  const first = env();
  await saveNetworkConfig(
    { mode: 'manual', host: 'proxy.local', port: 8080, username: 'u', password: 'secret-1' },
    first,
  );

  const second = env();
  const retained = await saveNetworkConfig(
    { mode: 'manual', host: 'proxy.local', port: 8080, username: 'u', password: '' },
    second,
  );
  assert.equal(retained.hasPassword, true);

  const direct = env();
  direct.ECOM_LLM_PROXY = 'http://old:1';
  direct.ECOM_IMAGE_PROXY = 'http://old:1';
  const cleared = await saveNetworkConfig({ mode: 'direct' }, direct);
  assert.equal(cleared.mode, 'direct');
  assert.equal(cleared.hasPassword, false);
  assert.equal(direct.ECOM_LLM_PROXY, undefined);
  assert.equal(direct.ECOM_IMAGE_PROXY, undefined);
});

test('数据库可用时写入 app_configs，读取不回显密码', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  const dir = tempDir();
  configureRuntime({ dataRoot: dir });
  openDatabase(path.join(dir, 'db', 'listingfoundry.db'));
  migrate(getDb(), path.resolve('data', 'db', 'migrations'), path.join(dir, 'backups'));

  const saved = await saveNetworkConfig(
    { mode: 'manual', host: '10.0.0.2', port: 3128, username: 'corp', password: 'top-secret' },
    env(),
  );
  assert.equal(saved.source, 'database');
  assert.equal(saved.databaseAvailable, true);

  const row = getDb().prepare("SELECT valueEncrypted FROM app_configs WHERE key = 'network-config'").get();
  assert.ok(String(row?.valueEncrypted).startsWith('v1:'));
  assert.equal(String(row?.valueEncrypted).includes('top-secret'), false);

  const publicConfig = await getPublicNetworkConfig(env());
  assert.equal(publicConfig.source, 'database');
  assert.equal(publicConfig.host, '10.0.0.2');
  assert.equal(publicConfig.port, 3128);
  assert.equal(publicConfig.hasPassword, true);
  assert.equal((publicConfig as unknown as Record<string, unknown>).password, undefined);
});

test('默认关闭代理；开关关闭后不注入环境变量，重新开启可恢复资料', async () => {
  process.env.ECOM_CONFIG_SECRET = 'test-secret';
  const dir = tempDir();
  configureRuntime({ dataRoot: dir });

  const defaults = await getPublicNetworkConfig(env());
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.mode, 'direct');

  const runtime = env();
  const saved = await saveNetworkConfig(
    { enabled: true, host: 'proxy.local', port: 8080, username: 'u', password: 'p' },
    runtime,
  );
  assert.equal(saved.enabled, true);
  assert.equal(runtime.ECOM_LLM_PROXY, 'http://u:p@proxy.local:8080');

  const disabledEnv = { ...runtime };
  const disabled = await saveNetworkConfig({ enabled: false }, disabledEnv);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.host, '');
  assert.equal(disabled.hasPassword, false);
  assert.equal(disabledEnv.ECOM_LLM_PROXY, undefined);
  assert.equal(disabledEnv.ECOM_IMAGE_PROXY, undefined);

  const reopened = await getPublicNetworkConfig(env());
  assert.equal(reopened.enabled, false);
  assert.match(readFileSync(path.join(dir, 'config', 'network.enc'), 'utf8'), /^v1:/);
});

test('兼容旧环境变量：读取来源标记 env，不覆盖用户旧配置', async () => {
  const dir = tempDir();
  configureRuntime({ dataRoot: dir });
  const runtime = env();
  runtime.ECOM_LLM_PROXY = 'http://legacy:pass@proxy.example:8080';

  const current = await getPublicNetworkConfig(runtime);
  assert.equal(current.source, 'env');
  assert.equal(current.enabled, true);
  assert.equal(current.mode, 'manual');
  assert.equal(current.host, 'proxy.example');
  assert.equal(current.port, 8080);
  assert.equal(current.hasPassword, true);
});

test('直连模式测试固定目标，不接收任意 URL', async () => {
  const calls: string[] = [];
  const fakeFetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return new Response('{}', { status: 401 });
  }) as unknown as typeof fetch;

  const result = await testNetwork({ mode: 'direct' }, env(), { fetchImpl: fakeFetch });
  assert.equal(result.mode, 'direct');
  assert.equal(result.results.length, 2);
  assert.ok(result.results.every((item) => item.reachable && item.status === 401));
  assert.deepEqual(calls.sort(), [
    'https://api.deepseek.com/v1/models',
    'https://api.openai.com/v1/models',
  ]);
});

test('手动代理不可用时明确失败，不静默回退直连', async () => {
  const result = await testNetwork(
    { mode: 'manual', host: '127.0.0.1', port: 1, username: '', password: '' },
    env(),
  );
  assert.equal(result.mode, 'manual');
  assert.equal(result.results.length, 2);
  assert.ok(result.results.every((item) => item.reachable === false));
  assert.ok(result.results.every((item) => typeof item.error === 'string' && item.error.length > 0));
});
