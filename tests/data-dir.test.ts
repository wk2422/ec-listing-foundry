import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import {
  applyPendingRelocation,
  clearDataLocation,
  defaultDataRoot,
  readRelocation,
  resolveDataDir,
  validateDataDir,
  writeDataLocation,
  writeRelocation,
} from '../electron/data-dir.js';
import { closeDatabase, openDatabase } from '../src/lib/db/driver.js';
import { migrate } from '../src/lib/db/migrate.js';

const dirs: string[] = [];

function tempDir(prefix = 'lf-datadir-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function context(appRoot: string) {
  return { appRoot, assetsRoot: path.join(tempDir('lf-assets-'), 'resources'), installRoot: '/opt/ListingFoundry' };
}

function seedDataRoot(root: string): void {
  mkdirSync(path.join(root, 'uploads'), { recursive: true });
  writeFileSync(path.join(root, 'uploads', 'a.png'), 'png');
  mkdirSync(path.join(root, 'jobs'), { recursive: true });
  writeFileSync(path.join(root, 'jobs', 'job-1.json'), '{"id":"job-1"}');
  mkdirSync(path.join(root, 'billing'), { recursive: true });
  writeFileSync(path.join(root, 'billing', 'b.json'), '[]');
  mkdirSync(path.join(root, 'config'), { recursive: true });
  writeFileSync(path.join(root, 'config', 'models.enc'), 'v1:xx');
  mkdirSync(path.join(root, 'db'), { recursive: true });
  openDatabase(path.join(root, 'db', 'listingfoundry.db'));
  migrate(openDatabase(path.join(root, 'db', 'listingfoundry.db')), path.resolve('data', 'db', 'migrations'));
  closeDatabase();
}

afterEach(() => {
  closeDatabase();
  delete process.env.ECOM_DATA_DIR;
  delete process.env.ECOM_ASSETS_DIR;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('无指针时使用默认目录，且桌面版不读环境变量', async () => {
  const appRoot = tempDir();
  process.env.ECOM_DATA_DIR = path.join(tempDir(), 'env-data');
  const result = await resolveDataDir(appRoot);
  assert.equal(result.dataRoot, defaultDataRoot(appRoot));
  assert.equal(result.isCustom, false);
  assert.equal(result.pointerStatus, 'missing');
});

test('指针存在且目标可用时使用自定义目录', async () => {
  const appRoot = tempDir();
  const custom = path.join(tempDir(), 'custom-data');
  mkdirSync(custom, { recursive: true });
  await writeDataLocation(appRoot, custom);
  const result = await resolveDataDir(appRoot);
  assert.equal(result.dataRoot, custom);
  assert.equal(result.isCustom, true);
  assert.equal(result.pointerStatus, 'ok');
});

test('指针损坏或目标缺失时不静默回退为 ok', async () => {
  const appRoot = tempDir();
  writeFileSync(path.join(appRoot, 'data-location.json'), '{ broken');
  const broken = await resolveDataDir(appRoot);
  assert.equal(broken.pointerStatus, 'invalid');
  assert.equal(broken.dataRoot, defaultDataRoot(appRoot));

  const missingTarget = path.join(tempDir(), 'removed-disk');
  await writeDataLocation(appRoot, missingTarget);
  const missing = await resolveDataDir(appRoot);
  assert.equal(missing.pointerStatus, 'unavailable');
  assert.equal(missing.isCustom, true);
  assert.match(missing.error ?? '', /不可用/);
});

test('相对路径指针视为无效', async () => {
  const appRoot = tempDir();
  writeFileSync(
    path.join(appRoot, 'data-location.json'),
    JSON.stringify({ version: 1, dataRoot: 'relative/dir', updatedAt: new Date().toISOString() }),
  );
  const result = await resolveDataDir(appRoot);
  assert.equal(result.pointerStatus, 'invalid');
});

test('目标校验：空目录通过，非空/根目录/appRoot 内部拒绝', async () => {
  const appRoot = tempDir();
  const ctx = context(appRoot);
  const empty = path.join(tempDir(), 'empty-target');
  mkdirSync(empty, { recursive: true });
  assert.equal((await validateDataDir(empty, ctx)).ok, true);

  const nonEmpty = path.join(tempDir(), 'non-empty');
  mkdirSync(nonEmpty, { recursive: true });
  writeFileSync(path.join(nonEmpty, 'x.txt'), 'x');
  assert.equal((await validateDataDir(nonEmpty, ctx)).ok, false);

  assert.equal((await validateDataDir(path.parse(tempDir()).root, ctx)).ok, false);
  assert.equal((await validateDataDir(path.join(appRoot, 'profile'), ctx)).ok, false);
  assert.equal((await validateDataDir(path.join(appRoot, 'state'), ctx)).ok, false);

  // 默认数据目录允许（恢复默认位置）
  assert.equal((await validateDataDir(defaultDataRoot(appRoot), ctx)).ok, true);
});

test('move 迁移复制 DB/上传/任务/账单/配置，校验后切换并保留旧目录', async () => {
  const appRoot = tempDir();
  const source = defaultDataRoot(appRoot);
  seedDataRoot(source);
  const target = path.join(tempDir(), 'moved-data');
  await writeRelocation(appRoot, {
    version: 1,
    mode: 'move',
    from: source,
    to: target,
    phase: 'pending',
    createdAt: new Date().toISOString(),
  });

  const result = await applyPendingRelocation(appRoot, context(appRoot));
  assert.equal(result.applied, true, result.error);
  assert.equal(result.to, target);
  assert.ok(existsSync(path.join(target, 'db', 'listingfoundry.db')));
  assert.equal(readFileSync(path.join(target, 'uploads', 'a.png'), 'utf8'), 'png');
  assert.equal(readFileSync(path.join(target, 'jobs', 'job-1.json'), 'utf8'), '{"id":"job-1"}');
  assert.ok(existsSync(path.join(target, 'config', 'models.enc')));
  assert.ok(existsSync(path.join(target, '.listingfoundry-data')));

  const pointer = JSON.parse(readFileSync(path.join(appRoot, 'data-location.json'), 'utf8')) as {
    dataRoot: string;
  };
  assert.equal(pointer.dataRoot, target);
  assert.equal(await readRelocation(appRoot), null);

  // 旧目录改名保留，源路径不再直接存在
  assert.equal(existsSync(source), false);
  assert.ok(result.previous && existsSync(result.previous));
});

test('move 失败时指针不变、原目录保留、暂存目录清理', async () => {
  const appRoot = tempDir();
  const source = defaultDataRoot(appRoot);
  seedDataRoot(source);
  const target = path.join(tempDir(), 'occupied');
  mkdirSync(target, { recursive: true });
  writeFileSync(path.join(target, 'foreign.txt'), 'not ours');

  await writeRelocation(appRoot, {
    version: 1,
    mode: 'move',
    from: source,
    to: target,
    phase: 'pending',
    createdAt: new Date().toISOString(),
  });
  const result = await applyPendingRelocation(appRoot, context(appRoot));
  assert.equal(result.applied, false);
  assert.ok(result.error);
  assert.equal(existsSync(path.join(appRoot, 'data-location.json')), false);
  assert.equal(readFileSync(path.join(source, 'uploads', 'a.png'), 'utf8'), 'png');
  assert.equal(await readRelocation(appRoot), null);
});

test('fresh 只写指针，不复制旧数据', async () => {
  const appRoot = tempDir();
  const source = defaultDataRoot(appRoot);
  seedDataRoot(source);
  const target = path.join(tempDir(), 'fresh-data');
  await writeRelocation(appRoot, {
    version: 1,
    mode: 'fresh',
    from: source,
    to: target,
    phase: 'pending',
    createdAt: new Date().toISOString(),
  });

  const result = await applyPendingRelocation(appRoot, context(appRoot));
  assert.equal(result.applied, true, result.error);
  for (const dir of ['db', 'uploads', 'jobs', 'billing', 'config', 'logs', 'backups']) {
    assert.ok(existsSync(path.join(target, dir)), dir);
  }
  assert.equal(existsSync(path.join(target, 'uploads', 'a.png')), false);
  assert.equal(existsSync(path.join(source, 'uploads', 'a.png')), true);
  const pointer = JSON.parse(readFileSync(path.join(appRoot, 'data-location.json'), 'utf8')) as {
    dataRoot: string;
  };
  assert.equal(pointer.dataRoot, target);
});

test('重复执行幂等：没有 relocation 时什么都不做', async () => {
  const appRoot = tempDir();
  const result = await applyPendingRelocation(appRoot, context(appRoot));
  assert.equal(result.applied, false);
  await clearDataLocation(appRoot);
  assert.equal((await resolveDataDir(appRoot)).pointerStatus, 'missing');
});
