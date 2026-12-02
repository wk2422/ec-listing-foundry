import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import {
  configureRuntime,
  getRuntimePaths,
  pathsFor,
  resetRuntimePaths,
} from '../src/lib/runtime/paths.js';

const ROOT = process.cwd();

function clearEnv(): void {
  delete process.env.ECOM_DATA_DIR;
  delete process.env.ECOM_ASSETS_DIR;
  resetRuntimePaths();
}

afterEach(() => {
  clearEnv();
});

test('未配置时回退到仓库 data/，dataRoot 与 assetsRoot 相同', () => {
  clearEnv();
  const paths = getRuntimePaths();
  assert.equal(paths.dataRoot, path.join(ROOT, 'data'));
  assert.equal(paths.assetsRoot, path.join(ROOT, 'data'));
  assert.equal(paths.dbFile, path.join(ROOT, 'data', 'db', 'listingfoundry.db'));
  assert.equal(paths.migrationsDir, path.join(ROOT, 'data', 'db', 'migrations'));
  assert.equal(paths.uploadsDir, path.join(ROOT, 'data', 'uploads'));
  assert.equal(paths.backupsDir, path.join(ROOT, 'data', 'backups'));
});

test('ECOM_DATA_DIR 同时作为数据与资源目录（CLI/dev 兼容）', () => {
  process.env.ECOM_DATA_DIR = path.join(ROOT, 'tmp', 'cli-data');
  resetRuntimePaths();
  const paths = getRuntimePaths();
  assert.equal(paths.dataRoot, path.join(ROOT, 'tmp', 'cli-data'));
  assert.equal(paths.assetsRoot, path.join(ROOT, 'tmp', 'cli-data'));
});

test('ECOM_ASSETS_DIR 可单独指向只读资源目录', () => {
  process.env.ECOM_DATA_DIR = path.join(ROOT, 'tmp', 'writable');
  process.env.ECOM_ASSETS_DIR = path.join(ROOT, 'tmp', 'assets');
  resetRuntimePaths();
  const paths = getRuntimePaths();
  assert.equal(paths.dataRoot, path.join(ROOT, 'tmp', 'writable'));
  assert.equal(paths.assetsRoot, path.join(ROOT, 'tmp', 'assets'));
  assert.equal(paths.migrationsDir, path.join(ROOT, 'tmp', 'assets', 'db', 'migrations'));
});

test('显式传参优先于环境变量（桌面版不读环境变量）', () => {
  process.env.ECOM_DATA_DIR = '/env/data';
  process.env.ECOM_ASSETS_DIR = '/env/assets';
  const paths = configureRuntime({
    dataRoot: path.join(ROOT, 'tmp', 'desktop-data'),
    assetsRoot: path.join(ROOT, 'tmp', 'install-resources'),
  });
  assert.equal(paths.dataRoot, path.join(ROOT, 'tmp', 'desktop-data'));
  assert.equal(paths.assetsRoot, path.join(ROOT, 'tmp', 'install-resources'));
});

test('只传 dataRoot 时 assetsRoot 回退到同一可写目录（桌面版必须两个都传）', () => {
  clearEnv();
  const paths = configureRuntime({ dataRoot: '/data/only' });
  assert.equal(paths.dataRoot, path.resolve('/data/only'));
  assert.equal(paths.assetsRoot, path.resolve('/data/only'));
});

test('相对路径按 cwd 解析，避免依赖进程启动目录漂移', () => {
  clearEnv();
  const paths = pathsFor('tmp/relative-data');
  assert.equal(paths.dataRoot, path.join(ROOT, 'tmp', 'relative-data'));
});

test('Windows 风格路径拼接由 Node 处理，不手写分隔符', () => {
  const paths = pathsFor('C:\\Users\\测试 用户\\AppData\\Local\\ListingFoundry\\data');
  assert.equal(paths.dbFile, path.join(paths.dataRoot, 'db', 'listingfoundry.db'));
  assert.ok(paths.dbFile.includes(`${path.sep}db${path.sep}`));
});
