/**
 * 桌面版构建：esbuild 把 Electron 主进程 + 本地服务打成单文件 CJS，
 * 再准备只读资源目录（build-resources/data）与迁移进度窗。
 *
 * 产物：
 *   dist/main.cjs          Electron 主进程（含 server/src/lib，zod 已打进去）
 *   dist/relocation.html   数据目录迁移进度窗
 *   build-resources/data/  安装包资源白名单
 */
import { cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const RESOURCES = path.join(ROOT, 'build-resources', 'data');

/** 安装包只允许这些资源；其余目录绝不进安装包。 */
const ALLOWED = [
  'manifest.json',
  'category-packs',
  'templates',
  'platform-rules',
  'schemas',
  'db',
  'README.md',
];
const FORBIDDEN = ['uploads', 'jobs', 'billing', 'config', 'logs', 'examples', 'node_modules'];

function log(line) {
  console.log(`[build-desktop] ${line}`);
}

async function loadEsbuild() {
  try {
    return await import('esbuild');
  } catch {
    console.error('[build-desktop] 缺少 esbuild，请先运行 pnpm install');
    process.exit(1);
  }
}

async function buildMain(esbuild) {
  await mkdir(DIST, { recursive: true });
  // Windows 7/8 32 位使用 Electron 22（Node 16），需要更低的目标语法；
  // 现代 Windows 10/11 构建保持 node24，避免无谓降级。
  const target = process.env.ECOM_BUILD_TARGET === 'node16' ? 'node16' : 'node24';
  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, 'electron', 'main.ts')],
    outfile: path.join(DIST, 'main.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target,
    external: ['electron'],
    sourcemap: false,
    minify: false,
    legalComments: 'none',
    logLevel: 'warning',
  });
  if (result.errors.length) {
    throw new Error('esbuild 构建失败');
  }
  log(`dist/main.cjs 已生成（target ${target}）`);
}

/**
 * node-sqlite3-wasm 在 require 时按 __dirname 读取 .wasm；
 * 打进 asar 后 __dirname 是 dist，所以必须把 wasm 放到 dist 旁边。
 */
async function copySqliteWasm() {
  const from = path.join(ROOT, 'node_modules', 'node-sqlite3-wasm', 'dist', 'node-sqlite3-wasm.wasm');
  if (!existsSync(from)) {
    throw new Error('缺少 node-sqlite3-wasm.wasm，请先运行 pnpm install（Windows 7/8 兼容后端）');
  }
  await cp(from, path.join(DIST, 'node-sqlite3-wasm.wasm'));
  log('node-sqlite3-wasm.wasm 已复制到 dist');
}

async function copyElectronAssets() {
  await cp(path.join(ROOT, 'electron', 'relocation.html'), path.join(DIST, 'relocation.html'));
  log('relocation.html 已复制');
}

async function copyResources() {
  await rm(RESOURCES, { recursive: true, force: true });
  await mkdir(RESOURCES, { recursive: true });
  const source = path.join(ROOT, 'data');

  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!ALLOWED.includes(entry.name)) continue;
    const from = path.join(source, entry.name);
    const to = path.join(RESOURCES, entry.name);
    if (entry.isDirectory() && entry.name === 'db') {
      // 只带迁移 SQL，绝不把开发期数据库/备份打进安装包。
      await cp(path.join(from, 'migrations'), path.join(to, 'migrations'), { recursive: true });
    } else if (entry.isDirectory()) {
      await cp(from, to, { recursive: true });
    } else if (entry.isFile()) {
      await cp(from, to);
    }
  }

  // 迁移文件必须随包分发，否则首次启动无法建库。
  const migrations = path.join(RESOURCES, 'db', 'migrations');
  if (!existsSync(migrations)) {
    throw new Error('缺少 data/db/migrations，无法打包');
  }
  const sqlFiles = (await readdir(migrations)).filter((file) => file.endsWith('.sql'));
  if (!sqlFiles.length) throw new Error('data/db/migrations 下没有 .sql 迁移文件');

  await checkForbidden(RESOURCES);
  log(`资源白名单已复制：${ALLOWED.join(', ')}（${sqlFiles.length} 个迁移）`);
}

async function checkForbidden(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (FORBIDDEN.includes(entry.name)) {
      throw new Error(`安装包资源中出现禁止目录：${entry.name}`);
    }
    if (/\.(db|sqlite|sqlite3|enc|secret|log)$/i.test(entry.name)) {
      throw new Error(`安装包资源中出现运行时文件：${entry.name}`);
    }
    if (entry.isDirectory()) await checkForbidden(path.join(dir, entry.name));
  }
}

async function checkBundledSqlite() {
  const bundle = await stat(path.join(DIST, 'main.cjs'));
  if (bundle.size < 10 * 1024) {
    throw new Error('dist/main.cjs 体积异常，可能未正确打包');
  }
  const sql = await import('node:fs/promises').then((fs) =>
    fs.readFile(path.join(DIST, 'main.cjs'), 'utf8'),
  );
  if (!sql.includes('node:sqlite')) {
    throw new Error('dist/main.cjs 未包含 node:sqlite（打包配置错误）');
  }
  if (!sql.includes('node-sqlite3-wasm')) {
    throw new Error('dist/main.cjs 未包含 node-sqlite3-wasm 兼容后端（Windows 7/8 构建错误）');
  }
  if (/better-sqlite3|@prisma\/client/.test(sql)) {
    throw new Error('dist/main.cjs 不应包含 better-sqlite3 或 @prisma/client');
  }
}

async function main() {
  if (!existsSync(path.join(ROOT, 'data', 'db', 'migrations'))) {
    throw new Error('缺少 data/db/migrations，请先提交 SQLite baseline');
  }
  const esbuild = await loadEsbuild();
  await buildMain(esbuild);
  await copySqliteWasm();
  await copyElectronAssets();
  await copyResources();
  await checkBundledSqlite();
  await writeFile(
    path.join(ROOT, 'build-resources', '.gitignore'),
    '*\n!.gitignore\n',
    'utf8',
  ).catch(() => undefined);
  log('完成');
}

main().catch((error) => {
  console.error(`[build-desktop] 失败：${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
