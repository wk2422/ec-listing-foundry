/**
 * Windows 打包入口：
 *   1) 用真正的 Node.js（不是 Electron 内置 Node）生成 dist/main.cjs 与只读资源；
 *   2) 现代系统（Windows 10/11 x64）复用 node_modules/electron/dist 的 Electron 45.5.0；
 *   3) 旧系统（Windows 7/8/8.1 32 位）使用 Electron 22.3.27（内置 Node 16 + WASM SQLite）；
 *   4) 两套产物都生成 NSIS 安装程序和绿色解压包（zip），并生成 SHA256SUMS.txt。
 *
 * 用法：
 *   node scripts/build-win.mjs            # 两套都打
 *   node scripts/build-win.mjs --modern   # 只打 Windows 10/11 x64
 *   node scripts/build-win.mjs --legacy   # 只打 Windows 7/8 32 位
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE = path.join(ROOT, 'release');
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const LEGACY_ELECTRON = path.join(ROOT, '.cache', 'electron-22.3.27-win32-ia32');

const args = process.argv.slice(2);
const onlyModern = args.includes('--modern');
const onlyLegacy = args.includes('--legacy');
const buildModern = !onlyLegacy;
const buildLegacy = !onlyModern;

function log(line) {
  console.log(`[build-win] ${line}`);
}

function fail(message) {
  console.error(`[build-win] 失败：${message}`);
  process.exit(1);
}

function checkRuntime() {
  if (process.versions.electron) {
    fail(
      '当前进程是 Electron 内置 Node（ELECTRON_RUN_AS_NODE=1）。'
      + 'electron-builder 在该运行时下会把 .asar 当成目录读取而失败；请用独立的 Node.js ≥ 22.13 执行 pnpm dist:win。',
    );
  }
  const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  if (major < 22) {
    fail(`Node.js 版本过低：${process.versions.node}，需要 ≥ 22.13（node:sqlite）。`);
  }
  if (buildModern) {
    const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
    if (!existsSync(electronExe)) {
      fail('缺少 node_modules/electron/dist/electron.exe。请先运行 pnpm install（或 pnpm rebuild electron）。');
    }
  }
  const pnpm = spawnSync('pnpm --version', { shell: true, cwd: ROOT, encoding: 'utf8' });
  if (pnpm.status !== 0) {
    fail('未找到 pnpm。electron-builder 需要 pnpm 解析生产依赖；请先安装 pnpm 并加入 PATH。');
  }
  log(`Node ${process.versions.node} / pnpm ${String(pnpm.stdout).trim()} / Electron ${pkg.devDependencies.electron}`);
}

function runBuildDesktop(target) {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-desktop.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ECOM_BUILD_TARGET: target },
  });
  if (result.status !== 0) fail('build-desktop 失败，请检查上面的错误信息。');
}

function ensureLegacyElectron() {
  if (existsSync(path.join(LEGACY_ELECTRON, 'electron.exe'))) return;
  log('未找到 Electron 22.3.27（win32-ia32），开始下载…');
  const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'fetch-electron-legacy.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.status !== 0) fail('下载 Electron 22.3.27 失败。');
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function fileSizeMb(file) {
  return (statSync(file).size / 1024 / 1024).toFixed(1);
}

async function main() {
  checkRuntime();
  // 只清理打包目录，保留旧安装包，失败时仍能拿到上一版产物。
  rmSync(path.join(RELEASE, 'win-unpacked'), { recursive: true, force: true });

  const require = createRequire(import.meta.url);
  const { build, Platform, Arch } = require('electron-builder');
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  const expected = [];

  if (buildModern) {
    runBuildDesktop('node24');
    log('开始生成 Windows 10/11 x64 安装程序与绿色解压包…');
    await build({
      targets: Platform.WINDOWS.createTarget(['nsis', 'zip'], Arch.x64),
      config: path.join(ROOT, 'electron-builder.yml'),
      publish: 'never',
    });
    expected.push(
      path.join(RELEASE, `ListingFoundry-${pkg.version}-windows-win10-11-x64.exe`),
      path.join(RELEASE, `ListingFoundry-${pkg.version}-windows-win10-11-x64.zip`),
    );
  }

  if (buildLegacy) {
    ensureLegacyElectron();
    // Electron 22 内置 Node 16，需要把语法目标降到 node16。
    runBuildDesktop('node16');
    log('开始生成 Windows 7/8 32 位安装程序与绿色解压包…');
    await build({
      targets: Platform.WINDOWS.createTarget(['nsis', 'zip'], Arch.ia32),
      config: path.join(ROOT, 'electron-builder.legacy.yml'),
      publish: 'never',
    });
    expected.push(
      path.join(RELEASE, `ListingFoundry-${pkg.version}-windows-win7-8-ia32.exe`),
      path.join(RELEASE, `ListingFoundry-${pkg.version}-windows-win7-8-ia32.zip`),
    );
  }

  for (const file of expected) {
    if (!existsSync(file)) fail(`未生成预期产物：${file}`);
  }

  const sums = expected
    .map((file) => `${sha256(file)}  ${path.basename(file)}`)
    .join('\n');
  writeFileSync(path.join(RELEASE, 'SHA256SUMS.txt'), `${sums}\n`, 'utf8');

  log('打包完成：');
  for (const file of expected) {
    log(`  ${path.basename(file)}  ${fileSizeMb(file)} MB`);
  }
  log('  SHA256SUMS.txt');
  log('绿色解压包解压后双击「启动套图工坊.cmd」或 ListingFoundry.exe 即可运行。');
}

main().catch((error) => {
  console.error(`[build-win] 失败：${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
