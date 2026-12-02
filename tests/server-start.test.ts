import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { startServer, type RunningServer } from '../server/app.js';
import { isDbOpen } from '../src/lib/db/driver.js';

const dirs: string[] = [];
const servers: RunningServer[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'lf-server-'));
  dirs.push(dir);
  return dir;
}

async function boot(options: { token?: string } = {}): Promise<RunningServer> {
  const dir = tempDir();
  const server = await startServer({
    webDir: path.resolve('web'),
    dataRoot: dir,
    assetsRoot: path.resolve('data'),
    port: 0,
    ...(options.token ? { token: options.token } : {}),
  });
  servers.push(server);
  return server;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.close().catch(() => undefined);
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('startServer({port:0}) 返回真实端口并响应 /api/health', async () => {
  const server = await boot();
  assert.ok(server.port > 0);
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const response = await fetch(`${server.url}api/health`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok: boolean; pid: number; startedAt: number };
  assert.equal(body.ok, true);
  assert.ok(body.startedAt > 0);
  assert.equal(isDbOpen(), true);
});

test('一次性 token 校验：缺失返回 403，携带后放行', async () => {
  const server = await boot({ token: 'runtime-token' });
  const denied = await fetch(`${server.url}api/health`);
  assert.equal(denied.status, 403);
  assert.equal(((await denied.json()) as { code: string }).code, 'FORBIDDEN');

  const allowed = await fetch(`${server.url}api/health`, {
    headers: { 'x-app-token': 'runtime-token' },
  });
  assert.equal(allowed.status, 200);

  const uploadDenied = await fetch(`${server.url}uploads/missing.png`);
  assert.equal(uploadDenied.status, 403);
});

test('静态页返回 200 且带上 CSP 头', async () => {
  const server = await boot();
  const response = await fetch(server.url);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.match(await response.text(), /ListingFoundry|套图工坊/);
});

test('CLI 模式没有 desktop 回调时系统路由返回 501', async () => {
  const server = await boot();
  const info = await fetch(`${server.url}api/system/data-dir`);
  assert.equal(info.status, 501);
  assert.equal(((await info.json()) as { code: string }).code, 'DESKTOP_UNAVAILABLE');

  const select = await fetch(`${server.url}api/system/data-dir/select`, { method: 'POST' });
  assert.equal(select.status, 501);

  const open = await fetch(`${server.url}api/system/data-dir/open`, { method: 'POST' });
  assert.equal(open.status, 501);

  const reset = await fetch(`${server.url}api/system/data-dir/reset`, { method: 'POST' });
  assert.equal(reset.status, 501);

  const exportBackup = await fetch(`${server.url}api/system/backup/export`, { method: 'POST' });
  assert.equal(exportBackup.status, 501);
  assert.equal(((await exportBackup.json()) as { code: string }).code, 'DESKTOP_UNAVAILABLE');

  const restoreBackup = await fetch(`${server.url}api/system/backup/restore`, { method: 'POST' });
  assert.equal(restoreBackup.status, 501);
});

test('网络代理设置接口：默认直连，非法配置 400', async () => {
  const server = await boot();
  const current = await fetch(`${server.url}api/settings/network`);
  assert.equal(current.status, 200);
  const body = (await current.json()) as { enabled: boolean; mode: string; source: string };
  assert.equal(body.enabled, false);
  assert.equal(body.mode, 'direct');
  assert.equal(body.source, 'default');

  const invalid = await fetch(`${server.url}api/settings/network`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'manual', host: '', port: '' }),
  });
  assert.equal(invalid.status, 400);
});

test('卖点流式接口在未配置文本模型时明确返回 503', async () => {
  const previous = process.env.ECOM_LLM_PROVIDER;
  process.env.ECOM_LLM_PROVIDER = 'none';
  try {
    const server = await boot();
    const response = await fetch(`${server.url}api/selling/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        brief: { name: '测试商品', categoryKey: 'home', platformKey: 'taobao' },
        variation: 0,
        excludeTexts: [],
      }),
    });
    assert.equal(response.status, 503);
    assert.equal(((await response.json()) as { code: string }).code, 'AI_UNAVAILABLE');

    const strategy = await fetch(`${server.url}api/strategy/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        brief: { name: '测试商品', categoryKey: 'home', platformKey: 'taobao' },
        templateId: 'tpl_universal_v1',
        selectedSellingPoints: [{ text: '卖点', dimensionKey: 'home', evidenceIds: [] }],
      }),
    });
    assert.equal(strategy.status, 503);
  } finally {
    if (previous === undefined) delete process.env.ECOM_LLM_PROVIDER;
    else process.env.ECOM_LLM_PROVIDER = previous;
  }
});

test('数据目录使用注入的 dataRoot，DB/上传/任务目录落在该目录下', async () => {
  const dir = tempDir();
  const server = await startServer({
    webDir: path.resolve('web'),
    dataRoot: dir,
    assetsRoot: path.resolve('data'),
    port: 0,
  });
  servers.push(server);
  assert.equal(server.paths.dataRoot, dir);
  assert.equal(server.paths.dbFile, path.join(dir, 'db', 'listingfoundry.db'));
  const response = await fetch(`${server.url}api/catalog`);
  assert.equal(response.status, 200);
});

test('desktop 回调注入后系统路由可用（CE 模式不 relaunch）', async () => {
  const dir = tempDir();
  const calls: string[] = [];
  const server = await startServer({
    webDir: path.resolve('web'),
    dataRoot: dir,
    assetsRoot: path.resolve('data'),
    port: 0,
    token: 't',
    desktop: {
      async getDataDirInfo() {
        return { path: dir, defaultPath: path.join(dir, 'default'), isCustom: false, freeBytes: 1024 };
      },
      async selectDataDir() {
        calls.push('select');
        return { canceled: true };
      },
      async openPath(target: string) {
        calls.push(`open:${target}`);
      },
      relaunch() {
        calls.push('relaunch');
      },
      async resetDataDir() {
        calls.push('reset');
        return { canceled: true };
      },
      async exportBackup() {
        calls.push('export-backup');
        return { canceled: true };
      },
      async restoreBackup() {
        calls.push('restore-backup');
        return { canceled: true };
      },
    },
  });
  servers.push(server);
  const headers = { 'x-app-token': 't' };
  const info = await fetch(`${server.url}api/system/data-dir`, { headers });
  assert.equal(info.status, 200);
  assert.equal(((await info.json()) as { path: string }).path, dir);

  const open = await fetch(`${server.url}api/system/data-dir/open`, { method: 'POST', headers });
  assert.equal(open.status, 200);
  assert.deepEqual(calls, [`open:${dir}`]);

  const select = await fetch(`${server.url}api/system/data-dir/select`, { method: 'POST', headers });
  assert.equal(select.status, 202);
  const body = (await select.json()) as { canceled: boolean };
  assert.equal(body.canceled, true);
  assert.equal(calls.includes('relaunch'), false);

  const exported = await fetch(`${server.url}api/system/backup/export`, { method: 'POST', headers });
  assert.equal(exported.status, 200);
  assert.equal(((await exported.json()) as { canceled: boolean }).canceled, true);

  const restored = await fetch(`${server.url}api/system/backup/restore`, { method: 'POST', headers });
  assert.equal(restored.status, 202);
  assert.equal(((await restored.json()) as { restarting: boolean }).restarting, true);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.ok(calls.includes('restore-backup'));
});
